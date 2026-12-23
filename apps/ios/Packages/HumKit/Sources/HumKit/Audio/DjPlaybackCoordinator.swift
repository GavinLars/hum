import Foundation
import Observation

/// Narrow `hum` DJ service seam conformed to by `HumAPIClient` and mockable in unit tests.
public protocol HumDjServicing: Sendable {
    func fetchNextDjSet(_ request: DjNextSetRequest) async throws -> DjNextSetResponse
    func recordDjFeedback(_ input: DjFeedbackInput) async throws -> DjFeedbackRecord
}

extension HumAPIClient: HumDjServicing {}

/// Result produced when starting or pivoting a `hum` DJ chapter.
public struct DjChapterStartResult: Equatable, Sendable {
    public let set: DjSet
    public let tracks: [Track]

    public init(set: DjSet, tracks: [Track]) {
        self.set = set
        self.tracks = tracks
    }
}

/// Manages `Profile`-scoped `hum` DJ chapter continuity (`DjSession` / `DjSet`):
/// - Pre-fetches the next `DjSet` while `remainingContextCount <= 1` *before* the final track ends
///   so background/locked `AVQueuePlayer` transitions remain gapless without stalling.
/// - Applies small-library history fallback when full exclusions return zero tracks.
/// - Enforces fail-closed `FamilyMode` filtering on every returned chapter.
/// - Sends deduplicated `completed`, `early_skip`, and `pivot_set` feedback asynchronously.
@MainActor
@Observable
public final class DjPlaybackCoordinator {
    public static let contextSource = PlaybackContextSource(kind: .dj, label: "hum DJ")
    public static let earlySkipMaxSeconds: Double = 30
    public static let maxRecentTrackIds = 120
    public static let maxRecentChapterKinds = 12
    public static let maxRetainedChapterTracks = 160
    public static let maxDeduplicatedFeedbackKeys = 120

    public private(set) var isActive = false
    public private(set) var currentSet: DjSet?
    public private(set) var isStarting = false
    public private(set) var isPivoting = false
    public private(set) var isLoadingNextSet = false

    private var djService: HumDjServicing?
    private let localHourProvider: @Sendable () -> Int
    private var chaptersByTrackId: [String: DjSet] = [:]
    private var chapterTrackInsertionOrder: [String] = []
    private var recentChapterKinds: [DjChapterKind] = []
    private var lastQueuedSet: DjSet?
    private var lastPrefetchedKey: String?
    private var loggedFeedbackKeys = Set<String>()
    private var requestNonce: UInt64 = 0
    private let prefetchTaskBox = CancellableTaskBox()

    public init(
        djService: HumDjServicing? = nil,
        localHourProvider: @escaping @Sendable () -> Int = {
            Calendar.current.component(.hour, from: Date())
        }
    ) {
        self.djService = djService
        self.localHourProvider = localHourProvider
    }

    public func configure(djService: HumDjServicing?) {
        self.djService = djService
        if djService == nil {
            reset()
        }
    }

    // MARK: - Pure Domain Helpers

    public static func shouldPrefetchNextSet(
        isActive: Bool,
        currentTrackId: String?,
        activeSetId: String?,
        repeatMode: RepeatMode,
        remainingContextCount: Int
    ) -> Bool {
        isActive
            && currentTrackId != nil
            && activeSetId != nil
            && repeatMode == .off
            && remainingContextCount <= 1
    }

    public static func isEarlySkip(listenedSeconds: Double, durationSeconds: Double) -> Bool {
        guard listenedSeconds.isFinite, listenedSeconds >= 0 else {
            return false
        }
        if listenedSeconds >= earlySkipMaxSeconds {
            return false
        }
        return durationSeconds <= 0 || listenedSeconds < durationSeconds * 0.5
    }

    public static func collectRecentTrackIds(
        currentTrackId: String?,
        queueState: PlaybackQueueState
    ) -> [String] {
        var seen = Set<String>()
        var result: [String] = []

        func append(_ id: String?) {
            guard let id, !id.isEmpty, !seen.contains(id), result.count < maxRecentTrackIds else {
                return
            }
            seen.insert(id)
            result.append(id)
        }

        append(currentTrackId)
        for id in queueState.manualTrackIds {
            append(id)
        }
        for id in queueState.contextTrackIds {
            append(id)
        }
        for id in queueState.historyTrackIds.reversed() {
            append(id)
        }
        return result
    }

