import HumKit
import SwiftUI

/// Artist detail page displaying Artist Top Tracks, Albums, Appears On, and All Tracks.
struct ArtistDetailView: View {
    let artistName: String
    let libraryViewModel: LibraryViewModel
    let playlistsViewModel: PlaylistsViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let onNavigate: (HumNavigationRoute) -> Void
    let makeTrackActions: (Track) -> TrackRowActions

    @State private var detail: ArtistDetailData?
    @State private var isLoading = true
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 24) {
                if let detail {
                    // Header actions
                    HStack(spacing: 10) {
                        Button {
                            let tracks = preferredPlayTracks(detail)
                            Task {
                                await playlistsViewModel.playCollection(
                                    tracks: tracks,
                                    mode: .inOrder,
                                    contextSource: PlaybackContextSource(kind: .artist, label: artistName)
                                )
                            }
                        } label: {
                            Label("Play", systemImage: "play.fill")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(detail.tracks.isEmpty && detail.topTracks.isEmpty)

                        Button {
                            let tracks = preferredPlayTracks(detail)
                            Task {
                                await playlistsViewModel.playCollection(
                                    tracks: tracks,
                                    mode: .shuffle,
                                    contextSource: PlaybackContextSource(kind: .artist, label: artistName)
                                )
                            }
                        } label: {
                            Label("Shuffle", systemImage: "shuffle")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                        .disabled(detail.tracks.isEmpty && detail.topTracks.isEmpty)

                        Button {
                            Task {
                                try? await libraryViewModel.startRadio(
                                    seed: .artist(artist: artistName),
                                    label: "\(artistName) Radio"
                                )
                            }
                        } label: {
                            Image(systemName: "dot.radiowaves.left.and.right")
                                .font(.subheadline.weight(.semibold))
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Start \(artistName) Radio")
                    }
                    .padding(.horizontal, 16)

                    // Top Tracks
                    if !detail.topTracks.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Top Tracks")
                                .font(.title3.weight(.bold))
                                .padding(.horizontal, 16)

                            let topTrackObjects = detail.topTracks.map(\.track)
                            LazyVStack(spacing: 0) {
                                ForEach(detail.topTracks, id: \.track.id) { item in
                                    TrackRowView(
                                        track: item.track,
                                        artworkCache: artworkCache,
                                        fetcher: fetcher,
                                        isCurrentTrack: audioEngine.currentTrack?.id == item.track.id,
                                        isPlaying: audioEngine.isPlaying,
                                        onTap: {
                                            audioEngine.play(
                                                track: item.track,
                                                in: topTrackObjects,
                                                contextSource: PlaybackContextSource(kind: .artist, label: artistName)
                                            )
                                        },
                                        actions: makeTrackActions(item.track)
                                    )
                                    .padding(.horizontal, 16)
                                    Divider().padding(.leading, 76)
                                }
                            }
                        }
                    }

                    // Albums
                    if !detail.albums.isEmpty {
                        albumShelf(title: "Albums", albums: detail.albums)
                    }

                    // Appears On
                    if !detail.appearsOn.isEmpty {
                        albumShelf(title: "Appears On", albums: detail.appearsOn)
                    }

                    // All Tracks
                    if !detail.tracks.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("All Tracks")
                                .font(.title3.weight(.bold))
                                .padding(.horizontal, 16)

                            LazyVStack(spacing: 0) {
                                ForEach(detail.tracks) { track in
                                    TrackRowView(
                                        track: track,
                                        artworkCache: artworkCache,
                                        fetcher: fetcher,
                                        isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                                        isPlaying: audioEngine.isPlaying,
                                        onTap: {
                                            audioEngine.play(
                                                track: track,
                                                in: detail.tracks,
                                                contextSource: PlaybackContextSource(kind: .artist, label: artistName)
                                            )
                                        },
                                        actions: makeTrackActions(track)
                                    )
                                    .padding(.horizontal, 16)
                                    Divider().padding(.leading, 76)
                                }
                            }
                        }
                    }
                } else if isLoading {
                    ProgressView("Loading \(artistName)…")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 60)
                } else if let errorMessage {
                    ContentUnavailableView(
                        "Unable to Load Artist",
                        systemImage: "exclamationmark.triangle",
                        description: Text(errorMessage)
                    )
                    .padding(.vertical, 48)
                }
            }
            .padding(.vertical, 12)
        }
        .navigationTitle(artistName)
        .navigationBarTitleDisplayMode(.large)
        .refreshable {
            await loadDetail()
        }
        .task(id: "\(artistName)-\(libraryViewModel.familyMode)-\(libraryViewModel.hideLiveRecordings)") {
            await loadDetail()
        }
    }

    private func albumShelf(title: String, albums: [AlbumSummary]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.title3.weight(.bold))
                .padding(.horizontal, 16)

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 14) {
                    ForEach(albums, id: \.self) { album in
                        Button {
                            onNavigate(.album(
                                album: album.album,
                                artist: album.artist,
                                artworkHash: album.artworkHash,
                                year: album.year
                            ))
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                ArtworkImageView(
                                    artworkHash: album.artworkHash,
                                    cache: artworkCache,
                                    fetcher: fetcher,
                                    size: 140,
                                    cornerRadius: 12
                                )
                                Text(album.album)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Text(album.year.map(String.init) ?? HumFormatting.trackCountLabel(album.trackCount))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .frame(width: 140, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    private func preferredPlayTracks(_ detail: ArtistDetailData) -> [Track] {
        detail.topTracks.isEmpty ? detail.tracks : detail.topTracks.map(\.track)
    }

    private func loadDetail() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            detail = try await libraryViewModel.loadArtistDetail(artist: artistName)
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
