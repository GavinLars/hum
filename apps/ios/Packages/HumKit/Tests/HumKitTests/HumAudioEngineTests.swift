import Foundation
import XCTest
@testable import HumKit

// MARK: - Deterministic Test Doubles

private final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var seconds: TimeInterval

    init(start: TimeInterval = 1_000) {
        self.seconds = start
    }

    func now() -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return seconds
    }

    func advance(by delta: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        seconds += delta
    }
}

@MainActor
private final class MockAudioSessionController: AudioSessionControlling {
    var onInterruption: (@MainActor (AudioInterruptionEvent) -> Void)?
    var onRouteChange: (@MainActor (AudioRouteChangeEvent) -> Void)?
    var onMediaServicesReset: (@MainActor () -> Void)?

    private(set) var activateCallCount = 0
    private(set) var deactivateCallCount = 0

    func configureAndActivate() throws {
        activateCallCount += 1
    }

    func deactivate() {
        deactivateCallCount += 1
    }

    func simulateInterruption(_ event: AudioInterruptionEvent) {
        onInterruption?(event)
    }

    func simulateRouteChange(_ event: AudioRouteChangeEvent) {
        onRouteChange?(event)
    }
}

@MainActor
private final class MockNowPlayingPublisher: NowPlayingPublishing {
    private(set) var snapshots: [NowPlayingSnapshot] = []
    private(set) var clearCallCount = 0

    func update(_ snapshot: NowPlayingSnapshot) {
        snapshots.append(snapshot)
    }

    func clear() {
        clearCallCount += 1
    }
}

@MainActor
private final class MockRemoteCommandController: RemoteCommandControlling {
    private(set) var handlers: RemoteCommandHandlers?
    private(set) var configurations: [RemoteCommandConfiguration] = []
    private(set) var unregisterCallCount = 0

    func register(handlers: RemoteCommandHandlers) {
        self.handlers = handlers
    }

    func update(configuration: RemoteCommandConfiguration) {
        configurations.append(configuration)
    }

    func unregister() {
        unregisterCallCount += 1
    }
}

@MainActor
private final class MockQueuePlayerBackend: QueuePlayerBackend {
    var onEvent: (@MainActor (QueuePlayerEvent) -> Void)?
    private(set) var currentDescriptor: QueuePlayerItemDescriptor?
    private(set) var prebufferedNextDescriptor: QueuePlayerItemDescriptor?
    private(set) var isPlaying = false
    private(set) var currentTimeSeconds: Double = 0
    private(set) var durationSeconds: Double = 0
    private(set) var pauseAtItemEnd = false
    private(set) var loadedDescriptors: [QueuePlayerItemDescriptor] = []
    private(set) var seekCalls: [Double] = []
    private let monotonicNow: @Sendable () -> TimeInterval

    init(monotonicNow: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.monotonicNow = monotonicNow
    }