    // MARK: - State Synchronization

    /// Synchronizes `isActive` and `currentSet` whenever the active `PlaybackQueueState` changes.
    public func syncWithQueueState(_ queueState: PlaybackQueueState) {
        let isDjContext = queueState.contextSource?.kind == .dj
        guard isDjContext else {
            if isActive || currentSet != nil {
                clearSessionState()
            }
            return
        }

        if let trackId = queueState.currentTrackId,
           let matched = chaptersByTrackId[trackId]
        {
            currentSet = matched
        }
        isActive = currentSet != nil
    }

    /// Clears the prefetch latch when `FamilyMode` toggles so upcoming chapters re-fetch fail-closed.
    public func handleFamilyModeChanged() {
        lastPrefetchedKey = nil
        prefetchTaskBox.cancel()
        isLoadingNextSet = false
    }

    public func reset() {
        requestNonce &+= 1
        clearSessionState()
        isStarting = false
        isPivoting = false
        isLoadingNextSet = false
    }

    // MARK: - Chapter Requests

    public func startDj(
        queueState: PlaybackQueueState,
        familyMode: Bool
    ) async throws -> DjChapterStartResult? {
        guard let djService else {
            throw HumAPIError.missingSessionToken
        }

        requestNonce &+= 1
        let nonce = requestNonce
        prefetchTaskBox.cancel()
        isStarting = true
        defer {
            if requestNonce == nonce {
                isStarting = false
            }
        }

        let excludeIds = Self.collectRecentTrackIds(currentTrackId: nil, queueState: queueState)
        let minimalExcludeIds = queueState.currentTrackId.map { [$0] } ?? []
        let response = try await fetchChapterWithFallback(
            service: djService,
            pivotRequested: false,
            previousChapterKind: nil,
            previousVibeSlug: nil,
            anchorTrackId: nil,
            excludeIds: excludeIds,
            minimalExcludeIds: minimalExcludeIds
        )

        guard requestNonce == nonce else {
            return nil
        }

        let safeTracks = AudioStreamResolver.filterPlayableTracks(response.tracks, familyMode: familyMode)
        guard !safeTracks.isEmpty else {
            return nil
        }

        chaptersByTrackId = [:]
        chapterTrackInsertionOrder = []
        recentChapterKinds = [response.set.kind]
        lastQueuedSet = response.set
        lastPrefetchedKey = nil
        registerChapterTracks(set: response.set, trackIds: safeTracks.map(\.id))
        currentSet = response.set
        isActive = true

        return DjChapterStartResult(set: response.set, tracks: safeTracks)
    }

    public func pivotSet(
        queueState: PlaybackQueueState,
        tracksById: [String: Track],
        familyMode: Bool
    ) async throws -> DjChapterStartResult? {
        guard let djService else {
            throw HumAPIError.missingSessionToken
        }

        let activeSet = currentSet
        let currentTrackId = queueState.currentTrackId
        if let activeSet {
            sendFeedback(
                set: activeSet,
                event: .pivotSet,
                trackId: currentTrackId,
                track: currentTrackId.flatMap { tracksById[$0] }
            )
        }

        requestNonce &+= 1
        let nonce = requestNonce
        prefetchTaskBox.cancel()
        isPivoting = true
        defer {
            if requestNonce == nonce {
                isPivoting = false
            }
        }

        let excludeIds = Self.collectRecentTrackIds(
            currentTrackId: currentTrackId,
            queueState: queueState
        )
        let minimalExcludeIds = currentTrackId.map { [$0] } ?? []
        let response = try await fetchChapterWithFallback(
            service: djService,
            pivotRequested: true,
            previousChapterKind: activeSet?.kind,
            previousVibeSlug: activeSet?.vibeSlug,
            anchorTrackId: nil,
            excludeIds: excludeIds,
            minimalExcludeIds: minimalExcludeIds
        )

        guard requestNonce == nonce else {
            return nil
        }

        let safeTracks = AudioStreamResolver.filterPlayableTracks(response.tracks, familyMode: familyMode)
        guard !safeTracks.isEmpty else {
            return nil
        }

        chaptersByTrackId = [:]
        chapterTrackInsertionOrder = []
        appendRecentChapterKind(response.set.kind)
        lastQueuedSet = response.set
        lastPrefetchedKey = nil
        registerChapterTracks(set: response.set, trackIds: safeTracks.map(\.id))
        currentSet = response.set
        isActive = true

        return DjChapterStartResult(set: response.set, tracks: safeTracks)
    }

