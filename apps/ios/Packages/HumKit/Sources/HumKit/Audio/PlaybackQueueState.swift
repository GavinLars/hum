import Foundation
import Observation

/// Origin context displayed in `Continue Playing From <Context>`.
public enum PlaybackContextKind: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case album
    case artist
    case playlist
    case smartPlaylist = "smart-playlist"
    case vibe
    case radio
    case dj
    case library
    case search
    case offline
    case recap
    case queue
}

/// Listening origin metadata associated with the active context section of a `PlaybackQueue`.
public struct PlaybackContextSource: Codable, Equatable, Hashable, Sendable {
    public let kind: PlaybackContextKind
    public let label: String

    public init(kind: PlaybackContextKind, label: String) {
        self.kind = kind
        self.label = label
    }
}

/// Reason a destructive `PlaybackQueue` action captured an undo snapshot.
public enum PlaybackQueueUndoReason: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case clearQueue = "clear-queue"
    case clearManual = "clear-manual"
    case replaceQueue = "replace-queue"
    case flowOrder = "flow-order"
}

/// Captures a reversible snapshot before destructive queue changes or `FlowOrder` reordering.
public struct PlaybackQueueUndoSnapshot: Codable, Equatable, Sendable {
    public let previousState: PlaybackQueueState
    public let reason: PlaybackQueueUndoReason
    public let label: String

    public init(
        previousState: PlaybackQueueState,
        reason: PlaybackQueueUndoReason,
        label: String
    ) {
        self.previousState = previousState
        self.reason = reason
        self.label = label
    }

    public func restored() -> PlaybackQueueState {
        PlaybackQueueState.fromParts(
            historyTrackIds: previousState.historyTrackIds,
            currentTrackId: previousState.currentTrackId,
            manualTrackIds: previousState.manualTrackIds,
            contextTrackIds: previousState.contextTrackIds,
            originalContextTrackIds: previousState.originalContextTrackIds,
            contextSource: previousState.contextSource,
            shuffled: previousState.shuffled,
            repeatMode: previousState.repeatMode
        )
    }
}

/// Summary counts and duration metrics for the active `PlaybackQueueState`.
public struct PlaybackQueueMetrics: Equatable, Sendable {
    public let historyCount: Int
    public let hasCurrentTrack: Bool
    public let manualUpNextCount: Int
    public let contextUpNextCount: Int
    public let upNextCount: Int
    public let upNextDurationSeconds: Double

    public init(
        historyCount: Int,
        hasCurrentTrack: Bool,
        manualUpNextCount: Int,
        contextUpNextCount: Int,
        upNextCount: Int,
        upNextDurationSeconds: Double
    ) {
        self.historyCount = historyCount
        self.hasCurrentTrack = hasCurrentTrack
        self.manualUpNextCount = manualUpNextCount
        self.contextUpNextCount = contextUpNextCount
        self.upNextCount = upNextCount
        self.upNextDurationSeconds = upNextDurationSeconds
    }
}

/// Distinguishes user-initiated skip-forward from natural track-end advancement.
public enum PlaybackQueueAdvanceReason: Equatable, Hashable, Sendable {
    case manual
    case ended
}

/// Result of fail-closed `FamilyMode` pruning on a `PlaybackQueueState`.
public struct FamilyModePruneResult: Equatable, Sendable {
    public let state: PlaybackQueueState
    public let changed: Bool
    public let currentWasHidden: Bool
    public let removedTrackIds: [String]

    public init(
        state: PlaybackQueueState,
        changed: Bool,
        currentWasHidden: Bool,
        removedTrackIds: [String]
    ) {
        self.state = state
        self.changed = changed
        self.currentWasHidden = currentWasHidden
        self.removedTrackIds = removedTrackIds
    }
}

/// Pure, sectioned `PlaybackQueue` state mirroring `@hum/domain`'s `PlaybackQueueState`:
/// `[...historyTrackIds, currentTrackId, ...manualTrackIds, ...contextTrackIds]`.
/// Enforces deduplication and History bounding (`maxHistoryItems = 50`) across every mutation.
public struct PlaybackQueueState: Codable, Equatable, Sendable {
    public static let maxHistoryItems = 50

    public let queue: PlaybackQueue
    public let historyTrackIds: [String]
    public let manualTrackIds: [String]
    public let contextTrackIds: [String]
    public let originalContextTrackIds: [String]
    public let contextSource: PlaybackContextSource?

    public static let empty = PlaybackQueueState(
        queue: PlaybackQueue(trackIds: [], currentIndex: -1, shuffled: false, repeatMode: .off),
        historyTrackIds: [],
        manualTrackIds: [],
        contextTrackIds: [],
        originalContextTrackIds: [],
        contextSource: nil
    )

    public var currentTrackId: String? {
        queue.currentTrackId
    }

    public var shuffled: Bool {
        queue.shuffled
    }

    public var repeatMode: RepeatMode {
        queue.repeatMode
    }

    public var upNextTrackIds: [String] {
        manualTrackIds + contextTrackIds
    }

    public init(
        queue: PlaybackQueue,
        historyTrackIds: [String],
        manualTrackIds: [String],
        contextTrackIds: [String],
        originalContextTrackIds: [String],
        contextSource: PlaybackContextSource?
    ) {
        self.queue = queue
        self.historyTrackIds = historyTrackIds
        self.manualTrackIds = manualTrackIds
        self.contextTrackIds = contextTrackIds
        self.originalContextTrackIds = originalContextTrackIds
        self.contextSource = contextSource
    }

