import Foundation
import XCTest
@testable import HumKit

private final class MutableMonotonicClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: TimeInterval

    init(start: TimeInterval = 1_000) {
        self.current = start
    }

    func now() -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return current
    }

    func advance(by seconds: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        current += seconds
    }
}

final class SleepTimerAndPlayEventTests: XCTestCase {
    @MainActor
    func testSleepTimerCountdownMonotonicExpiryAndCancel() {
        let clock = MutableMonotonicClock(start: 5_000)
        var reasons: [SleepTimerExpirationReason] = []

        let timer = SleepTimer(
            monotonicNow: { clock.now() },
            enableBackgroundTickLoop: false
        )
        timer.onExpired = { reason in
            reasons.append(reason)
        }

        timer.setPreset(.minutes15)
        XCTAssertEqual(timer.snapshot.mode, .countdown)
        XCTAssertEqual(timer.snapshot.remainingSeconds, 900)
        XCTAssertEqual(timer.snapshot.label, "15m")

        // Advance 14m 30s -> 30s remaining
        clock.advance(by: 870)
        XCTAssertFalse(timer.syncNow())
        XCTAssertEqual(timer.snapshot.remainingSeconds, 30)
        XCTAssertEqual(timer.snapshot.label, "30s")
        XCTAssertEqual(reasons, [])

        // Advance past deadline (simulating background suspension) -> expires once on syncNow
        clock.advance(by: 45)
        XCTAssertTrue(timer.syncNow())
        XCTAssertEqual(timer.snapshot, .off)
        XCTAssertEqual(reasons, [.countdownElapsed])

        // Re-calling syncNow is a no-op
        XCTAssertFalse(timer.syncNow())
        XCTAssertEqual(reasons.count, 1)

        // Cancel prevents expiry
        timer.setPreset(.minutes30)
        XCTAssertEqual(timer.snapshot.mode, .countdown)
        timer.cancel()
        clock.advance(by: 2_000)
        XCTAssertFalse(timer.syncNow())
        XCTAssertEqual(timer.snapshot, .off)
        XCTAssertEqual(reasons.count, 1)
    }

    @MainActor
    func testSleepTimerEndOfTrackAndBackgroundTrackBoundaryExpiry() {
        let clock = MutableMonotonicClock(start: 100)
        var reasons: [SleepTimerExpirationReason] = []

        let timer = SleepTimer(
            monotonicNow: { clock.now() },
            enableBackgroundTickLoop: false
        )
        timer.onExpired = { reasons.append($0) }

        // End of track mode never expires on syncNow, expires cleanly on track boundary.
        timer.setPreset(.endOfTrack)
        XCTAssertEqual(timer.snapshot.mode, .endOfTrack)
        XCTAssertEqual(timer.snapshot.label, "End")
        clock.advance(by: 500)
        XCTAssertFalse(timer.syncNow())
        XCTAssertTrue(timer.consumeTrackBoundaryExpiry())
        XCTAssertEqual(timer.snapshot, .off)
        XCTAssertEqual(reasons, [.endOfTrack])
        XCTAssertFalse(timer.consumeTrackBoundaryExpiry())

        // Countdown whose monotonic deadline passed while backgrounded is caught on track boundary.
        timer.setPreset(.minutes15)
        clock.advance(by: 901)
        XCTAssertTrue(timer.consumeTrackBoundaryExpiry())
        XCTAssertEqual(timer.snapshot, .off)
        XCTAssertEqual(reasons, [.endOfTrack, .countdownElapsed])
    }