    /// Pre-fetches the next `DjSet` chapter when `remainingContextCount <= 1` and invokes `onChapterReady`
    /// with fail-closed filtered tracks so `HumAudioEngine` can append them and pre-buffer `AVQueuePlayer`.
    @discardableResult
    public func prefetchNextSetIfNeeded(
        queueState: PlaybackQueueState,
        familyMode: Bool,
        onChapterReady: @escaping @MainActor (DjSet, [Track]) -> Void
    ) -> Bool {
        guard let djService else {
            return false
        }

        syncWithQueueState(queueState)
        let currentTrackId = queueState.currentTrackId
        let activeSetId = currentSet?.setId
        let remainingContextCount = queueState.contextTrackIds.count

        guard Self.shouldPrefetchNextSet(
            isActive: isActive,
            currentTrackId: currentTrackId,
            activeSetId: activeSetId,
            repeatMode: queueState.repeatMode,
            remainingContextCount: remainingContextCount
        ) else {
            return false
        }

        guard let currentTrackId,
              let referenceSet = lastQueuedSet ?? currentSet
        else {
            return false
        }

        let prefetchKey = "\(familyMode ? "fm" : "std"):\(referenceSet.setId):\(currentTrackId):\(remainingContextCount)"
        if lastPrefetchedKey == prefetchKey {
            return false
        }
        lastPrefetchedKey = prefetchKey
        isLoadingNextSet = true

        let excludeIds = Self.collectRecentTrackIds(
            currentTrackId: currentTrackId,
            queueState: queueState
        )
        let minimalExcludeIds = PlaybackQueueState.dedupeTrackIds(
            [currentTrackId] + queueState.manualTrackIds + queueState.contextTrackIds
        )
        let anchorTrackId = queueState.contextTrackIds.last ?? currentTrackId
        let capturedNonce = requestNonce

        let task = Task { [weak self] in
            var settled = false
            defer {
                if let self {
                    if !settled && self.lastPrefetchedKey == prefetchKey {
                        self.lastPrefetchedKey = nil
                    }
                    self.isLoadingNextSet = false
                }
            }

            do {
                guard let self else { return }
                let response = try await self.fetchChapterWithFallback(
                    service: djService,
                    pivotRequested: false,
                    previousChapterKind: referenceSet.kind,
                    previousVibeSlug: referenceSet.vibeSlug,
                    anchorTrackId: anchorTrackId,
                    excludeIds: excludeIds,
                    minimalExcludeIds: minimalExcludeIds
                )
                guard !Task.isCancelled, self.requestNonce == capturedNonce, self.isActive else {
                    return
                }

                let safeTracks = AudioStreamResolver.filterPlayableTracks(
                    response.tracks,
                    familyMode: familyMode
                )
                settled = true
                guard !safeTracks.isEmpty else {
                    return
                }

                self.appendRecentChapterKind(response.set.kind)
                self.lastQueuedSet = response.set
                self.registerChapterTracks(set: response.set, trackIds: safeTracks.map(\.id))
                onChapterReady(response.set, safeTracks)
            } catch {
                // Non-fatal: `settled` remains false so `defer` clears `lastPrefetchedKey` for retry.
            }
        }
        prefetchTaskBox.replace(with: task)
        return true
    }

    // MARK: - Adaptive Feedback

    public func recordTrackCompleted(trackId: String, track: Track?) {
        guard isActive, let set = chaptersByTrackId[trackId] else {
            return
        }
        sendFeedback(set: set, event: .completed, trackId: trackId, track: track)
    }