    func loadAndPlay(
        _ descriptor: QueuePlayerItemDescriptor,
        startAtSeconds: Double?,
        autoPlay: Bool
    ) {
        loadedDescriptors.append(descriptor)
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
        seekCalls.append(seconds)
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

    func simulateTimeTick(_ seconds: Double, uptimeSeconds: TimeInterval? = nil) {
        currentTimeSeconds = seconds
        let anchor = PlaybackTimeAnchor(
            anchorMediaSeconds: seconds,
            anchorUptimeSeconds: uptimeSeconds ?? monotonicNow(),
            isPlaying: isPlaying,
            playbackRate: isPlaying ? 1.0 : 0.0,
            durationSeconds: durationSeconds
        )
        onEvent?(
            .timeUpdated(
                currentTime: seconds,
                duration: durationSeconds,
                playbackRate: isPlaying ? 1.0 : 0.0,
                anchor: anchor
            )
        )
    }

    func simulateStatus(_ status: QueuePlayerStatus) {
        isPlaying = status == .playing
        onEvent?(.statusChanged(status))
    }

    /// Simulates AVQueuePlayer finishing the active track and auto-advancing to `prebufferedNextDescriptor`
    /// when `pauseAtItemEnd == false`.
    func simulateEndOfCurrentItem(currentItemChangedFirst: Bool = false) {
        guard let finished = currentDescriptor else { return }
        let next = pauseAtItemEnd ? nil : prebufferedNextDescriptor

        if let next {
            currentDescriptor = next
            prebufferedNextDescriptor = nil
            currentTimeSeconds = 0
            durationSeconds = next.expectedDurationSeconds
        }

        if currentItemChangedFirst {
            if let next {
                onEvent?(.currentItemChanged(descriptor: next))
            }
            onEvent?(.itemDidPlayToEnd(descriptor: finished, endTimeSeconds: finished.expectedDurationSeconds))
        } else {
            onEvent?(.itemDidPlayToEnd(descriptor: finished, endTimeSeconds: finished.expectedDurationSeconds))
            if let next {
                onEvent?(.currentItemChanged(descriptor: next))
            }
        }
    }
}

private actor MockHumAudioAPIService: HumAudioAPIServicing {
    let urlBuilder: HumURLBuilder
    let bearerToken: String

    private(set) var recordedPlayEvents: [(trackId: String, input: RecordPlayEventInput)] = []
    private(set) var djRequests: [DjNextSetRequest] = []
    private(set) var djFeedback: [DjFeedbackInput] = []
    private(set) var artworkFetches: [(hash: String, square: Bool)] = []
    private(set) var prewarmedRequests: [(trackId: String, options: StreamURLOptions)] = []
    var prewarmedTrackIds: [String] {
        prewarmedRequests.map(\.trackId)
    }

    var nextDjResponses: [DjNextSetResponse] = []
    var flowOrderResult: FlowOrderResponse?
    var artworkBytes = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])

    init(baseURL: URL, bearerToken: String = "test-bearer-token") {
        self.urlBuilder = HumURLBuilder(baseURL: baseURL)
        self.bearerToken = bearerToken
    }

    func setDjResponses(_ responses: [DjNextSetResponse]) {
        nextDjResponses = responses
    }

    func setFlowOrderResult(_ result: FlowOrderResponse) {
        flowOrderResult = result
    }

    func currentBearerToken() async -> String? {
        bearerToken
    }

    func recordPlayEvent(trackId: String, input: RecordPlayEventInput) async throws -> RecordPlayEventResult {
        recordedPlayEvents.append((trackId, input))
        let placeholderTrack = try JSONDecoder().decode(
            Track.self,
            from: Data(ContractFixtures.sampleTrackJSON.utf8)
        )
        return RecordPlayEventResult(
            playEvent: PlayEvent(
                id: "pe-\(recordedPlayEvents.count)",
                trackId: trackId,
                playedAt: input.playedAt ?? "2026-12-23T12:00:00.000Z",
                listenedSeconds: input.listenedSeconds,
                completed: input.completed ?? false
            ),
            track: placeholderTrack,
            countedAsPlay: true
        )
    }

    func fetchNextDjSet(_ request: DjNextSetRequest) async throws -> DjNextSetResponse {
        djRequests.append(request)
        if !nextDjResponses.isEmpty {
            return nextDjResponses.removeFirst()
        }
        return DjNextSetResponse(
            set: DjSet(
                setId: "dj-empty",
                kind: .heavyRotation,
                headline: "Empty",
                subtitle: "None",
                trackIds: []
            ),
            tracks: []
        )
    }

    func recordDjFeedback(_ input: DjFeedbackInput) async throws -> DjFeedbackRecord {
        djFeedback.append(input)
        return DjFeedbackRecord(
            id: "fb-\(djFeedback.count)",
            profileId: "default",
            chapterKind: input.chapterKind,
            vibeSlug: input.vibeSlug,
            artist: input.artist,
            genre: input.genre,
            trackId: input.trackId,
            event: input.event,
            createdAt: "2026-12-23T12:00:00.000Z"
        )
    }

    func fetchArtworkData(forHash hash: String, square: Bool) async throws -> Data {
        artworkFetches.append((hash, square))
        return artworkBytes
    }

    func computeFlowOrder(_ request: FlowOrderRequest) async throws -> FlowOrderResponse {
        if let flowOrderResult {
            return flowOrderResult
        }
        return FlowOrderResponse(
            trackIds: Array(request.trackIds.reversed()),
            mode: request.mode ?? .smooth,
            summary: FlowOrderSummary(
                averageScore: 0.91,
                harmonicMatches: 2,
                tempoMatches: 2,
                analyzedTrackCount: request.trackIds.count,
                transitionCount: max(0, request.trackIds.count - 1)
            )
        )
    }

    func prewarmTrack(id trackId: String, options: StreamURLOptions) async throws -> PrewarmTrackResponse {
        prewarmedRequests.append((trackId, options))
        return PrewarmTrackResponse(
            status: .cached,
            profile: .transcoded,
            transcodeFormat: .aac,
            targetBitrateKbps: 256
        )
    }
}

// MARK: - Tests

