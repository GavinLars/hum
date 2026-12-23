import Foundation

/// Single deduplicated listening record ready for `POST /api/tracks/:id/play-events`
/// (or offline queueing in Ticket 070).
public struct PendingPlayEvent: Equatable, Sendable {
    public let playSessionId: UUID
    public let trackId: String
    public let listenedSeconds: Double
    public let completed: Bool
    public let playedAt: String

    public init(
        playSessionId: UUID,
        trackId: String,
        listenedSeconds: Double,
        completed: Bool,
        playedAt: String
    ) {
        self.playSessionId = playSessionId
        self.trackId = trackId
        self.listenedSeconds = listenedSeconds
        self.completed = completed
        self.playedAt = playedAt
    }

    public var requestInput: RecordPlayEventInput {
        RecordPlayEventInput(
            listenedSeconds: listenedSeconds,
            completed: completed,
            playedAt: playedAt
        )
    }
}

/// Narrow transport seam for reporting `PlayEvent`s, conformed to by `HumAPIClient`.
public protocol PlayEventReporting: Sendable {
    func recordPlayEvent(
        trackId: String,
        input: RecordPlayEventInput
    ) async throws -> RecordPlayEventResult
}

extension HumAPIClient: PlayEventReporting {}

/// Deterministic, single-count `PlayEvent` accumulator matching `@hum/domain` (`stats.ts`) and
/// `apps/web/src/player/listening-tracker.ts`:
/// - Counts ONLY active, unpaused, non-buffering, non-interrupted playback elapsed time using
///   `min(monotonicDelta, mediaDelta / safeRate)` so pauses, interruptions, route unplugs,
///   background stalls, and scrubbing can NEVER inflate listening time.
/// - Emits AT MOST ONE `PendingPlayEvent` per play session (`playSessionId`), deduplicating
///   pause/resume cycles, audio interruptions, route changes, and duplicate end-of-item callbacks.
public final class PlayEventTracker {
    public static let maxPlayEventSeconds: Double = 86_400
    public static let clientMaxDurationMultiplier: Double = 2
    public static let minOverrunGraceSeconds: Double = 30
    public static let countMinSeconds: Double = 30
    public static let countMinRatio: Double = 0.5
    public static let defaultMinFlushSeconds: Double = 1.0

    private let monotonicNow: @Sendable () -> TimeInterval
    private let wallClockNow: @Sendable () -> Date
    private let minFlushSeconds: Double

    private var playSessionId: UUID?
    private var activeTrackId: String?
    private var activeTrackDurationSeconds: Double = 0
    private var accumulatedSeconds: Double = 0
    private var playingSinceMonotonic: TimeInterval?
    private var lastMediaTimeSeconds: Double?
    private var hasObservedMediaTime = false
    private var isPlaying = false
    private var isBuffering = false
    private var isInterrupted = false
    private var hasEmittedForCurrentSession = false

    public init(
        monotonicNow: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        wallClockNow: @escaping @Sendable () -> Date = { Date() },
        minFlushSeconds: Double = PlayEventTracker.defaultMinFlushSeconds
    ) {
        self.monotonicNow = monotonicNow
        self.wallClockNow = wallClockNow
        self.minFlushSeconds = minFlushSeconds
    }

    public var currentTrackId: String? {
        activeTrackId
    }

    public var currentPlaySessionId: UUID? {
        playSessionId
    }

    public var currentAccumulatedSeconds: Double {
        let liveDelta: Double
        if let since = playingSinceMonotonic, !hasObservedMediaTime {
            liveDelta = max(0, monotonicNow() - since)
        } else {
            liveDelta = 0
        }
        return Self.roundToTenth(accumulatedSeconds + liveDelta)
    }

    // MARK: - Canonical Domain Helpers

    /// Mirrors `shouldCountAsTrackPlay` in `@hum/domain`:
    /// completed playback, >= 30s listened, or >= 50% of track duration.
    public static func shouldCountAsTrackPlay(
        listenedSeconds: Double,
        trackDurationSeconds: Double,
        completed: Bool
    ) -> Bool {
        guard listenedSeconds.isFinite, listenedSeconds > 0 else {
            return false
        }
        if completed {
            return true
        }
        if listenedSeconds >= countMinSeconds {
            return true
        }
        if trackDurationSeconds.isFinite,
           trackDurationSeconds > 0,
           listenedSeconds >= trackDurationSeconds * countMinRatio
        {
            return true
        }
        return false
    }

    /// Mirrors `clampPlayEventListenedSeconds` in `@hum/domain`.
    public static func clampListenedSeconds(
        _ listenedSeconds: Double,
        trackDurationSeconds: Double,
        maxDurationMultiplier: Double = clientMaxDurationMultiplier,
        minOverrunGraceSeconds: Double = minOverrunGraceSeconds
    ) -> Double {
        guard listenedSeconds.isFinite, listenedSeconds > 0 else {
            return 0
        }
        let cappedGlobal = min(listenedSeconds, maxPlayEventSeconds)
        guard trackDurationSeconds.isFinite, trackDurationSeconds > 0 else {
            return cappedGlobal
        }
        let trackCap = min(
            maxPlayEventSeconds,
            max(
                trackDurationSeconds * maxDurationMultiplier,
                trackDurationSeconds + minOverrunGraceSeconds
            )
        )
        return min(cappedGlobal, trackCap)
    }

