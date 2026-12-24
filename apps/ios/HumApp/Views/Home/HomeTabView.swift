import HumKit
import SwiftUI

/// Tab 1 — Home & `hum` DJ:
/// - Rich ambient Liquid Glass `hum` DJ hero card with live chapter banner & 1-tap pivot.
/// - Crisp horizontal Continue Listening, Quick Vibes, and Recently Added carousels.
/// - Tight Apple Music-grade Heavy Rotation & Unheard Gems track shelves.
struct HomeTabView: View {
    let viewModel: HomeViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let offlineNotice: String?
    let onReconnect: () async -> Void
    let onNavigate: (HumNavigationRoute) -> Void
    var onOpenVibes: (() -> Void)? = nil
    let makeTrackActions: (Track) -> TrackRowActions

    @State private var djAmbientColor: Color = Color(red: 0.28, green: 0.18, blue: 0.62)

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: HumTheme.sectionSpacing) {
                if let offlineNotice {
                    offlineBanner(offlineNotice)
                }

                humDjHeroCard

                if let errorMessage = viewModel.errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, HumTheme.horizontalPadding)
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
                    loadingPlaceholders
                } else {
                    ContentUnavailableView(
                        "Welcome to hum",
                        systemImage: "waveform",
                        description: Text("Pull down to refresh your personalized home feed.")
                    )
                    .padding(.vertical, 32)
                }
            }
            .padding(.top, 8)
            .padding(.bottom, 20)
        }
        .navigationTitle("Home")
        .refreshable {
            await viewModel.load()
        }
        .task {
            if viewModel.feed == nil && !viewModel.isLoading && offlineNotice == nil {
                await viewModel.load()
            }
        }
        .task(id: activeDjArtworkHash) {
            await refreshDjAmbientColor(forHash: activeDjArtworkHash)
        }
    }

    // MARK: - hum DJ Hero Card

    private var activeDjArtworkHash: String? {
        viewModel.isDjActive ? audioEngine.currentTrack?.artworkHash : nil
    }

    private var humDjHeroCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: 28, height: 28)
                    .background(.white.opacity(0.18), in: Circle())
                    .overlay {
                        Circle()
                            .strokeBorder(.white.opacity(0.24), lineWidth: 0.75)
                    }

                Text("hum DJ")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white.opacity(0.95))

                Spacer()

                if viewModel.isDjActive {
                    HStack(spacing: 5) {
                        Circle()
                            .fill(Color.green)
                            .frame(width: 6, height: 6)
                        Text("LIVE SET")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.white)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay {
                        Capsule()
                            .strokeBorder(.white.opacity(0.22), lineWidth: 0.75)
                    }
                }
            }

            if viewModel.isDjActive, let djSet = viewModel.currentDjSet {
                HStack(alignment: .center, spacing: 12) {
                    if let currentTrack = audioEngine.currentTrack {
                        ArtworkImageView(
                            artworkHash: currentTrack.artworkHash,
                            cache: artworkCache,
                            fetcher: fetcher,
                            size: 54,
                            cornerRadius: 12
                        )
                        .shadow(color: .black.opacity(0.32), radius: 8, x: 0, y: 4)
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Text(djSet.headline)
                            .font(.title3.weight(.bold))
                            .foregroundStyle(.white)
                            .lineLimit(2)
                        Text(djSet.subtitle)
                            .font(.footnote)
                            .foregroundStyle(.white.opacity(0.84))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                Button {
                    HumHaptics.lightTick()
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
                    .background(.white, in: Capsule(style: .continuous))
                    .shadow(color: .black.opacity(0.22), radius: 8, x: 0, y: 3)
                }
                .buttonStyle(.plain)
                .disabled(offlineNotice != nil || viewModel.isPivotingDj || viewModel.isStartingDj)
            } else {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Personal radio shaped to your taste")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.white)
                    Text("Smoothly sequenced chapters from your library, adapting as you listen.")
                        .font(.footnote)
                        .foregroundStyle(.white.opacity(0.82))
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button {
                    HumHaptics.lightTick()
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
                    .background(.white, in: Capsule(style: .continuous))
                    .shadow(color: .black.opacity(0.22), radius: 8, x: 0, y: 3)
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
        .background {
            ZStack {
                LinearGradient(
                    colors: [
                        djAmbientColor,
                        Color(red: 0.14, green: 0.16, blue: 0.36),
                        Color(red: 0.08, green: 0.14, blue: 0.28),
                    ],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )

                RadialGradient(
                    colors: [
                        Color.white.opacity(0.16),
                        Color.clear,
                    ],
                    center: .topTrailing,
                    startRadius: 10,
                    endRadius: 210
                )
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: HumTheme.heroRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: HumTheme.heroRadius, style: .continuous)
                .strokeBorder(HumTheme.glassHighlightGradient, lineWidth: 1)
        }
        .shadow(color: djAmbientColor.opacity(0.32), radius: 18, x: 0, y: 10)
        .padding(.horizontal, HumTheme.horizontalPadding)
        .animation(.easeInOut(duration: 0.45), value: djAmbientColor)
    }

    // MARK: - Continue Listening

    private func continueListeningSection(_ items: [HomeRecentlyPlayedItem]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(title: "Continue Listening")

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 14) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        continueListeningCard(item)
                    }
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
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
                VStack(alignment: .leading, spacing: 7) {
                    ArtworkImageView(
                        artworkHash: album.artworkHash,
                        cache: artworkCache,
                        fetcher: fetcher,
                        size: 146,
                        cornerRadius: 14
                    )
                    .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 5)

                    Text(album.album)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(album.artist ?? "Album")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .frame(width: 146, alignment: .leading)
            }
            .buttonStyle(.plain)

        case let .track(track, _):
            Button {
                HumHaptics.lightTick()
                audioEngine.play(
                    track: track,
                    in: [track],
                    contextSource: PlaybackContextSource(kind: .library, label: "Continue Listening")
                )
            } label: {
                VStack(alignment: .leading, spacing: 7) {
                    ZStack(alignment: .bottomTrailing) {
                        ArtworkImageView(
                            artworkHash: track.artworkHash,
                            cache: artworkCache,
                            fetcher: fetcher,
                            size: 146,
                            cornerRadius: 14
                        )
                        .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 5)

                        Image(systemName: "play.fill")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 30, height: 30)
                            .background(.ultraThinMaterial, in: Circle())
                            .overlay {
                                Circle().strokeBorder(.white.opacity(0.22), lineWidth: 0.75)
                            }
                            .padding(8)
                    }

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
                .frame(width: 146, alignment: .leading)
            }
            .buttonStyle(.plain)

        case let .playlist(playlist, _):
            Button {
                onNavigate(.playlist(playlist))
            } label: {
                VStack(alignment: .leading, spacing: 7) {
                    PlaylistCoverView(
                        playlist: playlist,
                        cache: artworkCache,
                        fetcher: fetcher,
                        size: 146,
                        cornerRadius: 14
                    )
                    .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 5)

                    Text(playlist.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(HumFormatting.trackCountLabel(playlist.trackCount))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .frame(width: 146, alignment: .leading)
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: - Quick Vibes

    private func quickVibesSection(_ vibes: [HomeVibeCard]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(
                title: "Quick Vibes",
                showChevron: onOpenVibes != nil,
                onTap: onOpenVibes
            )

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 12) {
                    ForEach(vibes, id: \.vibe.id) { card in
                        Button {
                            HumHaptics.lightTick()
                            Task { await viewModel.playVibe(card.vibe) }
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Image(systemName: card.vibe.icon.systemImageName)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.white)
                                        .frame(width: 32, height: 32)
                                        .background(.white.opacity(0.18), in: Circle())
                                        .overlay {
                                            Circle()
                                                .strokeBorder(.white.opacity(0.22), lineWidth: 0.75)
                                        }

                                    Spacer()

                                    if viewModel.isStartingVibeId == card.vibe.id {
                                        ProgressView()
                                            .tint(.white)
                                            .frame(width: 30, height: 30)
                                    } else {
                                        Image(systemName: "play.fill")
                                            .font(.caption.weight(.bold))
                                            .foregroundStyle(.white)
                                            .frame(width: 30, height: 30)
                                            .background(.ultraThinMaterial, in: Circle())
                                            .overlay {
                                                Circle()
                                                    .strokeBorder(.white.opacity(0.22), lineWidth: 0.75)
                                            }
                                    }
                                }

                                Spacer(minLength: 4)

                                Text(card.vibe.label)
                                    .font(.headline.weight(.bold))
                                    .foregroundStyle(.white)
                                    .lineLimit(1)

                                Text(HumFormatting.trackCountLabel(card.trackCount))
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.84))
                                    .lineLimit(1)
                            }
                            .padding(14)
                            .frame(width: 154, height: 116, alignment: .leading)
                            .background {
                                LinearGradient(
                                    colors: card.vibe.coverPreset.gradientColors,
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            }
                            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                            .overlay {
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .strokeBorder(HumTheme.glassHighlightGradient, lineWidth: 0.85)
                            }
                            .shadow(color: .black.opacity(0.24), radius: 10, x: 0, y: 5)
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
                .padding(.horizontal, HumTheme.horizontalPadding)
            }
        }
    }

    // MARK: - Recently Added Albums

    private func recentlyAddedSection(_ albums: [AlbumSummary]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(
                title: "Recently Added",
                showChevron: true,
                onTap: { onNavigate(.albumsList) }
            )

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
                            VStack(alignment: .leading, spacing: 7) {
                                ArtworkImageView(
                                    artworkHash: album.artworkHash,
                                    cache: artworkCache,
                                    fetcher: fetcher,
                                    size: 146,
                                    cornerRadius: 14
                                )
                                .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 5)

                                Text(album.album)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Text(album.artist ?? "Unknown Artist")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .frame(width: 146, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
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
            HumSectionHeader(title: title, subtitle: subtitle)

            VStack(spacing: 0) {
                let visibleTracks = Array(tracks.prefix(6))
                ForEach(visibleTracks) { track in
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
                    .padding(.horizontal, HumTheme.horizontalPadding)

                    if track.id != visibleTracks.last?.id {
                        Divider()
                            .overlay(HumTheme.subtleDivider)
                            .padding(.leading, 73)
                    }
                }
            }
        }
    }

    // MARK: - Calm Initial Load Placeholders (Zero Cascading Spinners)

    private var loadingPlaceholders: some View {
        VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 12) {
                RoundedRectangle(cornerRadius: 6)
                    .fill(Color.white.opacity(0.08))
                    .frame(width: 160, height: 20)
                    .padding(.horizontal, HumTheme.horizontalPadding)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 14) {
                        ForEach(0 ..< 3, id: \.self) { _ in
                            VStack(alignment: .leading, spacing: 8) {
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .fill(HumTheme.elevatedSurface)
                                    .frame(width: 146, height: 146)
                                RoundedRectangle(cornerRadius: 4)
                                    .fill(Color.white.opacity(0.08))
                                    .frame(width: 110, height: 12)
                                RoundedRectangle(cornerRadius: 4)
                                    .fill(Color.white.opacity(0.05))
                                    .frame(width: 76, height: 10)
                            }
                        }
                    }
                    .padding(.horizontal, HumTheme.horizontalPadding)
                }
            }

            VStack(alignment: .leading, spacing: 12) {
                RoundedRectangle(cornerRadius: 6)
                    .fill(Color.white.opacity(0.08))
                    .frame(width: 128, height: 20)
                    .padding(.horizontal, HumTheme.horizontalPadding)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(0 ..< 3, id: \.self) { _ in
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .fill(HumTheme.elevatedSurface)
                                .frame(width: 154, height: 116)
                        }
                    }
                    .padding(.horizontal, HumTheme.horizontalPadding)
                }
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityLabel("Loading home feed")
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
            Button {
                Task { await onReconnect() }
            } label: {
                Text("Retry")
                    .font(.footnote.weight(.semibold))
                    .padding(.horizontal, 14)
            }
            .buttonStyle(HumGlassPillButtonStyle(emphasis: .glass, minHeight: 44))
        }
        .padding(14)
        .humGlassCard(cornerRadius: HumTheme.cardRadius, tint: Color.orange.opacity(0.08))
        .padding(.horizontal, HumTheme.horizontalPadding)
    }

    private func refreshDjAmbientColor(forHash hash: String?) async {
        guard let hash, !hash.isEmpty else {
            djAmbientColor = Color(red: 0.28, green: 0.18, blue: 0.62)
            return
        }
        if let cached = ArtworkAmbientColor.cachedAccentColor(forHash: hash) {
            djAmbientColor = cached
            return
        }
        let resolved = await ArtworkAmbientColor.resolveAccentColor(
            forHash: hash,
            cache: artworkCache,
            fetcher: fetcher
        )
        guard !Task.isCancelled else { return }
        djAmbientColor = resolved
    }
}
