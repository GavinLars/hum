import Foundation
import XCTest
@testable import HumKit

// MARK: - Deterministic Test Doubles

@MainActor
private final class MockBrowsePlayerBackend: QueuePlayerBackend {
    var onEvent: (@MainActor (QueuePlayerEvent) -> Void)?
    private(set) var currentDescriptor: QueuePlayerItemDescriptor?
    private(set) var prebufferedNextDescriptor: QueuePlayerItemDescriptor?
    private(set) var isPlaying = false
    private(set) var currentTimeSeconds: Double = 0
    private(set) var durationSeconds: Double = 0
    private(set) var pauseAtItemEnd = false

    func loadAndPlay(
        _ descriptor: QueuePlayerItemDescriptor,
        startAtSeconds: Double?,
        autoPlay: Bool
    ) {
        currentDescriptor = descriptor
        prebufferedNextDescriptor = nil
        currentTimeSeconds = startAtSeconds ?? 0
        durationSeconds = descriptor.expectedDurationSeconds
        isPlaying = autoPlay
        onEvent?(.statusChanged(autoPlay ? .playing : .paused))
    }

    func setPrebufferedNext(_ descriptor: QueuePlayerItemDescriptor?) {
        prebufferedNextDescriptor = descriptor
    }

    func setPauseAtItemEnd(_ shouldPause: Bool) {
        pauseAtItemEnd = shouldPause
    }

    func play() {
        isPlaying = true
        onEvent?(.statusChanged(.playing))
    }

    func pause() {
        isPlaying = false
        onEvent?(.statusChanged(.paused))
    }

    func seek(toSeconds seconds: Double) {
        currentTimeSeconds = seconds
    }

    func stopAndClear() {
        currentDescriptor = nil
        prebufferedNextDescriptor = nil
        isPlaying = false
        currentTimeSeconds = 0
        durationSeconds = 0
        onEvent?(.statusChanged(.idle))
    }
}

@MainActor
private final class MockBrowseAudioSession: AudioSessionControlling {
    var onInterruption: (@MainActor (AudioInterruptionEvent) -> Void)?
    var onRouteChange: (@MainActor (AudioRouteChangeEvent) -> Void)?
    var onMediaServicesReset: (@MainActor () -> Void)?

    func configureAndActivate() throws {}
    func deactivate() {}
}

