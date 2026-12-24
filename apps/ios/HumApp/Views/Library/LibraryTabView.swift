import HumKit
import SwiftUI

/// Tab 2 — Library & Universal Search:
/// - Native `.searchable` Universal Search (`GET /api/search`) returning Tracks, Artists (with circular
///   real portraits), Albums, Playlists, Smart Playlists, and Vibes.
/// - Liquid Glass browse links for Liked Tracks, Artists, and Albums.
/// - Cursor-paginated All Tracks (`LazyVStack` infinite scroll) with tight Apple Music-grade row density.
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
        LazyVStack(alignment: .leading, spacing: 22) {
            VStack(spacing: 0) {
                browseRow(
                    title: "Liked Tracks",
                    systemImage: "heart.fill",
                    tint: .pink,
                    route: .likedTracks
                )
                Divider()
                    .overlay(HumTheme.subtleDivider)
                    .padding(.leading, 58)
                browseRow(
                    title: "Artists",
                    systemImage: "music.mic",
                    tint: .purple,
                    route: .artistsList
                )
                Divider()
                    .overlay(HumTheme.subtleDivider)
                    .padding(.leading, 58)
                browseRow(
                    title: "Albums",
                    systemImage: "square.stack.fill",
                    tint: .blue,
                    route: .albumsList
                )
            }
            .humGlassCard(cornerRadius: HumTheme.cardRadius)
            .padding(.horizontal, HumTheme.horizontalPadding)

            // All Tracks Header & Glass Sort Pill
            HumSectionHeader(
                title: "All Tracks",
                subtitle: viewModel.tracksTotalCount > 0
                    ? HumFormatting.trackCountLabel(viewModel.tracksTotalCount)
                    : nil
            ) {
                Menu {
                    sortOptionButton("Recently Added", sortBy: .addedAt, direction: .desc)
                    sortOptionButton("Title (A–Z)", sortBy: .title, direction: .asc)
                    sortOptionButton("Artist (A–Z)", sortBy: .artist, direction: .asc)
                    sortOptionButton("Most Played", sortBy: .playCount, direction: .desc)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.up.arrow.down")
                            .font(.caption.weight(.semibold))
                        Text(currentSortLabel)
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 36)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay {
                        Capsule()
                            .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.75)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
            }

            if let error = viewModel.tracksError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .padding(.horizontal, HumTheme.horizontalPadding)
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
                        .padding(.horizontal, HumTheme.horizontalPadding)
                        .onAppear {
                            Task {
                                await viewModel.loadNextTracksPageIfNeeded(currentTrackId: track.id)
                            }
                        }

                        Divider()
                            .overlay(HumTheme.subtleDivider)
                            .padding(.leading, 73)
                    }

                    if viewModel.isLoadingMoreTracks {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                    }
                }
            }
        }
        .padding(.top, 8)
        .padding(.bottom, 20)
    }

    // MARK: - Universal Search Results

    private var searchResultsContent: some View {
        LazyVStack(alignment: .leading, spacing: 22) {
            if let error = viewModel.searchError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .padding(.horizontal, HumTheme.horizontalPadding)
            }

            if viewModel.isSearching && viewModel.searchResult != nil {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Updating results…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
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
                            HumSectionHeader(title: "Tracks")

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
                                    .padding(.horizontal, HumTheme.horizontalPadding)

                                    if track.id != result.tracks.last?.id {
                                        Divider()
                                            .overlay(HumTheme.subtleDivider)
                                            .padding(.leading, 73)
                                    }
                                }
                            }
                        }
                    }

                    if !result.artists.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HumSectionHeader(title: "Artists")

                            VStack(spacing: 0) {
                                ForEach(result.artists, id: \.artist) { artist in
                                    Button {
                                        onNavigate(.artist(name: artist.artist))
                                    } label: {
                                        HStack(spacing: 12) {
                                            ArtistPortraitView(
                                                artistName: artist.artist,
                                                fallbackArtworkHash: artist.artworkHash,
                                                cache: artworkCache,
                                                fetcher: fetcher,
                                                size: 48
                                            )
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(artist.artist)
                                                    .font(.subheadline.weight(.semibold))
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
                                        .frame(minHeight: 56)
                                        .padding(.horizontal, HumTheme.horizontalPadding)
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)

                                    if artist.artist != result.artists.last?.artist {
                                        Divider()
                                            .overlay(HumTheme.subtleDivider)
                                            .padding(.leading, 76)
                                    }
                                }
                            }
                        }
                    }

                    if !result.albums.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HumSectionHeader(title: "Albums")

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
                                                    size: 136,
                                                    cornerRadius: 12
                                                )
                                                .shadow(color: .black.opacity(0.26), radius: 8, x: 0, y: 4)
                                                Text(album.album)
                                                    .font(.subheadline.weight(.semibold))
                                                    .foregroundStyle(.primary)
                                                    .lineLimit(1)
                                                Text(album.artist ?? "Unknown Artist")
                                                    .font(.caption)
                                                    .foregroundStyle(.secondary)
                                                    .lineLimit(1)
                                            }
                                            .frame(width: 136, alignment: .leading)
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(.horizontal, HumTheme.horizontalPadding)
                            }
                        }
                    }

                    if !result.playlists.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HumSectionHeader(title: "Playlists")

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
                                            cornerRadius: 10
                                        )
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(playlist.name)
                                                .font(.subheadline.weight(.semibold))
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
                                    .frame(minHeight: 54)
                                    .padding(.horizontal, HumTheme.horizontalPadding)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    if !result.smartPlaylists.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HumSectionHeader(title: "Smart Playlists")

                            ForEach(result.smartPlaylists) { smart in
                                Button {
                                    onNavigate(.smartPlaylist(smart))
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "wand.and.stars")
                                            .font(.body.weight(.semibold))
                                            .foregroundStyle(.tint)
                                            .frame(width: 42, height: 42)
                                            .background(HumTheme.elevatedSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                        Text(smart.name)
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(.primary)
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .frame(minHeight: 50)
                                    .padding(.horizontal, HumTheme.horizontalPadding)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    if !result.vibes.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HumSectionHeader(title: "Vibes")

                            ForEach(result.vibes) { vibe in
                                Button {
                                    onNavigate(.vibe(vibe))
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: vibe.icon.systemImageName)
                                            .font(.body.weight(.semibold))
                                            .foregroundStyle(.white)
                                            .frame(width: 42, height: 42)
                                            .background(
                                                LinearGradient(
                                                    colors: vibe.coverPreset.gradientColors,
                                                    startPoint: .topLeading,
                                                    endPoint: .bottomTrailing
                                                ),
                                                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            )
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(vibe.label)
                                                .font(.subheadline.weight(.semibold))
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
                                    .padding(.horizontal, HumTheme.horizontalPadding)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }
        .padding(.top, 8)
        .padding(.bottom, 20)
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
            HStack(spacing: 13) {
                Image(systemName: systemImage)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(tint)
                    .frame(width: 30, height: 30)
                    .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                Text(title)
                    .font(.body.weight(.medium))
                    .foregroundStyle(.primary)

                Spacer()

                Image(systemName: "chevron.right")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14)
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
