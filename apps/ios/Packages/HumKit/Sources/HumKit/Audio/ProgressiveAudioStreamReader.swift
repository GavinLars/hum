import AudioToolbox
import AVFoundation
import Foundation

/// Events emitted from `ProgressiveAudioStreamReader` via `@Sendable` callbacks.
public struct ProgressiveStreamCallbacks: Sendable {
    public let onReadyToPlay: @Sendable (_ durationSeconds: Double?) -> Void
    public let onBuffersAvailable: @Sendable () -> Void
    public let onDurationResolved: @Sendable (_ durationSeconds: Double) -> Void
    public let onEOF: @Sendable () -> Void
    public let onFailure: @Sendable (_ message: String) -> Void

    public init(
        onReadyToPlay: @escaping @Sendable (_ durationSeconds: Double?) -> Void,
        onBuffersAvailable: @escaping @Sendable () -> Void,
        onDurationResolved: @escaping @Sendable (_ durationSeconds: Double) -> Void,
        onEOF: @escaping @Sendable () -> Void,
        onFailure: @escaping @Sendable (_ message: String) -> Void
    ) {
        self.onReadyToPlay = onReadyToPlay
        self.onBuffersAvailable = onBuffersAvailable
        self.onDurationResolved = onDurationResolved
        self.onEOF = onEOF
        self.onFailure = onFailure
    }
}

/// Read-only diagnostics snapshot of a `ProgressiveAudioStreamReader` instance (useful in unit tests).
public struct ProgressiveStreamMetrics: Equatable, Sendable {
    public let queuedPCMFrames: Int
    public let spooledByteCount: Int64
    public let liveUnspooledByteCount: Int
    public let localSeekCount: Int
    public let rangeSeekCount: Int
    public let networkRequestCount: Int
    public let reachedEOF: Bool
    public let spoolFileURL: URL?

    public init(
        queuedPCMFrames: Int,
        spooledByteCount: Int64,
        liveUnspooledByteCount: Int = 0,
        localSeekCount: Int,
        rangeSeekCount: Int,
        networkRequestCount: Int,
        reachedEOF: Bool,
        spoolFileURL: URL?
    ) {
        self.queuedPCMFrames = queuedPCMFrames
        self.spooledByteCount = spooledByteCount
        self.liveUnspooledByteCount = liveUnspooledByteCount
        self.localSeekCount = localSeekCount
        self.rangeSeekCount = rangeSeekCount
        self.networkRequestCount = networkRequestCount
        self.reachedEOF = reachedEOF
        self.spoolFileURL = spoolFileURL
    }
}

// MARK: - CoreAudio AudioFileStream C Callbacks

private let humAudioFileStreamPropertyListener: AudioFileStream_PropertyListenerProc = {
    inClientData, inAudioFileStream, inPropertyID, ioFlags in
    let reader = Unmanaged<ProgressiveAudioStreamReader>.fromOpaque(inClientData).takeUnretainedValue()
    reader.handleAudioFileStreamProperty(
        streamID: inAudioFileStream,
        propertyID: inPropertyID,
        ioFlags: ioFlags
    )
}

private let humAudioFileStreamPacketsCallback: AudioFileStream_PacketsProc = {
    inClientData, inNumberBytes, inNumberPackets, inInputData, inPacketDescriptions in
    let reader = Unmanaged<ProgressiveAudioStreamReader>.fromOpaque(inClientData).takeUnretainedValue()
    reader.handleAudioFileStreamPackets(
        numberBytes: inNumberBytes,
        numberPackets: inNumberPackets,
        inputData: inInputData,
        packetDescriptions: inPacketDescriptions
    )
}

// MARK: - URLSession Delegate Bridge

private final class ProgressiveURLSessionDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    weak var owner: ProgressiveAudioStreamReader?

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let owner else {
            completionHandler(.cancel)
            return
        }
        let allow = owner.handleHTTPResponse(response, for: dataTask)
        completionHandler(allow ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        owner?.handleReceivedData(data, for: dataTask)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        owner?.handleTaskCompletion(task: task, error: error)
    }
}

// MARK: - Bounded Temp Spool File Box

private final class TempSpoolFileBox: @unchecked Sendable {
    private let lock = NSLock()
    private var fileURL: URL?
    private var writeHandle: FileHandle?
    private var readHandle: FileHandle?

    init() {}

    deinit {
        closeAndDelete()
    }

    func create(in directory: URL) throws -> URL {
        let fm = FileManager.default
        if !fm.fileExists(atPath: directory.path) {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        Self.markExcludedFromBackup(directory)

        let url = directory.appendingPathComponent("stream-\(UUID().uuidString).spool", isDirectory: false)
        fm.createFile(atPath: url.path, contents: nil)
        Self.markExcludedFromBackup(url)

        let writer = try FileHandle(forWritingTo: url)
        let reader = try FileHandle(forReadingFrom: url)

        lock.lock()
        let oldURL = fileURL
        let oldWriter = writeHandle
        let oldReader = readHandle
        fileURL = url
        writeHandle = writer
        readHandle = reader
        lock.unlock()

        try? oldWriter?.close()
        try? oldReader?.close()
        if let oldURL {
            try? fm.removeItem(at: oldURL)
        }
        return url
    }

    var currentURL: URL? {
        lock.lock()
        defer { lock.unlock() }
        return fileURL
    }

    func append(_ data: Data) -> Bool {
        lock.lock()
        let writer = writeHandle
        lock.unlock()
        guard let writer else { return false }
        do {
            try writer.seekToEnd()
            try writer.write(contentsOf: data)
            return true
        } catch {
            return false
        }
    }

    func read(atOffset offset: Int64, maxLength: Int) -> Data? {
        guard offset >= 0, maxLength > 0 else { return nil }
        lock.lock()
        let reader = readHandle
        lock.unlock()
        guard let reader else { return nil }
        do {
            try reader.seek(toOffset: UInt64(offset))
            return try reader.read(upToCount: maxLength)
        } catch {
            return nil
        }
    }

    func closeAndDelete() {
        lock.lock()
        let url = fileURL
        let writer = writeHandle
        let reader = readHandle
        fileURL = nil
        writeHandle = nil
        readHandle = nil
        lock.unlock()

        try? writer?.close()
        try? reader?.close()
        if let url {
            try? FileManager.default.removeItem(at: url)
        }
    }

    static func markExcludedFromBackup(_ url: URL) {
        var mutableURL = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutableURL.setResourceValues(values)
    }
}

// MARK: - ProgressiveAudioStreamReader

/// Unified low-latency audio stream reader feeding `AVAudioEngineBackend`:
/// - **Remote streams**: Opens ONE single authenticated `URLSession` `GET` (`Authorization: Bearer`,
///   `Accept-Encoding: identity`, `?mode=progressive` for transcoded streams), parses incrementally
///   through CoreAudio `AudioFileStream` -> `AVAudioConverter` -> bounded float32 PCM FIFO so audio
///   starts in ~100–250ms while spooling raw bytes to a bounded, iCloud-backup-excluded temp file
///   for 0-RTT local seeks (and issuing a single Range request for seeks ahead of the frontier).
/// - **Local `file://` assets**: Opens directly via `AVAudioFile` for ~10–20ms start and
///   sample-accurate instant seeking with zero network I/O.
public final class ProgressiveAudioStreamReader: @unchecked Sendable {
    public static let defaultInitialPrimeSeconds: Double = 0.15
    public static let defaultHighWaterSeconds: Double = 3.0
    public static let defaultLowWaterSeconds: Double = 1.5
    public static let defaultMaxSpoolBytes: Int64 = 64 * 1024 * 1024 // 64 MiB
    public static let defaultMaxLiveUnspooledBytes: Int = 4 * 1024 * 1024 // 4 MiB backpressure ceiling
    public static let defaultReadChunkFrames: AVAudioFrameCount = 4096
    public static let defaultSpoolReadChunkBytes: Int = 32 * 1024
    public static let frontierWaitThresholdBytes: Int64 = 256 * 1024

