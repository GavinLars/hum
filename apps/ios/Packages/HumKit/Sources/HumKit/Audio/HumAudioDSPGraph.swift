import AudioToolbox
import AVFoundation
import Foundation

/// Identifies which of the two connected `AVAudioPlayerNode` slots is active vs pre-primed
/// for gapless next-track handoff.
public enum DSPPlayerSlot: String, Equatable, Hashable, Sendable {
    case primary
    case secondary

    public var other: DSPPlayerSlot {
        switch self {
        case .primary: return .secondary
        case .secondary: return .primary
        }
    }
}

/// Single-owner transfer box for passing freshly decoded `AVAudioPCMBuffer` instances across
/// concurrency boundaries cleanly under Swift 6 strict concurrency (`SWIFT_STRICT_CONCURRENCY = complete`).
public final class PCMBufferTransferBox: @unchecked Sendable {
    public let buffer: AVAudioPCMBuffer

    public init(_ buffer: AVAudioPCMBuffer) {
        self.buffer = buffer
    }
}

/// Read-only inspection snapshot of a single `AVAudioUnitEQ` band for diagnostics & unit tests.
public struct DSPEqBandSnapshot: Equatable, Sendable {
    public let key: EqBandKey
    public let frequencyHz: Float
    public let filterType: EqFilterType
    public let bandwidthOctaves: Float
    public let gainDb: Float
    public let isBypassed: Bool

    public init(
        key: EqBandKey,
        frequencyHz: Float,
        filterType: EqFilterType,
        bandwidthOctaves: Float,
        gainDb: Float,
        isBypassed: Bool
    ) {
        self.key = key
        self.frequencyHz = frequencyHz
        self.filterType = filterType
        self.bandwidthOctaves = bandwidthOctaves
        self.gainDb = gainDb
        self.isBypassed = isBypassed
    }
}

/// Read-only inspection snapshot of the safety peak limiter (`kAudioUnitSubType_DynamicsProcessor`).
public struct DSPLimiterSnapshot: Equatable, Sendable {
    public let thresholdDb: Float
    public let headRoomDb: Float
    public let attackTimeSeconds: Float
    public let releaseTimeSeconds: Float
    public let overallGainDb: Float

    public init(
        thresholdDb: Float,
        headRoomDb: Float,
        attackTimeSeconds: Float,
        releaseTimeSeconds: Float,
        overallGainDb: Float
    ) {
        self.thresholdDb = thresholdDb
        self.headRoomDb = headRoomDb
        self.attackTimeSeconds = attackTimeSeconds
        self.releaseTimeSeconds = releaseTimeSeconds
        self.overallGainDb = overallGainDb
    }
}

/// Narrow `@MainActor` seam over `HumAudioDSPGraph` so `AVAudioEngineBackend` can run against the
/// real CoreAudio/AVAudioEngine DSP graph in production and deterministic doubles in unit tests.
@MainActor
public protocol AudioDSPGraphControlling: AnyObject {
    var processingSampleRate: Double { get }
    var processingChannelCount: AVAudioChannelCount { get }
    var isEngineRunning: Bool { get }
    var currentEq: EffectiveEqResult { get }
    var onConfigurationChange: (@MainActor () -> Void)? { get set }

    func startIfNeeded() throws
    func pauseEngine()
    func play(slot: DSPPlayerSlot)
    func pause(slot: DSPPlayerSlot)
    func stop(slot: DSPPlayerSlot)
    func isPlaying(slot: DSPPlayerSlot) -> Bool
    func scheduleBuffer(
        _ box: PCMBufferTransferBox,
        on slot: DSPPlayerSlot,
        completion: @escaping @Sendable () -> Void
    )
    func renderedSeconds(for slot: DSPPlayerSlot) -> Double?
    func applyEq(_ result: EffectiveEqResult, rampDuration: TimeInterval)
    func handleInterruptionBegan()
    func handleInterruptionEnded(shouldResume: Bool) throws
    func rebuildAfterMediaServicesReset()
}

