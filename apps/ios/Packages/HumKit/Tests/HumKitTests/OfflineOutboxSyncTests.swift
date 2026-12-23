import Foundation
import XCTest
@testable import HumKit

// MARK: - Deterministic Test Doubles

private final class MutableDateClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: Date

    init(start: Date = Date(timeIntervalSince1970: 1_766_500_000)) {
        self.current = start
    }

    func now() -> Date {
        lock.lock()
        defer { lock.unlock() }
        return current
    }

    func advance(by seconds: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        current = current.addingTimeInterval(seconds)
    }
}

private final class MutableMonotonicClock: @unchecked Sendable {
    private let lock = NSLock()
    private var seconds: TimeInterval

    init(start: TimeInterval = 100) {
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

private actor MockOfflineMutationSyncClient: OfflineMutationSyncing {
    struct Call: Equatable, Sendable {
        let kind: String
        let trackId: String
        let preference: Preference?
    }

    private(set) var calls: [Call] = []
    private var errorByTrackId: [String: Error] = [:]
    private var defaultError: Error?

    func setError(_ error: Error?, forTrackId trackId: String) {
        errorByTrackId[trackId] = error
    }

    func setDefaultError(_ error: Error?) {
        defaultError = error
    }

    func clearErrors() {
        errorByTrackId.removeAll()
        defaultError = nil
    }

    func recordPlayEvent(
        trackId: String,
        input: RecordPlayEventInput
    ) async throws -> RecordPlayEventResult {
        calls.append(Call(kind: "playEvent", trackId: trackId, preference: nil))
        if let err = errorByTrackId[trackId] ?? defaultError {
            throw err
        }
        let track = Self.makeTrack(id: trackId, preference: .neutral)
        return RecordPlayEventResult(
            playEvent: PlayEvent(
                id: "pe-\(calls.count)",
                trackId: trackId,
                playedAt: input.playedAt ?? "2026-12-23T12:00:00.000Z",
                listenedSeconds: input.listenedSeconds,
                completed: input.completed ?? true
            ),
            track: track,
            countedAsPlay: true
        )
    }

    func setTrackPreference(trackId: String, preference: Preference) async throws -> Track {
        calls.append(Call(kind: "setPreference", trackId: trackId, preference: preference))
        if let err = errorByTrackId[trackId] ?? defaultError {
            throw err
        }
        return Self.makeTrack(id: trackId, preference: preference)
    }

    private static func makeTrack(id: String, preference: Preference) -> Track {
        Track(
            id: id,
            libraryRootId: "root-1",
            relativePath: "Artist/Album/\(id).opus",
            contentHash: "hash-\(id)",
            artworkHash: ContractFixtures.sampleArtworkHash,
            codec: "opus",
            bitrateKbps: 160,
            durationSeconds: 180,
            sizeBytes: 3_000_000,
            mtimeMs: 1_700_000_000_000,
            metadata: TrackMetadata(
                title: "Track \(id)",
                artist: "Artist",
                album: "Album",
                albumArtist: "Artist",
                discNumber: 1,
                trackNumber: 1,
                year: 2026,
                genres: ["Electronic"]
            ),
            preference: preference,
            tags: [],
            autoVibeIds: nil,
            playCount: 1,
            addedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-12-23T12:00:00.000Z",
            missing: false,
            contentRating: .clean,
            contentRatingSource: .manual,
            cleanVariantKind: nil
        )
    }
}

private actor GatedOfflineMutationSyncClient: OfflineMutationSyncing {
    private var pausedTrackId: String?
    private var enteredContinuation: CheckedContinuation<Void, Never>?
    private var releaseContinuation: CheckedContinuation<Void, Never>?
    private var hasEnteredPausedTrack = false
    private(set) var calls: [(kind: String, trackId: String, preference: Preference?)] = []

    func pauseOn(trackId: String) {
        pausedTrackId = trackId
        hasEnteredPausedTrack = false
        enteredContinuation = nil
        releaseContinuation = nil
    }

    func waitUntilPaused() async {
        if hasEnteredPausedTrack {
            return
        }
        await withCheckedContinuation { continuation in
            enteredContinuation = continuation
        }
    }

    func release() {
        pausedTrackId = nil
        let continuation = releaseContinuation
        releaseContinuation = nil
        continuation?.resume()
    }

    func recordPlayEvent(
        trackId: String,
        input: RecordPlayEventInput
    ) async throws -> RecordPlayEventResult {
        calls.append((kind: "playEvent", trackId: trackId, preference: nil))
        await maybePause(trackId: trackId)
        let track = try JSONDecoder().decode(Track.self, from: Data(ContractFixtures.sampleTrackJSON.utf8))
        return RecordPlayEventResult(
            playEvent: PlayEvent(
                id: "pe-gated-\(calls.count)",
                trackId: trackId,
                playedAt: input.playedAt ?? "2026-12-23T12:00:00.000Z",
                listenedSeconds: input.listenedSeconds,
                completed: input.completed ?? true
            ),
            track: track,
            countedAsPlay: true
        )
    }

    func setTrackPreference(trackId: String, preference: Preference) async throws -> Track {
        calls.append((kind: "setPreference", trackId: trackId, preference: preference))
        await maybePause(trackId: trackId)
        let base = try JSONDecoder().decode(Track.self, from: Data(ContractFixtures.sampleTrackJSON.utf8))
        return Track(
            id: trackId,
            libraryRootId: base.libraryRootId,
            relativePath: base.relativePath,
            contentHash: base.contentHash,
            artworkHash: base.artworkHash,
            codec: base.codec,
            bitrateKbps: base.bitrateKbps,
            durationSeconds: base.durationSeconds,
            sizeBytes: base.sizeBytes,
            mtimeMs: base.mtimeMs,
            metadata: base.metadata,
            preference: preference,
            tags: base.tags,
            autoVibeIds: base.autoVibeIds,
            playCount: base.playCount,
            addedAt: base.addedAt,
            updatedAt: base.updatedAt,
            missing: base.missing,
            contentRating: base.contentRating,
            contentRatingSource: base.contentRatingSource,
            cleanVariantKind: base.cleanVariantKind
        )
    }

    private func maybePause(trackId: String) async {
        guard pausedTrackId == trackId else {
            return
        }
        hasEnteredPausedTrack = true
        if let entered = enteredContinuation {
            enteredContinuation = nil
            entered.resume()
        }
        await withCheckedContinuation { continuation in
            releaseContinuation = continuation
        }
    }
}

private final class MockReachabilityMonitor: NetworkReachabilityMonitoring, @unchecked Sendable {
    private let lock = NSLock()
    private var handler: (@Sendable (_ isSatisfied: Bool) -> Void)?
    private(set) var isStarted = false

    var onStatusChange: (@Sendable (_ isSatisfied: Bool) -> Void)? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return handler
        }
        set {
            lock.lock()
            handler = newValue
            lock.unlock()
        }
    }

