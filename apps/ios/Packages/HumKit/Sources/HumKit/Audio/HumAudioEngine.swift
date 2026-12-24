import Foundation
import Observation

/// Narrow composite API seam consumed by `HumAudioEngine` and conformed to by `HumAPIClient`.
/// Allows 100% deterministic unit testing of `FlowOrder`, `hum` DJ pre-fetching, square `Artwork`,
/// track prewarming, and single-count `PlayEvent` reporting without live network I/O.
public protocol HumAudioAPIServicing: PlayEventReporting, HumDjServicing, ArtworkDataFetching {
    var urlBuilder: HumURLBuilder { get }
    func currentBearerToken() async -> String?
    func computeFlowOrder(_ request: FlowOrderRequest) async throws -> FlowOrderResponse
    func prewarmTrack(id trackId: String, options: StreamURLOptions) async throws -> PrewarmTrackResponse
}

extension HumAPIClient: HumAudioAPIServicing {}

/// Native iOS audio playback engine (`AVAudioSession` + `AVQueuePlayer` + `MPNowPlayingInfoCenter` +
/// `MPRemoteCommandCenter`) with:
/// - `AudioQualityTier` (`high` 256k AAC default, `direct` lossless/iOS-native passthrough, `compact` 128k AAC)
/// - Fail-closed `FamilyMode` enforcement (`?variant=clean` for cleaned explicit Tracks; refuse/skip un-cleaned)
/// - Local `file://` URL seam via `OfflineMediaResolving` (ready for Ticket 070's `OfflineStore`)
/// - `@Observable` sectioned `PlaybackQueue` + `FlowOrder` (`POST /api/queue/flow-order`)
/// - `hum` DJ chapter continuity & pre-fetching before the final track ends
/// - Monotonic `SleepTimer` (`15m`/`30m`/`45m`/`60m`/`end_of_track`)
/// - Deduplicated single-count `PlayEvent` reporting across pause/resume, interruptions, and route changes.
@MainActor
@Observable
public final class HumAudioEngine {
    public static let restartTrackThresholdSeconds: Double = 3.0
    public static let anchorDriftResyncThresholdSeconds: Double = 0.04
    public static let anchorMaxRefreshIntervalSeconds: TimeInterval = 0.5

    public let queue: ObservablePlaybackQueue
    public let sleepTimer: SleepTimer
    public let dj: DjPlaybackCoordinator

    public private(set) var playbackState: QueuePlayerStatus = .idle
    public private(set) var isPlaying = false
    public private(set) var currentTimeSeconds: Double = 0
    public private(set) var durationSeconds: Double = 0
    public private(set) var playbackAnchor: PlaybackTimeAnchor = .zero
    public private(set) var audioQualityTier: AudioQualityTier = .high
    public private(set) var familyMode = false
    public private(set) var activeStreamVariant: StreamAudioVariant = .original
    public private(set) var activeSourceIsOffline = false
    public private(set) var activeBackendKind: AudioPlaybackBackendKind = .humEngine
    public private(set) var effectiveEq: EffectiveEqResult = .flat
    public private(set) var statusNotice: String?
    public private(set) var errorMessage: String?

    public var currentTrack: Track? {
        queue.currentTrack
    }

    public var onTrackPlayEventRecorded: (@MainActor (RecordPlayEventResult) -> Void)?
    public var onDeferredPlayEvent: (@Sendable (PendingPlayEvent) async -> Void)?
    public var onCurrentTrackChanged: (@MainActor (Track?) -> Void)?

    private var backend: QueuePlayerBackend
    private let backendFactory: (@MainActor (AudioPlaybackBackendKind) -> QueuePlayerBackend)?
    private let hasInjectedBackend: Bool
    private let audioSession: AudioSessionControlling
    private let nowPlayingPublisher: NowPlayingPublishing?
    private let remoteCommandController: RemoteCommandControlling?
    private let artworkCache: NowPlayingArtworkCache
    private let playEventTracker: PlayEventTracker
    private let monotonicNow: @Sendable () -> TimeInterval

    private var apiService: HumAudioAPIServicing?
    private var cachedBearerToken: String?
    private var offlineResolver: OfflineMediaResolving?
    private var activeDescriptor: QueuePlayerItemDescriptor?
    private var handledEndedDescriptorIds = Set<UUID>()
    private var wasPlayingBeforeInterruption = false
    private var isInAudioInterruption = false
    private var currentArtworkHash: String?
    private var currentArtworkData: Data?
    private var lastPrewarmedKey: String?
    private var lastNotifiedTrackId: String?
    private var lastNowPlayingPublishSeconds: Double = -10
    private var remoteCommandsRegistered = false

    private let artworkTaskBox = CancellableTaskBox()
    private let prewarmTaskBox = CancellableTaskBox()

    public init(
        queue: ObservablePlaybackQueue? = nil,
        sleepTimer: SleepTimer? = nil,
        dj: DjPlaybackCoordinator? = nil,
        backend: QueuePlayerBackend? = nil,
        backendKind: AudioPlaybackBackendKind = .humEngine,
        backendFactory: (@MainActor (AudioPlaybackBackendKind) -> QueuePlayerBackend)? = nil,
        audioSession: AudioSessionControlling? = nil,
        nowPlayingPublisher: NowPlayingPublishing? = nil,
        remoteCommandController: RemoteCommandControlling? = nil,
        artworkCache: NowPlayingArtworkCache = NowPlayingArtworkCache(),
        playEventTracker: PlayEventTracker = PlayEventTracker(),
        monotonicNow: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.queue = queue ?? ObservablePlaybackQueue()
        self.sleepTimer = sleepTimer ?? SleepTimer()
        self.dj = dj ?? DjPlaybackCoordinator()
        self.monotonicNow = monotonicNow
        self.backendFactory = backendFactory
        if let backend {
            self.backend = backend
            self.hasInjectedBackend = true
            self.activeBackendKind = (backend is AVQueuePlayerBackend) ? .classicPlayer : backendKind
        } else {
            self.hasInjectedBackend = false
            self.activeBackendKind = backendKind
            if let backendFactory {
                self.backend = backendFactory(backendKind)
            } else {
                switch backendKind {
                case .humEngine:
                    self.backend = AVAudioEngineBackend(monotonicNow: monotonicNow)
                case .classicPlayer:
                    self.backend = AVQueuePlayerBackend(monotonicNow: monotonicNow)
                }
            }
        }
        if let audioSession {
            self.audioSession = audioSession
        } else {
            #if os(iOS)
            self.audioSession = IOSAudioSessionController()
            #else
            self.audioSession = NoOpAudioSessionController()
            #endif
        }

        if let nowPlayingPublisher {
            self.nowPlayingPublisher = nowPlayingPublisher
        } else {
            #if canImport(MediaPlayer)
            self.nowPlayingPublisher = MPNowPlayingController()
            #else
            self.nowPlayingPublisher = nil
            #endif
        }

        if let remoteCommandController {
            self.remoteCommandController = remoteCommandController
        } else {
            #if canImport(MediaPlayer)
            self.remoteCommandController = MPRemoteCommandCenterController()
            #else
            self.remoteCommandController = nil
            #endif
        }

        self.artworkCache = artworkCache
        self.playEventTracker = playEventTracker

        wireCollaborators()
    }