    /// Canonical builder guaranteeing structural invariants between sectioned arrays and the flat
    /// `PlaybackQueue` consumed by the audio engine.
    public static func fromParts(
        historyTrackIds: [String],
        currentTrackId: String?,
        manualTrackIds: [String],
        contextTrackIds: [String],
        originalContextTrackIds: [String],
        contextSource: PlaybackContextSource?,
        shuffled: Bool,
        repeatMode: RepeatMode
    ) -> PlaybackQueueState {
        guard let currentTrackId, !currentTrackId.isEmpty else {
            return PlaybackQueueState(
                queue: PlaybackQueue(
                    trackIds: [],
                    currentIndex: -1,
                    shuffled: shuffled,
                    repeatMode: repeatMode
                ),
                historyTrackIds: [],
                manualTrackIds: [],
                contextTrackIds: [],
                originalContextTrackIds: [],
                contextSource: nil
            )
        }

        var reserved: Set<String> = [currentTrackId]
        let dedupedManual = dedupeTrackIds(manualTrackIds, excluding: reserved)
        for id in dedupedManual {
            reserved.insert(id)
        }

        let dedupedContext = dedupeTrackIds(contextTrackIds, excluding: reserved)
        for id in dedupedContext {
            reserved.insert(id)
        }

        let dedupedHistory = dedupeTrackIds(historyTrackIds, excluding: reserved)
        let boundedHistory = Array(dedupedHistory.suffix(maxHistoryItems))

        let flatTrackIds = boundedHistory + [currentTrackId] + dedupedManual + dedupedContext
        let currentIndex = boundedHistory.count
        let dedupedOriginalContext = dedupeTrackIds(originalContextTrackIds)

        return PlaybackQueueState(
            queue: PlaybackQueue(
                trackIds: flatTrackIds,
                currentIndex: currentIndex,
                shuffled: shuffled,
                repeatMode: repeatMode
            ),
            historyTrackIds: boundedHistory,
            manualTrackIds: dedupedManual,
            contextTrackIds: dedupedContext,
            originalContextTrackIds: dedupedOriginalContext,
            contextSource: contextSource
        )
    }

    // MARK: - Playback Initiation & Transitions

    /// Starts playback of `startTrackId` within `trackIds` (Play-in-Context), preserving manual
    /// `Next in Queue` items by default.
    public func starting(
        trackIds: [String],
        startTrackId: String,
        contextSource: PlaybackContextSource? = nil,
        shuffle: Bool? = nil,
        preserveManualQueue: Bool = true,
        random: () -> Double = { Double.random(in: 0 ..< 1) }
    ) -> PlaybackQueueState {
        let uniqueIds = Self.dedupeTrackIds(trackIds)
        guard !uniqueIds.isEmpty else {
            return .empty
        }

        let resolvedStartId: String
        if uniqueIds.contains(startTrackId) {
            resolvedStartId = startTrackId
        } else {
            resolvedStartId = uniqueIds[0]
        }
        let resolvedIndex = uniqueIds.firstIndex(of: resolvedStartId) ?? 0
        let shouldShuffle = shuffle ?? queue.shuffled

        let nextHistory: [String]
        if let prevCurrent = currentTrackId, prevCurrent != resolvedStartId {
            nextHistory = Self.appendToHistory(historyTrackIds, trackId: prevCurrent)
        } else {
            nextHistory = historyTrackIds
        }

        let preservedManual = preserveManualQueue
            ? manualTrackIds.filter { $0 != resolvedStartId }
            : []

        let nextContext: [String]
        if shouldShuffle {
            let remaining = uniqueIds.filter { $0 != resolvedStartId }
            nextContext = Self.shuffleArray(remaining, random: random)
        } else if resolvedIndex + 1 < uniqueIds.count {
            nextContext = Array(uniqueIds[(resolvedIndex + 1)...])
        } else {
            nextContext = []
        }

        return Self.fromParts(
            historyTrackIds: nextHistory,
            currentTrackId: resolvedStartId,
            manualTrackIds: preservedManual,
            contextTrackIds: nextContext,
            originalContextTrackIds: uniqueIds,
            contextSource: contextSource,
            shuffled: shouldShuffle,
            repeatMode: queue.repeatMode
        )
    }

    /// Starts shuffled playback from a context, recording canonical `originalContextTrackIds`
    /// so disabling Shuffle restores unplayed tracks cleanly.
    public func startingShuffled(
        trackIds: [String],
        contextSource: PlaybackContextSource? = nil,
        preserveManualQueue: Bool = true,
        random: () -> Double = { Double.random(in: 0 ..< 1) }
    ) -> PlaybackQueueState {
        let uniqueIds = Self.dedupeTrackIds(trackIds)
        guard !uniqueIds.isEmpty else {
            return .empty
        }

        let shuffledOrder = Self.shuffleArray(uniqueIds, random: random)
        guard let firstId = shuffledOrder.first else {
            return .empty
        }

        let nextHistory: [String]
        if let prevCurrent = currentTrackId, prevCurrent != firstId {
            nextHistory = Self.appendToHistory(historyTrackIds, trackId: prevCurrent)
        } else {
            nextHistory = historyTrackIds
        }

        let preservedManual = preserveManualQueue
            ? manualTrackIds.filter { $0 != firstId }
            : []

        return Self.fromParts(
            historyTrackIds: nextHistory,
            currentTrackId: firstId,
            manualTrackIds: preservedManual,
            contextTrackIds: Array(shuffledOrder.dropFirst()),
            originalContextTrackIds: uniqueIds,
            contextSource: contextSource,
            shuffled: true,
            repeatMode: queue.repeatMode
        )
    }