    public func recordManualSkip(
        trackId: String,
        track: Track?,
        listenedSeconds: Double,
        durationSeconds: Double
    ) {
        guard isActive,
              Self.isEarlySkip(listenedSeconds: listenedSeconds, durationSeconds: durationSeconds),
              let set = chaptersByTrackId[trackId]
        else {
            return
        }
        sendFeedback(set: set, event: .earlySkip, trackId: trackId, track: track)
    }

    // MARK: - Private Helpers

    private func fetchChapterWithFallback(
        service: HumDjServicing,
        pivotRequested: Bool,
        previousChapterKind: DjChapterKind?,
        previousVibeSlug: VibeId?,
        anchorTrackId: String?,
        excludeIds: [String],
        minimalExcludeIds: [String]
    ) async throws -> DjNextSetResponse {
        let localHour = min(23, max(0, localHourProvider()))
        let first = try await service.fetchNextDjSet(
            DjNextSetRequest(
                localHour: localHour,
                recentTrackIds: excludeIds,
                recentChapterKinds: recentChapterKinds,
                pivotRequested: pivotRequested,
                previousChapterKind: previousChapterKind,
                previousVibeSlug: previousVibeSlug,
                anchorTrackId: anchorTrackId
            )
        )
        if !first.tracks.isEmpty || excludeIds.count <= minimalExcludeIds.count {
            return first
        }

        // Small-library fallback: relax history exclusions while keeping active queue excluded.
        return try await service.fetchNextDjSet(
            DjNextSetRequest(
                localHour: localHour,
                recentTrackIds: minimalExcludeIds,
                recentChapterKinds: recentChapterKinds,
                pivotRequested: pivotRequested,
                previousChapterKind: previousChapterKind,
                previousVibeSlug: previousVibeSlug,
                anchorTrackId: anchorTrackId
            )
        )
    }

    private func sendFeedback(
        set: DjSet,
        event: DjFeedbackEvent,
        trackId: String?,
        track: Track?
    ) {
        guard let djService else {
            return
        }
        if event != .pivotSet, let trackId {
            let dedupeKey = "\(set.setId):\(trackId):\(event.rawValue)"
            if loggedFeedbackKeys.contains(dedupeKey) {
                return
            }
            if loggedFeedbackKeys.count >= Self.maxDeduplicatedFeedbackKeys {
                loggedFeedbackKeys.removeAll(keepingCapacity: true)
            }
            loggedFeedbackKeys.insert(dedupeKey)
        }

        let artist = Self.extractPrimaryArtist(from: track)
        let genre = track?.metadata.genres.first
        let payload = DjFeedbackInput(
            chapterKind: set.kind,
            event: event,
            vibeSlug: set.vibeSlug,
            artist: artist,
            genre: genre,
            trackId: trackId
        )

        Task {
            _ = try? await djService.recordDjFeedback(payload)
        }
    }

    private func registerChapterTracks(set: DjSet, trackIds: [String]) {
        for id in trackIds {
            if chaptersByTrackId[id] == nil {
                chapterTrackInsertionOrder.append(id)
            }
            chaptersByTrackId[id] = set
        }
        while chapterTrackInsertionOrder.count > Self.maxRetainedChapterTracks {
            let oldest = chapterTrackInsertionOrder.removeFirst()
            chaptersByTrackId.removeValue(forKey: oldest)
        }
    }

    private func appendRecentChapterKind(_ kind: DjChapterKind) {
        recentChapterKinds.append(kind)
        if recentChapterKinds.count > Self.maxRecentChapterKinds {
            recentChapterKinds = Array(recentChapterKinds.suffix(Self.maxRecentChapterKinds))
        }
    }

    private func clearSessionState() {
        prefetchTaskBox.cancel()
        isActive = false
        currentSet = nil
        chaptersByTrackId = [:]
        chapterTrackInsertionOrder = []
        recentChapterKinds = []
        lastQueuedSet = nil
        lastPrefetchedKey = nil
        loggedFeedbackKeys.removeAll()
    }

    private static func extractPrimaryArtist(from track: Track?) -> String? {
        guard let track else { return nil }
        let raw = (track.metadata.artist ?? track.metadata.albumArtist ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty, raw != "Unknown Artist" else {
            return nil
        }
        return raw
    }
}