private actor MockBrowseAPIService: HumBrowseAPIServicing, HumAudioAPIServicing {
    nonisolated let urlBuilder: HumURLBuilder

    var homeFeedHandler: (@Sendable (GetHomeFeedParams) async throws -> HomeFeedResponse)?
    var searchHandler: (@Sendable (UniversalSearchParams) async throws -> UniversalSearchResult)?
    var listTracksHandler: (@Sendable (ListTracksParams) async throws -> TrackPage)?
    var listAlbumsHandler: (@Sendable (ListAlbumsParams) async throws -> AlbumPage)?
    var listArtistsHandler: (@Sendable (ListArtistsParams) async throws -> ArtistPage)?
    var artistTopTracksHandler: (@Sendable (String) async throws -> ArtistTopTracksResponse)?
    var artistMediaHandler: (@Sendable (String) async throws -> ArtistMedia)?
    var playlistsList: [Playlist] = []
    var smartPlaylistsList: [SmartPlaylist] = []
    var djResponses: [DjNextSetResponse] = []
    var flowOrderHandler: (@Sendable (FlowOrderRequest) async throws -> FlowOrderResponse)?
    var settingsStatus: LibrarySettingsStatus
    var updateSettingsError: Error?

    private(set) var recordedSearchQueries: [String] = []
    private(set) var recordedTrackCursors: [String?] = []
    private(set) var recordedDjRequests: [DjNextSetRequest] = []
    private(set) var recordedSettingsUpdates: [UpdateLibrarySettingsInput] = []
    private(set) var artworkFetchCount = 0

    init(
        baseURL: URL = URL(string: "https://hum.example.ts.net:4173")!,
        settingsStatus: LibrarySettingsStatus = LibrarySettingsStatus(
            hideLiveRecordings: false,
            hiddenLiveTrackCount: 3,
            likedLiveTrackCount: 1,
            familyMode: false,
            explicitTrackCount: 4,
            cleanedTrackCount: 2,
            uncleanedExplicitTrackCount: 2,
            crossfadeSeconds: 0,
            smartCrossfade: false
        )
    ) {
        self.urlBuilder = HumURLBuilder(baseURL: baseURL)
        self.settingsStatus = settingsStatus
    }

    func setHomeFeedHandler(_ handler: @escaping @Sendable (GetHomeFeedParams) async throws -> HomeFeedResponse) {
        homeFeedHandler = handler
    }

    func setSearchHandler(_ handler: @escaping @Sendable (UniversalSearchParams) async throws -> UniversalSearchResult) {
        searchHandler = handler
    }

    func setListTracksHandler(_ handler: @escaping @Sendable (ListTracksParams) async throws -> TrackPage) {
        listTracksHandler = handler
    }

    func setDjResponses(_ responses: [DjNextSetResponse]) {
        djResponses = responses
    }

    func setFlowOrderHandler(_ handler: @escaping @Sendable (FlowOrderRequest) async throws -> FlowOrderResponse) {
        flowOrderHandler = handler
    }

    func setArtistMediaHandler(_ handler: @escaping @Sendable (String) async throws -> ArtistMedia) {
        artistMediaHandler = handler
    }

    func setUpdateSettingsError(_ error: Error?) {
        updateSettingsError = error
    }

    func currentBearerToken() async -> String? {
        "test-bearer-token"
    }

    func getHomeFeed(params: GetHomeFeedParams) async throws -> HomeFeedResponse {
        if let homeFeedHandler {
            return try await homeFeedHandler(params)
        }
        return HomeFeedResponse(
            recentlyPlayed: [],
            rediscover: [],
            recentlyAdded: [],
            unheardGems: [],
            vibes: [],
            editorialCollections: [],
            hideLiveRecordings: settingsStatus.hideLiveRecordings,
            familyMode: settingsStatus.familyMode,
            generatedAt: "2026-12-23T00:00:00.000Z"
        )
    }

    func getEditorialCollection(
        id: EditorialCollectionId,
        params: GetEditorialCollectionParams
    ) async throws -> EditorialCollectionDetailResponse {
        let collection = EditorialCollection(
            id: id,
            title: "Mock Collection",
            subtitle: "Mock subtitle",
            paletteKey: .amberGold,
            artistNames: [],
            trackCount: 0,
            previewTracks: []
        )
        return EditorialCollectionDetailResponse(
            collection: collection,
            tracks: [],
            hideLiveRecordings: params.hideLiveRecordings ?? settingsStatus.hideLiveRecordings,
            familyMode: params.familyMode ?? settingsStatus.familyMode,
            generatedAt: "2026-12-24T00:00:00.000Z"
        )
    }

    func universalSearch(params: UniversalSearchParams) async throws -> UniversalSearchResult {
        recordedSearchQueries.append(params.q)
        if let searchHandler {
            return try await searchHandler(params)
        }
        return UniversalSearchResult(
            query: params.q,
            topResult: nil,
            tracks: [],
            albums: [],
            artists: [],
            playlists: [],
            smartPlaylists: [],
            vibes: []
        )
    }

    func listTracks(params: ListTracksParams) async throws -> TrackPage {
        recordedTrackCursors.append(params.cursor)
        if let listTracksHandler {
            return try await listTracksHandler(params)
        }
        return TrackPage(items: [], nextCursor: nil, totalCount: 0)
    }

    func listAlbums(params: ListAlbumsParams) async throws -> AlbumPage {
        if let listAlbumsHandler {
            return try await listAlbumsHandler(params)
        }
        return AlbumPage(items: [], nextCursor: nil, totalCount: 0)
    }

    func listArtists(params: ListArtistsParams) async throws -> ArtistPage {
        if let listArtistsHandler {
            return try await listArtistsHandler(params)
        }
        return ArtistPage(items: [], nextCursor: nil, totalCount: 0)
    }

    func getArtistTopTracks(
        artist: String,
        limit: Int?,
        refresh: Bool?,
        hideLiveRecordings: Bool?,
        familyMode: Bool?
    ) async throws -> ArtistTopTracksResponse {
        if let artistTopTracksHandler {
            return try await artistTopTracksHandler(artist)
        }
        return ArtistTopTracksResponse(
            artist: artist,
            origin: .libraryFallback,
            cached: true,
            fetchedAt: nil,
            items: [],
            totalMatched: 0,
            appearsOn: []
        )
    }

    func getArtistMedia(name: String) async throws -> ArtistMedia {
        if let artistMediaHandler {
            return try await artistMediaHandler(name)
        }
        return ArtistMedia(
            artistKey: name.lowercased(),
            displayName: name,
            bio: nil,
            accentHex: "#4f46e5",
            source: .none,
            manualOverride: false,
            hasPortrait: false,
            portraitUrl: nil,
            hasHeroImage: false,
            heroImageUrl: nil,
            hasWordmark: false,
            wordmarkUrl: nil,
            hasHeroVideo: false,
            heroVideoUrl: nil,
            enrichedAt: nil,
            updatedAt: "2026-12-23T00:00:00.000Z",
            similarArtists: []
        )
    }

    func listPlaylists() async throws -> [Playlist] {
        playlistsList
    }

    func getPlaylist(id: String) async throws -> PlaylistDetailResponse {
        guard let playlist = playlistsList.first(where: { $0.id == id }) else {
            throw HumAPIError.serverError(statusCode: 404, code: "NOT_FOUND", message: "Not found")
        }
        return PlaylistDetailResponse(playlist: playlist, items: [], totalCount: 0)
    }

    func createPlaylist(_ input: CreatePlaylistInput) async throws -> Playlist {
        let created = Playlist(
            id: "pl-\(playlistsList.count + 1)",
            name: input.name,
            description: input.description ?? "",
            coverStyle: input.coverStyle ?? .mosaic,
            coverPreset: input.coverPreset,
            coverImageHash: nil,
            createdAt: "2026-12-23T00:00:00.000Z",
            updatedAt: "2026-12-23T00:00:00.000Z",
            trackCount: input.trackIds?.count ?? 0,
            totalDurationSeconds: 0,
            mosaicArtworkHashes: []
        )
        playlistsList.insert(created, at: 0)
        return created
    }

    func updatePlaylist(id: String, patch: UpdatePlaylistInput) async throws -> Playlist {
        guard let index = playlistsList.firstIndex(where: { $0.id == id }) else {
            throw HumAPIError.serverError(statusCode: 404, code: "NOT_FOUND", message: "Not found")
        }
        let existing = playlistsList[index]
        let updated = Playlist(
            id: existing.id,
            name: patch.name ?? existing.name,
            description: patch.description ?? existing.description,
            coverStyle: patch.coverStyle ?? existing.coverStyle,
            coverPreset: patch.coverPreset ?? existing.coverPreset,
            coverImageHash: existing.coverImageHash,
            createdAt: existing.createdAt,
            updatedAt: "2026-12-23T00:01:00.000Z",
            trackCount: existing.trackCount,
            totalDurationSeconds: existing.totalDurationSeconds,
            mosaicArtworkHashes: existing.mosaicArtworkHashes
        )
        playlistsList[index] = updated
        return updated
    }

    func deletePlaylist(id: String) async throws {
        playlistsList.removeAll { $0.id == id }
    }

    func addPlaylistTracks(playlistId: String, trackIds: [String]) async throws -> AddPlaylistTracksResponse {
        guard let index = playlistsList.firstIndex(where: { $0.id == playlistId }) else {
            throw HumAPIError.serverError(statusCode: 404, code: "NOT_FOUND", message: "Not found")
        }
        let existing = playlistsList[index]
        let updated = Playlist(
            id: existing.id,
            name: existing.name,
            description: existing.description,
            coverStyle: existing.coverStyle,
            coverPreset: existing.coverPreset,
            coverImageHash: existing.coverImageHash,
            createdAt: existing.createdAt,
            updatedAt: existing.updatedAt,
            trackCount: existing.trackCount + trackIds.count,
            totalDurationSeconds: existing.totalDurationSeconds,
            mosaicArtworkHashes: existing.mosaicArtworkHashes
        )
        playlistsList[index] = updated
        return AddPlaylistTracksResponse(addedCount: trackIds.count, skippedDuplicateIds: [], playlist: updated)
    }

    func removePlaylistTrack(playlistId: String, trackId: String) async throws -> Playlist {
        guard let index = playlistsList.firstIndex(where: { $0.id == playlistId }) else {
            throw HumAPIError.serverError(statusCode: 404, code: "NOT_FOUND", message: "Not found")
        }
        let existing = playlistsList[index]
        let updated = Playlist(
            id: existing.id,
            name: existing.name,
            description: existing.description,
            coverStyle: existing.coverStyle,
            coverPreset: existing.coverPreset,
            coverImageHash: existing.coverImageHash,
            createdAt: existing.createdAt,
            updatedAt: existing.updatedAt,
            trackCount: max(0, existing.trackCount - 1),
            totalDurationSeconds: existing.totalDurationSeconds,
            mosaicArtworkHashes: existing.mosaicArtworkHashes
        )
        playlistsList[index] = updated
        return updated
    }

    func listSmartPlaylists() async throws -> [SmartPlaylist] {
        smartPlaylistsList
    }

    func evaluateSmartPlaylistTracks(
        id: String,
        includeMissing: Bool?,
        hideLiveRecordings: Bool?,
        familyMode: Bool?
    ) async throws -> SmartPlaylistTracksResponse {
        guard let smart = smartPlaylistsList.first(where: { $0.id == id }) else {
            throw HumAPIError.serverError(statusCode: 404, code: "NOT_FOUND", message: "Not found")
        }
        return SmartPlaylistTracksResponse(smartPlaylist: smart, items: [], totalCount: 0)
    }

    func evaluateVibe(
        _ vibe: Vibe,
        includeMissing: Bool?,
        hideLiveRecordings: Bool?,
        familyMode: Bool?
    ) async throws -> SmartPlaylistPreviewResponse {
        SmartPlaylistPreviewResponse(items: [], totalCount: 0)
    }

    func generateRadio(_ request: RadioRequest) async throws -> RadioResponse {
        RadioResponse(tracks: [], reason: "Test Radio", seed: request.seed, mode: request.mode ?? .balanced)
    }

    func computeFlowOrder(_ request: FlowOrderRequest) async throws -> FlowOrderResponse {
        if let flowOrderHandler {
            return try await flowOrderHandler(request)
        }
        return FlowOrderResponse(
            trackIds: request.trackIds.reversed(),
            mode: request.mode ?? .smooth,
            summary: FlowOrderSummary(
                averageScore: 0.9,
                harmonicMatches: 2,
                tempoMatches: 2,
                analyzedTrackCount: request.trackIds.count,
                transitionCount: max(0, request.trackIds.count - 1)
            )
        )
    }

    func setTrackPreference(trackId: String, preference: Preference) async throws -> Track {
        await BrowseViewModelsTests.makeTrack(id: trackId, title: "Updated \(trackId)", preference: preference)
    }

    func getSettings() async throws -> LibrarySettingsStatus {
        settingsStatus
    }

    func updateSettings(_ input: UpdateLibrarySettingsInput) async throws -> LibrarySettingsStatus {
        recordedSettingsUpdates.append(input)
        if let updateSettingsError {
            throw updateSettingsError
        }
        settingsStatus = LibrarySettingsStatus(
            hideLiveRecordings: input.hideLiveRecordings ?? settingsStatus.hideLiveRecordings,
            hiddenLiveTrackCount: settingsStatus.hiddenLiveTrackCount,
            likedLiveTrackCount: settingsStatus.likedLiveTrackCount,
            familyMode: input.familyMode ?? settingsStatus.familyMode,
            explicitTrackCount: settingsStatus.explicitTrackCount,
            cleanedTrackCount: settingsStatus.cleanedTrackCount,
            uncleanedExplicitTrackCount: settingsStatus.uncleanedExplicitTrackCount,
            crossfadeSeconds: input.crossfadeSeconds ?? settingsStatus.crossfadeSeconds,
            smartCrossfade: input.smartCrossfade ?? settingsStatus.smartCrossfade
        )
        return settingsStatus
    }

    func fetchNextDjSet(_ request: DjNextSetRequest) async throws -> DjNextSetResponse {
        recordedDjRequests.append(request)
        if !djResponses.isEmpty {
            return djResponses.removeFirst()
        }
        throw HumAPIError.serverError(statusCode: 500, code: "NO_DJ_FIXTURE", message: "No DJ response queued")
    }

    func recordDjFeedback(_ input: DjFeedbackInput) async throws -> DjFeedbackRecord {
        DjFeedbackRecord(
            id: "fb-1",
            profileId: "profile-1",
            chapterKind: input.chapterKind,
            vibeSlug: input.vibeSlug,
            artist: input.artist,
            genre: input.genre,
            trackId: input.trackId,
            event: input.event,
            createdAt: "2026-12-23T00:00:00.000Z"
        )
    }

    func recordPlayEvent(trackId: String, input: RecordPlayEventInput) async throws -> RecordPlayEventResult {
        let track = await BrowseViewModelsTests.makeTrack(id: trackId, title: trackId)
        return RecordPlayEventResult(
            playEvent: PlayEvent(
                id: "pe-1",
                trackId: trackId,
                playedAt: "2026-12-23T00:00:00.000Z",
                listenedSeconds: input.listenedSeconds,
                completed: input.completed ?? false
            ),
            track: track,
            countedAsPlay: true
        )
    }

    func fetchArtworkData(forHash hash: String, square: Bool) async throws -> Data {
        artworkFetchCount += 1
        return Data([0xFF, 0xD8, 0xFF, 0xE0])
    }

    func prewarmTrack(id trackId: String, options: StreamURLOptions) async throws -> PrewarmTrackResponse {
        PrewarmTrackResponse(status: .cached, profile: .transcoded, transcodeFormat: .aac, targetBitrateKbps: 256)
    }
}

