import CarPlay
import Foundation
import HumKit
import Observation
import UIKit

/// Root CarPlay template coordinator driving the 4-tab `CPTabBarTemplate`:
/// 1. **Home / `hum` DJ** (1-tap Start `hum` DJ / Switch Vibe pivot, Continue Listening, Quick Vibes)
/// 2. **Library** (Liked Tracks with 1-tap Play/Shuffle, Artists, Albums — clamped + paginated)
/// 3. **Playlists** (Manual `Playlist`s, `SmartPlaylist`s, `Vibe`s)
/// 4. **Offline** (All downloaded `OfflineBundle`s — 100% local, zero network calls)
///
/// Shares the exact same `AppSessionController.shared`, `HumAPIClient`, `HumAudioEngine`,
/// `OfflineStore`, `OfflineSyncCoordinator`, `ArtworkCache`, and Keychain `AccountSession`
/// as the iPhone `UIWindowScene`.
@MainActor
final class CarPlayCoordinator: NSObject, CPTabBarTemplateDelegate {
    private let sessionController: AppSessionController
    private let artworkLoader: CarPlayArtworkLoader
    private let nowPlayingManager: CarPlayNowPlayingManager

    private weak var interfaceController: CPInterfaceController?
    private var tabBarTemplate: CPTabBarTemplate?
    private var homeTemplate: CPListTemplate?
    private var libraryTemplate: CPListTemplate?
    private var playlistsTemplate: CPListTemplate?
    private var offlineTemplate: CPListTemplate?
    private var unauthenticatedTemplate: CPListTemplate?

    private var isConnected = false
    private var isObservingState = false
    private var lastRootWasTabBar: Bool?
    private var lastAutoSelectedTab: CarPlayTabId?
    private var didUserManuallySelectTab = false
    private var lastLoadedProfileId: String?

    // Cached online browse state for CarPlay tabs
    private var homeFeed: HomeFeedResponse?
    private var playlists: [Playlist] = []
    private var smartPlaylists: [SmartPlaylist] = []
    private var vibes: [HomeVibeCard] = []
    private var likedTotalCount: Int?
    private var artistsTotalCount: Int?
    private var albumsTotalCount: Int?
    private var isLoadingHome = false
    private var isLoadingPlaylists = false
    private var isLoadingLibraryCounts = false

    private var audioEngine: HumAudioEngine {
        sessionController.audioEngine
    }

    private var limits: CarPlayLimits {
        CarPlayLimits(
            maximumItemCount: CPListTemplate.maximumItemCount,
            maximumSectionCount: CPListTemplate.maximumSectionCount
        )
    }

    init(sessionController: AppSessionController = .shared) {
        self.sessionController = sessionController
        let loader = CarPlayArtworkLoader(artworkCache: sessionController.artworkCache)
        self.artworkLoader = loader
        self.nowPlayingManager = CarPlayNowPlayingManager(
            sessionController: sessionController,
            artworkLoader: loader
        )
        super.init()
    }

    // MARK: - Scene Lifecycle

    func connect(
        interfaceController: CPInterfaceController,
        traitCollection: UITraitCollection
    ) {
        self.interfaceController = interfaceController
        self.isConnected = true
        self.lastRootWasTabBar = nil
        self.lastAutoSelectedTab = nil
        self.didUserManuallySelectTab = false
        artworkLoader.updateDisplayScale(traitCollection.displayScale)
        nowPlayingManager.attach(to: interfaceController)

        // Synchronously prime Keychain session + local OfflineStore so cold launches in cellular
        // dead zones can immediately display & play OfflineBundles with zero network delay.
        _ = sessionController.primeStoredSessionSynchronouslyIfNeeded()

        syncRootPresentation(animated: false)
        startStateObservationIfNeeded()

        Task { @MainActor [weak self] in
            guard let self else { return }
            await self.sessionController.bootstrap()
            guard self.isConnected else { return }
            // Wireless CarPlay ad-hoc Wi-Fi + Tailscale VPN handoffs can briefly put the app into
            // `.offlineCached`; always re-verify once on CarPlay connect so online tabs recover.
            if self.sessionController.isOfflineSession {
                await self.sessionController.retryConnection()
                guard self.isConnected else { return }
            }
            self.syncRootPresentation(animated: true)
            await self.refreshOnlineTabsIfNeeded(force: false)
        }
    }

    func disconnect() {
        isConnected = false
        isObservingState = false
        nowPlayingManager.detach()
        tabBarTemplate?.delegate = nil
        tabBarTemplate = nil
        homeTemplate = nil
        libraryTemplate = nil
        playlistsTemplate = nil
        offlineTemplate = nil
        unauthenticatedTemplate = nil
        interfaceController = nil
        lastRootWasTabBar = nil
        lastAutoSelectedTab = nil
        didUserManuallySelectTab = false
    }

    // MARK: - CPTabBarTemplateDelegate

    nonisolated func tabBarTemplate(_: CPTabBarTemplate, didSelect selectedTemplate: CPTemplate) {
        MainActor.assumeIsolated {
            self.handleTabSelected(selectedTemplate)
        }
    }

