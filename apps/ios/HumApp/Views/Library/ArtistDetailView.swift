import HumKit
import SwiftUI

/// Full-bleed Apple Music-inspired Editorial Artist page:
/// - Stretchy pull-down edge-to-edge hero extending behind Dynamic Island / status bar
/// - Seamless muted looping `AVPlayerLooper` hero video (strictly audio-session isolated) or
///   high-resolution Ken Burns photo dissolving into a color-extracted ambient gradient
/// - Floating Liquid Glass `<` back & `•••` header pills transitioning to a frosted title bar on scroll
/// - Centered expressive title (or cached transparent wordmark) + `i` (Bio) · Play · Start Radio cluster
/// - Latest Release glass card, expandable 5-row Top Tracks, Albums, Singles & EPs, Appears On,
///   and circular real-portrait Similar Artists carousel
struct ArtistDetailView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let artistName: String
    let apiClient: HumAPIClient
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

    @State private var ambientColor: Color = ArtworkAmbientColor.defaultAccent
    @State private var heroVideoAsset: AuthenticatedMediaAsset?
    @State private var isHeroVideoReady = false
    @State private var heroVideoFailed = false

    @State private var scrollOffset: CGFloat = 0
    @State private var isTopTracksExpanded = false
    @State private var isAllTracksExpanded = false
    @State private var isBioSheetPresented = false
    @State private var isSimilarSheetPresented = false

    private static let scrollSpaceName = "artistEditorialScroll"
    private static let collapsedTopTracksCount = 5

    private var ambientCanvasColor: Color {
        ArtworkAmbientColor.editorialCanvasColor(from: ambientColor)
    }

    var body: some View {
        GeometryReader { outerProxy in
            let screenHeight = outerProxy.size.height + outerProxy.safeAreaInsets.top + outerProxy.safeAreaInsets.bottom
            let heroHeight = min(510, max(440, (screenHeight * 0.56).rounded()))
            let topSafeInset = max(HeroFocalFraming.defaultTopSafeInset, outerProxy.safeAreaInsets.top + 54)

            ZStack(alignment: .top) {
                HumTheme.background
                    .ignoresSafeArea()

                ScrollView(showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        heroHeader(heroHeight: heroHeight, topSafeInset: topSafeInset)

                        ZStack(alignment: .top) {
                            // Continuous ambient canvas starting at exact 100% `ambientCanvasColor`
                            // (zero seam below the hero!) and deepening gently into `HumTheme.background`
                            // across Latest Release, Top Tracks, and Albums.
                            LinearGradient(
                                stops: [
                                    .init(color: ambientCanvasColor, location: 0.0),
                                    .init(color: ambientCanvasColor.opacity(0.86), location: 0.28),
                                    .init(color: ambientCanvasColor.opacity(0.42), location: 0.68),
                                    .init(color: HumTheme.background, location: 1.0),
                                ],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                            .frame(height: 480)
                            .allowsHitTesting(false)

                            contentSections
                        }
                    }
                    .padding(.bottom, 32)
                }
                .coordinateSpace(name: Self.scrollSpaceName)
                .ignoresSafeArea(edges: .top)
                .onPreferenceChange(EditorialScrollOffsetKey.self) { newValue in
                    if abs(newValue - scrollOffset) >= 0.5 {
                        scrollOffset = newValue
                    }
                }
                .refreshable {
                    await artworkCache.clearMissingArtistPortraits(forArtist: artistName)
                    await loadDetail()
                }

                EditorialFloatingHeaderBar(
                    title: displayArtistName,
                    collapseProgress: headerCollapseProgress(for: heroHeight),
                    onBack: { dismiss() }
                ) {
                    headerMenuItems
                }
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .animation(.easeInOut(duration: 0.45), value: ambientColor)
        .sheet(isPresented: $isBioSheetPresented) {
            ArtistBioSheet(
                artistName: displayArtistName,
                bio: detail?.media?.trimmedBio,
                fallbackArtworkHash: fallbackArtworkHash,
                albumCount: detail?.albums.count ?? 0,
                trackCount: detail?.tracks.count ?? 0,
                totalDurationSeconds: totalDurationSeconds,
                accentColor: ambientColor,
                artworkCache: artworkCache,
                fetcher: fetcher
            )
        }
        .sheet(isPresented: $isSimilarSheetPresented) {
            SimilarArtistsGridSheet(
                sourceArtistName: displayArtistName,
                similarArtists: similarArtists,
                apiClient: apiClient,
                artworkCache: artworkCache,
                fetcher: fetcher,
                onSelectArtist: { selectedArtist in
                    onNavigate(.artist(name: selectedArtist))
                }
            )
        }
        .task(id: "\(artistName)-\(libraryViewModel.familyMode)-\(libraryViewModel.hideLiveRecordings)") {
            await loadDetail()
        }
    }

    // MARK: - Full-Bleed Stretchy Editorial Hero

    private func heroHeader(heroHeight: CGFloat, topSafeInset: CGFloat) -> some View {
        GeometryReader { proxy in
            let minY = proxy.frame(in: .named(Self.scrollSpaceName)).minY
            let stretch = max(0, minY)
            let visualHeight = heroHeight + stretch
            let visualOffsetY = minY >= 0 ? -minY : -minY * 0.24

            ZStack(alignment: .bottom) {
                ZStack {
                    EditorialHeroPhotoView(
                        primaryURL: resolvedHeroBackdropURL,
                        fallbackArtistName: displayArtistName,
                        fallbackArtworkHash: fallbackArtworkHash,
                        cache: artworkCache,
                        fetcher: fetcher,
                        accentColor: ambientColor,
                        width: proxy.size.width,
                        height: visualHeight,
                        baseHeight: heroHeight,
                        ambientCanvasColor: ambientCanvasColor,
                        topSafeInset: topSafeInset,
                        enableKenBurns: !shouldShowActiveHeroVideo
                    )

                    if let heroVideoAsset, !heroVideoFailed, !reduceMotion {
                        ArtistHeroVideoView(
                            asset: heroVideoAsset,
                            onReadyChanged: { ready in
                                withAnimation(.easeInOut(duration: 0.45)) {
                                    isHeroVideoReady = ready
                                }
                            },
                            onFailure: {
                                heroVideoFailed = true
                                isHeroVideoReady = false
                            }
                        )
                        .frame(width: proxy.size.width, height: visualHeight)
                        .clipped()
                        .opacity(isHeroVideoReady ? 1 : 0)
                    }

                    // Top vignette keeps status bar and floating glass pills legible over bright artwork.
                    VStack(spacing: 0) {
                        LinearGradient(
                            colors: [
                                Color.black.opacity(0.46),
                                Color.black.opacity(0.16),
                                Color.clear,
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        .frame(height: max(116, topSafeInset + 16))

                        Spacer()
                    }

                    // Bottom seamless cubic-feathered dissolve directly into `ambientCanvasColor`
                    // (matching the top of the scrolling body below for zero horizontal seam).
                    LinearGradient(
                        stops: [
                            .init(color: .clear, location: 0.0),
                            .init(color: .clear, location: 0.42),
                            .init(color: ambientCanvasColor.opacity(0.45), location: 0.66),
                            .init(color: ambientCanvasColor.opacity(0.88), location: 0.86),
                            .init(color: ambientCanvasColor, location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
                .frame(width: proxy.size.width, height: visualHeight)
                .clipped()
                .offset(y: visualOffsetY)

                // Centered Identity & Action Cluster nestled cleanly inside the lower ambient feather.
                VStack(spacing: 13) {
                    VStack(spacing: 5) {
                        ArtistHeroIdentityTitleView(
                            artistName: displayArtistName,
                            wordmarkURL: resolvedWordmarkURL,
                            cache: artworkCache,
                            fetcher: fetcher
                        )

                        if let statsLine = heroMetadataLine {
                            Text(statsLine)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.white.opacity(0.76))
                        }
                    }
                    .padding(.horizontal, 24)

                    heroActionCluster
                }
                .padding(.bottom, 20)
            }
            .background(
                Color.clear.preference(key: EditorialScrollOffsetKey.self, value: minY)
            )
        }
        .frame(height: heroHeight)
    }

    private var heroActionCluster: some View {
        let hasPlayableTracks = !(detail?.tracks.isEmpty ?? true) || !(detail?.topTracks.isEmpty ?? true)

        return HStack(spacing: 14) {
            // Circular Glass `i` (Artist Bio Sheet)
            Button {
                HumHaptics.lightTick()
                isBioSheetPresented = true
            } label: {
                Image(systemName: "info")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 46, height: 46)
                    .background(.ultraThinMaterial, in: Circle())
                    .overlay {
                        Circle()
                            .strokeBorder(Color.white.opacity(0.24), lineWidth: 0.85)
                    }
                    .shadow(color: .black.opacity(0.26), radius: 10, x: 0, y: 4)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("About \(displayArtistName)")

            // Prominent White Play Button
            Button {
                guard let detail else { return }
                HumHaptics.lightTick()
                let tracks = preferredPlayTracks(detail)
                Task {
                    await playlistsViewModel.playCollection(
                        tracks: tracks,
                        mode: .inOrder,
                        contextSource: PlaybackContextSource(kind: .artist, label: displayArtistName)
                    )
                }
            } label: {
                Label("Play", systemImage: "play.fill")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(Color(red: 0.05, green: 0.06, blue: 0.09))
                    .padding(.horizontal, 32)
                    .frame(minWidth: 140, minHeight: 46)
                    .background(Color.white, in: Capsule(style: .continuous))
                    .shadow(color: .black.opacity(0.30), radius: 12, x: 0, y: 6)
            }
            .buttonStyle(EditorialSpringPressStyle())
            .disabled(!hasPlayableTracks)
            .opacity(hasPlayableTracks ? 1 : 0.45)

            // Circular Glass Start Radio Button
            Button {
                HumHaptics.lightTick()
                Task {
                    try? await libraryViewModel.startRadio(
                        seed: .artist(artist: displayArtistName),
                        label: "\(displayArtistName) Radio"
                    )
                }
            } label: {
                Image(systemName: "dot.radiowaves.left.and.right")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 46, height: 46)
                    .background(.ultraThinMaterial, in: Circle())
                    .overlay {
                        Circle()
                            .strokeBorder(Color.white.opacity(0.24), lineWidth: 0.85)
                    }
                    .shadow(color: .black.opacity(0.26), radius: 10, x: 0, y: 4)
            }
            .buttonStyle(.plain)
            .disabled(!hasPlayableTracks)
            .opacity(hasPlayableTracks ? 1 : 0.45)
            .accessibilityLabel("Start \(displayArtistName) Radio")
        }
    }

    // MARK: - Editorial Body Sections

    @ViewBuilder
    private var contentSections: some View {
        VStack(alignment: .leading, spacing: HumTheme.sectionSpacing) {
            if let detail {
                let discography = ArtistDiscographyClassifier.split(detail.albums)
                let explicitAlbumKeys = explicitAlbumKeySet(for: detail.tracks)

                // 1. Latest Release Frosted Glass Highlight Card
                if let latestRelease = discography.latestRelease {
                    latestReleaseSection(
                        release: latestRelease,
                        isExplicit: isAlbumExplicit(latestRelease, explicitKeys: explicitAlbumKeys),
                        artistTracks: detail.tracks
                    )
                }

                // 2. Top Tracks (>) 5-row compact expandable list
                if !detail.topTracks.isEmpty {
                    topTracksSection(detail: detail)
                }

                // 3. Albums Horizontal Carousel
                if !discography.albums.isEmpty {
                    releaseCarouselSection(
                        title: "Albums",
                        releases: discography.albums,
                        explicitKeys: explicitAlbumKeys,
                        showKindSuffix: false
                    )
                }

                // 4. Singles & EPs Horizontal Carousel
                if !discography.singlesAndEps.isEmpty {
                    releaseCarouselSection(
                        title: "Singles & EPs",
                        releases: discography.singlesAndEps,
                        explicitKeys: explicitAlbumKeys,
                        showKindSuffix: true
                    )
                }

                // 5. Appears On Horizontal Carousel
                if !detail.appearsOn.isEmpty {
                    releaseCarouselSection(
                        title: "Appears On",
                        releases: detail.appearsOn,
                        explicitKeys: explicitAlbumKeys,
                        showKindSuffix: false
                    )
                }

                // 6. Similar Artists (>) Circular Real-Portrait Carousel
                if !similarArtists.isEmpty {
                    similarArtistsSection
                }

                // 7. All Tracks Catalog Section
                if !detail.tracks.isEmpty {
                    allTracksSection(detail: detail)
                }
            } else if isLoading {
                ProgressView("Loading \(artistName)…")
                    .tint(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 56)
            } else if let errorMessage {
                ContentUnavailableView(
                    "Unable to Load Artist",
                    systemImage: "exclamationmark.triangle",
                    description: Text(errorMessage)
                )
                .padding(.vertical, 48)
            }
        }
        .padding(.top, 8)
    }

    // MARK: - Section 1: Latest Release Frosted Glass Card

    private func latestReleaseSection(
        release: AlbumSummary,
        isExplicit: Bool,
        artistTracks: [Track]
    ) -> some View {
        let releaseKind = ArtistDiscographyClassifier.classify(release)
        let eyebrowParts = [release.year.map(String.init), releaseKind.rawValue.uppercased()].compactMap { $0 }
        let eyebrow = eyebrowParts.joined(separator: " · ")

        return VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(title: "Latest Release")

            HStack(spacing: 14) {
                Button {
                    HumHaptics.lightTick()
                    onNavigate(.album(
                        album: release.album,
                        artist: release.artist ?? displayArtistName,
                        artworkHash: release.artworkHash,
                        year: release.year
                    ))
                } label: {
                    HStack(spacing: 14) {
                        ArtworkImageView(
                            artworkHash: release.artworkHash,
                            cache: artworkCache,
                            fetcher: fetcher,
                            size: 84,
                            cornerRadius: 12
                        )
                        .shadow(color: .black.opacity(0.32), radius: 10, x: 0, y: 4)

                        VStack(alignment: .leading, spacing: 4) {
                            Text(eyebrow)
                                .font(.caption2.weight(.bold))
                                .tracking(0.6)
                                .foregroundStyle(.secondary)

                            HStack(spacing: 5) {
                                Text(release.album)
                                    .font(.headline.weight(.bold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(2)

                                if isExplicit {
                                    ContentRatingBadgeView()
                                }
                            }

                            Text(releaseMetadataLine(release))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                VStack(spacing: 6) {
                    Button {
                        HumHaptics.lightTick()
                        playRelease(release, cachedArtistTracks: artistTracks)
                    } label: {
                        Image(systemName: "play.fill")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 40, height: 40)
                            .background(Color.accentColor, in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Play \(release.album)")

                    Menu {
                        Button {
                            playRelease(release, cachedArtistTracks: artistTracks)
                        } label: {
                            Label("Play Release", systemImage: "play.fill")
                        }

                        Button {
                            queueRelease(release, playNext: true, cachedArtistTracks: artistTracks)
                        } label: {
                            Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
                        }

                        Button {
                            queueRelease(release, playNext: false, cachedArtistTracks: artistTracks)
                        } label: {
                            Label("Add to Queue", systemImage: "text.badge.plus")
                        }

                        Divider()

                        Button {
                            onNavigate(.album(
                                album: release.album,
                                artist: release.artist ?? displayArtistName,
                                artworkHash: release.artworkHash,
                                year: release.year
                            ))
                        } label: {
                            Label("View Album", systemImage: "square.stack")
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.secondary)
                            .frame(width: 44, height: 32)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("More options for \(release.album)")
                }
            }
            .padding(14)
            .humGlassCard(cornerRadius: 18, tint: ambientColor.opacity(0.16), shadowRadius: 12)
            .padding(.horizontal, HumTheme.horizontalPadding)
        }
    }

    // MARK: - Section 2: Top Tracks (>) Compact 5-Row Expandable List

    private func topTracksSection(detail: ArtistDetailData) -> some View {
        let allTopItems = detail.topTracks
        let canExpand = allTopItems.count > Self.collapsedTopTracksCount
        let visibleItems = isTopTracksExpanded
            ? allTopItems
            : Array(allTopItems.prefix(Self.collapsedTopTracksCount))
        let topTrackObjects = allTopItems.map(\.track)

        return VStack(alignment: .leading, spacing: 10) {
            HumSectionHeader(
                title: "Top Tracks",
                showChevron: canExpand,
                onTap: canExpand ? {
                    HumHaptics.selectionTick()
                    withAnimation(.spring(response: 0.34, dampingFraction: 0.84)) {
                        isTopTracksExpanded.toggle()
                    }
                } : nil
            ) {
                if canExpand {
                    Button {
                        HumHaptics.selectionTick()
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.84)) {
                            isTopTracksExpanded.toggle()
                        }
                    } label: {
                        Text(isTopTracksExpanded ? "Show Less" : "See All (\(allTopItems.count))")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                            .frame(minHeight: 32)
                    }
                    .buttonStyle(.plain)
                }
            }

            LazyVStack(spacing: 0) {
                ForEach(visibleItems, id: \.track.id) { item in
                    TrackRowView(
                        track: item.track,
                        artworkCache: artworkCache,
                        fetcher: fetcher,
                        isCurrentTrack: audioEngine.currentTrack?.id == item.track.id,
                        isPlaying: audioEngine.isPlaying,
                        subtitleOverride: topTrackSubtitle(for: item.track),
                        onTap: {
                            audioEngine.play(
                                track: item.track,
                                in: topTrackObjects,
                                contextSource: PlaybackContextSource(
                                    kind: .artist,
                                    label: "\(displayArtistName) · Top Tracks"
                                )
                            )
                        },
                        actions: makeTrackActions(item.track)
                    )
                    .padding(.horizontal, HumTheme.horizontalPadding)

                    if item.track.id != visibleItems.last?.track.id {
                        Divider()
                            .overlay(HumTheme.subtleDivider)
                            .padding(.leading, 74)
                    }
                }
            }
        }
    }

    // MARK: - Sections 3, 4, 5: Albums / Singles & EPs / Appears On Carousels

    private func releaseCarouselSection(
        title: String,
        releases: [AlbumSummary],
        explicitKeys: Set<String>,
        showKindSuffix: Bool
    ) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(title: title)

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 14) {
                    ForEach(releases, id: \.self) { release in
                        let isExplicit = isAlbumExplicit(release, explicitKeys: explicitKeys)
                        Button {
                            HumHaptics.lightTick()
                            onNavigate(.album(
                                album: release.album,
                                artist: release.artist ?? displayArtistName,
                                artworkHash: release.artworkHash,
                                year: release.year
                            ))
                        } label: {
                            VStack(alignment: .leading, spacing: 7) {
                                ArtworkImageView(
                                    artworkHash: release.artworkHash,
                                    cache: artworkCache,
                                    fetcher: fetcher,
                                    size: 154,
                                    cornerRadius: 12
                                )
                                .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 5)

                                HStack(alignment: .firstTextBaseline, spacing: 4) {
                                    Text(release.album)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)

                                    if isExplicit {
                                        ContentRatingBadgeView()
                                    }
                                }

                                Text(carouselSubtitle(for: release, showKindSuffix: showKindSuffix))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .frame(width: 154, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
            }
        }
    }

    // MARK: - Section 6: Similar Artists (>) Circular Real-Portrait Carousel

    private var similarArtistsSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            HumSectionHeader(
                title: "Similar Artists",
                showChevron: true,
                onTap: {
                    HumHaptics.lightTick()
                    isSimilarSheetPresented = true
                }
            )

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 16) {
                    ForEach(similarArtists) { similar in
                        Button {
                            HumHaptics.lightTick()
                            onNavigate(.artist(name: similar.displayName))
                        } label: {
                            VStack(spacing: 8) {
                                similarArtistAvatar(for: similar)
                                    .shadow(color: .black.opacity(0.30), radius: 10, x: 0, y: 5)

                                Text(similar.displayName)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.center)
                                    .frame(width: 104)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(similar.displayName)
                    }
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
            }
        }
    }

    @ViewBuilder
    private func similarArtistAvatar(for similar: SimilarArtist) -> some View {
        if similar.hasPortrait,
           let relativePath = similar.portraitUrl,
           let versionedURL = try? apiClient.urlBuilder.resolveArtistMediaURL(relativePath)
        {
            HumRemoteImage(
                source: .authenticatedURLWithArtworkFallback(
                    url: versionedURL,
                    fallbackArtworkHash: similar.fallbackArtworkHash
                ),
                cache: artworkCache,
                fetcher: fetcher,
                size: 104,
                isCircular: true,
                fallbackSystemImage: "music.mic",
                strokeOpacity: 0.16
            )
        } else {
            ArtistPortraitView(
                artistName: similar.displayName,
                fallbackArtworkHash: similar.fallbackArtworkHash,
                cache: artworkCache,
                fetcher: fetcher,
                size: 104
            )
        }
    }

    // MARK: - Section 7: All Tracks

    private func allTracksSection(detail: ArtistDetailData) -> some View {
        let showExpandedDefault = detail.topTracks.isEmpty
        let visibleTracks = (showExpandedDefault || isAllTracksExpanded)
            ? detail.tracks
            : Array(detail.tracks.prefix(5))
        let canToggle = !showExpandedDefault && detail.tracks.count > 5

        return VStack(alignment: .leading, spacing: 10) {
            HumSectionHeader(
                title: "All Tracks",
                subtitle: HumFormatting.trackCountLabel(detail.tracks.count),
                showChevron: canToggle,
                onTap: canToggle ? {
                    HumHaptics.selectionTick()
                    withAnimation(.spring(response: 0.34, dampingFraction: 0.84)) {
                        isAllTracksExpanded.toggle()
                    }
                } : nil
            ) {
                if canToggle {
                    Button {
                        HumHaptics.selectionTick()
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.84)) {
                            isAllTracksExpanded.toggle()
                        }
                    } label: {
                        Text(isAllTracksExpanded ? "Show Less" : "See All")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                            .frame(minHeight: 32)
                    }
                    .buttonStyle(.plain)
                }
            }

            LazyVStack(spacing: 0) {
                ForEach(visibleTracks) { track in
                    TrackRowView(
                        track: track,
                        artworkCache: artworkCache,
                        fetcher: fetcher,
                        isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                        isPlaying: audioEngine.isPlaying,
                        subtitleOverride: topTrackSubtitle(for: track),
                        onTap: {
                            audioEngine.play(
                                track: track,
                                in: detail.tracks,
                                contextSource: PlaybackContextSource(kind: .artist, label: displayArtistName)
                            )
                        },
                        actions: makeTrackActions(track)
                    )
                    .padding(.horizontal, HumTheme.horizontalPadding)

                    if track.id != visibleTracks.last?.id {
                        Divider()
                            .overlay(HumTheme.subtleDivider)
                            .padding(.leading, 74)
                    }
                }
            }
        }
    }

    // MARK: - Header Overflow Menu

    @ViewBuilder
    private var headerMenuItems: some View {
        if let detail {
            let playTracks = preferredPlayTracks(detail)
            if !playTracks.isEmpty {
                Button {
                    Task {
                        await playlistsViewModel.playCollection(
                            tracks: playTracks,
                            mode: .inOrder,
                            contextSource: PlaybackContextSource(kind: .artist, label: displayArtistName)
                        )
                    }
                } label: {
                    Label("Play Top Tracks", systemImage: "play.fill")
                }

                Button {
                    Task {
                        await playlistsViewModel.playCollection(
                            tracks: detail.tracks.isEmpty ? playTracks : detail.tracks,
                            mode: .shuffle,
                            contextSource: PlaybackContextSource(kind: .artist, label: displayArtistName)
                        )
                    }
                } label: {
                    Label("Shuffle All", systemImage: "shuffle")
                }

                Button {
                    Task {
                        await playlistsViewModel.playCollection(
                            tracks: detail.tracks.isEmpty ? playTracks : detail.tracks,
                            mode: .flowOrder(.smooth),
                            contextSource: PlaybackContextSource(kind: .artist, label: displayArtistName)
                        )
                    }
                } label: {
                    Label("Play with Smart Flow", systemImage: "waveform.path")
                }

                Divider()

                Button {
                    Task {
                        try? await libraryViewModel.startRadio(
                            seed: .artist(artist: displayArtistName),
                            label: "\(displayArtistName) Radio"
                        )
                    }
                } label: {
                    Label("Start Radio", systemImage: "dot.radiowaves.left.and.right")
                }
            }
        }

        Button {
            isBioSheetPresented = true
        } label: {
            Label("About \(displayArtistName)", systemImage: "info.circle")
        }

        Divider()

        Button {
            Task {
                await artworkCache.clearMissingArtistPortraits(forArtist: artistName)
                await loadDetail()
            }
        } label: {
            Label("Refresh", systemImage: "arrow.clockwise")
        }
    }

    // MARK: - Derived Properties & Helpers

    private var displayArtistName: String {
        detail?.media?.displayName ?? artistName
    }

    private var similarArtists: [SimilarArtist] {
        detail?.media?.similarArtists ?? []
    }

    private var shouldShowActiveHeroVideo: Bool {
        heroVideoAsset != nil && isHeroVideoReady && !heroVideoFailed && !reduceMotion
    }

    private func headerCollapseProgress(for heroHeight: CGFloat) -> CGFloat {
        min(1, max(0, (-scrollOffset - (heroHeight - 195)) / 85))
    }

    private var fallbackArtworkHash: String? {
        detail?.albums.first(where: { $0.artworkHash != nil })?.artworkHash
            ?? detail?.tracks.first(where: { $0.artworkHash != nil })?.artworkHash
    }

    private var totalDurationSeconds: Double {
        detail?.tracks.reduce(0) { $0 + $1.durationSeconds } ?? 0
    }

    private var heroMetadataLine: String? {
        guard let detail else { return nil }
        var parts: [String] = []
        if !detail.albums.isEmpty {
            parts.append(HumFormatting.albumCountLabel(detail.albums.count))
        }
        if !detail.tracks.isEmpty {
            parts.append(HumFormatting.trackCountLabel(detail.tracks.count))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var resolvedHeroBackdropURL: URL? {
        guard let media = detail?.media else { return nil }
        if media.hasHeroImage, let raw = media.heroImageUrl,
           let url = try? apiClient.urlBuilder.resolveArtistMediaURL(raw)
        {
            return url
        }
        if media.hasHeroImage,
           let url = try? apiClient.urlBuilder.artistHeroImageURL(artist: displayArtistName)
        {
            return url
        }
        if media.hasPortrait, let raw = media.portraitUrl,
           let url = try? apiClient.urlBuilder.resolveArtistMediaURL(raw)
        {
            return url
        }
        return nil
    }

    private var resolvedWordmarkURL: URL? {
        guard let media = detail?.media, media.hasWordmark else { return nil }
        if let raw = media.wordmarkUrl,
           let url = try? apiClient.urlBuilder.resolveArtistMediaURL(raw)
        {
            return url
        }
        return try? apiClient.urlBuilder.artistWordmarkURL(artist: displayArtistName)
    }

    private func preferredPlayTracks(_ detail: ArtistDetailData) -> [Track] {
        detail.topTracks.isEmpty ? detail.tracks : detail.topTracks.map(\.track)
    }

    private func topTrackSubtitle(for track: Track) -> String {
        var parts: [String] = []
        if let album = track.metadata.album?.trimmingCharacters(in: .whitespacesAndNewlines), !album.isEmpty {
            parts.append(album)
        }
        if let year = track.metadata.year {
            parts.append(String(year))
        }
        return parts.isEmpty ? HumFormatting.artistDisplay(for: track) : parts.joined(separator: " · ")
    }

    private func releaseMetadataLine(_ release: AlbumSummary) -> String {
        var parts = [HumFormatting.trackCountLabel(release.trackCount)]
        if release.totalDurationSeconds > 0 {
            parts.append(HumFormatting.duration(release.totalDurationSeconds))
        }
        return parts.joined(separator: " · ")
    }

    private func carouselSubtitle(for release: AlbumSummary, showKindSuffix: Bool) -> String {
        if showKindSuffix {
            let kind = ArtistDiscographyClassifier.classify(release).rawValue
            if let year = release.year {
                return "\(year) · \(kind)"
            }
            return kind
        }
        return release.year.map(String.init) ?? HumFormatting.trackCountLabel(release.trackCount)
    }

    private func explicitAlbumKeySet(for tracks: [Track]) -> Set<String> {
        var keys = Set<String>()
        for track in tracks where track.isExplicit {
            if let album = track.metadata.album?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
               !album.isEmpty
            {
                keys.insert(album)
            }
        }
        return keys
    }

    private func isAlbumExplicit(_ album: AlbumSummary, explicitKeys: Set<String>) -> Bool {
        explicitKeys.contains(album.album.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    private func playRelease(_ release: AlbumSummary, cachedArtistTracks: [Track]) {
        let localTracks = releaseTracks(for: release, from: cachedArtistTracks)
        if !localTracks.isEmpty && localTracks.count >= release.trackCount {
            Task {
                await playlistsViewModel.playCollection(
                    tracks: localTracks,
                    mode: .inOrder,
                    contextSource: PlaybackContextSource(kind: .album, label: release.album)
                )
            }
            return
        }
        Task {
            let fetched = (try? await libraryViewModel.loadAlbumTracks(
                album: release.album,
                artist: release.artist ?? displayArtistName
            )) ?? []
            let resolvedTracks = fetched.isEmpty ? localTracks : fetched
            guard !resolvedTracks.isEmpty else { return }
            await playlistsViewModel.playCollection(
                tracks: resolvedTracks,
                mode: .inOrder,
                contextSource: PlaybackContextSource(kind: .album, label: release.album)
            )
        }
    }

    private func queueRelease(_ release: AlbumSummary, playNext: Bool, cachedArtistTracks: [Track]) {
        Task {
            let localTracks = releaseTracks(for: release, from: cachedArtistTracks)
            var tracks = localTracks
            if localTracks.isEmpty || localTracks.count < release.trackCount {
                let fetched = (try? await libraryViewModel.loadAlbumTracks(
                    album: release.album,
                    artist: release.artist ?? displayArtistName
                )) ?? []
                if !fetched.isEmpty {
                    tracks = fetched
                }
            }
            guard !tracks.isEmpty else { return }
            if playNext {
                for track in tracks.reversed() {
                    audioEngine.playNext(track)
                }
            } else {
                for track in tracks {
                    audioEngine.addToQueue(track)
                }
            }
        }
    }

    private func releaseTracks(for release: AlbumSummary, from artistTracks: [Track]) -> [Track] {
        let targetAlbum = release.album.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return artistTracks
            .filter { ($0.metadata.album?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? "") == targetAlbum }
            .sortedInCanonicalAlbumOrder()
    }

    // MARK: - Data & Ambient Color Loading

    private func loadDetail() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let loaded = try await libraryViewModel.loadArtistDetail(artist: artistName)
            guard !Task.isCancelled else { return }
            detail = loaded

            if let hexColor = ArtworkAmbientColor.color(fromHex: loaded.media?.accentHex) {
                ambientColor = hexColor
            } else {
                let artHash = loaded.albums.first(where: { $0.artworkHash != nil })?.artworkHash
                    ?? loaded.tracks.first(where: { $0.artworkHash != nil })?.artworkHash
                ambientColor = await ArtworkAmbientColor.resolveAccentColor(
                    forHash: artHash,
                    cache: artworkCache,
                    fetcher: fetcher
                )
            }

            let nextVideoAsset = try? await apiClient.authenticatedHeroVideoAsset(
                forArtist: loaded.media?.displayName ?? artistName,
                media: loaded.media
            )
            if nextVideoAsset != heroVideoAsset {
                isHeroVideoReady = false
                heroVideoFailed = false
                heroVideoAsset = nextVideoAsset
            } else if heroVideoFailed, let retryAsset = nextVideoAsset {
                isHeroVideoReady = false
                heroVideoFailed = false
                heroVideoAsset = nil
                await Task.yield()
                heroVideoAsset = retryAsset
            }
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
