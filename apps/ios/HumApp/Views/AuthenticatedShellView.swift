import HumKit
import SwiftUI

/// Authenticated 4-tab iPhone Air shell with persistent Mini-Player docked above the tab bar:
/// - Tab 1: Home & `hum` DJ
/// - Tab 2: Library & Universal Search
/// - Tab 3: Playlists & Vibes
/// - Tab 4: Offline & Settings
struct AuthenticatedShellView: View {
    enum Tab: Hashable {
        case home
        case library
        case playlists
        case settings
    }

    let controller: AppSessionController
    let session: StoredAccountSession
    let client: HumAPIClient
    let offlineNotice: String?

    @State private var selectedTab: Tab = .home
    @State private var homePath: [HumNavigationRoute] = []
    @State private var libraryPath: [HumNavigationRoute] = []
    @State private var playlistsPath: [HumNavigationRoute] = []
    @State private var settingsPath: [HumNavigationRoute] = []

    @State private var homeViewModel: HomeViewModel
    @State private var libraryViewModel: LibraryViewModel
    @State private var playlistsViewModel: PlaylistsViewModel
    @State private var settingsViewModel: SettingsViewModel
    @State private var lyricsViewModel: LyricsViewModel

    @State private var isNowPlayingPresented = false
    @State private var trackForAddToPlaylist: Track?
    @State private var hasWiredCallbacks = false

    private var engine: HumAudioEngine {
        controller.audioEngine
    }

    private var artworkCache: ArtworkCache {
        controller.artworkCache
    }

    init(
        controller: AppSessionController,
        session: StoredAccountSession,
        client: HumAPIClient,
        offlineNotice: String?
    ) {
        self.controller = controller
        self.session = session
        self.client = client
        self.offlineNotice = offlineNotice

        let engine = controller.audioEngine
        _homeViewModel = State(initialValue: HomeViewModel(api: client, audioEngine: engine))
        _libraryViewModel = State(initialValue: LibraryViewModel(api: client, audioEngine: engine))
        _playlistsViewModel = State(initialValue: PlaylistsViewModel(api: client, audioEngine: engine))
        _settingsViewModel = State(initialValue: SettingsViewModel(api: client, audioEngine: engine))
        _lyricsViewModel = State(
            initialValue: LyricsViewModel(
                fetcher: client,
                offlineResolver: controller.offlineStore
            )
        )
    }