    func start() {
        lock.lock()
        isStarted = true
        lock.unlock()
    }

    func stop() {
        lock.lock()
        isStarted = false
        lock.unlock()
    }

    func emit(isSatisfied: Bool) {
        onStatusChange?(isSatisfied)
    }
}

@MainActor
private final class MinimalOfflineQueueBackend: QueuePlayerBackend {
    var onEvent: (@MainActor (QueuePlayerEvent) -> Void)?
    private(set) var currentDescriptor: QueuePlayerItemDescriptor?
    private(set) var prebufferedNextDescriptor: QueuePlayerItemDescriptor?
    private(set) var isPlaying = false
    private(set) var currentTimeSeconds: Double = 0
    private(set) var durationSeconds: Double = 0

    func loadAndPlay(
        _ descriptor: QueuePlayerItemDescriptor,
        startAtSeconds: Double?,
        autoPlay: Bool
    ) {
        currentDescriptor = descriptor
        currentTimeSeconds = startAtSeconds ?? 0
        durationSeconds = descriptor.expectedDurationSeconds
        isPlaying = autoPlay
        onEvent?(.statusChanged(autoPlay ? .playing : .paused))
    }

    func setPrebufferedNext(_ descriptor: QueuePlayerItemDescriptor?) {
        prebufferedNextDescriptor = descriptor
    }

