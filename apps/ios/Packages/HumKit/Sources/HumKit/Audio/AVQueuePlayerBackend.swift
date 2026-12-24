import AVFoundation
import Foundation

/// High-level playback transport state reported by `QueuePlayerBackend` and `HumAudioEngine`.
public enum QueuePlayerStatus: String, Equatable, Sendable {
    case idle
    case loading
    case playing
    case paused
    case buffering
    case failed
}

/// Immutable descriptor tying an `AVPlayerItem` instance back to its `Track` ID and resolved source.
public struct QueuePlayerItemDescriptor: Equatable, Sendable {
    public let id: UUID
    public let trackId: String
    public let source: ResolvedPlaybackSource
    public let expectedDurationSeconds: Double

    public init(
        id: UUID = UUID(),
        trackId: String,
        source: ResolvedPlaybackSource,
        expectedDurationSeconds: Double
    ) {
        self.id = id
        self.trackId = trackId
        self.source = source
        self.expectedDurationSeconds = expectedDurationSeconds
    }

    public func matchesMedia(of other: QueuePlayerItemDescriptor) -> Bool {
        trackId == other.trackId && source == other.source
    }
}

/// Monotonic playback timing anchor captured from `AVQueuePlayer` (10Hz periodic observer, seek,
/// or playback-state transition) so 60–120Hz UI views (such as synced `Lyrics`) can smoothly
/// interpolate the playhead without flooding `@Observable` mutations.
public struct PlaybackTimeAnchor: Equatable, Sendable {
    public let anchorMediaSeconds: Double
    public let anchorUptimeSeconds: TimeInterval
    public let isPlaying: Bool
    public let playbackRate: Double
    public let durationSeconds: Double

    public static let zero = PlaybackTimeAnchor()

    public init(
        anchorMediaSeconds: Double = 0,
        anchorUptimeSeconds: TimeInterval = 0,
        isPlaying: Bool = false,
        playbackRate: Double = 0,
        durationSeconds: Double = 0
    ) {
        self.anchorMediaSeconds = anchorMediaSeconds.isFinite ? max(0, anchorMediaSeconds) : 0
        self.anchorUptimeSeconds = anchorUptimeSeconds.isFinite ? anchorUptimeSeconds : 0
        self.isPlaying = isPlaying
        self.playbackRate = playbackRate.isFinite ? max(0, playbackRate) : 0
        self.durationSeconds = durationSeconds.isFinite ? max(0, durationSeconds) : 0
    }

    /// Computes the interpolated media playhead position in seconds at `uptimeSeconds`.
    /// - Advances monotonically while `isPlaying == true`.
    /// - Freezes at `anchorMediaSeconds` while paused, loading, or buffering (`isPlaying == false`).
    /// - Clamps negative clock deltas to `0` and clamps the result to `[0, durationSeconds]`.
    public func interpolatedSeconds(atUptime uptimeSeconds: TimeInterval) -> Double {
        guard isPlaying else {
            return clampToDuration(anchorMediaSeconds)
        }
        let effectiveRate = playbackRate > 0 ? playbackRate : 1.0
        let rawDelta = uptimeSeconds - anchorUptimeSeconds
        let safeDelta = rawDelta.isFinite ? max(0, rawDelta) : 0
        return clampToDuration(anchorMediaSeconds + safeDelta * effectiveRate)
    }

    /// Computes effective synced-lyrics time in milliseconds at `uptimeSeconds`, applying
    /// `syncOffsetMs` (positive advances lyrics earlier; negative delays lyrics) and clamping to `>= 0`.
    public func effectiveLyricsTimeMs(
        atUptime uptimeSeconds: TimeInterval,
        syncOffsetMs: Int = 0
    ) -> Int {
        let seconds = interpolatedSeconds(atUptime: uptimeSeconds)
        let rawMs = Int((seconds * 1000.0).rounded(.down)) + syncOffsetMs
        return max(0, rawMs)
    }

    private func clampToDuration(_ value: Double) -> Double {
        let nonNegative = value.isFinite ? max(0, value) : 0
        guard durationSeconds > 0 else {
            return nonNegative
        }
        return min(nonNegative, durationSeconds)
    }
}

