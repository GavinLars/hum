import Foundation
import XCTest
@testable import HumKit

final class PlaybackQueueTests: XCTestCase {
    private func makeTrack(
        id: String,
        title: String? = nil,
        durationSeconds: Double = 200,
        contentRating: ContentRating? = .clean,
        cleanVariantKind: CleanVariantKind? = nil
    ) -> Track {
        Track(
            id: id,
            libraryRootId: "root-1",
            relativePath: "Artist/Album/\(id).opus",
            contentHash: "hash-\(id)",
            artworkHash: ContractFixtures.sampleArtworkHash,
            codec: "opus",
            bitrateKbps: 160,
            durationSeconds: durationSeconds,
            sizeBytes: 4_000_000,
            mtimeMs: 1_700_000_000_000,
            metadata: TrackMetadata(
                title: title ?? "Track \(id)",
                artist: "Test Artist",
                album: "Test Album",
                albumArtist: "Test Artist",
                discNumber: 1,
                trackNumber: 1,
                year: 2026,
                genres: ["Electronic"]
            ),
            preference: .neutral,
            tags: [],
            autoVibeIds: nil,
            playCount: 0,
            addedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            missing: false,
            contentRating: contentRating,
            contentRatingSource: .manual,
            cleanVariantKind: cleanVariantKind
        )
    }

    func testStartAdvanceRetreatAndManualQueuePriority() {
        let context = PlaybackContextSource(kind: .album, label: "Discovery")
        var state = PlaybackQueueState.empty.starting(
            trackIds: ["t1", "t2", "t3", "t4"],
            startTrackId: "t1",
            contextSource: context
        )

        XCTAssertEqual(state.currentTrackId, "t1")
        XCTAssertEqual(state.historyTrackIds, [])
        XCTAssertEqual(state.manualTrackIds, [])
        XCTAssertEqual(state.contextTrackIds, ["t2", "t3", "t4"])
        XCTAssertEqual(state.contextSource, context)

        // Play Next & Add to Queue insert ahead of Continue Playing From.
        state = state.appendingToManualQueue("m2")
        state = state.playingNext("m1")
        XCTAssertEqual(state.manualTrackIds, ["m1", "m2"])
        XCTAssertEqual(state.nextTrackId(reason: .ended), "m1")

        // Advance consumes manual queue before context.
        state = state.advancing(reason: .ended)
        XCTAssertEqual(state.currentTrackId, "m1")
        XCTAssertEqual(state.historyTrackIds, ["t1"])
        XCTAssertEqual(state.manualTrackIds, ["m2"])

        state = state.advancing(reason: .manual)
        XCTAssertEqual(state.currentTrackId, "m2")
        XCTAssertEqual(state.historyTrackIds, ["t1", "m1"])
        XCTAssertEqual(state.manualTrackIds, [])

        state = state.advancing(reason: .ended)
        XCTAssertEqual(state.currentTrackId, "t2")
        XCTAssertEqual(state.historyTrackIds, ["t1", "m1", "m2"])
        XCTAssertEqual(state.contextTrackIds, ["t3", "t4"])

        // Retreat returns to m2 and pushes t2 back onto context.
        state = state.retreating()
        XCTAssertEqual(state.currentTrackId, "m2")
        XCTAssertEqual(state.historyTrackIds, ["t1", "m1"])
        XCTAssertEqual(state.contextTrackIds, ["t2", "t3", "t4"])
    }