    public static var temporarySpoolDirectoryURL: URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("hum-progressive-stream-cache", isDirectory: true)
    }

    /// Removes all temporary progressive stream spool files (invoked on `stopAndClear()` and Sign Out).
    public static func purgeAllTemporarySpoolFiles() {
        let dir = temporarySpoolDirectoryURL
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        for url in entries {
            try? fm.removeItem(at: url)
        }
    }

    public let source: ResolvedPlaybackSource
    public let expectedDurationSeconds: Double
    public let outputSampleRate: Double
    public let outputChannelCount: AVAudioChannelCount

    private let initialPrimeFrames: Int
    private let highWaterFrames: Int
    private let lowWaterFrames: Int
    private let maxSpoolBytes: Int64
    private let maxLiveUnspooledBytes: Int
    private let spoolDirectoryURL: URL
    private let sessionConfiguration: URLSessionConfiguration
    private let callbacks: ProgressiveStreamCallbacks

    // Dedicated serial queue owning all AudioFileStream, AVAudioConverter, AVAudioFile, and spool I/O.
    private let decodeQueue = DispatchQueue(
        label: "com.hum.progressive-audio-stream.decode",
        qos: .userInitiated
    )

    // Lock protecting shared PCM FIFO, lifecycle flags, and metrics read from `@MainActor` / URLSession.
    private let stateLock = NSLock()
    private var pcmQueue: [PCMBufferTransferBox] = []
    private var queuedPCMFrames: Int = 0
    private var isClosed = false
    private var hasTornDown = false
    private var hasNotifiedReady = false
    private var hasNotifiedEOF = false
    private var downloadFinished = false
    private var localFileReachedEOF = false
    private var spooledByteCount: Int64 = 0
    private var liveUnspooledByteCountLocked: Int = 0
    private var localSeekCount: Int = 0
    private var rangeSeekCount: Int = 0
    private var networkRequestCount: Int = 0
    private var activeTaskIdentifier: Int?
    private var expectedVariantLocked: StreamAudioVariant = .original
    private var currentTaskStartsAtByteOffsetLocked: Int64 = 0
    private var hasUnreadSourceBytesLocked = false

    // Decode-queue-only state
    private let spoolBox = TempSpoolFileBox()
    private var urlSession: URLSession?
    private var urlSessionDelegate: ProgressiveURLSessionDelegate?
    private var activeDataTask: URLSessionDataTask?
    private var currentRequestGeneration: UInt64 = 0

    // Local file decode-queue state
    private var localAudioFile: AVAudioFile?
    private var localConverter: AVAudioConverter?

    // Remote AudioFileStream decode-queue state
    private var audioFileStreamID: AudioFileStreamID?
    private var activeFileTypeHint: AudioFileTypeID = 0
    private var suppressPacketsDuringHeaderReplay = false
    private var useDirectLinearPCMFromSpool = false
    private var sourceFormat: AVAudioFormat?
    private var remoteConverter: AVAudioConverter?
    private var magicCookieData: Data?
    private var streamDataOffset: Int64 = 0
    private var streamAudioDataByteCount: Int64 = 0
    private var streamAudioDataPacketCount: Int64 = 0
    private var streamBitRate: UInt32 = 0
    private var streamMaxPacketSize: UInt32 = 4096
    private var resolvedDurationSeconds: Double?
    private var supportsByteRanges = false
    private var spoolEnabled = true
    private var decodeByteCursor: Int64 = 0
    private var pendingDiscontinuity = false
    private var pendingFrontierSeekByteOffset: Int64?
    private var pendingInitialSeekSeconds: Double?
    private var liveUnspooledQueue: [Data] = []
    private var liveUnspooledBytes: Int = 0
    private var isDataTaskSuspended = false
    private var activeRemoteURL: URL?
    private var activeRemoteHeaders: [String: String] = [:]

    private var outputFormat: AVAudioFormat {
        AVAudioFormat(
            standardFormatWithSampleRate: outputSampleRate,
            channels: outputChannelCount
        )!
    }

    public init(
        source: ResolvedPlaybackSource,
        expectedDurationSeconds: Double,
        outputSampleRate: Double = HumAudioDSPGraph.defaultSampleRate,
        outputChannelCount: AVAudioChannelCount = HumAudioDSPGraph.defaultChannelCount,
        initialPrimeSeconds: Double = ProgressiveAudioStreamReader.defaultInitialPrimeSeconds,
        highWaterSeconds: Double = ProgressiveAudioStreamReader.defaultHighWaterSeconds,
        maxSpoolBytes: Int64 = ProgressiveAudioStreamReader.defaultMaxSpoolBytes,
        maxLiveUnspooledBytes: Int = ProgressiveAudioStreamReader.defaultMaxLiveUnspooledBytes,
        spoolDirectoryURL: URL = ProgressiveAudioStreamReader.temporarySpoolDirectoryURL,
        sessionConfiguration: URLSessionConfiguration? = nil,
        callbacks: ProgressiveStreamCallbacks
    ) {
        self.source = source
        self.expectedDurationSeconds = expectedDurationSeconds.isFinite ? max(0, expectedDurationSeconds) : 0
        self.outputSampleRate = outputSampleRate
        self.outputChannelCount = outputChannelCount
        self.initialPrimeFrames = max(512, Int(outputSampleRate * max(0.02, initialPrimeSeconds)))
        self.highWaterFrames = max(4096, Int(outputSampleRate * max(0.5, highWaterSeconds)))
        self.lowWaterFrames = max(2048, self.highWaterFrames / 2)
        self.maxSpoolBytes = max(64 * 1024, maxSpoolBytes)
        self.maxLiveUnspooledBytes = max(64 * 1024, maxLiveUnspooledBytes)
        self.spoolDirectoryURL = spoolDirectoryURL

        if let sessionConfiguration {
            self.sessionConfiguration = sessionConfiguration
        } else {
            let config = URLSessionConfiguration.ephemeral
            config.requestCachePolicy = .reloadIgnoringLocalCacheData
            config.urlCache = nil
            config.httpShouldSetCookies = false
            config.httpCookieAcceptPolicy = .never
            config.waitsForConnectivity = false
            config.timeoutIntervalForRequest = 30
            config.timeoutIntervalForResource = 600
            self.sessionConfiguration = config
        }
        self.callbacks = callbacks
    }

    deinit {
        closeSyncIfNeeded()
    }

    // MARK: - Public Controls

    /// Starts streaming (or opening local `AVAudioFile`) and decoding PCM frames into the bounded FIFO.
    public func start(startAtSeconds: Double? = nil) {
        decodeQueue.async { [weak self] in
            guard let self, !self.isClosedFlag() else { return }

            switch self.source {
            case let .localFile(url, _):
                self.startLocalFile(url: url, startAtSeconds: startAtSeconds)

            case let .remoteStream(url, headers, _, variant):
                self.activeRemoteURL = url
                self.activeRemoteHeaders = headers
                self.stateLock.lock()
                self.expectedVariantLocked = variant
                self.stateLock.unlock()
                if let startAtSeconds, startAtSeconds.isFinite, startAtSeconds > 0 {
                    self.pendingInitialSeekSeconds = startAtSeconds
                }
                self.startRemoteStream(url: url, headers: headers, rangeStartByte: 0)

            case .blockedExplicitInFamilyMode:
                self.failStream(message: "This track is unavailable while Family Mode is enabled.")

            case .missingAuthentication:
                self.failStream(message: "Sign in to stream tracks from your library.")
            }
        }
    }

