import Foundation
import XCTest
@testable import HumKit

private actor MockTrackLyricsFetcher: TrackLyricsFetching {
    private var responses: [String: Result<Lyrics, Error>]
    private(set) var requestedTrackIds: [String] = []
    private var delayNanoseconds: UInt64

    init(
        responses: [String: Result<Lyrics, Error>] = [:],
        delayNanoseconds: UInt64 = 0
    ) {
        self.responses = responses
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
}