    func testRepeatModesOffAllAndOne() {
        var state = PlaybackQueueState.empty.starting(
            trackIds: ["t1", "t2"],
            startTrackId: "t1"
        )

        // Repeat off stops at end.
        state = state.advancing(reason: .ended)
        XCTAssertEqual(state.currentTrackId, "t2")
        XCTAssertFalse(state.canAdvance(reason: .ended))
        XCTAssertNil(state.nextTrackId(reason: .ended))
        let stayed = state.advancing(reason: .ended)
        XCTAssertEqual(stayed.currentTrackId, "t2")

        // Repeat one stays on current track on natural end, but allows manual skip wrap.
        state = state.settingRepeatMode(.one)
        XCTAssertEqual(state.nextTrackId(reason: .ended), "t2")
        let repeated = state.advancing(reason: .ended)
        XCTAssertEqual(repeated.currentTrackId, "t2")

        let manualSkipInRepeatOne = state.advancing(reason: .manual)
        XCTAssertEqual(manualSkipInRepeatOne.currentTrackId, "t1")
        XCTAssertEqual(manualSkipInRepeatOne.contextTrackIds, ["t2"])

        // Repeat all wraps forward from end and backward from start.
        var repeatAll = PlaybackQueueState.empty
            .starting(trackIds: ["t1", "t2", "t3"], startTrackId: "t3")
            .settingRepeatMode(.all)
        // t3 started at index 2 so history is empty; simulate advancing from t1 through t3.
        repeatAll = PlaybackQueueState.empty
            .starting(trackIds: ["t1", "t2", "t3"], startTrackId: "t1")
            .settingRepeatMode(.all)
            .advancing(reason: .ended)
            .advancing(reason: .ended)
        XCTAssertEqual(repeatAll.currentTrackId, "t3")
        XCTAssertEqual(repeatAll.historyTrackIds, ["t1", "t2"])

        let wrappedForward = repeatAll.advancing(reason: .ended)
        XCTAssertEqual(wrappedForward.currentTrackId, "t1")
        XCTAssertEqual(wrappedForward.historyTrackIds, [])
        XCTAssertEqual(wrappedForward.contextTrackIds, ["t2", "t3"])

        let wrappedBackward = wrappedForward.retreating()
        XCTAssertEqual(wrappedBackward.currentTrackId, "t3")
        XCTAssertEqual(wrappedBackward.historyTrackIds, ["t1", "t2"])
    }

    func testShuffleToggleRestoresOriginalContextOrderWithoutTouchingManualQueue() {
        var state = PlaybackQueueState.empty.starting(
            trackIds: ["t1", "t2", "t3", "t4", "t5"],
            startTrackId: "t2"
        )
        state = state.appendingToManualQueue("m1")

        // Deterministic reverse-like shuffle using fixed random = 0.0.
        state = state.togglingShuffle(random: { 0.0 })
        XCTAssertTrue(state.shuffled)
        XCTAssertEqual(state.currentTrackId, "t2")
        XCTAssertEqual(state.manualTrackIds, ["m1"])
        XCTAssertEqual(Set(state.contextTrackIds), Set(["t3", "t4", "t5"]))
        XCTAssertNotEqual(state.contextTrackIds, ["t3", "t4", "t5"])

        // Turning Shuffle back off restores canonical unplayed order [t3, t4, t5].
        state = state.togglingShuffle()
        XCTAssertFalse(state.shuffled)
        XCTAssertEqual(state.manualTrackIds, ["m1"])
        XCTAssertEqual(state.contextTrackIds, ["t3", "t4", "t5"])
    }