// MARK: - Test Suite

@MainActor
final class BrowseViewModelsTests: XCTestCase {
    static func makeTrack(
        id: String,
        title: String,
        artist: String = "Miles Davis",
        album: String = "Kind of Blue",
        discNumber: Int? = 1,
        trackNumber: Int? = 1,
        preference: Preference = .neutral,
        contentRating: ContentRating = .clean,
        cleanVariantKind: CleanVariantKind? = nil
    ) -> Track {
        Track(
            id: id,
            libraryRootId: "root-1",
            relativePath: "\(artist)/\(album)/\(id).opus",
            contentHash: "hash-\(id)",
            artworkHash: nil,
            codec: "opus",
            bitrateKbps: 160,
            durationSeconds: 210,
            sizeBytes: 4_000_000,
            mtimeMs: 1_700_000_000_000,
            metadata: TrackMetadata(
                title: title,
                artist: artist,
                album: album,
                albumArtist: artist,
                discNumber: discNumber,
                trackNumber: trackNumber,
                year: 1959,
                genres: ["Jazz"]
            ),
            preference: preference,
            tags: [],
            autoVibeIds: [.chill],
            playCount: 5,
            addedAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            missing: false,
            contentRating: contentRating,
            contentRatingSource: .tag,
            cleanVariantKind: cleanVariantKind
        )
    }