    // MARK: - Lifecycle Events

    /// Starts tracking a fresh play session for `trackId`, flushing any previous un-emitted session
    /// as an incomplete `PendingPlayEvent` if it met the minimum listening threshold.
    @discardableResult
    public func beginTrack(
        trackId: String?,
        durationSeconds: Double?,
        previousMediaTimeSeconds: Double? = nil
    ) -> PendingPlayEvent? {
        let flushed = activeTrackId != nil
            ? flush(
                completed: false,
                resetTrack: true,
                mediaCurrentTimeSeconds: previousMediaTimeSeconds
            )
            : nil

        guard let trackId, !trackId.isEmpty else {
            clearState()
            return flushed
        }

        playSessionId = UUID()
        activeTrackId = trackId
        activeTrackDurationSeconds = Self.normalizeFiniteNonNegative(durationSeconds) ?? 0
        accumulatedSeconds = 0
        playingSinceMonotonic = nil
        lastMediaTimeSeconds = nil
        hasObservedMediaTime = false
        isPlaying = false
        isBuffering = false
        isInterrupted = false
        hasEmittedForCurrentSession = false
        return flushed
    }

    public func setTrackDuration(_ durationSeconds: Double?) {
        if let valid = Self.normalizeFiniteNonNegative(durationSeconds), valid > 0 {
            activeTrackDurationSeconds = valid
        }
    }

    /// Marks active playback started/resumed. Never resets `playSessionId` or emits a duplicate play.
    public func onPlaying(mediaCurrentTimeSeconds: Double? = nil) {
        isPlaying = true
        isBuffering = false
        isInterrupted = false
        resumeTimerIfActive(mediaCurrentTimeSeconds: mediaCurrentTimeSeconds)
    }

    /// Marks user pause or route-change pause. Freezes accumulation without emitting or resetting session.
    public func onPause(mediaCurrentTimeSeconds: Double? = nil) {
        accumulateActiveDelta(mediaCurrentTimeSeconds: mediaCurrentTimeSeconds)
        isPlaying = false
    }

    /// Marks buffering stall. Freezes accumulation without resetting session.
    public func onBuffering(mediaCurrentTimeSeconds: Double? = nil) {
        accumulateActiveDelta(mediaCurrentTimeSeconds: mediaCurrentTimeSeconds)
        isBuffering = true
    }

    /// Marks audio interruption began (phone call / Siri). Freezes accumulation without emitting.
    public func onInterruptionBegan(mediaCurrentTimeSeconds: Double? = nil) {
        accumulateActiveDelta(mediaCurrentTimeSeconds: mediaCurrentTimeSeconds)
        isInterrupted = true
        isPlaying = false
    }

    /// Marks audio interruption ended. Playback accumulation only resumes once `onPlaying` fires.
    public func onInterruptionEnded(mediaCurrentTimeSeconds: Double? = nil) {
        isInterrupted = false
        if let valid = Self.normalizeFiniteNonNegative(mediaCurrentTimeSeconds) {
            lastMediaTimeSeconds = valid
            hasObservedMediaTime = true
        }
    }

    /// Records a scrub/seek so the jump delta is never credited as listened time.
    public func onSeek(toMediaTimeSeconds targetSeconds: Double) {
        if let valid = Self.normalizeFiniteNonNegative(targetSeconds) {
            lastMediaTimeSeconds = valid
            hasObservedMediaTime = true
        }
        if playingSinceMonotonic != nil {
            playingSinceMonotonic = monotonicNow()
        }
    }

    /// Periodic time update during active playback.
    public func onTimeUpdate(
        mediaCurrentTimeSeconds: Double,
        isPaused: Bool = false,
        playbackRate: Double = 1.0
    ) {
        let validMediaTime = Self.normalizeFiniteNonNegative(mediaCurrentTimeSeconds)
        if isPaused {
            accumulateActiveDelta(
                mediaCurrentTimeSeconds: validMediaTime,
                playbackRate: playbackRate
            )
            isPlaying = false
            return
        }
        if !isPlaying || isBuffering || isInterrupted {
            if let validMediaTime {
                lastMediaTimeSeconds = validMediaTime
                hasObservedMediaTime = true
            }
            return
        }
        guard let validMediaTime else {
            return
        }
        accumulateActiveDelta(
            mediaCurrentTimeSeconds: validMediaTime,
            playbackRate: playbackRate
        )
        if activeTrackId != nil && isPlaying && !isBuffering && !isInterrupted {
            playingSinceMonotonic = monotonicNow()
        }
    }

