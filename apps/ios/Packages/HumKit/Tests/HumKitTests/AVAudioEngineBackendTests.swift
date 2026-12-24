import AVFoundation
import Foundation
import XCTest
@testable import HumKit

// MARK: - Synthetic PCM WAV Fixture Builder

private enum SyntheticWAVFixture {
    /// Generates a valid 16-bit stereo PCM RIFF/WAVE file containing a smooth sine wave.
    static func makeStereoWAVData(
        durationSeconds: Double,
        sampleRate: Int = 48_000,
        frequencyHz: Double = 440.0,
        amplitude: Double = 0.25
    ) -> Data {
        let channels = 2
        let bitsPerSample = 16
        let bytesPerFrame = channels * (bitsPerSample / 8)
        let frameCount = max(1, Int(durationSeconds * Double(sampleRate)))
        let dataByteCount = frameCount * bytesPerFrame
        let riffChunkSize = 36 + dataByteCount

        var data = Data(capacity: 44 + dataByteCount)

        func appendUInt32LE(_ value: UInt32) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }
        func appendUInt16LE(_ value: UInt16) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }
        func appendInt16LE(_ value: Int16) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }

        // RIFF header
        data.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
        appendUInt32LE(UInt32(riffChunkSize))
        data.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"

        // fmt chunk
        data.append(contentsOf: [0x66, 0x6D, 0x74, 0x20]) // "fmt "
        appendUInt32LE(16) // PCM fmt chunk size
        appendUInt16LE(1)  // PCM format tag
        appendUInt16LE(UInt16(channels))
        appendUInt32LE(UInt32(sampleRate))
        appendUInt32LE(UInt32(sampleRate * bytesPerFrame))
        appendUInt16LE(UInt16(bytesPerFrame))
        appendUInt16LE(UInt16(bitsPerSample))

        // data chunk
        data.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
        appendUInt32LE(UInt32(dataByteCount))

        let angular = (2.0 * Double.pi * frequencyHz) / Double(sampleRate)
        let scale = amplitude * Double(Int16.max)
        for frame in 0 ..< frameCount {
            let sampleValue = Int16(max(Double(Int16.min), min(Double(Int16.max), sin(angular * Double(frame)) * scale)))
            appendInt16LE(sampleValue)
            appendInt16LE(sampleValue)
        }

        return data
    }

    static func writeTempWAVFile(
        in directory: URL,
        name: String,
        durationSeconds: Double,
        sampleRate: Int = 48_000,
        frequencyHz: Double = 440.0
    ) throws -> URL {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent(name)
        let bytes = makeStereoWAVData(
            durationSeconds: durationSeconds,
            sampleRate: sampleRate,
            frequencyHz: frequencyHz
        )
        try bytes.write(to: url, options: .atomic)
        return url
    }
}

// MARK: - Mock Progressive URLProtocol (Swift 6 Safe)

private struct MockProgressiveRouteConfig: Sendable {
    let payload: Data
    let chunkSize: Int
    let contentType: String
    let acceptRanges: Bool
    let audioVariantHeader: String?
    let cacheStatusHeader: String?
    let pauseAfterBytes: Int?
    let statusCode: Int

    init(
        payload: Data,
        chunkSize: Int = 16 * 1024,
        contentType: String = "audio/wav",
        acceptRanges: Bool = true,
        audioVariantHeader: String? = "original",
        cacheStatusHeader: String? = "hit",
        pauseAfterBytes: Int? = nil,
        statusCode: Int = 200
    ) {
        self.payload = payload
        self.chunkSize = chunkSize
        self.contentType = contentType
        self.acceptRanges = acceptRanges
        self.audioVariantHeader = audioVariantHeader
        self.cacheStatusHeader = cacheStatusHeader
        self.pauseAfterBytes = pauseAfterBytes
        self.statusCode = statusCode
    }
}

private struct RecordedProgressiveHTTPRequest: Equatable, Sendable {
    let url: URL
    let method: String
    let authorizationHeader: String?
    let acceptEncodingHeader: String?
    let rangeHeader: String?
}

private final class MockProgressiveURLProtocolStore: @unchecked Sendable {
    static let shared = MockProgressiveURLProtocolStore()

    private let lock = NSLock()
    private var routes: [String: MockProgressiveRouteConfig] = [:]
    private var requests: [RecordedProgressiveHTTPRequest] = []

    func reset() {
        lock.lock()
        routes.removeAll()
        requests.removeAll()
        lock.unlock()
    }

    func register(path: String, config: MockProgressiveRouteConfig) {
        lock.lock()
        routes[path] = config
        lock.unlock()
    }

    func route(for path: String) -> MockProgressiveRouteConfig? {
        lock.lock()
        defer { lock.unlock() }
        return routes[path]
    }

    func record(_ request: RecordedProgressiveHTTPRequest) {
        lock.lock()
        requests.append(request)
        lock.unlock()
    }

    func recordedRequests() -> [RecordedProgressiveHTTPRequest] {
        lock.lock()
        defer { lock.unlock() }
        return requests
    }
}