@MainActor
final class HumAudioEngineTests: XCTestCase {
    private func makeTrack(
        id: String,
        title: String? = nil,
        codec: String = "opus",
        durationSeconds: Double = 180,
        artworkHash: String? = ContractFixtures.sampleArtworkHash,
        contentRating: ContentRating? = .clean,
        cleanVariantKind: CleanVariantKind? = nil
    ) -> Track {
        Track(
            id: id,
            libraryRootId: "root-1",
            relativePath: "Artist/Album/\(id).\(codec)",
            contentHash: "content-\(id)",
            artworkHash: artworkHash,
            codec: codec,
            bitrateKbps: 160,
            durationSeconds: durationSeconds,
            sizeBytes: 4_000_000,
            mtimeMs: 1_700_000_000_000,
            metadata: TrackMetadata(
                title: title ?? "Track \(id)",
                artist: "Daft Punk",
                album: "Discovery",
                albumArtist: "Daft Punk",
                discNumber: 1,
                trackNumber: 1,
                year: 2001,
                genres: ["Electronic"]
            ),
            preference: .liked,
            tags: ["car"],
            autoVibeIds: [.car],
            playCount: 1,
            addedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            missing: false,
            contentRating: contentRating,
            contentRatingSource: .manual,
            cleanVariantKind: cleanVariantKind
        )
    }

    private func makeHarness() throws -> (
        engine: HumAudioEngine,
        backend: MockQueuePlayerBackend,
        session: MockAudioSessionController,
        nowPlaying: MockNowPlayingPublisher,
        remote: MockRemoteCommandController,
        api: MockHumAudioAPIService,
        clock: TestClock
    ) {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let clock = TestClock(start: 1_000)
        let backend = MockQueuePlayerBackend(monotonicNow: { clock.now() })
        let session = MockAudioSessionController()
        let nowPlaying = MockNowPlayingPublisher()
        let remote = MockRemoteCommandController()
        let api = MockHumAudioAPIService(baseURL: baseURL)
        let artworkCache = NowPlayingArtworkCache(cacheDirectoryURL: nil)

        let engine = HumAudioEngine(
            sleepTimer: SleepTimer(monotonicNow: { clock.now() }, enableBackgroundTickLoop: false),
            dj: DjPlaybackCoordinator(djService: api, localHourProvider: { 21 }),
            backend: backend,
            audioSession: session,
            nowPlayingPublisher: nowPlaying,
            remoteCommandController: remote,
            artworkCache: artworkCache,
            playEventTracker: PlayEventTracker(monotonicNow: { clock.now() }),
            monotonicNow: { clock.now() }
        )
        engine.configure(apiService: api, bearerToken: "test-bearer-token")
        return (engine, backend, session, nowPlaying, remote, api, clock)
    }

    func testRemoteCommandsDisableSkipButtonsAndNowPlayingFetchesSquareArtwork() async throws {
        let (engine, backend, session, nowPlaying, remote, api, _) = try makeHarness()
        let t1 = makeTrack(id: "t1", title: "One More Time")
        let t2 = makeTrack(id: "t2", title: "Aerodynamic")

        engine.play(track: t1, in: [t1, t2])
        try await Task.sleep(for: .milliseconds(50))

        XCTAssertEqual(session.activateCallCount, 1)
        XCTAssertEqual(backend.currentDescriptor?.trackId, "t1")
        XCTAssertEqual(backend.prebufferedNextDescriptor?.trackId, "t2")

        // Verify MPRemoteCommandCenter invariant: skipForward/skipBackward MUST ALWAYS be false.
        let latestConfig = try XCTUnwrap(remote.configurations.last)
        XCTAssertTrue(latestConfig.playEnabled)
        XCTAssertTrue(latestConfig.pauseEnabled)
        XCTAssertTrue(latestConfig.togglePlayPauseEnabled)
        XCTAssertTrue(latestConfig.nextTrackEnabled)
        XCTAssertTrue(latestConfig.previousTrackEnabled)
        XCTAssertTrue(latestConfig.changePlaybackPositionEnabled)
        XCTAssertFalse(latestConfig.skipForwardEnabled)
        XCTAssertFalse(latestConfig.skipBackwardEnabled)

        // Verify square 512x512 artwork (`square: true` -> `?square=1`) fetched and published.
        let fetches = await api.artworkFetches
        XCTAssertEqual(fetches.count, 1)
        XCTAssertEqual(fetches.first?.hash, ContractFixtures.sampleArtworkHash)
        XCTAssertEqual(fetches.first?.square, true)

        let latestNP = try XCTUnwrap(nowPlaying.snapshots.last)
        XCTAssertEqual(latestNP.title, "One More Time")
        XCTAssertEqual(latestNP.artist, "Daft Punk")
        XCTAssertEqual(latestNP.album, "Discovery")
        XCTAssertEqual(latestNP.playbackState, .playing)
        XCTAssertNotNil(latestNP.artworkData)
    }

