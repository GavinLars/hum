import AVFoundation
import Foundation

/// Lock-protected box allowing `AVAudioEngineBackend.deinit` to close active/standby
/// `ProgressiveAudioStreamReader` instances cleanly without touching `@MainActor` properties.
private final class StreamReaderCleanupBox: @unchecked Sendable {
    private let lock = NSLock()
    private var activeReader: ProgressiveAudioStreamReader?
    private var standbyReader: ProgressiveAudioStreamReader?

    init() {}

    deinit {
        closeAll()
    }

    func setActive(_ reader: ProgressiveAudioStreamReader?) {
        lock.lock()
        let old = activeReader
        activeReader = reader
        lock.unlock()
        if old !== reader {
            old?.close()
        }
    }

    func setStandby(_ reader: ProgressiveAudioStreamReader?) {
        lock.lock()
        let old = standbyReader
        standbyReader = reader
        lock.unlock()
        if old !== reader {
            old?.close()
        }
    }

    func promoteStandbyToActive() {
        lock.lock()
        let oldActive = activeReader
        activeReader = standbyReader
        standbyReader = nil
        lock.unlock()
        oldActive?.close()
    }

    func closeAll() {
        lock.lock()
        let active = activeReader
        let standby = standbyReader
        activeReader = nil
        standbyReader = nil
        lock.unlock()
        active?.close()
        standby?.close()
    }
}

/// Unified native iOS `AVAudioEngine` playback backend conforming to `QueuePlayerBackend`:
/// - Single-GET progressive streaming (`ProgressiveAudioStreamReader`) with ~100–250ms first-audio start
/// - Native 5-band parametric EQ + `-11 LUFS` loudness normalization + `-0.3 dBFS` safety peak limiter (`HumAudioDSPGraph`)
/// - 10Hz monotonic `PlaybackTimeAnchor` derived from `AVAudioPlayerNode.lastRenderTime` / `playerTime(forNodeTime:)`
/// - Gapless pre-buffering & dual-node handoff for seamless track transitions
/// - Fail-closed `FamilyMode` blocking before any network request is opened.
@MainActor
public final class AVAudioEngineBackend: QueuePlayerBackend {
    /// 10Hz periodic playhead update cadence matching `AVQueuePlayerBackend` and 120Hz lyrics sync.
    public nonisolated static let periodicTimeObserverIntervalSeconds: Double = 0.1
    /// Number of decoded PCM buffers kept scheduled ahead on the active `AVAudioPlayerNode` (~425 ms).
    public nonisolated static let targetInFlightBufferCount: Int = 5
    /// Number of initial PCM buffers pre-scheduled onto the standby `AVAudioPlayerNode` for gapless handoff.
    public nonisolated static let standbyPreScheduleBufferCount: Int = 2

    public var prefersProgressiveStreaming: Bool { true }

    public var onEvent: (@MainActor (QueuePlayerEvent) -> Void)?

    public private(set) var currentDescriptor: QueuePlayerItemDescriptor?
    public private(set) var prebufferedNextDescriptor: QueuePlayerItemDescriptor?
    public private(set) var isPlaying = false
    public private(set) var currentTimeSeconds: Double = 0
    public private(set) var durationSeconds: Double = 0
    public private(set) var playbackAnchor: PlaybackTimeAnchor = .zero
    public private(set) var activeSlot: DSPPlayerSlot = .primary

    private let dspGraph: AudioDSPGraphControlling
    private let monotonicNow: @Sendable () -> TimeInterval
    private let streamSessionConfiguration: URLSessionConfiguration?
    private let initialPrimeSeconds: Double
    private let cleanupBox = StreamReaderCleanupBox()
    private let timeTickerTaskBox = CancellableTaskBox()

    private var activeReader: ProgressiveAudioStreamReader?
    private var standbyReader: ProgressiveAudioStreamReader?
    private var activeReaderId: UUID?
    private var standbyReaderId: UUID?
    private var activeGeneration: UInt64 = 0
    private var standbyGeneration: UInt64 = 0
    private var nextGenerationCounter: UInt64 = 1

    private var inFlightBuffers: Int = 0
    private var standbyScheduledBuffers: Int = 0
    private var standbyIsReady = false
    private var standbyDurationSeconds: Double?