/// Events emitted from `QueuePlayerBackend` to `HumAudioEngine` on `@MainActor`.
public enum QueuePlayerEvent: Equatable, Sendable {
    case statusChanged(QueuePlayerStatus)
    case timeUpdated(
        currentTime: Double,
        duration: Double,
        playbackRate: Double,
        anchor: PlaybackTimeAnchor
    )
    case itemDidPlayToEnd(descriptor: QueuePlayerItemDescriptor, endTimeSeconds: Double)
    case currentItemChanged(descriptor: QueuePlayerItemDescriptor?)
    case itemFailed(descriptor: QueuePlayerItemDescriptor, message: String)
}

/// Narrow abstraction over `AVQueuePlayer` so `HumAudioEngine` can be tested deterministically
/// without live network/audio hardware while running natively on `AVFoundation` on iOS.
@MainActor
public protocol QueuePlayerBackend: AnyObject {
    var onEvent: (@MainActor (QueuePlayerEvent) -> Void)? { get set }
    var currentDescriptor: QueuePlayerItemDescriptor? { get }
    var prebufferedNextDescriptor: QueuePlayerItemDescriptor? { get }
    var isPlaying: Bool { get }
    var currentTimeSeconds: Double { get }
    var durationSeconds: Double { get }
    var playbackAnchor: PlaybackTimeAnchor { get }

    func loadAndPlay(
        _ descriptor: QueuePlayerItemDescriptor,
        startAtSeconds: Double?,
        autoPlay: Bool
    )
    func setPrebufferedNext(_ descriptor: QueuePlayerItemDescriptor?)
    func setPauseAtItemEnd(_ shouldPause: Bool)
    func play()
    func pause()
    func seek(toSeconds seconds: Double)
    func stopAndClear()
}

public extension QueuePlayerBackend {
    var playbackAnchor: PlaybackTimeAnchor {
        PlaybackTimeAnchor(
            anchorMediaSeconds: currentTimeSeconds,
            anchorUptimeSeconds: ProcessInfo.processInfo.systemUptime,
            isPlaying: isPlaying,
            playbackRate: isPlaying ? 1.0 : 0.0,
            durationSeconds: durationSeconds
        )
    }
}

/// Lock-protected cleanup container so `AVQueuePlayerBackend` tears down observers cleanly on `deinit`
/// without accessing `@MainActor`-isolated mutable state under Swift strict concurrency.
private final class AVQueuePlayerObserverContainer: @unchecked Sendable {
    private let lock = NSLock()
    private weak var player: AVQueuePlayer?
    private var periodicObserver: Any?
    private var kvoObservations: [NSKeyValueObservation] = []
    private var itemObservations: [NSKeyValueObservation] = []

    init(player: AVQueuePlayer) {
        self.player = player
    }

    deinit {
        tearDownAll()
    }

    func setPeriodicObserver(_ token: Any) {
        lock.lock()
        let old = periodicObserver
        periodicObserver = token
        let p = player
        lock.unlock()
        if let old, let p {
            p.removeTimeObserver(old)
        }
    }

    func addPlayerObservation(_ obs: NSKeyValueObservation) {
        lock.lock()
        kvoObservations.append(obs)
        lock.unlock()
    }

    func replaceItemObservations(_ observations: [NSKeyValueObservation]) {
        lock.lock()
        let previous = itemObservations
        itemObservations = observations
        lock.unlock()
        for obs in previous {
            obs.invalidate()
        }
    }

    func tearDownAll() {
        lock.lock()
        let p = player
        let periodic = periodicObserver
        periodicObserver = nil
        let playerObs = kvoObservations
        kvoObservations = []
        let itemObs = itemObservations
        itemObservations = []
        lock.unlock()

        for obs in itemObs {
            obs.invalidate()
        }
        for obs in playerObs {
            obs.invalidate()
        }
        if let periodic, let p {
            p.removeTimeObserver(periodic)
        }
    }
}