public extension AudioDSPGraphControlling {
    func applyEq(_ result: EffectiveEqResult) {
        applyEq(result, rampDuration: HumAudioDSPGraph.defaultGainRampDuration)
    }
}

/// Lock-protected container holding the underlying `AVAudioEngine` and nodes so cleanup in `deinit`
/// never accesses `@MainActor`-isolated state under Swift 6 strict concurrency.
private final class AudioEngineNodeContainer: @unchecked Sendable {
    let engine: AVAudioEngine
    let primaryPlayerNode: AVAudioPlayerNode
    let secondaryPlayerNode: AVAudioPlayerNode
    let inputMixer: AVAudioMixerNode
    let eqNode: AVAudioUnitEQ
    let limiterNode: AVAudioUnitEffect

    init() {
        self.engine = AVAudioEngine()
        self.primaryPlayerNode = AVAudioPlayerNode()
        self.secondaryPlayerNode = AVAudioPlayerNode()
        self.inputMixer = AVAudioMixerNode()
        self.eqNode = AVAudioUnitEQ(numberOfBands: EffectiveEqCalculator.bandDefinitions.count)

        let limiterDesc = AudioComponentDescription(
            componentType: kAudioUnitType_Effect,
            componentSubType: kAudioUnitSubType_DynamicsProcessor,
            componentManufacturer: kAudioUnitManufacturer_Apple,
            componentFlags: 0,
            componentFlagsMask: 0
        )
        self.limiterNode = AVAudioUnitEffect(audioComponentDescription: limiterDesc)
    }

    deinit {
        primaryPlayerNode.stop()
        secondaryPlayerNode.stop()
        if engine.isRunning {
            engine.stop()
        }
    }
}

/// Native `AVAudioEngine` DSP graph powering `hum`'s unified iOS playback engine:
/// ```
/// primaryPlayerNode  ──┐
///                      ├──► inputMixer ──► AVAudioUnitEQ (5 bands + globalGain)
/// secondaryPlayerNode ─┘                    ──► DynamicsProcessor (-0.3 dBFS peak limiter)
///                                           ──► mainMixerNode ──► outputNode
/// ```
/// - Exact 5-band EQ topology matching `@hum/domain/src/eq.ts` (`60 Hz` lowShelf, `230 Hz`/`910 Hz`/
///   `3600 Hz` parametric `Q = 1.1`, `14 kHz` highShelf)
/// - Live `globalGain` applying combined preamp + `-11 LUFS` loudness normalization with pop-free ramping
/// - Transparent `-0.3 dBFS` safety peak limiter (`kAudioUnitSubType_DynamicsProcessor`) preventing
///   digital clipping on AirPods / CarPlay when boosting bass or treble
/// - Resilient recovery across `AVAudioEngineConfigurationChange`, `AVAudioSession` interruptions,
///   and `mediaServicesWereReset`.
@MainActor
public final class HumAudioDSPGraph: AudioDSPGraphControlling {
    public nonisolated static let defaultSampleRate: Double = 48_000
    public nonisolated static let defaultChannelCount: AVAudioChannelCount = 2
    public nonisolated static let defaultGainRampDuration: TimeInterval = 0.025

    /// Safety peak limiter parameters (`-0.3 dBFS` ceiling, fast 1 ms attack, 50 ms release).
    public nonisolated static let safetyLimiterThresholdDb: Float = -0.3
    public nonisolated static let safetyLimiterHeadRoomDb: Float = 0.1
    public nonisolated static let safetyLimiterAttackSeconds: Float = 0.001
    public nonisolated static let safetyLimiterReleaseSeconds: Float = 0.05
    public nonisolated static let safetyLimiterOverallGainDb: Float = 0.0

    public let processingSampleRate: Double
    public let processingChannelCount: AVAudioChannelCount
    public let isOfflineManualRendering: Bool