private final class MockProgressiveURLProtocol: URLProtocol, @unchecked Sendable {
    private let cancelLock = NSLock()
    private var cancelled = false

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let url = request.url else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }

        let recorded = RecordedProgressiveHTTPRequest(
            url: url,
            method: request.httpMethod ?? "GET",
            authorizationHeader: request.value(forHTTPHeaderField: "Authorization"),
            acceptEncodingHeader: request.value(forHTTPHeaderField: "Accept-Encoding"),
            rangeHeader: request.value(forHTTPHeaderField: "Range")
        )
        MockProgressiveURLProtocolStore.shared.record(recorded)

        guard let route = MockProgressiveURLProtocolStore.shared.route(for: url.path) else {
            let response = HTTPURLResponse(
                url: url,
                statusCode: 404,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocolDidFinishLoading(self)
            return
        }

        let totalBytes = route.payload.count
        var startByte = 0
        var responseStatus = route.statusCode
        var headers: [String: String] = [
            "Content-Type": route.contentType,
        ]
        if route.acceptRanges {
            headers["Accept-Ranges"] = "bytes"
        }
        if let variant = route.audioVariantHeader {
            headers["X-Hum-Audio-Variant"] = variant
        }
        if let cacheStatus = route.cacheStatusHeader {
            headers["X-Hum-Transcode-Cache"] = cacheStatus
        }

        if let rangeHeader = recorded.rangeHeader,
           route.acceptRanges,
           rangeHeader.lowercased().hasPrefix("bytes=")
        {
            let rangeSpec = String(rangeHeader.dropFirst("bytes=".count))
            let parts = rangeSpec.split(separator: "-", omittingEmptySubsequences: false)
            if let first = parts.first, let parsedStart = Int(first), parsedStart >= 0, parsedStart < totalBytes {
                startByte = parsedStart
                responseStatus = 206
                headers["Content-Range"] = "bytes \(startByte)-\(totalBytes - 1)/\(totalBytes)"
                headers["Content-Length"] = String(totalBytes - startByte)
            }
        } else {
            headers["Content-Length"] = String(totalBytes)
        }

        let response = HTTPURLResponse(
            url: url,
            statusCode: responseStatus,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)

        guard (200 ... 299).contains(responseStatus) else {
            client?.urlProtocolDidFinishLoading(self)
            return
        }

        let slice = route.payload.subdata(in: startByte ..< totalBytes)
        let chunkSize = max(1024, route.chunkSize)
        let pauseAfter = (startByte == 0) ? route.pauseAfterBytes : nil

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            var offset = 0
            while offset < slice.count {
                if self.isCancelledFlag() {
                    return
                }
                if let pauseAfter, offset >= pauseAfter {
                    // Hold stream open until cancelled (used to test Range seek ahead of frontier).
                    while !self.isCancelledFlag() {
                        Thread.sleep(forTimeInterval: 0.01)
                    }
                    return
                }
                let end = min(slice.count, offset + chunkSize)
                let chunk = slice.subdata(in: offset ..< end)
                self.client?.urlProtocol(self, didLoad: chunk)
                offset = end
                Thread.sleep(forTimeInterval: 0.002)
            }
            if !self.isCancelledFlag() {
                self.client?.urlProtocolDidFinishLoading(self)
            }
        }
    }

    override func stopLoading() {
        cancelLock.lock()
        cancelled = true
        cancelLock.unlock()
    }

    private func isCancelledFlag() -> Bool {
        cancelLock.lock()
        defer { cancelLock.unlock() }
        return cancelled
    }
}

// MARK: - Deterministic DSP Graph Double & Clock

private final class MutableTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var uptime: TimeInterval

    init(start: TimeInterval = 500) {
        self.uptime = start
    }

    func now() -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return uptime
    }

    func advance(by delta: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        uptime += delta
    }
}

@MainActor
private final class DeterministicDSPGraphDouble: AudioDSPGraphControlling {
    let processingSampleRate: Double = 48_000
    let processingChannelCount: AVAudioChannelCount = 2
    private(set) var isEngineRunning = false
    private(set) var currentEq: EffectiveEqResult = .flat
    var onConfigurationChange: (@MainActor () -> Void)?

    private(set) var startCallCount = 0
    private(set) var rebuildCallCount = 0
    private(set) var appliedEqHistory: [EffectiveEqResult] = []
    private(set) var slotPlaying: [DSPPlayerSlot: Bool] = [.primary: false, .secondary: false]
    private var slotRenderedSeconds: [DSPPlayerSlot: Double] = [.primary: 0, .secondary: 0]
    private var slotCompletions: [DSPPlayerSlot: [(frames: Int, completion: @Sendable () -> Void)]] = [
        .primary: [],
        .secondary: [],
    ]

    func startIfNeeded() throws {
        startCallCount += 1
        isEngineRunning = true
    }

    func pauseEngine() {
        isEngineRunning = false
    }

    func play(slot: DSPPlayerSlot) {
        slotPlaying[slot] = true
    }

    func pause(slot: DSPPlayerSlot) {
        slotPlaying[slot] = false
    }

    func stop(slot: DSPPlayerSlot) {
        slotPlaying[slot] = false
        slotRenderedSeconds[slot] = 0
        slotCompletions[slot] = []
    }

    func isPlaying(slot: DSPPlayerSlot) -> Bool {
        slotPlaying[slot] == true
    }

    func scheduleBuffer(
        _ box: PCMBufferTransferBox,
        on slot: DSPPlayerSlot,
        completion: @escaping @Sendable () -> Void
    ) {
        slotCompletions[slot, default: []].append((Int(box.buffer.frameLength), completion))
    }

    func renderedSeconds(for slot: DSPPlayerSlot) -> Double? {
        slotRenderedSeconds[slot]
    }

    func applyEq(_ result: EffectiveEqResult, rampDuration _: TimeInterval) {
        currentEq = result
        appliedEqHistory.append(result)
    }

    func handleInterruptionBegan() {
        slotPlaying[.primary] = false
        slotPlaying[.secondary] = false
        isEngineRunning = false
    }

    func handleInterruptionEnded(shouldResume: Bool) throws {
        if shouldResume {
            isEngineRunning = true
        }
    }