    private func makeEngine(api: MockBrowseAPIService) -> HumAudioEngine {
        let engine = HumAudioEngine(
            backend: MockBrowsePlayerBackend(),
            audioSession: MockBrowseAudioSession()
        )
        engine.configure(apiService: api, bearerToken: "test-bearer-token")
        return engine
    }

    // MARK: - 1. Cursor Pagination

    func testLibraryCursorPaginationAppendsPagesAndDeduplicates() async {
        let api = MockBrowseAPIService()
        let page1Tracks = [
            Self.makeTrack(id: "t1", title: "So What"),
            Self.makeTrack(id: "t2", title: "Freddie Freeloader"),
        ]
        let page2Tracks = [
            // Overlap t2 intentionally to verify deduplication.
            Self.makeTrack(id: "t2", title: "Freddie Freeloader"),
            Self.makeTrack(id: "t3", title: "Blue in Green"),
            Self.makeTrack(id: "t4", title: "All Blues"),
        ]

        await api.setListTracksHandler { params in
            if params.cursor == nil {
                return TrackPage(items: page1Tracks, nextCursor: "cursor-page-2", totalCount: 4)
            }
            if params.cursor == "cursor-page-2" {
                return TrackPage(items: page2Tracks, nextCursor: nil, totalCount: 4)
            }
            return TrackPage(items: [], nextCursor: nil, totalCount: 4)
        }

        let engine = makeEngine(api: api)
        let viewModel = LibraryViewModel(api: api, audioEngine: engine, pageSize: 2)

        await viewModel.loadTracks(reset: true)
        XCTAssertEqual(viewModel.tracks.map(\.id), ["t1", "t2"])
        XCTAssertEqual(viewModel.tracksTotalCount, 4)
        XCTAssertEqual(viewModel.tracksNextCursor, "cursor-page-2")

        // Reaching end of page 1 triggers page 2 fetch.
        await viewModel.loadNextTracksPageIfNeeded(currentTrackId: "t2")
        XCTAssertEqual(viewModel.tracks.map(\.id), ["t1", "t2", "t3", "t4"])
        XCTAssertNil(viewModel.tracksNextCursor)

        // Calling again after cursor is exhausted makes no extra network request.
        await viewModel.loadNextTracksPageIfNeeded(currentTrackId: "t4")
        let cursors = await api.recordedTrackCursors
        XCTAssertEqual(cursors, [nil, "cursor-page-2"])
    }

