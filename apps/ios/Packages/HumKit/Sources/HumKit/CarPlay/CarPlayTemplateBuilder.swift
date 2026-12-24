import Foundation

/// Pure, deterministic CarPlay template builder and clamping engine shared across `HumApp`
/// and `HumKitTests`.
///
/// Guarantees:
/// - Every `CPListTemplate` section/item list is strictly clamped to `CarPlayLimits.maximumItemCount`
///   and `CarPlayLimits.maximumSectionCount` so CarPlay never truncates silently or throws.
/// - Cold-launch unauthenticated state resolves cleanly to a single clear item:
///   `"Open hum on iPhone to sign in"`.
/// - Offline / cellular dead-zone sessions automatically prioritize the **Offline** tab and build
///   every Offline bundle list strictly from local `OfflineStore` data with zero network calls.
/// - `CPNowPlayingTemplate` shows the **Switch DJ Set** button strictly when `hum` DJ is active,
///   alongside Like/Dislike (`Preference`) and `isUpNextButtonEnabled = true`.
public enum CarPlayTemplateBuilder {
    public static let unauthenticatedMessage = "Open hum on iPhone to sign in"
    public static let unauthenticatedDetail = "Sign in on your iPhone to access your library, hum DJ, and offline downloads."

    /// Driver-first ordering for Quick Vibes on CarPlay (`Car` first).
    public static let carPlayVibeOrder: [VibeId] = [
        .car,
        .hype,
        .chill,
        .focus,
        .lateNight,
        .gym,
        .flight,
    ]

    // MARK: - Root Presentation & Offline Prioritization

    /// Resolves whether CarPlay displays the unauthenticated notice or the 4-tab `CPTabBarTemplate`,
    /// prioritizing the **Offline** tab automatically when offline or in a cellular dead zone.
    public static func resolveRootPresentation(
        authState: CarPlayAuthSnapshot,
        isOnline: Bool,
        hasOfflineBundles: Bool
    ) -> CarPlayRootPresentation {
        switch authState {
        case .unauthenticated:
            return .unauthenticated(
                message: unauthenticatedMessage,
                detail: unauthenticatedDetail
            )

        case .offlineCached:
            return .tabBar(
                tabs: CarPlayTabId.allCases,
                selectedTab: hasOfflineBundles ? .offline : .home,
                isOfflinePrioritized: hasOfflineBundles
            )

        case .authenticated:
            let prioritizeOffline = !isOnline && hasOfflineBundles
            return .tabBar(
                tabs: CarPlayTabId.allCases,
                selectedTab: prioritizeOffline ? .offline : .home,
                isOfflinePrioritized: prioritizeOffline
            )
        }
    }

    public static func buildUnauthenticatedSections(
        limits: CarPlayLimits = CarPlayLimits()
    ) -> CarPlayListBuildResult<CarPlayUnauthenticatedAction> {
        let item = CarPlayListItemModel<CarPlayUnauthenticatedAction>(
            id: "unauthenticated-signin-notice",
            title: unauthenticatedMessage,
            subtitle: unauthenticatedDetail,
            systemImageName: "iphone.and.arrow.forward",
            accessory: .none,
            action: .retrySessionCheck
        )
        return clampSections([CarPlayListSectionModel(header: nil, items: [item])], limits: limits)
    }

    // MARK: - Universal Clamping & Paging