    func testInterruptionsAndRouteUnplugPauseResumeWithoutDoubleCountingPlayEvents() async throws {
        let (engine, backend, session, _, _, api, clock) = try makeHarness()
        let t1 = makeTrack(id: "t1", durationSeconds: 120)
        let t2 = makeTrack(id: "t2", durationSeconds: 120)

        engine.play(track: t1, in: [t1, t2])
        XCTAssertTrue(engine.isPlaying)

        // Listen 25s
        clock.advance(by: 25)
        backend.simulateTimeTick(25)

        // Incoming phone call / Siri interruption begins -> pauses cleanly, queue intact
        session.simulateInterruption(.began(wasSuspended: false))
        XCTAssertFalse(engine.isPlaying)
        XCTAssertEqual(engine.currentTrack?.id, "t1")
        clock.advance(by: 60)

        // Interruption ends with `.shouldResume` -> resumes cleanly
        session.simulateInterruption(.ended(shouldResume: true))
        XCTAssertTrue(engine.isPlaying)
        XCTAssertEqual(engine.currentTrack?.id, "t1")

        // Listen 35s more
        clock.advance(by: 35)
        backend.simulateTimeTick(60)

        // Headphone unplug / CarPlay disconnect -> pauses cleanly
        session.simulateRouteChange(.oldDeviceUnavailable)
        XCTAssertFalse(engine.isPlaying)
        clock.advance(by: 30)

        // Resume and finish track
        engine.play()
        clock.advance(by: 60)
        backend.simulateTimeTick(120)

        // Simulate gapless auto-advance with `currentItemChanged` firing before `didPlayToEnd`
        backend.simulateEndOfCurrentItem(currentItemChangedFirst: true)
        try await Task.sleep(for: .milliseconds(50))

        // Queue advanced seamlessly to t2 without reloading t2 from scratch!
        XCTAssertEqual(engine.currentTrack?.id, "t2")
        XCTAssertTrue(engine.isPlaying)
        XCTAssertEqual(backend.loadedDescriptors.map(\.trackId), ["t1"])

        // Exactly ONE PlayEvent emitted for t1 (25 + 35 + 60 = 120s, completed: true)!
        let events = await api.recordedPlayEvents
        XCTAssertEqual(events.count, 1)
        XCTAssertEqual(events[0].trackId, "t1")
        XCTAssertEqual(events[0].input.listenedSeconds, 120.0)
        XCTAssertEqual(events[0].input.completed, true)
    }

    func testFamilyModeLiveTogglePrunesUncleanedAndSwapsCleanedExplicitTrack() throws {
        let (engine, backend, _, _, _, _, _) = try makeHarness()
        let explicitCleaned = makeTrack(id: "e-clean", contentRating: .explicit, cleanVariantKind: .generatedAudio)
        let explicitRaw = makeTrack(id: "e-raw", contentRating: .explicit, cleanVariantKind: nil)
        let clean = makeTrack(id: "c1", contentRating: .clean)

        engine.play(track: explicitCleaned, in: [explicitCleaned, explicitRaw, clean])
        XCTAssertEqual(engine.activeStreamVariant, .original)
        XCTAssertEqual(backend.prebufferedNextDescriptor?.trackId, "e-raw")

        // Enable FamilyMode live:
        // 1. Current cleaned explicit track immediately reloads with `?variant=clean`.
        // 2. Un-cleaned explicit track `e-raw` is pruned from queue and prebuffer switches to `c1`.
        engine.setFamilyMode(true)
        XCTAssertEqual(engine.currentTrack?.id, "e-clean")
        XCTAssertEqual(engine.activeStreamVariant, .clean)
        XCTAssertEqual(engine.queue.state.contextTrackIds, ["c1"])
        XCTAssertEqual(backend.prebufferedNextDescriptor?.trackId, "c1")

        // Attempting to directly play an un-cleaned explicit track while FamilyMode is active is refused.
        engine.play(track: explicitRaw, in: [explicitRaw])
        XCTAssertEqual(engine.currentTrack?.id, "e-clean")
        XCTAssertNotNil(engine.statusNotice)
    }