    // MARK: - 2. Search Debouncing

    func testUniversalSearchDebouncesRapidKeystrokesAndClearsCleanly() async throws {
        let api = MockBrowseAPIService()
        let matchedTrack = Self.makeTrack(id: "t-kind", title: "Kind of Blue")
        await api.setSearchHandler { params in
            UniversalSearchResult(
                query: params.q,
                topResult: .track(matchedTrack),
                tracks: [matchedTrack],
                albums: [],
                artists: [],
                playlists: [],
                smartPlaylists: [],
                vibes: []
            )
        }

        let engine = makeEngine(api: api)
        // Use a short 40ms debounce window for fast deterministic testing.
        let viewModel = LibraryViewModel(
            api: api,
            audioEngine: engine,
            debounceNanoseconds: 40_000_000
        )

        viewModel.updateSearchQuery("k")
        viewModel.updateSearchQuery("ki")
        viewModel.updateSearchQuery("kind")
        XCTAssertTrue(viewModel.isSearching)

        try await Task.sleep(nanoseconds: 120_000_000)

        let queries = await api.recordedSearchQueries
        XCTAssertEqual(queries, ["kind"])
        XCTAssertEqual(viewModel.searchResult?.query, "kind")
        XCTAssertEqual(viewModel.searchResult?.tracks.map(\.id), ["t-kind"])
        XCTAssertFalse(viewModel.isSearching)

        // Clearing query cancels/clears immediately.
        viewModel.updateSearchQuery("   ")
        XCTAssertNil(viewModel.searchResult)
        XCTAssertFalse(viewModel.isSearching)
        XCTAssertFalse(viewModel.isSearchActive)
    }