    var body: some View {
        TabView(selection: $selectedTab) {
            NavigationStack(path: $homePath) {
                HomeTabView(
                    viewModel: homeViewModel,
                    audioEngine: engine,
                    artworkCache: artworkCache,
                    fetcher: client,
                    offlineNotice: offlineNotice,
                    onReconnect: { await controller.retryConnection() },
                    onNavigate: { route in homePath.append(route) },
                    onOpenVibes: { selectedTab = .playlists },
                    makeTrackActions: { track in makeTrackActions(for: track, onTab: .home) }
                )
                .navigationDestination(for: HumNavigationRoute.self) { route in
                    destinationView(for: route, onTab: .home)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                dockedMiniPlayer
            }
            .tabItem {
                Label("Home", systemImage: "house.fill")
            }
            .tag(Tab.home)

            NavigationStack(path: $libraryPath) {
                LibraryTabView(
                    viewModel: libraryViewModel,
                    audioEngine: engine,
                    artworkCache: artworkCache,
                    fetcher: client,
                    offlineNotice: offlineNotice,
                    onNavigate: { route in libraryPath.append(route) },
                    makeTrackActions: { track in makeTrackActions(for: track, onTab: .library) }
                )
                .navigationDestination(for: HumNavigationRoute.self) { route in
                    destinationView(for: route, onTab: .library)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                dockedMiniPlayer
            }
            .tabItem {
                Label("Library", systemImage: "music.note.list")
            }
            .tag(Tab.library)

            NavigationStack(path: $playlistsPath) {
                PlaylistsTabView(
                    viewModel: playlistsViewModel,
                    artworkCache: artworkCache,
                    fetcher: client,
                    offlineNotice: offlineNotice,
                    onNavigate: { route in playlistsPath.append(route) }
                )
                .navigationDestination(for: HumNavigationRoute.self) { route in
                    destinationView(for: route, onTab: .playlists)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                dockedMiniPlayer
            }
            .tabItem {
                Label("Playlists", systemImage: "rectangle.stack.fill")
            }
            .tag(Tab.playlists)

            NavigationStack(path: $settingsPath) {
                SettingsTabView(
                    viewModel: settingsViewModel,
                    eqViewModel: controller.eqViewModel,
                    session: session,
                    offlineDownloadManager: controller.offlineDownloadManager,
                    offlineSyncCoordinator: controller.offlineSyncCoordinator,
                    offlineNotice: offlineNotice,
                    onOpenOfflineBundle: { bundleId in
                        settingsPath.append(.offlineBundle(bundleId: bundleId))
                    },
                    onOpenEqualizer: {
                        settingsPath.append(.equalizer)
                    },
                    onReconnect: { await controller.retryConnection() },
                    onSignOut: {
                        await artworkCache.clearMemoryCache()
                        await artworkCache.setOfflineResolver(nil)
                        lyricsViewModel.setOfflineResolver(nil)
                        lyricsViewModel.clearCache()
                        await controller.signOut()
                    }
                )
                .navigationDestination(for: HumNavigationRoute.self) { route in
                    destinationView(for: route, onTab: .settings)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                dockedMiniPlayer
            }
            .tabItem {
                Label("Settings", systemImage: "gearshape.fill")
            }
            .tag(Tab.settings)
        }
        .environment(
            \.offlineAvailability,
            OfflineAvailabilitySnapshot(
                slotKeys: controller.offlineDownloadManager?.cachedAudioSlotKeys ?? [],
                familyMode: engine.familyMode
            )
        )
        .sheet(isPresented: $isNowPlayingPresented) {
            NowPlayingSheet(
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                lyricsViewModel: lyricsViewModel,
                eqViewModel: controller.eqViewModel,
                onSetPreference: { track, preference in
                    let updated = await controller.setTrackPreference(track: track, preference: preference)
                    libraryViewModel.applyExternalTrackUpdate(updated)
                    homeViewModel.updateCachedTrack(updated)
                },
                onPivotDj: {
                    await homeViewModel.pivotDjSet()
                },
                onNavigate: { route in
                    isNowPlayingPresented = false
                    push(route, onTab: selectedTab)
                },
                onOpenFullEqualizer: {
                    isNowPlayingPresented = false
                    selectedTab = .settings
                    if settingsPath.last != .equalizer {
                        settingsPath.append(.equalizer)
                    }
                }
            )
        }
        .sheet(item: $trackForAddToPlaylist) { track in
            AddToPlaylistSheet(
                track: track,
                playlistsViewModel: playlistsViewModel,
                artworkCache: artworkCache,
                fetcher: client
            )
        }
        .overlay(alignment: .top) {
            if !isNowPlayingPresented, let eqNotice = controller.eqViewModel.routeSwitchNotice {
                Label(eqNotice, systemImage: "slider.vertical.3")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay {
                        Capsule()
                            .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75)
                    }
                    .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 4)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
            }
        }
        .animation(.spring(response: 0.32, dampingFraction: 0.82), value: controller.eqViewModel.routeSwitchNotice)
        .task {
            wireListeningFilterSyncIfNeeded()
            await wireOfflineResolvers()
            if offlineNotice == nil {
                async let settingsLoad: Void = settingsViewModel.load()
                async let homeLoad: Void = loadHomeFeedIfNeeded()
                _ = await (settingsLoad, homeLoad)
            }
        }
        .task(id: controller.offlineStore?.profileId) {
            await wireOfflineResolvers()
        }
        .onChange(of: controller.trackUpdateVersion) { _, _ in
            if let updated = controller.lastUpdatedTrack {
                libraryViewModel.applyExternalTrackUpdate(updated)
                homeViewModel.updateCachedTrack(updated)
            }
        }
    }

    @ViewBuilder
    private var dockedMiniPlayer: some View {
        Group {
            if engine.currentTrack != nil {
                MiniPlayerBar(
                    audioEngine: engine,
                    artworkCache: artworkCache,
                    fetcher: client,
                    onExpandNowPlaying: {
                        isNowPlayingPresented = true
                    }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.spring(response: 0.36, dampingFraction: 0.84), value: engine.currentTrack != nil)
    }

    @ViewBuilder
    private func destinationView(for route: HumNavigationRoute, onTab tab: Tab) -> some View {
        switch route {
        case .likedTracks:
            LikedTracksView(
                viewModel: libraryViewModel,
                playlistsViewModel: playlistsViewModel,
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                makeTrackActions: { track in makeTrackActions(for: track, onTab: tab) }
            )
        case .artistsList:
            ArtistsListView(
                viewModel: libraryViewModel,
                artworkCache: artworkCache,
                fetcher: client,
                onNavigate: { push($0, onTab: tab) }
            )
        case .albumsList:
            AlbumsListView(
                viewModel: libraryViewModel,
                artworkCache: artworkCache,
                fetcher: client,
                onNavigate: { push($0, onTab: tab) }
            )
        case let .artist(name):
            ArtistDetailView(
                artistName: name,
                apiClient: client,
                libraryViewModel: libraryViewModel,
                playlistsViewModel: playlistsViewModel,
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                onNavigate: { push($0, onTab: tab) },
                makeTrackActions: { track in makeTrackActions(for: track, onTab: tab) }
            )
        case let .album(album, artist, artworkHash, year):
            AlbumDetailView(
                albumName: album,
                artistName: artist,
                initialArtworkHash: artworkHash,
                initialYear: year,
                libraryViewModel: libraryViewModel,
                playlistsViewModel: playlistsViewModel,
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                offlineDownloadManager: controller.offlineDownloadManager,
                preferredOfflineQuality: settingsViewModel.offlineQuality,
                onNavigate: { push($0, onTab: tab) },
                makeTrackActions: { track in makeTrackActions(for: track, onTab: tab) }
            )
        case let .playlist(playlist):
            PlaylistDetailView(
                source: .playlist(playlist),
                playlistsViewModel: playlistsViewModel,
                libraryViewModel: libraryViewModel,
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                offlineDownloadManager: controller.offlineDownloadManager,
                preferredOfflineQuality: settingsViewModel.offlineQuality,
                makeTrackActions: { track, onRemove in
                    makeTrackActions(for: track, onTab: tab, onRemoveFromPlaylist: onRemove)
                }
            )
        case let .smartPlaylist(smartPlaylist):
            PlaylistDetailView(
                source: .smartPlaylist(smartPlaylist),
                playlistsViewModel: playlistsViewModel,
                libraryViewModel: libraryViewModel,
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                offlineDownloadManager: controller.offlineDownloadManager,
                preferredOfflineQuality: settingsViewModel.offlineQuality,
                makeTrackActions: { track, _ in
                    makeTrackActions(for: track, onTab: tab)
                }
            )
        case let .vibe(vibe):
            PlaylistDetailView(
                source: .vibe(vibe),
                playlistsViewModel: playlistsViewModel,
                libraryViewModel: libraryViewModel,
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                offlineDownloadManager: controller.offlineDownloadManager,
                preferredOfflineQuality: settingsViewModel.offlineQuality,
                makeTrackActions: { track, _ in
                    makeTrackActions(for: track, onTab: tab)
                }
            )
        case let .editorialCollection(collection):
            EditorialCollectionDetailView(
                collection: collection,
                homeViewModel: homeViewModel,
                playlistsViewModel: playlistsViewModel,
                libraryViewModel: libraryViewModel,
                audioEngine: engine,
                artworkCache: artworkCache,
                fetcher: client,
                makeTrackActions: { track in
                    makeTrackActions(for: track, onTab: tab)
                }
            )
        case let .offlineBundle(bundleId):
            if let manager = controller.offlineDownloadManager {
                OfflineBundleDetailView(
                    bundleId: bundleId,
                    downloadManager: manager,
                    audioEngine: engine,
                    artworkCache: artworkCache,
                    fetcher: client,
                    makeTrackActions: { track in makeTrackActions(for: track, onTab: tab) }
                )
            } else {
                ContentUnavailableView(
                    "Offline Unavailable",
                    systemImage: "arrow.down.circle",
                    description: Text("Offline downloads are currently unavailable.")
                )
            }
        case .equalizer:
            EqualizerSettingsView(
                viewModel: controller.eqViewModel,
                audioEngine: engine,
                offlineNotice: offlineNotice
            )
        }
    }

    private func push(_ route: HumNavigationRoute, onTab tab: Tab) {
        switch tab {
        case .home:
            homePath.append(route)
        case .library:
            libraryPath.append(route)
        case .playlists:
            playlistsPath.append(route)
        case .settings:
            switch route {
            case .offlineBundle, .equalizer:
                settingsPath.append(route)
            default:
                selectedTab = .library
                libraryPath.append(route)
            }
        }
    }

    private func makeTrackActions(
        for track: Track,
        onTab tab: Tab,
        onRemoveFromPlaylist: (() -> Void)? = nil
    ) -> TrackRowActions {
        TrackRowActions(
            onPlayNext: {
                engine.playNext(track)
            },
            onAddToQueue: {
                engine.addToQueue(track)
            },
            onSetPreference: { preference in
                Task {
                    let updated = await controller.setTrackPreference(track: track, preference: preference)
                    libraryViewModel.applyExternalTrackUpdate(updated)
                    homeViewModel.updateCachedTrack(updated)
                }
            },
            onStartRadio: {
                Task {
                    try? await libraryViewModel.startRadio(
                        seed: .track(trackId: track.id),
                        label: "\(track.metadata.title) Radio"
                    )
                }
            },
            onAddToPlaylist: {
                trackForAddToPlaylist = track
            },
            onGoToArtist: { artist in
                push(.artist(name: artist), onTab: tab)
            },
            onGoToAlbum: { album, artist in
                push(.album(album: album, artist: artist, artworkHash: track.artworkHash, year: track.metadata.year), onTab: tab)
            },
            onRemoveFromPlaylist: onRemoveFromPlaylist
        )
    }

    private func wireListeningFilterSyncIfNeeded() {
        guard !hasWiredCallbacks else { return }
        hasWiredCallbacks = true

        let homeVM = homeViewModel
        let libraryVM = libraryViewModel
        let playlistsVM = playlistsViewModel
        let sessionController = controller
        let profileId = session.profile.id

        libraryVM.onOfflinePreferenceFallback = { track, preference in
            if let sync = sessionController.offlineSyncCoordinator {
                let updated = await sync.enqueuePreference(track: track, preference: preference)
                sessionController.offlineDownloadManager?.refreshSnapshotFromStore()
                return updated
            }
            return track
        }

        settingsViewModel.onListeningFiltersChanged = { familyMode, hideLiveRecordings in
            sessionController.rememberFamilyMode(familyMode, forProfileId: profileId)
            homeVM.applyFamilyModeFilter(familyMode)
            libraryVM.syncListeningFilters(
                familyMode: familyMode,
                hideLiveRecordings: hideLiveRecordings
            )

            Task {
                await homeVM.load(
                    familyMode: familyMode,
                    hideLiveRecordings: hideLiveRecordings
                )
                await libraryVM.refreshLoadedSections()
                if !playlistsVM.vibes.isEmpty || !playlistsVM.playlists.isEmpty {
                    await playlistsVM.loadAll(
                        familyMode: familyMode,
                        hideLiveRecordings: hideLiveRecordings
                    )
                }
            }
        }
    }

    private func loadHomeFeedIfNeeded() async {
        if homeViewModel.feed == nil && !homeViewModel.isLoading {
            await homeViewModel.load()
        }
    }

    private func wireOfflineResolvers() async {
        let store = controller.offlineStore
        await artworkCache.setOfflineResolver(store)
        lyricsViewModel.setOfflineResolver(store)
    }
}
