import Foundation
import XCTest
@testable import HumKit

private actor MockTrackLyricsFetcher: TrackLyricsFetching, TrackLyricsOffsetUpdating {
    private var responses: [String: Result<Lyrics, Error>]
    private(set) var requestedTrackIds: [String] = []
    private(set) var updatedOffsets: [(trackId: String, syncOffsetMs: Int)] = []
    private var updateOffsetError: Error?
    private var delayNanoseconds: UInt64

    init(
        responses: [String: Result<Lyrics, Error>] = [:],
        updateOffsetError: Error? = nil,
        delayNanoseconds: UInt64 = 0
    ) {
        self.responses = responses
        self.updateOffsetError = updateOffsetError
        self.delayNanoseconds = delayNanoseconds
    }

    func setResponse(_ result: Result<Lyrics, Error>, forTrackId trackId: String) {
        responses[trackId] = result
    }

    func getTrackLyrics(trackId: String, refresh: Bool?) async throws -> Lyrics {
        requestedTrackIds.append(trackId)
        if delayNanoseconds > 0 {
            try? await Task.sleep(nanoseconds: delayNanoseconds)
        }
        guard let result = responses[trackId] else {
            return .notFound(trackId: trackId, fetchedAt: "2026-12-23T00:00:00.000Z")
        }
        return try result.get()
    }

    func updateTrackLyricsOffset(trackId: String, syncOffsetMs: Int) async throws -> Lyrics {
        updatedOffsets.append((trackId: trackId, syncOffsetMs: syncOffsetMs))
        if let updateOffsetError {
            throw updateOffsetError
        }
        if case let .success(existing) = responses[trackId] {
            let updated = existing.withSyncOffsetMs(syncOffsetMs)
            responses[trackId] = .success(updated)
            return updated
        }
        return .found(
            trackId: trackId,
            source: .lrclib,
            plainLyrics: nil,
            syncedLrc: "[00:05.00] Line one",
            syncedLines: [],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T00:00:00.000Z",
            syncOffsetMs: syncOffsetMs
        )
    }
}

private struct MockOfflineLyricsResolver: OfflineLyricsResolving {
    let entries: [String: Lyrics]

    func localLyrics(forTrackId trackId: String) -> Lyrics? {
        entries[trackId]
    }
}

final class LyricsParserTests: XCTestCase {
    func testParsesStandardLrcWithMetadataOffsetAndInstrumentalBreaks() {
        let rawLrc = """
        \u{FEFF}[ar:Daft Punk]
        [ti:Digital Love]
        [offset:500]
        [00:01.00] First line
        [00:05.25] Second line
        [00:08.00]
        [00:12.500] After instrumental break
        not a valid timestamp line
        [bad:tag] Ignored
        """

        let parsed = LyricsParser.parseLrc(rawLrc)
        XCTAssertFalse(parsed.hasWordTimings)
        XCTAssertEqual(parsed.lines.count, 3)

        // Offset +500ms shifts timestamps earlier by 500ms.
        XCTAssertEqual(parsed.lines[0].startTimeMs, 500)
        XCTAssertEqual(parsed.lines[0].endTimeMs, 4750)
        XCTAssertEqual(parsed.lines[0].text, "First line")

        // Instrumental break at 00:08.00 (-500ms = 7500ms) closes Second line and is omitted.
        XCTAssertEqual(parsed.lines[1].startTimeMs, 4750)
        XCTAssertEqual(parsed.lines[1].endTimeMs, 7500)
        XCTAssertEqual(parsed.lines[1].text, "Second line")

        XCTAssertEqual(parsed.lines[2].startTimeMs, 12000)
        XCTAssertNil(parsed.lines[2].endTimeMs)
        XCTAssertEqual(parsed.lines[2].text, "After instrumental break")

        XCTAssertEqual(parsed.plainText, "First line\nSecond line\nAfter instrumental break")
    }