    // MARK: - 3. hum DJ Start & Pivot State Transitions

    func testHomeViewModelStartsAndPivotsHumDjChapters() async {
        let api = MockBrowseAPIService()
        let chapter1Tracks = [
            Self.makeTrack(id: "dj-1", title: "Late Night Opener"),
            Self.makeTrack(id: "dj-2", title: "Midnight Groove"),
            Self.makeTrack(id: "dj-2b", title: "After Hours Drift"),
        ]
        let chapter2Tracks = [
            Self.makeTrack(id: "dj-3", title: "High Energy Switch"),
            Self.makeTrack(id: "dj-4", title: "Peak Momentum"),
            Self.makeTrack(id: "dj-5", title: "Finale Surge"),
        ]
        let set1 = DjSet(
            setId: "set-1",
            kind: .timeOfDayVibe,
            headline: "Late Night Focus",
            subtitle: "Smooth tracks matched to the hour.",
            vibeSlug: .lateNight,
            trackIds: chapter1Tracks.map(\.id)
        )
        let set2 = DjSet(
            setId: "set-2",
            kind: .energyLift,
            headline: "Energy Lift",
            subtitle: "Shifting gears with upbeat favorites.",
            vibeSlug: .hype,
            trackIds: chapter2Tracks.map(\.id)
        )
        await api.setDjResponses([
            DjNextSetResponse(set: set1, tracks: chapter1Tracks),
            DjNextSetResponse(set: set2, tracks: chapter2Tracks),
        ])

        let engine = makeEngine(api: api)
        let homeVM = HomeViewModel(api: api, audioEngine: engine)

        XCTAssertFalse(homeVM.isDjActive)
        XCTAssertNil(homeVM.currentDjSet)

        await homeVM.startDj()
        XCTAssertTrue(homeVM.isDjActive)
        XCTAssertEqual(homeVM.currentDjSet?.headline, "Late Night Focus")
        XCTAssertEqual(homeVM.currentDjSet?.subtitle, "Smooth tracks matched to the hour.")
        XCTAssertEqual(engine.currentTrack?.id, "dj-1")

        await homeVM.pivotDjSet()
        XCTAssertTrue(homeVM.isDjActive)
        XCTAssertEqual(homeVM.currentDjSet?.headline, "Energy Lift")
        XCTAssertEqual(homeVM.currentDjSet?.vibeSlug, .hype)
        XCTAssertEqual(engine.currentTrack?.id, "dj-3")

        let requests = await api.recordedDjRequests
        XCTAssertEqual(requests.count, 2)
        XCTAssertEqual(requests[0].pivotRequested, false)
        XCTAssertEqual(requests[1].pivotRequested, true)
        XCTAssertEqual(requests[1].previousChapterKind, .timeOfDayVibe)
    }

    // MARK: - 4. Reactive FamilyMode Queue Pruning & View Filtering

