import HumKit
import SwiftUI

/// Tab 2 — Library & Universal Search:
/// - Native `.searchable` Universal Search (`GET /api/search`) returning Tracks, Artists, Albums, and Playlists.
/// - Browse links for Liked Tracks, Artists, and Albums.
/// - Cursor-paginated All Tracks (`LazyVStack` infinite scroll — never loading the entire library at once).
struct LibraryTabView: View {
    let viewModel: LibraryViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let offlineNotice: String?
    let onNavigate: (HumNavigationRoute) -> Void
    let makeTrackActions: (Track) -> TrackRowActions

    var body: some View {
        ScrollView {
            if viewModel.isSearchActive {
                searchResultsContent
            } else {
                libraryBrowseContent
            }
        }
        .navigationTitle("Library")
        .searchable(
            text: Binding(
                get: { viewModel.searchQuery },
                set: { viewModel.updateSearchQuery($0) }
            ),
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: "Tracks, artists, albums, playlists"
        )
        .onSubmit(of: .search) {
            Task { await viewModel.submitSearchNow() }
        }
        .refreshable {
            if viewModel.isSearchActive {
                await viewModel.submitSearchNow()
            } else {
                await viewModel.loadTracks(reset: true)
            }
        }
        .task {
            if viewModel.tracks.isEmpty && offlineNotice == nil {
                await viewModel.loadTracks(reset: true)
            }
        }
    }

    // MARK: - Default Library Browse