    /// Strictly clamps sections and items to `limits.maximumSectionCount` and `limits.maximumItemCount`.
    public static func clampSections<Action: Equatable & Sendable>(
        _ rawSections: [CarPlayListSectionModel<Action>],
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<Action> {
        let nonEmpty = rawSections.filter { !$0.items.isEmpty }
        let totalInputItems = nonEmpty.reduce(0) { $0 + $1.items.count }

        var clampedSections: [CarPlayListSectionModel<Action>] = []
        var remainingBudget = limits.maximumItemCount

        for section in nonEmpty {
            guard clampedSections.count < limits.maximumSectionCount, remainingBudget > 0 else {
                break
            }
            let slice = Array(section.items.prefix(remainingBudget))
            if !slice.isEmpty {
                clampedSections.append(CarPlayListSectionModel(header: section.header, items: slice))
                remainingBudget -= slice.count
            }
        }

        let includedCount = clampedSections.reduce(0) { $0 + $1.items.count }
        let omittedCount = max(0, totalInputItems - includedCount)
        return CarPlayListBuildResult(
            sections: clampedSections,
            totalItemCount: includedCount,
            wasClamped: omittedCount > 0,
            omittedItemCount: omittedCount
        )
    }

    /// Slices a flat list starting at `startOffset` within `maxItems`, reserving 1 slot at the end
    /// for a paging row whenever more items exist (or when a server `hasMoreServerPages` flag is true).
    public static func slicePage<Item>(
        _ items: [Item],
        startOffset: Int,
        maxItems: Int,
        hasMoreServerPages: Bool = false
    ) -> (pageItems: [Item], nextLocalOffset: Int?, remainingLocalCount: Int) {
        let safeOffset = max(0, min(startOffset, items.count))
        let safeCap = max(1, maxItems)
        let tail = Array(items.dropFirst(safeOffset))

        if tail.count > safeCap {
            if safeCap >= 2 {
                let takeCount = safeCap - 1
                let pageItems = Array(tail.prefix(takeCount))
                let nextOffset = safeOffset + takeCount
                let remaining = max(0, items.count - nextOffset)
                return (pageItems, nextOffset, remaining)
            }
            return (Array(tail.prefix(1)), nil, max(0, tail.count - 1))
        }

        if hasMoreServerPages && safeCap >= 2 && tail.count == safeCap {
            let takeCount = safeCap - 1
            let pageItems = Array(tail.prefix(takeCount))
            let nextOffset = safeOffset + takeCount
            let remaining = max(0, items.count - nextOffset)
            return (pageItems, nextOffset, remaining)
        }

        return (tail, nil, 0)
    }

    // MARK: - Tab 1: Home / hum DJ

    public static func buildHomeSections(
        feed: HomeFeedResponse?,
        isOnline: Bool,
        isDjActive: Bool,
        currentDjSet: DjSet?,
        isDjPivoting: Bool,
        activeTrackId: String?,
        familyMode: Bool,
        hasOfflineBundles: Bool,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayHomeAction> {
        guard isOnline else {
            var offlineItems: [CarPlayListItemModel<CarPlayHomeAction>] = []
            if hasOfflineBundles {
                offlineItems.append(
                    CarPlayListItemModel(
                        id: "home-go-offline",
                        title: "Open Offline Downloads",
                        subtitle: "Play downloaded music with zero signal",
                        systemImageName: "arrow.down.circle.fill",
                        accessory: .disclosure,
                        action: .openOfflineTab
                    )
                )
            } else {
                offlineItems.append(
                    CarPlayListItemModel(
                        id: "home-offline-empty",
                        title: "Offline Mode",
                        subtitle: "Download playlists on iPhone for offline listening",
                        systemImageName: "wifi.slash",
                        accessory: .none,
                        action: .none
                    )
                )
            }
            offlineItems.append(
                CarPlayListItemModel(
                    id: "home-retry-connection",
                    title: "Retry Connection",
                    subtitle: "Reconnect to your hum library",
                    systemImageName: "arrow.clockwise",
                    accessory: .none,
                    action: .retryConnection
                )
            )
            return clampSections(
                [CarPlayListSectionModel(header: "Offline", items: offlineItems)],
                limits: limits
            )
        }

        // Section 1: 1-tap hum DJ action (always visible at top of Home)
        let djItem: CarPlayListItemModel<CarPlayHomeAction>
        if isDjActive {
            let subtitle: String
            if isDjPivoting {
                subtitle = "Finding a fresh chapter…"
            } else if let set = currentDjSet {
                subtitle = "\(set.headline) · \(set.subtitle)"
            } else {
                subtitle = "Pivot to a fresh themed chapter"
            }
            djItem = CarPlayListItemModel(
                id: "home-dj-pivot",
                title: isDjPivoting ? "Switching Vibe…" : "Switch Vibe / Next Set",
                subtitle: subtitle,
                systemImageName: "arrow.triangle.2.circlepath",
                isPlaying: true,
                accessory: .none,
                action: .pivotDjSet
            )
        } else {
            djItem = CarPlayListItemModel(
                id: "home-dj-start",
                title: "Start hum DJ",
                subtitle: "Adaptive chapters tailored to right now",
                systemImageName: "sparkles",
                accessory: .none,
                action: .startDj
            )
        }

        // Section 2: Continue Listening (fail-closed FamilyMode filtering)
        let continueItems: [CarPlayListItemModel<CarPlayHomeAction>] = (feed?.recentlyPlayed ?? [])
            .compactMap { entry in
                switch entry {
                case let .track(track, _):
                    guard !track.isHiddenInFamilyMode(familyMode) else {
                        return nil
                    }
                    return CarPlayListItemModel(
                        id: "recent-track-\(track.id)",
                        title: track.metadata.title,
                        subtitle: artistDisplay(for: track),
                        artworkHash: track.artworkHash,
                        systemImageName: "music.note",
                        isExplicit: track.isExplicit,
                        isPlaying: track.id == activeTrackId,
                        accessory: .none,
                        action: .playRecentTrack(track)
                    )

                case let .album(album, _):
                    return CarPlayListItemModel(
                        id: "recent-album-\(album.artist ?? "")-\(album.album)",
                        title: album.album,
                        subtitle: album.artist ?? trackCountLabel(album.trackCount),
                        artworkHash: album.artworkHash,
                        systemImageName: "square.stack.fill",
                        accessory: .disclosure,
                        action: .openRecentAlbum(album)
                    )

                case let .playlist(playlist, _):
                    return CarPlayListItemModel(
                        id: "recent-playlist-\(playlist.id)",
                        title: playlist.name,
                        subtitle: trackCountLabel(playlist.trackCount),
                        artworkHash: playlist.coverImageHash ?? playlist.mosaicArtworkHashes.first,
                        systemImageName: "rectangle.stack.fill",
                        accessory: .disclosure,
                        action: .openRecentPlaylist(playlist)
                    )
                }
            }

        // Section 3: Quick Vibes (Car first)
        let sortedVibes = sortVibesForCarPlay(feed?.vibes ?? [])
        let vibeItems: [CarPlayListItemModel<CarPlayHomeAction>] = sortedVibes.map { card in
            CarPlayListItemModel(
                id: "home-vibe-\(card.vibe.id.rawValue)",
                title: card.vibe.label,
                subtitle: "\(card.vibe.subtitle) · \(trackCountLabel(card.trackCount))",
                systemImageName: vibeSystemImageName(card.vibe.icon),
                accessory: .none,
                action: .playVibe(card.vibe)
            )
        }

        // Budget allocation so hum DJ, Continue Listening, and Quick Vibes all fit cleanly inside
        // tight head-unit caps (e.g. 12 items) without starving Quick Vibes.
        let remainingAfterDj = max(0, limits.maximumItemCount - 1)
        let maxContinue: Int
        let maxVibes: Int
        if !continueItems.isEmpty && !vibeItems.isEmpty {
            let desiredVibes = min(vibeItems.count, max(1, remainingAfterDj - min(continueItems.count, 4)))
            maxVibes = min(vibeItems.count, max(min(vibeItems.count, 7), desiredVibes))
            let reservedForVibes = min(maxVibes, max(1, remainingAfterDj / 2))
            maxContinue = min(continueItems.count, max(1, min(4, remainingAfterDj - reservedForVibes)))
        } else if !continueItems.isEmpty {
            maxContinue = min(continueItems.count, remainingAfterDj)
            maxVibes = 0
        } else {
            maxContinue = 0
            maxVibes = min(vibeItems.count, remainingAfterDj)
        }

        var sections: [CarPlayListSectionModel<CarPlayHomeAction>] = [
            CarPlayListSectionModel(header: "hum DJ", items: [djItem]),
        ]
        if maxContinue > 0 && limits.maximumSectionCount >= 2 {
            sections.append(
                CarPlayListSectionModel(
                    header: "Continue Listening",
                    items: Array(continueItems.prefix(maxContinue))
                )
            )
        }
        if maxVibes > 0 && limits.maximumSectionCount >= 3 {
            let vibeBudget = max(0, limits.maximumItemCount - 1 - min(maxContinue, continueItems.count))
            let cappedVibes = Array(vibeItems.prefix(min(maxVibes, vibeBudget)))
            if !cappedVibes.isEmpty {
                sections.append(CarPlayListSectionModel(header: "Quick Vibes", items: cappedVibes))
            }
        }

        return clampSections(sections, limits: limits)
    }

    // MARK: - Tab 2: Library

    public static func buildLibraryRootSections(
        isOnline: Bool,
        likedTotalCount: Int?,
        artistsTotalCount: Int?,
        albumsTotalCount: Int?,
        hasOfflineBundles: Bool,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayLibraryAction> {
        guard isOnline else {
            var items: [CarPlayListItemModel<CarPlayLibraryAction>] = []
            if hasOfflineBundles {
                items.append(
                    CarPlayListItemModel(
                        id: "library-go-offline",
                        title: "Open Offline Downloads",
                        subtitle: "Browse downloaded music without cellular signal",
                        systemImageName: "arrow.down.circle.fill",
                        accessory: .disclosure,
                        action: .openOfflineTab
                    )
                )
            }
            items.append(
                CarPlayListItemModel(
                    id: "library-retry-connection",
                    title: "Retry Connection",
                    subtitle: "Library browsing requires a server connection",
                    systemImageName: "arrow.clockwise",
                    accessory: .none,
                    action: .retryConnection
                )
            )
            return clampSections([CarPlayListSectionModel(header: "Offline", items: items)], limits: limits)
        }

        let likedSubtitle = likedTotalCount.map { trackCountLabel($0) } ?? "Your liked tracks"
        let artistsSubtitle = artistsTotalCount.map { "\($0) artists" } ?? "Browse by artist"
        let albumsSubtitle = albumsTotalCount.map { albumCountLabel($0) } ?? "Browse by album"

        let items: [CarPlayListItemModel<CarPlayLibraryAction>] = [
            CarPlayListItemModel(
                id: "library-liked-tracks",
                title: "Liked Tracks",
                subtitle: likedSubtitle,
                systemImageName: "heart.fill",
                accessory: .disclosure,
                action: .openLikedTracks
            ),
            CarPlayListItemModel(
                id: "library-shuffle-liked",
                title: "Shuffle Liked Tracks",
                subtitle: "1-tap shuffle playback",
                systemImageName: "shuffle",
                accessory: .none,
                action: .shuffleLikedTracks
            ),
            CarPlayListItemModel(
                id: "library-artists",
                title: "Artists",
                subtitle: artistsSubtitle,
                systemImageName: "music.mic",
                accessory: .disclosure,
                action: .openArtists
            ),
            CarPlayListItemModel(
                id: "library-albums",
                title: "Albums",
                subtitle: albumsSubtitle,
                systemImageName: "square.stack.fill",
                accessory: .disclosure,
                action: .openAlbums
            ),
        ]

        return clampSections([CarPlayListSectionModel(header: nil, items: items)], limits: limits)
    }

    public static func buildTrackDrilldownSections(
        tracks: [Track],
        activeTrackId: String?,
        familyMode: Bool,
        startOffset: Int = 0,
        nextServerCursor: String? = nil,
        showPlayControls: Bool = true,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayLibraryAction> {
        let safeTracks = AudioStreamResolver.filterPlayableTracks(tracks, familyMode: familyMode)
        guard !safeTracks.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayLibraryAction>(
                id: "library-tracks-empty",
                title: familyMode ? "No Family Mode Tracks Available" : "No Tracks Available",
                subtitle: nil,
                systemImageName: "music.note",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        let includeControls = showPlayControls && startOffset == 0 && limits.maximumItemCount >= 3 && limits.maximumSectionCount >= 2
        let controlsCount = includeControls ? 2 : 0
        let trackBudget = max(1, limits.maximumItemCount - controlsCount)

        let sliced = slicePage(
            safeTracks,
            startOffset: startOffset,
            maxItems: trackBudget,
            hasMoreServerPages: nextServerCursor != nil
        )

        var trackRows: [CarPlayListItemModel<CarPlayLibraryAction>] = sliced.pageItems.map { track in
            CarPlayListItemModel(
                id: "lib-track-\(track.id)",
                title: track.metadata.title,
                subtitle: artistAndAlbumSubtitle(for: track),
                artworkHash: track.artworkHash,
                systemImageName: "music.note",
                isExplicit: track.isExplicit,
                isPlaying: track.id == activeTrackId,
                accessory: .none,
                action: .playTrack(trackId: track.id)
            )
        }

        if let nextOffset = sliced.nextLocalOffset {
            trackRows.append(
                CarPlayListItemModel(
                    id: "lib-tracks-more-local-\(nextOffset)",
                    title: "More Tracks…",
                    subtitle: "\(sliced.remainingLocalCount) more",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextLocalPage(startOffset: nextOffset)
                )
            )
        } else if let cursor = nextServerCursor, trackRows.count < trackBudget {
            trackRows.append(
                CarPlayListItemModel(
                    id: "lib-tracks-more-server-\(cursor)",
                    title: "More Tracks…",
                    subtitle: "Load next page",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextServerPage(cursor: cursor)
                )
            )
        }

        var sections: [CarPlayListSectionModel<CarPlayLibraryAction>] = []
        if includeControls {
            sections.append(
                CarPlayListSectionModel(
                    header: nil,
                    items: [
                        CarPlayListItemModel(
                            id: "lib-tracks-play-all",
                            title: "Play All",
                            subtitle: trackCountLabel(safeTracks.count),
                            systemImageName: "play.fill",
                            accessory: .none,
                            action: .playAllTracks
                        ),
                        CarPlayListItemModel(
                            id: "lib-tracks-shuffle-all",
                            title: "Shuffle",
                            subtitle: "Shuffle \(trackCountLabel(safeTracks.count))",
                            systemImageName: "shuffle",
                            accessory: .none,
                            action: .shuffleAllTracks
                        ),
                    ]
                )
            )
        }
        sections.append(CarPlayListSectionModel(header: includeControls ? "Tracks" : nil, items: trackRows))

        return clampSections(sections, limits: limits)
    }

    public static func buildArtistsSections(
        artists: [ArtistSummary],
        startOffset: Int = 0,
        nextServerCursor: String? = nil,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayLibraryAction> {
        guard !artists.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayLibraryAction>(
                id: "library-artists-empty",
                title: "No Artists",
                systemImageName: "music.mic",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        let sliced = slicePage(
            artists,
            startOffset: startOffset,
            maxItems: limits.maximumItemCount,
            hasMoreServerPages: nextServerCursor != nil
        )

        var rows: [CarPlayListItemModel<CarPlayLibraryAction>] = sliced.pageItems.map { artist in
            CarPlayListItemModel(
                id: "artist-\(artist.artist)",
                title: artist.artist,
                subtitle: "\(albumCountLabel(artist.albumCount)) · \(trackCountLabel(artist.trackCount))",
                artworkHash: artist.artworkHash,
                systemImageName: "music.mic",
                accessory: .disclosure,
                action: .openArtist(artist)
            )
        }

        if let nextOffset = sliced.nextLocalOffset {
            rows.append(
                CarPlayListItemModel(
                    id: "artists-more-local-\(nextOffset)",
                    title: "More Artists…",
                    subtitle: "\(sliced.remainingLocalCount) more",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextLocalPage(startOffset: nextOffset)
                )
            )
        } else if let cursor = nextServerCursor, rows.count < limits.maximumItemCount {
            rows.append(
                CarPlayListItemModel(
                    id: "artists-more-server-\(cursor)",
                    title: "More Artists…",
                    subtitle: "Load next page",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextServerPage(cursor: cursor)
                )
            )
        }

        return clampSections([CarPlayListSectionModel(header: nil, items: rows)], limits: limits)
    }

    public static func buildAlbumsSections(
        albums: [AlbumSummary],
        startOffset: Int = 0,
        nextServerCursor: String? = nil,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayLibraryAction> {
        guard !albums.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayLibraryAction>(
                id: "library-albums-empty",
                title: "No Albums",
                systemImageName: "square.stack.fill",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        let sliced = slicePage(
            albums,
            startOffset: startOffset,
            maxItems: limits.maximumItemCount,
            hasMoreServerPages: nextServerCursor != nil
        )

        var rows: [CarPlayListItemModel<CarPlayLibraryAction>] = sliced.pageItems.map { album in
            let artistText = album.artist?.trimmingCharacters(in: .whitespacesAndNewlines)
            let subtitle: String
            if let artistText, !artistText.isEmpty {
                subtitle = "\(artistText) · \(trackCountLabel(album.trackCount))"
            } else {
                subtitle = trackCountLabel(album.trackCount)
            }
            return CarPlayListItemModel(
                id: "album-\(album.artist ?? "")-\(album.album)",
                title: album.album,
                subtitle: subtitle,
                artworkHash: album.artworkHash,
                systemImageName: "square.stack.fill",
                accessory: .disclosure,
                action: .openAlbum(album)
            )
        }

        if let nextOffset = sliced.nextLocalOffset {
            rows.append(
                CarPlayListItemModel(
                    id: "albums-more-local-\(nextOffset)",
                    title: "More Albums…",
                    subtitle: "\(sliced.remainingLocalCount) more",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextLocalPage(startOffset: nextOffset)
                )
            )
        } else if let cursor = nextServerCursor, rows.count < limits.maximumItemCount {
            rows.append(
                CarPlayListItemModel(
                    id: "albums-more-server-\(cursor)",
                    title: "More Albums…",
                    subtitle: "Load next page",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextServerPage(cursor: cursor)
                )
            )
        }

        return clampSections([CarPlayListSectionModel(header: nil, items: rows)], limits: limits)
    }

    public static func buildArtistDetailSections(
        detail: ArtistDetailData,
        activeTrackId: String?,
        familyMode: Bool,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayLibraryAction> {
        let safeTracks = AudioStreamResolver.filterPlayableTracks(detail.tracks, familyMode: familyMode)
        let safeTopTracks = detail.topTracks
            .map(\.track)
            .filter { !$0.isHiddenInFamilyMode(familyMode) }
        let displayTracks = safeTopTracks.isEmpty ? safeTracks : safeTopTracks

        guard !displayTracks.isEmpty || !detail.albums.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayLibraryAction>(
                id: "artist-detail-empty",
                title: "No Tracks Available",
                systemImageName: "music.note",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        var sections: [CarPlayListSectionModel<CarPlayLibraryAction>] = []
        var usedItems = 0

        if !safeTracks.isEmpty && limits.maximumItemCount >= 2 {
            let controls: [CarPlayListItemModel<CarPlayLibraryAction>] = [
                CarPlayListItemModel(
                    id: "artist-play-all",
                    title: "Play All",
                    subtitle: trackCountLabel(safeTracks.count),
                    systemImageName: "play.fill",
                    accessory: .none,
                    action: .playAllTracks
                ),
                CarPlayListItemModel(
                    id: "artist-shuffle-all",
                    title: "Shuffle",
                    subtitle: "Shuffle \(detail.artist)",
                    systemImageName: "shuffle",
                    accessory: .none,
                    action: .shuffleAllTracks
                ),
            ]
            sections.append(CarPlayListSectionModel(header: nil, items: controls))
            usedItems += controls.count
        }

        let remainingBudget = max(0, limits.maximumItemCount - usedItems)
        let albumBudget: Int
        if !detail.albums.isEmpty && !displayTracks.isEmpty && limits.maximumSectionCount >= 3 {
            albumBudget = min(detail.albums.count, max(1, remainingBudget / 2))
        } else if !detail.albums.isEmpty {
            albumBudget = min(detail.albums.count, remainingBudget)
        } else {
            albumBudget = 0
        }

        if albumBudget > 0 {
            let albumRows = detail.albums.prefix(albumBudget).map { album in
                CarPlayListItemModel<CarPlayLibraryAction>(
                    id: "artist-album-\(album.album)",
                    title: album.album,
                    subtitle: album.year.map { "\($0) · \(trackCountLabel(album.trackCount))" }
                        ?? trackCountLabel(album.trackCount),
                    artworkHash: album.artworkHash,
                    systemImageName: "square.stack.fill",
                    accessory: .disclosure,
                    action: .openAlbum(album)
                )
            }
            sections.append(CarPlayListSectionModel(header: "Albums", items: Array(albumRows)))
            usedItems += albumRows.count
        }

        let trackBudget = max(0, limits.maximumItemCount - usedItems)
        if trackBudget > 0 && !displayTracks.isEmpty {
            let trackRows = displayTracks.prefix(trackBudget).map { track in
                CarPlayListItemModel<CarPlayLibraryAction>(
                    id: "artist-track-\(track.id)",
                    title: track.metadata.title,
                    subtitle: track.metadata.album ?? artistDisplay(for: track),
                    artworkHash: track.artworkHash,
                    systemImageName: "music.note",
                    isExplicit: track.isExplicit,
                    isPlaying: track.id == activeTrackId,
                    accessory: .none,
                    action: .playTrack(trackId: track.id)
                )
            }
            let header = safeTopTracks.isEmpty ? "Tracks" : "Top Tracks"
            sections.append(CarPlayListSectionModel(header: header, items: Array(trackRows)))
        }

        return clampSections(sections, limits: limits)
    }

    // MARK: - Tab 3: Playlists (Manual Playlists, SmartPlaylists, Vibes)

    /// Builds Tab 3 with balanced section budgets so Manual `Playlist`s, `SmartPlaylist`s, and
    /// `Vibe`s are all reachable even on strict 12-item head units.
    public static func buildPlaylistsRootSections(
        isOnline: Bool,
        playlists: [Playlist],
        smartPlaylists: [SmartPlaylist],
        vibes: [HomeVibeCard],
        hasOfflineBundles: Bool,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayPlaylistsAction> {
        guard isOnline else {
            var items: [CarPlayListItemModel<CarPlayPlaylistsAction>] = []
            if hasOfflineBundles {
                items.append(
                    CarPlayListItemModel(
                        id: "playlists-go-offline",
                        title: "Open Offline Downloads",
                        subtitle: "Play downloaded playlists offline",
                        systemImageName: "arrow.down.circle.fill",
                        accessory: .disclosure,
                        action: .openOfflineTab
                    )
                )
            }
            items.append(
                CarPlayListItemModel(
                    id: "playlists-retry-connection",
                    title: "Retry Connection",
                    subtitle: "Reconnect to browse online playlists",
                    systemImageName: "arrow.clockwise",
                    accessory: .none,
                    action: .retryConnection
                )
            )
            return clampSections([CarPlayListSectionModel(header: "Offline", items: items)], limits: limits)
        }

        let sortedVibes = sortVibesForCarPlay(vibes)
        let manualRows = playlists.map { makePlaylistRow($0) }
        let smartRows = smartPlaylists.map { makeSmartPlaylistRow($0) }
        let vibeRows = sortedVibes.map { makeVibeRow($0) }

        if manualRows.isEmpty && smartRows.isEmpty && vibeRows.isEmpty {
            let empty = CarPlayListItemModel<CarPlayPlaylistsAction>(
                id: "playlists-empty",
                title: "No Playlists Yet",
                subtitle: "Create playlists on iPhone or desktop",
                systemImageName: "rectangle.stack",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        struct RawBucket {
            let header: String
            let rows: [CarPlayListItemModel<CarPlayPlaylistsAction>]
            let moreId: String
            let moreTitle: String
            let moreAction: CarPlayPlaylistsAction
        }

        let buckets: [RawBucket] = [
            RawBucket(
                header: "Playlists",
                rows: manualRows,
                moreId: "playlists-all-manual",
                moreTitle: "All Playlists…",
                moreAction: .openAllPlaylists
            ),
            RawBucket(
                header: "Smart Playlists",
                rows: smartRows,
                moreId: "playlists-all-smart",
                moreTitle: "All Smart Playlists…",
                moreAction: .openAllSmartPlaylists
            ),
            RawBucket(
                header: "Vibes",
                rows: vibeRows,
                moreId: "playlists-all-vibes",
                moreTitle: "All Vibes…",
                moreAction: .openAllVibes
            ),
        ].filter { !$0.rows.isEmpty }

        let activeBucketCount = min(buckets.count, limits.maximumSectionCount)
        let activeBuckets = Array(buckets.prefix(activeBucketCount))
        let totalRawCount = activeBuckets.reduce(0) { $0 + $1.rows.count }

        if totalRawCount <= limits.maximumItemCount {
            let sections = activeBuckets.map { CarPlayListSectionModel(header: $0.header, items: $0.rows) }
            return clampSections(sections, limits: limits)
        }

        // Fair-share allocation so no category is starved out when `maximumItemCount` is small.
        var allocations = Array(repeating: 0, count: activeBuckets.count)
        var remaining = limits.maximumItemCount

        // First pass: guarantee at least 1 slot per active section while budget allows.
        for index in activeBuckets.indices where remaining > 0 {
            allocations[index] = 1
            remaining -= 1
        }
        // Round-robin distribute remaining slots proportionally up to each bucket's natural size.
        var madeProgress = true
        while remaining > 0 && madeProgress {
            madeProgress = false
            for index in activeBuckets.indices where remaining > 0 {
                if allocations[index] < activeBuckets[index].rows.count {
                    allocations[index] += 1
                    remaining -= 1
                    madeProgress = true
                }
            }
        }

        var sections: [CarPlayListSectionModel<CarPlayPlaylistsAction>] = []
        for (index, bucket) in activeBuckets.enumerated() {
            let quota = allocations[index]
            guard quota > 0 else { continue }
            if bucket.rows.count <= quota {
                sections.append(CarPlayListSectionModel(header: bucket.header, items: bucket.rows))
            } else if quota >= 2 {
                var items = Array(bucket.rows.prefix(quota - 1))
                items.append(
                    CarPlayListItemModel(
                        id: bucket.moreId,
                        title: bucket.moreTitle,
                        subtitle: "\(bucket.rows.count) total",
                        systemImageName: "ellipsis.circle",
                        accessory: .disclosure,
                        action: bucket.moreAction
                    )
                )
                sections.append(CarPlayListSectionModel(header: bucket.header, items: items))
            } else {
                // Quota == 1: turn the single slot into a drill-down into all items of that category.
                let single = CarPlayListItemModel<CarPlayPlaylistsAction>(
                    id: bucket.moreId,
                    title: bucket.moreTitle,
                    subtitle: "\(bucket.rows.count) total",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: bucket.moreAction
                )
                sections.append(CarPlayListSectionModel(header: bucket.header, items: [single]))
            }
        }

        return clampSections(sections, limits: limits)
    }

    public static func buildPlaylistsCategorySections(
        playlists: [Playlist],
        startOffset: Int = 0,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayPlaylistsAction> {
        buildPagedPlaylistCategory(
            rows: playlists.map { makePlaylistRow($0) },
            startOffset: startOffset,
            moreTitle: "More Playlists…",
            limits: limits
        )
    }

    public static func buildSmartPlaylistsCategorySections(
        smartPlaylists: [SmartPlaylist],
        startOffset: Int = 0,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayPlaylistsAction> {
        buildPagedPlaylistCategory(
            rows: smartPlaylists.map { makeSmartPlaylistRow($0) },
            startOffset: startOffset,
            moreTitle: "More Smart Playlists…",
            limits: limits
        )
    }

    public static func buildVibesCategorySections(
        vibes: [HomeVibeCard],
        startOffset: Int = 0,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayPlaylistsAction> {
        buildPagedPlaylistCategory(
            rows: sortVibesForCarPlay(vibes).map { makeVibeRow($0) },
            startOffset: startOffset,
            moreTitle: "More Vibes…",
            limits: limits
        )
    }

    public static func buildPlaylistCollectionTracksSections(
        tracks: [Track],
        activeTrackId: String?,
        familyMode: Bool,
        startOffset: Int = 0,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayPlaylistsAction> {
        let safeTracks = AudioStreamResolver.filterPlayableTracks(tracks, familyMode: familyMode)
        guard !safeTracks.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayPlaylistsAction>(
                id: "playlist-tracks-empty",
                title: familyMode ? "No Family Mode Tracks Available" : "No Tracks",
                systemImageName: "music.note",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        let includeControls = startOffset == 0 && limits.maximumItemCount >= 3 && limits.maximumSectionCount >= 2
        let controlsCount = includeControls ? 2 : 0
        let trackBudget = max(1, limits.maximumItemCount - controlsCount)

        let sliced = slicePage(safeTracks, startOffset: startOffset, maxItems: trackBudget)
        var trackRows: [CarPlayListItemModel<CarPlayPlaylistsAction>] = sliced.pageItems.map { track in
            CarPlayListItemModel(
                id: "pl-track-\(track.id)",
                title: track.metadata.title,
                subtitle: artistAndAlbumSubtitle(for: track),
                artworkHash: track.artworkHash,
                systemImageName: "music.note",
                isExplicit: track.isExplicit,
                isPlaying: track.id == activeTrackId,
                accessory: .none,
                action: .playTrack(trackId: track.id)
            )
        }

        if let nextOffset = sliced.nextLocalOffset {
            trackRows.append(
                CarPlayListItemModel(
                    id: "pl-tracks-more-\(nextOffset)",
                    title: "More Tracks…",
                    subtitle: "\(sliced.remainingLocalCount) more",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextLocalPage(startOffset: nextOffset)
                )
            )
        }

        var sections: [CarPlayListSectionModel<CarPlayPlaylistsAction>] = []
        if includeControls {
            sections.append(
                CarPlayListSectionModel(
                    header: nil,
                    items: [
                        CarPlayListItemModel(
                            id: "pl-play-all",
                            title: "Play",
                            subtitle: trackCountLabel(safeTracks.count),
                            systemImageName: "play.fill",
                            accessory: .none,
                            action: .playCollectionInOrder
                        ),
                        CarPlayListItemModel(
                            id: "pl-shuffle-all",
                            title: "Shuffle",
                            subtitle: "Shuffle \(trackCountLabel(safeTracks.count))",
                            systemImageName: "shuffle",
                            accessory: .none,
                            action: .shuffleCollection
                        ),
                    ]
                )
            )
        }
        sections.append(CarPlayListSectionModel(header: includeControls ? "Tracks" : nil, items: trackRows))
        return clampSections(sections, limits: limits)
    }

    // MARK: - Tab 4: Offline (100% Local, Zero Network Calls)

    /// Builds Tab 4 strictly from local `OfflineStore` summaries.
    /// Ready bundles are prioritized first, followed by partially cached bundles with playable tracks.
    public static func buildOfflineRootSections(
        bundles: [CarPlayOfflineBundleSummary],
        startOffset: Int = 0,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayOfflineAction> {
        let playableBundles = bundles
            .filter { $0.playableTrackCount > 0 }
            .sorted { lhs, rhs in
                if lhs.bundle.isReady != rhs.bundle.isReady {
                    return lhs.bundle.isReady && !rhs.bundle.isReady
                }
                if lhs.bundle.updatedAt != rhs.bundle.updatedAt {
                    return lhs.bundle.updatedAt > rhs.bundle.updatedAt
                }
                return lhs.bundle.name.localizedCaseInsensitiveCompare(rhs.bundle.name) == .orderedAscending
            }

        guard !playableBundles.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayOfflineAction>(
                id: "offline-empty",
                title: "No Offline Downloads",
                subtitle: "Download playlists, vibes, or albums on iPhone for offline playback",
                systemImageName: "arrow.down.circle",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        let sliced = slicePage(playableBundles, startOffset: startOffset, maxItems: limits.maximumItemCount)
        var rows: [CarPlayListItemModel<CarPlayOfflineAction>] = sliced.pageItems.map { summary in
            let bundle = summary.bundle
            let statusLabel: String
            if bundle.isReady {
                statusLabel = "\(bundle.kind.displayName) · \(trackCountLabel(summary.playableTrackCount))"
            } else {
                statusLabel = "\(bundle.kind.displayName) · \(summary.playableTrackCount)/\(bundle.trackIds.count) offline"
            }
            return CarPlayListItemModel(
                id: "offline-bundle-\(bundle.id)",
                title: bundle.name,
                subtitle: statusLabel,
                artworkHash: bundle.artworkHash,
                systemImageName: offlineBundleSystemImageName(bundle.kind),
                accessory: .disclosure,
                action: .openBundle(bundleId: bundle.id)
            )
        }

        if let nextOffset = sliced.nextLocalOffset {
            rows.append(
                CarPlayListItemModel(
                    id: "offline-bundles-more-\(nextOffset)",
                    title: "More Offline Downloads…",
                    subtitle: "\(sliced.remainingLocalCount) more",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextLocalPage(startOffset: nextOffset)
                )
            )
        }

        return clampSections([CarPlayListSectionModel(header: "Downloaded", items: rows)], limits: limits)
    }

    public static func buildOfflineBundleDetailSections(
        bundle: StoredOfflineBundle,
        playableTracks: [Track],
        activeTrackId: String?,
        familyMode: Bool,
        startOffset: Int = 0,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayOfflineAction> {
        let safeTracks = AudioStreamResolver.filterPlayableTracks(playableTracks, familyMode: familyMode)
        guard !safeTracks.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayOfflineAction>(
                id: "offline-bundle-empty-\(bundle.id)",
                title: familyMode ? "No Family Mode Offline Tracks" : "No Downloaded Tracks Ready",
                subtitle: nil,
                systemImageName: "arrow.down.circle",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        let includeControls = startOffset == 0 && limits.maximumItemCount >= 3 && limits.maximumSectionCount >= 2
        let controlsCount = includeControls ? 2 : 0
        let trackBudget = max(1, limits.maximumItemCount - controlsCount)

        let sliced = slicePage(safeTracks, startOffset: startOffset, maxItems: trackBudget)
        var trackRows: [CarPlayListItemModel<CarPlayOfflineAction>] = sliced.pageItems.map { track in
            CarPlayListItemModel(
                id: "offline-track-\(bundle.id)-\(track.id)",
                title: track.metadata.title,
                subtitle: artistAndAlbumSubtitle(for: track),
                artworkHash: track.artworkHash,
                systemImageName: "music.note",
                isExplicit: track.isExplicit,
                isPlaying: track.id == activeTrackId,
                accessory: .downloaded,
                action: .playOfflineTrack(bundleId: bundle.id, trackId: track.id)
            )
        }

        if let nextOffset = sliced.nextLocalOffset {
            trackRows.append(
                CarPlayListItemModel(
                    id: "offline-tracks-more-\(bundle.id)-\(nextOffset)",
                    title: "More Tracks…",
                    subtitle: "\(sliced.remainingLocalCount) more",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextLocalPage(startOffset: nextOffset)
                )
            )
        }

        var sections: [CarPlayListSectionModel<CarPlayOfflineAction>] = []
        if includeControls {
            sections.append(
                CarPlayListSectionModel(
                    header: nil,
                    items: [
                        CarPlayListItemModel(
                            id: "offline-play-\(bundle.id)",
                            title: "Play Offline",
                            subtitle: trackCountLabel(safeTracks.count),
                            systemImageName: "play.fill",
                            accessory: .none,
                            action: .playBundleInOrder(bundleId: bundle.id)
                        ),
                        CarPlayListItemModel(
                            id: "offline-shuffle-\(bundle.id)",
                            title: "Shuffle Offline",
                            subtitle: "Shuffle \(trackCountLabel(safeTracks.count))",
                            systemImageName: "shuffle",
                            accessory: .none,
                            action: .shuffleBundle(bundleId: bundle.id)
                        ),
                    ]
                )
            )
        }
        sections.append(CarPlayListSectionModel(header: includeControls ? "Tracks" : nil, items: trackRows))
        return clampSections(sections, limits: limits)
    }

    // MARK: - CarPlay Now Playing & Up Next Queue

    /// Builds the `CPNowPlayingTemplate.shared` configuration snapshot:
    /// - Like & Dislike `CPNowPlayingButton`s reflecting current `Preference`
    /// - Switch DJ Set button **strictly visible only when `isDjActive == true`**
    /// - `isUpNextButtonEnabled = true` whenever a Track is loaded
    public static func buildNowPlayingState(
        currentTrack: Track?,
        isDjActive: Bool,
        isDjPivoting: Bool,
        upNextCount: Int
    ) -> CarPlayNowPlayingState {
        guard let track = currentTrack else {
            return .idle
        }

        var buttons: [CarPlayNowPlayingButtonKind] = [
            .like(isSelected: track.preference == .liked),
            .dislike(isSelected: track.preference == .disliked),
        ]

        if isDjActive {
            buttons.append(.switchDjSet(isPivoting: isDjPivoting))
        }

        let upNextTitle = upNextCount > 0 ? "Up Next (\(upNextCount))" : "Up Next"
        return CarPlayNowPlayingState(
            trackId: track.id,
            artworkHash: track.artworkHash,
            buttons: buttons,
            isUpNextButtonEnabled: true,
            upNextTitle: upNextTitle,
            isDjPivotVisible: isDjActive
        )
    }

    /// Builds the live `PlaybackQueue` list shown when the driver taps Up Next in CarPlay Now Playing.
    public static func buildUpNextSections(
        queueState: PlaybackQueueState,
        tracksById: [String: Track],
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayUpNextAction> {
        let manualStartIndex = queueState.queue.currentIndex + 1
        let manualRows: [CarPlayListItemModel<CarPlayUpNextAction>] = queueState.manualTrackIds
            .enumerated()
            .compactMap { offset, trackId in
                guard let track = tracksById[trackId] else {
                    return nil
                }
                let queueIndex = manualStartIndex + offset
                return CarPlayListItemModel(
                    id: "upnext-manual-\(queueIndex)-\(track.id)",
                    title: track.metadata.title,
                    subtitle: artistAndAlbumSubtitle(for: track),
                    artworkHash: track.artworkHash,
                    systemImageName: "music.note",
                    isExplicit: track.isExplicit,
                    accessory: .none,
                    action: .jumpToQueueIndex(queueIndex)
                )
            }

        let contextStartIndex = manualStartIndex + queueState.manualTrackIds.count
        let contextRows: [CarPlayListItemModel<CarPlayUpNextAction>] = queueState.contextTrackIds
            .enumerated()
            .compactMap { offset, trackId in
                guard let track = tracksById[trackId] else {
                    return nil
                }
                let queueIndex = contextStartIndex + offset
                return CarPlayListItemModel(
                    id: "upnext-context-\(queueIndex)-\(track.id)",
                    title: track.metadata.title,
                    subtitle: artistAndAlbumSubtitle(for: track),
                    artworkHash: track.artworkHash,
                    systemImageName: "music.note",
                    isExplicit: track.isExplicit,
                    accessory: .none,
                    action: .jumpToQueueIndex(queueIndex)
                )
            }

        guard !manualRows.isEmpty || !contextRows.isEmpty else {
            let empty = CarPlayListItemModel<CarPlayUpNextAction>(
                id: "upnext-empty",
                title: "End of Queue",
                subtitle: "Pick another track or start hum DJ",
                systemImageName: "music.note.list",
                accessory: .none,
                action: .none
            )
            return clampSections([CarPlayListSectionModel(header: nil, items: [empty])], limits: limits)
        }

        var sections: [CarPlayListSectionModel<CarPlayUpNextAction>] = []
        if !manualRows.isEmpty {
            sections.append(CarPlayListSectionModel(header: "Next in Queue", items: manualRows))
        }
        if !contextRows.isEmpty {
            let header: String
            if let label = queueState.contextSource?.label,
               !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            {
                header = "Continue Playing From \(label)"
            } else {
                header = "Up Next"
            }
            sections.append(CarPlayListSectionModel(header: header, items: contextRows))
        }

        return clampSections(sections, limits: limits)
    }

    // MARK: - Private Formatting & Ordering Helpers

    private static func buildPagedPlaylistCategory(
        rows: [CarPlayListItemModel<CarPlayPlaylistsAction>],
        startOffset: Int,
        moreTitle: String,
        limits: CarPlayLimits
    ) -> CarPlayListBuildResult<CarPlayPlaylistsAction> {
        let sliced = slicePage(rows, startOffset: startOffset, maxItems: limits.maximumItemCount)
        var items = sliced.pageItems
        if let nextOffset = sliced.nextLocalOffset {
            items.append(
                CarPlayListItemModel(
                    id: "playlist-category-more-\(nextOffset)",
                    title: moreTitle,
                    subtitle: "\(sliced.remainingLocalCount) more",
                    systemImageName: "ellipsis.circle",
                    accessory: .disclosure,
                    action: .openNextLocalPage(startOffset: nextOffset)
                )
            )
        }
        return clampSections([CarPlayListSectionModel(header: nil, items: items)], limits: limits)
    }

    private static func makePlaylistRow(_ playlist: Playlist) -> CarPlayListItemModel<CarPlayPlaylistsAction> {
        CarPlayListItemModel(
            id: "playlist-\(playlist.id)",
            title: playlist.name,
            subtitle: trackCountLabel(playlist.trackCount),
            artworkHash: playlist.coverImageHash ?? playlist.mosaicArtworkHashes.first,
            systemImageName: "rectangle.stack.fill",
            accessory: .disclosure,
            action: .openPlaylist(playlist)
        )
    }

    private static func makeSmartPlaylistRow(_ smartPlaylist: SmartPlaylist) -> CarPlayListItemModel<CarPlayPlaylistsAction> {
        CarPlayListItemModel(
            id: "smart-playlist-\(smartPlaylist.id)",
            title: smartPlaylist.name,
            subtitle: "Smart Playlist",
            systemImageName: "sparkles.rectangle.stack.fill",
            accessory: .disclosure,
            action: .openSmartPlaylist(smartPlaylist)
        )
    }

    private static func makeVibeRow(_ card: HomeVibeCard) -> CarPlayListItemModel<CarPlayPlaylistsAction> {
        CarPlayListItemModel(
            id: "vibe-\(card.vibe.id.rawValue)",
            title: card.vibe.label,
            subtitle: "\(card.vibe.subtitle) · \(trackCountLabel(card.trackCount))",
            systemImageName: vibeSystemImageName(card.vibe.icon),
            accessory: .disclosure,
            action: .openVibe(card.vibe)
        )
    }

    public static func sortVibesForCarPlay(_ vibes: [HomeVibeCard]) -> [HomeVibeCard] {
        let rankById = Dictionary(uniqueKeysWithValues: carPlayVibeOrder.enumerated().map { ($1, $0) })
        return vibes.sorted { lhs, rhs in
            let lhsRank = rankById[lhs.vibe.id] ?? Int.max
            let rhsRank = rankById[rhs.vibe.id] ?? Int.max
            if lhsRank != rhsRank {
                return lhsRank < rhsRank
            }
            return lhs.vibe.label.localizedCaseInsensitiveCompare(rhs.vibe.label) == .orderedAscending
        }
    }

    public static func artistDisplay(for track: Track) -> String {
        let primary = track.metadata.artist?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let primary, !primary.isEmpty {
            return primary
        }
        let albumArtist = track.metadata.albumArtist?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let albumArtist, !albumArtist.isEmpty {
            return albumArtist
        }
        return "Unknown Artist"
    }

    private static func artistAndAlbumSubtitle(for track: Track) -> String {
        let artist = artistDisplay(for: track)
        if let album = track.metadata.album?.trimmingCharacters(in: .whitespacesAndNewlines),
           !album.isEmpty
        {
            return "\(artist) · \(album)"
        }
        return artist
    }

    private static func trackCountLabel(_ count: Int) -> String {
        count == 1 ? "1 track" : "\(count) tracks"
    }

    private static func albumCountLabel(_ count: Int) -> String {
        count == 1 ? "1 album" : "\(count) albums"
    }

    private static func vibeSystemImageName(_ icon: VibeIcon) -> String {
        switch icon {
        case .car: return "car.fill"
        case .plane: return "airplane"
        case .brain: return "brain.head.profile"
        case .dumbbell: return "figure.strengthtraining.traditional"
        case .moon: return "moon.stars.fill"
        case .coffee: return "cup.and.saucer.fill"
        case .flame: return "flame.fill"
        }
    }

    private static func offlineBundleSystemImageName(_ kind: OfflineBundleKind) -> String {
        switch kind {
        case .playlist:
            return "rectangle.stack.fill"
        case .smartPlaylist:
            return "sparkles.rectangle.stack.fill"
        case .vibe:
            return "car.fill"
        case .album:
            return "square.stack.fill"
        }
    }
}