    // MARK: - Session & Environment Configuration

    /// Connects the audio engine to an authenticated `HumAudioAPIServicing` client (e.g. `HumAPIClient`),
    /// bearer token for `AVURLAsset` HTTP headers, and optional `OfflineMediaResolving` store.
    public func configure(
        apiService: HumAudioAPIServicing?,
        bearerToken: String?,
        offlineResolver: OfflineMediaResolving? = nil
    ) {
        self.apiService = apiService
        self.cachedBearerToken = bearerToken
        if let offlineResolver {
            self.offlineResolver = offlineResolver
        }
        dj.configure(djService: apiService)
        lastPrewarmedKey = nil
    }

    public func setOfflineResolver(_ resolver: OfflineMediaResolving?) {
        self.offlineResolver = resolver
        syncPrebufferedNextItem()
    }

    /// Re-evaluates pre-buffered next item after offline downloads complete or bundles are removed
    /// so upcoming tracks seamlessly promote to local `file://` assets.
    public func refreshOfflineMediaAvailability() {
        syncPrebufferedNextItem()
    }

    public func updateBearerToken(_ token: String?) {
        cachedBearerToken = token
    }

    /// Applies computed 5-band EQ + `-11 LUFS` loudness normalization gains to the active DSP graph.
    public func applyEqSettings(_ settings: EffectiveEqResult) {
        effectiveEq = settings
        backend.applyEqSettings(settings)
    }

    /// Switches between the default `AVAudioEngineBackend` (`.humEngine`) and the fallback
    /// `AVQueuePlayerBackend` (`.classicPlayer`), seamlessly preserving the active Track and
    /// playback position without double-counting `PlayEvent`s.
    public func setPlaybackBackendKind(_ kind: AudioPlaybackBackendKind) {
        guard activeBackendKind != kind else {
            return
        }
        activeBackendKind = kind

        guard !hasInjectedBackend || backendFactory != nil else {
            return
        }

        let resumePosition = playbackState == .playing ? interpolatedPlaybackSeconds() : currentTimeSeconds
        let shouldResume = isPlaying
        let hasActiveTrack = currentTrack != nil

        backend.onEvent = nil
        backend.stopAndClear()

        let nextBackend: QueuePlayerBackend
        if let backendFactory {
            nextBackend = backendFactory(kind)
        } else {
            switch kind {
            case .humEngine:
                nextBackend = AVAudioEngineBackend(monotonicNow: monotonicNow)
            case .classicPlayer:
                nextBackend = AVQueuePlayerBackend(monotonicNow: monotonicNow)
            }
        }

        backend = nextBackend
        backend.onEvent = { [weak self] event in
            self?.handleBackendEvent(event)
        }
        backend.applyEqSettings(effectiveEq)

        if hasActiveTrack {
            loadCurrentTrack(
                startAtSeconds: resumePosition,
                autoPlay: shouldResume,
                preservePlaySession: true
            )
        }
    }

    /// Updates preferred `AudioQualityTier` (`high`, `direct`, or `compact`).
    /// Re-evaluates the pre-buffered next item immediately and seamlessly reloads an active remote
    /// stream at its current playback position if its effective quality changed.
    public func setAudioQualityTier(_ tier: AudioQualityTier) {
        guard audioQualityTier != tier else {
            return
        }
        audioQualityTier = tier
        lastPrewarmedKey = nil

        if let track = currentTrack,
           !activeSourceIsOffline,
           let currentDescriptor = activeDescriptor,
           case let .remoteStream(_, _, currentEffectiveQuality, _) = currentDescriptor.source
        {
            let nextEffectiveQuality = AudioStreamResolver.resolveEffectiveQuality(
                for: track,
                preferredQuality: tier
            )
            if nextEffectiveQuality != currentEffectiveQuality {
                let resumePosition = currentTimeSeconds
                let shouldResume = isPlaying
                loadCurrentTrack(startAtSeconds: resumePosition, autoPlay: shouldResume, preservePlaySession: true)
                return
            }
        }

        syncPrebufferedNextItem()
    }

    /// Updates `FamilyMode` fail-closed across the active Track, `PlaybackQueue`, pre-buffered
    /// `AVQueuePlayer` item, and `hum` DJ prefetch latch.
    public func setFamilyMode(_ enabled: Bool) {
        guard familyMode != enabled else {
            return
        }
        familyMode = enabled
        lastPrewarmedKey = nil
        dj.handleFamilyModeChanged()

        guard currentTrack != nil || !queue.state.queue.trackIds.isEmpty else {
            return
        }

        if enabled {
            let previousTrack = currentTrack
            let pruneResult = queue.pruneForFamilyMode()
            if pruneResult.currentWasHidden {
                if let previousTrack {
                    flushPlayEvent(
                        playEventTracker.finishCurrentTrack(
                            resetTrack: true,
                            mediaCurrentTimeSeconds: currentTimeSeconds
                        )
                    )
                    statusNotice = "\"\(previousTrack.metadata.title)\" is hidden while Family Mode is on"
                }
                if queue.currentTrack != nil {
                    loadCurrentTrack(startAtSeconds: nil, autoPlay: isPlaying, preservePlaySession: false)
                } else {
                    stopPlaybackPreservingNothing()
                }
                return
            }

            // If currently playing an explicit Track with a CleanVariant, immediately switch to `?variant=clean`.
            if let track = currentTrack, track.isExplicit && track.hasCleanVariant {
                let resumePosition = currentTimeSeconds
                let shouldResume = isPlaying
                loadCurrentTrack(startAtSeconds: resumePosition, autoPlay: shouldResume, preservePlaySession: true)
                return
            }
        } else {
            // Turning FamilyMode OFF on an explicit Track with a CleanVariant switches back to `?variant=original`.
            if let track = currentTrack, track.isExplicit && track.hasCleanVariant {
                let resumePosition = currentTimeSeconds
                let shouldResume = isPlaying
                loadCurrentTrack(startAtSeconds: resumePosition, autoPlay: shouldResume, preservePlaySession: true)
                return
            }
        }

        syncPrebufferedNextItem()
        triggerDjPrefetchIfNeeded()
        updateRemoteCommands()
    }

    public func updateTrack(_ track: Track) {
        let wasHidden = queue.track(forId: track.id)?.isHiddenInFamilyMode(familyMode) ?? false
        queue.updateTrack(track)

        if familyMode && track.isHiddenInFamilyMode(true) && !wasHidden {
            let pruneResult = queue.pruneForFamilyMode()
            if pruneResult.currentWasHidden {
                flushPlayEvent(
                    playEventTracker.finishCurrentTrack(
                        resetTrack: true,
                        mediaCurrentTimeSeconds: currentTimeSeconds
                    )
                )
                if queue.currentTrack != nil {
                    loadCurrentTrack(startAtSeconds: nil, autoPlay: isPlaying, preservePlaySession: false)
                } else {
                    stopPlaybackPreservingNothing()
                }
                return
            }
            syncPrebufferedNextItem()
            return
        }

        if currentTrack?.id == track.id {
            publishNowPlaying(force: true)
        }
    }

    // MARK: - Playback Controls

