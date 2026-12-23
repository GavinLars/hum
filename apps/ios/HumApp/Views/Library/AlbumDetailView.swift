import HumKit
import SwiftUI

/// Album detail view displaying tracks in canonical `(discNumber, trackNumber)` order,
/// with disc headers for multi-disc releases and 1-tap Play, Shuffle, and Smart Flow controls.
struct AlbumDetailView: View {
    let albumName: String
    let artistName: String?
    let initialArtworkHash: String?
    let initialYear: Int?
    let libraryViewModel: LibraryViewModel
    let playlistsViewModel: PlaylistsViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let offlineDownloadManager: OfflineDownloadManager?
    let preferredOfflineQuality: AudioQualityTier
    let onNavigate: (HumNavigationRoute) -> Void
    let makeTrackActions: (Track) -> TrackRowActions

    @State private var tracks: [Track] = []
    @State private var isLoading = true
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                // Album Header
                VStack(spacing: 14) {
                    ArtworkImageView(
                        artworkHash: resolvedArtworkHash,
                        cache: artworkCache,
                        fetcher: fetcher,
                        size: 210,
                        cornerRadius: 16
                    )
                    .shadow(color: .black.opacity(0.32), radius: 14, x: 0, y: 8)

                    VStack(spacing: 4) {
                        Text(albumName)
                            .font(.title2.weight(.bold))
                            .multilineTextAlignment(.center)

                        if let resolvedArtist = resolvedArtistName {
                            Button {
                                onNavigate(.artist(name: resolvedArtist))
                            } label: {
                                Text(resolvedArtist)
                                    .font(.body.weight(.medium))
                                    .foregroundStyle(.tint)
                            }
                            .buttonStyle(.plain)
                        }

                        if !metadataLine.isEmpty {
                            Text(metadataLine)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }

                    HStack(spacing: 10) {
                        Button {
                            Task {
                                await playlistsViewModel.playCollection(
                                    tracks: tracks,
                                    mode: .inOrder,
                                    contextSource: PlaybackContextSource(kind: .album, label: albumName)
                                )
                            }
                        } label: {
                            Label("Play", systemImage: "play.fill")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(tracks.isEmpty)

                        Button {
                            Task {
                                await playlistsViewModel.playCollection(
                                    tracks: tracks,
                                    mode: .shuffle,
                                    contextSource: PlaybackContextSource(kind: .album, label: albumName)
                                )
                            }
                        } label: {
                            Label("Shuffle", systemImage: "shuffle")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                        .disabled(tracks.isEmpty)
                    }

                    OfflineDownloadControlView(
                        bundleId: offlineBundleId,
                        kind: .album,
                        sourceId: offlineSourceId,
                        name: albumName,
                        subtitle: resolvedArtistName,
                        artworkHash: resolvedArtworkHash,
                        tracks: tracks,
                        defaultQuality: preferredOfflineQuality,
                        familyMode: audioEngine.familyMode,
                        downloadManager: offlineDownloadManager
                    )
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)

                if isLoading && tracks.isEmpty {
                    ProgressView("Loading album…")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                } else if let errorMessage {
                    ContentUnavailableView(
                        "Unable to Load Album",
                        systemImage: "exclamationmark.triangle",
                        description: Text(errorMessage)
                    )
                    .padding(.vertical, 40)
                } else if tracks.isEmpty {
                    ContentUnavailableView(
                        "No Playable Tracks",
                        systemImage: "music.note",
                        description: Text("No tracks are available for this album with your current filters.")
                    )
                    .padding(.vertical, 40)
                } else {
                    let groupedDiscs = discGroups
                    let showDiscHeaders = groupedDiscs.count > 1

                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(groupedDiscs, id: \.discNumber) { group in
                            if showDiscHeaders {
                                Text("Disc \(group.discNumber)")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 16)
                                    .padding(.top, 14)
                                    .padding(.bottom, 6)
                            }

                            ForEach(Array(group.tracks.enumerated()), id: \.element.id) { index, track in
                                TrackRowView(
                                    track: track,
                                    artworkCache: artworkCache,
                                    fetcher: fetcher,
                                    isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                                    isPlaying: audioEngine.isPlaying,
                                    trackNumberOverride: track.metadata.trackNumber ?? (index + 1),
                                    showArtwork: false,
                                    onTap: {
                                        audioEngine.play(
                                            track: track,
                                            in: tracks,
                                            contextSource: PlaybackContextSource(kind: .album, label: albumName)
                                        )
                                    },
                                    actions: makeTrackActions(track)
                                )
                                .padding(.horizontal, 16)

                                Divider().padding(.leading, 56)
                            }
                        }
                    }
                }
            }
            .padding(.vertical, 12)
        }
        .navigationTitle(albumName)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await loadAlbum()
        }
        .task(id: "\(albumName)-\(artistName ?? "")-\(libraryViewModel.familyMode)-\(libraryViewModel.hideLiveRecordings)") {
            await loadAlbum()
        }
    }

    private var resolvedArtworkHash: String? {
        initialArtworkHash ?? tracks.first?.artworkHash
    }

    private var resolvedArtistName: String? {
        artistName ?? tracks.first?.metadata.albumArtist ?? tracks.first?.metadata.artist
    }

    private var offlineSourceId: String {
        OfflineBundleIdentifier.albumSourceId(album: albumName, artist: artistName)
    }

    private var offlineBundleId: String {
        OfflineBundleIdentifier.make(kind: .album, sourceId: offlineSourceId)
    }

    private var metadataLine: String {
        var parts: [String] = []
        if let year = initialYear ?? tracks.first?.metadata.year {
            parts.append(String(year))
        }
        if !tracks.isEmpty {
            parts.append(HumFormatting.trackCountLabel(tracks.count))
            let totalDuration = tracks.reduce(0) { $0 + $1.durationSeconds }
            parts.append(HumFormatting.duration(totalDuration))
        }
        return parts.joined(separator: " · ")
    }

    private struct DiscGroup {
        let discNumber: Int
        let tracks: [Track]
    }

    private var discGroups: [DiscGroup] {
        var groups: [DiscGroup] = []
        for track in tracks {
            let disc = track.metadata.discNumber ?? 1
            if let lastIndex = groups.indices.last, groups[lastIndex].discNumber == disc {
                groups[lastIndex] = DiscGroup(discNumber: disc, tracks: groups[lastIndex].tracks + [track])
            } else {
                groups.append(DiscGroup(discNumber: disc, tracks: [track]))
            }
        }
        return groups
    }

    private func loadAlbum() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            tracks = try await libraryViewModel.loadAlbumTracks(album: albumName, artist: artistName)
        } catch let apiError as HumAPIError {
            if loadFromOfflineFallbackIfAvailable() {
                return
            }
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            if loadFromOfflineFallbackIfAvailable() {
                return
            }
            errorMessage = error.localizedDescription
        }
    }

    private func loadFromOfflineFallbackIfAvailable() -> Bool {
        guard let store = offlineDownloadManager?.store,
              store.bundle(id: offlineBundleId) != nil
        else {
            return false
        }
        tracks = store.bundleTracks(
            forBundleId: offlineBundleId,
            familyMode: audioEngine.familyMode
        ).sortedInCanonicalAlbumOrder()
        errorMessage = nil
        return true
    }
}