    func testParsesMultiTimestampLinesAndSortsChronologically() {
        let rawLrc = """
        [00:20.00] Verse two
        [00:05.00][00:35.50] Repeating chorus
        [00:12.00] Verse one
        """

        let parsed = LyricsParser.parseLrc(rawLrc)
        XCTAssertEqual(parsed.lines.map(\.text), [
            "Repeating chorus",
            "Verse one",
            "Verse two",
            "Repeating chorus",
        ])
        XCTAssertEqual(parsed.lines.map(\.startTimeMs), [5000, 12000, 20000, 35500])
        XCTAssertEqual(parsed.lines[0].endTimeMs, 12000)
        XCTAssertEqual(parsed.lines[3].endTimeMs, nil)
    }

    func testParsesEnhancedWordLevelLrcAndShiftsRepeatedChorusWords() {
        let rawLrc = """
        [00:10.00][00:40.00] <00:10.00>Hello <00:10.50>world <00:11.20>
        [00:15.00] Plain <00:15.40>leading <00:16.00>words
        """

        let parsed = LyricsParser.parseLrc(rawLrc)
        XCTAssertTrue(parsed.hasWordTimings)
        XCTAssertEqual(parsed.lines.count, 3)

        let first = parsed.lines[0]
        XCTAssertEqual(first.text, "Hello world")
        XCTAssertEqual(first.endTimeMs, 11200)
        XCTAssertEqual(first.words?.count, 2)
        XCTAssertEqual(first.words?[0], SyncedLyricWord(startTimeMs: 10000, endTimeMs: 10500, text: "Hello "))
        XCTAssertEqual(first.words?[1], SyncedLyricWord(startTimeMs: 10500, endTimeMs: 11200, text: "world"))

        // Leading text before first word tag anchors to line startTimeMs.
        let second = parsed.lines[1]
        XCTAssertEqual(second.text, "Plain leading words")
        XCTAssertEqual(second.words?.count, 3)
        XCTAssertEqual(second.words?[0].startTimeMs, 15000)
        XCTAssertEqual(second.words?[0].endTimeMs, 15400)
        XCTAssertEqual(second.words?[1].startTimeMs, 15400)
        XCTAssertEqual(second.words?[2].startTimeMs, 16000)

        // Repeated chorus at 40.00s shifts all word timestamps by +30,000ms.
        let repeated = parsed.lines[2]
        XCTAssertEqual(repeated.startTimeMs, 40000)
        XCTAssertEqual(repeated.endTimeMs, 41200)
        XCTAssertEqual(repeated.words?[0].startTimeMs, 40000)
        XCTAssertEqual(repeated.words?[0].endTimeMs, 40500)
        XCTAssertEqual(repeated.words?[1].startTimeMs, 40500)
        XCTAssertEqual(repeated.words?[1].endTimeMs, 41200)
    }