    private var shouldBePlaying = false
    private var isWaitingForInitialReady = false
    private var isBuffering = false
    private var pauseAtItemEnd = false
    private var playbackBaseSeconds: Double = 0
    private var hasHandledEndForActiveGeneration = false
    private var latestEqResult: EffectiveEqResult = .flat

    public init(
        dspGraph: AudioDSPGraphControlling? = nil,
        monotonicNow: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        streamSessionConfiguration: URLSessionConfiguration? = nil,
        initialPrimeSeconds: Double = ProgressiveAudioStreamReader.defaultInitialPrimeSeconds
    ) {
        self.dspGraph = dspGraph ?? HumAudioDSPGraph()
        self.monotonicNow = monotonicNow
        self.streamSessionConfiguration = streamSessionConfiguration
        self.initialPrimeSeconds = initialPrimeSeconds

        self.dspGraph.onConfigurationChange = { [weak self] in
            self?.handleDSPConfigurationChange()
        }
    }

    // MARK: - QueuePlayerBackend Conformance

    public func loadAndPlay(
        _ descriptor: QueuePlayerItemDescriptor,
        startAtSeconds: Double?,
        autoPlay: Bool
    ) {
        // Fail closed before opening any URLSession task or touching the audio graph.
        guard descriptor.source.isPlayable else {
            let failureMessage: String
            switch descriptor.source {
            case .blockedExplicitInFamilyMode:
                failureMessage = "This track is unavailable while Family Mode is enabled."
            case .missingAuthentication:
                failureMessage = "Sign in to stream tracks from your library."
            case .localFile, .remoteStream:
                failureMessage = "This track cannot be played right now."
            }
            onEvent?(.statusChanged(.failed))
            onEvent?(.itemFailed(descriptor: descriptor, message: failureMessage))
            return
        }

        tearDownReadersAndNodes(clearSpoolDirectory: false)

        let generation = allocateGeneration()
        activeGeneration = generation
        activeSlot = .primary
        currentDescriptor = descriptor
        prebufferedNextDescriptor = nil

        let clampedStart: Double
        if let startAtSeconds, startAtSeconds.isFinite, startAtSeconds > 0 {
            clampedStart = descriptor.expectedDurationSeconds > 0
                ? min(startAtSeconds, descriptor.expectedDurationSeconds)
                : startAtSeconds
        } else {
            clampedStart = 0
        }

        playbackBaseSeconds = clampedStart
        currentTimeSeconds = clampedStart
        durationSeconds = max(0, descriptor.expectedDurationSeconds)
        shouldBePlaying = autoPlay
        isPlaying = false
        isWaitingForInitialReady = true
        isBuffering = false
        inFlightBuffers = 0
        hasHandledEndForActiveGeneration = false

        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: clampedStart,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds
        )

        onEvent?(.statusChanged(autoPlay ? .loading : .paused))