    func testDjChapterPrefetchBeforeFinalTrackEndsAndFlowOrder() async throws {
        let (engine, backend, _, _, _, api, _) = try makeHarness()
        let t1 = makeTrack(id: "dj-1")
        let t2 = makeTrack(id: "dj-2")
        let t3 = makeTrack(id: "dj-3")
        let t4 = makeTrack(id: "dj-4")

        let chapter1 = DjNextSetResponse(
            set: DjSet(
                setId: "set-1",
                kind: .timeOfDayVibe,
                headline: "Evening Groove",
                subtitle: "Warm evening picks",
                vibeSlug: .car,
                trackIds: ["dj-1", "dj-2"]
            ),
            tracks: [t1, t2]
        )
        let chapter2 = DjNextSetResponse(
            set: DjSet(
                setId: "set-2",
                kind: .energyLift,
                headline: "Energy Lift",
                subtitle: "Stepping up the tempo",
                vibeSlug: .hype,
                trackIds: ["dj-3", "dj-4"]
            ),
            tracks: [t3, t4]
        )
        await api.setDjResponses([chapter1, chapter2])

        // Starting a 2-track chapter has `remainingContextCount == 1` (`[dj-2]`), so DJ immediately
        // pre-fetches chapter 2 BEFORE the final track even begins!
        try await engine.startDj()
        try await Task.sleep(for: .milliseconds(60))

        XCTAssertTrue(engine.dj.isActive)
        XCTAssertEqual(engine.dj.currentSet?.setId, "set-1")
        XCTAssertEqual(engine.currentTrack?.id, "dj-1")
        XCTAssertEqual(engine.queue.state.contextTrackIds, ["dj-2", "dj-3", "dj-4"])

        // FlowOrder reorders upcoming tracks and updates pre-buffered next item.
        await api.setFlowOrderResult(
            FlowOrderResponse(
                trackIds: ["dj-4", "dj-2", "dj-3"],
                mode: .smooth,
                summary: FlowOrderSummary(
                    averageScore: 0.92,
                    harmonicMatches: 2,
                    tempoMatches: 2,
                    analyzedTrackCount: 3,
                    transitionCount: 2
                )
            )
        )
        let flow = try await engine.applyFlowOrder(mode: .smooth)
        XCTAssertEqual(flow?.trackIds, ["dj-4", "dj-2", "dj-3"])
        XCTAssertEqual(engine.queue.state.contextTrackIds, ["dj-4", "dj-2", "dj-3"])
        XCTAssertEqual(backend.prebufferedNextDescriptor?.trackId, "dj-4")
    }

    func testSleepTimerEndOfTrackDisablesPrebufferAndPausesAtTrackBoundary() throws {
        let (engine, backend, _, _, _, _, _) = try makeHarness()
        let t1 = makeTrack(id: "t1", durationSeconds: 100)
        let t2 = makeTrack(id: "t2", durationSeconds: 100)

        engine.play(track: t1, in: [t1, t2])
        XCTAssertEqual(backend.prebufferedNextDescriptor?.trackId, "t2")
        XCTAssertFalse(backend.pauseAtItemEnd)

        engine.setSleepTimer(.endOfTrack)
        XCTAssertNil(backend.prebufferedNextDescriptor)
        XCTAssertTrue(backend.pauseAtItemEnd)

        backend.simulateEndOfCurrentItem()
        XCTAssertFalse(engine.isPlaying)
        XCTAssertEqual(engine.currentTrack?.id, "t1")
        XCTAssertEqual(engine.sleepTimer.snapshot, .off)
    }

    func testNowPlayingArtworkCacheRejectsPathTraversalHashes() async {
        let cache = NowPlayingArtworkCache(cacheDirectoryURL: nil)
        XCTAssertFalse(NowPlayingArtworkCache.isValidArtworkHash("../etc/passwd"))
        XCTAssertFalse(NowPlayingArtworkCache.isValidArtworkHash("short"))
        XCTAssertTrue(NowPlayingArtworkCache.isValidArtworkHash(ContractFixtures.sampleArtworkHash))

        let rejected = await cache.squareArtworkData(
            forHash: "../../secret",
            fetcher: nil,
            offlineResolver: nil
        )
        XCTAssertNil(rejected)
    }

    func testResetForSignOutClearsPlaybackNowPlayingAndDeactivatesAudioSession() throws {
        let (engine, _, session, nowPlaying, remote, _, _) = try makeHarness()
        let t1 = makeTrack(id: "t1")

        engine.play(track: t1, in: [t1])
        engine.setSleepTimer(.minutes30)
        engine.resetForSignOut()

        XCTAssertNil(engine.currentTrack)
        XCTAssertFalse(engine.isPlaying)
        XCTAssertEqual(engine.playbackState, .idle)
        XCTAssertEqual(engine.sleepTimer.snapshot, .off)
        XCTAssertGreaterThanOrEqual(nowPlaying.clearCallCount, 1)
        XCTAssertEqual(remote.configurations.last, .disabled)
        XCTAssertEqual(session.deactivateCallCount, 1)
    }