    /// Emits the single completed `PlayEvent` for the current play session (idempotent: subsequent
    /// calls for the same play session return `nil`).
    public func completeCurrentTrack(mediaCurrentTimeSeconds: Double? = nil) -> PendingPlayEvent? {
        flush(
            completed: true,
            resetTrack: false,
            mediaCurrentTimeSeconds: mediaCurrentTimeSeconds
        )
    }

    /// Emits a single partial/finished `PlayEvent` when switching tracks or stopping (idempotent).
    public func finishCurrentTrack(
        resetTrack: Bool = true,
        mediaCurrentTimeSeconds: Double? = nil
    ) -> PendingPlayEvent? {
        flush(
            completed: false,
            resetTrack: resetTrack,
            mediaCurrentTimeSeconds: mediaCurrentTimeSeconds
        )
    }

    /// Clears all state without emitting (used on sign-out / session revocation).
    public func reset() {
        clearState()
    }

    // MARK: - Private Implementation

    private func flush(
        completed: Bool,
        resetTrack: Bool,
        mediaCurrentTimeSeconds: Double?
    ) -> PendingPlayEvent? {
        accumulateActiveDelta(mediaCurrentTimeSeconds: mediaCurrentTimeSeconds)

        let sessionId = playSessionId
        let trackId = activeTrackId
        let alreadyEmitted = hasEmittedForCurrentSession
        let clampedSeconds = Self.clampListenedSeconds(
            accumulatedSeconds,
            trackDurationSeconds: activeTrackDurationSeconds
        )
        let listenedSeconds = Self.roundToTenth(clampedSeconds)
        accumulatedSeconds = 0

        if resetTrack {
            clearState()
        } else if completed {
            isPlaying = false
            lastMediaTimeSeconds = 0
            hasEmittedForCurrentSession = true
        } else {
            hasEmittedForCurrentSession = true
        }

        guard !alreadyEmitted, let sessionId, let trackId else {
            return nil
        }

        let meetsMinimum = listenedSeconds >= minFlushSeconds
            || (completed && listenedSeconds > 0)
        guard meetsMinimum else {
            return nil
        }

        return PendingPlayEvent(
            playSessionId: sessionId,
            trackId: trackId,
            listenedSeconds: listenedSeconds,
            completed: completed,
            playedAt: Self.iso8601Timestamp(from: wallClockNow())
        )
    }

    private func accumulateActiveDelta(
        mediaCurrentTimeSeconds: Double?,
        playbackRate: Double = 1.0
    ) {
        let validMediaTime = Self.normalizeFiniteNonNegative(mediaCurrentTimeSeconds)
        if let since = playingSinceMonotonic {
            let wallDeltaSec = max(0, monotonicNow() - since)
            if let validMediaTime {
                if let lastMediaTime = lastMediaTimeSeconds {
                    let mediaDeltaSec = validMediaTime - lastMediaTime
                    if mediaDeltaSec > 0 {
                        let safeRate: Double
                        if playbackRate.isFinite && playbackRate > 0 {
                            safeRate = min(4.0, max(0.25, playbackRate))
                        } else {
                            safeRate = 1.0
                        }
                        accumulatedSeconds += min(wallDeltaSec, mediaDeltaSec / safeRate)
                    }
                } else {
                    accumulatedSeconds += wallDeltaSec
                }
                lastMediaTimeSeconds = validMediaTime
                hasObservedMediaTime = true
            } else if !hasObservedMediaTime {
                accumulatedSeconds += wallDeltaSec
            }
            playingSinceMonotonic = nil
        } else if let validMediaTime {
            lastMediaTimeSeconds = validMediaTime
            hasObservedMediaTime = true
        }
    }

    private func resumeTimerIfActive(mediaCurrentTimeSeconds: Double?) {
        if let valid = Self.normalizeFiniteNonNegative(mediaCurrentTimeSeconds) {
            lastMediaTimeSeconds = valid
            hasObservedMediaTime = true
        }
        if activeTrackId != nil
            && !hasEmittedForCurrentSession
            && isPlaying
            && !isBuffering
            && !isInterrupted
            && playingSinceMonotonic == nil
        {
            playingSinceMonotonic = monotonicNow()
        }
    }

    private func clearState() {
        playSessionId = nil
        activeTrackId = nil
        activeTrackDurationSeconds = 0
        accumulatedSeconds = 0
        playingSinceMonotonic = nil
        lastMediaTimeSeconds = nil
        hasObservedMediaTime = false
        isPlaying = false
        isBuffering = false
        isInterrupted = false
        hasEmittedForCurrentSession = false
    }

    private static func roundToTenth(_ seconds: Double) -> Double {
        (seconds * 10.0).rounded() / 10.0
    }

    private static func normalizeFiniteNonNegative(_ value: Double?) -> Double? {
        guard let value, value.isFinite, value >= 0 else {
            return nil
        }
        return value
    }

    private static func iso8601Timestamp(from date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: date)
    }
}