/// Production `AVQueuePlayer` backend using authenticated `AVURLAsset` HTTP headers
/// (`Authorization: Bearer <token>`) for remote streams, local `file://` assets for offline tracks,
/// precise timing (`AVURLAssetPreferPreciseDurationAndTimingKey`) for accurate `256 kbps` AAC scrubbing,
/// and next-item pre-buffering for gapless background transitions.
@MainActor
public final class AVQueuePlayerBackend: QueuePlayerBackend {
    /// 10Hz periodic time observer interval for crisp playhead tracking and drift correction.
    public static let periodicTimeObserverIntervalSeconds: Double = 0.1
    /// Forward buffer target for remote streams: small enough for fast initial start on cached
    /// `206` fast-start M4A streams while keeping a smooth lookahead cushion over Tailscale/cellular.
    public static let remotePreferredForwardBufferDuration: TimeInterval = 5.0

    public var onEvent: (@MainActor (QueuePlayerEvent) -> Void)?

    public private(set) var currentDescriptor: QueuePlayerItemDescriptor?
    public private(set) var prebufferedNextDescriptor: QueuePlayerItemDescriptor?
    public private(set) var currentTimeSeconds: Double = 0
    public private(set) var durationSeconds: Double = 0
    public private(set) var playbackAnchor: PlaybackTimeAnchor = .zero

    public var isPlaying: Bool {
        player.timeControlStatus == .playing || player.rate > 0
    }

    private let player: AVQueuePlayer
    private let monotonicNow: @Sendable () -> TimeInterval
    private let observerContainer: AVQueuePlayerObserverContainer
    private let notificationBag: NotificationObserverBag
    private var descriptorsByItemId: [ObjectIdentifier: QueuePlayerItemDescriptor] = [:]
    private var prebufferedItemId: ObjectIdentifier?

    public init(
        player: AVQueuePlayer = AVQueuePlayer(),
        monotonicNow: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.player = player
        self.monotonicNow = monotonicNow
        self.observerContainer = AVQueuePlayerObserverContainer(player: player)
        self.notificationBag = NotificationObserverBag()
        self.player.automaticallyWaitsToMinimizeStalling = true
        self.player.actionAtItemEnd = .advance
        installObservers()
    }

    public func loadAndPlay(
        _ descriptor: QueuePlayerItemDescriptor,
        startAtSeconds: Double?,
        autoPlay: Bool
    ) {
        guard let item = Self.makePlayerItem(for: descriptor) else {
            onEvent?(.itemFailed(descriptor: descriptor, message: "This track cannot be played right now."))
            return
        }

        player.pause()
        player.removeAllItems()
        descriptorsByItemId.removeAll()
        prebufferedItemId = nil
        prebufferedNextDescriptor = nil

        let itemId = ObjectIdentifier(item)
        descriptorsByItemId[itemId] = descriptor
        currentDescriptor = descriptor
        currentTimeSeconds = max(0, startAtSeconds ?? 0)
        durationSeconds = descriptor.expectedDurationSeconds
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: currentTimeSeconds,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds
        )

        player.insert(item, after: nil)
        attachItemObservers(to: item, descriptor: descriptor)

        if let startAtSeconds, startAtSeconds.isFinite, startAtSeconds > 0 {
            let target = CMTime(seconds: startAtSeconds, preferredTimescale: 600)
            player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
        }