    func rebuildAfterMediaServicesReset() {
        rebuildCallCount += 1
        isEngineRunning = false
        slotPlaying = [.primary: false, .secondary: false]
        slotRenderedSeconds = [.primary: 0, .secondary: 0]
        slotCompletions = [.primary: [], .secondary: []]
    }

    // Test simulation helpers
    func scheduledBufferCount(for slot: DSPPlayerSlot) -> Int {
        slotCompletions[slot]?.count ?? 0
    }

    func setSimulatedRenderedSeconds(_ seconds: Double, for slot: DSPPlayerSlot) {
        slotRenderedSeconds[slot] = seconds
    }

    func finishNextScheduledBuffer(on slot: DSPPlayerSlot) -> Bool {
        guard var queue = slotCompletions[slot], !queue.isEmpty else {
            return false
        }
        let item = queue.removeFirst()
        slotCompletions[slot] = queue
        let deltaSeconds = Double(item.frames) / processingSampleRate
        slotRenderedSeconds[slot] = (slotRenderedSeconds[slot] ?? 0) + deltaSeconds
        item.completion()
        return true
    }

    func simulateConfigurationChange() {
        isEngineRunning = false
        slotPlaying[.primary] = false
        slotPlaying[.secondary] = false
        onConfigurationChange?()
    }
}

// MARK: - Test Suite