    /// Dequeues the next decoded float32 stereo PCM buffer for scheduling on `AVAudioPlayerNode`.
    /// Automatically resumes spool/local-file decoding when queued frames dip below the low-water mark.
    public func dequeuePCMBuffer() -> PCMBufferTransferBox? {
        stateLock.lock()
        guard !pcmQueue.isEmpty else {
            let eofReady = (downloadFinished || localFileReachedEOF) && !hasNotifiedEOF && !isClosed
            if eofReady {
                hasNotifiedEOF = true
            }
            stateLock.unlock()
            if eofReady {
                callbacks.onEOF()
            }
            return nil
        }

        let box = pcmQueue.removeFirst()
        queuedPCMFrames = max(0, queuedPCMFrames - Int(box.buffer.frameLength))
        let shouldPump = queuedPCMFrames < lowWaterFrames && !isClosed
        stateLock.unlock()

        if shouldPump {
            decodeQueue.async { [weak self] in
                self?.pumpPendingDecode()
            }
        }
        return box
    }

    /// Returns `true` when the reader has delivered all decoded PCM buffers and reached end-of-stream.
    public var hasDrainedToEOF: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return pcmQueue.isEmpty && (localFileReachedEOF || (downloadFinished && !hasUnreadSourceBytesLocked))
    }

    public var isReadyToPlay: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return hasNotifiedReady
    }

    public var currentDurationSeconds: Double? {
        stateLock.lock()
        let fallback = expectedDurationSeconds > 0 ? expectedDurationSeconds : nil
        stateLock.unlock()
        // `resolvedDurationSeconds` is written on decodeQueue; capture via snapshot helper when needed.
        return fallback
    }

    public func metricsSnapshot() -> ProgressiveStreamMetrics {
        stateLock.lock()
        let frames = queuedPCMFrames
        let spooled = spooledByteCount
        let liveBytes = liveUnspooledByteCountLocked
        let localSeeks = localSeekCount
        let rangeSeeks = rangeSeekCount
        let netRequests = networkRequestCount
        let eof = hasNotifiedEOF || ((downloadFinished || localFileReachedEOF) && pcmQueue.isEmpty)
        stateLock.unlock()
        return ProgressiveStreamMetrics(
            queuedPCMFrames: frames,
            spooledByteCount: spooled,
            liveUnspooledByteCount: liveBytes,
            localSeekCount: localSeeks,
            rangeSeekCount: rangeSeeks,
            networkRequestCount: netRequests,
            reachedEOF: eof,
            spoolFileURL: spoolBox.currentURL
        )
    }

    /// Seeks cleanly to `targetSeconds`:
    /// - Local `file://`: sample-accurate instant `AVAudioFile.framePosition` seek.
    /// - Remote spooled bytes: 0-RTT instant seek inside the temp spool file.
    /// - Remote ahead of frontier: single authenticated HTTP `Range` request (or brief frontier wait).
    public func seek(toSeconds targetSeconds: Double) {
        guard targetSeconds.isFinite else { return }
        let clampedSeconds = max(0, targetSeconds)

        decodeQueue.async { [weak self] in
            guard let self, !self.isClosedFlag() else { return }
            self.performSeekOnDecodeQueue(toSeconds: clampedSeconds)
        }
    }

    /// Cancels any active network request, closes CoreAudio `AudioFileStream`, clears queued buffers,
    /// and deletes the temporary spool file immediately.
    public func close() {
        stateLock.lock()
        if isClosed {
            stateLock.unlock()
            return
        }
        isClosed = true
        pcmQueue.removeAll()
        queuedPCMFrames = 0
        activeTaskIdentifier = nil
        stateLock.unlock()

        // Retain `self` strongly until teardown finishes on `decodeQueue` so `URLSession` and
        // CoreAudio `AudioFileStreamID` are always closed on the owning serial queue without leaking.
        decodeQueue.async {
            self.tearDownOnDecodeQueue()
        }
    }

    // MARK: - Local File Streaming (`file://`)

    private func startLocalFile(url: URL, startAtSeconds: Double?) {
        guard url.isFileURL else {
            failStream(message: "Invalid offline audio file path.")
            return
        }
        do {
            let file = try AVAudioFile(forReading: url)
            localAudioFile = file
            let fileSampleRate = file.processingFormat.sampleRate
            let duration = fileSampleRate > 0 ? Double(file.length) / fileSampleRate : expectedDurationSeconds
            resolvedDurationSeconds = duration
            if duration > 0 {
                callbacks.onDurationResolved(duration)
            }

            if file.processingFormat != outputFormat {
                localConverter = AVAudioConverter(from: file.processingFormat, to: outputFormat)
            } else {
                localConverter = nil
            }

            if let startAtSeconds, startAtSeconds.isFinite, startAtSeconds > 0, fileSampleRate > 0 {
                let targetFrame = AVAudioFramePosition(startAtSeconds * fileSampleRate)
                file.framePosition = min(max(0, targetFrame), file.length)
            }

            pumpLocalFileDecode()
        } catch {
            failStream(message: "Unable to open offline audio track.")
        }
    }

    private func pumpLocalFileDecode() {
        guard !isClosedFlag(), let file = localAudioFile else { return }

        while currentQueuedFrames() < highWaterFrames && !isClosedFlag() {
            let remaining = file.length - file.framePosition
            if remaining <= 0 {
                markLocalFileEOF()
                return
            }

            let framesToRead = AVAudioFrameCount(min(Int64(Self.defaultReadChunkFrames), remaining))
            guard let readBuffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: framesToRead) else {
                failStream(message: "Could not allocate local audio read buffer.")
                return
            }

            do {
                try file.read(into: readBuffer, frameCount: framesToRead)
            } catch {
                failStream(message: "Failed reading offline audio track.")
                return
            }

            if readBuffer.frameLength == 0 {
                markLocalFileEOF()
                return
            }

            if let converter = localConverter {
                convertPCMBufferAndEnqueue(readBuffer, using: converter)
            } else {
                enqueuePCMBuffer(readBuffer)
            }
        }
    }

    private func markLocalFileEOF() {
        stateLock.lock()
        localFileReachedEOF = true
        let needsReady = !hasNotifiedReady
        if needsReady {
            hasNotifiedReady = true
        }
        let shouldFireEOF = pcmQueue.isEmpty && !hasNotifiedEOF && !isClosed
        if shouldFireEOF {
            hasNotifiedEOF = true
        }
        stateLock.unlock()

        if needsReady {
            callbacks.onReadyToPlay(resolvedDurationSeconds ?? (expectedDurationSeconds > 0 ? expectedDurationSeconds : nil))
        }
        if shouldFireEOF {
            callbacks.onEOF()
        }
    }

    // MARK: - Remote Progressive Single-GET Streaming

    private func startRemoteStream(url: URL, headers: [String: String], rangeStartByte: Int64) {
        if rangeStartByte == 0 {
            do {
                _ = try spoolBox.create(in: spoolDirectoryURL)
                spoolEnabled = true
            } catch {
                spoolEnabled = false
            }
        }

        currentRequestGeneration &+= 1

        if urlSession == nil {
            let delegate = ProgressiveURLSessionDelegate()
            delegate.owner = self
            urlSessionDelegate = delegate
            urlSession = URLSession(
                configuration: sessionConfiguration,
                delegate: delegate,
                delegateQueue: nil
            )
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        for (key, value) in headers {
            request.setValue(value, forHTTPHeaderField: key)
        }
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if rangeStartByte > 0 {
            request.setValue("bytes=\(rangeStartByte)-", forHTTPHeaderField: "Range")
        }

        guard let session = urlSession else { return }
        let task = session.dataTask(with: request)
        activeDataTask = task

        stateLock.lock()
        activeTaskIdentifier = task.taskIdentifier
        currentTaskStartsAtByteOffsetLocked = rangeStartByte
        networkRequestCount += 1
        downloadFinished = false
        hasNotifiedEOF = false
        stateLock.unlock()

        task.resume()
    }

    // MARK: - URLSession Delegate Handlers

    fileprivate func handleHTTPResponse(_ response: URLResponse, for task: URLSessionDataTask) -> Bool {
        let taskId = task.taskIdentifier
        guard let httpResponse = response as? HTTPURLResponse else {
            decodeQueue.async { [weak self] in
                guard let self, self.isActiveTaskId(taskId) else { return }
                self.failStream(message: "Received an invalid response while streaming audio.")
            }
            return false
        }

        stateLock.lock()
        let expectedRange = currentTaskStartsAtByteOffsetLocked > 0
        let expectedVariant = expectedVariantLocked
        stateLock.unlock()

        let status = httpResponse.statusCode
        let validStatus = expectedRange ? (status == 206) : (status == 200 || status == 206)

        if !validStatus {
            let message: String
            switch status {
            case 401:
                message = "Your session has expired. Please sign in again."
            case 403:
                message = "This track is unavailable with your current listening settings."
            case 404:
                message = "Audio stream could not be found on your server."
            default:
                message = "Server returned status \(status) while streaming audio."
            }
            decodeQueue.async { [weak self] in
                guard let self, self.isActiveTaskId(taskId) else { return }
                self.failStream(message: message)
            }
            return false
        }

        // Fail-closed FamilyMode variant verification: require explicit `X-Hum-Audio-Variant: clean`
        // whenever `.clean` was requested (rejecting both missing and mismatched headers).
        let headerVariant = Self.headerValue(named: "X-Hum-Audio-Variant", in: httpResponse)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        if expectedVariant == .clean,
           headerVariant != StreamAudioVariant.clean.rawValue
        {
            decodeQueue.async { [weak self] in
                guard let self, self.isActiveTaskId(taskId) else { return }
                self.failStream(message: "Clean audio version is unavailable for this track.")
            }
            return false
        }

        let contentType = Self.headerValue(named: "Content-Type", in: httpResponse)
        let acceptRanges = Self.headerValue(named: "Accept-Ranges", in: httpResponse)?.lowercased()
        let cacheStatus = Self.headerValue(named: "X-Hum-Transcode-Cache", in: httpResponse)?.lowercased()
        let contentLengthHeader = Self.headerValue(named: "Content-Length", in: httpResponse)
        let contentRangeHeader = Self.headerValue(named: "Content-Range", in: httpResponse)

        decodeQueue.async { [weak self] in
            guard let self, self.isActiveTaskId(taskId), !self.isClosedFlag() else { return }

            let isLiveStream = cacheStatus == "live-stream"
            self.supportsByteRanges = !isLiveStream && (status == 206 || acceptRanges == "bytes")

            if let totalFromRange = Self.parseTotalBytesFromContentRange(contentRangeHeader),
               totalFromRange > 0
            {
                if self.streamAudioDataByteCount == 0 {
                    self.streamAudioDataByteCount = totalFromRange
                }
            } else if let rawLen = contentLengthHeader.flatMap(Int64.init), rawLen > 0 {
                if self.streamAudioDataByteCount == 0 {
                    self.streamAudioDataByteCount = rawLen
                }
            }

            if self.audioFileStreamID == nil {
                let hint = Self.audioFileTypeHint(
                    contentType: contentType,
                    url: self.activeRemoteURL
                )
                self.openAudioFileStream(fileTypeHint: hint)
            }
        }

        return true
    }

    fileprivate func handleReceivedData(_ data: Data, for task: URLSessionDataTask) {
        guard !data.isEmpty else { return }
        let taskId = task.taskIdentifier
        decodeQueue.async { [weak self] in
            guard let self, self.isActiveTaskId(taskId), !self.isClosedFlag() else { return }
            self.ingestRemoteChunk(data)
        }
    }

    fileprivate func handleTaskCompletion(task: URLSessionTask, error: Error?) {
        let taskId = task.taskIdentifier
        let isCancelled: Bool
        let hasError: Bool
        if let error {
            let nsError = error as NSError
            isCancelled = (nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled)
            hasError = !isCancelled
        } else {
            isCancelled = false
            hasError = false
        }

        decodeQueue.async { [weak self] in
            guard let self, self.isActiveTaskId(taskId) else { return }
            if self.isClosedFlag() || isCancelled { return }

            if hasError {
                self.failStream(message: "Connection interrupted while streaming audio.")
                return
            }

            self.stateLock.lock()
            self.downloadFinished = true
            self.stateLock.unlock()

            // Pump any remaining bytes still waiting in spool or live queue.
            self.pumpPendingDecode()
            self.checkRemoteEOF()
        }
    }

    // MARK: - Spool Ingestion & AudioFileStream Pumping

    private func ingestRemoteChunk(_ data: Data) {
        if audioFileStreamID == nil {
            let hint = Self.audioFileTypeHint(contentType: nil, url: activeRemoteURL)
            openAudioFileStream(fileTypeHint: hint)
        }

        if spoolEnabled {
            let currentSpooled = currentSpooledBytes()
            if currentSpooled + Int64(data.count) <= maxSpoolBytes, spoolBox.append(data) {
                let offsetBeforeWrite = currentSpooled
                let newSpooled = currentSpooled + Int64(data.count)
                stateLock.lock()
                spooledByteCount = newSpooled
                stateLock.unlock()

                if let frontierTarget = pendingFrontierSeekByteOffset {
                    if newSpooled >= frontierTarget {
                        pendingFrontierSeekByteOffset = nil
                        decodeByteCursor = frontierTarget
                        pendingDiscontinuity = true
                        pumpPendingDecode()
                    }
                    return
                }

                // Fast path: if caught up to spool frontier and PCM FIFO has room, feed in-memory
                // chunk directly to AudioFileStream with zero disk read overhead!
                if decodeByteCursor == offsetBeforeWrite && currentQueuedFrames() < highWaterFrames {
                    decodeByteCursor = newSpooled
                    updateUnreadSourceBytesFlag()
                    parseBytesIntoAudioFileStream(data)
                } else {
                    updateUnreadSourceBytesFlag()
                }
                return
            } else {
                // Exceeded 64 MiB spool cap (e.g. very large lossless FLAC): fall back to bounded live queue.
                spoolEnabled = false
                spoolBox.closeAndDelete()
            }
        }

        liveUnspooledQueue.append(data)
        liveUnspooledBytes += data.count
        updateUnreadSourceBytesFlag()
        pumpPendingDecode()
        if !spoolEnabled && !isDataTaskSuspended && liveUnspooledBytes >= maxLiveUnspooledBytes && !isClosedFlag() {
            isDataTaskSuspended = true
            activeDataTask?.suspend()
        }
    }

    private func pumpPendingDecode() {
        guard !isClosedFlag() else { return }

        if localAudioFile != nil {
            pumpLocalFileDecode()
            return
        }

        if spoolEnabled {
            if pendingFrontierSeekByteOffset != nil {
                updateUnreadSourceBytesFlag()
                return
            }
            while currentQueuedFrames() < highWaterFrames && !isClosedFlag() {
                let available = currentSpooledBytes()
                guard decodeByteCursor < available else {
                    break
                }
                let remaining = available - decodeByteCursor
                let toRead = Int(min(Int64(Self.defaultSpoolReadChunkBytes), remaining))
                guard let chunk = spoolBox.read(atOffset: decodeByteCursor, maxLength: toRead), !chunk.isEmpty else {
                    break
                }
                decodeByteCursor += Int64(chunk.count)
                if useDirectLinearPCMFromSpool {
                    enqueueDirectLinearPCMChunk(chunk)
                } else {
                    parseBytesIntoAudioFileStream(chunk)
                }
            }
        } else {
            while currentQueuedFrames() < highWaterFrames && !liveUnspooledQueue.isEmpty && !isClosedFlag() {
                let chunk = liveUnspooledQueue.removeFirst()
                liveUnspooledBytes = max(0, liveUnspooledBytes - chunk.count)
                parseBytesIntoAudioFileStream(chunk)
            }
            if isDataTaskSuspended && liveUnspooledBytes <= maxLiveUnspooledBytes / 2 && !isClosedFlag() {
                isDataTaskSuspended = false
                activeDataTask?.resume()
            }
        }

        updateUnreadSourceBytesFlag()
        checkRemoteEOF()
    }

    private func updateUnreadSourceBytesFlag() {
        let hasUnread: Bool
        if spoolEnabled {
            hasUnread = decodeByteCursor < currentSpooledBytes() || pendingFrontierSeekByteOffset != nil
        } else {
            hasUnread = !liveUnspooledQueue.isEmpty
        }
        stateLock.lock()
        hasUnreadSourceBytesLocked = hasUnread
        liveUnspooledByteCountLocked = liveUnspooledBytes
        stateLock.unlock()
    }

    private func openAudioFileStream(fileTypeHint: AudioFileTypeID) {
        closeAudioFileStream()
        activeFileTypeHint = fileTypeHint
        var streamID: AudioFileStreamID?
        let clientData = Unmanaged.passUnretained(self).toOpaque()
        let status = AudioFileStreamOpen(
            clientData,
            humAudioFileStreamPropertyListener,
            humAudioFileStreamPacketsCallback,
            fileTypeHint,
            &streamID
        )
        if status == noErr, let streamID {
            audioFileStreamID = streamID
        } else {
            failStream(message: "Unable to initialize progressive audio parser.")
        }
    }

    private func parseBytesIntoAudioFileStream(_ data: Data) {
        guard let streamID = audioFileStreamID, !data.isEmpty else { return }
        let flags: AudioFileStreamParseFlags = pendingDiscontinuity ? .discontinuity : []
        pendingDiscontinuity = false

        let status: OSStatus = data.withUnsafeBytes { rawBuffer in
            guard let base = rawBuffer.baseAddress else { return noErr }
            return AudioFileStreamParseBytes(streamID, UInt32(data.count), base, flags)
        }

        if status != noErr && status != kAudioFileStreamError_NotOptimized {
            // If a strict fileTypeHint failed before packets started, retry once with auto-detect (0).
            if sourceFormat == nil && status != noErr {
                openAudioFileStream(fileTypeHint: 0)
                if let retryID = audioFileStreamID {
                    let retryStatus: OSStatus = data.withUnsafeBytes { rawBuffer in
                        guard let base = rawBuffer.baseAddress else { return noErr }
                        return AudioFileStreamParseBytes(retryID, UInt32(data.count), base, [])
                    }
                    if retryStatus != noErr {
                        failStream(message: "Unable to decode audio stream format.")
                    }
                }
            }
        }
    }

    private func closeAudioFileStream() {
        if let streamID = audioFileStreamID {
            AudioFileStreamClose(streamID)
            audioFileStreamID = nil
        }
    }

    // MARK: - CoreAudio AudioFileStream Callbacks (run synchronously on decodeQueue)

    fileprivate func handleAudioFileStreamProperty(
        streamID: AudioFileStreamID,
        propertyID: AudioFileStreamPropertyID,
        ioFlags _: UnsafeMutablePointer<AudioFileStreamPropertyFlags>
    ) {
        switch propertyID {
        case kAudioFileStreamProperty_DataOffset:
            var offset: Int64 = 0
            var size = UInt32(MemoryLayout<Int64>.size)
            if AudioFileStreamGetProperty(streamID, propertyID, &size, &offset) == noErr {
                streamDataOffset = max(0, offset)
            }

        case kAudioFileStreamProperty_AudioDataByteCount:
            var count: UInt64 = 0
            var size = UInt32(MemoryLayout<UInt64>.size)
            if AudioFileStreamGetProperty(streamID, propertyID, &size, &count) == noErr {
                streamAudioDataByteCount = Int64(count)
                recomputeDurationIfPossible()
            }

        case kAudioFileStreamProperty_AudioDataPacketCount:
            var count: UInt64 = 0
            var size = UInt32(MemoryLayout<UInt64>.size)
            if AudioFileStreamGetProperty(streamID, propertyID, &size, &count) == noErr {
                streamAudioDataPacketCount = Int64(count)
                recomputeDurationIfPossible()
            }

        case kAudioFileStreamProperty_BitRate:
            var rate: UInt32 = 0
            var size = UInt32(MemoryLayout<UInt32>.size)
            if AudioFileStreamGetProperty(streamID, propertyID, &size, &rate) == noErr {
                streamBitRate = rate
                recomputeDurationIfPossible()
            }

        case kAudioFileStreamProperty_MaximumPacketSize, kAudioFileStreamProperty_PacketSizeUpperBound:
            var packetSize: UInt32 = 0
            var size = UInt32(MemoryLayout<UInt32>.size)
            if AudioFileStreamGetProperty(streamID, propertyID, &size, &packetSize) == noErr, packetSize > 0 {
                streamMaxPacketSize = max(streamMaxPacketSize, packetSize)
            }

        case kAudioFileStreamProperty_MagicCookieData:
            var cookieSize: UInt32 = 0
            var writable: DarwinBoolean = false
            if AudioFileStreamGetPropertyInfo(streamID, propertyID, &cookieSize, &writable) == noErr, cookieSize > 0 {
                var cookie = Data(count: Int(cookieSize))
                let status = cookie.withUnsafeMutableBytes { buf -> OSStatus in
                    guard let ptr = buf.baseAddress else { return kAudioFileStreamError_ValueUnknown }
                    return AudioFileStreamGetProperty(streamID, propertyID, &cookieSize, ptr)
                }
                if status == noErr {
                    magicCookieData = cookie
                    remoteConverter?.magicCookie = cookie
                }
            }

        case kAudioFileStreamProperty_ReadyToProducePackets:
            var asbd = AudioStreamBasicDescription()
            var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
            guard AudioFileStreamGetProperty(
                streamID,
                kAudioFileStreamProperty_DataFormat,
                &size,
                &asbd
            ) == noErr else {
                failStream(message: "Could not read audio stream format.")
                return
            }

            guard let format = AVAudioFormat(streamDescription: &asbd) else {
                failStream(message: "Unsupported audio stream format.")
                return
            }
            sourceFormat = format

            // Attempt to read magic cookie if it arrived with format metadata.
            if magicCookieData == nil {
                var cookieSize: UInt32 = 0
                var writable: DarwinBoolean = false
                if AudioFileStreamGetPropertyInfo(
                    streamID,
                    kAudioFileStreamProperty_MagicCookieData,
                    &cookieSize,
                    &writable
                ) == noErr, cookieSize > 0 {
                    var cookie = Data(count: Int(cookieSize))
                    let status = cookie.withUnsafeMutableBytes { buf -> OSStatus in
                        guard let ptr = buf.baseAddress else { return kAudioFileStreamError_ValueUnknown }
                        return AudioFileStreamGetProperty(streamID, kAudioFileStreamProperty_MagicCookieData, &cookieSize, ptr)
                    }
                    if status == noErr {
                        magicCookieData = cookie
                    }
                }
            }

            guard let converter = AVAudioConverter(from: format, to: outputFormat) else {
                failStream(message: "Could not create audio decoder for stream.")
                return
            }
            if let magicCookieData {
                converter.magicCookie = magicCookieData
            }
            remoteConverter = converter
            recomputeDurationIfPossible()

            if let initialSeek = pendingInitialSeekSeconds {
                pendingInitialSeekSeconds = nil
                decodeQueue.async { [weak self] in
                    self?.performSeekOnDecodeQueue(toSeconds: initialSeek)
                }
            }

        default:
            break
        }
    }

    fileprivate func handleAudioFileStreamPackets(
        numberBytes: UInt32,
        numberPackets: UInt32,
        inputData: UnsafeRawPointer,
        packetDescriptions: UnsafeMutablePointer<AudioStreamPacketDescription>?
    ) {
        guard !isClosedFlag(),
              !suppressPacketsDuringHeaderReplay,
              numberBytes > 0,
              numberPackets > 0,
              let sourceFormat,
              let converter = remoteConverter
        else {
            return
        }

        let asbd = sourceFormat.streamDescription.pointee

        if asbd.mFormatID == kAudioFormatLinearPCM {
            // Uncompressed PCM (e.g., WAV): wrap directly into AVAudioPCMBuffer and convert.
            let bytesPerFrame = max(1, Int(asbd.mBytesPerFrame))
            let frameCount = AVAudioFrameCount(Int(numberBytes) / bytesPerFrame)
            guard frameCount > 0,
                  let pcmIn = AVAudioPCMBuffer(pcmFormat: sourceFormat, frameCapacity: frameCount)
            else {
                return
            }
            pcmIn.frameLength = frameCount
            let byteCount = Int(frameCount) * bytesPerFrame
            let mutableList = pcmIn.mutableAudioBufferList
            if let dst = mutableList.pointee.mBuffers.mData {
                memcpy(dst, inputData, byteCount)
                mutableList.pointee.mBuffers.mDataByteSize = UInt32(byteCount)
            }
            convertPCMBufferAndEnqueue(pcmIn, using: converter)
            return
        }

        // Compressed audio packets (AAC-LC / M4A / ADTS / MP3 / FLAC / ALAC).
        let packetCount = Int(numberPackets)
        for index in 0 ..< packetCount {
            if isClosedFlag() { return }

            let startOffset: Int
            let byteSize: UInt32
            let variableFrames: UInt32

            if let packetDescriptions {
                let desc = packetDescriptions[index]
                startOffset = Int(desc.mStartOffset)
                byteSize = desc.mDataByteSize
                variableFrames = desc.mVariableFramesInPacket
            } else {
                let cbrSize = asbd.mBytesPerPacket > 0
                    ? Int(asbd.mBytesPerPacket)
                    : max(1, Int(numberBytes) / packetCount)
                startOffset = index * cbrSize
                byteSize = UInt32(min(cbrSize, max(0, Int(numberBytes) - startOffset)))
                variableFrames = 0
            }

            guard byteSize > 0, startOffset >= 0, startOffset + Int(byteSize) <= Int(numberBytes) else {
                continue
            }

            let maxSize = max(Int(byteSize), Int(streamMaxPacketSize))
            let compressed = AVAudioCompressedBuffer(
                format: sourceFormat,
                packetCapacity: 1,
                maximumPacketSize: maxSize
            )
            memcpy(compressed.data, inputData.advanced(by: startOffset), Int(byteSize))
            compressed.byteLength = byteSize
            compressed.packetCount = 1
            if let dstDescs = compressed.packetDescriptions {
                dstDescs[0] = AudioStreamPacketDescription(
                    mStartOffset: 0,
                    mVariableFramesInPacket: variableFrames,
                    mDataByteSize: byteSize
                )
            }

            convertCompressedPacketAndEnqueue(compressed, using: converter)
        }
    }

    // MARK: - AVAudioConverter Helpers

    private func convertPCMBufferAndEnqueue(_ inputBuffer: AVAudioPCMBuffer, using converter: AVAudioConverter) {
        let ratio = outputSampleRate / max(1, inputBuffer.format.sampleRate)
        let capacity = max(
            Self.defaultReadChunkFrames,
            AVAudioFrameCount(ceil(Double(inputBuffer.frameLength) * ratio)) + 64
        )
        var consumed = false

        while !isClosedFlag() {
            guard let outBuffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else {
                return
            }
            var error: NSError?
            let status = converter.convert(to: outBuffer, error: &error) { _, outStatus in
                if consumed {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                consumed = true
                outStatus.pointee = .haveData
                return inputBuffer
            }

            if outBuffer.frameLength > 0 {
                enqueuePCMBuffer(outBuffer)
            }

            switch status {
            case .haveData:
                if consumed { return }
            case .inputRanDry, .endOfStream, .error:
                return
            @unknown default:
                return
            }
        }
    }

    private func convertCompressedPacketAndEnqueue(
        _ packetBuffer: AVAudioCompressedBuffer,
        using converter: AVAudioConverter
    ) {
        let framesPerPacket = max(1024, Int(packetBuffer.format.streamDescription.pointee.mFramesPerPacket))
        let ratio = outputSampleRate / max(1, packetBuffer.format.sampleRate)
        let capacity = max(
            Self.defaultReadChunkFrames,
            AVAudioFrameCount(ceil(Double(framesPerPacket) * ratio)) + 256
        )
        var providedPacket = false

        while !isClosedFlag() {
            guard let outBuffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else {
                return
            }
            var error: NSError?
            let status = converter.convert(to: outBuffer, error: &error) { _, outStatus in
                if providedPacket {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                providedPacket = true
                outStatus.pointee = .haveData
                return packetBuffer
            }

            if outBuffer.frameLength > 0 {
                enqueuePCMBuffer(outBuffer)
            }

            switch status {
            case .haveData:
                if outBuffer.frameLength < capacity {
                    return
                }
            case .inputRanDry, .endOfStream, .error:
                return
            @unknown default:
                return
            }
        }
    }

    private func enqueuePCMBuffer(_ buffer: AVAudioPCMBuffer) {
        guard buffer.frameLength > 0 else { return }
        let box = PCMBufferTransferBox(buffer)

        stateLock.lock()
        if isClosed {
            stateLock.unlock()
            return
        }
        pcmQueue.append(box)
        queuedPCMFrames += Int(buffer.frameLength)
        let shouldNotifyReady = !hasNotifiedReady && queuedPCMFrames >= initialPrimeFrames
        if shouldNotifyReady {
            hasNotifiedReady = true
        }
        stateLock.unlock()

        if shouldNotifyReady {
            callbacks.onReadyToPlay(resolvedDurationSeconds ?? (expectedDurationSeconds > 0 ? expectedDurationSeconds : nil))
        }
        callbacks.onBuffersAvailable()
    }

    // MARK: - Seeking Implementation

    private func performSeekOnDecodeQueue(toSeconds targetSeconds: Double) {
        // 1. Local file seek (instant, sample-accurate).
        if let file = localAudioFile {
            let sampleRate = file.processingFormat.sampleRate
            let targetFrame: AVAudioFramePosition
            if sampleRate > 0 {
                targetFrame = min(max(0, AVAudioFramePosition(targetSeconds * sampleRate)), file.length)
            } else {
                targetFrame = 0
            }

            clearPCMQueueForSeek(incrementLocalSeek: true)
            localConverter?.reset()
            file.framePosition = targetFrame
            pumpLocalFileDecode()
            return
        }

        // 2. Remote stream seek.
        if sourceFormat == nil {
            pendingInitialSeekSeconds = targetSeconds
            return
        }
        guard let targetByteOffset = computeSeekByteOffset(forSeconds: targetSeconds) else {
            return
        }

        let spooled = currentSpooledBytes()
        let isLocalHit = spoolEnabled && targetByteOffset <= spooled

        if isLocalHit {
            // Instant 0-RTT seek inside the downloaded temporary spool file!
            clearPCMQueueForSeek(incrementLocalSeek: true)
            pendingFrontierSeekByteOffset = nil
            remoteConverter?.reset()
            if sourceFormat?.streamDescription.pointee.mFormatID == kAudioFormatLinearPCM {
                // Uncompressed PCM bytes at `targetByteOffset` decode directly without re-parsing WAV headers.
                useDirectLinearPCMFromSpool = true
                decodeByteCursor = targetByteOffset
                pendingDiscontinuity = false
            } else {
                // Compressed formats (M4A/AAC/MP3/FLAC): reopen AudioFileStream, replay header + prime
                // bytes so ReadyToProducePackets fires and fDataBytesRemaining resets off EOF, then seek.
                useDirectLinearPCMFromSpool = false
                resetAudioFileStreamForLocalSpoolSeek(targetSeconds: targetSeconds)
                decodeByteCursor = targetByteOffset
                pendingDiscontinuity = true
            }
            pumpPendingDecode()
            return
        }

        // Seeking ahead of the downloaded frontier.
        let distanceAhead = targetByteOffset - spooled
        if supportsByteRanges,
           distanceAhead > Self.frontierWaitThresholdBytes || !spoolEnabled,
           let url = activeRemoteURL
        {
            // Issue one clean authenticated HTTP Range request starting at targetByteOffset.
            if isDataTaskSuspended {
                isDataTaskSuspended = false
                activeDataTask?.resume()
            }
            activeDataTask?.cancel()
            activeDataTask = nil
            clearPCMQueueForSeek(incrementLocalSeek: false, incrementRangeSeek: true)
            pendingFrontierSeekByteOffset = nil
            remoteConverter?.reset()
            spoolEnabled = false
            spoolBox.closeAndDelete()
            liveUnspooledQueue.removeAll()
            liveUnspooledBytes = 0
            updateUnreadSourceBytesFlag()
            pendingDiscontinuity = true
            startRemoteStream(url: url, headers: activeRemoteHeaders, rangeStartByte: targetByteOffset)
            return
        }

        // Near frontier (or non-Range live ADTS stream): wait for spool frontier to reach targetByteOffset.
        clearPCMQueueForSeek(incrementLocalSeek: true)
        remoteConverter?.reset()
        pendingFrontierSeekByteOffset = targetByteOffset
    }

    private func enqueueDirectLinearPCMChunk(_ chunk: Data) {
        guard !isClosedFlag(),
              !chunk.isEmpty,
              let sourceFormat,
              let converter = remoteConverter
        else {
            return
        }
        let asbd = sourceFormat.streamDescription.pointee
        let bytesPerFrame = max(1, Int(asbd.mBytesPerFrame))
        let frameCount = AVAudioFrameCount(chunk.count / bytesPerFrame)
        guard frameCount > 0,
              let pcmIn = AVAudioPCMBuffer(pcmFormat: sourceFormat, frameCapacity: frameCount)
        else {
            return
        }
        pcmIn.frameLength = frameCount
        let byteCount = Int(frameCount) * bytesPerFrame
        chunk.withUnsafeBytes { rawBuffer in
            guard let src = rawBuffer.baseAddress,
                  let dst = pcmIn.mutableAudioBufferList.pointee.mBuffers.mData
            else {
                return
            }
            memcpy(dst, src, byteCount)
            pcmIn.mutableAudioBufferList.pointee.mBuffers.mDataByteSize = UInt32(byteCount)
        }
        convertPCMBufferAndEnqueue(pcmIn, using: converter)
    }

    private func resetAudioFileStreamForLocalSpoolSeek(targetSeconds: Double) {
        let headerLength = streamDataOffset
        let hint = activeFileTypeHint
        openAudioFileStream(fileTypeHint: hint)
        guard let freshStreamID = audioFileStreamID else { return }

        let replayEnd = min(currentSpooledBytes(), headerLength + 4096)
        if replayEnd > 0 {
            suppressPacketsDuringHeaderReplay = true
            defer { suppressPacketsDuringHeaderReplay = false }
            var offset: Int64 = 0
            while offset < replayEnd {
                let remaining = replayEnd - offset
                let toRead = Int(min(Int64(Self.defaultSpoolReadChunkBytes), remaining))
                guard let chunk = spoolBox.read(atOffset: offset, maxLength: toRead), !chunk.isEmpty else {
                    break
                }
                _ = chunk.withUnsafeBytes { rawBuffer -> OSStatus in
                    guard let base = rawBuffer.baseAddress else { return noErr }
                    return AudioFileStreamParseBytes(freshStreamID, UInt32(chunk.count), base, [])
                }
                offset += Int64(chunk.count)
            }
        }

        if let sourceFormat {
            let asbd = sourceFormat.streamDescription.pointee
            if asbd.mSampleRate > 0 {
                let framesPerPacket = max(1.0, Double(asbd.mFramesPerPacket))
                let packetOffset = targetSeconds <= 0.001
                    ? Int64(0)
                    : Int64((targetSeconds * asbd.mSampleRate) / framesPerPacket)
                var seekByteOffset: Int64 = 0
                var seekFlags: AudioFileStreamSeekFlags = []
                _ = AudioFileStreamSeek(freshStreamID, packetOffset, &seekByteOffset, &seekFlags)
            }
        }
    }

    private func computeSeekByteOffset(forSeconds seconds: Double) -> Int64? {
        guard let sourceFormat else { return nil }
        let asbd = sourceFormat.streamDescription.pointee
        let duration = resolvedDurationSeconds ?? expectedDurationSeconds

        if seconds <= 0.001 {
            if let streamID = audioFileStreamID {
                var dataByteOffset: Int64 = 0
                var flags: AudioFileStreamSeekFlags = []
                _ = AudioFileStreamSeek(streamID, 0, &dataByteOffset, &flags)
            }
            return streamDataOffset
        }

        // Linear PCM exact byte calculation (still call AudioFileStreamSeek so CoreAudio's
        // internal parser cursor resets off EOF before subsequent `.discontinuity` bytes).
        if asbd.mFormatID == kAudioFormatLinearPCM,
           asbd.mSampleRate > 0,
           asbd.mBytesPerFrame > 0
        {
            let targetFrame = Int64(seconds * asbd.mSampleRate)
            if let streamID = audioFileStreamID {
                let framesPerPacket = max(1, Int64(asbd.mFramesPerPacket))
                let packetOffset = targetFrame / framesPerPacket
                var seekByteOffset: Int64 = 0
                var seekFlags: AudioFileStreamSeekFlags = []
                _ = AudioFileStreamSeek(streamID, packetOffset, &seekByteOffset, &seekFlags)
            }
            let byteOffset = streamDataOffset + targetFrame * Int64(asbd.mBytesPerFrame)
            if streamAudioDataByteCount > 0 {
                return min(byteOffset, streamDataOffset + streamAudioDataByteCount)
            }
            return byteOffset
        }

        // Try CoreAudio AudioFileStreamSeek first (uses exact M4A stco/stsz or CBR math).
        if let streamID = audioFileStreamID,
           asbd.mSampleRate > 0,
           asbd.mFramesPerPacket > 0
        {
            let packetOffset = Int64((seconds * asbd.mSampleRate) / Double(asbd.mFramesPerPacket))
            var dataByteOffset: Int64 = 0
            var flags: AudioFileStreamSeekFlags = []
            if AudioFileStreamSeek(streamID, packetOffset, &dataByteOffset, &flags) == noErr,
               dataByteOffset >= 0
            {
                return streamDataOffset + dataByteOffset
            }
        }

        // Proportional fallback using known audioDataByteCount and duration.
        if duration > 0, streamAudioDataByteCount > 0 {
            let fraction = min(max(0, seconds / duration), 0.995)
            return streamDataOffset + Int64(fraction * Double(streamAudioDataByteCount))
        }

        // Bitrate estimate fallback (e.g., live ADTS AAC).
        if streamBitRate > 0 {
            return streamDataOffset + Int64((seconds * Double(streamBitRate)) / 8.0)
        }

        return nil
    }

    private func clearPCMQueueForSeek(incrementLocalSeek: Bool, incrementRangeSeek: Bool = false) {
        stateLock.lock()
        pcmQueue.removeAll()
        queuedPCMFrames = 0
        hasNotifiedReady = false
        hasNotifiedEOF = false
        localFileReachedEOF = false
        if incrementLocalSeek {
            localSeekCount += 1
        }
        if incrementRangeSeek {
            rangeSeekCount += 1
        }
        stateLock.unlock()
    }

    // MARK: - Duration, EOF & Teardown Helpers

    private func recomputeDurationIfPossible() {
        guard let sourceFormat else { return }
        let asbd = sourceFormat.streamDescription.pointee
        var computed: Double?

        if streamAudioDataPacketCount > 0, asbd.mSampleRate > 0, asbd.mFramesPerPacket > 0 {
            computed = (Double(streamAudioDataPacketCount) * Double(asbd.mFramesPerPacket)) / asbd.mSampleRate
        } else if asbd.mFormatID == kAudioFormatLinearPCM,
                  streamAudioDataByteCount > 0,
                  asbd.mSampleRate > 0,
                  asbd.mBytesPerFrame > 0
        {
            computed = Double(streamAudioDataByteCount) / (Double(asbd.mBytesPerFrame) * asbd.mSampleRate)
        } else if streamAudioDataByteCount > 0, streamBitRate > 0 {
            computed = (Double(streamAudioDataByteCount) * 8.0) / Double(streamBitRate)
        }

        if let computed, computed.isFinite, computed > 0 {
            resolvedDurationSeconds = computed
            callbacks.onDurationResolved(computed)
        }
    }

    private func checkRemoteEOF() {
        let spoolDrained = !spoolEnabled || decodeByteCursor >= currentSpooledBytes()
        let liveDrained = liveUnspooledQueue.isEmpty
        stateLock.lock()
        hasUnreadSourceBytesLocked = !(spoolDrained && liveDrained)
        let finished = downloadFinished
        let queueEmpty = pcmQueue.isEmpty
        let needsReady = finished && !hasNotifiedReady && !isClosed
        if needsReady {
            hasNotifiedReady = true
        }
        let shouldFireEOF = finished && spoolDrained && liveDrained && queueEmpty && !hasNotifiedEOF && !isClosed
        if shouldFireEOF {
            hasNotifiedEOF = true
        }
        stateLock.unlock()

        if needsReady {
            callbacks.onReadyToPlay(resolvedDurationSeconds ?? (expectedDurationSeconds > 0 ? expectedDurationSeconds : nil))
        }
        if shouldFireEOF {
            callbacks.onEOF()
        }
    }

    private func failStream(message: String) {
        stateLock.lock()
        if isClosed {
            stateLock.unlock()
            return
        }
        isClosed = true
        pcmQueue.removeAll()
        queuedPCMFrames = 0
        activeTaskIdentifier = nil
        stateLock.unlock()

        tearDownOnDecodeQueue()
        callbacks.onFailure(message)
    }

    private func tearDownOnDecodeQueue() {
        stateLock.lock()
        hasTornDown = true
        liveUnspooledByteCountLocked = 0
        stateLock.unlock()

        if isDataTaskSuspended {
            isDataTaskSuspended = false
            activeDataTask?.resume()
        }
        activeDataTask?.cancel()
        activeDataTask = nil
        urlSessionDelegate?.owner = nil
        urlSessionDelegate = nil
        urlSession?.invalidateAndCancel()
        urlSession = nil

        closeAudioFileStream()
        remoteConverter = nil
        sourceFormat = nil
        magicCookieData = nil
        localAudioFile = nil
        localConverter = nil
        liveUnspooledQueue.removeAll()
        liveUnspooledBytes = 0
        spoolBox.closeAndDelete()
    }

    private func closeSyncIfNeeded() {
        stateLock.lock()
        let alreadyTornDown = hasTornDown
        isClosed = true
        hasTornDown = true
        pcmQueue.removeAll()
        queuedPCMFrames = 0
        liveUnspooledByteCountLocked = 0
        activeTaskIdentifier = nil
        stateLock.unlock()

        if !alreadyTornDown {
            spoolBox.closeAndDelete()
            urlSessionDelegate?.owner = nil
            urlSession?.invalidateAndCancel()
            if let streamID = audioFileStreamID {
                AudioFileStreamClose(streamID)
                audioFileStreamID = nil
            }
        }
    }

    private func isClosedFlag() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return isClosed
    }

    private func isActiveTaskId(_ taskId: Int) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return activeTaskIdentifier == taskId
    }

    private func currentQueuedFrames() -> Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return queuedPCMFrames
    }

    private func currentSpooledBytes() -> Int64 {
        stateLock.lock()
        defer { stateLock.unlock() }
        return spooledByteCount
    }

    // MARK: - Static HTTP & Format Helpers

    public static func audioFileTypeHint(contentType: String?, url: URL?) -> AudioFileTypeID {
        let mime = contentType?
            .split(separator: ";")
            .first?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased() ?? ""

        if mime.contains("aac") {
            return kAudioFileAAC_ADTSType
        }
        if mime.contains("mp4") || mime.contains("m4a") {
            return kAudioFileM4AType
        }
        if mime.contains("mpeg") || mime.contains("mp3") {
            return kAudioFileMP3Type
        }
        if mime.contains("flac") {
            return kAudioFileFLACType
        }
        if mime.contains("wav") || mime.contains("wave") {
            return kAudioFileWAVEType
        }

        let ext = url?.pathExtension.lowercased() ?? ""
        switch ext {
        case "aac": return kAudioFileAAC_ADTSType
        case "m4a", "mp4": return kAudioFileM4AType
        case "mp3": return kAudioFileMP3Type
        case "flac": return kAudioFileFLACType
        case "wav": return kAudioFileWAVEType
        default: return 0
        }
    }

    private static func headerValue(named name: String, in response: HTTPURLResponse) -> String? {
        let lowerName = name.lowercased()
        for (rawKey, rawValue) in response.allHeaderFields {
            if String(describing: rawKey).lowercased() == lowerName {
                return String(describing: rawValue)
            }
        }
        return nil
    }

    public static func parseTotalBytesFromContentRange(_ header: String?) -> Int64? {
        guard let header, let slashIndex = header.lastIndex(of: "/") else {
            return nil
        }
        let tail = header[header.index(after: slashIndex)...].trimmingCharacters(in: .whitespacesAndNewlines)
        guard tail != "*", let total = Int64(tail), total > 0 else {
            return nil
        }
        return total
    }
}