    public private(set) var currentEq: EffectiveEqResult = .flat
    public var onConfigurationChange: (@MainActor () -> Void)?

    public var isEngineRunning: Bool {
        container.engine.isRunning
    }

    public var currentGlobalGainDb: Float {
        container.eqNode.globalGain
    }

    public var isEqBypassed: Bool {
        container.eqNode.bypass
    }

    /// Canonical float32 non-interleaved PCM format expected on both `AVAudioPlayerNode` inputs.
    public var processingFormat: AVAudioFormat {
        AVAudioFormat(
            standardFormatWithSampleRate: processingSampleRate,
            channels: processingChannelCount
        )!
    }

    private var container: AudioEngineNodeContainer
    private let notificationCenter: NotificationCenter
    private let notificationBag: NotificationObserverBag
    private let gainRampTaskBox = CancellableTaskBox()
    private let offlineMaxFrameCount: AVAudioFrameCount

    /// Initializes the DSP graph in realtime hardware output mode (production iOS/macOS).
    public init(
        sampleRate: Double = HumAudioDSPGraph.defaultSampleRate,
        channelCount: AVAudioChannelCount = HumAudioDSPGraph.defaultChannelCount,
        notificationCenter: NotificationCenter = .default
    ) {
        self.processingSampleRate = sampleRate
        self.processingChannelCount = channelCount
        self.isOfflineManualRendering = false
        self.offlineMaxFrameCount = 4096
        self.notificationCenter = notificationCenter
        self.notificationBag = NotificationObserverBag(center: notificationCenter)
        self.container = AudioEngineNodeContainer()

        assembleGraph()
        installConfigurationObserver()
    }

    /// Initializes the DSP graph in deterministic offline manual-rendering mode so unit tests can
    /// exercise the real `AVAudioEngine`, 5-band `AVAudioUnitEQ`, and `-0.3 dBFS` peak limiter on
    /// headless CI runners with zero audio hardware.
    public init(
        offlineSampleRate: Double = HumAudioDSPGraph.defaultSampleRate,
        offlineChannelCount: AVAudioChannelCount = HumAudioDSPGraph.defaultChannelCount,
        maxFrameCount: AVAudioFrameCount = 4096,
        notificationCenter: NotificationCenter = .default
    ) throws {
        self.processingSampleRate = offlineSampleRate
        self.processingChannelCount = offlineChannelCount
        self.isOfflineManualRendering = true
        self.offlineMaxFrameCount = maxFrameCount
        self.notificationCenter = notificationCenter
        self.notificationBag = NotificationObserverBag(center: notificationCenter)
        self.container = AudioEngineNodeContainer()

        assembleGraph()
        try container.engine.enableManualRenderingMode(
            .offline,
            format: processingFormat,
            maximumFrameCount: maxFrameCount
        )
        configureLimiterParameters()
        installConfigurationObserver()
    }

    // MARK: - Engine Lifecycle

    public func startIfNeeded() throws {
        if container.engine.isRunning {
            return
        }
        container.engine.prepare()
        try container.engine.start()
        configureLimiterParameters()
    }

    public func pauseEngine() {
        gainRampTaskBox.cancel()
        if container.engine.isRunning {
            container.engine.pause()
        }
    }

    // MARK: - Dual Player Slot Control

    public func play(slot: DSPPlayerSlot) {
        let node = playerNode(for: slot)
        if !node.isPlaying {
            node.play()
        }
    }

    public func pause(slot: DSPPlayerSlot) {
        let node = playerNode(for: slot)
        if node.isPlaying {
            node.pause()
        }
    }

    public func stop(slot: DSPPlayerSlot) {
        playerNode(for: slot).stop()
    }

    public func isPlaying(slot: DSPPlayerSlot) -> Bool {
        playerNode(for: slot).isPlaying
    }