@MainActor
final class AVAudioEngineBackendTests: XCTestCase {
    private var tempDir: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        MockProgressiveURLProtocolStore.shared.reset()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumAVAudioEngineTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        MockProgressiveURLProtocolStore.shared.reset()
        ProgressiveAudioStreamReader.purgeAllTemporarySpoolFiles()
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        try super.tearDownWithError()
    }

    private func makeMockSessionConfiguration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockProgressiveURLProtocol.self]
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpShouldSetCookies = false
        return config
    }

    // MARK: - 1. Real HumAudioDSPGraph Offline Manual-Rendering Tests

    func testRealHumAudioDSPGraphFiveBandEQGlobalGainSafetyLimiterAndMediaResetRecovery() throws {
        let graph = try HumAudioDSPGraph(offlineSampleRate: 48_000, offlineChannelCount: 2, maxFrameCount: 4096)

        // Verify exact 5-band topology on AVAudioUnitEQ.
        let initialBands = graph.eqBandSnapshots()
        XCTAssertEqual(initialBands.count, 5)
        XCTAssertEqual(initialBands.map(\.frequencyHz), [60, 230, 910, 3600, 14000])
        XCTAssertEqual(initialBands.map(\.filterType), [.lowshelf, .peaking, .peaking, .peaking, .highshelf])
        XCTAssertEqual(Double(initialBands[1].bandwidthOctaves), 1.2701, accuracy: 0.02)
        XCTAssertEqual(Double(initialBands[2].bandwidthOctaves), 1.2701, accuracy: 0.02)
        XCTAssertEqual(Double(initialBands[3].bandwidthOctaves), 1.2701, accuracy: 0.02)

        // Verify -0.3 dBFS safety peak limiter configuration on kAudioUnitSubType_DynamicsProcessor.
        let limiter = graph.limiterSnapshot()
        XCTAssertEqual(limiter.thresholdDb, -0.3, accuracy: 0.05)
        XCTAssertEqual(limiter.headRoomDb, 0.1, accuracy: 0.05)
        XCTAssertEqual(limiter.attackTimeSeconds, 0.001, accuracy: 0.0005)
        XCTAssertEqual(limiter.releaseTimeSeconds, 0.05, accuracy: 0.005)
        XCTAssertEqual(limiter.overallGainDb, 0.0, accuracy: 0.05)

        // Apply custom EQ + -11 LUFS loudness normalization preamp.
        let eqResult = EffectiveEqCalculator.computeEffectiveEq(
            profile: EqSettings(
                bands: EqBands(hz60: 2.5, hz230: -2.0, hz910: 1.5, hz3600: 2.4, hz14000: 1.5),
                preampDb: -2.0
            ),
            analysis: TrackAudioAnalysisEqInput(
                integratedLufs: -15.0,
                recommendedPreampDb: 4.0,
                autoEqBands: .flat
            ),
            eqEnabled: true,
            autoEqEnabled: false,
            loudnessNormalizationEnabled: true
        )
        graph.applyEq(eqResult, rampDuration: 0)

        let updatedBands = graph.eqBandSnapshots()
        XCTAssertEqual(updatedBands[0].gainDb, 2.5, accuracy: 0.01)
        XCTAssertEqual(updatedBands[1].gainDb, -2.0, accuracy: 0.01)
        XCTAssertEqual(updatedBands[2].gainDb, 1.5, accuracy: 0.01)
        XCTAssertEqual(updatedBands[3].gainDb, 2.4, accuracy: 0.01)
        XCTAssertEqual(updatedBands[4].gainDb, 1.5, accuracy: 0.01)
        // -2.0 profile preamp + +4.0 loudness preamp = +2.0 dB globalGain
        XCTAssertEqual(graph.currentGlobalGainDb, 2.0, accuracy: 0.01)
        XCTAssertFalse(graph.isEqBypassed)

        // Render real audio through AVAudioPlayerNode -> inputMixer -> AVAudioUnitEQ -> DynamicsProcessor -> output.
        try graph.startIfNeeded()
        XCTAssertTrue(graph.isEngineRunning)

        let format = graph.processingFormat
        let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024))
        pcm.frameLength = 1024
        if let left = pcm.floatChannelData?[0], let right = pcm.floatChannelData?[1] {
            for i in 0 ..< 1024 {
                let sample = Float(sin(2.0 * Double.pi * 440.0 * Double(i) / 48_000.0) * 0.5)
                left[i] = sample
                right[i] = sample
            }
        }
        graph.scheduleBuffer(PCMBufferTransferBox(pcm), on: .primary) {}
        graph.play(slot: .primary)

        let rendered = try graph.renderOffline(frameCount: 1024)
        XCTAssertEqual(rendered.status, .success)
        XCTAssertEqual(rendered.buffer.frameLength, 1024)
        if let outL = rendered.buffer.floatChannelData?[0] {
            var peak: Float = 0
            for i in 0 ..< Int(rendered.buffer.frameLength) {
                peak = max(peak, abs(outL[i]))
            }
            XCTAssertGreaterThan(peak, 0.05, "Expected audible signal rendered through DSP graph")
        }

        // Bypass zeroes EQ and globalGain cleanly.
        graph.applyEq(.bypassed, rampDuration: 0)
        XCTAssertTrue(graph.isEqBypassed)
        XCTAssertEqual(graph.currentGlobalGainDb, 0.0, accuracy: 0.01)

        // Re-apply EQ and verify rebuildAfterMediaServicesReset() preserves EQ & limiter configuration.
        graph.applyEq(eqResult, rampDuration: 0)
        graph.rebuildAfterMediaServicesReset()
        XCTAssertEqual(graph.currentGlobalGainDb, 2.0, accuracy: 0.01)
        XCTAssertEqual(graph.limiterSnapshot().thresholdDb, -0.3, accuracy: 0.05)
        XCTAssertEqual(graph.eqBandSnapshots()[0].gainDb, 2.5, accuracy: 0.01)
    }

    // MARK: - 2. Progressive Single-GET Stream Start, Spool Backup Exclusion & Cleanup

    func testProgressiveSingleGetStreamStartsOnFirstChunkExcludesSpoolFromBackupAndCleansUp() async throws {
        let wavBytes = SyntheticWAVFixture.makeStereoWAVData(durationSeconds: 0.6, sampleRate: 48_000)
        let streamPath = "/api/tracks/trk-prog-1/stream"
        MockProgressiveURLProtocolStore.shared.register(
            path: streamPath,
            config: MockProgressiveRouteConfig(
                payload: wavBytes,
                chunkSize: 8 * 1024,
                contentType: "audio/wav",
                acceptRanges: true,
                audioVariantHeader: "original",
                cacheStatusHeader: "hit"
            )
        )

        let streamURL = URL(string: "https://gavins-pc.tail892ada.ts.net:4173\(streamPath)?quality=high&ios=1&mode=progressive")!
        let descriptor = QueuePlayerItemDescriptor(
            trackId: "trk-prog-1",
            source: .remoteStream(
                url: streamURL,
                headers: ["Authorization": "Bearer secret-prog-token"],
                effectiveQuality: .high,
                variant: .original
            ),
            expectedDurationSeconds: 0.6
        )

        let dsp = DeterministicDSPGraphDouble()
        let clock = MutableTestClock(start: 2_000)
        let backend = AVAudioEngineBackend(
            dspGraph: dsp,
            monotonicNow: { clock.now() },
            streamSessionConfiguration: makeMockSessionConfiguration(),
            initialPrimeSeconds: 0.05
        )

        var statuses: [QueuePlayerStatus] = []
        backend.onEvent = { event in
            if case let .statusChanged(status) = event {
                statuses.append(status)
            }
        }

        backend.loadAndPlay(descriptor, startAtSeconds: nil, autoPlay: true)
        XCTAssertEqual(statuses.first, .loading)

        // Wait for first chunks to prime & enter `.playing`.
        let enteredPlaying = await waitUntil(timeoutSeconds: 2.0) {
            backend.isPlaying && dsp.scheduledBufferCount(for: .primary) > 0
        }
        XCTAssertTrue(enteredPlaying, "Backend should begin playing as soon as first progressive chunks decode")
        XCTAssertTrue(statuses.contains(.playing))
        XCTAssertTrue(dsp.isEngineRunning)
        XCTAssertTrue(dsp.isPlaying(slot: .primary))

        // Verify SINGLE authenticated GET request with Accept-Encoding: identity and ?mode=progressive.
        let requests = MockProgressiveURLProtocolStore.shared.recordedRequests()
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests.first?.method, "GET")
        XCTAssertEqual(requests.first?.authorizationHeader, "Bearer secret-prog-token")
        XCTAssertEqual(requests.first?.acceptEncodingHeader, "identity")
        XCTAssertNil(requests.first?.rangeHeader)
        XCTAssertTrue(requests.first?.url.absoluteString.contains("mode=progressive") == true)

        // Verify temp spool file exists and is excluded from iCloud backup.
        let metrics = try XCTUnwrap(backend.activeReaderMetricsSnapshot())
        let spoolURL = try XCTUnwrap(metrics.spoolFileURL)
        XCTAssertTrue(FileManager.default.fileExists(atPath: spoolURL.path))
        let resourceValues = try spoolURL.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(resourceValues.isExcludedFromBackup, true)

        // Wait for spool download to finish, then verify local seek performs 0 additional HTTP requests!
        let fullySpooled = await waitUntil(timeoutSeconds: 2.0) {
            (backend.activeReaderMetricsSnapshot()?.spooledByteCount ?? 0) >= Int64(wavBytes.count)
        }
        XCTAssertTrue(fullySpooled)

        backend.seek(toSeconds: 0.25)
        let soughtReady = await waitUntil(timeoutSeconds: 2.0) {
            (backend.activeReaderMetricsSnapshot()?.localSeekCount ?? 0) == 1 && backend.isPlaying
        }
        XCTAssertTrue(soughtReady)
        XCTAssertEqual(MockProgressiveURLProtocolStore.shared.recordedRequests().count, 1, "Local spool seek must issue 0 HTTP requests")
        XCTAssertEqual(backend.currentTimeSeconds, 0.25, accuracy: 0.02)

        // stopAndClear() must delete the temporary spool file cleanly.
        backend.stopAndClear()
        let cleaned = await waitUntil(timeoutSeconds: 1.0) {
            !FileManager.default.fileExists(atPath: spoolURL.path)
        }
        XCTAssertTrue(cleaned, "Spool temp file must be deleted on stopAndClear()")
    }

    // MARK: - 3. Range Seek Ahead of Frontier

    func testRemoteSeekAheadOfFrontierIssuesSingleAuthenticatedRangeRequest() async throws {
        // 3.0s WAV = ~576 KB (> 256 KiB frontierWaitThresholdBytes).
        let wavBytes = SyntheticWAVFixture.makeStereoWAVData(durationSeconds: 3.0, sampleRate: 48_000)
        let streamPath = "/api/tracks/trk-range-1/stream"
        MockProgressiveURLProtocolStore.shared.register(
            path: streamPath,
            config: MockProgressiveRouteConfig(
                payload: wavBytes,
                chunkSize: 16 * 1024,
                contentType: "audio/wav",
                acceptRanges: true,
                audioVariantHeader: "original",
                cacheStatusHeader: "hit",
                pauseAfterBytes: 64 * 1024 // Hold open at 64 KiB so seeking to 2.2s (~422 KiB) is well ahead of frontier
            )
        )

        let streamURL = URL(string: "https://gavins-pc.tail892ada.ts.net:4173\(streamPath)?quality=high&ios=1&mode=progressive")!
        let descriptor = QueuePlayerItemDescriptor(
            trackId: "trk-range-1",
            source: .remoteStream(
                url: streamURL,
                headers: ["Authorization": "Bearer range-token"],
                effectiveQuality: .high,
                variant: .original
            ),
            expectedDurationSeconds: 3.0
        )

        let dsp = DeterministicDSPGraphDouble()
        let backend = AVAudioEngineBackend(
            dspGraph: dsp,
            streamSessionConfiguration: makeMockSessionConfiguration(),
            initialPrimeSeconds: 0.05
        )

        backend.loadAndPlay(descriptor, startAtSeconds: nil, autoPlay: true)
        let initialReady = await waitUntil(timeoutSeconds: 2.0) {
            backend.isPlaying && (backend.activeReaderMetricsSnapshot()?.spooledByteCount ?? 0) >= 64 * 1024
        }
        XCTAssertTrue(initialReady)

        // Seek to 2.2s (~422 KiB, > 256 KiB ahead of 64 KiB frontier) -> triggers ONE clean Range GET.
        backend.seek(toSeconds: 2.2)
        let rangeIssued = await waitUntil(timeoutSeconds: 2.0) {
            MockProgressiveURLProtocolStore.shared.recordedRequests().count == 2 &&
                (backend.activeReaderMetricsSnapshot()?.rangeSeekCount ?? 0) == 1
        }
        XCTAssertTrue(rangeIssued)

        let allRequests = MockProgressiveURLProtocolStore.shared.recordedRequests()
        XCTAssertEqual(allRequests.count, 2)
        XCTAssertNil(allRequests[0].rangeHeader)
        XCTAssertTrue(allRequests[1].rangeHeader?.hasPrefix("bytes=") == true)
        XCTAssertEqual(allRequests[1].authorizationHeader, "Bearer range-token")
        XCTAssertEqual(allRequests[1].acceptEncodingHeader, "identity")

        backend.stopAndClear()
    }

    // MARK: - 4. Local File Playback, Monotonic Playhead Anchor, Pause Freeze & Seek

    func testLocalFilePlaybackMonotonicAnchorAdvancePauseFreezeAndSeek() async throws {
        let localURL = try SyntheticWAVFixture.writeTempWAVFile(
            in: tempDir,
            name: "offline-track.wav",
            durationSeconds: 1.2,
            sampleRate: 48_000
        )
        let descriptor = QueuePlayerItemDescriptor(
            trackId: "trk-local-1",
            source: .localFile(url: localURL, variant: .original),
            expectedDurationSeconds: 1.2
        )

        let dsp = DeterministicDSPGraphDouble()
        let clock = MutableTestClock(start: 3_000)
        let backend = AVAudioEngineBackend(
            dspGraph: dsp,
            monotonicNow: { clock.now() },
            initialPrimeSeconds: 0.05
        )

        var timeUpdates: [(Double, PlaybackTimeAnchor)] = []
        backend.onEvent = { event in
            if case let .timeUpdated(currentTime, _, _, anchor) = event {
                timeUpdates.append((currentTime, anchor))
            }
        }

        backend.loadAndPlay(descriptor, startAtSeconds: nil, autoPlay: true)
        let playing = await waitUntil(timeoutSeconds: 2.0) {
            backend.isPlaying && dsp.scheduledBufferCount(for: .primary) > 0
        }
        XCTAssertTrue(playing)
        XCTAssertTrue(backend.playbackAnchor.isPlaying)
        XCTAssertEqual(backend.durationSeconds, 1.2, accuracy: 0.02)

        // Advance simulated node render time and verify monotonic 10Hz anchor updates.
        dsp.setSimulatedRenderedSeconds(0.25, for: .primary)
        clock.advance(by: 0.25)
        backend.pollTimeTickForTesting()
        XCTAssertEqual(backend.currentTimeSeconds, 0.25, accuracy: 0.001)
        XCTAssertEqual(backend.playbackAnchor.anchorMediaSeconds, 0.25, accuracy: 0.001)
        XCTAssertTrue(backend.playbackAnchor.isPlaying)

        // Interpolated time advances smoothly between 10Hz ticks.
        clock.advance(by: 0.05)
        XCTAssertEqual(backend.playbackAnchor.interpolatedSeconds(atUptime: clock.now()), 0.30, accuracy: 0.001)

        // Pause freezes anchor immediately even as monotonic clock advances.
        backend.pause()
        XCTAssertFalse(backend.isPlaying)
        XCTAssertFalse(backend.playbackAnchor.isPlaying)
        let frozenTime = backend.playbackAnchor.interpolatedSeconds(atUptime: clock.now())
        clock.advance(by: 10.0)
        XCTAssertEqual(backend.playbackAnchor.interpolatedSeconds(atUptime: clock.now()), frozenTime, accuracy: 0.001)

        // Seek while paused updates anchor cleanly and resumes from the sought offset.
        backend.seek(toSeconds: 0.6)
        XCTAssertEqual(backend.currentTimeSeconds, 0.6, accuracy: 0.001)
        XCTAssertEqual(backend.playbackAnchor.anchorMediaSeconds, 0.6, accuracy: 0.001)

        let seekDecoded = await waitUntil(timeoutSeconds: 2.0) {
            (backend.activeReaderMetricsSnapshot()?.localSeekCount ?? 0) == 1
        }
        XCTAssertTrue(seekDecoded)

        backend.play()
        let resumed = await waitUntil(timeoutSeconds: 2.0) { backend.isPlaying }
        XCTAssertTrue(resumed)
        dsp.setSimulatedRenderedSeconds(0.15, for: .primary)
        backend.pollTimeTickForTesting()
        XCTAssertEqual(backend.currentTimeSeconds, 0.75, accuracy: 0.001)

        XCTAssertGreaterThanOrEqual(timeUpdates.count, 3)
        backend.stopAndClear()
    }

    // MARK: - 5. Gapless Next-Item Handoff (Single itemDidPlayToEnd + Single currentItemChanged)

    func testGaplessNextItemHandoffFiresItemDidPlayToEndAndCurrentItemChangedOnce() async throws {
        let trackAURL = try SyntheticWAVFixture.writeTempWAVFile(
            in: tempDir,
            name: "track-a.wav",
            durationSeconds: 0.15,
            sampleRate: 48_000,
            frequencyHz: 440
        )
        let trackBURL = try SyntheticWAVFixture.writeTempWAVFile(
            in: tempDir,
            name: "track-b.wav",
            durationSeconds: 0.4,
            sampleRate: 48_000,
            frequencyHz: 660
        )

        let descA = QueuePlayerItemDescriptor(
            trackId: "trk-a",
            source: .localFile(url: trackAURL, variant: .original),
            expectedDurationSeconds: 0.15
        )
        let descB = QueuePlayerItemDescriptor(
            trackId: "trk-b",
            source: .localFile(url: trackBURL, variant: .original),
            expectedDurationSeconds: 0.4
        )

        let dsp = DeterministicDSPGraphDouble()
        let backend = AVAudioEngineBackend(
            dspGraph: dsp,
            initialPrimeSeconds: 0.04
        )

        var endedDescriptors: [QueuePlayerItemDescriptor] = []
        var changedDescriptors: [QueuePlayerItemDescriptor?] = []
        backend.onEvent = { event in
            switch event {
            case let .itemDidPlayToEnd(descriptor, _):
                endedDescriptors.append(descriptor)
            case let .currentItemChanged(descriptor):
                changedDescriptors.append(descriptor)
            default:
                break
            }
        }

        backend.loadAndPlay(descA, startAtSeconds: nil, autoPlay: true)
        let aPlaying = await waitUntil(timeoutSeconds: 2.0) {
            backend.isPlaying && dsp.scheduledBufferCount(for: .primary) > 0
        }
        XCTAssertTrue(aPlaying)
        XCTAssertEqual(backend.activeSlot, .primary)

        // Pre-buffer Track B onto standby `.secondary` slot.
        backend.setPrebufferedNext(descB)
        let bPrimed = await waitUntil(timeoutSeconds: 2.0) {
            dsp.scheduledBufferCount(for: .secondary) > 0
        }
        XCTAssertTrue(bPrimed, "Standby slot should pre-schedule Track B buffers before Track A finishes")

        // Drain all buffers of Track A to trigger natural end-of-track gapless promotion.
        var safety = 0
        while backend.currentDescriptor?.id == descA.id && safety < 50 {
            safety += 1
            _ = dsp.finishNextScheduledBuffer(on: .primary)
            try await Task.sleep(for: .milliseconds(15))
        }

        XCTAssertEqual(endedDescriptors.count, 1)
        XCTAssertEqual(endedDescriptors.first?.id, descA.id)
        XCTAssertEqual(changedDescriptors.count, 1)
        XCTAssertEqual(changedDescriptors.first??.id, descB.id)
        XCTAssertEqual(backend.currentDescriptor?.id, descB.id)
        XCTAssertEqual(backend.activeSlot, .secondary)
        XCTAssertTrue(backend.isPlaying)
        XCTAssertTrue(dsp.isPlaying(slot: .secondary))

        backend.stopAndClear()
    }

    // MARK: - 6. Fail-Closed FamilyMode & X-Hum-Audio-Variant Guard

    func testFailClosedFamilyModeBlocksExplicitTracksBeforeAnyNetworkRequest() async throws {
        let dsp = DeterministicDSPGraphDouble()
        let backend = AVAudioEngineBackend(
            dspGraph: dsp,
            streamSessionConfiguration: makeMockSessionConfiguration(),
            initialPrimeSeconds: 0.05
        )

        var failedEvents: [(QueuePlayerItemDescriptor, String)] = []
        backend.onEvent = { event in
            if case let .itemFailed(descriptor, message) = event {
                failedEvents.append((descriptor, message))
            }
        }

        let blocked = QueuePlayerItemDescriptor(
            trackId: "trk-explicit-raw",
            source: .blockedExplicitInFamilyMode(trackId: "trk-explicit-raw"),
            expectedDurationSeconds: 180
        )

        backend.loadAndPlay(blocked, startAtSeconds: nil, autoPlay: true)
        backend.setPrebufferedNext(blocked)
        try await Task.sleep(for: .milliseconds(30))

        XCTAssertEqual(failedEvents.count, 1)
        XCTAssertEqual(failedEvents.first?.0.trackId, "trk-explicit-raw")
        XCTAssertEqual(
            MockProgressiveURLProtocolStore.shared.recordedRequests().count,
            0,
            "Fail-closed FamilyMode must issue ZERO network requests"
        )
        XCTAssertFalse(backend.isPlaying)

        // Also verify X-Hum-Audio-Variant mismatch on a `.clean` request fails closed immediately.
        let wavBytes = SyntheticWAVFixture.makeStereoWAVData(durationSeconds: 0.3, sampleRate: 48_000)
        let mismatchPath = "/api/tracks/trk-mismatch/stream"
        MockProgressiveURLProtocolStore.shared.register(
            path: mismatchPath,
            config: MockProgressiveRouteConfig(
                payload: wavBytes,
                contentType: "audio/wav",
                audioVariantHeader: "original" // Mismatches requested `.clean`!
            )
        )
        let cleanDescriptor = QueuePlayerItemDescriptor(
            trackId: "trk-mismatch",
            source: .remoteStream(
                url: URL(string: "https://gavins-pc.tail892ada.ts.net:4173\(mismatchPath)?variant=clean&mode=progressive")!,
                headers: ["Authorization": "Bearer clean-tok"],
                effectiveQuality: .high,
                variant: .clean
            ),
            expectedDurationSeconds: 0.3
        )

        backend.loadAndPlay(cleanDescriptor, startAtSeconds: nil, autoPlay: true)
        let rejected = await waitUntil(timeoutSeconds: 2.0) {
            failedEvents.contains(where: { $0.0.trackId == "trk-mismatch" })
        }
        XCTAssertTrue(rejected, "Server returning X-Hum-Audio-Variant: original for .clean request must fail closed")
        XCTAssertFalse(backend.isPlaying)
        XCTAssertEqual(dsp.scheduledBufferCount(for: .primary), 0)

        // Missing X-Hum-Audio-Variant header on a `.clean` request must ALSO fail closed (never fail-open).
        let missingHeaderPath = "/api/tracks/trk-missing-variant/stream"
        MockProgressiveURLProtocolStore.shared.register(
            path: missingHeaderPath,
            config: MockProgressiveRouteConfig(
                payload: wavBytes,
                contentType: "audio/wav",
                audioVariantHeader: nil
            )
        )
        let missingHeaderDescriptor = QueuePlayerItemDescriptor(
            trackId: "trk-missing-variant",
            source: .remoteStream(
                url: URL(string: "https://gavins-pc.tail892ada.ts.net:4173\(missingHeaderPath)?variant=clean&mode=progressive")!,
                headers: ["Authorization": "Bearer clean-tok"],
                effectiveQuality: .high,
                variant: .clean
            ),
            expectedDurationSeconds: 0.3
        )

        backend.loadAndPlay(missingHeaderDescriptor, startAtSeconds: nil, autoPlay: true)
        let rejectedMissingHeader = await waitUntil(timeoutSeconds: 2.0) {
            failedEvents.contains(where: { $0.0.trackId == "trk-missing-variant" })
        }
        XCTAssertTrue(rejectedMissingHeader, "Missing X-Hum-Audio-Variant header on .clean request must fail closed")
        XCTAssertFalse(backend.isPlaying)
        XCTAssertEqual(dsp.scheduledBufferCount(for: .primary), 0)
    }

    // MARK: - 7. DSP Configuration Change, Interruption & Media Services Reset Recovery

    func testDSPConfigurationChangeRestartsEngineAndPreservesPlayhead() async throws {
        let localURL = try SyntheticWAVFixture.writeTempWAVFile(
            in: tempDir,
            name: "route-switch.wav",
            durationSeconds: 1.5,
            sampleRate: 48_000
        )
        let descriptor = QueuePlayerItemDescriptor(
            trackId: "trk-route",
            source: .localFile(url: localURL, variant: .original),
            expectedDurationSeconds: 1.5
        )

        let dsp = DeterministicDSPGraphDouble()
        let backend = AVAudioEngineBackend(dspGraph: dsp, initialPrimeSeconds: 0.05)

        backend.loadAndPlay(descriptor, startAtSeconds: nil, autoPlay: true)
        let started = await waitUntil(timeoutSeconds: 2.0) { backend.isPlaying }
        XCTAssertTrue(started)

        dsp.setSimulatedRenderedSeconds(0.4, for: .primary)
        backend.pollTimeTickForTesting()
        XCTAssertEqual(backend.currentTimeSeconds, 0.4, accuracy: 0.01)

        // Simulate AirPods <-> CarPlay AVAudioEngineConfigurationChange.
        let startsBefore = dsp.startCallCount
        dsp.simulateConfigurationChange()

        let recovered = await waitUntil(timeoutSeconds: 2.0) {
            backend.isPlaying && dsp.startCallCount > startsBefore
        }
        XCTAssertTrue(recovered)
        XCTAssertGreaterThanOrEqual(backend.currentTimeSeconds, 0.39)

        // Simulate AVAudioSession interruption begin -> end(shouldResume: true).
        backend.handleAudioSessionInterruption(.began(wasSuspended: false))
        XCTAssertFalse(backend.isPlaying)
        backend.handleAudioSessionInterruption(.ended(shouldResume: true))
        XCTAssertTrue(backend.isPlaying)

        // Simulate mediaServicesWereReset -> rebuilds DSP graph cleanly and preserves EQ.
        let rebuildsBefore = dsp.rebuildCallCount
        backend.handleMediaServicesReset()
        XCTAssertEqual(dsp.rebuildCallCount, rebuildsBefore + 1)
        XCTAssertFalse(backend.isPlaying)

        backend.stopAndClear()
    }

    // MARK: - 8. Reader Close + Immediate Deallocation & Unspooled Backpressure

    func testReaderCloseAndImmediateDeallocationCleansUpTempSpoolWithoutLeaking() async throws {
        let wavBytes = SyntheticWAVFixture.makeStereoWAVData(durationSeconds: 1.5, sampleRate: 48_000)
        let streamPath = "/api/tracks/trk-dealloc/stream"
        MockProgressiveURLProtocolStore.shared.register(
            path: streamPath,
            config: MockProgressiveRouteConfig(
                payload: wavBytes,
                chunkSize: 16 * 1024,
                contentType: "audio/wav",
                acceptRanges: true,
                audioVariantHeader: "original",
                pauseAfterBytes: 32 * 1024
            )
        )

        let streamURL = URL(string: "https://gavins-pc.tail892ada.ts.net:4173\(streamPath)?quality=high&ios=1&mode=progressive")!
        let callbacks = ProgressiveStreamCallbacks(
            onReadyToPlay: { _ in },
            onBuffersAvailable: {},
            onDurationResolved: { _ in },
            onEOF: {},
            onFailure: { _ in }
        )

        var reader: ProgressiveAudioStreamReader? = ProgressiveAudioStreamReader(
            source: .remoteStream(
                url: streamURL,
                headers: ["Authorization": "Bearer dealloc-tok"],
                effectiveQuality: .high,
                variant: .original
            ),
            expectedDurationSeconds: 1.5,
            initialPrimeSeconds: 0.05,
            sessionConfiguration: makeMockSessionConfiguration(),
            callbacks: callbacks
        )
        reader?.start()

        let ready = await waitUntil(timeoutSeconds: 2.0) {
            (reader?.metricsSnapshot().spooledByteCount ?? 0) >= 16 * 1024
        }
        XCTAssertTrue(ready)
        let unwrappedSpoolURL = try XCTUnwrap(reader?.metricsSnapshot().spoolFileURL)
        XCTAssertTrue(FileManager.default.fileExists(atPath: unwrappedSpoolURL.path))

        // Close and immediately drop the last reference on MainActor: teardown must still run on decodeQueue.
        reader?.close()
        reader = nil

        let deleted = await waitUntil(timeoutSeconds: 2.0) {
            !FileManager.default.fileExists(atPath: unwrappedSpoolURL.path)
        }
        XCTAssertTrue(deleted, "Temp spool file must be removed even when reader is deallocated immediately after close()")
    }

    func testUnspooledLiveQueueAppliesBackpressureUnderTightMemoryCap() async throws {
        // 3.0s WAV (~576 KiB) with a 64 KiB spool cap + 64 KiB live queue cap forces unspooled backpressure.
        let wavBytes = SyntheticWAVFixture.makeStereoWAVData(durationSeconds: 3.0, sampleRate: 48_000)
        let streamPath = "/api/tracks/trk-backpressure/stream"
        MockProgressiveURLProtocolStore.shared.register(
            path: streamPath,
            config: MockProgressiveRouteConfig(
                payload: wavBytes,
                chunkSize: 16 * 1024,
                contentType: "audio/wav",
                acceptRanges: true,
                audioVariantHeader: "original"
            )
        )

        let streamURL = URL(string: "https://gavins-pc.tail892ada.ts.net:4173\(streamPath)?quality=high&ios=1&mode=progressive")!
        let callbacks = ProgressiveStreamCallbacks(
            onReadyToPlay: { _ in },
            onBuffersAvailable: {},
            onDurationResolved: { _ in },
            onEOF: {},
            onFailure: { _ in }
        )

        let reader = ProgressiveAudioStreamReader(
            source: .remoteStream(
                url: streamURL,
                headers: ["Authorization": "Bearer bp-tok"],
                effectiveQuality: .high,
                variant: .original
            ),
            expectedDurationSeconds: 3.0,
            initialPrimeSeconds: 0.05,
            highWaterSeconds: 0.5,
            maxSpoolBytes: 64 * 1024,
            maxLiveUnspooledBytes: 64 * 1024,
            sessionConfiguration: makeMockSessionConfiguration(),
            callbacks: callbacks
        )
        reader.start()

        let primed = await waitUntil(timeoutSeconds: 2.0) {
            reader.isReadyToPlay
        }
        XCTAssertTrue(primed)

        // Drain all buffers to confirm backpressure resumes cleanly and reaches EOF without deadlocking.
        var drainedBuffers = 0
        let reachedEOF = await waitUntil(timeoutSeconds: 3.0) {
            while reader.dequeuePCMBuffer() != nil {
                drainedBuffers += 1
            }
            return reader.hasDrainedToEOF
        }
        XCTAssertTrue(reachedEOF, "Backpressured unspooled reader must resume and drain cleanly to EOF")
        XCTAssertGreaterThan(drainedBuffers, 0)
        reader.close()
    }

    // MARK: - Async Wait Helper

    private func waitUntil(
        timeoutSeconds: TimeInterval,
        condition: @MainActor () -> Bool
    ) async -> Bool {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            if condition() {
                return true
            }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return condition()
    }
}
