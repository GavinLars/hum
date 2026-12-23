import Foundation
import XCTest
@testable import HumKit

private final class OfflineMockProtocolState: @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)

    static let shared = OfflineMockProtocolState()

    private let lock = NSLock()
    private var handler: Handler?
    private var requests: [URLRequest] = []

    func reset(handler: Handler?) {
        lock.lock()
        defer { lock.unlock() }
        self.handler = handler
        self.requests = []
    }

    func captureAndFetchHandler(for request: URLRequest) -> Handler? {
        lock.lock()
        defer { lock.unlock() }
        requests.append(request)
        return handler
    }

    func recordedRequests() -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return requests
    }
}

private final class OfflineMockURLProtocol: URLProtocol {
    override class func canInit(with _: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let handler = OfflineMockProtocolState.shared.captureAndFetchHandler(for: request) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private actor StubOfflineDownloadAPI: OfflineDownloadAPIServicing {
    let urlBuilder: HumURLBuilder
    let bearerToken: String
    var artworkDataByHash: [String: Data] = [:]
    var lyricsByTrackId: [String: Lyrics] = [:]

    init(baseURL: URL, bearerToken: String = "offline-test-token") {
        self.urlBuilder = HumURLBuilder(baseURL: baseURL)
        self.bearerToken = bearerToken
    }

    func setArtwork(_ data: Data, forHash hash: String) {
        artworkDataByHash[hash.lowercased()] = data
    }

    func setLyrics(_ lyrics: Lyrics, forTrackId trackId: String) {
        lyricsByTrackId[trackId] = lyrics
    }

    func currentBearerToken() async -> String? {
        bearerToken
    }

    func fetchArtworkData(forHash hash: String, square _: Bool) async throws -> Data {
        if let data = artworkDataByHash[hash.lowercased()] {
            return data
        }
        throw HumAPIError.notFound(message: "Artwork missing")
    }

    func getTrackLyrics(trackId: String, refresh _: Bool?) async throws -> Lyrics {
        if let lyrics = lyricsByTrackId[trackId] {
            return lyrics
        }
        return .notFound(trackId: trackId, fetchedAt: "2026-12-23T12:00:00.000Z")
    }
}

final class OfflineStoreAndFamilyModeTests: XCTestCase {
    private var tempBaseDirectory: URL!
    private var urlBuilder: HumURLBuilder!

    private let artHashA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    private let artHashB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    private let artHashC = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempBaseDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumOfflineTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempBaseDirectory, withIntermediateDirectories: true)
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        urlBuilder = HumURLBuilder(baseURL: baseURL)
        OfflineMockProtocolState.shared.reset(handler: nil)
    }

    override func tearDownWithError() throws {
        OfflineMockProtocolState.shared.reset(handler: nil)
        if let tempBaseDirectory, FileManager.default.fileExists(atPath: tempBaseDirectory.path) {
            try? FileManager.default.removeItem(at: tempBaseDirectory)
        }
        try super.tearDownWithError()
    }

    private func makeTrack(
        id: String,
        title: String? = nil,
        artworkHash: String? = nil,
        contentRating: ContentRating? = .clean,
        cleanVariantKind: CleanVariantKind? = nil
    ) -> Track {
        Track(
            id: id,
            libraryRootId: "root-1",
            relativePath: "Artist/Album/\(id).opus",
            contentHash: "hash-\(id)",
            artworkHash: artworkHash ?? artHashA,
            codec: "opus",
            bitrateKbps: 160,
            durationSeconds: 210,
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
            preference: .neutral,
            tags: ["car"],
            autoVibeIds: [.car],
            playCount: 3,
            addedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            missing: false,
            contentRating: contentRating,
            contentRatingSource: .manual,
            cleanVariantKind: cleanVariantKind
        )
    }