    @MainActor
    func testObservableQueueFlowOrderAndUndoSnapshot() {
        let tracks = (1 ... 5).map { makeTrack(id: "t\($0)", durationSeconds: Double($0 * 60)) }
        let queue = ObservablePlaybackQueue()
        queue.start(
            tracks: tracks,
            startTrackId: "t1",
            contextSource: PlaybackContextSource(kind: .playlist, label: "Night Drive")
        )
        XCTAssertFalse(queue.canUndo)
        XCTAssertEqual(queue.state.contextTrackIds, ["t2", "t3", "t4", "t5"])

        // Apply FlowOrder reorders upcoming tracks while anchoring t1 and capturing undo.
        queue.applyFlowOrder(["t5", "t3", "t2", "t4"])
        XCTAssertEqual(queue.currentTrack?.id, "t1")
        XCTAssertEqual(queue.state.contextTrackIds, ["t5", "t3", "t2", "t4"])
        XCTAssertTrue(queue.canUndo)
        XCTAssertEqual(queue.undoSnapshot?.reason, .flowOrder)

        // Undo restores pre-FlowOrder sequence.
        queue.undo()
        XCTAssertEqual(queue.state.contextTrackIds, ["t2", "t3", "t4", "t5"])
        XCTAssertFalse(queue.canUndo)

        // Clear queue captures undo and preserves current track.
        queue.clearQueue()
        XCTAssertEqual(queue.state.queue.trackIds, ["t1"])
        XCTAssertEqual(queue.undoSnapshot?.reason, .clearQueue)

        queue.undo()
        XCTAssertEqual(queue.state.contextTrackIds, ["t2", "t3", "t4", "t5"])
    }

    @MainActor
    func testFamilyModePruningFailClosedAndDropsUndoSnapshot() {
        let explicitUncleaned = makeTrack(id: "e1", contentRating: .explicit, cleanVariantKind: nil)
        let explicitCleaned = makeTrack(id: "e2", contentRating: .explicit, cleanVariantKind: .generatedAudio)
        let cleanTrack = makeTrack(id: "c1", contentRating: .clean, cleanVariantKind: nil)
        let explicitUncleaned2 = makeTrack(id: "e3", contentRating: .explicit, cleanVariantKind: nil)

        let queue = ObservablePlaybackQueue()
        queue.start(tracks: [explicitUncleaned, explicitUncleaned2, explicitCleaned, cleanTrack], startTrackId: "e1")
        queue.playNext(explicitUncleaned2)
        queue.clearManualQueue() // Creates an undo snapshot referencing explicitUncleaned2
        XCTAssertTrue(queue.canUndo)

        let prune = queue.pruneForFamilyMode()
        XCTAssertTrue(prune.changed)
        XCTAssertTrue(prune.currentWasHidden)
        XCTAssertEqual(Set(prune.removedTrackIds), Set(["e1", "e3"]))
        // Promoted first playable track (e2 with CleanVariant), kept c1, dropped e1 and e3.
        XCTAssertEqual(queue.currentTrack?.id, "e2")
        XCTAssertEqual(queue.state.contextTrackIds, ["c1"])
        // Undo snapshot cleared so undoing cannot resurrect blocked explicit tracks.
        XCTAssertFalse(queue.canUndo)
    }

    func testHistoryIsBoundedToMaxHistoryItems() {
        let ids = (1 ... 60).map { "trk-\($0)" }
        var state = PlaybackQueueState.empty.starting(trackIds: ids, startTrackId: "trk-1")
        for _ in 0 ..< 58 {
            state = state.advancing(reason: .ended)
        }
        XCTAssertEqual(state.historyTrackIds.count, PlaybackQueueState.maxHistoryItems)
        XCTAssertEqual(state.currentTrackId, "trk-59")
        XCTAssertEqual(state.historyTrackIds.last, "trk-58")
    }

    func testMoveManualAndContextUpNextMatchesSwiftUIOnMoveSemantics() {
        var state = PlaybackQueueState.empty.starting(
            trackIds: ["t1", "t2", "t3", "t4"],
            startTrackId: "t1",
            contextSource: PlaybackContextSource(kind: .album, label: "Random Access Memories")
        )
        state = state.appendingToManualQueue("m1")
        state = state.appendingToManualQueue("m2")
        state = state.appendingToManualQueue("m3")

        // Move m1 (index 0) down past m2 (toOffset: 2) -> [m2, m1, m3]
        state = state.movingManualUpNext(fromOffsets: IndexSet(integer: 0), toOffset: 2)
        XCTAssertEqual(state.manualTrackIds, ["m2", "m1", "m3"])
        XCTAssertEqual(state.contextTrackIds, ["t2", "t3", "t4"])

        // Move m3 (index 2) up to front (toOffset: 0) -> [m3, m2, m1]
        state = state.movingManualUpNext(fromOffsets: IndexSet(integer: 2), toOffset: 0)
        XCTAssertEqual(state.manualTrackIds, ["m3", "m2", "m1"])

        // Move t2 (index 0 in context) to end (toOffset: 3) -> [t3, t4, t2]
        state = state.movingContextUpNext(fromOffsets: IndexSet(integer: 0), toOffset: 3)
        XCTAssertEqual(state.contextTrackIds, ["t3", "t4", "t2"])
        XCTAssertEqual(state.manualTrackIds, ["m3", "m2", "m1"])
        XCTAssertEqual(state.currentTrackId, "t1")
    }