    private var libraryBrowseContent: some View {
        LazyVStack(alignment: .leading, spacing: 20) {
            VStack(spacing: 0) {
                browseRow(
                    title: "Liked Tracks",
                    systemImage: "heart.fill",
                    tint: .pink,
                    route: .likedTracks
                )
                Divider().padding(.leading, 56)
                browseRow(
                    title: "Artists",
                    systemImage: "music.mic",
                    tint: .purple,
                    route: .artistsList
                )
                Divider().padding(.leading, 56)
                browseRow(
                    title: "Albums",
                    systemImage: "square.stack.fill",
                    tint: .blue,
                    route: .albumsList
                )
            }
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .padding(.horizontal, 16)

            // All Tracks Header & Sort Picker
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("All Tracks")
                        .font(.title3.weight(.bold))
                    if viewModel.tracksTotalCount > 0 {
                        Text(HumFormatting.trackCountLabel(viewModel.tracksTotalCount))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Spacer()

                Menu {
                    sortOptionButton("Recently Added", sortBy: .addedAt, direction: .desc)
                    sortOptionButton("Title (A–Z)", sortBy: .title, direction: .asc)
                    sortOptionButton("Artist (A–Z)", sortBy: .artist, direction: .asc)
                    sortOptionButton("Most Played", sortBy: .playCount, direction: .desc)
                } label: {
                    Label(currentSortLabel, systemImage: "arrow.up.arrow.down")
                        .font(.subheadline.weight(.medium))
                        .frame(minHeight: 44)
                }
            }
            .padding(.horizontal, 16)

            if let error = viewModel.tracksError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .padding(.horizontal, 16)
            }

            if viewModel.tracks.isEmpty && viewModel.isLoadingTracks {
                ProgressView("Loading tracks…")
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 40)
            } else if viewModel.tracks.isEmpty {
                ContentUnavailableView(
                    "No Tracks Found",
                    systemImage: "music.note",
                    description: Text(offlineNotice == nil ? "Pull down to refresh your library." : "Connect to your server to browse your library.")
                )
                .padding(.vertical, 32)
            } else {
                LazyVStack(spacing: 0) {
                    ForEach(viewModel.tracks) { track in
                        TrackRowView(
                            track: track,
                            artworkCache: artworkCache,
                            fetcher: fetcher,
                            isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                            isPlaying: audioEngine.isPlaying,
                            onTap: {
                                audioEngine.play(
                                    track: track,
                                    in: viewModel.tracks,
                                    contextSource: PlaybackContextSource(kind: .library, label: "All Tracks")
                                )
                            },
                            actions: makeTrackActions(track)
                        )
                        .padding(.horizontal, 16)
                        .onAppear {
                            Task {
                                await viewModel.loadNextTracksPageIfNeeded(currentTrackId: track.id)
                            }
                        }

                        Divider()
                            .padding(.leading, 76)
                    }

                    if viewModel.isLoadingMoreTracks {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                    }
                }
            }
        }
        .padding(.vertical, 12)
    }

    // MARK: - Universal Search Results

    private var searchResultsContent: some View {
        LazyVStack(alignment: .leading, spacing: 20) {
            if let error = viewModel.searchError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .padding(.horizontal, 16)
            }

            if viewModel.isSearching && viewModel.searchResult == nil {
                ProgressView("Searching…")
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
            } else if let result = viewModel.searchResult {
                let hasAnyMatch = !result.tracks.isEmpty
                    || !result.artists.isEmpty
                    || !result.albums.isEmpty
                    || !result.playlists.isEmpty
                    || !result.smartPlaylists.isEmpty
                    || !result.vibes.isEmpty

                if !hasAnyMatch {
                    ContentUnavailableView.search(text: result.query)
                        .padding(.vertical, 40)
                } else {
                    if !result.tracks.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Tracks")
                                .font(.headline)
                                .padding(.horizontal, 16)

                            LazyVStack(spacing: 0) {
                                ForEach(result.tracks) { track in
                                    TrackRowView(
                                        track: track,
                                        artworkCache: artworkCache,
                                        fetcher: fetcher,
                                        isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                                        isPlaying: audioEngine.isPlaying,
                                        onTap: {
                                            audioEngine.play(
                                                track: track,
                                                in: result.tracks,
                                                contextSource: PlaybackContextSource(kind: .search, label: "Search")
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

                    if !result.artists.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Artists")
                                .font(.headline)
                                .padding(.horizontal, 16)

                            ForEach(result.artists, id: \.artist) { artist in
                                Button {
                                    onNavigate(.artist(name: artist.artist))
                                } label: {
                                    HStack(spacing: 12) {
                                        ArtworkImageView(
                                            artworkHash: artist.artworkHash,
                                            cache: artworkCache,
                                            fetcher: fetcher,
                                            size: 46,
                                            cornerRadius: 23,
                                            fallbackSystemImage: "music.mic"
                                        )
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(artist.artist)
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(.primary)
                                                .lineLimit(1)
                                            Text("\(HumFormatting.albumCountLabel(artist.albumCount)) · \(HumFormatting.trackCountLabel(artist.trackCount))")
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .frame(minHeight: 52)
                                    .padding(.horizontal, 16)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    if !result.albums.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Albums")
                                .font(.headline)
                                .padding(.horizontal, 16)

                            ScrollView(.horizontal, showsIndicators: false) {
                                LazyHStack(spacing: 14) {
                                    ForEach(result.albums, id: \.self) { album in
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
                                                    size: 132,
                                                    cornerRadius: 10
                                                )
                                                Text(album.album)
                                                    .font(.subheadline.weight(.semibold))
                                                    .foregroundStyle(.primary)
                                                    .lineLimit(1)
                                                Text(album.artist ?? "Unknown Artist")
                                                    .font(.caption)
                                                    .foregroundStyle(.secondary)
                                                    .lineLimit(1)
                                            }
                                            .frame(width: 132, alignment: .leading)
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(.horizontal, 16)
                            }
                        }
                    }

                    if !result.playlists.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Playlists")
                                .font(.headline)
                                .padding(.horizontal, 16)

                            ForEach(result.playlists) { playlist in
                                Button {
                                    onNavigate(.playlist(playlist))
                                } label: {
                                    HStack(spacing: 12) {
                                        PlaylistCoverView(
                                            playlist: playlist,
                                            cache: artworkCache,
                                            fetcher: fetcher,
                                            size: 46,
                                            cornerRadius: 8
                                        )
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(playlist.name)
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(.primary)
                                                .lineLimit(1)
                                            Text(HumFormatting.trackCountLabel(playlist.trackCount))
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .frame(minHeight: 52)
                                    .padding(.horizontal, 16)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    if !result.smartPlaylists.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Smart Playlists")
                                .font(.headline)
                                .padding(.horizontal, 16)

                            ForEach(result.smartPlaylists) { smart in
                                Button {
                                    onNavigate(.smartPlaylist(smart))
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "wand.and.stars")
                                            .font(.title3)
                                            .foregroundStyle(.tint)
                                            .frame(width: 40, height: 40)
                                            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 8))
                                        Text(smart.name)
                                            .font(.body.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .frame(minHeight: 50)
                                    .padding(.horizontal, 16)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    if !result.vibes.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Vibes")
                                .font(.headline)
                                .padding(.horizontal, 16)

                            ForEach(result.vibes) { vibe in
                                Button {
                                    onNavigate(.vibe(vibe))
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: vibe.icon.systemImageName)
                                            .font(.body.weight(.semibold))
                                            .foregroundStyle(.white)
                                            .frame(width: 40, height: 40)
                                            .background(
                                                LinearGradient(
                                                    colors: vibe.coverPreset.gradientColors,
                                                    startPoint: .topLeading,
                                                    endPoint: .bottomTrailing
                                                ),
                                                in: RoundedRectangle(cornerRadius: 8)
                                            )
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(vibe.label)
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(.primary)
                                            Text(vibe.subtitle)
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .frame(minHeight: 50)
                                    .padding(.horizontal, 16)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }
        .padding(.vertical, 12)
    }

    // MARK: - Helpers

    private func browseRow(
        title: String,
        systemImage: String,
        tint: Color,
        route: HumNavigationRoute
    ) -> some View {
        Button {
            onNavigate(route)
        } label: {
            HStack(spacing: 14) {
                Image(systemName: systemImage)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(tint)
                    .frame(width: 28)

                Text(title)
                    .font(.body.weight(.medium))
                    .foregroundStyle(.primary)

                Spacer()

                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func sortOptionButton(
        _ title: String,
        sortBy: TrackListSortField,
        direction: SortDirection
    ) -> some View {
        Button {
            Task { await viewModel.setTracksSort(sortBy: sortBy, direction: direction) }
        } label: {
            if viewModel.tracksSortBy == sortBy && viewModel.tracksSortDirection == direction {
                Label(title, systemImage: "checkmark")
            } else {
                Text(title)
            }
        }
    }

    private var currentSortLabel: String {
        switch viewModel.tracksSortBy {
        case .addedAt: return "Recent"
        case .title: return "Title"
        case .artist: return "Artist"
        case .playCount: return "Most Played"
        case .trackNumber: return "Track #"
        }
    }
}