    private func assertExcludedFromBackup(_ url: URL, file: StaticString = #filePath, line: UInt = #line) throws {
        let values = try url.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true, "Expected \(url.path) to be excluded from backup", file: file, line: line)
    }

    // MARK: - 1. Atomic Manifest Persistence & Backup Exclusion

    func testManifestPersistenceAndBackupExclusionAcrossRestarts() throws {
        let track = makeTrack(id: "trk-001", title: "One More Time", artworkHash: artHashA)
        let store = try OfflineStore(profileId: "prof-gavin", baseDirectoryURL: tempBaseDirectory)

        let request = OfflineBundleRequest(
            kind: .playlist,
            sourceId: "pl-roadtrip",
            name: "Road Trip",
            artworkHash: artHashA,
            tracks: [track],
            qualityTier: .high,
            familyMode: false
        )
        _ = try store.upsertBundle(from: request, status: .downloading)

        let audioBytes = Data("mock-m4a-256k-audio-bytes".utf8)
        let audioRecord = try store.commitDownloadedAudioData(
            audioBytes,
            track: track,
            requestedVariant: .original,
            responseAudioVariantHeader: .original,
            qualityTier: .high,
            contentType: "audio/mp4"
        )
        XCTAssertEqual(audioRecord.byteSize, Int64(audioBytes.count))
        XCTAssertEqual(audioRecord.sha256Hex, OfflineVariantGuard.sha256Hex(of: audioBytes))

        let artworkBytes = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x01, 0x02, 0x03])
        _ = try store.commitArtworkData(artworkBytes, forHash: artHashA)

        let lyrics = Lyrics.found(
            trackId: track.id,
            source: .lrclib,
            plainLyrics: "One more time",
            syncedLrc: "[00:01.00] One more time",
            syncedLines: [SyncedLyricLine(startTimeMs: 1000, endTimeMs: 3000, text: "One more time", words: nil)],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T12:00:00.000Z"
        )
        _ = try store.commitLyrics(lyrics, forTrackId: track.id)

        // Verify iCloud backup exclusion on directories, manifest, and stored files.
        try assertExcludedFromBackup(tempBaseDirectory)
        try assertExcludedFromBackup(store.rootDirectoryURL)
        try assertExcludedFromBackup(store.rootDirectoryURL.appendingPathComponent(OfflineStore.manifestFileName))
        let audioURL = try XCTUnwrap(store.localAudioURL(forTrackId: track.id, variant: .original))
        let artworkURL = try XCTUnwrap(store.localArtworkURL(forHash: artHashA, square: true))
        try assertExcludedFromBackup(audioURL)
        try assertExcludedFromBackup(artworkURL)

        // Re-open OfflineStore from disk to verify atomic manifest persistence across app restarts.
        let reloaded = try OfflineStore(profileId: "prof-gavin", baseDirectoryURL: tempBaseDirectory)
        let bundle = try XCTUnwrap(reloaded.bundle(id: request.id))
        XCTAssertEqual(bundle.name, "Road Trip")
        XCTAssertEqual(bundle.kind, .playlist)
        XCTAssertEqual(bundle.qualityTier, .high)
        XCTAssertEqual(bundle.status, .ready)
        XCTAssertEqual(bundle.cachedTrackIds, ["trk-001"])
        XCTAssertEqual(bundle.downloadedBytes, Int64(audioBytes.count))

        XCTAssertEqual(reloaded.localAudioURL(forTrackId: track.id, variant: .original), audioURL)
        XCTAssertEqual(reloaded.localArtworkURL(forHash: artHashA, square: true), artworkURL)
        XCTAssertEqual(reloaded.localLyrics(forTrackId: track.id), lyrics)

        let summary = reloaded.storageSummary()
        XCTAssertEqual(summary.bundleCount, 1)
        XCTAssertEqual(summary.cachedTrackFileCount, 1)
        XCTAssertEqual(summary.cachedArtworkCount, 1)
        XCTAssertEqual(summary.cachedLyricsCount, 1)
        XCTAssertEqual(summary.audioBytes, Int64(audioBytes.count))
        XCTAssertEqual(summary.artworkBytes, Int64(artworkBytes.count))
        XCTAssertGreaterThan(summary.lyricsBytes, 0)
    }

    // MARK: - 2. Cross-Bundle Reference Counting & Storage Cleanup

    func testCrossBundleTrackReferenceCountingAndSignOutCleanup() throws {
        let t1 = makeTrack(id: "t1", artworkHash: artHashA)
        let t2 = makeTrack(id: "t2", artworkHash: artHashB) // Shared across Bundle A and Bundle B
        let t3 = makeTrack(id: "t3", artworkHash: artHashC)

        let store = try OfflineStore(profileId: "prof-refcount", baseDirectoryURL: tempBaseDirectory)
        let otherProfileStore = try OfflineStore(profileId: "prof-other", baseDirectoryURL: tempBaseDirectory)
        _ = try otherProfileStore.upsertBundle(
            from: OfflineBundleRequest(
                kind: .vibe,
                sourceId: "car",
                name: "Car",
                tracks: [t3],
                qualityTier: .compact,
                familyMode: false
            )
        )

        let bundleA = OfflineBundleRequest(
            kind: .playlist,
            sourceId: "bundle-a",
            name: "Bundle A",
            tracks: [t1, t2],
            qualityTier: .compact,
            familyMode: false
        )
        let bundleB = OfflineBundleRequest(
            kind: .vibe,
            sourceId: "bundle-b",
            name: "Bundle B",
            tracks: [t2, t3],
            qualityTier: .compact,
            familyMode: false
        )
        _ = try store.upsertBundle(from: bundleA, status: .downloading)
        _ = try store.upsertBundle(from: bundleB, status: .downloading)

        for track in [t1, t2, t3] {
            _ = try store.commitDownloadedAudioData(
                Data("audio-\(track.id)".utf8),
                track: track,
                requestedVariant: .original,
                responseAudioVariantHeader: .original,
                qualityTier: .compact
            )
            if let hash = track.artworkHash {
                _ = try store.commitArtworkData(Data("art-\(track.id)".utf8), forHash: hash)
            }
            _ = try store.commitLyrics(
                .notFound(trackId: track.id, fetchedAt: "2026-12-23T12:00:00.000Z"),
                forTrackId: track.id
            )
        }

        let t1URL = try XCTUnwrap(store.localAudioURL(forTrackId: "t1", variant: .original))
        let t2URL = try XCTUnwrap(store.localAudioURL(forTrackId: "t2", variant: .original))
        let t3URL = try XCTUnwrap(store.localAudioURL(forTrackId: "t3", variant: .original))
        let artAURL = try XCTUnwrap(store.localArtworkURL(forHash: artHashA, square: true))
        let artBURL = try XCTUnwrap(store.localArtworkURL(forHash: artHashB, square: true))

        // Shared track t2 is stored ONCE across both bundles.
        XCTAssertEqual(store.storageSummary().bundleCount, 2)
        XCTAssertEqual(store.storageSummary().cachedTrackFileCount, 3)

        // Delete Bundle A: t1 MUST be removed, while shared t2 and t3 MUST remain on disk!
        try store.deleteBundle(id: bundleA.id)

        XCTAssertNil(store.bundle(id: bundleA.id))
        XCTAssertNotNil(store.bundle(id: bundleB.id))
        XCTAssertNil(store.localAudioURL(forTrackId: "t1", variant: .original))
        XCTAssertFalse(FileManager.default.fileExists(atPath: t1URL.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: artAURL.path))
        XCTAssertNil(store.localLyrics(forTrackId: "t1"))

        XCTAssertEqual(store.localAudioURL(forTrackId: "t2", variant: .original), t2URL)
        XCTAssertTrue(FileManager.default.fileExists(atPath: t2URL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: artBURL.path))
        XCTAssertNotNil(store.localLyrics(forTrackId: "t2"))
        XCTAssertEqual(store.localAudioURL(forTrackId: "t3", variant: .original), t3URL)
        XCTAssertEqual(store.storageSummary().cachedTrackFileCount, 2)

        // Delete Bundle B: t2 and t3 are now unreferenced and deleted cleanly.
        try store.deleteBundle(id: bundleB.id)
        XCTAssertFalse(FileManager.default.fileExists(atPath: t2URL.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: t3URL.path))
        XCTAssertEqual(store.storageSummary().totalBytes, 0)
        XCTAssertEqual(store.storageSummary().cachedTrackFileCount, 0)

        // Sign-out profile storage removal deletes prof-refcount without touching prof-other.
        try OfflineStore.removeProfileStorage(profileId: "prof-refcount", baseDirectoryURL: tempBaseDirectory)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.rootDirectoryURL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: otherProfileStore.rootDirectoryURL.path))
    }

    // MARK: - 3. Fail-Closed FamilyMode at Download & Playback Time

    func testFailClosedFamilyModeDownloadGuardsAndPlaybackFiltering() throws {
        let store = try OfflineStore(profileId: "prof-family", baseDirectoryURL: tempBaseDirectory)

        let cleanTrack = makeTrack(id: "clean-1", contentRating: .clean, cleanVariantKind: nil)
        let explicitCleaned = makeTrack(id: "exp-cleaned", contentRating: .explicit, cleanVariantKind: .generatedAudio)
        let explicitUncleaned = makeTrack(id: "exp-raw", contentRating: .explicit, cleanVariantKind: nil)

        // Download-time guard 1: NEVER store `X-Hum-Audio-Variant: original` into a `.clean` slot.
        XCTAssertThrowsError(
            try store.commitDownloadedAudioData(
                Data("explicit-original-bytes".utf8),
                track: explicitCleaned,
                requestedVariant: .clean,
                responseAudioVariantHeader: .original,
                qualityTier: .high
            )
        ) { error in
            XCTAssertEqual(
                error as? OfflineStoreError,
                .familyModeVariantMismatch(requested: .clean, actual: .original)
            )
        }
        XCTAssertNil(store.localAudioURL(forTrackId: explicitCleaned.id, variant: .clean))

        // Download-time guard 2: NEVER store missing `X-Hum-Audio-Variant` header into a `.clean` slot.
        XCTAssertThrowsError(
            try store.commitDownloadedAudioData(
                Data("unverified-bytes".utf8),
                track: explicitCleaned,
                requestedVariant: .clean,
                responseAudioVariantHeader: nil,
                qualityTier: .high
            )
        ) { error in
            XCTAssertEqual(
                error as? OfflineStoreError,
                .familyModeVariantMismatch(requested: .clean, actual: nil)
            )
        }

        // Download-time guard 3: NEVER store a `.clean` slot for an un-cleaned explicit track.
        XCTAssertThrowsError(
            try store.commitDownloadedAudioData(
                Data("fake-clean".utf8),
                track: explicitUncleaned,
                requestedVariant: .clean,
                responseAudioVariantHeader: .clean,
                qualityTier: .high
            )
        ) { error in
            XCTAssertEqual(
                error as? OfflineStoreError,
                .blockedExplicitInFamilyMode(trackId: explicitUncleaned.id)
            )
        }

        // Download-time guard 4: NEVER store `X-Hum-Audio-Variant: clean` into an `.original` slot.
        XCTAssertThrowsError(
            try store.commitDownloadedAudioData(
                Data("clean-bytes".utf8),
                track: explicitCleaned,
                requestedVariant: .original,
                responseAudioVariantHeader: .clean,
                qualityTier: .high
            )
        ) { error in
            XCTAssertEqual(
                error as? OfflineStoreError,
                .familyModeVariantMismatch(requested: .original, actual: .clean)
            )
        }

        // Register a non-FamilyMode bundle containing all three tracks and cache their `.original` files.
        let nonFamilyBundle = OfflineBundleRequest(
            kind: .album,
            sourceId: "artist::album",
            name: "Mixed Album",
            tracks: [cleanTrack, explicitCleaned, explicitUncleaned],
            qualityTier: .high,
            familyMode: false
        )
        _ = try store.upsertBundle(from: nonFamilyBundle, status: .downloading)
        for track in [cleanTrack, explicitCleaned, explicitUncleaned] {
            _ = try store.commitDownloadedAudioData(
                Data("orig-\(track.id)".utf8),
                track: track,
                requestedVariant: .original,
                responseAudioVariantHeader: .original,
                qualityTier: .high
            )
        }

        // Playback-time guard 1: With FamilyMode ON and NO `.clean` file cached for `explicitCleaned`,
        // ONLY `cleanTrack` is playable offline; neither explicit track may play `.original` bytes!
        XCTAssertNil(store.localAudioURL(forTrackId: explicitCleaned.id, variant: .clean))
        XCTAssertNil(store.localAudioURL(for: explicitCleaned, familyMode: true))
        XCTAssertNil(store.localAudioURL(for: explicitUncleaned, familyMode: true))
        XCTAssertNotNil(store.localAudioURL(for: cleanTrack, familyMode: true))
        XCTAssertEqual(
            store.playableOfflineTracks(forBundleId: nonFamilyBundle.id, familyMode: true).map(\.id),
            ["clean-1"]
        )

        // Verify AudioStreamResolver fails closed offline when bearerToken is nil:
        let blockedRaw = try AudioStreamResolver.resolveSource(
            for: explicitUncleaned,
            preferredQuality: .high,
            familyMode: true,
            urlBuilder: urlBuilder,
            bearerToken: nil,
            offlineResolver: store
        )
        XCTAssertEqual(blockedRaw, .blockedExplicitInFamilyMode(trackId: explicitUncleaned.id))

        let uncachedClean = try AudioStreamResolver.resolveSource(
            for: explicitCleaned,
            preferredQuality: .high,
            familyMode: true,
            urlBuilder: urlBuilder,
            bearerToken: nil,
            offlineResolver: store
        )
        // Must NOT serve `.original` file!
        XCTAssertEqual(uncachedClean, .missingAuthentication)

        // Now commit a verified `X-Hum-Audio-Variant: clean` file for `explicitCleaned`:
        _ = try store.commitDownloadedAudioData(
            Data("verified-clean-audio".utf8),
            track: explicitCleaned,
            requestedVariant: .clean,
            responseAudioVariantHeader: .clean,
            qualityTier: .high
        )

        let cleanURL = try XCTUnwrap(store.localAudioURL(for: explicitCleaned, familyMode: true))
        let origURL = try XCTUnwrap(store.localAudioURL(for: explicitCleaned, familyMode: false))
        XCTAssertNotEqual(cleanURL, origURL)

        let resolvedClean = try AudioStreamResolver.resolveSource(
            for: explicitCleaned,
            preferredQuality: .high,
            familyMode: true,
            urlBuilder: urlBuilder,
            bearerToken: nil,
            offlineResolver: store
        )
        XCTAssertEqual(resolvedClean, .localFile(url: cleanURL, variant: .clean))
        XCTAssertEqual(
            store.playableOfflineTracks(forBundleId: nonFamilyBundle.id, familyMode: true).map(\.id),
            ["clean-1", "exp-cleaned"]
        )
    }

    // MARK: - 4. Path Containment Validation

    func testRejectsPathTraversalInProfileIdAndArtworkHash() throws {
        XCTAssertThrowsError(try OfflineStore(profileId: "../escape", baseDirectoryURL: tempBaseDirectory))
        XCTAssertThrowsError(try OfflineStore(profileId: "a/b", baseDirectoryURL: tempBaseDirectory))
        XCTAssertThrowsError(try OfflineStore(profileId: "..", baseDirectoryURL: tempBaseDirectory))
        XCTAssertThrowsError(try OfflineStore(profileId: "", baseDirectoryURL: tempBaseDirectory))

        let store = try OfflineStore(profileId: "safe-profile_1", baseDirectoryURL: tempBaseDirectory)
        XCTAssertThrowsError(try store.commitArtworkData(Data([1, 2, 3]), forHash: "../../etc/passwd"))
        XCTAssertNil(store.localArtworkURL(forHash: "../../etc/passwd", square: true))
    }

    // MARK: - 5. Background Download Manager Lifecycle, Header Guard & Deduplication

    @MainActor
    func testDownloadManagerConfigHeaderGuardAndDeduplication() async throws {
        // Verify production background URLSessionConfiguration flags.
        let bgConfig = OfflineDownloadManager.makeBackgroundSessionConfiguration(
            identifier: "com.hum.ios.test-bg"
        )
        XCTAssertEqual(bgConfig.identifier, "com.hum.ios.test-bg")
        XCTAssertTrue(bgConfig.sessionSendsLaunchEvents)
        XCTAssertFalse(bgConfig.isDiscretionary)
        XCTAssertFalse(bgConfig.httpShouldSetCookies)

        let store = try OfflineStore(profileId: "prof-dl", baseDirectoryURL: tempBaseDirectory)
        let api = StubOfflineDownloadAPI(baseURL: urlBuilder.baseURL, bearerToken: "dl-secret-token")
        let tClean = makeTrack(id: "dl-clean", artworkHash: artHashA, contentRating: .clean)
        let tExpCleaned = makeTrack(
            id: "dl-exp",
            artworkHash: artHashB,
            contentRating: .explicit,
            cleanVariantKind: .generatedAudio
        )

        await api.setArtwork(Data([0xFF, 0xD8, 0xFF, 0xE0]), forHash: artHashA)
        await api.setArtwork(Data([0xFF, 0xD8, 0xFF, 0xE1]), forHash: artHashB)
        await api.setLyrics(
            .found(
                trackId: tClean.id,
                source: .sidecar,
                plainLyrics: "Hello offline",
                syncedLrc: nil,
                syncedLines: [],
                hasWordTimings: false,
                fetchedAt: "2026-12-23T12:00:00.000Z"
            ),
            forTrackId: tClean.id
        )

        OfflineMockProtocolState.shared.reset { request in
            let url = request.url!
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let variant = components?.queryItems?.first(where: { $0.name == "variant" })?.value ?? "original"
            let response = HTTPURLResponse(
                url: url,
                statusCode: 200,
                httpVersion: nil,
                headerFields: [
                    "Content-Type": "audio/mp4",
                    "X-Hum-Audio-Variant": variant,
                ]
            )!
            return (response, Data("downloaded-\(url.path)-\(variant)".utf8))
        }

        let testConfig = URLSessionConfiguration.ephemeral
        testConfig.protocolClasses = [OfflineMockURLProtocol.self]

        let manager = OfflineDownloadManager(
            store: store,
            api: api,
            sessionConfiguration: testConfig,
            maxConcurrentDownloads: 2
        )
        defer { manager.cancelAllAndInvalidate() }

        let req1 = OfflineBundleRequest(
            kind: .vibe,
            sourceId: "car",
            name: "Car",
            tracks: [tClean, tExpCleaned],
            qualityTier: .compact,
            familyMode: true
        )
        _ = await manager.downloadBundle(req1)

        // Wait briefly for mock URLSession downloads + companion assets to settle.
        for _ in 0 ..< 40 {
            if manager.bundle(forId: req1.id)?.status == .ready && store.hasCachedLyrics(trackId: tClean.id) {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }

        let ready1 = try XCTUnwrap(manager.bundle(forId: req1.id))
        XCTAssertEqual(ready1.status, .ready)
        XCTAssertEqual(ready1.cachedTrackIds, ["dl-clean", "dl-exp"])
        XCTAssertEqual(ready1.familyModeVariant, .clean)
        XCTAssertTrue(store.hasCachedAudio(trackId: "dl-clean", variant: .original))
        XCTAssertTrue(store.hasCachedAudio(trackId: "dl-exp", variant: .clean))
        XCTAssertFalse(store.hasCachedAudio(trackId: "dl-exp", variant: .original))
        XCTAssertTrue(store.hasCachedArtwork(hash: artHashA))
        XCTAssertNotNil(store.localLyrics(forTrackId: "dl-clean"))

        let requestsAfterFirst = OfflineMockProtocolState.shared.recordedRequests()
        XCTAssertEqual(requestsAfterFirst.count, 2)
        for req in requestsAfterFirst {
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer dl-secret-token")
            XCTAssertFalse(req.url?.absoluteString.contains("dl-secret-token") ?? true)
        }

        // Bundle 2 shares `tClean` -> MUST deduplicate and make ZERO additional audio requests!
        let req2 = OfflineBundleRequest(
            kind: .playlist,
            sourceId: "pl-shared",
            name: "Shared",
            tracks: [tClean],
            qualityTier: .compact,
            familyMode: true
        )
        _ = await manager.downloadBundle(req2)
        XCTAssertEqual(manager.bundle(forId: req2.id)?.status, .ready)
        XCTAssertEqual(OfflineMockProtocolState.shared.recordedRequests().count, 2)

        // Fail-closed test: server mistakenly sends `X-Hum-Audio-Variant: original` for a `.clean` request!
        let tBadClean = makeTrack(
            id: "dl-poison-exp",
            artworkHash: artHashC,
            contentRating: .explicit,
            cleanVariantKind: .generatedAudio
        )
        OfflineMockProtocolState.shared.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: nil,
                headerFields: [
                    "Content-Type": "audio/mp4",
                    "X-Hum-Audio-Variant": "original",
                ]
            )!
            return (response, Data("explicit-leak-attempt".utf8))
        }

        let poisonReq = OfflineBundleRequest(
            kind: .album,
            sourceId: "bad::album",
            name: "Bad Header Album",
            tracks: [tBadClean],
            qualityTier: .high,
            familyMode: true
        )
        _ = await manager.downloadBundle(poisonReq)
        for _ in 0 ..< 40 {
            if manager.bundle(forId: poisonReq.id)?.status == .error {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }

        XCTAssertEqual(manager.bundle(forId: poisonReq.id)?.status, .error)
        XCTAssertFalse(store.hasCachedAudio(trackId: tBadClean.id, variant: .clean))
        XCTAssertFalse(store.hasCachedAudio(trackId: tBadClean.id, variant: .original))
    }

    @MainActor
    func testDownloadManagerHTTP401CancelsDownloadsAndTriggersSessionRevoked() async throws {
        let store = try OfflineStore(profileId: "prof-dl-401", baseDirectoryURL: tempBaseDirectory)
        let api = StubOfflineDownloadAPI(baseURL: urlBuilder.baseURL, bearerToken: "revoked-dl-token")
        let t1 = makeTrack(id: "dl-401-a", artworkHash: artHashA, contentRating: .clean)

        OfflineMockProtocolState.shared.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 401,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            return (response, Data(#"{"error":{"code":"UNAUTHORIZED","message":"Revoked"}}"#.utf8))
        }

        let testConfig = URLSessionConfiguration.ephemeral
        testConfig.protocolClasses = [OfflineMockURLProtocol.self]

        let manager = OfflineDownloadManager(
            store: store,
            api: api,
            sessionConfiguration: testConfig,
            maxConcurrentDownloads: 1
        )
        defer { manager.cancelAllAndInvalidate() }

        var revokedCount = 0
        manager.onSessionRevoked = {
            revokedCount += 1
        }

        let req = OfflineBundleRequest(
            kind: .playlist,
            sourceId: "pl-401",
            name: "Revoked Playlist",
            tracks: [t1],
            qualityTier: .high,
            familyMode: false
        )
        _ = await manager.downloadBundle(req)

        for _ in 0 ..< 40 {
            if revokedCount > 0 {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }

        XCTAssertEqual(revokedCount, 1)
        XCTAssertFalse(store.hasCachedAudio(trackId: t1.id, variant: .original))
    }
}