    func testEnablingFamilyModePrunesActiveQueueAndFiltersCachedViews() async {
        let api = MockBrowseAPIService()
        let cleanTrack = Self.makeTrack(id: "clean-1", title: "Clean Track", contentRating: .clean)
        let explicitUncleaned = Self.makeTrack(
            id: "exp-raw",
            title: "Uncleaned Explicit",
            contentRating: .explicit,
            cleanVariantKind: nil
        )
        let explicitCleaned = Self.makeTrack(
            id: "exp-clean",
            title: "Cleaned Explicit",
            contentRating: .explicit,
            cleanVariantKind: .generatedAudio
        )

        await api.setListTracksHandler { _ in
            TrackPage(items: [cleanTrack, explicitUncleaned, explicitCleaned], nextCursor: nil, totalCount: 3)
        }
        await api.setHomeFeedHandler { _ in
            HomeFeedResponse(
                recentlyPlayed: [.track(track: explicitUncleaned, lastPlayedAt: "2026-12-23T00:00:00.000Z")],
                rediscover: [cleanTrack, explicitUncleaned, explicitCleaned],
                recentlyAdded: [],
                unheardGems: [explicitUncleaned],
                vibes: [],
                hideLiveRecordings: false,
                familyMode: false,
                generatedAt: "2026-12-23T00:00:00.000Z"
            )
        }

        let suiteName = "com.hum.tests.settings.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let engine = makeEngine(api: api)
        let homeVM = HomeViewModel(api: api, audioEngine: engine)
        let libraryVM = LibraryViewModel(api: api, audioEngine: engine)
        let settingsVM = SettingsViewModel(api: api, audioEngine: engine, userDefaults: defaults)

        settingsVM.onListeningFiltersChanged = { familyMode, hideLive in
            homeVM.applyFamilyModeFilter(familyMode)
            libraryVM.syncListeningFilters(familyMode: familyMode, hideLiveRecordings: hideLive)
        }

        await homeVM.load()
        await libraryVM.loadTracks(reset: true)

        // Start playback on the uncleaned explicit track with clean + cleaned-explicit up next.
        engine.play(track: explicitUncleaned, in: [explicitUncleaned, cleanTrack, explicitCleaned])
        XCTAssertEqual(engine.currentTrack?.id, "exp-raw")
        XCTAssertEqual(libraryVM.tracks.count, 3)

        // Turn FamilyMode ON.
        await settingsVM.setFamilyMode(true)

        XCTAssertTrue(settingsVM.familyMode)
        XCTAssertTrue(engine.familyMode)
        // Active queue reactively pruned uncleaned explicit track and advanced to clean-1.
        XCTAssertEqual(engine.currentTrack?.id, "clean-1")
        XCTAssertEqual(engine.queue.state.queue.trackIds, ["clean-1", "exp-clean"])
        // Library & Home cached lists reactively pruned uncleaned explicit track while retaining cleaned explicit.
        XCTAssertEqual(libraryVM.tracks.map(\.id), ["clean-1", "exp-clean"])
        XCTAssertEqual(homeVM.feed?.rediscover.map(\.id), ["clean-1", "exp-clean"])
        XCTAssertEqual(homeVM.feed?.recentlyPlayed.count, 0)
        XCTAssertEqual(homeVM.feed?.unheardGems.count, 0)

        let updates = await api.recordedSettingsUpdates
        XCTAssertEqual(updates.last?.familyMode, true)
    }

    func testFamilyModeRollsBackWhenServerPatchFails() async {
        let api = MockBrowseAPIService()
        await api.setUpdateSettingsError(
            HumAPIError.serverError(statusCode: 500, code: "INTERNAL", message: "Server unavailable")
        )

        let suiteName = "com.hum.tests.rollback.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let engine = makeEngine(api: api)
        let settingsVM = SettingsViewModel(api: api, audioEngine: engine, userDefaults: defaults)

        await settingsVM.setFamilyMode(true)

        XCTAssertFalse(settingsVM.familyMode)
        XCTAssertFalse(engine.familyMode)
        XCTAssertNotNil(settingsVM.errorMessage)
    }

    // MARK: - 5. Canonical Album Ordering & Playlists FlowOrder

    func testCanonicalAlbumTrackSortingOrdersByDiscThenTrackNumber() {
        let tracks = [
            Self.makeTrack(id: "d2t1", title: "Disc 2 Track 1", discNumber: 2, trackNumber: 1),
            Self.makeTrack(id: "d1t3", title: "Disc 1 Track 3", discNumber: 1, trackNumber: 3),
            Self.makeTrack(id: "d1t1", title: "Disc 1 Track 1", discNumber: nil, trackNumber: 1),
            Self.makeTrack(id: "d1tnil", title: "Bonus Track", discNumber: 1, trackNumber: nil),
            Self.makeTrack(id: "d1t2", title: "Disc 1 Track 2", discNumber: 1, trackNumber: 2),
        ]

        let sorted = tracks.sortedInCanonicalAlbumOrder()
        XCTAssertEqual(sorted.map(\.id), ["d1t1", "d1t2", "d1t3", "d1tnil", "d2t1"])
    }