        let readerId = UUID()
        let reader = makeReader(for: descriptor, readerId: readerId)
        activeReader = reader
        activeReaderId = readerId
        cleanupBox.setActive(reader)
        reader.start(startAtSeconds: clampedStart > 0 ? clampedStart : nil)
    }

    public func setPrebufferedNext(_ descriptor: QueuePlayerItemDescriptor?) {
        guard currentDescriptor != nil else {
            clearStandbyReader()
            return
        }

        // Preserve existing pre-buffered standby reader if the next track & source haven't changed.
        if let descriptor,
           let existing = prebufferedNextDescriptor,
           existing.matchesMedia(of: descriptor),
           standbyReader != nil
        {
            return
        }

        clearStandbyReader()

        // Fail closed: never pre-buffer blocked explicit tracks or unauthenticated streams.
        guard let descriptor, descriptor.source.isPlayable else {
            return
        }

        let generation = allocateGeneration()
        standbyGeneration = generation
        prebufferedNextDescriptor = descriptor
        standbyIsReady = false
        standbyScheduledBuffers = 0
        standbyDurationSeconds = nil

        let readerId = UUID()
        let reader = makeReader(for: descriptor, readerId: readerId)
        standbyReader = reader
        standbyReaderId = readerId
        cleanupBox.setStandby(reader)
        reader.start(startAtSeconds: nil)
    }

    public func setPauseAtItemEnd(_ shouldPause: Bool) {
        pauseAtItemEnd = shouldPause
    }

    public func play() {
        guard currentDescriptor != nil else {
            return
        }
        shouldBePlaying = true

        if isWaitingForInitialReady {
            onEvent?(.statusChanged(.loading))
            return
        }

        do {
            try dspGraph.startIfNeeded()
        } catch {
            if let descriptor = currentDescriptor {
                handleFailure(message: "Unable to start audio playback on this device.", for: descriptor)
            }
            return
        }

        scheduleAvailableBuffersOnActiveSlot()

        if inFlightBuffers == 0 {
            if activeReader?.hasDrainedToEOF == true {
                handleActiveTrackReachedEnd()
                return
            }
            enterBufferingState()
            return
        }

        dspGraph.play(slot: activeSlot)
        enterPlayingState()
    }

    public func pause() {
        let frozenTime = computeCurrentMediaSeconds()
        shouldBePlaying = false
        isPlaying = false
        isBuffering = false
        stopTimeTicker()

        dspGraph.pause(slot: activeSlot)
        currentTimeSeconds = frozenTime
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: frozenTime,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds
        )
        onEvent?(.statusChanged(.paused))
        onEvent?(
            .timeUpdated(
                currentTime: frozenTime,
                duration: durationSeconds,
                playbackRate: 0,
                anchor: playbackAnchor
            )
        )
    }

    public func seek(toSeconds seconds: Double) {
        guard currentDescriptor != nil, seconds.isFinite else {
            return
        }
        let upperBound = durationSeconds > 0 ? durationSeconds : max(seconds, 0)
        let clamped = min(max(0, seconds), upperBound)

        let wasPlayingIntent = shouldBePlaying
        let newGeneration = allocateGeneration()
        activeGeneration = newGeneration
        inFlightBuffers = 0
        hasHandledEndForActiveGeneration = false
        isWaitingForInitialReady = true
        isBuffering = false

        stopTimeTicker()
        dspGraph.stop(slot: activeSlot)

        playbackBaseSeconds = clamped
        currentTimeSeconds = clamped
        isPlaying = false

        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: clamped,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds
        )

        if wasPlayingIntent {
            onEvent?(.statusChanged(.buffering))
        }
        onEvent?(
            .timeUpdated(
                currentTime: clamped,
                duration: durationSeconds,
                playbackRate: 0,
                anchor: playbackAnchor
            )
        )

        activeReader?.seek(toSeconds: clamped)
    }

    public func stopAndClear() {
        shouldBePlaying = false
        isPlaying = false
        isWaitingForInitialReady = false
        isBuffering = false
        hasHandledEndForActiveGeneration = false
        inFlightBuffers = 0
        playbackBaseSeconds = 0
        currentTimeSeconds = 0
        durationSeconds = 0
        playbackAnchor = .zero
        currentDescriptor = nil
        prebufferedNextDescriptor = nil

        tearDownReadersAndNodes(clearSpoolDirectory: true)
        onEvent?(.statusChanged(.idle))
    }

    // MARK: - DSP & AudioSession Integration Seams

    public func applyEqSettings(_ settings: EffectiveEqResult) {
        latestEqResult = settings
        dspGraph.applyEq(settings)
    }

    public func handleAudioSessionInterruption(_ event: AudioInterruptionEvent) {
        switch event {
        case let .began(wasSuspended):
            guard !wasSuspended else { return }
            let frozen = computeCurrentMediaSeconds()
            currentTimeSeconds = frozen
            isPlaying = false
            stopTimeTicker()
            dspGraph.handleInterruptionBegan()
            playbackAnchor = PlaybackTimeAnchor(
                anchorMediaSeconds: frozen,
                anchorUptimeSeconds: monotonicNow(),
                isPlaying: false,
                playbackRate: 0,
                durationSeconds: durationSeconds
            )

        case let .ended(shouldResume):
            do {
                try dspGraph.handleInterruptionEnded(shouldResume: shouldResume && shouldBePlaying)
                if shouldResume && shouldBePlaying && currentDescriptor != nil && !isWaitingForInitialReady {
                    scheduleAvailableBuffersOnActiveSlot()
                    if inFlightBuffers > 0 {
                        dspGraph.play(slot: activeSlot)
                        enterPlayingState()
                    } else if activeReader?.hasDrainedToEOF == true {
                        handleActiveTrackReachedEnd()
                    } else {
                        enterBufferingState()
                    }
                }
            } catch {
                // HumAudioEngine will re-activate session or surface error cleanly if needed.
            }
        }
    }

    public func handleMediaServicesReset() {
        let resumeTime = computeCurrentMediaSeconds()
        currentTimeSeconds = resumeTime
        isPlaying = false
        stopTimeTicker()
        activeGeneration = allocateGeneration()
        inFlightBuffers = 0
        standbyScheduledBuffers = 0
        playbackBaseSeconds = resumeTime
        dspGraph.rebuildAfterMediaServicesReset()
        dspGraph.applyEq(latestEqResult, rampDuration: 0)
    }

    /// Triggers a single periodic playhead anchor update synchronously (used in deterministic unit tests).
    internal func pollTimeTickForTesting() {
        emitPeriodicTimeTick()
    }

    /// Returns diagnostics for the currently active `ProgressiveAudioStreamReader` (used in unit tests).
    internal func activeReaderMetricsSnapshot() -> ProgressiveStreamMetrics? {
        activeReader?.metricsSnapshot()
    }

    // MARK: - Private Reader Creation & Callbacks

    private func makeReader(
        for descriptor: QueuePlayerItemDescriptor,
        readerId: UUID
    ) -> ProgressiveAudioStreamReader {
        let callbacks = ProgressiveStreamCallbacks(
            onReadyToPlay: { [weak self] resolvedDuration in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.handleReaderReady(
                        resolvedDuration: resolvedDuration,
                        descriptor: descriptor,
                        readerId: readerId
                    )
                }
            },
            onBuffersAvailable: { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.handleReaderBuffersAvailable(readerId: readerId)
                }
            },
            onDurationResolved: { [weak self] resolvedDuration in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.handleReaderDurationResolved(resolvedDuration, readerId: readerId)
                }
            },
            onEOF: { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.handleReaderEOF(readerId: readerId)
                }
            },
            onFailure: { [weak self] message in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.handleReaderFailure(
                        message: message,
                        descriptor: descriptor,
                        readerId: readerId
                    )
                }
            }
        )

        return ProgressiveAudioStreamReader(
            source: descriptor.source,
            expectedDurationSeconds: descriptor.expectedDurationSeconds,
            outputSampleRate: dspGraph.processingSampleRate,
            outputChannelCount: dspGraph.processingChannelCount,
            initialPrimeSeconds: initialPrimeSeconds,
            sessionConfiguration: streamSessionConfiguration,
            callbacks: callbacks
        )
    }

    private func handleReaderReady(
        resolvedDuration: Double?,
        descriptor: QueuePlayerItemDescriptor,
        readerId: UUID
    ) {
        if readerId == standbyReaderId, standbyReader != nil {
            standbyIsReady = true
            if let resolvedDuration, resolvedDuration.isFinite, resolvedDuration > 0 {
                standbyDurationSeconds = resolvedDuration
            }
            preScheduleStandbyBuffersIfPossible()
            return
        }

        guard readerId == activeReaderId,
              activeReader != nil,
              currentDescriptor?.id == descriptor.id
        else {
            return
        }

        if let resolvedDuration, resolvedDuration.isFinite, resolvedDuration > 0 {
            durationSeconds = resolvedDuration
        }

        isWaitingForInitialReady = false

        guard shouldBePlaying else {
            scheduleAvailableBuffersOnActiveSlot()
            onEvent?(.statusChanged(.paused))
            return
        }

        do {
            try dspGraph.startIfNeeded()
        } catch {
            handleFailure(message: "Unable to start audio playback on this device.", for: descriptor)
            return
        }

        scheduleAvailableBuffersOnActiveSlot()
        if inFlightBuffers > 0 {
            dspGraph.play(slot: activeSlot)
            enterPlayingState()
        } else if activeReader?.hasDrainedToEOF == true {
            handleActiveTrackReachedEnd()
        }
    }

    private func handleReaderBuffersAvailable(readerId: UUID) {
        if readerId == standbyReaderId, standbyReader != nil {
            preScheduleStandbyBuffersIfPossible()
            return
        }

        guard readerId == activeReaderId, activeReader != nil, currentDescriptor != nil else {
            return
        }

        scheduleAvailableBuffersOnActiveSlot()

        if shouldBePlaying && !isWaitingForInitialReady && !isPlaying && inFlightBuffers > 0 {
            do {
                try dspGraph.startIfNeeded()
                dspGraph.play(slot: activeSlot)
                enterPlayingState()
            } catch {
                if let descriptor = currentDescriptor {
                    handleFailure(message: "Unable to resume audio playback on this device.", for: descriptor)
                }
            }
        }
    }

    private func handleReaderDurationResolved(
        _ resolvedDuration: Double,
        readerId: UUID
    ) {
        guard resolvedDuration.isFinite && resolvedDuration > 0 else { return }
        if readerId == standbyReaderId, standbyReader != nil {
            standbyDurationSeconds = resolvedDuration
            return
        }
        guard readerId == activeReaderId, activeReader != nil else { return }
        durationSeconds = resolvedDuration
    }

    private func handleReaderEOF(readerId: UUID) {
        if readerId == standbyReaderId, standbyReader != nil {
            standbyIsReady = true
            preScheduleStandbyBuffersIfPossible()
            return
        }
        guard readerId == activeReaderId, activeReader != nil, currentDescriptor != nil else {
            return
        }
        if inFlightBuffers == 0 && !isWaitingForInitialReady {
            handleActiveTrackReachedEnd()
        }
    }

    private func handleReaderFailure(
        message: String,
        descriptor: QueuePlayerItemDescriptor,
        readerId: UUID
    ) {
        if readerId == standbyReaderId, standbyReader != nil {
            // Standby pre-buffer failure is non-fatal to the currently playing track: clear standby cleanly.
            clearStandbyReader()
            return
        }
        guard readerId == activeReaderId, currentDescriptor?.id == descriptor.id else {
            return
        }
        handleFailure(message: message, for: descriptor)
    }

    // MARK: - PCM Buffer Scheduling & Gapless Promotion

    private func scheduleAvailableBuffersOnActiveSlot() {
        guard let reader = activeReader else { return }
        let slot = activeSlot
        let scheduledGeneration = activeGeneration

        while inFlightBuffers < Self.targetInFlightBufferCount,
              let box = reader.dequeuePCMBuffer()
        {
            inFlightBuffers += 1
            dspGraph.scheduleBuffer(box, on: slot) { [weak self] in
                Task { @MainActor [weak self] in
                    self?.handleActiveBufferCompleted(generation: scheduledGeneration)
                }
            }
        }
    }

    private func preScheduleStandbyBuffersIfPossible() {
        guard let reader = standbyReader else { return }
        let standbySlot = activeSlot.other
        let scheduledGeneration = standbyGeneration

        while standbyScheduledBuffers < Self.standbyPreScheduleBufferCount,
              let box = reader.dequeuePCMBuffer()
        {
            standbyScheduledBuffers += 1
            dspGraph.scheduleBuffer(box, on: standbySlot) { [weak self] in
                Task { @MainActor [weak self] in
                    self?.handleActiveBufferCompleted(generation: scheduledGeneration)
                }
            }
        }
    }

    private func handleActiveBufferCompleted(generation: UInt64) {
        guard generation == activeGeneration else {
            return
        }
        inFlightBuffers = max(0, inFlightBuffers - 1)
        scheduleAvailableBuffersOnActiveSlot()

        guard inFlightBuffers == 0 else {
            return
        }

        if activeReader?.hasDrainedToEOF == true {
            handleActiveTrackReachedEnd()
        } else if shouldBePlaying && isPlaying {
            enterBufferingState()
        }
    }

    private func handleActiveTrackReachedEnd() {
        guard !hasHandledEndForActiveGeneration,
              let finishedDescriptor = currentDescriptor
        else {
            return
        }
        hasHandledEndForActiveGeneration = true
        stopTimeTicker()

        let renderedEnd = computeCurrentMediaSeconds()
        let endTime = max(renderedEnd, durationSeconds > 0 ? durationSeconds : finishedDescriptor.expectedDurationSeconds)

        // Gapless handoff when a pre-buffered standby track is ready and SleepTimer isn't pausing at item end.
        if !pauseAtItemEnd,
           shouldBePlaying,
           let nextDescriptor = prebufferedNextDescriptor,
           nextDescriptor.source.isPlayable,
           let nextReader = standbyReader
        {
            let outgoingSlot = activeSlot
            let incomingSlot = activeSlot.other
            let promotedGeneration = standbyGeneration
            let promotedInFlight = standbyScheduledBuffers
            let promotedDuration = standbyDurationSeconds ?? nextDescriptor.expectedDurationSeconds

            dspGraph.stop(slot: outgoingSlot)
            cleanupBox.promoteStandbyToActive()

            activeSlot = incomingSlot
            activeReader = nextReader
            activeReaderId = standbyReaderId
            activeGeneration = promotedGeneration
            inFlightBuffers = promotedInFlight
            hasHandledEndForActiveGeneration = false

            standbyReader = nil
            standbyReaderId = nil
            standbyGeneration = 0
            standbyScheduledBuffers = 0
            standbyIsReady = false
            standbyDurationSeconds = nil

            currentDescriptor = nextDescriptor
            prebufferedNextDescriptor = nil
            playbackBaseSeconds = 0
            currentTimeSeconds = 0
            durationSeconds = max(0, promotedDuration)
            isWaitingForInitialReady = (inFlightBuffers == 0 && !nextReader.isReadyToPlay)

            // Top up active slot from promoted reader and start playing immediately on the pre-primed node!
            scheduleAvailableBuffersOnActiveSlot()
            if inFlightBuffers > 0 {
                isWaitingForInitialReady = false
                do {
                    try dspGraph.startIfNeeded()
                    dspGraph.play(slot: activeSlot)
                    isPlaying = true
                    isBuffering = false
                    playbackAnchor = PlaybackTimeAnchor(
                        anchorMediaSeconds: 0,
                        anchorUptimeSeconds: monotonicNow(),
                        isPlaying: true,
                        playbackRate: 1.0,
                        durationSeconds: durationSeconds
                    )
                    startTimeTicker()
                } catch {
                    isPlaying = false
                }
            } else {
                isPlaying = false
                playbackAnchor = PlaybackTimeAnchor(
                    anchorMediaSeconds: 0,
                    anchorUptimeSeconds: monotonicNow(),
                    isPlaying: false,
                    playbackRate: 0,
                    durationSeconds: durationSeconds
                )
            }

            // Emit `.itemDidPlayToEnd` + `.currentItemChanged` once each so HumAudioEngine adopts seamlessly.
            onEvent?(.itemDidPlayToEnd(descriptor: finishedDescriptor, endTimeSeconds: endTime))
            onEvent?(.currentItemChanged(descriptor: nextDescriptor))
            return
        }

        // Standard track completion (no gapless next item or pauseAtItemEnd enabled).
        dspGraph.stop(slot: activeSlot)
        isPlaying = false
        isBuffering = false
        currentTimeSeconds = endTime
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: endTime,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds
        )
        onEvent?(.itemDidPlayToEnd(descriptor: finishedDescriptor, endTimeSeconds: endTime))
    }

    // MARK: - Transport States, 10Hz Playhead Ticker & Route Recovery

    private func enterPlayingState() {
        let nowMedia = computeCurrentMediaSeconds()
        currentTimeSeconds = nowMedia
        isPlaying = true
        isBuffering = false
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: nowMedia,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: true,
            playbackRate: 1.0,
            durationSeconds: durationSeconds
        )
        onEvent?(.statusChanged(.playing))
        onEvent?(
            .timeUpdated(
                currentTime: nowMedia,
                duration: durationSeconds,
                playbackRate: 1.0,
                anchor: playbackAnchor
            )
        )
        startTimeTicker()
    }

    private func enterBufferingState() {
        let frozen = computeCurrentMediaSeconds()
        currentTimeSeconds = frozen
        isPlaying = false
        isBuffering = true
        stopTimeTicker()
        dspGraph.pause(slot: activeSlot)
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: frozen,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds
        )
        onEvent?(.statusChanged(.buffering))
        onEvent?(
            .timeUpdated(
                currentTime: frozen,
                duration: durationSeconds,
                playbackRate: 0,
                anchor: playbackAnchor
            )
        )
    }

    private func handleFailure(message: String, for descriptor: QueuePlayerItemDescriptor) {
        shouldBePlaying = false
        isPlaying = false
        isBuffering = false
        isWaitingForInitialReady = false
        stopTimeTicker()
        dspGraph.stop(slot: activeSlot)

        let frozen = computeCurrentMediaSeconds()
        currentTimeSeconds = frozen
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: frozen,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds
        )

        onEvent?(.statusChanged(.failed))
        onEvent?(.itemFailed(descriptor: descriptor, message: message))
    }

    private func handleDSPConfigurationChange() {
        guard currentDescriptor != nil else { return }
        let resumeTime = computeCurrentMediaSeconds()
        stopTimeTicker()
        dspGraph.stop(slot: activeSlot)
        dspGraph.stop(slot: activeSlot.other)
        activeGeneration = allocateGeneration()
        inFlightBuffers = 0
        standbyScheduledBuffers = 0
        playbackBaseSeconds = resumeTime
        currentTimeSeconds = resumeTime
        isPlaying = false

        if standbyReader != nil {
            standbyGeneration = allocateGeneration()
            preScheduleStandbyBuffersIfPossible()
        }

        guard shouldBePlaying && !isWaitingForInitialReady else {
            return
        }

        // Route switch (e.g. AirPods <-> CarPlay) stops AVAudioEngine; restart cleanly and resume.
        do {
            try dspGraph.startIfNeeded()
            scheduleAvailableBuffersOnActiveSlot()
            if inFlightBuffers > 0 {
                dspGraph.play(slot: activeSlot)
                enterPlayingState()
            } else {
                isWaitingForInitialReady = true
                activeReader?.seek(toSeconds: resumeTime)
                enterBufferingState()
            }
        } catch {
            enterBufferingState()
        }
    }

    private func startTimeTicker() {
        stopTimeTicker()
        let intervalNs = UInt64(Self.periodicTimeObserverIntervalSeconds * 1_000_000_000)
        let task = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: intervalNs)
                if Task.isCancelled { break }
                guard let self, self.isPlaying else { break }
                self.emitPeriodicTimeTick()
            }
        }
        timeTickerTaskBox.replace(with: task)
    }

    private func stopTimeTicker() {
        timeTickerTaskBox.cancel()
    }

    private func emitPeriodicTimeTick() {
        guard currentDescriptor != nil else { return }
        let mediaSeconds = computeCurrentMediaSeconds()
        let effectiveDuration = durationSeconds > 0
            ? durationSeconds
            : (currentDescriptor?.expectedDurationSeconds ?? 0)
        currentTimeSeconds = mediaSeconds

        let rate: Double = isPlaying ? 1.0 : 0.0
        let anchor = PlaybackTimeAnchor(
            anchorMediaSeconds: mediaSeconds,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: isPlaying,
            playbackRate: rate,
            durationSeconds: effectiveDuration
        )
        playbackAnchor = anchor
        onEvent?(
            .timeUpdated(
                currentTime: mediaSeconds,
                duration: effectiveDuration,
                playbackRate: rate,
                anchor: anchor
            )
        )
    }

    private func computeCurrentMediaSeconds() -> Double {
        let raw: Double
        if let rendered = dspGraph.renderedSeconds(for: activeSlot), rendered.isFinite {
            raw = playbackBaseSeconds + max(0, rendered)
        } else {
            raw = currentTimeSeconds
        }
        let nonNegative = raw.isFinite ? max(0, raw) : currentTimeSeconds
        if durationSeconds > 0 {
            return min(nonNegative, durationSeconds)
        }
        return nonNegative
    }

    // MARK: - Cleanup Helpers

    private func allocateGeneration() -> UInt64 {
        let gen = nextGenerationCounter
        nextGenerationCounter &+= 1
        return gen
    }

    private func clearStandbyReader() {
        standbyGeneration = 0
        standbyScheduledBuffers = 0
        standbyIsReady = false
        standbyDurationSeconds = nil
        prebufferedNextDescriptor = nil
        standbyReader = nil
        standbyReaderId = nil
        cleanupBox.setStandby(nil)
        dspGraph.stop(slot: activeSlot.other)
    }

    private func tearDownReadersAndNodes(clearSpoolDirectory: Bool) {
        stopTimeTicker()
        activeGeneration = allocateGeneration()
        standbyGeneration = 0
        inFlightBuffers = 0
        standbyScheduledBuffers = 0
        standbyIsReady = false
        standbyDurationSeconds = nil

        activeReader = nil
        activeReaderId = nil
        standbyReader = nil
        standbyReaderId = nil
        cleanupBox.closeAll()
        dspGraph.stop(slot: .primary)
        dspGraph.stop(slot: .secondary)

        if clearSpoolDirectory {
            ProgressiveAudioStreamReader.purgeAllTemporarySpoolFiles()
        }
    }
}