        onEvent?(.statusChanged(autoPlay ? .loading : .paused))
        if autoPlay {
            player.play()
        }
    }

    public func setPrebufferedNext(_ descriptor: QueuePlayerItemDescriptor?) {
        guard let currentItem = player.currentItem else {
            prebufferedNextDescriptor = nil
            prebufferedItemId = nil
            return
        }

        if let descriptor,
           let existing = prebufferedNextDescriptor,
           existing.matchesMedia(of: descriptor),
           let prebufferedItemId,
           player.items().dropFirst().contains(where: { ObjectIdentifier($0) == prebufferedItemId })
        {
            // Keep existing pre-buffered AVPlayerItem intact so buffered data is preserved.
            return
        }

        // Remove any stale trailing items after currentItem.
        let trailingItems = Array(player.items().dropFirst())
        for trailing in trailingItems {
            descriptorsByItemId.removeValue(forKey: ObjectIdentifier(trailing))
            player.remove(trailing)
        }
        prebufferedNextDescriptor = nil
        prebufferedItemId = nil

        guard let descriptor, let nextItem = Self.makePlayerItem(for: descriptor) else {
            return
        }

        let nextItemId = ObjectIdentifier(nextItem)
        descriptorsByItemId[nextItemId] = descriptor
        prebufferedNextDescriptor = descriptor
        prebufferedItemId = nextItemId
        player.insert(nextItem, after: currentItem)
    }

    public func setPauseAtItemEnd(_ shouldPause: Bool) {
        player.actionAtItemEnd = shouldPause ? .pause : .advance
    }

    public func play() {
        player.play()
    }

    public func pause() {
        player.pause()
    }

    public func seek(toSeconds seconds: Double) {
        guard seconds.isFinite else {
            return
        }
        let upperBound = durationSeconds > 0 ? durationSeconds : max(seconds, 0)
        let clamped = min(max(0, seconds), upperBound)
        let target = CMTime(seconds: clamped, preferredTimescale: 600)
        currentTimeSeconds = clamped
        let activelyPlaying = player.timeControlStatus == .playing && player.rate > 0
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: clamped,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: activelyPlaying,
            playbackRate: activelyPlaying ? Double(player.rate) : 0,
            durationSeconds: durationSeconds
        )
        player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.emitCurrentTime()
            }
        }
    }

    public func stopAndClear() {
        player.pause()
        player.removeAllItems()
        observerContainer.replaceItemObservations([])
        descriptorsByItemId.removeAll()
        currentDescriptor = nil
        prebufferedNextDescriptor = nil
        prebufferedItemId = nil
        currentTimeSeconds = 0
        durationSeconds = 0
        playbackAnchor = .zero
        onEvent?(.statusChanged(.idle))
    }

    // MARK: - AVURLAsset Factory

    /// Constructs an `AVPlayerItem` from a `ResolvedPlaybackSource`.
    /// - Remote streams attach `Authorization: Bearer <token>` via `AVURLAssetHTTPHeaderFieldsKey`
    ///   (never embedding tokens in URLs) plus `AVURLAssetPreferPreciseDurationAndTimingKey: true`.
    /// - Local offline files load directly from `file://` URLs with zero HTTP headers.
    public static func makeAVURLAsset(for source: ResolvedPlaybackSource) -> AVURLAsset? {
        switch source {
        case let .localFile(url, _):
            guard url.isFileURL else {
                return nil
            }
            return AVURLAsset(
                url: url,
                options: [AVURLAssetPreferPreciseDurationAndTimingKey: true]
            )
        case let .remoteStream(url, headers, _, _):
            var options: [String: Any] = [
                AVURLAssetPreferPreciseDurationAndTimingKey: true,
            ]
            if !headers.isEmpty {
                options[AudioStreamResolver.avURLAssetHTTPHeaderFieldsKey] = headers
            }
            return AVURLAsset(url: url, options: options)
        case .blockedExplicitInFamilyMode, .missingAuthentication:
            return nil
        }
    }

    public static func preferredForwardBufferDuration(for source: ResolvedPlaybackSource) -> TimeInterval {
        switch source {
        case .localFile:
            return 0
        case .remoteStream:
            return remotePreferredForwardBufferDuration
        case .blockedExplicitInFamilyMode, .missingAuthentication:
            return 0
        }
    }

    private static func makePlayerItem(for descriptor: QueuePlayerItemDescriptor) -> AVPlayerItem? {
        guard let asset = makeAVURLAsset(for: descriptor.source) else {
            return nil
        }
        let item = AVPlayerItem(asset: asset)
        item.preferredForwardBufferDuration = preferredForwardBufferDuration(for: descriptor.source)
        return item
    }

    // MARK: - Observers

    private func installObservers() {
        let interval = CMTime(
            seconds: Self.periodicTimeObserverIntervalSeconds,
            preferredTimescale: 600
        )
        let periodicToken = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.emitCurrentTime()
            }
        }
        observerContainer.setPeriodicObserver(periodicToken)

        let timeControlObs = player.observe(\.timeControlStatus, options: [.new]) { [weak self] player, _ in
            let statusRaw = player.timeControlStatus.rawValue
            Task { @MainActor [weak self] in
                self?.handleTimeControlStatusChange(rawValue: statusRaw)
            }
        }
        observerContainer.addPlayerObservation(timeControlObs)

        let currentItemObs = player.observe(\.currentItem, options: [.new]) { [weak self] _, _ in
            Task { @MainActor [weak self] in
                self?.handleCurrentItemDidChange()
            }
        }
        observerContainer.addPlayerObservation(currentItemObs)

        let didEndToken = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let item = notification.object as? AVPlayerItem else {
                return
            }
            let itemId = ObjectIdentifier(item)
            let rawTime = CMTimeGetSeconds(item.currentTime())
            let rawDuration = CMTimeGetSeconds(item.duration)
            let endTime = rawTime.isFinite && rawTime > 0
                ? rawTime
                : (rawDuration.isFinite && rawDuration > 0 ? rawDuration : 0)

            Task { @MainActor [weak self] in
                self?.handleItemDidPlayToEnd(itemId: itemId, endTimeSeconds: endTime)
            }
        }
        notificationBag.add(didEndToken)

        let failedEndToken = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let item = notification.object as? AVPlayerItem else {
                return
            }
            let itemId = ObjectIdentifier(item)
            let errorMessage = (notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?
                .localizedDescription ?? "Playback interrupted while streaming."

            Task { @MainActor [weak self] in
                self?.handleItemFailed(itemId: itemId, message: errorMessage)
            }
        }
        notificationBag.add(failedEndToken)
    }

    private func attachItemObservers(to item: AVPlayerItem, descriptor: QueuePlayerItemDescriptor) {
        let itemId = ObjectIdentifier(item)
        let statusObs = item.observe(\.status, options: [.new]) { [weak self] observedItem, _ in
            let status = observedItem.status
            let errorMessage = observedItem.error?.localizedDescription
            Task { @MainActor [weak self] in
                guard let self, status == .failed else { return }
                self.handleItemFailed(
                    itemId: itemId,
                    message: errorMessage ?? "Unable to play this track."
                )
            }
        }
        let durationObs = item.observe(\.duration, options: [.new]) { [weak self] observedItem, _ in
            let seconds = CMTimeGetSeconds(observedItem.duration)
            Task { @MainActor [weak self] in
                guard let self, self.currentDescriptor?.id == descriptor.id else { return }
                if seconds.isFinite && seconds > 0 {
                    self.durationSeconds = seconds
                    self.emitCurrentTime()
                }
            }
        }
        observerContainer.replaceItemObservations([statusObs, durationObs])
    }

    private func handleTimeControlStatusChange(rawValue: Int) {
        guard let status = AVPlayer.TimeControlStatus(rawValue: rawValue) else {
            return
        }
        guard currentDescriptor != nil else {
            playbackAnchor = .zero
            onEvent?(.statusChanged(.idle))
            return
        }
        let rawCurrent = CMTimeGetSeconds(player.currentTime())
        let safeCurrent = rawCurrent.isFinite && rawCurrent >= 0 ? rawCurrent : currentTimeSeconds
        currentTimeSeconds = safeCurrent
        let activelyPlaying = status == .playing
        let effectiveRate = activelyPlaying ? (player.rate > 0 ? Double(player.rate) : 1.0) : 0.0
        playbackAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: safeCurrent,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: activelyPlaying,
            playbackRate: effectiveRate,
            durationSeconds: durationSeconds
        )
        switch status {
        case .playing:
            onEvent?(.statusChanged(.playing))
            onEvent?(
                .timeUpdated(
                    currentTime: safeCurrent,
                    duration: durationSeconds,
                    playbackRate: effectiveRate,
                    anchor: playbackAnchor
                )
            )
        case .waitingToPlayAtSpecifiedRate:
            onEvent?(.statusChanged(.buffering))
            onEvent?(
                .timeUpdated(
                    currentTime: safeCurrent,
                    duration: durationSeconds,
                    playbackRate: 0,
                    anchor: playbackAnchor
                )
            )
        case .paused:
            onEvent?(.statusChanged(.paused))
            onEvent?(
                .timeUpdated(
                    currentTime: safeCurrent,
                    duration: durationSeconds,
                    playbackRate: 0,
                    anchor: playbackAnchor
                )
            )
        @unknown default:
            break
        }
    }

    private func handleCurrentItemDidChange() {
        guard let activeItem = player.currentItem else {
            observerContainer.replaceItemObservations([])
            currentDescriptor = nil
            prebufferedNextDescriptor = nil
            prebufferedItemId = nil
            playbackAnchor = .zero
            onEvent?(.currentItemChanged(descriptor: nil))
            return
        }

        let activeItemId = ObjectIdentifier(activeItem)
        guard let descriptor = descriptorsByItemId[activeItemId] else {
            return
        }

        if prebufferedItemId == activeItemId {
            prebufferedItemId = nil
            prebufferedNextDescriptor = nil
        }

        let previousDescriptorId = currentDescriptor?.id
        currentDescriptor = descriptor
        if previousDescriptorId != descriptor.id {
            currentTimeSeconds = 0
            let rawDuration = CMTimeGetSeconds(activeItem.duration)
            durationSeconds = rawDuration.isFinite && rawDuration > 0
                ? rawDuration
                : descriptor.expectedDurationSeconds
            let activelyPlaying = player.timeControlStatus == .playing && player.rate > 0
            playbackAnchor = PlaybackTimeAnchor(
                anchorMediaSeconds: 0,
                anchorUptimeSeconds: monotonicNow(),
                isPlaying: activelyPlaying,
                playbackRate: activelyPlaying ? Double(player.rate) : 0,
                durationSeconds: durationSeconds
            )
            attachItemObservers(to: activeItem, descriptor: descriptor)
            pruneRetiredDescriptors()
            onEvent?(.currentItemChanged(descriptor: descriptor))
        }
    }

    private func handleItemDidPlayToEnd(itemId: ObjectIdentifier, endTimeSeconds: Double) {
        guard let descriptor = descriptorsByItemId[itemId] else {
            return
        }
        let resolvedEndTime = endTimeSeconds > 0 ? endTimeSeconds : descriptor.expectedDurationSeconds
        onEvent?(.itemDidPlayToEnd(descriptor: descriptor, endTimeSeconds: resolvedEndTime))
    }

    private func handleItemFailed(itemId: ObjectIdentifier, message: String) {
        guard let descriptor = descriptorsByItemId[itemId] else {
            return
        }
        onEvent?(.statusChanged(.failed))
        onEvent?(.itemFailed(descriptor: descriptor, message: message))
    }

    private func emitCurrentTime() {
        guard let currentDescriptor else {
            return
        }
        let rawCurrent = CMTimeGetSeconds(player.currentTime())
        let safeCurrent = rawCurrent.isFinite && rawCurrent >= 0 ? rawCurrent : currentTimeSeconds
        let rawItemDuration = player.currentItem.map { CMTimeGetSeconds($0.duration) } ?? .nan
        let safeDuration: Double
        if rawItemDuration.isFinite && rawItemDuration > 0 {
            safeDuration = rawItemDuration
        } else if durationSeconds > 0 {
            safeDuration = durationSeconds
        } else {
            safeDuration = currentDescriptor.expectedDurationSeconds
        }

        currentTimeSeconds = safeCurrent
        durationSeconds = safeDuration
        let rate = Double(player.rate)
        let activelyPlaying = player.timeControlStatus == .playing && rate > 0
        let anchor = PlaybackTimeAnchor(
            anchorMediaSeconds: safeCurrent,
            anchorUptimeSeconds: monotonicNow(),
            isPlaying: activelyPlaying,
            playbackRate: activelyPlaying ? rate : 0,
            durationSeconds: safeDuration
        )
        playbackAnchor = anchor
        onEvent?(
            .timeUpdated(
                currentTime: safeCurrent,
                duration: safeDuration,
                playbackRate: rate,
                anchor: anchor
            )
        )
    }

    private func pruneRetiredDescriptors() {
        guard descriptorsByItemId.count > 8 else {
            return
        }
        let activeIds = Set(player.items().map { ObjectIdentifier($0) })
        descriptorsByItemId = descriptorsByItemId.filter { activeIds.contains($0.key) }
    }
}