    func testPlaylistsCrudAndSmartFlowPlayback() async throws {
        let api = MockBrowseAPIService()
        let engine = makeEngine(api: api)
        let playlistsVM = PlaylistsViewModel(api: api, audioEngine: engine)

        let created = try await playlistsVM.createPlaylist(name: "Road Trip")
        XCTAssertEqual(playlistsVM.playlists.map(\.name), ["Road Trip"])

        _ = try await playlistsVM.renamePlaylist(id: created.id, newName: "Highway Drive")
        XCTAssertEqual(playlistsVM.playlists.first?.name, "Highway Drive")

        let tracks = [
            Self.makeTrack(id: "f1", title: "Track 1"),
            Self.makeTrack(id: "f2", title: "Track 2"),
            Self.makeTrack(id: "f3", title: "Track 3"),
        ]
        await api.setFlowOrderHandler { _ in
            FlowOrderResponse(
                trackIds: ["f1", "f3", "f2"],
                mode: .smooth,
                summary: FlowOrderSummary(
                    averageScore: 0.92,
                    harmonicMatches: 2,
                    tempoMatches: 2,
                    analyzedTrackCount: 3,
                    transitionCount: 2
                )
            )
        }

        await playlistsVM.playCollection(
            tracks: tracks,
            mode: .flowOrder(.smooth),
            contextSource: PlaybackContextSource(kind: .playlist, label: "Highway Drive")
        )
        XCTAssertEqual(engine.queue.state.queue.trackIds, ["f1", "f3", "f2"])
        XCTAssertEqual(engine.currentTrack?.id, "f1")

        try await playlistsVM.deletePlaylist(id: created.id)
        XCTAssertTrue(playlistsVM.playlists.isEmpty)
    }

    // MARK: - 6. ArtworkCache Security & Caching

    func testArtworkCacheRejectsInvalidHashAndCachesValidHash() async {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumArtworkCacheTests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let api = MockBrowseAPIService()
        let cache = ArtworkCache(cacheDirectoryURL: tempDir, maxMemoryEntries: 16)

        // Path-traversal / non-hex hash must be rejected without touching network or disk.
        let invalid = await cache.artworkData(forHash: "../etc/passwd", fetcher: api)
        XCTAssertNil(invalid)
        let fetchCountAfterInvalid = await api.artworkFetchCount
        XCTAssertEqual(fetchCountAfterInvalid, 0)

        let validHash = String(repeating: "a", count: 64)
        let first = await cache.artworkData(forHash: validHash, fetcher: api)
        XCTAssertNotNil(first)
        let fetchCountAfterFirst = await api.artworkFetchCount
        XCTAssertEqual(fetchCountAfterFirst, 1)

        // Second call serves from memory cache with zero network requests.
        let second = await cache.artworkData(forHash: validHash, fetcher: api)
        XCTAssertEqual(second, first)
        let fetchCountAfterSecond = await api.artworkFetchCount
        XCTAssertEqual(fetchCountAfterSecond, 1)

        // Clearing memory still serves from disk cache with zero network requests.
        await cache.clearMemoryCache()
        let third = await cache.artworkData(forHash: validHash, fetcher: api)
        XCTAssertEqual(third, first)
        let fetchCountAfterThird = await api.artworkFetchCount
        XCTAssertEqual(fetchCountAfterThird, 1)
    }

    // MARK: - 7. Artist Detail Media Loading & Graceful Degradation

    func testLoadArtistDetailIncludesArtistMediaAndDegradesGracefully() async throws {
        let api = MockBrowseAPIService()
        let enriched = try JSONDecoder().decode(
            ArtistMedia.self,
            from: Data(ContractFixtures.artistMediaEnrichedJSON.utf8)
        )
        let sampleTrack = Self.makeTrack(id: "dp-1", title: "One More Time", artist: "Daft Punk", album: "Discovery")
        await api.setListTracksHandler { _ in
            TrackPage(items: [sampleTrack], nextCursor: nil, totalCount: 1)
        }
        await api.setArtistMediaHandler { _ in enriched }

        let engine = makeEngine(api: api)
        let libraryVM = LibraryViewModel(api: api, audioEngine: engine)

        let detail = try await libraryVM.loadArtistDetail(artist: "Daft Punk")
        XCTAssertEqual(detail.media?.displayName, "Daft Punk")
        XCTAssertEqual(detail.media?.similarArtists.count, 2)
        XCTAssertEqual(detail.tracks.map(\.id), ["dp-1"])

        // When ArtistMedia endpoint fails, ArtistDetail still loads cleanly with media == nil.
        await api.setArtistMediaHandler { _ in
            throw HumAPIError.serverError(statusCode: 503, code: "UNAVAILABLE", message: "Temporary failure")
        }
        let degraded = try await libraryVM.loadArtistDetail(artist: "Daft Punk")
        XCTAssertNil(degraded.media)
        XCTAssertEqual(degraded.tracks.map(\.id), ["dp-1"])
    }
}
