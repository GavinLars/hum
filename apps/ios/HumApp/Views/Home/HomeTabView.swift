import HumKit
import SwiftUI

/// Tab 1 — Home & `hum` DJ:
/// - 1-tap "Start `hum` DJ" hero card with live chapter reason banner & "Switch Vibe / Next Set" pivot.
/// - Continue Listening, Quick Vibes, Recently Added, and Heavy Rotation / Rediscover shelves.
struct HomeTabView: View {
    let viewModel: HomeViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let offlineNotice: String?
    let onReconnect: () async -> Void
    let onNavigate: (HumNavigationRoute) -> Void
    let makeTrackActions: (Track) -> TrackRowActions

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 24) {
                if let offlineNotice {
                    offlineBanner(offlineNotice)
                }

                humDjHeroCard

                if let errorMessage = viewModel.errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 16)
                }

                if let feed = viewModel.feed {
                    if !feed.recentlyPlayed.isEmpty {
                        continueListeningSection(feed.recentlyPlayed)
                    }

                    if !feed.vibes.isEmpty {
                        quickVibesSection(feed.vibes)
                    }

                    if !feed.recentlyAdded.isEmpty {
                        recentlyAddedSection(feed.recentlyAdded)
                    }

                    if !feed.rediscover.isEmpty {
                        trackShelfSection(
                            title: "Heavy Rotation",
                            subtitle: "Tracks you keep coming back to",
                            tracks: feed.rediscover,
                            contextLabel: "Heavy Rotation"
                        )
                    }

                    if !feed.unheardGems.isEmpty {
                        trackShelfSection(
                            title: "Unheard Gems",
                            subtitle: "Fresh picks from your library",
                            tracks: feed.unheardGems,
                            contextLabel: "Unheard Gems"
                        )
                    }
                } else if viewModel.isLoading {
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Loading your home feed…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                } else {
                    ContentUnavailableView(
                        "Welcome to hum",
                        systemImage: "waveform",
                        description: Text("Pull down to refresh your personalized home feed.")
                    )
                    .padding(.vertical, 32)
                }
            }
            .padding(.vertical, 12)
        }
        .navigationTitle("Home")
        .refreshable {
            await viewModel.load()
        }
        .task {
            if viewModel.feed == nil && offlineNotice == nil {
                await viewModel.load()
            }
        }
    }

    // MARK: - hum DJ Hero Card

    private var humDjHeroCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                    .padding(7)
                    .background(.white.opacity(0.18), in: Circle())

                Text("hum DJ")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white.opacity(0.92))

                Spacer()

                if viewModel.isDjActive {
                    Text("LIVE SET")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(.white.opacity(0.22), in: Capsule())
                }
            }

            if viewModel.isDjActive, let djSet = viewModel.currentDjSet {
                VStack(alignment: .leading, spacing: 6) {
                    Text(djSet.headline)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.white)
                    Text(djSet.subtitle)
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.85))
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button {
                    Task { await viewModel.pivotDjSet() }
                } label: {
                    HStack(spacing: 8) {
                        if viewModel.isPivotingDj {
                            ProgressView()
                                .tint(.black)
                        } else {
                            Image(systemName: "arrow.triangle.2.circlepath")
                                .font(.subheadline.weight(.semibold))
                        }
                        Text(viewModel.isPivotingDj ? "Switching Set…" : "Switch Vibe / Next Set")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(offlineNotice != nil || viewModel.isPivotingDj || viewModel.isStartingDj)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Personal radio shaped to your taste")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.white)
                    Text("Smoothly sequenced chapters from your library, adapting as you listen.")
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.82))
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button {
                    Task { await viewModel.startDj() }
                } label: {
                    HStack(spacing: 8) {
                        if viewModel.isStartingDj {
                            ProgressView()
                                .tint(.black)
                        } else {
                            Image(systemName: "play.fill")
                                .font(.subheadline.weight(.semibold))
                        }
                        Text(viewModel.isStartingDj ? "Starting hum DJ…" : "Start hum DJ")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(offlineNotice != nil || viewModel.isStartingDj)
            }

            if let djError = viewModel.djErrorMessage {
                Text(djError)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.9))
            }
        }
        .padding(18)
        .background(
            LinearGradient(
                colors: [
                    Color(red: 0.25, green: 0.16, blue: 0.56),
                    Color(red: 0.12, green: 0.24, blue: 0.46),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            ),
            in: RoundedRectangle(cornerRadius: 20, style: .continuous)
        )
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(.white.opacity(0.14), lineWidth: 1)
        }
        .padding(.horizontal, 16)
    }

    // MARK: - Continue Listening

    private func continueListeningSection(_ items: [HomeRecentlyPlayedItem]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader(title: "Continue Listening")

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 14) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        continueListeningCard(item)
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    @ViewBuilder
    private func continueListeningCard(_ item: HomeRecentlyPlayedItem) -> some View {
        switch item {
        case let .album(album, _):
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
                    Text(album.album)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(album.artist ?? "Album")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .frame(width: 136, alignment: .leading)
            }
            .buttonStyle(.plain)

        case let .track(track, _):
            Button {
                audioEngine.play(
                    track: track,
                    in: [track],
                    contextSource: PlaybackContextSource(kind: .library, label: "Continue Listening")
                )
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    ArtworkImageView(
                        artworkHash: track.artworkHash,
                        cache: artworkCache,
                        fetcher: fetcher,
                        size: 136,
                        cornerRadius: 12
                    )
                    HStack(spacing: 4) {
                        Text(track.metadata.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        if track.isExplicit {
                            ContentRatingBadgeView()
                        }
                    }
                    Text(HumFormatting.artistDisplay(for: track))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .frame(width: 136, alignment: .leading)
            }
            .buttonStyle(.plain)

        case let .playlist(playlist, _):
            Button {
                onNavigate(.playlist(playlist))
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    PlaylistCoverView(
                        playlist: playlist,
                        cache: artworkCache,
                        fetcher: fetcher,
                        size: 136,
                        cornerRadius: 12
                    )
                    Text(playlist.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(HumFormatting.trackCountLabel(playlist.trackCount))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .frame(width: 136, alignment: .leading)
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: - Quick Vibes

    private func quickVibesSection(_ vibes: [HomeVibeCard]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader(title: "Quick Vibes")

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 12) {
                    ForEach(vibes, id: \.vibe.id) { card in
                        Button {
                            Task { await viewModel.playVibe(card.vibe) }
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Image(systemName: card.vibe.icon.systemImageName)
                                        .font(.title3.weight(.semibold))
                                        .foregroundStyle(.white)
                                    Spacer()
                                    if viewModel.isStartingVibeId == card.vibe.id {
                                        ProgressView()
                                            .tint(.white)
                                    } else {
                                        Image(systemName: "play.circle.fill")
                                            .font(.title3)
                                            .foregroundStyle(.white.opacity(0.9))
                                    }
                                }

                                Spacer(minLength: 4)

                                Text(card.vibe.label)
                                    .font(.headline.weight(.bold))
                                    .foregroundStyle(.white)
                                    .lineLimit(1)

                                Text(HumFormatting.trackCountLabel(card.trackCount))
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.82))
                                    .lineLimit(1)
                            }
                            .padding(14)
                            .frame(width: 148, height: 112, alignment: .leading)
                            .background(
                                LinearGradient(
                                    colors: card.vibe.coverPreset.gradientColors,
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                ),
                                in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                            )
                        }
                        .buttonStyle(.plain)
                        .contextMenu {
                            Button {
                                onNavigate(.vibe(card.vibe))
                            } label: {
                                Label("Open Vibe", systemImage: "list.bullet")
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    // MARK: - Recently Added Albums

    private func recentlyAddedSection(_ albums: [AlbumSummary]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader(title: "Recently Added")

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
                                    size: 144,
                                    cornerRadius: 12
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
                            .frame(width: 144, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    // MARK: - Track Shelves (Heavy Rotation / Unheard Gems)

    private func trackShelfSection(
        title: String,
        subtitle: String,
        tracks: [Track],
        contextLabel: String
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.title3.weight(.bold))
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 16)

            VStack(spacing: 0) {
                ForEach(Array(tracks.prefix(6))) { track in
                    TrackRowView(
                        track: track,
                        artworkCache: artworkCache,
                        fetcher: fetcher,
                        isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                        isPlaying: audioEngine.isPlaying,
                        onTap: {
                            audioEngine.play(
                                track: track,
                                in: tracks,
                                contextSource: PlaybackContextSource(kind: .library, label: contextLabel)
                            )
                        },
                        actions: makeTrackActions(track)
                    )
                    .padding(.horizontal, 16)

                    if track.id != tracks.prefix(6).last?.id {
                        Divider()
                            .padding(.leading, 76)
                    }
                }
            }
        }
    }

    private func sectionHeader(title: String) -> some View {
        Text(title)
            .font(.title3.weight(.bold))
            .padding(.horizontal, 16)
    }

    private func offlineBanner(_ notice: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "wifi.slash")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 2) {
                Text("Offline Mode")
                    .font(.subheadline.weight(.semibold))
                Text(notice)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            Spacer()
            Button("Retry") {
                Task { await onReconnect() }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(14)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 16)
    }
}