    func testActiveLineMatchingAndInstrumentalGaps() {
        let lines = [
            SyncedLyricLine(startTimeMs: 2000, endTimeMs: 5000, text: "Line 1", words: nil),
            SyncedLyricLine(startTimeMs: 8000, endTimeMs: 11000, text: "Line 2", words: nil),
            SyncedLyricLine(startTimeMs: 11000, endTimeMs: nil, text: "Line 3", words: nil),
        ]

        // Before first line
        XCTAssertNil(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 0))
        XCTAssertNil(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 1999))
        XCTAssertNil(LyricsParser.findActiveLineIndex(in: lines, atSeconds: -1.0))
        XCTAssertNil(LyricsParser.findActiveLineIndex(in: lines, atSeconds: .nan))

        // Inside Line 1
        XCTAssertEqual(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 2000), 0)
        XCTAssertEqual(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 4999), 0)
        XCTAssertEqual(LyricsParser.findActiveLineIndex(in: lines, atSeconds: 3.5), 0)

        // Inside instrumental gap [5000, 8000)
        XCTAssertNil(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 5000))
        XCTAssertNil(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 7999))

        // Inside Line 2 and transition to Line 3
        XCTAssertEqual(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 8000), 1)
        XCTAssertEqual(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 10999), 1)
        XCTAssertEqual(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 11000), 2)
        XCTAssertEqual(LyricsParser.findActiveLineIndex(in: lines, atTimeMs: 99000), 2)
    }

    func testWordProgressClampsBetweenZeroAndOne() {
        let word = SyncedLyricWord(startTimeMs: 1000, endTimeMs: 2000, text: "Hello")
        XCTAssertEqual(LyricsParser.wordProgress(for: word, atTimeMs: 500), 0, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.wordProgress(for: word, atTimeMs: 1000), 0, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.wordProgress(for: word, atTimeMs: 1500), 0.5, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.wordProgress(for: word, atTimeMs: 2000), 1.0, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.wordProgress(for: word, atTimeMs: 3000), 1.0, accuracy: 0.0001)
    }

    func testResolvedSyncedLinesFallsBackToParsingRawLrcWhenSyncedLinesEmpty() {
        let rawOnlyLyrics = Lyrics.found(
            trackId: "trk-offline",
            source: .sidecar,
            plainLyrics: nil,
            syncedLrc: "[00:01.00] Offline synced line\n[00:04.00] Next line",
            syncedLines: [],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T00:00:00.000Z"
        )

        let resolved = LyricsParser.resolvedSyncedLines(for: rawOnlyLyrics)
        XCTAssertEqual(resolved.count, 2)
        XCTAssertEqual(resolved[0].text, "Offline synced line")
        XCTAssertEqual(resolved[1].startTimeMs, 4000)
    }

    @MainActor
    func testLyricsViewModelPrefersOfflineResolverAndCachesFetchedResults() async {
        let offlineLyrics = Lyrics.found(
            trackId: "trk-1",
            source: .embedded,
            plainLyrics: "Offline verse",
            syncedLrc: "[00:02.00] Offline verse",
            syncedLines: [],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T00:00:00.000Z"
        )
        let remoteLyrics = Lyrics.found(
            trackId: "trk-2",
            source: .lrclib,
            plainLyrics: "Remote plain lyrics\nLine two",
            syncedLrc: nil,
            syncedLines: [],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T00:00:00.000Z"
        )

        let fetcher = MockTrackLyricsFetcher(responses: [
            "trk-2": .success(remoteLyrics),
            "trk-3": .success(.notFound(trackId: "trk-3", fetchedAt: "2026-12-23T00:00:00.000Z")),
        ])
        let offline = MockOfflineLyricsResolver(entries: ["trk-1": offlineLyrics])
        let vm = LyricsViewModel(fetcher: fetcher, offlineResolver: offline)

        // 1. Offline track resolves immediately without hitting network.
        await vm.loadLyrics(forTrackId: "trk-1")
        XCTAssertEqual(vm.state, .loaded(offlineLyrics))
        XCTAssertTrue(vm.hasSyncedLyrics)
        XCTAssertEqual(vm.activeLineIndex(atSeconds: 2.5), 0)
        let fetchedAfterOffline = await fetcher.requestedTrackIds
        XCTAssertEqual(fetchedAfterOffline, [])

        // 2. Remote plain lyrics track fetches once and hits memory cache on second load.
        await vm.loadLyrics(forTrackId: "trk-2")
        XCTAssertEqual(vm.state, .loaded(remoteLyrics))
        XCTAssertFalse(vm.hasSyncedLyrics)
        XCTAssertTrue(vm.hasPlainLyrics)
        XCTAssertEqual(vm.plainLyricsParagraphs, ["Remote plain lyrics", "Line two"])

        await vm.loadLyrics(forTrackId: "trk-2")
        let fetchedAfterCacheHit = await fetcher.requestedTrackIds
        XCTAssertEqual(fetchedAfterCacheHit, ["trk-2"])

        // 3. Not-found track is flagged as instrumental/unavailable.
        await vm.loadLyrics(forTrackId: "trk-3")
        XCTAssertTrue(vm.isInstrumentalOrUnavailable)

        // 4. Clearing cache resets state cleanly.
        vm.clearCache()
        XCTAssertEqual(vm.state, .idle)
        XCTAssertNil(vm.activeTrackId)
    }

    @MainActor
    func testPlaybackAnchorInterpolationAndPositiveNegativeSyncOffsetMs() async {
        let syncedLyrics = Lyrics.found(
            trackId: "trk-sync",
            source: .lrclib,
            plainLyrics: "Line one\nLine two",
            syncedLrc: "[00:05.00] Line one\n[00:10.00] Line two",
            syncedLines: [],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T00:00:00.000Z"
        )
        let fetcher = MockTrackLyricsFetcher(responses: ["trk-sync": .success(syncedLyrics)])
        let vm = LyricsViewModel(fetcher: fetcher, offlineResolver: nil, userDefaults: nil)
        await vm.loadLyrics(forTrackId: "trk-sync")

        let playingAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: 4.5,
            anchorUptimeSeconds: 100.0,
            isPlaying: true,
            playbackRate: 1.0,
            durationSeconds: 120.0
        )

        // At uptime 100.25 -> interpolated playback = 4.75s (4750ms) -> before Line one (5000ms).
        XCTAssertEqual(vm.effectiveTimeMs(for: playingAnchor, atUptime: 100.25), 4750)
        XCTAssertNil(vm.activeLineIndex(for: playingAnchor, atUptime: 100.25))

        // Positive +500ms offset shifts effective time to 5250ms -> Line one is active early.
        vm.setSyncOffsetMs(500)
        XCTAssertEqual(vm.syncOffsetMs, 500)
        XCTAssertEqual(vm.effectiveTimeMs(for: playingAnchor, atUptime: 100.25), 5250)
        XCTAssertEqual(vm.activeLineIndex(for: playingAnchor, atUptime: 100.25), 0)

        // Negative -500ms offset delays effective time: at 105.75s uptime -> 10.25s media -> 9750ms effective -> still Line one.
        vm.setSyncOffsetMs(-500)
        XCTAssertEqual(vm.effectiveTimeMs(for: playingAnchor, atUptime: 105.75), 9750)
        XCTAssertEqual(vm.activeLineIndex(for: playingAnchor, atUptime: 105.75), 0)
        // Advancing 0.30s -> 10.55s media -> 10050ms effective -> Line two activates.
        XCTAssertEqual(vm.activeLineIndex(for: playingAnchor, atUptime: 106.05), 1)

        // Negative offset near 0s clamps cleanly to 0ms (never negative).
        let earlyAnchor = PlaybackTimeAnchor(
            anchorMediaSeconds: 0.1,
            anchorUptimeSeconds: 50.0,
            isPlaying: false,
            playbackRate: 0,
            durationSeconds: 120.0
        )
        XCTAssertEqual(vm.effectiveTimeMs(for: earlyAnchor, atUptime: 60.0), 0)

        // Offset bounds clamp strictly to [-5000, +5000] and nudge/reset work cleanly.
        vm.setSyncOffsetMs(99_999)
        XCTAssertEqual(vm.syncOffsetMs, LyricsViewModel.maxSyncOffsetMs)
        vm.setSyncOffsetMs(-99_999)
        XCTAssertEqual(vm.syncOffsetMs, LyricsViewModel.minSyncOffsetMs)
        vm.resetSyncOffset()
        XCTAssertEqual(vm.syncOffsetMs, 0)
        vm.nudgeSyncOffset(by: LyricsViewModel.syncOffsetStepMs)
        XCTAssertEqual(vm.syncOffsetMs, 250)
    }

    @MainActor
    func testSyncOffsetFormattingCoalescesRapidNudgesAndPersistsToServer() async {
        XCTAssertEqual(LyricsViewModel.formatSyncOffset(0), "0.0s")
        XCTAssertEqual(LyricsViewModel.formatSyncOffset(250), "+0.25s")
        XCTAssertEqual(LyricsViewModel.formatSyncOffset(-500), "-0.5s")
        XCTAssertEqual(LyricsViewModel.formatSyncOffset(1250), "+1.25s")
        XCTAssertEqual(LyricsViewModel.formatSyncOffset(99_999), "+5.0s")
        XCTAssertEqual(LyricsViewModel.formatSyncOffset(-99_999), "-5.0s")

        let serverLyrics = Lyrics.found(
            trackId: "trk-server-offset",
            source: .lrclib,
            plainLyrics: "Line one\nLine two",
            syncedLrc: "[00:05.00] Line one\n[00:10.00] Line two",
            syncedLines: [],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T00:00:00.000Z",
            syncOffsetMs: -500
        )
        let fetcher = MockTrackLyricsFetcher(responses: ["trk-server-offset": .success(serverLyrics)])
        let vm = LyricsViewModel(
            fetcher: fetcher,
            offlineResolver: nil,
            userDefaults: nil,
            offsetSaveDebounceNanoseconds: 0
        )

        // Loading from server adopts server-persisted syncOffsetMs (-500ms).
        await vm.loadLyrics(forTrackId: "trk-server-offset")
        XCTAssertEqual(vm.syncOffsetMs, -500)

        // Rapid nudges update active-line timing immediately and coalesce into server persistence.
        vm.nudgeSyncOffset(by: LyricsViewModel.syncOffsetStepMs) // -250ms
        vm.nudgeSyncOffset(by: LyricsViewModel.syncOffsetStepMs) // 0ms
        vm.nudgeSyncOffset(by: LyricsViewModel.syncOffsetStepMs) // +250ms
        XCTAssertEqual(vm.syncOffsetMs, 250)

        await vm.flushPendingSyncOffsetSave()
        let persistedCalls = await fetcher.updatedOffsets
        XCTAssertEqual(persistedCalls.last?.trackId, "trk-server-offset")
        XCTAssertEqual(persistedCalls.last?.syncOffsetMs, 250)
        XCTAssertFalse(vm.isSavingSyncOffset)
        XCTAssertNil(vm.syncOffsetSaveError)

        // Reset persists 0ms to server.
        vm.resetSyncOffset()
        XCTAssertEqual(vm.syncOffsetMs, 0)
        await vm.flushPendingSyncOffsetSave()
        let afterReset = await fetcher.updatedOffsets
        XCTAssertEqual(afterReset.last?.syncOffsetMs, 0)
    }

    func testNonIsolatedSyncOffsetHelpersAreCallableOffMainActor() async {
        // Swift 6 strict concurrency guard: HumAPIClient (actor) calls clampSyncOffsetMs synchronously.
        let result = await Task.detached {
            let clamped = LyricsViewModel.clampSyncOffsetMs(12_000)
            let formatted = LyricsViewModel.formatSyncOffset(-250)
            return (clamped, formatted)
        }.value
        XCTAssertEqual(result.0, LyricsViewModel.maxSyncOffsetMs)
        XCTAssertEqual(result.1, "-0.25s")
    }

    @MainActor
    func testForbiddenMemberLyricsOffsetKeepsLocalDeviceOffsetCleanly() async {
        let serverLyrics = Lyrics.found(
            trackId: "trk-member-offset",
            source: .lrclib,
            plainLyrics: "Line one",
            syncedLrc: "[00:05.00] Line one",
            syncedLines: [],
            hasWordTimings: false,
            fetchedAt: "2026-12-23T00:00:00.000Z",
            syncOffsetMs: 0
        )
        let fetcher = MockTrackLyricsFetcher(
            responses: ["trk-member-offset": .success(serverLyrics)],
            updateOffsetError: HumAPIError.forbidden(code: "FORBIDDEN", message: "Admin access required")
        )
        let vm = LyricsViewModel(
            fetcher: fetcher,
            offlineResolver: nil,
            userDefaults: nil,
            offsetSaveDebounceNanoseconds: 0
        )

        await vm.loadLyrics(forTrackId: "trk-member-offset")
        vm.nudgeSyncOffset(by: LyricsViewModel.syncOffsetStepMs)
        await vm.flushPendingSyncOffsetSave()

        XCTAssertEqual(vm.syncOffsetMs, 250)
        XCTAssertEqual(vm.syncOffsetSaveError, "Saved on this device.")
    }

    func testPlaybackSnapshotHoldsAcrossShortInterLineGapsAndKeepsFindActiveBackwardsCompatible() {
        let rawLrc = """
        [00:10.86] <00:10.97>Called <00:11.80>you <00:12.40>today<00:13.17>
        [00:14.76] <00:14.76>Next <00:15.40>line<00:16.20>
        """
        let parsed = LyricsParser.parseLrc(rawLrc)
        XCTAssertEqual(parsed.lines.count, 2)
        XCTAssertEqual(parsed.lines[0].endTimeMs, 13_170)
        XCTAssertEqual(parsed.lines[1].startTimeMs, 14_760)

        // Strict legacy API still returns nil inside the 1590ms inter-line gap.
        XCTAssertNil(LyricsParser.findActiveLineIndex(in: parsed.lines, atTimeMs: 13_500))

        // Continuous snapshot holds line 0 across the 1590ms (< 3500ms) gap.
        let held = LyricsParser.playbackSnapshot(in: parsed.lines, atTimeMs: 13_500)
        XCTAssertEqual(held.activeLineIndex, 0)
        XCTAssertEqual(held.lastCompletedLineIndex, 0)
        XCTAssertEqual(held.upcomingLineIndex, 1)
        XCTAssertTrue(held.isHoldingAcrossShortGap)
        XCTAssertNil(held.instrumentalBreak)

        // All words on the held line remain smoothly completed at 1.0.
        for word in parsed.lines[0].words ?? [] {
            XCTAssertEqual(
                LyricsParser.smoothedWordProgress(for: word, atTimeMs: 13_500),
                1.0,
                accuracy: 0.0001
            )
        }

        // Exact boundary check: 3499ms gap holds; 3500ms gap enters instrumental break.
        let boundaryHoldLines = [
            SyncedLyricLine(startTimeMs: 1000, endTimeMs: 3000, text: "A", words: nil),
            SyncedLyricLine(startTimeMs: 6499, endTimeMs: 8000, text: "B", words: nil),
        ]
        let justUnder = LyricsParser.playbackSnapshot(in: boundaryHoldLines, atTimeMs: 4500)
        XCTAssertEqual(justUnder.activeLineIndex, 0)
        XCTAssertTrue(justUnder.isHoldingAcrossShortGap)
        XCTAssertNil(justUnder.instrumentalBreak)

        let boundaryBreakLines = [
            SyncedLyricLine(startTimeMs: 1000, endTimeMs: 3000, text: "A", words: nil),
            SyncedLyricLine(startTimeMs: 6500, endTimeMs: 8000, text: "B", words: nil),
        ]
        let exactThreshold = LyricsParser.playbackSnapshot(in: boundaryBreakLines, atTimeMs: 4750)
        XCTAssertNil(exactThreshold.activeLineIndex)
        XCTAssertEqual(exactThreshold.lastCompletedLineIndex, 0)
        XCTAssertEqual(exactThreshold.upcomingLineIndex, 1)
        XCTAssertFalse(exactThreshold.isHoldingAcrossShortGap)
        XCTAssertEqual(exactThreshold.instrumentalBreak?.startMs, 3000)
        XCTAssertEqual(exactThreshold.instrumentalBreak?.endMs, 6500)
        XCTAssertEqual(exactThreshold.instrumentalBreak?.progress ?? -1, 0.5, accuracy: 0.0001)
    }

    func testPlaybackSnapshotDetectsLongInstrumentalBreakIntroAndOutro() {
        let lines = [
            SyncedLyricLine(startTimeMs: 4000, endTimeMs: 7000, text: "Opening line", words: nil),
            SyncedLyricLine(startTimeMs: 15_000, endTimeMs: 18_000, text: "After solo", words: nil),
        ]

        // 1. Intro >= 1500ms emits intro instrumental break with [0, 1] progress.
        let introStart = LyricsParser.playbackSnapshot(in: lines, atTimeMs: 0)
        XCTAssertNil(introStart.activeLineIndex)
        XCTAssertNil(introStart.lastCompletedLineIndex)
        XCTAssertEqual(introStart.upcomingLineIndex, 0)
        XCTAssertFalse(introStart.isHoldingAcrossShortGap)
        XCTAssertEqual(introStart.instrumentalBreak, InstrumentalBreakState(startMs: 0, endMs: 4000, progress: 0.0))

        let introMid = LyricsParser.playbackSnapshot(in: lines, atTimeMs: 2000)
        XCTAssertEqual(introMid.instrumentalBreak?.progress ?? -1, 0.5, accuracy: 0.0001)

        // Short intro (< 1500ms) does not emit an instrumental break indicator.
        let shortIntroLines = [
            SyncedLyricLine(startTimeMs: 1200, endTimeMs: 3000, text: "Quick start", words: nil),
        ]
        let shortIntro = LyricsParser.playbackSnapshot(in: shortIntroLines, atTimeMs: 600)
        XCTAssertNil(shortIntro.activeLineIndex)
        XCTAssertEqual(shortIntro.upcomingLineIndex, 0)
        XCTAssertNil(shortIntro.instrumentalBreak)

        // 2. Long inter-line instrumental break (8000ms: 7000 -> 15000) keeps lastCompletedLineIndex = 0.
        let breakMid = LyricsParser.playbackSnapshot(in: lines, atTimeMs: 11_000)
        XCTAssertNil(breakMid.activeLineIndex)
        XCTAssertEqual(breakMid.lastCompletedLineIndex, 0)
        XCTAssertEqual(breakMid.upcomingLineIndex, 1)
        XCTAssertFalse(breakMid.isHoldingAcrossShortGap)
        XCTAssertEqual(breakMid.instrumentalBreak?.startMs, 7000)
        XCTAssertEqual(breakMid.instrumentalBreak?.endMs, 15_000)
        XCTAssertEqual(breakMid.instrumentalBreak?.progress ?? -1, 0.5, accuracy: 0.0001)

        // 3. Final line outro: holds for < 3500ms, then releases to past without an instrumental break pill.
        let outroHold = LyricsParser.playbackSnapshot(in: lines, atTimeMs: 19_500)
        XCTAssertEqual(outroHold.activeLineIndex, 1)
        XCTAssertEqual(outroHold.lastCompletedLineIndex, 1)
        XCTAssertNil(outroHold.upcomingLineIndex)
        XCTAssertTrue(outroHold.isHoldingAcrossShortGap)
        XCTAssertNil(outroHold.instrumentalBreak)

        let outroPast = LyricsParser.playbackSnapshot(in: lines, atTimeMs: 22_000)
        XCTAssertNil(outroPast.activeLineIndex)
        XCTAssertEqual(outroPast.lastCompletedLineIndex, 1)
        XCTAssertNil(outroPast.upcomingLineIndex)
        XCTAssertFalse(outroPast.isHoldingAcrossShortGap)
        XCTAssertNil(outroPast.instrumentalBreak)

        // 4. Empty lines & invalid negative/NaN times return empty snapshot safely.
        let emptySnap = LyricsParser.playbackSnapshot(in: [], atTimeMs: 1000)
        XCTAssertNil(emptySnap.activeLineIndex)
        XCTAssertNil(emptySnap.instrumentalBreak)

        let nanSnap = LyricsParser.playbackSnapshot(in: lines, atSeconds: .nan)
        XCTAssertNil(nanSnap.activeLineIndex)
        XCTAssertNil(nanSnap.upcomingLineIndex)
    }

    func testSmoothedWordProgressIsMonotonicAndEnforcesNinetyMsFloor() {
        let normalWord = SyncedLyricWord(startTimeMs: 1000, endTimeMs: 1600, text: "melody ")
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: normalWord, atTimeMs: 900), 0.0, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: normalWord, atTimeMs: 1000), 0.0, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: normalWord, atTimeMs: 1300), 0.5, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: normalWord, atTimeMs: 1600), 1.0, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: normalWord, atTimeMs: 2200), 1.0, accuracy: 0.0001)

        var previous = -0.01
        for ms in stride(from: 1000, through: 1600, by: 20) {
            let value = LyricsParser.smoothedWordProgress(for: normalWord, atTimeMs: ms)
            XCTAssertGreaterThanOrEqual(value, 0.0)
            XCTAssertLessThanOrEqual(value, 1.0)
            XCTAssertGreaterThanOrEqual(value, previous)
            previous = value
        }

        // Ultra-short (< 90ms) word uses the 90ms visual sweep floor instead of blinking instantly.
        let shortWord = SyncedLyricWord(startTimeMs: 2000, endTimeMs: 2030, text: "I ")
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: shortWord, atTimeMs: 2000), 0.0, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: shortWord, atTimeMs: 2045), 0.5, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: shortWord, atTimeMs: 2090), 1.0, accuracy: 0.0001)

        // Zero-duration and nil-endTimeMs words also sweep smoothly across 90ms.
        let zeroWord = SyncedLyricWord(startTimeMs: 3000, endTimeMs: 3000, text: "a ")
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: zeroWord, atTimeMs: 3045), 0.5, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: zeroWord, atTimeMs: 3090), 1.0, accuracy: 0.0001)

        let openEndWord = SyncedLyricWord(startTimeMs: 4000, endTimeMs: nil, text: "end")
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: openEndWord, atTimeMs: 4045), 0.5, accuracy: 0.0001)
        XCTAssertEqual(LyricsParser.smoothedWordProgress(for: openEndWord, atTimeMs: 4090), 1.0, accuracy: 0.0001)
    }

    @MainActor
    func testLyricsViewModelPlaybackSnapshotAndSmoothedWordProgressHonorSyncOffsetMs() async {
        let enhancedLyrics = Lyrics.found(
            trackId: "trk-enhanced-offset",
            source: .lrclib,
            plainLyrics: "Hello world\nNext line",
            syncedLrc: "[00:05.00] <00:05.00>Hello <00:05.50>world<00:06.00>\n[00:07.50] <00:07.50>Next <00:08.00>line<00:08.50>",
            syncedLines: [],
            hasWordTimings: true,
            fetchedAt: "2026-12-24T00:00:00.000Z",
            syncOffsetMs: 0
        )
        let fetcher = MockTrackLyricsFetcher(responses: ["trk-enhanced-offset": .success(enhancedLyrics)])
        let vm = LyricsViewModel(fetcher: fetcher, offlineResolver: nil, userDefaults: nil)
        await vm.loadLyrics(forTrackId: "trk-enhanced-offset")

        // At 4.75s with 0ms offset -> still in 5000ms intro break.
        let beforeOffsetSnap = vm.playbackSnapshot(atSeconds: 4.75)
        XCTAssertNil(beforeOffsetSnap.activeLineIndex)
        XCTAssertEqual(beforeOffsetSnap.upcomingLineIndex, 0)
        XCTAssertNotNil(beforeOffsetSnap.instrumentalBreak)

        // Apply +500ms sync offset -> effective time becomes 5250ms -> line 0 active, "Hello " at 0.5 sweep.
        vm.setSyncOffsetMs(500, persistToServer: false)
        let shiftedSnap = vm.playbackSnapshot(atSeconds: 4.75)
        XCTAssertEqual(shiftedSnap.activeLineIndex, 0)
        XCTAssertNil(shiftedSnap.instrumentalBreak)
        let effectiveMs = vm.effectiveTimeMs(forPlaybackSeconds: 4.75)
        XCTAssertEqual(effectiveMs, 5250)
        if let firstWord = vm.syncedLines.first?.words?.first {
            XCTAssertEqual(
                LyricsParser.smoothedWordProgress(for: firstWord, atTimeMs: effectiveMs),
                0.5,
                accuracy: 0.0001
            )
        } else {
            XCTFail("Expected enhanced words on line 0")
        }
    }
}