    public func scheduleBuffer(
        _ box: PCMBufferTransferBox,
        on slot: DSPPlayerSlot,
        completion: @escaping @Sendable () -> Void
    ) {
        let node = playerNode(for: slot)
        node.scheduleBuffer(box.buffer, completionCallbackType: .dataPlayedBack) { _ in
            completion()
        }
    }

    /// Computes monotonic rendered playback time (seconds since last `stop(slot:)`) from the
    /// player node's hardware render clock (`lastRenderTime` -> `playerTime(forNodeTime:)`).
    public func renderedSeconds(for slot: DSPPlayerSlot) -> Double? {
        let node = playerNode(for: slot)
        guard let nodeTime = node.lastRenderTime,
              nodeTime.isSampleTimeValid,
              let playerTime = node.playerTime(forNodeTime: nodeTime),
              playerTime.sampleRate > 0
        else {
            return nil
        }
        let seconds = Double(playerTime.sampleTime) / playerTime.sampleRate
        return seconds.isFinite ? max(0, seconds) : nil
    }

    /// Renders `frameCount` frames in offline manual-rendering mode (used by unit tests to verify
    /// real EQ / limiter / playback output without hardware audio devices).
    public func renderOffline(frameCount: AVAudioFrameCount) throws -> (status: AVAudioEngineManualRenderingStatus, buffer: AVAudioPCMBuffer) {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: processingFormat, frameCapacity: frameCount) else {
            throw NSError(
                domain: "com.hum.dsp",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: "Unable to allocate offline PCM render buffer."]
            )
        }
        let status = try container.engine.renderOffline(frameCount, to: buffer)
        return (status, buffer)
    }

    // MARK: - Live EQ & Loudness Application

    /// Applies the computed 5-band EQ curve and combined preamp + `-11 LUFS` loudness gain.
    /// Smoothly ramps `globalGain` over `rampDuration` (default `25 ms`) while running to prevent
    /// audible clicks or pops on track switches and slider drags.
    public func applyEq(_ result: EffectiveEqResult, rampDuration: TimeInterval = HumAudioDSPGraph.defaultGainRampDuration) {
        currentEq = result
        let eqNode = container.eqNode

        if result.isBypassed {
            eqNode.bypass = true
            for band in eqNode.bands {
                band.gain = 0
            }
            applyGlobalGain(0, rampDuration: rampDuration)
            return
        }

        eqNode.bypass = false
        let definitions = EffectiveEqCalculator.bandDefinitions
        let gains = result.bands.orderedGains

        for index in 0 ..< min(eqNode.bands.count, definitions.count) {
            let def = definitions[index]
            let params = eqNode.bands[index]
            params.filterType = Self.avFilterType(for: def.filterType)
            params.frequency = Float(def.frequencyHz)
            params.bandwidth = EffectiveEqCalculator.bandwidthOctaves(forQ: def.q)
            params.gain = Float(EffectiveEqCalculator.clampEqDb(gains[index]))
            params.bypass = false
        }

        let targetGlobalGain = Float(EffectiveEqCalculator.clampEqDb(result.preampDb))
        applyGlobalGain(targetGlobalGain, rampDuration: rampDuration)
    }

    // MARK: - Interruption, Route Change & Media Reset Recovery

    public func handleInterruptionBegan() {
        gainRampTaskBox.cancel()
        container.primaryPlayerNode.pause()
        container.secondaryPlayerNode.pause()
        if container.engine.isRunning {
            container.engine.pause()
        }
    }

    public func handleInterruptionEnded(shouldResume: Bool) throws {
        guard shouldResume else {
            return
        }
        try startIfNeeded()
    }

    /// Completely tears down and rebuilds the `AVAudioEngine` graph after iOS
    /// `AVAudioSession.mediaServicesWereResetNotification`, preserving the active EQ curve and
    /// safety peak limiter configuration.
    public func rebuildAfterMediaServicesReset() {
        gainRampTaskBox.cancel()
        notificationBag.removeAll()

        container.primaryPlayerNode.stop()
        container.secondaryPlayerNode.stop()
        if container.engine.isRunning {
            container.engine.stop()
        }

        container = AudioEngineNodeContainer()
        assembleGraph()
        if isOfflineManualRendering {
            try? container.engine.enableManualRenderingMode(
                .offline,
                format: processingFormat,
                maximumFrameCount: offlineMaxFrameCount
            )
            configureLimiterParameters()
        }
        installConfigurationObserver()
        applyEq(currentEq, rampDuration: 0)
    }

    // MARK: - Inspection Helpers

    public func eqBandSnapshots() -> [DSPEqBandSnapshot] {
        let definitions = EffectiveEqCalculator.bandDefinitions
        let eqBands = container.eqNode.bands
        return (0 ..< min(definitions.count, eqBands.count)).map { index in
            let def = definitions[index]
            let params = eqBands[index]
            return DSPEqBandSnapshot(
                key: def.key,
                frequencyHz: params.frequency,
                filterType: Self.domainFilterType(for: params.filterType),
                bandwidthOctaves: params.bandwidth,
                gainDb: params.gain,
                isBypassed: params.bypass
            )
        }
    }

    public func limiterSnapshot() -> DSPLimiterSnapshot {
        let unit = container.limiterNode.audioUnit
        return DSPLimiterSnapshot(
            thresholdDb: readLimiterParameter(unit: unit, paramID: AudioUnitParameterID(kDynamicsProcessorParam_Threshold)),
            headRoomDb: readLimiterParameter(unit: unit, paramID: AudioUnitParameterID(kDynamicsProcessorParam_HeadRoom)),
            attackTimeSeconds: readLimiterParameter(unit: unit, paramID: AudioUnitParameterID(kDynamicsProcessorParam_AttackTime)),
            releaseTimeSeconds: readLimiterParameter(unit: unit, paramID: AudioUnitParameterID(kDynamicsProcessorParam_ReleaseTime)),
            overallGainDb: readLimiterParameter(unit: unit, paramID: AudioUnitParameterID(kDynamicsProcessorParam_OverallGain))
        )
    }

    // MARK: - Private Graph Assembly & Parameters

    private func playerNode(for slot: DSPPlayerSlot) -> AVAudioPlayerNode {
        switch slot {
        case .primary: return container.primaryPlayerNode
        case .secondary: return container.secondaryPlayerNode
        }
    }

    private func assembleGraph() {
        let engine = container.engine
        let format = processingFormat

        engine.attach(container.primaryPlayerNode)
        engine.attach(container.secondaryPlayerNode)
        engine.attach(container.inputMixer)
        engine.attach(container.eqNode)
        engine.attach(container.limiterNode)

        engine.connect(container.primaryPlayerNode, to: container.inputMixer, format: format)
        engine.connect(container.secondaryPlayerNode, to: container.inputMixer, format: format)
        engine.connect(container.inputMixer, to: container.eqNode, format: format)
        engine.connect(container.eqNode, to: container.limiterNode, format: format)
        engine.connect(container.limiterNode, to: engine.mainMixerNode, format: format)
        if isOfflineManualRendering {
            engine.connect(engine.mainMixerNode, to: engine.outputNode, format: format)
        } else {
            // Leave format `nil` on outputNode so AVAudioEngine automatically adapts to hardware
            // route sample rates (e.g., 44.1 kHz / 48 kHz AirPods, CarPlay, USB DAC).
            engine.connect(engine.mainMixerNode, to: engine.outputNode, format: nil)
        }

        configureEqDefaults()
        configureLimiterParameters()
    }

    private func configureEqDefaults() {
        let definitions = EffectiveEqCalculator.bandDefinitions
        let eqNode = container.eqNode
        for index in 0 ..< min(eqNode.bands.count, definitions.count) {
            let def = definitions[index]
            let params = eqNode.bands[index]
            params.filterType = Self.avFilterType(for: def.filterType)
            params.frequency = Float(def.frequencyHz)
            params.bandwidth = EffectiveEqCalculator.bandwidthOctaves(forQ: def.q)
            params.gain = 0
            params.bypass = false
        }
        eqNode.globalGain = 0
        eqNode.bypass = false
    }

    private func configureLimiterParameters() {
        let unit = container.limiterNode.audioUnit
        AudioUnitSetParameter(
            unit,
            AudioUnitParameterID(kDynamicsProcessorParam_Threshold),
            kAudioUnitScope_Global,
            0,
            Self.safetyLimiterThresholdDb,
            0
        )
        AudioUnitSetParameter(
            unit,
            AudioUnitParameterID(kDynamicsProcessorParam_HeadRoom),
            kAudioUnitScope_Global,
            0,
            Self.safetyLimiterHeadRoomDb,
            0
        )
        AudioUnitSetParameter(
            unit,
            AudioUnitParameterID(kDynamicsProcessorParam_ExpansionRatio),
            kAudioUnitScope_Global,
            0,
            1.0,
            0
        )
        AudioUnitSetParameter(
            unit,
            AudioUnitParameterID(kDynamicsProcessorParam_AttackTime),
            kAudioUnitScope_Global,
            0,
            Self.safetyLimiterAttackSeconds,
            0
        )
        AudioUnitSetParameter(
            unit,
            AudioUnitParameterID(kDynamicsProcessorParam_ReleaseTime),
            kAudioUnitScope_Global,
            0,
            Self.safetyLimiterReleaseSeconds,
            0
        )
        AudioUnitSetParameter(
            unit,
            AudioUnitParameterID(kDynamicsProcessorParam_OverallGain),
            kAudioUnitScope_Global,
            0,
            Self.safetyLimiterOverallGainDb,
            0
        )
    }

    private func readLimiterParameter(unit: AudioUnit, paramID: AudioUnitParameterID) -> Float {
        var value: AudioUnitParameterValue = 0
        let status = AudioUnitGetParameter(unit, paramID, kAudioUnitScope_Global, 0, &value)
        return status == noErr ? value : .nan
    }

    private func applyGlobalGain(_ targetDb: Float, rampDuration: TimeInterval) {
        gainRampTaskBox.cancel()
        let eqNode = container.eqNode
        let startDb = eqNode.globalGain

        guard container.engine.isRunning,
              !isOfflineManualRendering,
              rampDuration > 0.001,
              abs(targetDb - startDb) > 0.05
        else {
            eqNode.globalGain = targetDb
            return
        }

        let steps = 8
        let stepDurationNs = UInt64((rampDuration / Double(steps)) * 1_000_000_000)
        let delta = targetDb - startDb

        let task = Task { @MainActor [weak self] in
            for step in 1 ... steps {
                if Task.isCancelled { return }
                let fraction = Float(step) / Float(steps)
                self?.container.eqNode.globalGain = startDb + delta * fraction
                if step < steps {
                    try? await Task.sleep(nanoseconds: stepDurationNs)
                }
            }
            if !Task.isCancelled {
                self?.container.eqNode.globalGain = targetDb
            }
        }
        gainRampTaskBox.replace(with: task)
    }

    private func installConfigurationObserver() {
        let observedEngine = container.engine
        let token = notificationCenter.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: observedEngine,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.configureLimiterParameters()
                self.applyEq(self.currentEq, rampDuration: 0)
                self.onConfigurationChange?()
            }
        }
        notificationBag.add(token)
    }

    private static func avFilterType(for type: EqFilterType) -> AVAudioUnitEQFilterType {
        switch type {
        case .lowshelf: return .lowShelf
        case .peaking: return .parametric
        case .highshelf: return .highShelf
        }
    }

    private static func domainFilterType(for type: AVAudioUnitEQFilterType) -> EqFilterType {
        switch type {
        case .lowShelf: return .lowshelf
        case .highShelf: return .highshelf
        default: return .peaking
        }
    }
}