    func testGaplessAdvanceRejectsMismatchedFamilyModeVariantAndReloadsClean() throws {
        let (engine, backend, _, _, _, _, _) = try makeHarness()
        let clean = makeTrack(id: "c1", contentRating: .clean)
        let explicitCleaned = makeTrack(id: "e-clean", contentRating: .explicit, cleanVariantKind: .generatedAudio)

        engine.play(track: clean, in: [clean, explicitCleaned])
        engine.setFamilyMode(true)

        // Inject a stale `.original` pre-buffered descriptor to simulate a FamilyMode toggle race.
        let staleOriginal = QueuePlayerItemDescriptor(
            trackId: explicitCleaned.id,
            source: .remoteStream(
                url: URL(string: "https://gavins-pc.tail892ada.ts.net:4173/api/tracks/e-clean/stream?variant=original")!,
                headers: ["Authorization": "Bearer test-bearer-token"],
                effectiveQuality: .high,
                variant: .original
            ),
            expectedDurationSeconds: explicitCleaned.durationSeconds
        )
        backend.setPrebufferedNext(staleOriginal)

        backend.simulateEndOfCurrentItem(currentItemChangedFirst: true)

        XCTAssertEqual(engine.currentTrack?.id, explicitCleaned.id)
        XCTAssertEqual(engine.activeStreamVariant, .clean)
        XCTAssertEqual(backend.loadedDescriptors.last?.trackId, explicitCleaned.id)
        XCTAssertEqual(backend.loadedDescriptors.last?.source.variant, .clean)
    }

    func testPlayAfterSleepTimerEndOfTrackReloadsTrackFromStartWithFreshPlayEvent() async throws {
        let (engine, backend, _, _, _, api, clock) = try makeHarness()
        let t1 = makeTrack(id: "t1", durationSeconds: 100)

        engine.play(track: t1, in: [t1])
        engine.setSleepTimer(.endOfTrack)
        clock.advance(by: 100)
        backend.simulateTimeTick(100)
        backend.simulateEndOfCurrentItem()
        try await Task.sleep(for: .milliseconds(40))

        XCTAssertFalse(engine.isPlaying)
        let firstEvents = await api.recordedPlayEvents
        XCTAssertEqual(firstEvents.count, 1)

        // Tapping Play after end_of_track pause must reload from 0 and start a fresh PlayEvent session.
        engine.play()
        XCTAssertTrue(engine.isPlaying)
        XCTAssertEqual(engine.currentTimeSeconds, 0)
        XCTAssertEqual(backend.loadedDescriptors.count, 2)

        clock.advance(by: 100)
        backend.simulateTimeTick(100)
        backend.simulateEndOfCurrentItem()
        try await Task.sleep(for: .milliseconds(40))

        let allEvents = await api.recordedPlayEvents
        XCTAssertEqual(allEvents.count, 2)
    }

    func testArtworkCacheSeparatesSquareAndOriginalAndClearsDiskOnClearAll() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumArtworkCacheTest-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        struct VariantFetcher: ArtworkDataFetching {
            func fetchArtworkData(forHash _: String, square: Bool) async throws -> Data {
                Data((square ? "square-bytes" : "orig-bytes").utf8)
            }
        }

        let cache = ArtworkCache(cacheDirectoryURL: tempDir)
        let fetcher = VariantFetcher()
        let hash = ContractFixtures.sampleArtworkHash

        let squareData = await cache.artworkData(forHash: hash, fetcher: fetcher, square: true)
        let origData = await cache.artworkData(forHash: hash, fetcher: fetcher, square: false)
        XCTAssertEqual(squareData, Data("square-bytes".utf8))
        XCTAssertEqual(origData, Data("orig-bytes".utf8))
        let countBeforeClear = await cache.memoryEntryCount()
        XCTAssertEqual(countBeforeClear, 2)
        XCTAssertTrue(FileManager.default.fileExists(atPath: tempDir.appendingPathComponent("\(hash)-square.jpg").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: tempDir.appendingPathComponent("\(hash)-orig.jpg").path))