    func testPlayEventTrackerSingleCountAcrossPauseInterruptionAndScrub() {
        let clock = MutableMonotonicClock(start: 200)
        let fixedWallDate = Date(timeIntervalSince1970: 1_766_500_000)
        let tracker = PlayEventTracker(
            monotonicNow: { clock.now() },
            wallClockNow: { fixedWallDate }
        )

        XCTAssertNil(tracker.beginTrack(trackId: "trk-001", durationSeconds: 180))
        let sessionId = tracker.currentPlaySessionId
        XCTAssertNotNil(sessionId)

        // Play for 20s
        tracker.onPlaying(mediaCurrentTimeSeconds: 0)
        clock.advance(by: 20)
        tracker.onTimeUpdate(mediaCurrentTimeSeconds: 20)

        // Pause for 120s — must NOT count or emit
        tracker.onPause(mediaCurrentTimeSeconds: 20)
        clock.advance(by: 120)
        tracker.onTimeUpdate(mediaCurrentTimeSeconds: 20, isPaused: true)

        // Resume for 15s
        tracker.onPlaying(mediaCurrentTimeSeconds: 20)
        clock.advance(by: 15)
        tracker.onTimeUpdate(mediaCurrentTimeSeconds: 35)

        // Interruption (phone call) for 90s — must NOT count or reset session
        tracker.onInterruptionBegan(mediaCurrentTimeSeconds: 35)
        clock.advance(by: 90)
        tracker.onInterruptionEnded(mediaCurrentTimeSeconds: 35)

        // Resume and scrub forward from 35s -> 150s — scrub delta must NOT inflate listenedSeconds!
        tracker.onPlaying(mediaCurrentTimeSeconds: 35)
        tracker.onSeek(toMediaTimeSeconds: 150)
        clock.advance(by: 30)
        tracker.onTimeUpdate(mediaCurrentTimeSeconds: 180)

        // Track completes -> single PlayEvent with 20 + 15 + 30 = 65.0s
        let completed = tracker.completeCurrentTrack(mediaCurrentTimeSeconds: 180)
        XCTAssertNotNil(completed)
        XCTAssertEqual(completed?.playSessionId, sessionId)
        XCTAssertEqual(completed?.trackId, "trk-001")
        XCTAssertEqual(completed?.listenedSeconds, 65.0)
        XCTAssertEqual(completed?.completed, true)
        XCTAssertTrue(completed?.playedAt.hasSuffix("Z") == true)

        // Duplicate end-of-item or switch flush for the same play session MUST return nil!
        XCTAssertNil(tracker.completeCurrentTrack(mediaCurrentTimeSeconds: 180))
        XCTAssertNil(tracker.finishCurrentTrack(resetTrack: true, mediaCurrentTimeSeconds: 180))
    }

    func testPlayEventTrackerDurationClampingAndCountThresholdParity() {
        // Mirrors `@hum/domain` `clampPlayEventListenedSeconds` and `shouldCountAsTrackPlay`.
        XCTAssertEqual(PlayEventTracker.clampListenedSeconds(500, trackDurationSeconds: 100), 200)
        XCTAssertEqual(PlayEventTracker.clampListenedSeconds(100, trackDurationSeconds: 10), 40)
        XCTAssertEqual(PlayEventTracker.clampListenedSeconds(-5, trackDurationSeconds: 100), 0)

        XCTAssertTrue(PlayEventTracker.shouldCountAsTrackPlay(listenedSeconds: 5, trackDurationSeconds: 200, completed: true))
        XCTAssertTrue(PlayEventTracker.shouldCountAsTrackPlay(listenedSeconds: 30, trackDurationSeconds: 200, completed: false))
        XCTAssertTrue(PlayEventTracker.shouldCountAsTrackPlay(listenedSeconds: 15, trackDurationSeconds: 30, completed: false))
        XCTAssertFalse(PlayEventTracker.shouldCountAsTrackPlay(listenedSeconds: 14.9, trackDurationSeconds: 200, completed: false))
    }

    func testPlayEventTrackerDropsSubThresholdSkips() {
        let clock = MutableMonotonicClock(start: 10)
        let tracker = PlayEventTracker(monotonicNow: { clock.now() })

        _ = tracker.beginTrack(trackId: "trk-skip", durationSeconds: 200)
        tracker.onPlaying(mediaCurrentTimeSeconds: 0)
        clock.advance(by: 0.4)
        tracker.onTimeUpdate(mediaCurrentTimeSeconds: 0.4)

        // 0.4s is below the 1.0s minimum flush threshold for incomplete skips.
        XCTAssertNil(tracker.finishCurrentTrack(resetTrack: true, mediaCurrentTimeSeconds: 0.4))
    }
}
