import Foundation
import Observation

/// Canonical `SleepTimer` presets matching the cross-platform `hum` domain.
public enum SleepTimerPreset: Equatable, Hashable, CaseIterable, Sendable {
    case off
    case minutes15
    case minutes30
    case minutes45
    case minutes60
    case endOfTrack

    public var durationSeconds: TimeInterval? {
        switch self {
        case .off, .endOfTrack:
            return nil
        case .minutes15:
            return 15 * 60
        case .minutes30:
            return 30 * 60
        case .minutes45:
            return 45 * 60
        case .minutes60:
            return 60 * 60
        }
    }

    public var displayLabel: String {
        switch self {
        case .off:
            return "Off"
        case .minutes15:
            return "15 min"
        case .minutes30:
            return "30 min"
        case .minutes45:
            return "45 min"
        case .minutes60:
            return "60 min"
        case .endOfTrack:
            return "End of track"
        }
    }
}

public enum SleepTimerMode: String, Equatable, Hashable, Sendable {
    case off
    case countdown
    case endOfTrack = "end_of_track"
}

public enum SleepTimerExpirationReason: Equatable, Hashable, Sendable {
    case countdownElapsed
    case endOfTrack

    public var noticeMessage: String {
        switch self {
        case .countdownElapsed:
            return "Sleep timer paused playback"
        case .endOfTrack:
            return "Sleep timer paused at end of track"
        }
    }
}

public struct SleepTimerSnapshot: Equatable, Sendable {
    public let mode: SleepTimerMode
    public let preset: SleepTimerPreset
    public let remainingSeconds: Int?
    public let label: String?

    public static let off = SleepTimerSnapshot(
        mode: .off,
        preset: .off,
        remainingSeconds: nil,
        label: nil
    )

    public var isActive: Bool {
        mode != .off
    }

    public init(
        mode: SleepTimerMode,
        preset: SleepTimerPreset,
        remainingSeconds: Int?,
        label: String?
    ) {
        self.mode = mode
        self.preset = preset
        self.remainingSeconds = remainingSeconds
        self.label = label
    }

    public static func formatLabel(mode: SleepTimerMode, remainingSeconds: Int?) -> String? {
        switch mode {
        case .off:
            return nil
        case .endOfTrack:
            return "End"
        case .countdown:
            guard let remainingSeconds else {
                return nil
            }
            let clamped = max(0, remainingSeconds)
            if clamped >= 60 {
                let minutes = Int(ceil(Double(clamped) / 60.0))
                return "\(minutes)m"
            }
            return "\(max(1, clamped))s"
        }
    }
}

/// Monotonic `SleepTimer` (`15m`, `30m`, `45m`, `60m`, `end_of_track`) immune to wall-clock / DST
/// shifts. Checks expiry on periodic ticks, track boundaries (`consumeTrackBoundaryExpiry`), and
/// foreground resume (`syncNow`) so background-suspended countdowns always pause cleanly on iOS.
@MainActor
@Observable
public final class SleepTimer {
    public private(set) var snapshot: SleepTimerSnapshot = .off
    public var onExpired: (@MainActor (SleepTimerExpirationReason) -> Void)?

    private let monotonicNow: @Sendable () -> TimeInterval
    private let enableBackgroundTickLoop: Bool
    private var expiresAtMonotonic: TimeInterval?
    private let tickTaskBox = CancellableTaskBox()

    public init(
        monotonicNow: @escaping @Sendable () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        enableBackgroundTickLoop: Bool = true
    ) {
        self.monotonicNow = monotonicNow
        self.enableBackgroundTickLoop = enableBackgroundTickLoop
    }

    /// Configures a preset (`off`, `15m`, `30m`, `45m`, `60m`, or `end_of_track`).
    public func setPreset(_ preset: SleepTimerPreset) {
        stopTickLoop()

        switch preset {
        case .off:
            expiresAtMonotonic = nil
            snapshot = .off
        case .endOfTrack:
            expiresAtMonotonic = nil
            snapshot = SleepTimerSnapshot(
                mode: .endOfTrack,
                preset: .endOfTrack,
                remainingSeconds: nil,
                label: SleepTimerSnapshot.formatLabel(mode: .endOfTrack, remainingSeconds: nil)
            )
        case .minutes15, .minutes30, .minutes45, .minutes60:
            let duration = preset.durationSeconds ?? 0
            expiresAtMonotonic = monotonicNow() + duration
            let remaining = max(1, Int(ceil(duration)))
            snapshot = SleepTimerSnapshot(
                mode: .countdown,
                preset: preset,
                remainingSeconds: remaining,
                label: SleepTimerSnapshot.formatLabel(mode: .countdown, remainingSeconds: remaining)
            )
            startTickLoopIfEnabled()
        }
    }

    /// Cancels any active countdown or `end_of_track` timer without firing `onExpired`.
    public func cancel() {
        stopTickLoop()
        expiresAtMonotonic = nil
        snapshot = .off
    }

    /// Evaluates monotonic time immediately. Call on foreground resume and periodic playback ticks.
    /// Returns `true` when the countdown expired during this check.
    @discardableResult
    public func syncNow() -> Bool {
        guard snapshot.mode == .countdown, let expiresAt = expiresAtMonotonic else {
            return false
        }

        let remaining = expiresAt - monotonicNow()
        if remaining <= 0 {
            expire(reason: .countdownElapsed)
            return true
        }

        let remainingSeconds = max(1, Int(ceil(remaining)))
        let nextSnapshot = SleepTimerSnapshot(
            mode: .countdown,
            preset: snapshot.preset,
            remainingSeconds: remainingSeconds,
            label: SleepTimerSnapshot.formatLabel(mode: .countdown, remainingSeconds: remainingSeconds)
        )
        if nextSnapshot != snapshot {
            snapshot = nextSnapshot
        }
        return false
    }

    /// Synchronously evaluated when a Track finishes playing.
    /// Returns `true` when playback should pause instead of advancing (either `end_of_track` mode
    /// or a countdown whose monotonic deadline passed while backgrounded).
    @discardableResult
    public func consumeTrackBoundaryExpiry() -> Bool {
        switch snapshot.mode {
        case .off:
            return false
        case .endOfTrack:
            expire(reason: .endOfTrack)
            return true
        case .countdown:
            guard let expiresAt = expiresAtMonotonic else {
                return false
            }
            if monotonicNow() >= expiresAt {
                expire(reason: .countdownElapsed)
                return true
            }
            return false
        }
    }

    // MARK: - Private Helpers

    private func expire(reason: SleepTimerExpirationReason) {
        stopTickLoop()
        expiresAtMonotonic = nil
        snapshot = .off
        onExpired?(reason)
    }

    private func startTickLoopIfEnabled() {
        guard enableBackgroundTickLoop else {
            return
        }
        let task = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self else {
                    break
                }
                if self.syncNow() || self.snapshot.mode != .countdown {
                    break
                }
            }
        }
        tickTaskBox.replace(with: task)
    }

    private func stopTickLoop() {
        tickTaskBox.cancel()
    }
}