    func testSwipeToRemoveAcrossHistoryManualContextAndCurrentTrack() {
        var state = PlaybackQueueState.empty.starting(
            trackIds: ["t1", "t2", "t3", "t4"],
            startTrackId: "t1"
        )
        state = state.appendingToManualQueue("m1")
        state = state.appendingToManualQueue("m2")
        // Advance so t1 is in history, m1 is current, m2 is manual, [t2, t3, t4] is context.
        state = state.advancing(reason: .manual)
        XCTAssertEqual(state.historyTrackIds, ["t1"])
        XCTAssertEqual(state.currentTrackId, "m1")
        XCTAssertEqual(state.manualTrackIds, ["m2"])
        XCTAssertEqual(state.contextTrackIds, ["t2", "t3", "t4"])

        // Remove from Continue Playing From (flat index 3 = t2)
        state = state.removing(atIndex: 3)
        XCTAssertEqual(state.contextTrackIds, ["t3", "t4"])

        // Remove from Next in Queue (flat index 2 = m2)
        state = state.removing(atIndex: 2)
        XCTAssertEqual(state.manualTrackIds, [])

        // Remove from History (flat index 0 = t1)
        state = state.removing(atIndex: 0)
        XCTAssertEqual(state.historyTrackIds, [])
        XCTAssertEqual(state.currentTrackId, "m1")
        XCTAssertEqual(state.queue.currentIndex, 0)

        // Removing current track promotes next context track (t3)
        state = state.removing(atIndex: 0)
        XCTAssertEqual(state.currentTrackId, "t3")
        XCTAssertEqual(state.contextTrackIds, ["t4"])
    }

    @MainActor
    func testObservableQueueFlowOrderAndUndoPreservesManualAndContextSplit() {
        let tracks = (1 ... 5).map { makeTrack(id: "t\($0)", durationSeconds: 180) }
        let manual = makeTrack(id: "m1", durationSeconds: 210)
        let queue = ObservablePlaybackQueue()
        queue.start(
            tracks: tracks,
            startTrackId: "t1",
            contextSource: PlaybackContextSource(kind: .vibe, label: "Late Night")
        )
        queue.playNext(manual)

        XCTAssertEqual(queue.state.manualTrackIds, ["m1"])
        XCTAssertEqual(queue.state.contextTrackIds, ["t2", "t3", "t4", "t5"])

        // Smart Flow reorders combined upcoming pool [m1, t2, t3, t4, t5] and captures Undo.
        queue.applyFlowOrder(["t4", "m1", "t2", "t5", "t3"])
        XCTAssertEqual(queue.currentTrack?.id, "t1")
        XCTAssertEqual(queue.state.upNextTrackIds, ["t4", "m1", "t2", "t5", "t3"])
        XCTAssertEqual(queue.undoSnapshot?.reason, .flowOrder)

        // Undo restores exact pre-FlowOrder manual + context split.
        let restored = queue.undo()
        XCTAssertEqual(restored?.manualTrackIds, ["m1"])
        XCTAssertEqual(restored?.contextTrackIds, ["t2", "t3", "t4", "t5"])
        XCTAssertNil(queue.undoSnapshot)
    }
}