    private func handleTabSelected(_ selectedTemplate: CPTemplate) {
        guard let rawId = selectedTemplate.userInfo as? String,
              let tabId = CarPlayTabId(rawValue: rawId)
        else {
            return
        }
        didUserManuallySelectTab = true

        switch tabId {
        case .offline:
            // Strict zero-network invariant: read synchronously from local OfflineStore only.
            updateOfflineRootTemplate()
        case .home:
            updateHomeRootTemplate()
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.sessionController.isOfflineSession {
                    await self.sessionController.retryConnection()
                }
                await self.loadHomeFeedIfNeeded(force: false)
            }
        case .library:
            updateLibraryRootTemplate()
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.sessionController.isOfflineSession {
                    await self.sessionController.retryConnection()
                }
                await self.loadLibraryCountsIfNeeded(force: false)
            }
        case .playlists:
            updatePlaylistsRootTemplate()
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.sessionController.isOfflineSession {
                    await self.sessionController.retryConnection()
                }
                await self.loadPlaylistsIfNeeded(force: false)
            }
        }
    }

    // MARK: - Reactive State Synchronization (@Observable)

    private func startStateObservationIfNeeded() {
        guard isConnected, !isObservingState else {
            return
        }
        isObservingState = true
        observeSharedState()
    }

    private func observeSharedState() {
        guard isConnected, isObservingState else {
            return
        }

        // Track ONLY coarse-grained state (never `currentTimeSeconds`) so 0.5s playback ticks
        // do not rebuild CarPlay templates.
        withObservationTracking {
            _ = sessionController.state
            _ = sessionController.bootstrappingSession?.profile.id
            _ = sessionController.offlineStore?.profileId
            _ = sessionController.offlineSyncCoordinator?.isOnline
            _ = sessionController.offlineDownloadManager?.bundles
            _ = sessionController.trackUpdateVersion
            _ = audioEngine.currentTrack?.id
            _ = audioEngine.currentTrack?.preference
            _ = audioEngine.currentTrack?.artworkHash
            _ = audioEngine.isPlaying
            _ = audioEngine.familyMode
            _ = audioEngine.dj.isActive
            _ = audioEngine.dj.currentSet?.setId
            _ = audioEngine.dj.isPivoting
            _ = audioEngine.queue.state.manualTrackIds
            _ = audioEngine.queue.state.contextTrackIds
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.isConnected else { return }
                self.handleObservedStateChange()
                self.observeSharedState()
            }
        }
    }

    private func handleObservedStateChange() {
        let currentProfileId = sessionController.activeSession?.profile.id
        if currentProfileId != lastLoadedProfileId {
            clearCachedOnlineBrowseData()
            lastLoadedProfileId = currentProfileId
        }

        syncRootPresentation(animated: true)
        nowPlayingManager.syncNowPlayingTemplate(force: false)

        if sessionController.isSignedIn {
            updateOfflineRootTemplate()
            updateHomeRootTemplate()
            updateLibraryRootTemplate()
            updatePlaylistsRootTemplate()

            if isOnlineAvailable && homeFeed == nil && !isLoadingHome {
                Task { @MainActor [weak self] in
                    await self?.refreshOnlineTabsIfNeeded(force: false)
                }
            }
        }
    }

    // MARK: - Root Presentation (Unauthenticated vs 4-Tab Bar)

    private func syncRootPresentation(animated: Bool) {
        guard let interfaceController else {
            return
        }

        let authSnapshot = currentAuthSnapshot()
        let offlineSummaries = collectOfflineBundleSummaries()
        let hasOfflineBundles = offlineSummaries.contains { $0.playableTrackCount > 0 }
        let presentation = CarPlayTemplateBuilder.resolveRootPresentation(
            authState: authSnapshot,
            isOnline: isOnlineAvailable,
            hasOfflineBundles: hasOfflineBundles
        )

        switch presentation {
        case .unauthenticated:
            nowPlayingManager.clearForSignedOut()
            let template = makeOrUpdateUnauthenticatedTemplate()
            if lastRootWasTabBar != false || interfaceController.rootTemplate !== template {
                lastRootWasTabBar = false
                lastAutoSelectedTab = nil
                didUserManuallySelectTab = false
                interfaceController.setRootTemplate(template, animated: animated, completion: nil)
            }

        case let .tabBar(_, selectedTab, _):
            let tabBar = makeOrUpdateTabBarTemplate()
            let needsRootInstall = lastRootWasTabBar != true || interfaceController.rootTemplate !== tabBar
            if needsRootInstall {
                lastRootWasTabBar = true
                interfaceController.setRootTemplate(tabBar, animated: animated, completion: nil)
            }

            let shouldAutoSelect = needsRootInstall
                || (!didUserManuallySelectTab && lastAutoSelectedTab != selectedTab)
            if shouldAutoSelect,
               let targetIndex = CarPlayTabId.allCases.firstIndex(of: selectedTab),
               targetIndex < tabBar.templates.count
            {
                lastAutoSelectedTab = selectedTab
                tabBar.selectTemplate(at: targetIndex)
            }
            nowPlayingManager.syncNowPlayingTemplate(force: false)
        }
    }

    private func makeOrUpdateUnauthenticatedTemplate() -> CPListTemplate {
        let built = CarPlayTemplateBuilder.buildUnauthenticatedSections(limits: limits)
        let cpSections = built.sections.map { section in
            CPListSection(
                items: section.items.map { itemModel in
                    let cpItem = CPListItem(
                        text: itemModel.title,
                        detailText: itemModel.subtitle,
                        image: artworkLoader.placeholderImage(systemImageName: itemModel.systemImageName),
                        accessoryImage: nil,
                        accessoryType: .none
                    )
                    cpItem.handler = { [weak self] _, completion in
                        let box = CarPlayCompletionBox(completion)
                        Task { @MainActor [weak self] in
                            defer { box.finish() }
                            guard let self else { return }
                            await self.sessionController.bootstrap(force: true)
                            self.syncRootPresentation(animated: true)
                        }
                    }
                    return cpItem
                },
                header: section.header,
                sectionIndexTitle: nil
            )
        }

        if let existing = unauthenticatedTemplate {
            existing.updateSections(cpSections)
            return existing
        }

        let created = CPListTemplate(title: "hum", sections: cpSections)
        unauthenticatedTemplate = created
        return created
    }

    private func makeOrUpdateTabBarTemplate() -> CPTabBarTemplate {
        if let existing = tabBarTemplate {
            updateHomeRootTemplate()
            updateLibraryRootTemplate()
            updatePlaylistsRootTemplate()
            updateOfflineRootTemplate()
            return existing
        }

        let home = makeTabListTemplate(for: .home)
        let library = makeTabListTemplate(for: .library)
        let playlists = makeTabListTemplate(for: .playlists)
        let offline = makeTabListTemplate(for: .offline)

        homeTemplate = home
        libraryTemplate = library
        playlistsTemplate = playlists
        offlineTemplate = offline

        updateHomeRootTemplate()
        updateLibraryRootTemplate()
        updatePlaylistsRootTemplate()
        updateOfflineRootTemplate()

        let tabBar = CPTabBarTemplate(templates: [home, library, playlists, offline])
        tabBar.delegate = self
        tabBarTemplate = tabBar
        return tabBar
    }

    private func makeTabListTemplate(for tabId: CarPlayTabId) -> CPListTemplate {
        let template = CPListTemplate(title: tabId.title, sections: [])
        template.tabTitle = tabId.title
        template.tabImage = UIImage(systemName: tabId.systemImageName)
        template.userInfo = tabId.rawValue
        return template
    }

    // MARK: - Tab 1: Home / hum DJ

    private func updateHomeRootTemplate() {
        guard let homeTemplate else { return }
        let offlineSummaries = collectOfflineBundleSummaries()
        let hasOfflineBundles = offlineSummaries.contains { $0.playableTrackCount > 0 }
        let built = CarPlayTemplateBuilder.buildHomeSections(
            feed: homeFeed,
            isOnline: isOnlineAvailable,
            isDjActive: audioEngine.dj.isActive,
            currentDjSet: audioEngine.dj.currentSet,
            isDjPivoting: audioEngine.dj.isPivoting,
            activeTrackId: audioEngine.currentTrack?.id,
            familyMode: audioEngine.familyMode,
            hasOfflineBundles: hasOfflineBundles,
            limits: limits
        )
        homeTemplate.updateSections(
            makeCPSections(built.sections, allowNetworkArtwork: isOnlineAvailable) { [weak self] action in
                await self?.handleHomeAction(action)
            }
        )
    }

    private func handleHomeAction(_ action: CarPlayHomeAction) async {
        switch action {
        case .startDj:
            do {
                try await audioEngine.startDj()
                updateHomeRootTemplate()
                await nowPlayingManager.presentNowPlaying(animated: true)
            } catch {
                updateHomeRootTemplate()
            }

        case .pivotDjSet:
            do {
                try await audioEngine.pivotDjSet()
                updateHomeRootTemplate()
                await nowPlayingManager.presentNowPlaying(animated: true)
            } catch {
                updateHomeRootTemplate()
            }

        case let .playRecentTrack(track):
            audioEngine.play(
                track: track,
                in: [track],
                contextSource: PlaybackContextSource(kind: .library, label: "Continue Listening")
            )
            await nowPlayingManager.presentNowPlaying(animated: true)

        case let .openRecentAlbum(album):
            await pushAlbumDetail(album)

        case let .openRecentPlaylist(playlist):
            await pushPlaylistDetail(playlist)

        case let .playVibe(vibe):
            guard let client = sessionController.activeClient else { return }
            do {
                let response = try await client.evaluateVibe(
                    vibe,
                    includeMissing: false,
                    hideLiveRecordings: nil,
                    familyMode: audioEngine.familyMode
                )
                let playable = AudioStreamResolver.filterPlayableTracks(
                    response.items,
                    familyMode: audioEngine.familyMode
                )
                guard let first = playable.first else { return }
                audioEngine.play(
                    track: first,
                    in: playable,
                    contextSource: PlaybackContextSource(kind: .vibe, label: vibe.label)
                )
                await nowPlayingManager.presentNowPlaying(animated: true)
            } catch {
                // Non-fatal in driving mode; user stays on Home cleanly.
            }

        case .openOfflineTab:
            selectTab(.offline)

        case .retryConnection:
            await sessionController.retryConnection()
            await refreshOnlineTabsIfNeeded(force: true)

        case .none:
            break
        }
    }

    // MARK: - Tab 2: Library

    private func updateLibraryRootTemplate() {
        guard let libraryTemplate else { return }
        let offlineSummaries = collectOfflineBundleSummaries()
        let hasOfflineBundles = offlineSummaries.contains { $0.playableTrackCount > 0 }
        let built = CarPlayTemplateBuilder.buildLibraryRootSections(
            isOnline: isOnlineAvailable,
            likedTotalCount: likedTotalCount,
            artistsTotalCount: artistsTotalCount,
            albumsTotalCount: albumsTotalCount,
            hasOfflineBundles: hasOfflineBundles,
            limits: limits
        )
        libraryTemplate.updateSections(
            makeCPSections(built.sections, allowNetworkArtwork: isOnlineAvailable) { [weak self] action in
                await self?.handleLibraryRootAction(action)
            }
        )
    }

    private func handleLibraryRootAction(_ action: CarPlayLibraryAction) async {
        switch action {
        case .openLikedTracks:
            await pushLikedTracksList(cursor: nil, existingTemplate: nil)

        case .shuffleLikedTracks:
            await shuffleLikedTracks()

        case .openArtists:
            await pushArtistsList(cursor: nil, existingTemplate: nil)

        case .openAlbums:
            await pushAlbumsList(cursor: nil, existingTemplate: nil)

        case .openOfflineTab:
            selectTab(.offline)

        case .retryConnection:
            await sessionController.retryConnection()
            await refreshOnlineTabsIfNeeded(force: true)

        default:
            break
        }
    }

    private func shuffleLikedTracks() async {
        guard let client = sessionController.activeClient else { return }
        do {
            let page = try await client.listTracks(
                params: ListTracksParams(
                    limit: 200,
                    sortBy: .addedAt,
                    sortDirection: .desc,
                    preference: .liked,
                    includeMissing: false,
                    familyMode: audioEngine.familyMode
                )
            )
            let playable = AudioStreamResolver.filterPlayableTracks(
                page.items,
                familyMode: audioEngine.familyMode
            )
            guard !playable.isEmpty else { return }
            audioEngine.playShuffled(
                tracks: playable,
                contextSource: PlaybackContextSource(kind: .library, label: "Liked Tracks")
            )
            await nowPlayingManager.presentNowPlaying(animated: true)
        } catch {
            // Non-fatal in CarPlay driving mode.
        }
    }

    private func pushLikedTracksList(cursor: String?, existingTemplate: CPListTemplate?) async {
        guard let client = sessionController.activeClient else { return }
        let fetchLimit = max(limits.maximumItemCount, 50)
        do {
            let page = try await client.listTracks(
                params: ListTracksParams(
                    limit: fetchLimit,
                    cursor: cursor,
                    sortBy: .addedAt,
                    sortDirection: .desc,
                    preference: .liked,
                    includeMissing: false,
                    familyMode: audioEngine.familyMode
                )
            )
            likedTotalCount = page.totalCount
            let tracks = AudioStreamResolver.filterPlayableTracks(
                page.items,
                familyMode: audioEngine.familyMode
            )
            await presentPagedTrackList(
                title: "Liked Tracks",
                tracks: tracks,
                startOffset: 0,
                nextServerCursor: page.nextCursor,
                contextSource: PlaybackContextSource(kind: .library, label: "Liked Tracks"),
                existingTemplate: existingTemplate,
                loadNextServerPage: { [weak self] nextCursor, templateBox in
                    await self?.pushLikedTracksList(cursor: nextCursor, existingTemplate: templateBox?.value)
                }
            )
        } catch {
            // Non-fatal.
        }
    }

    private func pushArtistsList(cursor: String?, existingTemplate: CPListTemplate?) async {
        guard let client = sessionController.activeClient else { return }
        let fetchLimit = max(limits.maximumItemCount, 50)
        do {
            let page = try await client.listArtists(
                params: ListArtistsParams(
                    sortBy: .artist,
                    sortDirection: .asc,
                    limit: fetchLimit,
                    cursor: cursor,
                    includeMissing: false,
                    familyMode: audioEngine.familyMode
                )
            )
            artistsTotalCount = page.totalCount
            await presentPagedArtistsList(
                artists: page.items,
                startOffset: 0,
                nextServerCursor: page.nextCursor,
                existingTemplate: existingTemplate
            )
        } catch {
            // Non-fatal.
        }
    }

    private func presentPagedArtistsList(
        artists: [ArtistSummary],
        startOffset: Int,
        nextServerCursor: String?,
        existingTemplate: CPListTemplate?
    ) async {
        let template = existingTemplate ?? CPListTemplate(title: "Artists", sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildArtistsSections(
            artists: artists,
            startOffset: startOffset,
            nextServerCursor: nextServerCursor,
            limits: limits
        )
        let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
            guard let self else { return }
            switch action {
            case let .openArtist(artist):
                await self.pushArtistDetail(artist)
            case let .openNextLocalPage(offset):
                await self.presentPagedArtistsList(
                    artists: artists,
                    startOffset: offset,
                    nextServerCursor: nextServerCursor,
                    existingTemplate: templateBox.value
                )
            case let .openNextServerPage(cursor):
                await self.pushArtistsList(cursor: cursor, existingTemplate: templateBox.value)
            default:
                break
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    private func pushArtistDetail(_ artist: ArtistSummary) async {
        guard let client = sessionController.activeClient else { return }
        do {
            async let topTracksTask = client.getArtistTopTracks(
                artist: artist.artist,
                limit: 10,
                refresh: false,
                hideLiveRecordings: nil,
                familyMode: audioEngine.familyMode
            )
            async let albumsTask = client.listAlbums(
                params: ListAlbumsParams(
                    artist: artist.artist,
                    sortBy: .year,
                    sortDirection: .desc,
                    limit: 50,
                    includeMissing: false,
                    familyMode: audioEngine.familyMode
                )
            )
            async let tracksTask = client.listTracks(
                params: ListTracksParams(
                    limit: 100,
                    sortBy: .playCount,
                    sortDirection: .desc,
                    artist: artist.artist,
                    includeMissing: false,
                    familyMode: audioEngine.familyMode
                )
            )

            let topResponse = try? await topTracksTask
            let albumsPage = try await albumsTask
            let tracksPage = try await tracksTask

            let safeTracks = AudioStreamResolver.filterPlayableTracks(
                tracksPage.items,
                familyMode: audioEngine.familyMode
            )
            let safeTop = (topResponse?.items ?? []).filter {
                !$0.track.isHiddenInFamilyMode(audioEngine.familyMode)
            }
            let detail = ArtistDetailData(
                artist: artist.artist,
                topTracks: safeTop,
                albums: albumsPage.items,
                appearsOn: topResponse?.appearsOn ?? [],
                tracks: safeTracks
            )

            let built = CarPlayTemplateBuilder.buildArtistDetailSections(
                detail: detail,
                activeTrackId: audioEngine.currentTrack?.id,
                familyMode: audioEngine.familyMode,
                limits: limits
            )
            let contextSource = PlaybackContextSource(kind: .artist, label: artist.artist)
            let tracksById = Dictionary(uniqueKeysWithValues: safeTracks.map { ($0.id, $0) })

            let template = CPListTemplate(title: artist.artist, sections: [])
            let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
                guard let self else { return }
                switch action {
                case .playAllTracks:
                    guard let first = safeTracks.first else { return }
                    self.audioEngine.play(track: first, in: safeTracks, contextSource: contextSource, shuffle: false)
                    await self.nowPlayingManager.presentNowPlaying(animated: true)
                case .shuffleAllTracks:
                    self.audioEngine.playShuffled(tracks: safeTracks, contextSource: contextSource)
                    await self.nowPlayingManager.presentNowPlaying(animated: true)
                case let .openAlbum(album):
                    await self.pushAlbumDetail(album)
                case let .playTrack(trackId):
                    let preferredList = safeTop.isEmpty ? safeTracks : safeTop.map(\.track)
                    let target = preferredList.first(where: { $0.id == trackId }) ?? tracksById[trackId]
                    guard let target else { return }
                    self.audioEngine.play(track: target, in: preferredList, contextSource: contextSource)
                    await self.nowPlayingManager.presentNowPlaying(animated: true)
                default:
                    break
                }
            }
            template.updateSections(sections)
            await pushBrowseTemplate(template)
        } catch {
            // Non-fatal.
        }
    }

    private func pushAlbumsList(cursor: String?, existingTemplate: CPListTemplate?) async {
        guard let client = sessionController.activeClient else { return }
        let fetchLimit = max(limits.maximumItemCount, 50)
        do {
            let page = try await client.listAlbums(
                params: ListAlbumsParams(
                    sortBy: .album,
                    sortDirection: .asc,
                    limit: fetchLimit,
                    cursor: cursor,
                    includeMissing: false,
                    familyMode: audioEngine.familyMode
                )
            )
            albumsTotalCount = page.totalCount
            await presentPagedAlbumsList(
                albums: page.items,
                startOffset: 0,
                nextServerCursor: page.nextCursor,
                existingTemplate: existingTemplate
            )
        } catch {
            // Non-fatal.
        }
    }

    private func presentPagedAlbumsList(
        albums: [AlbumSummary],
        startOffset: Int,
        nextServerCursor: String?,
        existingTemplate: CPListTemplate?
    ) async {
        let template = existingTemplate ?? CPListTemplate(title: "Albums", sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildAlbumsSections(
            albums: albums,
            startOffset: startOffset,
            nextServerCursor: nextServerCursor,
            limits: limits
        )
        let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
            guard let self else { return }
            switch action {
            case let .openAlbum(album):
                await self.pushAlbumDetail(album)
            case let .openNextLocalPage(offset):
                await self.presentPagedAlbumsList(
                    albums: albums,
                    startOffset: offset,
                    nextServerCursor: nextServerCursor,
                    existingTemplate: templateBox.value
                )
            case let .openNextServerPage(cursor):
                await self.pushAlbumsList(cursor: cursor, existingTemplate: templateBox.value)
            default:
                break
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    private func pushAlbumDetail(_ album: AlbumSummary) async {
        guard let client = sessionController.activeClient else { return }
        do {
            let page = try await client.listTracks(
                params: ListTracksParams(
                    limit: 200,
                    sortBy: .trackNumber,
                    sortDirection: .asc,
                    artist: album.artist,
                    album: album.album,
                    includeMissing: false,
                    familyMode: audioEngine.familyMode
                )
            )
            let tracks = AudioStreamResolver.filterPlayableTracks(
                page.items,
                familyMode: audioEngine.familyMode
            ).sortedInCanonicalAlbumOrder()

            await presentPagedTrackList(
                title: album.album,
                tracks: tracks,
                startOffset: 0,
                nextServerCursor: nil,
                contextSource: PlaybackContextSource(kind: .album, label: album.album),
                existingTemplate: nil,
                loadNextServerPage: nil
            )
        } catch {
            // Non-fatal.
        }
    }

    private func presentPagedTrackList(
        title: String,
        tracks: [Track],
        startOffset: Int,
        nextServerCursor: String?,
        contextSource: PlaybackContextSource,
        existingTemplate: CPListTemplate?,
        loadNextServerPage: (@MainActor @Sendable (_ cursor: String, _ templateBox: WeakCarPlayBox<CPListTemplate>?) async -> Void)?
    ) async {
        let template = existingTemplate ?? CPListTemplate(title: title, sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildTrackDrilldownSections(
            tracks: tracks,
            activeTrackId: audioEngine.currentTrack?.id,
            familyMode: audioEngine.familyMode,
            startOffset: startOffset,
            nextServerCursor: nextServerCursor,
            showPlayControls: true,
            limits: limits
        )

        let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
            guard let self else { return }
            switch action {
            case .playAllTracks:
                guard let first = tracks.first else { return }
                self.audioEngine.play(track: first, in: tracks, contextSource: contextSource, shuffle: false)
                await self.nowPlayingManager.presentNowPlaying(animated: true)
            case .shuffleAllTracks:
                self.audioEngine.playShuffled(tracks: tracks, contextSource: contextSource)
                await self.nowPlayingManager.presentNowPlaying(animated: true)
            case let .playTrack(trackId):
                guard let selected = tracks.first(where: { $0.id == trackId }) else { return }
                self.audioEngine.play(track: selected, in: tracks, contextSource: contextSource)
                await self.nowPlayingManager.presentNowPlaying(animated: true)
            case let .openNextLocalPage(offset):
                await self.presentPagedTrackList(
                    title: title,
                    tracks: tracks,
                    startOffset: offset,
                    nextServerCursor: nextServerCursor,
                    contextSource: contextSource,
                    existingTemplate: templateBox.value,
                    loadNextServerPage: loadNextServerPage
                )
            case let .openNextServerPage(cursor):
                await loadNextServerPage?(cursor, templateBox)
            default:
                break
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    // MARK: - Tab 3: Playlists (Manual Playlists, SmartPlaylists, Vibes)

    private func updatePlaylistsRootTemplate() {
        guard let playlistsTemplate else { return }
        let offlineSummaries = collectOfflineBundleSummaries()
        let hasOfflineBundles = offlineSummaries.contains { $0.playableTrackCount > 0 }
        let built = CarPlayTemplateBuilder.buildPlaylistsRootSections(
            isOnline: isOnlineAvailable,
            playlists: playlists,
            smartPlaylists: smartPlaylists,
            vibes: vibes,
            hasOfflineBundles: hasOfflineBundles,
            limits: limits
        )
        playlistsTemplate.updateSections(
            makeCPSections(built.sections, allowNetworkArtwork: isOnlineAvailable) { [weak self] action in
                await self?.handlePlaylistsAction(action)
            }
        )
    }

    private func handlePlaylistsAction(_ action: CarPlayPlaylistsAction) async {
        switch action {
        case let .openPlaylist(playlist):
            await pushPlaylistDetail(playlist)
        case let .openSmartPlaylist(smartPlaylist):
            await pushSmartPlaylistDetail(smartPlaylist)
        case let .openVibe(vibe):
            await pushVibeDetail(vibe)
        case .openAllPlaylists:
            await presentPlaylistsCategoryPage(startOffset: 0, existingTemplate: nil)
        case .openAllSmartPlaylists:
            await presentSmartPlaylistsCategoryPage(startOffset: 0, existingTemplate: nil)
        case .openAllVibes:
            await presentVibesCategoryPage(startOffset: 0, existingTemplate: nil)
        case .openOfflineTab:
            selectTab(.offline)
        case .retryConnection:
            await sessionController.retryConnection()
            await refreshOnlineTabsIfNeeded(force: true)
        default:
            break
        }
    }

    private func presentPlaylistsCategoryPage(startOffset: Int, existingTemplate: CPListTemplate?) async {
        let template = existingTemplate ?? CPListTemplate(title: "Playlists", sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildPlaylistsCategorySections(
            playlists: playlists,
            startOffset: startOffset,
            limits: limits
        )
        let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
            guard let self else { return }
            if case let .openNextLocalPage(offset) = action {
                await self.presentPlaylistsCategoryPage(startOffset: offset, existingTemplate: templateBox.value)
            } else {
                await self.handlePlaylistsAction(action)
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    private func presentSmartPlaylistsCategoryPage(startOffset: Int, existingTemplate: CPListTemplate?) async {
        let template = existingTemplate ?? CPListTemplate(title: "Smart Playlists", sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildSmartPlaylistsCategorySections(
            smartPlaylists: smartPlaylists,
            startOffset: startOffset,
            limits: limits
        )
        let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
            guard let self else { return }
            if case let .openNextLocalPage(offset) = action {
                await self.presentSmartPlaylistsCategoryPage(startOffset: offset, existingTemplate: templateBox.value)
            } else {
                await self.handlePlaylistsAction(action)
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    private func presentVibesCategoryPage(startOffset: Int, existingTemplate: CPListTemplate?) async {
        let template = existingTemplate ?? CPListTemplate(title: "Vibes", sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildVibesCategorySections(
            vibes: vibes,
            startOffset: startOffset,
            limits: limits
        )
        let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
            guard let self else { return }
            if case let .openNextLocalPage(offset) = action {
                await self.presentVibesCategoryPage(startOffset: offset, existingTemplate: templateBox.value)
            } else {
                await self.handlePlaylistsAction(action)
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    private func pushPlaylistDetail(_ playlist: Playlist) async {
        guard let client = sessionController.activeClient else { return }
        do {
            let detail = try await client.getPlaylist(id: playlist.id)
            let tracks = AudioStreamResolver.filterPlayableTracks(
                detail.items,
                familyMode: audioEngine.familyMode
            )
            await presentPlaylistCollectionDetail(
                title: playlist.name,
                tracks: tracks,
                contextSource: PlaybackContextSource(kind: .playlist, label: playlist.name),
                startOffset: 0,
                existingTemplate: nil
            )
        } catch {
            // Non-fatal.
        }
    }

    private func pushSmartPlaylistDetail(_ smartPlaylist: SmartPlaylist) async {
        guard let client = sessionController.activeClient else { return }
        do {
            let response = try await client.evaluateSmartPlaylistTracks(
                id: smartPlaylist.id,
                includeMissing: false,
                hideLiveRecordings: nil,
                familyMode: audioEngine.familyMode
            )
            let tracks = AudioStreamResolver.filterPlayableTracks(
                response.items,
                familyMode: audioEngine.familyMode
            )
            await presentPlaylistCollectionDetail(
                title: smartPlaylist.name,
                tracks: tracks,
                contextSource: PlaybackContextSource(kind: .smartPlaylist, label: smartPlaylist.name),
                startOffset: 0,
                existingTemplate: nil
            )
        } catch {
            // Non-fatal.
        }
    }

    private func pushVibeDetail(_ vibe: Vibe) async {
        guard let client = sessionController.activeClient else { return }
        do {
            let response = try await client.evaluateVibe(
                vibe,
                includeMissing: false,
                hideLiveRecordings: nil,
                familyMode: audioEngine.familyMode
            )
            let tracks = AudioStreamResolver.filterPlayableTracks(
                response.items,
                familyMode: audioEngine.familyMode
            )
            await presentPlaylistCollectionDetail(
                title: vibe.label,
                tracks: tracks,
                contextSource: PlaybackContextSource(kind: .vibe, label: vibe.label),
                startOffset: 0,
                existingTemplate: nil
            )
        } catch {
            // Non-fatal.
        }
    }

    private func presentPlaylistCollectionDetail(
        title: String,
        tracks: [Track],
        contextSource: PlaybackContextSource,
        startOffset: Int,
        existingTemplate: CPListTemplate?
    ) async {
        let template = existingTemplate ?? CPListTemplate(title: title, sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildPlaylistCollectionTracksSections(
            tracks: tracks,
            activeTrackId: audioEngine.currentTrack?.id,
            familyMode: audioEngine.familyMode,
            startOffset: startOffset,
            limits: limits
        )
        let sections = makeCPSections(built.sections, allowNetworkArtwork: true) { [weak self] action in
            guard let self else { return }
            switch action {
            case .playCollectionInOrder:
                guard let first = tracks.first else { return }
                self.audioEngine.play(track: first, in: tracks, contextSource: contextSource, shuffle: false)
                await self.nowPlayingManager.presentNowPlaying(animated: true)
            case .shuffleCollection:
                self.audioEngine.playShuffled(tracks: tracks, contextSource: contextSource)
                await self.nowPlayingManager.presentNowPlaying(animated: true)
            case let .playTrack(trackId):
                guard let selected = tracks.first(where: { $0.id == trackId }) else { return }
                self.audioEngine.play(track: selected, in: tracks, contextSource: contextSource)
                await self.nowPlayingManager.presentNowPlaying(animated: true)
            case let .openNextLocalPage(offset):
                await self.presentPlaylistCollectionDetail(
                    title: title,
                    tracks: tracks,
                    contextSource: contextSource,
                    startOffset: offset,
                    existingTemplate: templateBox.value
                )
            default:
                break
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    // MARK: - Tab 4: Offline (100% Local, Zero Network Calls)

    private func updateOfflineRootTemplate(startOffset: Int = 0) {
        guard let offlineTemplate else { return }
        let summaries = collectOfflineBundleSummaries()
        let built = CarPlayTemplateBuilder.buildOfflineRootSections(
            bundles: summaries,
            startOffset: startOffset,
            limits: limits
        )
        // Strict dead-zone invariant: `allowNetworkArtwork: false` guarantees zero network calls.
        offlineTemplate.updateSections(
            makeCPSections(built.sections, allowNetworkArtwork: false) { [weak self] action in
                await self?.handleOfflineAction(action, existingDetailTemplate: nil)
            }
        )
    }

    private func handleOfflineAction(
        _ action: CarPlayOfflineAction,
        existingDetailTemplate: CPListTemplate?
    ) async {
        guard let store = sessionController.offlineStore else {
            return
        }

        switch action {
        case let .openBundle(bundleId):
            await presentOfflineBundleDetail(
                bundleId: bundleId,
                startOffset: 0,
                existingTemplate: nil
            )

        case let .playBundleInOrder(bundleId):
            guard let bundle = store.bundle(id: bundleId) else { return }
            let tracks = store.playableOfflineTracks(
                forBundleId: bundleId,
                familyMode: audioEngine.familyMode
            )
            guard let first = tracks.first else { return }
            audioEngine.play(
                track: first,
                in: tracks,
                contextSource: PlaybackContextSource(kind: .offline, label: bundle.name),
                shuffle: false
            )
            await nowPlayingManager.presentNowPlaying(animated: true)

        case let .shuffleBundle(bundleId):
            guard let bundle = store.bundle(id: bundleId) else { return }
            let tracks = store.playableOfflineTracks(
                forBundleId: bundleId,
                familyMode: audioEngine.familyMode
            )
            guard !tracks.isEmpty else { return }
            audioEngine.playShuffled(
                tracks: tracks,
                contextSource: PlaybackContextSource(kind: .offline, label: bundle.name)
            )
            await nowPlayingManager.presentNowPlaying(animated: true)

        case let .playOfflineTrack(bundleId, trackId):
            guard let bundle = store.bundle(id: bundleId) else { return }
            let tracks = store.playableOfflineTracks(
                forBundleId: bundleId,
                familyMode: audioEngine.familyMode
            )
            guard let selected = tracks.first(where: { $0.id == trackId }) else { return }
            audioEngine.play(
                track: selected,
                in: tracks,
                contextSource: PlaybackContextSource(kind: .offline, label: bundle.name)
            )
            await nowPlayingManager.presentNowPlaying(animated: true)

        case let .openNextLocalPage(offset):
            if existingDetailTemplate == nil {
                await presentOfflineBundlesPage(startOffset: offset)
            }

        case .none:
            break
        }
    }

    private func presentOfflineBundlesPage(startOffset: Int) async {
        let summaries = collectOfflineBundleSummaries()
        let template = CPListTemplate(title: "Offline Downloads", sections: [])
        let built = CarPlayTemplateBuilder.buildOfflineRootSections(
            bundles: summaries,
            startOffset: startOffset,
            limits: limits
        )
        let sections = makeCPSections(built.sections, allowNetworkArtwork: false) { [weak self] action in
            guard let self else { return }
            if case let .openNextLocalPage(nextOffset) = action {
                await self.presentOfflineBundlesPage(startOffset: nextOffset)
            } else {
                await self.handleOfflineAction(action, existingDetailTemplate: nil)
            }
        }
        template.updateSections(sections)
        await pushBrowseTemplate(template)
    }

    private func presentOfflineBundleDetail(
        bundleId: String,
        startOffset: Int,
        existingTemplate: CPListTemplate?
    ) async {
        guard let store = sessionController.offlineStore,
              let bundle = store.bundle(id: bundleId)
        else {
            return
        }

        let playableTracks = store.playableOfflineTracks(
            forBundleId: bundleId,
            familyMode: audioEngine.familyMode
        )
        let template = existingTemplate ?? CPListTemplate(title: bundle.name, sections: [])
        let templateBox = WeakCarPlayBox(template)
        let built = CarPlayTemplateBuilder.buildOfflineBundleDetailSections(
            bundle: bundle,
            playableTracks: playableTracks,
            activeTrackId: audioEngine.currentTrack?.id,
            familyMode: audioEngine.familyMode,
            startOffset: startOffset,
            limits: limits
        )

        // Strict dead-zone invariant: `allowNetworkArtwork: false` guarantees zero network calls.
        let sections = makeCPSections(built.sections, allowNetworkArtwork: false) { [weak self] action in
            guard let self else { return }
            if case let .openNextLocalPage(offset) = action {
                await self.presentOfflineBundleDetail(
                    bundleId: bundleId,
                    startOffset: offset,
                    existingTemplate: templateBox.value
                )
            } else {
                await self.handleOfflineAction(action, existingDetailTemplate: templateBox.value)
            }
        }
        template.updateSections(sections)
        if existingTemplate == nil {
            await pushBrowseTemplate(template)
        }
    }

    // MARK: - Online Data Refresh

    private func refreshOnlineTabsIfNeeded(force: Bool) async {
        guard isConnected, isOnlineAvailable else {
            return
        }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { @MainActor [weak self] in
                await self?.loadHomeFeedIfNeeded(force: force)
            }
            group.addTask { @MainActor [weak self] in
                await self?.loadPlaylistsIfNeeded(force: force)
            }
            group.addTask { @MainActor [weak self] in
                await self?.loadLibraryCountsIfNeeded(force: force)
            }
        }
    }

    private func loadHomeFeedIfNeeded(force: Bool) async {
        guard isOnlineAvailable,
              let client = sessionController.activeClient,
              !isLoadingHome,
              force || homeFeed == nil
        else {
            return
        }

        isLoadingHome = true
        defer { isLoadingHome = false }

        do {
            let feed = try await client.getHomeFeed(
                params: GetHomeFeedParams(limit: 8, familyMode: audioEngine.familyMode)
            )
            homeFeed = feed
            if vibes.isEmpty {
                vibes = feed.vibes
            }
            updateHomeRootTemplate()
            updatePlaylistsRootTemplate()
        } catch {
            updateHomeRootTemplate()
        }
    }

    private func loadPlaylistsIfNeeded(force: Bool) async {
        guard isOnlineAvailable,
              let client = sessionController.activeClient,
              !isLoadingPlaylists,
              force || (playlists.isEmpty && smartPlaylists.isEmpty && vibes.isEmpty)
        else {
            return
        }

        isLoadingPlaylists = true
        defer { isLoadingPlaylists = false }

        do {
            async let manualTask = client.listPlaylists()
            async let smartTask = client.listSmartPlaylists()
            async let homeTask = client.getHomeFeed(
                params: GetHomeFeedParams(limit: 1, familyMode: audioEngine.familyMode)
            )
            let (loadedPlaylists, loadedSmart, loadedHome) = try await (manualTask, smartTask, homeTask)
            playlists = loadedPlaylists
            smartPlaylists = loadedSmart
            vibes = loadedHome.vibes
            updatePlaylistsRootTemplate()
        } catch {
            updatePlaylistsRootTemplate()
        }
    }

    private func loadLibraryCountsIfNeeded(force: Bool) async {
        guard isOnlineAvailable,
              let client = sessionController.activeClient,
              !isLoadingLibraryCounts,
              force || (likedTotalCount == nil && artistsTotalCount == nil && albumsTotalCount == nil)
        else {
            return
        }

        isLoadingLibraryCounts = true
        defer { isLoadingLibraryCounts = false }

        async let likedTask = try? client.listTracks(
            params: ListTracksParams(limit: 1, preference: .liked, includeMissing: false, familyMode: audioEngine.familyMode)
        )
        async let artistsTask = try? client.listArtists(
            params: ListArtistsParams(limit: 1, includeMissing: false, familyMode: audioEngine.familyMode)
        )
        async let albumsTask = try? client.listAlbums(
            params: ListAlbumsParams(limit: 1, includeMissing: false, familyMode: audioEngine.familyMode)
        )
        let (likedPage, artistsPage, albumsPage) = await (likedTask, artistsTask, albumsTask)
        if let likedPage { likedTotalCount = likedPage.totalCount }
        if let artistsPage { artistsTotalCount = artistsPage.totalCount }
        if let albumsPage { albumsTotalCount = albumsPage.totalCount }
        updateLibraryRootTemplate()
    }

    // MARK: - Helpers

    private var isOnlineAvailable: Bool {
        switch sessionController.state {
        case .authenticated:
            // Do not gate authenticated CarPlay tabs on `NWPathMonitor.isOnline`: wireless CarPlay
            // connects iPhone to a local no-internet Wi-Fi AP while routing traffic over Cellular +
            // Tailscale VPN, which can cause false `.unsatisfied` reports even when API calls succeed.
            return true
        case .offlineCached, .bootstrapping, .unauthenticated:
            return false
        }
    }

    private func currentAuthSnapshot() -> CarPlayAuthSnapshot {
        switch sessionController.state {
        case .unauthenticated:
            return .unauthenticated
        case let .authenticated(session, _):
            return .authenticated(profileName: session.profile.name)
        case let .offlineCached(session, _, _):
            return .offlineCached(profileName: session.profile.name)
        case .bootstrapping:
            if let primed = sessionController.bootstrappingSession {
                return .offlineCached(profileName: primed.profile.name)
            }
            return .unauthenticated
        }
    }

    private func collectOfflineBundleSummaries() -> [CarPlayOfflineBundleSummary] {
        guard let store = sessionController.offlineStore else {
            return []
        }
        let familyMode = audioEngine.familyMode
        return store.allBundles().map { bundle in
            let playableCount = store.playableOfflineTracks(
                forBundleId: bundle.id,
                familyMode: familyMode
            ).count
            return CarPlayOfflineBundleSummary(bundle: bundle, playableTrackCount: playableCount)
        }
    }

    private func selectTab(_ tabId: CarPlayTabId) {
        guard let tabBarTemplate,
              let index = CarPlayTabId.allCases.firstIndex(of: tabId),
              index < tabBarTemplate.templates.count
        else {
            return
        }
        interfaceController?.popToRootTemplate(animated: false, completion: nil)
        tabBarTemplate.selectTemplate(at: index)
        if tabId == .offline {
            updateOfflineRootTemplate()
        }
    }

    /// Pushes a browse template while keeping browse depth <= 3 (leaving room for Now Playing [4]
    /// and Up Next [5] inside CarPlay's 5-template stack ceiling).
    private func pushBrowseTemplate(_ template: CPListTemplate) async {
        guard let interfaceController else { return }
        while interfaceController.templates.count >= CarPlayLimits.maximumTemplateDepth - 2 {
            _ = try? await interfaceController.popTemplate(animated: false)
        }
        _ = try? await interfaceController.pushTemplate(template, animated: true)
    }

    private func clearCachedOnlineBrowseData() {
        homeFeed = nil
        playlists = []
        smartPlaylists = []
        vibes = []
        likedTotalCount = nil
        artistsTotalCount = nil
        albumsTotalCount = nil
    }

    private func makeCPSections<Action: Equatable & Sendable>(
        _ sectionModels: [CarPlayListSectionModel<Action>],
        allowNetworkArtwork: Bool,
        onSelect: @escaping @MainActor @Sendable (Action) async -> Void
    ) -> [CPListSection] {
        let fetcher = sessionController.activeClient
        let offlineResolver = sessionController.offlineStore

        return sectionModels.map { sectionModel in
            let cpItems: [CPListItem] = sectionModel.items.map { itemModel in
                let placeholder = artworkLoader.placeholderImage(systemImageName: itemModel.systemImageName)
                let accessoryType: CPListItemAccessoryType
                let accessoryImage: UIImage?
                switch itemModel.accessory {
                case .none:
                    accessoryType = .none
                    accessoryImage = nil
                case .disclosure:
                    accessoryType = .disclosureIndicator
                    accessoryImage = nil
                case .cloud:
                    accessoryType = .cloud
                    accessoryImage = nil
                case .downloaded:
                    accessoryType = .none
                    accessoryImage = UIImage(systemName: "arrow.down.circle.fill")?
                        .withTintColor(.systemGreen, renderingMode: .alwaysOriginal)
                }

                let cpItem = CPListItem(
                    text: itemModel.title,
                    detailText: itemModel.subtitle,
                    image: placeholder,
                    accessoryImage: accessoryImage,
                    accessoryType: accessoryType
                )
                cpItem.isExplicitContent = itemModel.isExplicit
                cpItem.isPlaying = itemModel.isPlaying

                artworkLoader.loadListItemArtwork(
                    hash: itemModel.artworkHash,
                    into: cpItem,
                    fetcher: fetcher,
                    offlineResolver: offlineResolver,
                    allowNetwork: allowNetworkArtwork
                )

                let action = itemModel.action
                cpItem.handler = { _, completion in
                    let box = CarPlayCompletionBox(completion)
                    Task { @MainActor in
                        defer { box.finish() }
                        await onSelect(action)
                    }
                }
                return cpItem
            }

            return CPListSection(
                items: cpItems,
                header: sectionModel.header,
                sectionIndexTitle: nil
            )
        }
    }
}