    /// Starts playing `track` within `contextTracks` (Play-in-Context).
    /// Enforces fail-closed `FamilyMode` filtering before queueing or creating any `AVURLAsset`.
    public func play(
        track: Track,
        in contextTracks: [Track],
        contextSource: PlaybackContextSource? = nil,
        shuffle: Bool? = nil,
        preserveManualQueue: Bool = true
    ) {
        errorMessage = nil
        statusNotice = nil

        if track.isHiddenInFamilyMode(familyMode) {
            statusNotice = "This track is unavailable while Family Mode is enabled."
            return
        }

        let playableContext = AudioStreamResolver.filterPlayableTracks(
            contextTracks.isEmpty ? [track] : contextTracks,
            familyMode: familyMode
        )
        let resolvedContext = playableContext.contains(where: { $0.id == track.id })
            ? playableContext
            : [track] + playableContext

        finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: true)
        queue.start(
            tracks: resolvedContext,
            startTrackId: track.id,
            contextSource: contextSource,
            shuffle: shuffle,
            preserveManualQueue: preserveManualQueue
        )
        dj.syncWithQueueState(queue.state)
        loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
    }

    /// Starts shuffled playback of `tracks`, filtering out un-cleaned explicit tracks fail-closed in `FamilyMode`.
    public func playShuffled(
        tracks: [Track],
        contextSource: PlaybackContextSource? = nil,
        preserveManualQueue: Bool = true
    ) {
        errorMessage = nil
        statusNotice = nil

        let playable = AudioStreamResolver.filterPlayableTracks(tracks, familyMode: familyMode)
        guard !playable.isEmpty else {
            statusNotice = familyMode
                ? "No Family Mode playable tracks are available here."
                : "No tracks available to play."
            return
        }

        finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: true)
        queue.startShuffled(
            tracks: playable,
            contextSource: contextSource,
            preserveManualQueue: preserveManualQueue
        )
        dj.syncWithQueueState(queue.state)
        loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
    }

    /// Returns the monotonically interpolated playback position (in seconds) at `uptimeSeconds`
    /// (defaults to `monotonicNow()`), advancing smoothly at 60–120Hz while playing and freezing
    /// immediately while paused, loading, or buffering.
    public func interpolatedPlaybackSeconds(atUptime uptimeSeconds: TimeInterval? = nil) -> Double {
        playbackAnchor.interpolatedSeconds(atUptime: uptimeSeconds ?? monotonicNow())
    }

    public func play() {
        errorMessage = nil
        guard currentTrack != nil else {
            return
        }
        guard activateAudioSessionIfNeeded() else {
            return
        }
        if activeDescriptor == nil || (activeDescriptor.map { handledEndedDescriptorIds.contains($0.id) } ?? false) {
            let restartAt = activeDescriptor == nil ? currentTimeSeconds : 0
            loadCurrentTrack(startAtSeconds: restartAt, autoPlay: true, preservePlaySession: false)
            return
        }
        backend.play()
        isPlaying = true
        playbackState = .playing
        updatePlaybackAnchor(
            mediaSeconds: currentTimeSeconds,
            isPlaying: true,
            playbackRate: 1.0,
            durationSeconds: durationSeconds,
            force: true
        )
        playEventTracker.onPlaying(mediaCurrentTimeSeconds: currentTimeSeconds)
        publishNowPlaying(force: true)
        updateRemoteCommands()
    }

    public func pause() {
        wasPlayingBeforeInterruption = false
        let frozenTime = playbackState == .playing ? interpolatedPlaybackSeconds() : currentTimeSeconds
        backend.pause()
        isPlaying = false
        currentTimeSeconds = frozenTime
        if currentTrack != nil {
            playbackState = .paused
        }
        updatePlaybackAnchor(
            mediaSeconds: frozenTime,
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds,
            force: true
        )
        playEventTracker.onPause(mediaCurrentTimeSeconds: frozenTime)
        publishNowPlaying(force: true)
        updateRemoteCommands()
    }

    public func togglePlayPause() {
        if isPlaying {
            pause()
        } else {
            play()
        }
    }

    public func nextTrack() {
        errorMessage = nil
        guard queue.state.canAdvance(reason: .manual) else {
            return
        }
        finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: true)
        queue.advance(reason: .manual)
        dj.syncWithQueueState(queue.state)
        loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
    }

    public func previousTrack() {
        errorMessage = nil
        guard currentTrack != nil else {
            return
        }

        if currentTimeSeconds > Self.restartTrackThresholdSeconds || !queue.state.canRetreat {
            seek(to: 0)
            return
        }

        finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: false)
        queue.retreat()
        dj.syncWithQueueState(queue.state)
        loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
    }

    public func seek(to seconds: Double) {
        guard currentTrack != nil, seconds.isFinite else {
            return
        }
        let maxSeconds = durationSeconds > 0 ? durationSeconds : max(seconds, 0)
        let clamped = min(max(0, seconds), maxSeconds)
        currentTimeSeconds = clamped
        let activelyPlaying = playbackState == .playing
        updatePlaybackAnchor(
            mediaSeconds: clamped,
            isPlaying: activelyPlaying,
            playbackRate: activelyPlaying ? 1.0 : 0,
            durationSeconds: durationSeconds,
            force: true
        )
        playEventTracker.onSeek(toMediaTimeSeconds: clamped)
        backend.seek(toSeconds: clamped)
        publishNowPlaying(force: true)
    }

    public func jumpToQueueIndex(_ index: Int) {
        errorMessage = nil
        let previousState = queue.state
        let candidateNext = previousState.jumping(toIndex: index)
        guard candidateNext.currentTrackId != previousState.currentTrackId else {
            return
        }
        finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: true)
        let next = queue.jump(toIndex: index)
        dj.syncWithQueueState(next)
        loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
    }

    // MARK: - Queue Actions & FlowOrder

    public func playNext(_ track: Track) {
        if track.isHiddenInFamilyMode(familyMode) {
            statusNotice = "This track is unavailable while Family Mode is enabled."
            return
        }
        let wasEmpty = queue.currentTrack == nil
        queue.playNext(track)
        if wasEmpty {
            loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
        } else {
            syncPrebufferedNextItem()
            updateRemoteCommands()
        }
    }

    public func addToQueue(_ track: Track) {
        if track.isHiddenInFamilyMode(familyMode) {
            statusNotice = "This track is unavailable while Family Mode is enabled."
            return
        }
        let wasEmpty = queue.currentTrack == nil
        queue.addToQueue(track)
        if wasEmpty {
            loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
        } else {
            syncPrebufferedNextItem()
            updateRemoteCommands()
        }
    }

    public func reorderQueue(fromIndex: Int, toIndex: Int) {
        queue.reorder(fromIndex: fromIndex, toIndex: toIndex)
        syncPrebufferedNextItem()
        updateRemoteCommands()
    }

    public func moveManualUpNext(fromOffsets: IndexSet, toOffset: Int) {
        queue.moveManualUpNext(fromOffsets: fromOffsets, toOffset: toOffset)
        syncPrebufferedNextItem()
        updateRemoteCommands()
    }

    public func moveContextUpNext(fromOffsets: IndexSet, toOffset: Int) {
        queue.moveContextUpNext(fromOffsets: fromOffsets, toOffset: toOffset)
        syncPrebufferedNextItem()
        updateRemoteCommands()
    }

    public func removeFromQueue(atIndex index: Int) {
        let wasCurrent = index == queue.state.queue.currentIndex
        if wasCurrent {
            finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: false)
        }
        queue.remove(atIndex: index)
        dj.syncWithQueueState(queue.state)
        if wasCurrent {
            if queue.currentTrack != nil {
                loadCurrentTrack(startAtSeconds: nil, autoPlay: isPlaying, preservePlaySession: false)
            } else {
                stopPlaybackPreservingNothing()
            }
        } else {
            syncPrebufferedNextItem()
            updateRemoteCommands()
        }
    }

    public func clearManualQueue() {
        queue.clearManualQueue()
        syncPrebufferedNextItem()
        updateRemoteCommands()
    }

    public func clearQueue() {
        queue.clearQueue()
        dj.syncWithQueueState(queue.state)
        syncPrebufferedNextItem()
        updateRemoteCommands()
    }

    public func toggleShuffle() {
        queue.toggleShuffle()
        syncPrebufferedNextItem()
        updateRemoteCommands()
    }

    public func cycleRepeatMode() {
        queue.cycleRepeatMode()
        syncPrebufferedNextItem()
        triggerDjPrefetchIfNeeded()
        updateRemoteCommands()
    }

    public func setRepeatMode(_ mode: RepeatMode) {
        queue.setRepeatMode(mode)
        syncPrebufferedNextItem()
        triggerDjPrefetchIfNeeded()
        updateRemoteCommands()
    }

    public func undoQueueChange() {
        let previousId = queue.state.currentTrackId
        guard let restored = queue.undo() else {
            return
        }
        if familyMode {
            _ = queue.pruneForFamilyMode()
        }
        dj.syncWithQueueState(queue.state)
        if restored.currentTrackId != previousId {
            loadCurrentTrack(startAtSeconds: nil, autoPlay: isPlaying, preservePlaySession: false)
        } else {
            syncPrebufferedNextItem()
            updateRemoteCommands()
        }
    }

    /// Reorders upcoming tracks in the queue using server-side `FlowOrder` (`POST /api/queue/flow-order`)
    /// and immediately updates the pre-buffered next `AVPlayerItem`.
    @discardableResult
    public func applyFlowOrder(mode: FlowOrderMode = .smooth) async throws -> FlowOrderResponse? {
        guard let apiService else {
            throw HumAPIError.missingSessionToken
        }
        let upcoming = queue.state.upNextTrackIds
        guard upcoming.count > 1 else {
            return nil
        }

        let response = try await apiService.computeFlowOrder(
            FlowOrderRequest(
                trackIds: upcoming,
                anchorTrackId: currentTrack?.id,
                mode: mode
            )
        )
        queue.applyFlowOrder(response.trackIds)
        syncPrebufferedNextItem()
        updateRemoteCommands()
        statusNotice = "Queue reordered for smoother flow"
        return response
    }

    // MARK: - hum DJ Session

    public func startDj() async throws {
        errorMessage = nil
        guard let chapter = try await dj.startDj(queueState: queue.state, familyMode: familyMode),
              let firstTrack = chapter.tracks.first
        else {
            statusNotice = "No eligible tracks available for hum DJ."
            return
        }

        finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: false)
        queue.start(
            tracks: chapter.tracks,
            startTrackId: firstTrack.id,
            contextSource: DjPlaybackCoordinator.contextSource,
            shuffle: false,
            preserveManualQueue: false
        )
        dj.syncWithQueueState(queue.state)
        statusNotice = "hum DJ · \(chapter.set.headline)"
        loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
    }

    public func pivotDjSet() async throws {
        errorMessage = nil
        guard let chapter = try await dj.pivotSet(
            queueState: queue.state,
            tracksById: queue.tracksById,
            familyMode: familyMode
        ),
              let firstTrack = chapter.tracks.first
        else {
            statusNotice = "No fresh tracks available to switch vibes."
            return
        }

        finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: false)
        queue.start(
            tracks: chapter.tracks,
            startTrackId: firstTrack.id,
            contextSource: DjPlaybackCoordinator.contextSource,
            shuffle: false,
            preserveManualQueue: false
        )
        dj.syncWithQueueState(queue.state)
        statusNotice = "Switched to \(chapter.set.headline)"
        loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
    }

    // MARK: - SleepTimer & Lifecycle

    public func setSleepTimer(_ preset: SleepTimerPreset) {
        sleepTimer.setPreset(preset)
        syncPrebufferedNextItem()
    }

    public func cancelSleepTimer() {
        sleepTimer.cancel()
        syncPrebufferedNextItem()
    }

    /// Call when the app returns to foreground so background-suspended `SleepTimer` countdowns
    /// expire immediately and Now Playing metadata re-syncs.
    public func syncOnForegroundResume() {
        _ = sleepTimer.syncNow()
        if currentTrack != nil {
            publishNowPlaying(force: true)
        }
    }

    public func stop() {
        flushPlayEvent(
            playEventTracker.finishCurrentTrack(
                resetTrack: true,
                mediaCurrentTimeSeconds: currentTimeSeconds
            )
        )
        stopPlaybackPreservingNothing()
    }

    /// Full teardown on Sign Out or AccountSession revocation: stops audio, wipes queue,
    /// clears `MPNowPlayingInfoCenter`, cancels `SleepTimer`, and deactivates `AVAudioSession`.
    public func resetForSignOut() {
        artworkTaskBox.cancel()
        prewarmTaskBox.cancel()
        sleepTimer.cancel()
        playEventTracker.reset()
        backend.stopAndClear()
        ProgressiveAudioStreamReader.purgeAllTemporarySpoolFiles()
        effectiveEq = .flat
        backend.applyEqSettings(.flat)
        queue.reset()
        dj.reset()

        apiService = nil
        cachedBearerToken = nil
        offlineResolver = nil
        activeDescriptor = nil
        handledEndedDescriptorIds.removeAll()
        wasPlayingBeforeInterruption = false
        isInAudioInterruption = false
        currentArtworkHash = nil
        currentArtworkData = nil
        lastPrewarmedKey = nil
        lastNotifiedTrackId = nil
        playbackState = .idle
        isPlaying = false
        currentTimeSeconds = 0
        durationSeconds = 0
        playbackAnchor = .zero
        activeStreamVariant = .original
        activeSourceIsOffline = false
        statusNotice = nil
        errorMessage = nil

        nowPlayingPublisher?.clear()
        remoteCommandController?.update(configuration: .disabled)
        audioSession.deactivate()
        onCurrentTrackChanged?(nil)
        let cacheToClear = artworkCache
        Task {
            await cacheToClear.clearAll()
        }
    }

    // MARK: - Private Wiring & Event Handling

    private func wireCollaborators() {
        backend.onEvent = { [weak self] event in
            self?.handleBackendEvent(event)
        }

        audioSession.onInterruption = { [weak self] event in
            self?.handleAudioInterruption(event)
        }

        audioSession.onRouteChange = { [weak self] event in
            self?.handleAudioRouteChange(event)
        }

        audioSession.onMediaServicesReset = { [weak self] in
            self?.handleMediaServicesReset()
        }

        sleepTimer.onExpired = { [weak self] reason in
            self?.handleSleepTimerExpired(reason)
        }

        registerRemoteCommandsIfNeeded()
    }

    private func registerRemoteCommandsIfNeeded() {
        guard !remoteCommandsRegistered, let remoteCommandController else {
            return
        }
        remoteCommandsRegistered = true
        remoteCommandController.register(
            handlers: RemoteCommandHandlers(
                onPlay: { [weak self] in self?.play() },
                onPause: { [weak self] in self?.pause() },
                onTogglePlayPause: { [weak self] in self?.togglePlayPause() },
                onNextTrack: { [weak self] in self?.nextTrack() },
                onPreviousTrack: { [weak self] in self?.previousTrack() },
                onSeek: { [weak self] seconds in self?.seek(to: seconds) }
            )
        )
        remoteCommandController.update(configuration: .disabled)
    }

    private func activateAudioSessionIfNeeded() -> Bool {
        do {
            try audioSession.configureAndActivate()
            return true
        } catch {
            errorMessage = "Could not activate audio playback on this device."
            return false
        }
    }

    private func loadCurrentTrack(
        startAtSeconds: Double?,
        autoPlay: Bool,
        preservePlaySession: Bool
    ) {
        var safetyIterations = 0
        while let track = currentTrack, safetyIterations < 32 {
            safetyIterations += 1
            let resolvedSource = resolvePlaybackSource(for: track)

            switch resolvedSource {
            case .localFile, .remoteStream:
                if autoPlay && !activateAudioSessionIfNeeded() {
                    return
                }
                let descriptor = QueuePlayerItemDescriptor(
                    trackId: track.id,
                    source: resolvedSource,
                    expectedDurationSeconds: track.durationSeconds
                )
                activeDescriptor = descriptor
                if case .localFile(_, let variant) = resolvedSource {
                    activeStreamVariant = variant
                    activeSourceIsOffline = true
                } else if case .remoteStream(_, _, _, let variant) = resolvedSource {
                    activeStreamVariant = variant
                    activeSourceIsOffline = false
                }

                currentTimeSeconds = max(0, startAtSeconds ?? 0)
                durationSeconds = track.durationSeconds
                errorMessage = nil
                updatePlaybackAnchor(
                    mediaSeconds: currentTimeSeconds,
                    isPlaying: false,
                    playbackRate: 0,
                    durationSeconds: durationSeconds,
                    force: true
                )

                if !preservePlaySession {
                    _ = playEventTracker.beginTrack(
                        trackId: track.id,
                        durationSeconds: track.durationSeconds
                    )
                }

                isPlaying = autoPlay
                playbackState = autoPlay ? .loading : .paused
                if autoPlay {
                    playEventTracker.onPlaying(mediaCurrentTimeSeconds: currentTimeSeconds)
                }

                notifyCurrentTrackChangedIfNeeded(track)

                backend.loadAndPlay(
                    descriptor,
                    startAtSeconds: startAtSeconds,
                    autoPlay: autoPlay
                )

                dj.syncWithQueueState(queue.state)
                syncPrebufferedNextItem()
                triggerDjPrefetchIfNeeded()
                refreshNowPlayingArtworkIfNeeded(for: track)
                publishNowPlaying(force: true)
                updateRemoteCommands()
                return

            case .blockedExplicitInFamilyMode:
                // Fail closed: prune blocked explicit Track and advance to next playable Track if any.
                let pruneResult = queue.pruneForFamilyMode()
                if !pruneResult.changed || queue.currentTrack == nil {
                    stopPlaybackPreservingNothing()
                    statusNotice = "Track unavailable while Family Mode is enabled."
                    return
                }

            case .missingAuthentication:
                errorMessage = "Sign in to stream tracks from your library."
                playbackState = .failed
                isPlaying = false
                updateRemoteCommands()
                return
            }
        }

        stopPlaybackPreservingNothing()
    }

    private func resolvePlaybackSource(for track: Track) -> ResolvedPlaybackSource {
        // Check fail-closed FamilyMode and OfflineMediaResolving even if apiService is nil (pure offline).
        if track.isHiddenInFamilyMode(familyMode) {
            return .blockedExplicitInFamilyMode(trackId: track.id)
        }
        guard let urlBuilder = apiService?.urlBuilder else {
            let variant: StreamAudioVariant = (familyMode && track.isExplicit && track.hasCleanVariant)
                ? .clean
                : .original
            if let localURL = offlineResolver?.localAudioURL(forTrackId: track.id, variant: variant),
               localURL.isFileURL
            {
                return .localFile(url: localURL, variant: variant)
            }
            return .missingAuthentication
        }

        do {
            return try AudioStreamResolver.resolveSource(
                for: track,
                preferredQuality: audioQualityTier,
                familyMode: familyMode,
                urlBuilder: urlBuilder,
                bearerToken: cachedBearerToken,
                offlineResolver: offlineResolver,
                deliveryMode: backend.prefersProgressiveStreaming ? .progressive : nil
            )
        } catch {
            return .missingAuthentication
        }
    }

    private func syncPrebufferedNextItem() {
        // When SleepTimer is set to `end_of_track`, never auto-advance into a pre-buffered next item.
        if sleepTimer.snapshot.mode == .endOfTrack {
            backend.setPauseAtItemEnd(true)
            backend.setPrebufferedNext(nil)
            return
        }

        guard let nextId = queue.state.nextTrackId(reason: .ended),
              let nextTrack = queue.track(forId: nextId)
        else {
            backend.setPauseAtItemEnd(true)
            backend.setPrebufferedNext(nil)
            return
        }

        let nextSource = resolvePlaybackSource(for: nextTrack)
        guard nextSource.isPlayable else {
            backend.setPauseAtItemEnd(true)
            backend.setPrebufferedNext(nil)
            return
        }

        let descriptor = QueuePlayerItemDescriptor(
            trackId: nextTrack.id,
            source: nextSource,
            expectedDurationSeconds: nextTrack.durationSeconds
        )
        backend.setPauseAtItemEnd(false)
        backend.setPrebufferedNext(descriptor)
        if nextTrack.id != currentTrack?.id {
            prewarmRemoteTrackIfNeeded(track: nextTrack, source: nextSource)
        } else if let manualNextId = queue.state.nextTrackId(reason: .manual),
                  manualNextId != currentTrack?.id,
                  let manualNextTrack = queue.track(forId: manualNextId)
        {
            let manualNextSource = resolvePlaybackSource(for: manualNextTrack)
            if manualNextSource.isPlayable {
                prewarmRemoteTrackIfNeeded(track: manualNextTrack, source: manualNextSource)
            }
        }
    }

    private func prewarmRemoteTrackIfNeeded(track: Track, source: ResolvedPlaybackSource) {
        guard case let .remoteStream(_, _, effectiveQuality, variant) = source,
              effectiveQuality != .direct,
              let apiService
        else {
            return
        }
        let key = "\(track.id):\(effectiveQuality.rawValue):\(variant.rawValue)"
        guard lastPrewarmedKey != key else {
            return
        }
        lastPrewarmedKey = key

        guard let resolved = AudioStreamResolver.resolveStreamURLOptions(
            for: track,
            preferredQuality: audioQualityTier,
            familyMode: familyMode
        ) else {
            return
        }

        let options = resolved.options
        let task = Task {
            _ = try? await apiService.prewarmTrack(id: track.id, options: options)
        }
        prewarmTaskBox.replace(with: task)
    }

    private func triggerDjPrefetchIfNeeded() {
        dj.prefetchNextSetIfNeeded(
            queueState: queue.state,
            familyMode: familyMode
        ) { [weak self] _, tracks in
            guard let self else { return }
            let safeTracks = AudioStreamResolver.filterPlayableTracks(tracks, familyMode: self.familyMode)
            guard !safeTracks.isEmpty else { return }
            self.queue.appendContextTracks(
                safeTracks,
                contextSource: DjPlaybackCoordinator.contextSource
            )
            self.syncPrebufferedNextItem()
            self.updateRemoteCommands()
        }
    }

    // MARK: - Backend Events

    private func handleBackendEvent(_ event: QueuePlayerEvent) {
        switch event {
        case let .statusChanged(status):
            let wasActivelyPlaying = playbackState == .playing
            playbackState = status
            switch status {
            case .playing:
                isPlaying = true
                updatePlaybackAnchor(
                    mediaSeconds: currentTimeSeconds,
                    isPlaying: true,
                    playbackRate: 1.0,
                    durationSeconds: durationSeconds,
                    force: true
                )
                playEventTracker.onPlaying(mediaCurrentTimeSeconds: currentTimeSeconds)
            case .buffering, .loading:
                let frozen = wasActivelyPlaying ? interpolatedPlaybackSeconds() : currentTimeSeconds
                currentTimeSeconds = frozen
                updatePlaybackAnchor(
                    mediaSeconds: frozen,
                    isPlaying: false,
                    playbackRate: 0,
                    durationSeconds: durationSeconds,
                    force: true
                )
                playEventTracker.onBuffering(mediaCurrentTimeSeconds: frozen)
            case .paused:
                let frozen = wasActivelyPlaying ? interpolatedPlaybackSeconds() : currentTimeSeconds
                isPlaying = false
                currentTimeSeconds = frozen
                updatePlaybackAnchor(
                    mediaSeconds: frozen,
                    isPlaying: false,
                    playbackRate: 0,
                    durationSeconds: durationSeconds,
                    force: true
                )
                if !isInAudioInterruption {
                    playEventTracker.onPause(mediaCurrentTimeSeconds: frozen)
                }
            case .idle:
                isPlaying = false
                playbackAnchor = .zero
            case .failed:
                isPlaying = false
                updatePlaybackAnchor(
                    mediaSeconds: currentTimeSeconds,
                    isPlaying: false,
                    playbackRate: 0,
                    durationSeconds: durationSeconds,
                    force: true
                )
            }
            publishNowPlaying(force: true)
            updateRemoteCommands()

        case let .timeUpdated(currentTime, duration, playbackRate, anchor):
            currentTimeSeconds = currentTime
            if duration.isFinite && duration > 0 {
                durationSeconds = duration
                playEventTracker.setTrackDuration(duration)
            }
            let activelyPlaying = playbackState == .playing && (anchor.isPlaying || playbackRate > 0)
            let effectiveRate = activelyPlaying ? (playbackRate > 0 ? playbackRate : 1.0) : 0.0
            updatePlaybackAnchor(
                mediaSeconds: currentTime,
                isPlaying: activelyPlaying,
                playbackRate: effectiveRate,
                durationSeconds: durationSeconds,
                uptimeSeconds: anchor.anchorUptimeSeconds,
                force: false
            )
            playEventTracker.onTimeUpdate(
                mediaCurrentTimeSeconds: currentTime,
                isPaused: !isPlaying,
                playbackRate: playbackRate
            )
            if sleepTimer.syncNow() {
                return
            }
            if abs(currentTime - lastNowPlayingPublishSeconds) >= 5.0 {
                publishNowPlaying(force: false)
            }

        case let .itemDidPlayToEnd(descriptor, endTimeSeconds):
            handleTrackFinished(descriptor: descriptor, endTimeSeconds: endTimeSeconds)

        case let .currentItemChanged(newDescriptor):
            handleBackendCurrentItemChanged(newDescriptor)

        case let .itemFailed(descriptor, message):
            guard descriptor.id == activeDescriptor?.id else {
                return
            }
            playbackState = .failed
            isPlaying = false
            errorMessage = message
            updatePlaybackAnchor(
                mediaSeconds: currentTimeSeconds,
                isPlaying: false,
                playbackRate: 0,
                durationSeconds: durationSeconds,
                force: true
            )
            playEventTracker.onPause(mediaCurrentTimeSeconds: currentTimeSeconds)
            publishNowPlaying(force: true)
            updateRemoteCommands()
        }
    }

    private func handleBackendCurrentItemChanged(_ newDescriptor: QueuePlayerItemDescriptor?) {
        guard let newDescriptor else {
            return
        }
        if newDescriptor.id == activeDescriptor?.id {
            return
        }

        // AVQueuePlayer auto-advanced to our pre-buffered next item before `AVPlayerItemDidPlayToEndTime`
        // arrived: complete the previous item cleanly and adopt the already-running next item.
        if let previous = activeDescriptor, !handledEndedDescriptorIds.contains(previous.id) {
            handleTrackFinished(descriptor: previous, endTimeSeconds: durationSeconds)
        }
    }

    private func handleTrackFinished(descriptor: QueuePlayerItemDescriptor, endTimeSeconds: Double) {
        guard !handledEndedDescriptorIds.contains(descriptor.id) else {
            return
        }
        guard activeDescriptor?.id == descriptor.id else {
            return
        }
        recordHandledEndedDescriptor(descriptor.id)

        // 1. Emit single completed PlayEvent + DJ completed feedback.
        let completedEvent = playEventTracker.completeCurrentTrack(
            mediaCurrentTimeSeconds: endTimeSeconds
        )
        flushPlayEvent(completedEvent)
        dj.recordTrackCompleted(
            trackId: descriptor.trackId,
            track: queue.track(forId: descriptor.trackId)
        )

        // 2. Check SleepTimer synchronously at the track boundary (`end_of_track` or expired background countdown).
        if sleepTimer.consumeTrackBoundaryExpiry() {
            if backend.currentDescriptor?.id != activeDescriptor?.id {
                // AVQueuePlayer auto-advanced to a pre-buffered next item before the background
                // countdown expiry ran; clear backend so queue & player state stay strictly aligned.
                backend.stopAndClear()
                activeDescriptor = nil
                currentTimeSeconds = 0
                playbackState = .paused
                isPlaying = false
                updatePlaybackAnchor(
                    mediaSeconds: 0,
                    isPlaying: false,
                    playbackRate: 0,
                    durationSeconds: durationSeconds,
                    force: true
                )
                publishNowPlaying(force: true)
                updateRemoteCommands()
            }
            return
        }

        // 3. Repeat One: replay the same Track with a brand-new PlayEvent session.
        if queue.repeatMode == .one, let track = currentTrack {
            let expectedVariant: StreamAudioVariant = (familyMode && track.isExplicit && track.hasCleanVariant)
                ? .clean
                : .original
            if track.isHiddenInFamilyMode(familyMode) {
                loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
                return
            }
            if let running = backend.currentDescriptor,
               running.id != descriptor.id,
               running.trackId == track.id,
               matchesRequiredFamilyModeVariant(running, for: track)
            {
                adoptAutoAdvancedItem(running, track: track)
            } else if activeStreamVariant == expectedVariant {
                _ = playEventTracker.beginTrack(
                    trackId: track.id,
                    durationSeconds: track.durationSeconds
                )
                currentTimeSeconds = 0
                backend.seek(toSeconds: 0)
                backend.play()
                isPlaying = true
                playbackState = .playing
                updatePlaybackAnchor(
                    mediaSeconds: 0,
                    isPlaying: true,
                    playbackRate: 1.0,
                    durationSeconds: durationSeconds,
                    force: true
                )
                playEventTracker.onPlaying(mediaCurrentTimeSeconds: 0)
                syncPrebufferedNextItem()
                publishNowPlaying(force: true)
            } else {
                loadCurrentTrack(startAtSeconds: 0, autoPlay: true, preservePlaySession: false)
            }
            return
        }

        // 4. Advance queue for `.off` / `.all`.
        let previousTrackId = queue.state.currentTrackId
        let advancedState = queue.advance(reason: .ended)
        dj.syncWithQueueState(advancedState)

        let didAdvance = advancedState.currentTrackId != nil
            && (advancedState.currentTrackId != previousTrackId || queue.repeatMode == .all)

        guard didAdvance, let nextTrack = queue.currentTrack else {
            backend.pause()
            backend.setPrebufferedNext(nil)
            isPlaying = false
            playbackState = .paused
            updatePlaybackAnchor(
                mediaSeconds: endTimeSeconds,
                isPlaying: false,
                playbackRate: 0,
                durationSeconds: durationSeconds,
                force: true
            )
            publishNowPlaying(force: true)
            updateRemoteCommands()
            return
        }

        // 5. Fast gapless handoff when AVQueuePlayer already promoted our pre-buffered next item,
        //    verifying fail-closed FamilyMode variant alignment before adopting.
        if let running = backend.currentDescriptor,
           running.id != descriptor.id,
           running.trackId == nextTrack.id,
           matchesRequiredFamilyModeVariant(running, for: nextTrack)
        {
            adoptAutoAdvancedItem(running, track: nextTrack)
        } else {
            loadCurrentTrack(startAtSeconds: nil, autoPlay: true, preservePlaySession: false)
        }
    }

    private func matchesRequiredFamilyModeVariant(
        _ descriptor: QueuePlayerItemDescriptor,
        for track: Track
    ) -> Bool {
        guard !track.isHiddenInFamilyMode(familyMode),
              descriptor.source.isPlayable
        else {
            return false
        }
        let expectedVariant: StreamAudioVariant = (familyMode && track.isExplicit && track.hasCleanVariant)
            ? .clean
            : .original
        return descriptor.source.variant == expectedVariant
    }

    private func adoptAutoAdvancedItem(_ descriptor: QueuePlayerItemDescriptor, track: Track) {
        activeDescriptor = descriptor
        if case .localFile(_, let variant) = descriptor.source {
            activeStreamVariant = variant
            activeSourceIsOffline = true
        } else if case .remoteStream(_, _, _, let variant) = descriptor.source {
            activeStreamVariant = variant
            activeSourceIsOffline = false
        }

        currentTimeSeconds = 0
        durationSeconds = track.durationSeconds
        isPlaying = true
        playbackState = .playing
        updatePlaybackAnchor(
            mediaSeconds: 0,
            isPlaying: true,
            playbackRate: 1.0,
            durationSeconds: durationSeconds,
            force: true
        )
        _ = playEventTracker.beginTrack(
            trackId: track.id,
            durationSeconds: track.durationSeconds
        )
        playEventTracker.onPlaying(mediaCurrentTimeSeconds: 0)

        notifyCurrentTrackChangedIfNeeded(track)

        syncPrebufferedNextItem()
        triggerDjPrefetchIfNeeded()
        refreshNowPlayingArtworkIfNeeded(for: track)
        publishNowPlaying(force: true)
        updateRemoteCommands()
    }

    // MARK: - Audio Interruptions, Route Changes & SleepTimer Expiry

    private func handleAudioInterruption(_ event: AudioInterruptionEvent) {
        backend.handleAudioSessionInterruption(event)
        switch event {
        case let .began(wasSuspended):
            if wasSuspended {
                return
            }
            wasPlayingBeforeInterruption = isPlaying
            isInAudioInterruption = true
            playEventTracker.onInterruptionBegan(mediaCurrentTimeSeconds: currentTimeSeconds)
            if isPlaying {
                let frozenTime = playbackState == .playing ? interpolatedPlaybackSeconds() : currentTimeSeconds
                backend.pause()
                isPlaying = false
                currentTimeSeconds = frozenTime
                playbackState = .paused
                updatePlaybackAnchor(
                    mediaSeconds: frozenTime,
                    isPlaying: false,
                    playbackRate: 0,
                    durationSeconds: durationSeconds,
                    force: true
                )
                publishNowPlaying(force: true)
                updateRemoteCommands()
            }

        case let .ended(shouldResume):
            let shouldAutoResume = shouldResume && wasPlayingBeforeInterruption && currentTrack != nil
            wasPlayingBeforeInterruption = false
            isInAudioInterruption = false
            playEventTracker.onInterruptionEnded(mediaCurrentTimeSeconds: currentTimeSeconds)

            if shouldAutoResume {
                guard activateAudioSessionIfNeeded() else {
                    return
                }
                backend.play()
                isPlaying = true
                playbackState = .playing
                updatePlaybackAnchor(
                    mediaSeconds: currentTimeSeconds,
                    isPlaying: true,
                    playbackRate: 1.0,
                    durationSeconds: durationSeconds,
                    force: true
                )
                playEventTracker.onPlaying(mediaCurrentTimeSeconds: currentTimeSeconds)
                publishNowPlaying(force: true)
                updateRemoteCommands()
            }
        }
    }

    private func handleAudioRouteChange(_ event: AudioRouteChangeEvent) {
        switch event {
        case .oldDeviceUnavailable:
            // Standard iOS behavior: pause cleanly when headphones unplug or CarPlay disconnects,
            // without corrupting queue state or double-counting PlayEvents.
            if isPlaying {
                pause()
            }
        case .newDeviceAvailable, .other:
            if currentTrack != nil {
                publishNowPlaying(force: true)
            }
        }
    }

    private func handleMediaServicesReset() {
        backend.handleMediaServicesReset()
        guard let track = currentTrack else {
            return
        }
        let resumePosition = currentTimeSeconds
        let shouldResume = isPlaying
        if shouldResume {
            _ = activateAudioSessionIfNeeded()
        }
        loadCurrentTrack(
            startAtSeconds: resumePosition,
            autoPlay: shouldResume,
            preservePlaySession: true
        )
        refreshNowPlayingArtworkIfNeeded(for: track)
    }

    private func handleSleepTimerExpired(_ reason: SleepTimerExpirationReason) {
        wasPlayingBeforeInterruption = false
        let frozenTime = playbackState == .playing ? interpolatedPlaybackSeconds() : currentTimeSeconds
        backend.pause()
        backend.setPrebufferedNext(nil)
        isPlaying = false
        currentTimeSeconds = frozenTime
        if currentTrack != nil {
            playbackState = .paused
        }
        updatePlaybackAnchor(
            mediaSeconds: frozenTime,
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: durationSeconds,
            force: true
        )
        playEventTracker.onPause(mediaCurrentTimeSeconds: frozenTime)
        statusNotice = reason.noticeMessage
        publishNowPlaying(force: true)
        updateRemoteCommands()
    }

    // MARK: - PlayEvent Dispatch

    private func finishCurrentSessionBeforeManualSwitch(notifyDjEarlySkip: Bool) {
        let outgoingTrack = currentTrack
        let event = playEventTracker.finishCurrentTrack(
            resetTrack: true,
            mediaCurrentTimeSeconds: currentTimeSeconds
        )
        flushPlayEvent(event)

        if notifyDjEarlySkip, let outgoingTrack {
            let listened = event?.listenedSeconds ?? 0
            dj.recordManualSkip(
                trackId: outgoingTrack.id,
                track: outgoingTrack,
                listenedSeconds: listened,
                durationSeconds: outgoingTrack.durationSeconds
            )
        }
    }

    private func flushPlayEvent(_ event: PendingPlayEvent?) {
        guard let event else {
            return
        }
        guard let apiService else {
            if let onDeferredPlayEvent {
                Task { await onDeferredPlayEvent(event) }
            }
            return
        }

        let deferredCallback = onDeferredPlayEvent
        Task { [weak self] in
            do {
                let result = try await apiService.recordPlayEvent(
                    trackId: event.trackId,
                    input: event.requestInput
                )
                await MainActor.run { [weak self] in
                    self?.queue.updateTrack(result.track)
                    self?.onTrackPlayEventRecorded?(result)
                }
            } catch let apiError as HumAPIError {
                switch OfflineSyncClassifier.classify(apiError) {
                case .dropPermanent:
                    break
                case .retryWithBackoff, .retainAndPauseAuth:
                    await deferredCallback?(event)
                }
            } catch {
                await deferredCallback?(event)
            }
        }
    }

    // MARK: - Now Playing & Remote Commands

    private func refreshNowPlayingArtworkIfNeeded(for track: Track) {
        guard let hash = track.artworkHash, !hash.isEmpty else {
            artworkTaskBox.cancel()
            currentArtworkHash = nil
            currentArtworkData = nil
            return
        }

        if hash == currentArtworkHash, currentArtworkData != nil {
            return
        }

        currentArtworkHash = hash
        currentArtworkData = nil

        let cache = artworkCache
        let fetcher = apiService
        let resolver = offlineResolver
        let expectedTrackId = track.id

        let task = Task { [weak self] in
            let data = await cache.squareArtworkData(
                forHash: hash,
                fetcher: fetcher,
                offlineResolver: resolver
            )
            guard !Task.isCancelled else { return }
            await MainActor.run { [weak self] in
                guard let self,
                      self.currentTrack?.id == expectedTrackId,
                      self.currentArtworkHash == hash
                else {
                    return
                }
                self.currentArtworkData = data
                self.publishNowPlaying(force: true)
            }
        }
        artworkTaskBox.replace(with: task)
    }

    private func publishNowPlaying(force _: Bool) {
        guard let nowPlayingPublisher else {
            return
        }
        guard let track = currentTrack else {
            nowPlayingPublisher.clear()
            return
        }

        lastNowPlayingPublishSeconds = currentTimeSeconds

        let mappedState: NowPlayingPlaybackState
        switch playbackState {
        case .playing:
            mappedState = .playing
        case .paused, .buffering, .loading:
            mappedState = .paused
        case .idle, .failed:
            mappedState = .stopped
        }

        let artistName = track.metadata.artist
            ?? track.metadata.albumArtist
            ?? "Unknown Artist"
        let artworkDataForTrack = (track.artworkHash == currentArtworkHash) ? currentArtworkData : nil

        nowPlayingPublisher.update(
            NowPlayingSnapshot(
                trackId: track.id,
                title: track.metadata.title,
                artist: artistName,
                album: track.metadata.album ?? "",
                durationSeconds: durationSeconds > 0 ? durationSeconds : track.durationSeconds,
                elapsedSeconds: currentTimeSeconds,
                playbackRate: isPlaying ? 1.0 : 0.0,
                playbackState: mappedState,
                artworkHash: track.artworkHash,
                artworkData: artworkDataForTrack
            )
        )
    }

    private func updateRemoteCommands() {
        guard let remoteCommandController else {
            return
        }
        guard currentTrack != nil else {
            remoteCommandController.update(configuration: .disabled)
            return
        }
        let duration = durationSeconds > 0 ? durationSeconds : (currentTrack?.durationSeconds ?? 0)
        remoteCommandController.update(
            configuration: RemoteCommandConfiguration(
                playEnabled: true,
                pauseEnabled: true,
                togglePlayPauseEnabled: true,
                nextTrackEnabled: queue.state.canAdvance(reason: .manual),
                previousTrackEnabled: true,
                changePlaybackPositionEnabled: duration > 0
            )
        )
    }

    private func stopPlaybackPreservingNothing() {
        artworkTaskBox.cancel()
        prewarmTaskBox.cancel()
        backend.stopAndClear()
        activeDescriptor = nil
        playbackState = .idle
        isPlaying = false
        currentTimeSeconds = 0
        durationSeconds = 0
        playbackAnchor = .zero
        activeStreamVariant = .original
        activeSourceIsOffline = false
        nowPlayingPublisher?.clear()
        remoteCommandController?.update(configuration: .disabled)
        notifyCurrentTrackChangedIfNeeded(nil)
    }

    private func notifyCurrentTrackChangedIfNeeded(_ track: Track?) {
        let nextId = track?.id
        guard lastNotifiedTrackId != nextId else {
            return
        }
        lastNotifiedTrackId = nextId
        onCurrentTrackChanged?(track)
    }

    private func updatePlaybackAnchor(
        mediaSeconds: Double,
        isPlaying: Bool,
        playbackRate: Double,
        durationSeconds: Double,
        uptimeSeconds: TimeInterval? = nil,
        force: Bool
    ) {
        let nowUptime = uptimeSeconds ?? monotonicNow()
        let next = PlaybackTimeAnchor(
            anchorMediaSeconds: mediaSeconds,
            anchorUptimeSeconds: nowUptime,
            isPlaying: isPlaying,
            playbackRate: isPlaying ? (playbackRate > 0 ? playbackRate : 1.0) : 0,
            durationSeconds: durationSeconds
        )
        if !force {
            let projected = playbackAnchor.interpolatedSeconds(atUptime: nowUptime)
            let drift = abs(next.anchorMediaSeconds - projected)
            let elapsedSinceAnchor = nowUptime - playbackAnchor.anchorUptimeSeconds
            let samePlayState = playbackAnchor.isPlaying == next.isPlaying
                && abs(playbackAnchor.playbackRate - next.playbackRate) <= 0.001
                && abs(playbackAnchor.durationSeconds - next.durationSeconds) <= 0.1
            if samePlayState
                && drift < Self.anchorDriftResyncThresholdSeconds
                && elapsedSinceAnchor >= 0
                && elapsedSinceAnchor < Self.anchorMaxRefreshIntervalSeconds
            {
                return
            }
        }
        playbackAnchor = next
    }

    private func recordHandledEndedDescriptor(_ id: UUID) {
        if handledEndedDescriptorIds.count > 32 {
            handledEndedDescriptorIds.removeAll(keepingCapacity: true)
        }
        handledEndedDescriptorIds.insert(id)
    }
}