    func setPauseAtItemEnd(_: Bool) {}
    func play() { isPlaying = true }
    func pause() { isPlaying = false }
    func seek(toSeconds seconds: Double) { currentTimeSeconds = seconds }
    func stopAndClear() {
        currentDescriptor = nil
        prebufferedNextDescriptor = nil
        isPlaying = false
    }

    func simulateFinishCurrent() {
        guard let descriptor = currentDescriptor else { return }
        onEvent?(.itemDidPlayToEnd(descriptor: descriptor, endTimeSeconds: descriptor.expectedDurationSeconds))
    }
}

// MARK: - Tests

final class OfflineOutboxSyncTests: XCTestCase {
    private var tempDirectory: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumOutboxTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDirectory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        if let tempDirectory, FileManager.default.fileExists(atPath: tempDirectory.path) {
            try? FileManager.default.removeItem(at: tempDirectory)
        }
        try super.tearDownWithError()
    }

    private func makeOutboxURL(name: String = "outbox.json") -> URL {
        tempDirectory.appendingPathComponent(name, isDirectory: false)
    }

    // MARK: - 1. Error Classification & Bounded Exponential Backoff

    func testErrorClassificationAndBoundedBackoff() {
        // Permanent 4xx poison pills (400 / 404 / 422) -> drop
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.validation(message: "Bad payload")),
            .dropPermanent
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.notFound(message: "Track deleted")),
            .dropPermanent
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.unexpectedResponse(statusCode: 400, message: "Bad")),
            .dropPermanent
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.unexpectedResponse(statusCode: 404, message: "Missing")),
            .dropPermanent
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.unexpectedResponse(statusCode: 422, message: "Unprocessable")),
            .dropPermanent
        )

        // Transient network / 5xx / 429 / 408 -> retry with bounded backoff
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.offline(message: "Offline")),
            .retryWithBackoff(retryAfterSeconds: nil)
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.transientNetwork(message: "Timeout")),
            .retryWithBackoff(retryAfterSeconds: nil)
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.serverError(statusCode: 503, code: "UNAVAILABLE", message: "Busy")),
            .retryWithBackoff(retryAfterSeconds: nil)
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.rateLimited(retryAfterSeconds: 45, message: "Slow down")),
            .retryWithBackoff(retryAfterSeconds: 45)
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(URLError(.notConnectedToInternet)),
            .retryWithBackoff(retryAfterSeconds: nil)
        )

        // Auth errors -> retain mutation and pause until re-authenticated
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.sessionRevoked(message: "Revoked")),
            .retainAndPauseAuth
        )
        XCTAssertEqual(
            OfflineSyncClassifier.classify(HumAPIError.missingSessionToken),
            .retainAndPauseAuth
        )

        // Bounded exponential backoff: 2s, 4s, 8s, ..., capped at 300s, honors Retry-After
        XCTAssertEqual(OfflineSyncClassifier.computeBackoffSeconds(attemptCount: 1), 2.0)
        XCTAssertEqual(OfflineSyncClassifier.computeBackoffSeconds(attemptCount: 2), 4.0)
        XCTAssertEqual(OfflineSyncClassifier.computeBackoffSeconds(attemptCount: 3), 8.0)
        XCTAssertEqual(OfflineSyncClassifier.computeBackoffSeconds(attemptCount: 20), 300.0)
        XCTAssertEqual(OfflineSyncClassifier.computeBackoffSeconds(attemptCount: 1, retryAfterSeconds: 60), 60.0)
        XCTAssertEqual(OfflineSyncClassifier.computeBackoffSeconds(attemptCount: 1, retryAfterSeconds: 999), 300.0)
    }

    // MARK: - 2. Durability, Backup Exclusion, Coalescing & Deduplication

    func testOutboxDurabilityBackupExclusionCoalescingAndPlayEventDeduplication() async throws {
        let outboxURL = makeOutboxURL()
        let outbox = OfflineMutationOutbox(fileURL: outboxURL)

        let sessionId = UUID()
        let playEvent = PendingPlayEvent(
            playSessionId: sessionId,
            trackId: "trk-1",
            listenedSeconds: 120.5,
            completed: true,
            playedAt: "2026-12-23T12:00:00.000Z"
        )
        // Enqueue same PlayEvent session twice -> deduplicated to 1 record.
        _ = try await outbox.enqueuePlayEvent(playEvent, profileId: "prof-1")
        _ = try await outbox.enqueuePlayEvent(playEvent, profileId: "prof-1")

        // Enqueue repeated Preference toggles -> coalesced to final `.disliked`.
        _ = try await outbox.enqueuePreference(trackId: "trk-2", preference: .liked, profileId: "prof-1")
        _ = try await outbox.enqueuePreference(trackId: "trk-2", preference: .neutral, profileId: "prof-1")
        _ = try await outbox.enqueuePreference(trackId: "trk-2", preference: .disliked, profileId: "prof-1")

        let values = try outboxURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)

        // Reload from disk to confirm atomic persistence.
        let reloaded = OfflineMutationOutbox(fileURL: outboxURL)
        let records = await reloaded.pendingRecords(forProfileId: "prof-1")
        XCTAssertEqual(records.count, 2)

        guard case let .playEvent(trackId, _, storedSessionId) = records[0].payload else {
            return XCTFail("Expected playEvent first")
        }
        XCTAssertEqual(trackId, "trk-1")
        XCTAssertEqual(storedSessionId, sessionId)

        guard case let .setPreference(prefTrackId, prefValue) = records[1].payload else {
            return XCTFail("Expected setPreference second")
        }
        XCTAssertEqual(prefTrackId, "trk-2")
        XCTAssertEqual(prefValue, .disliked)
    }

    // MARK: - 3. Outbox Flush: Drop Permanent 4xx, Retry Transient w/ Backoff, Pause on 401

    func testOutboxFlushDropsPoisonPillsAndRetriesTransientWithBoundedBackoff() async throws {
        let clock = MutableDateClock()
        let outbox = OfflineMutationOutbox(fileURL: makeOutboxURL(), nowProvider: { clock.now() })
        let client = MockOfflineMutationSyncClient()

        _ = try await outbox.enqueuePreference(trackId: "trk-404", preference: .liked, profileId: "prof-1")
        _ = try await outbox.enqueuePreference(trackId: "trk-422", preference: .liked, profileId: "prof-1")
        _ = try await outbox.enqueuePreference(trackId: "trk-503", preference: .liked, profileId: "prof-1")
        _ = try await outbox.enqueuePreference(trackId: "trk-429", preference: .disliked, profileId: "prof-1")
        _ = try await outbox.enqueuePreference(trackId: "trk-ok", preference: .liked, profileId: "prof-1")

        await client.setError(HumAPIError.notFound(message: "Deleted"), forTrackId: "trk-404")
        await client.setError(HumAPIError.validation(message: "Invalid"), forTrackId: "trk-422")
        await client.setError(HumAPIError.serverError(statusCode: 503, code: "DOWN", message: "Busy"), forTrackId: "trk-503")
        await client.setError(HumAPIError.rateLimited(retryAfterSeconds: 30, message: "Rate limited"), forTrackId: "trk-429")

        // Pass 1: 1 synced, 2 poison pills dropped permanently, 2 transient retained with backoff.
        let pass1 = await outbox.flush(forProfileId: "prof-1", using: client)
        XCTAssertEqual(pass1.syncedCount, 1)
        XCTAssertEqual(pass1.droppedPermanentCount, 2)
        XCTAssertEqual(pass1.deferredRetryCount, 2)
        XCTAssertFalse(pass1.pausedForAuth)

        let remainingAfterPass1 = await outbox.pendingRecords(forProfileId: "prof-1")
        XCTAssertEqual(remainingAfterPass1.count, 2)
        XCTAssertEqual(remainingAfterPass1[0].attemptCount, 1)
        XCTAssertEqual(remainingAfterPass1[1].attemptCount, 1)

        // Pass 2 immediately (within backoff window): 0 new network calls!
        let callsBeforePass2 = await client.calls.count
        let pass2 = await outbox.flush(forProfileId: "prof-1", using: client, ignoreBackoff: false)
        XCTAssertEqual(pass2.syncedCount, 0)
        XCTAssertEqual(pass2.deferredRetryCount, 2)
        let callsAfterPass2 = await client.calls.count
        XCTAssertEqual(callsBeforePass2, callsAfterPass2)

        // Pass 3 after connectivity restored (`ignoreBackoff: true`) and server healthy -> both flush cleanly!
        await client.clearErrors()
        let pass3 = await outbox.flush(forProfileId: "prof-1", using: client, ignoreBackoff: true)
        XCTAssertEqual(pass3.syncedCount, 2)
        XCTAssertEqual(pass3.deferredRetryCount, 0)
        let finalRemaining = await outbox.pendingCount(forProfileId: "prof-1")
        XCTAssertEqual(finalRemaining, 0)

        // Verify 401 pauses flush without dropping mutation.
        _ = try await outbox.enqueuePreference(trackId: "trk-auth-1", preference: .liked, profileId: "prof-1")
        _ = try await outbox.enqueuePreference(trackId: "trk-auth-2", preference: .liked, profileId: "prof-1")
        await client.setError(HumAPIError.sessionRevoked(message: "Revoked"), forTrackId: "trk-auth-1")
        let authPass = await outbox.flush(forProfileId: "prof-1", using: client)
        XCTAssertTrue(authPass.pausedForAuth)
        XCTAssertEqual(authPass.droppedPermanentCount, 0)
        let afterAuthCount = await outbox.pendingCount(forProfileId: "prof-1")
        XCTAssertEqual(afterAuthCount, 2)
    }

    // MARK: - 4. Strict Per-Profile Isolation

    func testOutboxIsolatesMutationsStrictlyByProfileId() async throws {
        let outbox = OfflineMutationOutbox(fileURL: makeOutboxURL())
        let client = MockOfflineMutationSyncClient()

        _ = try await outbox.enqueuePreference(trackId: "alpha-1", preference: .liked, profileId: "profile-alpha")
        _ = try await outbox.enqueuePlayEvent(
            PendingPlayEvent(
                playSessionId: UUID(),
                trackId: "alpha-2",
                listenedSeconds: 95,
                completed: true,
                playedAt: "2026-12-23T12:01:00.000Z"
            ),
            profileId: "profile-alpha"
        )
        _ = try await outbox.enqueuePreference(trackId: "beta-1", preference: .disliked, profileId: "profile-beta")
        _ = try await outbox.enqueuePreference(trackId: "beta-2", preference: .liked, profileId: "profile-beta")

        // Flushing profile-alpha MUST NOT touch profile-beta's mutations!
        let alphaResult = await outbox.flush(forProfileId: "profile-alpha", using: client)
        XCTAssertEqual(alphaResult.syncedCount, 2)
        XCTAssertEqual(alphaResult.skippedOtherProfileCount, 2)
        let alphaPending = await outbox.pendingCount(forProfileId: "profile-alpha")
        let betaPending = await outbox.pendingCount(forProfileId: "profile-beta")
        XCTAssertEqual(alphaPending, 0)
        XCTAssertEqual(betaPending, 2)

        let callsAfterAlpha = await client.calls
        XCTAssertEqual(callsAfterAlpha.map(\.trackId), ["alpha-1", "alpha-2"])

        // Flushing profile-beta delivers beta's mutations cleanly.
        let betaResult = await outbox.flush(forProfileId: "profile-beta", using: client)
        XCTAssertEqual(betaResult.syncedCount, 2)
        XCTAssertEqual(betaResult.skippedOtherProfileCount, 0)
        let betaPendingAfter = await outbox.pendingCount(forProfileId: "profile-beta")
        XCTAssertEqual(betaPendingAfter, 0)
    }

    // MARK: - 5. Connectivity Restore & Offline Playback End-to-End Integration

    @MainActor
    func testSyncCoordinatorReachabilityWakeupAndOfflineAudioEngineIntegration() async throws {
        let store = try OfflineStore(profileId: "prof-e2e", baseDirectoryURL: tempDirectory)
        let client = MockOfflineMutationSyncClient()
        let reachability = MockReachabilityMonitor()
        let coordinator = OfflineSyncCoordinator(
            profileId: "prof-e2e",
            store: store,
            syncClient: client,
            reachability: reachability
        )

        let track = Track(
            id: "trk-offline-1",
            libraryRootId: "root-1",
            relativePath: "Artist/Album/trk.opus",
            contentHash: "hash-offline",
            artworkHash: ContractFixtures.sampleArtworkHash,
            codec: "opus",
            bitrateKbps: 160,
            durationSeconds: 180,
            sizeBytes: 3_000_000,
            mtimeMs: 1_700_000_000_000,
            metadata: TrackMetadata(
                title: "Airplane Anthem",
                artist: "Daft Punk",
                album: "Discovery",
                albumArtist: "Daft Punk",
                discNumber: 1,
                trackNumber: 1,
                year: 2001,
                genres: ["Electronic"]
            ),
            preference: .neutral,
            tags: ["flight"],
            autoVibeIds: [.flight],
            playCount: 0,
            addedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            missing: false,
            contentRating: .clean,
            contentRatingSource: .manual,
            cleanVariantKind: nil
        )

        _ = try store.upsertBundle(
            from: OfflineBundleRequest(
                kind: .vibe,
                sourceId: "flight",
                name: "Flight",
                tracks: [track],
                qualityTier: .compact,
                familyMode: false
            ),
            status: .downloading
        )
        _ = try store.commitDownloadedAudioData(
            Data("offline-m4a-bytes".utf8),
            track: track,
            requestedVariant: .original,
            responseAudioVariantHeader: .original,
            qualityTier: .compact
        )
        let cachedLyrics = Lyrics.found(
            trackId: track.id,
            source: .lrclib,
            plainLyrics: "Flying high",
            syncedLrc: "[00:02.00] Flying high",
            syncedLines: [SyncedLyricLine(startTimeMs: 2000, endTimeMs: 5000, text: "Flying high", words: nil)],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T12:00:00.000Z"
        )
        _ = try store.commitLyrics(cachedLyrics, forTrackId: track.id)

        // Start offline (`apiService: nil` on HumAudioEngine & `fetcher: nil` on LyricsViewModel!)
        let backend = MinimalOfflineQueueBackend()
        let monotonicClock = MutableMonotonicClock(start: 100)
        let engine = HumAudioEngine(
            backend: backend,
            audioSession: NoOpAudioSessionController(),
            nowPlayingPublisher: nil,
            remoteCommandController: nil,
            playEventTracker: PlayEventTracker(monotonicNow: { monotonicClock.now() })
        )
        engine.configure(apiService: nil, bearerToken: nil, offlineResolver: store)
        engine.onDeferredPlayEvent = { event in
            await coordinator.enqueuePlayEvent(event)
        }

        // Play completely offline -> uses local `file://` URL with `activeSourceIsOffline == true`.
        engine.play(track: track, in: [track])
        XCTAssertTrue(engine.activeSourceIsOffline)
        if case let .localFile(url, variant) = backend.currentDescriptor?.source {
            XCTAssertTrue(url.isFileURL)
            XCTAssertEqual(variant, .original)
        } else {
            XCTFail("Expected .localFile playback source while offline")
        }

        // Verify LyricsViewModel loads cached lyrics from OfflineStore with zero network fetcher.
        let lyricsVM = LyricsViewModel(fetcher: nil, offlineResolver: store)
        await lyricsVM.loadLyrics(forTrackId: track.id)
        XCTAssertEqual(lyricsVM.loadedLyrics, cachedLyrics)

        // Finish track offline -> PlayEvent deferred to per-profile outbox.
        monotonicClock.advance(by: 180)
        backend.simulateFinishCurrent()

        // Like track offline -> optimistic OfflineStore update + queued Preference mutation.
        let optimistic = await coordinator.enqueuePreference(track: track, preference: .liked)
        XCTAssertEqual(optimistic.preference, .liked)
        XCTAssertEqual(store.track(id: track.id)?.preference, .liked)

        // Allow async deferred play-event enqueue task to finish.
        for _ in 0 ..< 20 {
            await coordinator.refreshPendingCount()
            if coordinator.pendingMutationCount == 2 {
                break
            }
            try await Task.sleep(for: .milliseconds(15))
        }
        XCTAssertEqual(coordinator.pendingMutationCount, 2)

        // Start monitoring and simulate Airplane Mode -> Online transition via NWPathMonitor!
        var syncedTrackIds: [String] = []
        coordinator.onTrackSynced = { synced in
            syncedTrackIds.append(synced.id)
        }
        coordinator.startMonitoring()
        reachability.emit(isSatisfied: false)
        try await Task.sleep(for: .milliseconds(20))
        reachability.emit(isSatisfied: true)

        for _ in 0 ..< 40 {
            if coordinator.pendingMutationCount == 0 {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }

        XCTAssertEqual(coordinator.pendingMutationCount, 0)
        XCTAssertEqual(syncedTrackIds.count, 2)
        let serverCalls = await client.calls
        XCTAssertEqual(serverCalls.count, 2)
        coordinator.stopMonitoring()
    }

    // MARK: - 6. Actor Reentrancy Safety During In-Flight Flush (Retro 009)

    func testOutboxFlushPreservesConcurrentEnqueueAndNeverResurrectsClearedProfile() async throws {
        let outboxURL = makeOutboxURL()
        let outbox = OfflineMutationOutbox(fileURL: outboxURL)
        let gatedClient = GatedOfflineMutationSyncClient()

        _ = try await outbox.enqueuePreference(trackId: "trk-1", preference: .liked, profileId: "prof-r")
        _ = try await outbox.enqueuePreference(trackId: "trk-2", preference: .liked, profileId: "prof-r")
        await gatedClient.pauseOn(trackId: "trk-1")

        let flushTask = Task {
            await outbox.flush(forProfileId: "prof-r", using: gatedClient)
        }
        await gatedClient.waitUntilPaused()

        // A concurrent flush call MUST be coalesced/no-op so PlayEvents are never double-sent.
        let concurrentFlush = await outbox.flush(forProfileId: "prof-r", using: gatedClient)
        XCTAssertEqual(concurrentFlush.syncedCount, 0)

        // Mutate outbox concurrently while flush is suspended on `trk-1`:
        // 1. Add a brand-new mutation (`trk-3`).
        // 2. Supersede `trk-2` with `.disliked` (coalescing removes the old `trk-2` record).
        _ = try await outbox.enqueuePreference(trackId: "trk-3", preference: .disliked, profileId: "prof-r")
        _ = try await outbox.enqueuePreference(trackId: "trk-2", preference: .disliked, profileId: "prof-r")

        await gatedClient.release()
        let result1 = await flushTask.value
        XCTAssertEqual(result1.syncedCount, 1)

        // Both concurrent mutations (`trk-3` and superseded `trk-2 = .disliked`) MUST survive!
        let remaining = await outbox.pendingRecords(forProfileId: "prof-r")
        XCTAssertEqual(remaining.count, 2)
        let remainingMap: [String: Preference] = Dictionary(uniqueKeysWithValues: remaining.compactMap { record in
            if case let .setPreference(trackId, pref) = record.payload {
                return (trackId, pref)
            }
            return nil
        })
        XCTAssertEqual(remainingMap["trk-3"], .disliked)
        XCTAssertEqual(remainingMap["trk-2"], .disliked)

        // Sign Out (`clear(forProfileId:)`) mid-flush MUST NEVER resurrect cleared mutations onto disk!
        await gatedClient.pauseOn(trackId: "trk-3")
        let signOutFlushTask = Task {
            await outbox.flush(forProfileId: "prof-r", using: gatedClient)
        }
        await gatedClient.waitUntilPaused()
        try await outbox.clear(forProfileId: "prof-r")
        await gatedClient.release()
        _ = await signOutFlushTask.value

        let pendingAfterClear = await outbox.pendingCount(forProfileId: "prof-r")
        XCTAssertEqual(pendingAfterClear, 0)

        // Reopen from disk to prove zero resurrection on disk as well.
        let reopened = OfflineMutationOutbox(fileURL: outboxURL)
        let reopenedCount = await reopened.pendingCount(forProfileId: "prof-r")
        XCTAssertEqual(reopenedCount, 0)
    }
}