        await cache.clearAll()
        let countAfterClear = await cache.memoryEntryCount()
        XCTAssertEqual(countAfterClear, 0)
        XCTAssertFalse(FileManager.default.fileExists(atPath: tempDir.path))
    }

    func testMonotonicPlayheadInterpolationAdvancesWhilePlayingFreezesWhenPausedOrBufferingAndReanchorsOnSeek() throws {
        let (engine, backend, _, _, _, _, clock) = try makeHarness()
        let t1 = makeTrack(id: "t1", durationSeconds: 180)

        // Verify AVQueuePlayerBackend fast-start constants (10Hz observer + 1.5s remote buffer).
        XCTAssertEqual(AVQueuePlayerBackend.periodicTimeObserverIntervalSeconds, 0.1, accuracy: 0.0001)
        XCTAssertEqual(AVQueuePlayerBackend.remotePreferredForwardBufferDuration, 1.5, accuracy: 0.0001)

        // Remote streams omit AVURLAssetPreferPreciseDurationAndTimingKey; local files keep it.
        let remoteSource = ResolvedPlaybackSource.remoteStream(
            url: URL(string: "https://gavins-pc.tail892ada.ts.net:4173/api/tracks/t1/stream?quality=high&ios=1")!,
            headers: ["Authorization": "Bearer test-token"],
            effectiveQuality: .high,
            variant: .original
        )
        let remoteOpts = AVQueuePlayerBackend.assetOptions(for: remoteSource)
        XCTAssertNil(remoteOpts?["AVURLAssetPreferPreciseDurationAndTimingKey"])
        XCTAssertEqual(
            (remoteOpts?[AudioStreamResolver.avURLAssetHTTPHeaderFieldsKey] as? [String: String])?["Authorization"],
            "Bearer test-token"
        )
        let localSource = ResolvedPlaybackSource.localFile(
            url: URL(fileURLWithPath: "/tmp/t1.m4a"),
            variant: .original
        )
        let localOpts = AVQueuePlayerBackend.assetOptions(for: localSource)
        XCTAssertEqual(localOpts?["AVURLAssetPreferPreciseDurationAndTimingKey"] as? Bool, true)
        XCTAssertTrue(
            AVQueuePlayerBackend.shouldDisableStallWaiting(
                for: localSource,
                itemStatus: .unknown,
                isPlaybackLikelyToKeepUp: false,
                hasLoadedMedia: false
            )
        )
        XCTAssertFalse(
            AVQueuePlayerBackend.shouldDisableStallWaiting(
                for: remoteSource,
                itemStatus: .unknown,
                isPlaybackLikelyToKeepUp: false,
                hasLoadedMedia: false
            )
        )
        XCTAssertTrue(
            AVQueuePlayerBackend.shouldDisableStallWaiting(
                for: remoteSource,
                itemStatus: .readyToPlay,
                isPlaybackLikelyToKeepUp: false,
                hasLoadedMedia: false
            )
        )

        engine.play(track: t1, in: [t1])
        XCTAssertTrue(engine.playbackAnchor.isPlaying)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), 0.0, accuracy: 0.0001)

        // Advance monotonic clock smoothly at 60Hz/120Hz cadence without backend ticks.
        clock.advance(by: 0.016)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), 0.016, accuracy: 0.0001)
        clock.advance(by: 1.234)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), 1.250, accuracy: 0.0001)

        // Buffering freezes playhead immediately at the current interpolated position.
        backend.simulateStatus(.buffering)
        XCTAssertFalse(engine.playbackAnchor.isPlaying)
        let frozenAtBuffer = engine.interpolatedPlaybackSeconds()
        clock.advance(by: 4.0)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), frozenAtBuffer, accuracy: 0.0001)

        // Resuming playback continues advancing smoothly from the anchored position.
        backend.simulateStatus(.playing)
        clock.advance(by: 2.0)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), frozenAtBuffer + 2.0, accuracy: 0.001)

        // Pausing freezes the interpolated playhead even as wall/monotonic time advances.
        engine.pause()
        XCTAssertFalse(engine.playbackAnchor.isPlaying)
        let pausedTime = engine.interpolatedPlaybackSeconds()
        clock.advance(by: 15.0)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), pausedTime, accuracy: 0.0001)

        // Seeking while paused immediately re-anchors the frozen playhead.
        engine.seek(to: 42.5)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), 42.5, accuracy: 0.0001)
        clock.advance(by: 5.0)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), 42.5, accuracy: 0.0001)

        // Resuming after seek clamps cleanly at track duration.
        engine.play()
        clock.advance(by: 500.0)
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(), 180.0, accuracy: 0.0001)

        // Backward uptime glitch never moves playhead backwards.
        let pastUptime = clock.now() - 10_000
        XCTAssertEqual(engine.interpolatedPlaybackSeconds(atUptime: pastUptime), 42.5, accuracy: 0.0001)
    }

    func testNextTrackPrewarmInvokedOnPlayAndSkipRespectingFamilyModeAndOfflineFiles() async throws {
        struct StubOfflineResolver: OfflineMediaResolving {
            let offlineTrackIds: Set<String>
            func localAudioURL(forTrackId trackId: String, variant _: StreamAudioVariant) -> URL? {
                guard offlineTrackIds.contains(trackId) else { return nil }
                return URL(fileURLWithPath: "/tmp/\(trackId).m4a")
            }
        }

        let (engine, _, _, _, _, api, _) = try makeHarness()
        let t1 = makeTrack(id: "t1", codec: "opus")
        let t2 = makeTrack(id: "t2", codec: "opus")
        let t3ExplicitCleaned = makeTrack(
            id: "t3-clean",
            codec: "opus",
            contentRating: .explicit,
            cleanVariantKind: .generatedAudio
        )
        let t4Offline = makeTrack(id: "t4-offline", codec: "opus")
        let t5DirectFlac = makeTrack(id: "t5-flac", codec: "flac")

        engine.setOfflineResolver(StubOfflineResolver(offlineTrackIds: ["t4-offline"]))

        // 1. Playing t1 immediately fires background prewarm for next queued remote track t2.
        engine.play(track: t1, in: [t1, t2, t3ExplicitCleaned, t4Offline, t5DirectFlac])
        try await Task.sleep(for: .milliseconds(50))

        var prewarms = await api.prewarmedRequests
        XCTAssertEqual(prewarms.map(\.trackId), ["t2"])
        XCTAssertEqual(prewarms.first?.options.quality, .high)
        XCTAssertEqual(prewarms.first?.options.ios, true)

        // 2. Enabling FamilyMode + skipping to t2 prewarms t3-clean strictly with `?variant=clean`.
        engine.setFamilyMode(true)
        engine.nextTrack()
        try await Task.sleep(for: .milliseconds(50))

        prewarms = await api.prewarmedRequests
        XCTAssertEqual(prewarms.last?.trackId, "t3-clean")
        XCTAssertEqual(prewarms.last?.options.variant, .clean)

        // 3. Skipping to t3-clean whose next track (t4-offline) is already downloaded skips network prewarm.
        let countBeforeOfflineNext = prewarms.count
        engine.nextTrack()
        try await Task.sleep(for: .milliseconds(50))
        prewarms = await api.prewarmedRequests
        XCTAssertEqual(prewarms.count, countBeforeOfflineNext)

        // 4. Switching quality to `.direct` and skipping to t4-offline whose next track is iOS-native FLAC skips prewarm.
        engine.setAudioQualityTier(.direct)
        engine.nextTrack()
        try await Task.sleep(for: .milliseconds(50))
        prewarms = await api.prewarmedRequests
        XCTAssertEqual(prewarms.count, countBeforeOfflineNext)
    }

    func testApplyEqSettingsAndSwitchPlaybackBackendKindPreservesTrackWithoutDoublePlayEvent() async throws {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let api = MockHumAudioAPIService(baseURL: baseURL)
        let clock = TestClock(start: 2_000)

        var createdKinds: [AudioPlaybackBackendKind] = []
        var activeMocks: [AudioPlaybackBackendKind: MockQueuePlayerBackend] = [:]

        let engine = HumAudioEngine(
            backendKind: .humEngine,
            backendFactory: { kind in
                createdKinds.append(kind)
                let mock = MockQueuePlayerBackend(monotonicNow: { clock.now() })
                activeMocks[kind] = mock
                return mock
            },
            audioSession: MockAudioSessionController(),
            nowPlayingPublisher: MockNowPlayingPublisher(),
            remoteCommandController: MockRemoteCommandController(),
            playEventTracker: PlayEventTracker(monotonicNow: { clock.now() }),
            monotonicNow: { clock.now() }
        )
        engine.configure(apiService: api, bearerToken: "test-bearer-token")

        let track = makeTrack(id: "trk-switch", durationSeconds: 180)
        engine.play(track: track, in: [track])
        XCTAssertEqual(engine.activeBackendKind, .humEngine)
        XCTAssertEqual(createdKinds, [.humEngine])

        let customEq = EffectiveEqCalculator.computeEffectiveEq(
            profile: EqSettings(bands: EqBands(hz60: 2.0, hz230: -1.0, hz910: 0.5, hz3600: 1.5, hz14000: 1.0), preampDb: -1.0),
            eqEnabled: true
        )
        engine.applyEqSettings(customEq)
        XCTAssertEqual(engine.effectiveEq, customEq)

        clock.advance(by: 42.0)
        activeMocks[.humEngine]?.simulateTimeTick(42.0)

        // Switching to Classic Player reloads at 42s preserving PlayEvent session (zero duplicate flush!).
        engine.setPlaybackBackendKind(.classicPlayer)
        try await Task.sleep(for: .milliseconds(30))

        XCTAssertEqual(engine.activeBackendKind, .classicPlayer)
        XCTAssertEqual(createdKinds, [.humEngine, .classicPlayer])
        XCTAssertEqual(engine.currentTrack?.id, "trk-switch")
        XCTAssertEqual(engine.currentTimeSeconds, 42.0, accuracy: 0.5)
        let recordedEvents = await api.recordedPlayEvents
        XCTAssertEqual(recordedEvents.count, 0, "Switching playback backend mid-track must preserve the active PlayEvent session")
    }
}