    /// Advances to the next Track, honoring `Next in Queue`, `Continue Playing From`, and `RepeatMode`.
    public func advancing(reason: PlaybackQueueAdvanceReason) -> PlaybackQueueState {
        guard let currentId = currentTrackId else {
            return self
        }

        if reason == .ended && queue.repeatMode == .one {
            return self
        }

        if let nextManual = manualTrackIds.first {
            return Self.fromParts(
                historyTrackIds: Self.appendToHistory(historyTrackIds, trackId: currentId),
                currentTrackId: nextManual,
                manualTrackIds: Array(manualTrackIds.dropFirst()),
                contextTrackIds: contextTrackIds,
                originalContextTrackIds: originalContextTrackIds,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        if let nextContext = contextTrackIds.first {
            return Self.fromParts(
                historyTrackIds: Self.appendToHistory(historyTrackIds, trackId: currentId),
                currentTrackId: nextContext,
                manualTrackIds: [],
                contextTrackIds: Array(contextTrackIds.dropFirst()),
                originalContextTrackIds: originalContextTrackIds,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        if queue.repeatMode == .all || (reason == .manual && queue.repeatMode == .one) {
            if let firstHistory = historyTrackIds.first {
                let wrappedContext = Array(historyTrackIds.dropFirst()) + [currentId]
                return Self.fromParts(
                    historyTrackIds: [],
                    currentTrackId: firstHistory,
                    manualTrackIds: [],
                    contextTrackIds: wrappedContext,
                    originalContextTrackIds: originalContextTrackIds,
                    contextSource: contextSource,
                    shuffled: queue.shuffled,
                    repeatMode: queue.repeatMode
                )
            }
        }

        return self
    }

    /// Returns the Track ID that will play next under the given advancement reason, or `nil`
    /// when playback will stop at the end of the queue.
    public func nextTrackId(reason: PlaybackQueueAdvanceReason) -> String? {
        guard let currentId = currentTrackId else {
            return nil
        }
        if reason == .ended && queue.repeatMode == .one {
            return currentId
        }
        if let nextManual = manualTrackIds.first {
            return nextManual
        }
        if let nextContext = contextTrackIds.first {
            return nextContext
        }
        if queue.repeatMode == .all || (reason == .manual && queue.repeatMode == .one) {
            if let firstHistory = historyTrackIds.first {
                return firstHistory
            }
            if queue.repeatMode == .all {
                return currentId
            }
        }
        return nil
    }

    /// True when advancing via `reason` moves to a next Track (or repeats in `.all`/`.one` mode).
    public func canAdvance(reason: PlaybackQueueAdvanceReason) -> Bool {
        guard let currentId = currentTrackId else {
            return false
        }
        if !manualTrackIds.isEmpty || !contextTrackIds.isEmpty {
            return true
        }
        if reason == .ended && queue.repeatMode == .one {
            return true
        }
        if (queue.repeatMode == .all || (reason == .manual && queue.repeatMode == .one)),
           let firstHistory = historyTrackIds.first,
           firstHistory != currentId
        {
            return true
        }
        return false
    }

    /// Retreats to the previous Track in History (or wraps to the end when `repeatMode == .all`).
    public func retreating() -> PlaybackQueueState {
        guard let currentId = currentTrackId else {
            return self
        }

        if let previousHistory = historyTrackIds.last {
            let remainingHistory = Array(historyTrackIds.dropLast())
            let keepInManual = !manualTrackIds.isEmpty
            return Self.fromParts(
                historyTrackIds: remainingHistory,
                currentTrackId: previousHistory,
                manualTrackIds: keepInManual ? [currentId] + manualTrackIds : [],
                contextTrackIds: keepInManual ? contextTrackIds : [currentId] + contextTrackIds,
                originalContextTrackIds: originalContextTrackIds,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        if queue.repeatMode == .all,
           queue.trackIds.count > 1,
           let lastId = queue.trackIds.last,
           lastId != currentId
        {
            return Self.fromParts(
                historyTrackIds: Array(queue.trackIds.dropLast()),
                currentTrackId: lastId,
                manualTrackIds: [],
                contextTrackIds: [],
                originalContextTrackIds: originalContextTrackIds,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        return self
    }

    public var canRetreat: Bool {
        if !historyTrackIds.isEmpty {
            return true
        }
        return queue.repeatMode == .all && queue.trackIds.count > 1
    }

    /// Jumps to a specific index inside the flat `queue.trackIds` list.
    public func jumping(toIndex index: Int) -> PlaybackQueueState {
        guard index >= 0,
              index < queue.trackIds.count,
              index != queue.currentIndex,
              let currentId = currentTrackId
        else {
            return self
        }

        let targetId = queue.trackIds[index]

        if index < queue.currentIndex {
            let historyWithoutTarget = historyTrackIds.filter { $0 != targetId }
            return Self.fromParts(
                historyTrackIds: Self.appendToHistory(historyWithoutTarget, trackId: currentId),
                currentTrackId: targetId,
                manualTrackIds: manualTrackIds,
                contextTrackIds: contextTrackIds,
                originalContextTrackIds: originalContextTrackIds,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        let manualStart = queue.currentIndex + 1
        let manualEnd = manualStart + manualTrackIds.count

        if index < manualEnd {
            let offset = index - manualStart
            let skippedManual = Array(manualTrackIds.prefix(offset))
            return Self.fromParts(
                historyTrackIds: historyTrackIds + [currentId] + skippedManual,
                currentTrackId: targetId,
                manualTrackIds: Array(manualTrackIds.dropFirst(offset + 1)),
                contextTrackIds: contextTrackIds,
                originalContextTrackIds: originalContextTrackIds,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        let contextOffset = index - manualEnd
        let skippedContext = Array(contextTrackIds.prefix(contextOffset))
        return Self.fromParts(
            historyTrackIds: historyTrackIds + [currentId] + manualTrackIds + skippedContext,
            currentTrackId: targetId,
            manualTrackIds: [],
            contextTrackIds: Array(contextTrackIds.dropFirst(contextOffset + 1)),
            originalContextTrackIds: originalContextTrackIds,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    // MARK: - Queue Mutations

    /// Adds a Track to the end of `Next in Queue` (starts immediately if the queue is empty).
    public func appendingToManualQueue(_ trackId: String) -> PlaybackQueueState {
        guard !trackId.isEmpty else {
            return self
        }
        guard let currentId = currentTrackId else {
            return Self.fromParts(
                historyTrackIds: [],
                currentTrackId: trackId,
                manualTrackIds: [],
                contextTrackIds: [],
                originalContextTrackIds: [],
                contextSource: nil,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }
        if currentId == trackId || manualTrackIds.contains(trackId) {
            return self
        }
        return Self.fromParts(
            historyTrackIds: historyTrackIds.filter { $0 != trackId },
            currentTrackId: currentId,
            manualTrackIds: manualTrackIds + [trackId],
            contextTrackIds: contextTrackIds.filter { $0 != trackId },
            originalContextTrackIds: originalContextTrackIds,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Inserts or promotes a Track at the front of `Next in Queue` so it plays next.
    public func playingNext(_ trackId: String) -> PlaybackQueueState {
        guard !trackId.isEmpty else {
            return self
        }
        guard let currentId = currentTrackId else {
            return Self.fromParts(
                historyTrackIds: [],
                currentTrackId: trackId,
                manualTrackIds: [],
                contextTrackIds: [],
                originalContextTrackIds: [],
                contextSource: nil,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }
        if currentId == trackId {
            return self
        }
        let filteredManual = manualTrackIds.filter { $0 != trackId }
        return Self.fromParts(
            historyTrackIds: historyTrackIds.filter { $0 != trackId },
            currentTrackId: currentId,
            manualTrackIds: [trackId] + filteredManual,
            contextTrackIds: contextTrackIds.filter { $0 != trackId },
            originalContextTrackIds: originalContextTrackIds,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Reorders a Track within the flat materialized `queue.trackIds` list.
    public func reordering(fromIndex: Int, toIndex: Int) -> PlaybackQueueState {
        let count = queue.trackIds.count
        guard fromIndex >= 0,
              fromIndex < count,
              toIndex >= 0,
              toIndex < count,
              fromIndex != toIndex
        else {
            return self
        }

        var nextTrackIds = queue.trackIds
        let moved = nextTrackIds.remove(at: fromIndex)
        nextTrackIds.insert(moved, at: toIndex)

        var nextCurrentIndex = queue.currentIndex
        if queue.currentIndex >= 0 {
            if fromIndex == queue.currentIndex {
                nextCurrentIndex = toIndex
            } else if fromIndex < queue.currentIndex && toIndex >= queue.currentIndex {
                nextCurrentIndex = queue.currentIndex - 1
            } else if fromIndex > queue.currentIndex && toIndex <= queue.currentIndex {
                nextCurrentIndex = queue.currentIndex + 1
            }
        }

        guard nextCurrentIndex >= 0, nextCurrentIndex < nextTrackIds.count else {
            return .empty
        }

        let nextCurrentId = nextTrackIds[nextCurrentIndex]
        let nextHistory = Array(nextTrackIds.prefix(nextCurrentIndex))
        let upNext = Array(nextTrackIds.dropFirst(nextCurrentIndex + 1))

        let nextManualCount: Int
        if fromIndex == queue.currentIndex {
            let manualSet = Set(manualTrackIds)
            var contiguous = 0
            while contiguous < upNext.count, manualSet.contains(upNext[contiguous]) {
                contiguous += 1
            }
            nextManualCount = contiguous
        } else {
            let prevManualStart = queue.currentIndex + 1
            let prevManualEnd = prevManualStart + manualTrackIds.count
            let wasManual = fromIndex >= prevManualStart && fromIndex < prevManualEnd
            let baseManualCount = manualTrackIds.count - (wasManual ? 1 : 0)
            let landsInManualZone = toIndex >= nextCurrentIndex + 1
                && toIndex <= nextCurrentIndex + manualTrackIds.count
            nextManualCount = min(upNext.count, baseManualCount + (landsInManualZone ? 1 : 0))
        }

        let nextManual = Array(upNext.prefix(nextManualCount))
        let nextContext = Array(upNext.dropFirst(nextManualCount))
        let nextOriginalContext: [String]
        if queue.shuffled {
            nextOriginalContext = originalContextTrackIds
        } else if !originalContextTrackIds.isEmpty {
            let movedUpNext = Set(nextContext).union(nextManual)
            nextOriginalContext = originalContextTrackIds.filter { !movedUpNext.contains($0) } + nextContext
        } else {
            nextOriginalContext = nextContext
        }

        return Self.fromParts(
            historyTrackIds: nextHistory,
            currentTrackId: nextCurrentId,
            manualTrackIds: nextManual,
            contextTrackIds: nextContext,
            originalContextTrackIds: nextOriginalContext,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Reorders Tracks within `Next in Queue` (`manualTrackIds`) using SwiftUI `.onMove` semantics.
    public func movingManualUpNext(fromOffsets: IndexSet, toOffset: Int) -> PlaybackQueueState {
        guard currentTrackId != nil, manualTrackIds.count > 1 else {
            return self
        }
        let nextManual = Self.moveElements(in: manualTrackIds, fromOffsets: fromOffsets, toOffset: toOffset)
        guard nextManual != manualTrackIds else {
            return self
        }
        return Self.fromParts(
            historyTrackIds: historyTrackIds,
            currentTrackId: currentTrackId,
            manualTrackIds: nextManual,
            contextTrackIds: contextTrackIds,
            originalContextTrackIds: originalContextTrackIds,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Reorders Tracks within `Continue Playing From` (`contextTrackIds`) using SwiftUI `.onMove` semantics.
    public func movingContextUpNext(fromOffsets: IndexSet, toOffset: Int) -> PlaybackQueueState {
        guard currentTrackId != nil, contextTrackIds.count > 1 else {
            return self
        }
        let nextContext = Self.moveElements(in: contextTrackIds, fromOffsets: fromOffsets, toOffset: toOffset)
        guard nextContext != contextTrackIds else {
            return self
        }
        let nextOriginalContext: [String]
        if queue.shuffled {
            nextOriginalContext = originalContextTrackIds
        } else if !originalContextTrackIds.isEmpty {
            let movedContext = Set(nextContext)
            nextOriginalContext = originalContextTrackIds.filter { !movedContext.contains($0) } + nextContext
        } else {
            nextOriginalContext = nextContext
        }
        return Self.fromParts(
            historyTrackIds: historyTrackIds,
            currentTrackId: currentTrackId,
            manualTrackIds: manualTrackIds,
            contextTrackIds: nextContext,
            originalContextTrackIds: nextOriginalContext,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Removes the Track at `indexToRemove` from the flat queue.
    public func removing(atIndex indexToRemove: Int) -> PlaybackQueueState {
        guard indexToRemove >= 0, indexToRemove < queue.trackIds.count else {
            return self
        }
        let removedId = queue.trackIds[indexToRemove]
        let currentId = currentTrackId
        let nextOriginal = originalContextTrackIds.filter { $0 != removedId }

        if indexToRemove < queue.currentIndex {
            return Self.fromParts(
                historyTrackIds: historyTrackIds.filter { $0 != removedId },
                currentTrackId: currentId,
                manualTrackIds: manualTrackIds,
                contextTrackIds: contextTrackIds,
                originalContextTrackIds: nextOriginal,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        if indexToRemove == queue.currentIndex {
            if let nextManual = manualTrackIds.first {
                return Self.fromParts(
                    historyTrackIds: historyTrackIds,
                    currentTrackId: nextManual,
                    manualTrackIds: Array(manualTrackIds.dropFirst()),
                    contextTrackIds: contextTrackIds,
                    originalContextTrackIds: nextOriginal,
                    contextSource: contextSource,
                    shuffled: queue.shuffled,
                    repeatMode: queue.repeatMode
                )
            }
            if let nextContext = contextTrackIds.first {
                return Self.fromParts(
                    historyTrackIds: historyTrackIds,
                    currentTrackId: nextContext,
                    manualTrackIds: [],
                    contextTrackIds: Array(contextTrackIds.dropFirst()),
                    originalContextTrackIds: nextOriginal,
                    contextSource: contextSource,
                    shuffled: queue.shuffled,
                    repeatMode: queue.repeatMode
                )
            }
            if let fallbackHistory = historyTrackIds.last {
                return Self.fromParts(
                    historyTrackIds: Array(historyTrackIds.dropLast()),
                    currentTrackId: fallbackHistory,
                    manualTrackIds: [],
                    contextTrackIds: [],
                    originalContextTrackIds: nextOriginal,
                    contextSource: contextSource,
                    shuffled: queue.shuffled,
                    repeatMode: queue.repeatMode
                )
            }
            return Self.fromParts(
                historyTrackIds: [],
                currentTrackId: nil,
                manualTrackIds: [],
                contextTrackIds: [],
                originalContextTrackIds: [],
                contextSource: nil,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        let manualStart = queue.currentIndex + 1
        let manualEnd = manualStart + manualTrackIds.count
        if indexToRemove < manualEnd {
            return Self.fromParts(
                historyTrackIds: historyTrackIds,
                currentTrackId: currentId,
                manualTrackIds: manualTrackIds.filter { $0 != removedId },
                contextTrackIds: contextTrackIds,
                originalContextTrackIds: nextOriginal,
                contextSource: contextSource,
                shuffled: queue.shuffled,
                repeatMode: queue.repeatMode
            )
        }

        return Self.fromParts(
            historyTrackIds: historyTrackIds,
            currentTrackId: currentId,
            manualTrackIds: manualTrackIds,
            contextTrackIds: contextTrackIds.filter { $0 != removedId },
            originalContextTrackIds: nextOriginal,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    public func clearingManualQueue() -> PlaybackQueueState {
        guard !manualTrackIds.isEmpty else {
            return self
        }
        return Self.fromParts(
            historyTrackIds: historyTrackIds,
            currentTrackId: currentTrackId,
            manualTrackIds: [],
            contextTrackIds: contextTrackIds,
            originalContextTrackIds: originalContextTrackIds,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Removes all tracks except the currently playing Track so playback continues uninterrupted.
    public func clearingQueue() -> PlaybackQueueState {
        guard let currentId = currentTrackId else {
            return .empty
        }
        return Self.fromParts(
            historyTrackIds: [],
            currentTrackId: currentId,
            manualTrackIds: [],
            contextTrackIds: [],
            originalContextTrackIds: [currentId],
            contextSource: nil,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Appends continuation Track IDs (such as `hum` DJ chapter pre-fetches) into `Continue Playing From`.
    public func appendingContextTracks(
        _ trackIds: [String],
        contextSource incomingContextSource: PlaybackContextSource? = nil
    ) -> PlaybackQueueState {
        guard let currentId = currentTrackId, !trackIds.isEmpty else {
            return self
        }

        var existing = Set<String>([currentId])
        existing.formUnion(manualTrackIds)
        existing.formUnion(contextTrackIds)

        var freshIds: [String] = []
        for id in trackIds where !id.isEmpty && !existing.contains(id) {
            existing.insert(id)
            freshIds.append(id)
        }
        guard !freshIds.isEmpty else {
            return self
        }

        let resolvedSource: PlaybackContextSource?
        if contextTrackIds.isEmpty, let incomingContextSource {
            resolvedSource = incomingContextSource
        } else {
            resolvedSource = contextSource ?? incomingContextSource
        }

        return Self.fromParts(
            historyTrackIds: historyTrackIds,
            currentTrackId: currentId,
            manualTrackIds: manualTrackIds,
            contextTrackIds: contextTrackIds + freshIds,
            originalContextTrackIds: originalContextTrackIds + freshIds,
            contextSource: resolvedSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )
    }

    /// Toggles Shuffle on/off, reconciling `contextTrackIds` against `originalContextTrackIds`
    /// without disturbing History, Now Playing, or manual `Next in Queue` tracks.
    public func togglingShuffle(
        random: () -> Double = { Double.random(in: 0 ..< 1) }
    ) -> PlaybackQueueState {
        guard let currentId = currentTrackId else {
            return PlaybackQueueState(
                queue: PlaybackQueue(
                    trackIds: queue.trackIds,
                    currentIndex: queue.currentIndex,
                    shuffled: !queue.shuffled,
                    repeatMode: queue.repeatMode
                ),
                historyTrackIds: historyTrackIds,
                manualTrackIds: manualTrackIds,
                contextTrackIds: contextTrackIds,
                originalContextTrackIds: originalContextTrackIds,
                contextSource: contextSource
            )
        }

        if !queue.shuffled {
            let baselineOriginal = originalContextTrackIds.isEmpty
                ? [currentId] + contextTrackIds
                : originalContextTrackIds
            let shuffledContext = Self.shuffleArray(contextTrackIds, random: random)

            return Self.fromParts(
                historyTrackIds: historyTrackIds,
                currentTrackId: currentId,
                manualTrackIds: manualTrackIds,
                contextTrackIds: shuffledContext,
                originalContextTrackIds: baselineOriginal,
                contextSource: contextSource,
                shuffled: true,
                repeatMode: queue.repeatMode
            )
        }

        let remainingSet = Set(contextTrackIds)
        var restoredFromOriginal: [String] = []

        if let currentOriginalIndex = originalContextTrackIds.firstIndex(of: currentId) {
            if currentOriginalIndex + 1 < originalContextTrackIds.count {
                for id in originalContextTrackIds[(currentOriginalIndex + 1)...] where remainingSet.contains(id) {
                    restoredFromOriginal.append(id)
                }
            }
            for id in originalContextTrackIds.prefix(currentOriginalIndex) where remainingSet.contains(id) {
                restoredFromOriginal.append(id)
            }
        } else {
            for id in originalContextTrackIds where remainingSet.contains(id) {
                restoredFromOriginal.append(id)
            }
        }

        let restoredSet = Set(restoredFromOriginal)
        let leftover = contextTrackIds.filter { !restoredSet.contains($0) }

        return Self.fromParts(
            historyTrackIds: historyTrackIds,
            currentTrackId: currentId,
            manualTrackIds: manualTrackIds,
            contextTrackIds: restoredFromOriginal + leftover,
            originalContextTrackIds: originalContextTrackIds,
            contextSource: contextSource,
            shuffled: false,
            repeatMode: queue.repeatMode
        )
    }

    public func cyclingRepeatMode() -> PlaybackQueueState {
        let nextMode: RepeatMode
        switch queue.repeatMode {
        case .off: nextMode = .all
        case .all: nextMode = .one
        case .one: nextMode = .off
        }
        return settingRepeatMode(nextMode)
    }

    public func settingRepeatMode(_ mode: RepeatMode) -> PlaybackQueueState {
        PlaybackQueueState(
            queue: PlaybackQueue(
                trackIds: queue.trackIds,
                currentIndex: queue.currentIndex,
                shuffled: queue.shuffled,
                repeatMode: mode
            ),
            historyTrackIds: historyTrackIds,
            manualTrackIds: manualTrackIds,
            contextTrackIds: contextTrackIds,
            originalContextTrackIds: originalContextTrackIds,
            contextSource: contextSource
        )
    }

    /// Reorders upcoming tracks (`manualTrackIds` + `contextTrackIds`) into the `FlowOrder` sequence
    /// returned by `POST /api/queue/flow-order` while keeping History and Now Playing anchored.
    public func applyingFlowOrder(_ orderedTrackIds: [String]) -> PlaybackQueueState {
        guard let currentId = currentTrackId else {
            return self
        }
        let upcomingPool = manualTrackIds + contextTrackIds
        guard upcomingPool.count > 1 else {
            return self
        }

        let upcomingSet = Set(upcomingPool)
        var seen = Set<String>()
        var reordered: [String] = []

        for id in orderedTrackIds where id != currentId && upcomingSet.contains(id) && !seen.contains(id) {
            seen.insert(id)
            reordered.append(id)
        }
        for id in upcomingPool where !seen.contains(id) {
            seen.insert(id)
            reordered.append(id)
        }

        let keepInManual = contextTrackIds.isEmpty && !manualTrackIds.isEmpty
        return Self.fromParts(
            historyTrackIds: historyTrackIds,
            currentTrackId: currentId,
            manualTrackIds: keepInManual ? reordered : [],
            contextTrackIds: keepInManual ? [] : reordered,
            originalContextTrackIds: keepInManual ? originalContextTrackIds : reordered,
            contextSource: contextSource,
            shuffled: false,
            repeatMode: queue.repeatMode
        )
    }

    /// Fail-closed `FamilyMode` pruning: removes every Track in the queue that is explicit without
    /// a `CleanVariant` (and when `failClosedOnUnknownTracks` is true, also removes tracks missing
    /// from `tracksById` so unverified audio can never slip into playback).
    public func pruningForFamilyMode(
        tracksById: [String: Track],
        failClosedOnUnknownTracks: Bool = true
    ) -> FamilyModePruneResult {
        func isPlayable(_ trackId: String) -> Bool {
            guard let track = tracksById[trackId] else {
                return !failClosedOnUnknownTracks
            }
            return !track.isHiddenInFamilyMode(true)
        }

        var removedIds: [String] = []
        var removedSet = Set<String>()
        func recordRemoved(_ id: String) {
            if !removedSet.contains(id) {
                removedSet.insert(id)
                removedIds.append(id)
            }
        }

        let nextHistory = historyTrackIds.filter { id in
            let keep = isPlayable(id)
            if !keep { recordRemoved(id) }
            return keep
        }
        var nextManual = manualTrackIds.filter { id in
            let keep = isPlayable(id)
            if !keep { recordRemoved(id) }
            return keep
        }
        var nextContext = contextTrackIds.filter { id in
            let keep = isPlayable(id)
            if !keep { recordRemoved(id) }
            return keep
        }
        let nextOriginalContext = originalContextTrackIds.filter { id in
            let keep = isPlayable(id)
            if !keep { recordRemoved(id) }
            return keep
        }

        let currentHidden: Bool
        if let currentId = currentTrackId, !isPlayable(currentId) {
            currentHidden = true
            recordRemoved(currentId)
        } else {
            currentHidden = false
        }

        let changed = currentHidden
            || nextHistory.count != historyTrackIds.count
            || nextManual.count != manualTrackIds.count
            || nextContext.count != contextTrackIds.count
            || nextOriginalContext.count != originalContextTrackIds.count

        if !changed {
            return FamilyModePruneResult(
                state: self,
                changed: false,
                currentWasHidden: false,
                removedTrackIds: []
            )
        }

        var nextCurrentId = currentTrackId
        if currentHidden {
            if !nextManual.isEmpty {
                nextCurrentId = nextManual.removeFirst()
            } else if !nextContext.isEmpty {
                nextCurrentId = nextContext.removeFirst()
            } else {
                nextCurrentId = nil
            }
        }

        let pruned = Self.fromParts(
            historyTrackIds: nextHistory,
            currentTrackId: nextCurrentId,
            manualTrackIds: nextManual,
            contextTrackIds: nextContext,
            originalContextTrackIds: nextOriginalContext,
            contextSource: contextSource,
            shuffled: queue.shuffled,
            repeatMode: queue.repeatMode
        )

        return FamilyModePruneResult(
            state: pruned,
            changed: true,
            currentWasHidden: currentHidden,
            removedTrackIds: removedIds
        )
    }

    // MARK: - Queries & Metrics

    public func upcomingTrackIds(limit: Int = 2) -> [String] {
        guard !queue.trackIds.isEmpty, queue.currentIndex >= 0, limit > 0 else {
            return []
        }
        var seen = Set<String>()
        if let currentId = currentTrackId {
            seen.insert(currentId)
        }
        var upcoming: [String] = []
        let shouldWrap = queue.repeatMode == .all || queue.repeatMode == .one

        for offset in 1 ... queue.trackIds.count {
            if upcoming.count >= limit {
                break
            }
            let rawIndex = queue.currentIndex + offset
            let nextIndex = shouldWrap ? (rawIndex % queue.trackIds.count) : rawIndex
            if nextIndex >= queue.trackIds.count {
                break
            }
            let trackId = queue.trackIds[nextIndex]
            if !seen.contains(trackId) {
                seen.insert(trackId)
                upcoming.append(trackId)
            }
        }
        return upcoming
    }

    public func isDestructiveReplacement(to next: PlaybackQueueState) -> Bool {
        let prevUpNext = manualTrackIds.count + contextTrackIds.count
        if prevUpNext == 0 {
            return false
        }
        var retained = Set<String>()
        if let nextCurrent = next.currentTrackId {
            retained.insert(nextCurrent)
        }
        retained.formUnion(next.manualTrackIds)
        retained.formUnion(next.contextTrackIds)

        for id in manualTrackIds where !retained.contains(id) {
            return true
        }
        for id in contextTrackIds where !retained.contains(id) {
            return true
        }
        return false
    }

    public func computeMetrics(durationLookup: (String) -> Double) -> PlaybackQueueMetrics {
        let upNext = upNextTrackIds
        var totalSeconds = 0.0
        for id in upNext {
            let duration = durationLookup(id)
            if duration.isFinite && duration > 0 {
                totalSeconds += duration
            }
        }
        return PlaybackQueueMetrics(
            historyCount: historyTrackIds.count,
            hasCurrentTrack: currentTrackId != nil,
            manualUpNextCount: manualTrackIds.count,
            contextUpNextCount: contextTrackIds.count,
            upNextCount: upNext.count,
            upNextDurationSeconds: totalSeconds
        )
    }

    // MARK: - Helpers

    public static func dedupeTrackIds(_ ids: [String], excluding: Set<String> = []) -> [String] {
        var seen = excluding
        var result: [String] = []
        result.reserveCapacity(ids.count)
        for id in ids where !id.isEmpty && !seen.contains(id) {
            seen.insert(id)
            result.append(id)
        }
        return result
    }

    public static func appendToHistory(_ history: [String], trackId: String?) -> [String] {
        guard let trackId, !trackId.isEmpty else {
            return Array(history.suffix(maxHistoryItems))
        }
        var filtered = history.filter { $0 != trackId }
        filtered.append(trackId)
        return Array(filtered.suffix(maxHistoryItems))
    }

    public static func moveElements<T>(
        in array: [T],
        fromOffsets: IndexSet,
        toOffset: Int
    ) -> [T] {
        let sortedSources = fromOffsets.filter { $0 >= 0 && $0 < array.count }.sorted()
        guard !sortedSources.isEmpty else {
            return array
        }
        let clampedOffset = min(max(0, toOffset), array.count)
        let movingItems = sortedSources.map { array[$0] }
        let sourceSet = Set(sortedSources)
        let removedBeforeOffset = sortedSources.filter { $0 < clampedOffset }.count
        let insertionIndex = clampedOffset - removedBeforeOffset
        var remaining: [T] = []
        remaining.reserveCapacity(array.count)
        for (index, element) in array.enumerated() where !sourceSet.contains(index) {
            remaining.append(element)
        }
        let safeIndex = min(max(0, insertionIndex), remaining.count)
        remaining.insert(contentsOf: movingItems, at: safeIndex)
        return remaining
    }

    public static func shuffleArray<T>(
        _ items: [T],
        random: () -> Double = { Double.random(in: 0 ..< 1) }
    ) -> [T] {
        guard items.count > 1 else {
            return items
        }
        var copy = items
        for i in stride(from: copy.count - 1, through: 1, by: -1) {
            let raw = random()
            let clamped = min(max(raw.isFinite ? raw : 0, 0), 0.999999999999)
            let j = Int(clamped * Double(i + 1))
            if i != j {
                copy.swapAt(i, j)
            }
        }
        return copy
    }
}

/// `@Observable` reactive wrapper around `PlaybackQueueState` + hydrated `Track` dictionary and
/// single-step undo support for SwiftUI and CarPlay UI consumers.
@MainActor
@Observable
public final class ObservablePlaybackQueue {
    public private(set) var state: PlaybackQueueState
    public private(set) var tracksById: [String: Track]
    public private(set) var undoSnapshot: PlaybackQueueUndoSnapshot?

    public init(
        initialState: PlaybackQueueState = .empty,
        tracksById: [String: Track] = [:]
    ) {
        self.state = initialState
        self.tracksById = tracksById
    }

    // MARK: - Derived Properties

    public var currentTrack: Track? {
        guard let id = state.currentTrackId else { return nil }
        return tracksById[id]
    }

    public var historyTracks: [Track] {
        state.historyTrackIds.compactMap { tracksById[$0] }
    }

    public var manualUpNextTracks: [Track] {
        state.manualTrackIds.compactMap { tracksById[$0] }
    }

    public var contextUpNextTracks: [Track] {
        state.contextTrackIds.compactMap { tracksById[$0] }
    }

    public var upNextTracks: [Track] {
        state.upNextTrackIds.compactMap { tracksById[$0] }
    }

    public var shuffled: Bool {
        state.shuffled
    }

    public var repeatMode: RepeatMode {
        state.repeatMode
    }

    public var contextSource: PlaybackContextSource? {
        state.contextSource
    }

    public var canUndo: Bool {
        undoSnapshot != nil
    }

    public var metrics: PlaybackQueueMetrics {
        state.computeMetrics { id in
            tracksById[id]?.durationSeconds ?? 0
        }
    }

    public func track(forId id: String) -> Track? {
        tracksById[id]
    }

    // MARK: - Track Registry

    public func registerTracks(_ tracks: [Track]) {
        for track in tracks {
            tracksById[track.id] = track
        }
    }

    public func updateTrack(_ track: Track) {
        tracksById[track.id] = track
    }

    // MARK: - Queue Operations

    @discardableResult
    public func start(
        tracks: [Track],
        startTrackId: String,
        contextSource: PlaybackContextSource? = nil,
        shuffle: Bool? = nil,
        preserveManualQueue: Bool = true,
        random: () -> Double = { Double.random(in: 0 ..< 1) }
    ) -> PlaybackQueueState {
        registerTracks(tracks)
        let previous = state
        let next = state.starting(
            trackIds: tracks.map(\.id),
            startTrackId: startTrackId,
            contextSource: contextSource,
            shuffle: shuffle,
            preserveManualQueue: preserveManualQueue,
            random: random
        )
        if previous.isDestructiveReplacement(to: next) {
            undoSnapshot = PlaybackQueueUndoSnapshot(
                previousState: previous,
                reason: .replaceQueue,
                label: "Queue replaced"
            )
        }
        state = next
        return next
    }

    @discardableResult
    public func startShuffled(
        tracks: [Track],
        contextSource: PlaybackContextSource? = nil,
        preserveManualQueue: Bool = true,
        random: () -> Double = { Double.random(in: 0 ..< 1) }
    ) -> PlaybackQueueState {
        registerTracks(tracks)
        let previous = state
        let next = state.startingShuffled(
            trackIds: tracks.map(\.id),
            contextSource: contextSource,
            preserveManualQueue: preserveManualQueue,
            random: random
        )
        if previous.isDestructiveReplacement(to: next) {
            undoSnapshot = PlaybackQueueUndoSnapshot(
                previousState: previous,
                reason: .replaceQueue,
                label: "Queue replaced"
            )
        }
        state = next
        return next
    }

    @discardableResult
    public func advance(reason: PlaybackQueueAdvanceReason) -> PlaybackQueueState {
        let next = state.advancing(reason: reason)
        state = next
        return next
    }

    @discardableResult
    public func retreat() -> PlaybackQueueState {
        let next = state.retreating()
        state = next
        return next
    }

    @discardableResult
    public func jump(toIndex index: Int) -> PlaybackQueueState {
        let next = state.jumping(toIndex: index)
        state = next
        return next
    }

    @discardableResult
    public func playNext(_ track: Track) -> PlaybackQueueState {
        registerTracks([track])
        let next = state.playingNext(track.id)
        state = next
        return next
    }

    @discardableResult
    public func addToQueue(_ track: Track) -> PlaybackQueueState {
        registerTracks([track])
        let next = state.appendingToManualQueue(track.id)
        state = next
        return next
    }

    @discardableResult
    public func reorder(fromIndex: Int, toIndex: Int) -> PlaybackQueueState {
        let next = state.reordering(fromIndex: fromIndex, toIndex: toIndex)
        state = next
        return next
    }

    @discardableResult
    public func moveManualUpNext(fromOffsets: IndexSet, toOffset: Int) -> PlaybackQueueState {
        let next = state.movingManualUpNext(fromOffsets: fromOffsets, toOffset: toOffset)
        state = next
        return next
    }

    @discardableResult
    public func moveContextUpNext(fromOffsets: IndexSet, toOffset: Int) -> PlaybackQueueState {
        let next = state.movingContextUpNext(fromOffsets: fromOffsets, toOffset: toOffset)
        state = next
        return next
    }

    @discardableResult
    public func remove(atIndex index: Int) -> PlaybackQueueState {
        let next = state.removing(atIndex: index)
        state = next
        return next
    }

    @discardableResult
    public func clearManualQueue() -> PlaybackQueueState {
        guard !state.manualTrackIds.isEmpty else {
            return state
        }
        undoSnapshot = PlaybackQueueUndoSnapshot(
            previousState: state,
            reason: .clearManual,
            label: "Cleared Next in Queue"
        )
        let next = state.clearingManualQueue()
        state = next
        return next
    }

    @discardableResult
    public func clearQueue() -> PlaybackQueueState {
        guard state.queue.trackIds.count > 1 else {
            return state
        }
        undoSnapshot = PlaybackQueueUndoSnapshot(
            previousState: state,
            reason: .clearQueue,
            label: "Cleared queue"
        )
        let next = state.clearingQueue()
        state = next
        return next
    }

    @discardableResult
    public func appendContextTracks(
        _ tracks: [Track],
        contextSource: PlaybackContextSource? = nil
    ) -> PlaybackQueueState {
        registerTracks(tracks)
        let next = state.appendingContextTracks(
            tracks.map(\.id),
            contextSource: contextSource
        )
        state = next
        return next
    }

    @discardableResult
    public func toggleShuffle(
        random: () -> Double = { Double.random(in: 0 ..< 1) }
    ) -> PlaybackQueueState {
        let next = state.togglingShuffle(random: random)
        state = next
        return next
    }

    @discardableResult
    public func cycleRepeatMode() -> PlaybackQueueState {
        let next = state.cyclingRepeatMode()
        state = next
        return next
    }

    @discardableResult
    public func setRepeatMode(_ mode: RepeatMode) -> PlaybackQueueState {
        let next = state.settingRepeatMode(mode)
        state = next
        return next
    }

    @discardableResult
    public func applyFlowOrder(_ orderedTrackIds: [String]) -> PlaybackQueueState {
        let previous = state
        let next = state.applyingFlowOrder(orderedTrackIds)
        if next != previous {
            undoSnapshot = PlaybackQueueUndoSnapshot(
                previousState: previous,
                reason: .flowOrder,
                label: "Applied Flow Order"
            )
            state = next
        }
        return next
    }

    @discardableResult
    public func pruneForFamilyMode(failClosedOnUnknownTracks: Bool = true) -> FamilyModePruneResult {
        let result = state.pruningForFamilyMode(
            tracksById: tracksById,
            failClosedOnUnknownTracks: failClosedOnUnknownTracks
        )
        if result.changed {
            state = result.state
            // Drop any undo snapshot that could re-introduce un-cleaned explicit tracks while FamilyMode is active.
            undoSnapshot = nil
        }
        return result
    }

    @discardableResult
    public func undo() -> PlaybackQueueState? {
        guard let snapshot = undoSnapshot else {
            return nil
        }
        undoSnapshot = nil
        let restored = snapshot.restored()
        state = restored
        return restored
    }

    public func clearUndoSnapshot() {
        undoSnapshot = nil
    }

    public func reset() {
        state = .empty
        tracksById = [:]
        undoSnapshot = nil
    }
}
