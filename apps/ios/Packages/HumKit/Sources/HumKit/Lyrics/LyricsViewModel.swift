import Foundation
import Observation

/// Narrow API seam for fetching Track `Lyrics` (`GET /api/tracks/:id/lyrics`).
public protocol TrackLyricsFetching: Sendable {
    func getTrackLyrics(trackId: String, refresh: Bool?) async throws -> Lyrics
}

/// Narrow API seam for persisting per-track `Lyrics` sync offset (`PATCH /api/tracks/:id/lyrics/offset`).
public protocol TrackLyricsOffsetUpdating: Sendable {
    func updateTrackLyricsOffset(trackId: String, syncOffsetMs: Int) async throws -> Lyrics
}

extension HumAPIClient: TrackLyricsFetching {}
extension HumAPIClient: TrackLyricsOffsetUpdating {}

/// Seam implemented by Ticket 070's disk-backed `OfflineStore` so `LyricsViewModel` resolves
/// locally cached `Lyrics` immediately when offline.
public protocol OfflineLyricsResolving: Sendable {
    func localLyrics(forTrackId trackId: String) -> Lyrics?
}

/// Discriminated loading state for the active Track's `Lyrics`.
public enum LyricsLoadState: Equatable, Sendable {
    case idle
    case loading(trackId: String)
    case loaded(Lyrics)
    case error(trackId: String, message: String)
}

/// `@Observable` controller for fetching, caching, and synchronizing `Lyrics` in Now Playing.
/// - Checks bounded in-memory cache -> `OfflineLyricsResolving` (Ticket 070 seam) -> `GET /api/tracks/:id/lyrics`.
/// - Guards against out-of-order responses when skipping tracks quickly.
@MainActor
@Observable
public final class LyricsViewModel {
    public nonisolated static let maxCachedTracks = 40
    public nonisolated static let syncOffsetStepMs = 250
    public nonisolated static let minSyncOffsetMs = -5000
    public nonisolated static let maxSyncOffsetMs = 5000

    private static let syncOffsetsDefaultsKey = "com.hum.ios.lyricsSyncOffsets.v1"
    private static let maxStoredSyncOffsets = 500

    public private(set) var state: LyricsLoadState = .idle
    public private(set) var activeTrackId: String?
    public private(set) var syncOffsetMs: Int = 0
    public private(set) var isSavingSyncOffset = false
    public private(set) var syncOffsetSaveError: String?

    private let fetcher: TrackLyricsFetching?
    private let offsetUpdater: TrackLyricsOffsetUpdating?
    private let userDefaults: UserDefaults?
    private let offsetSaveDebounceNanoseconds: UInt64
    private var offlineResolver: OfflineLyricsResolving?
    private var cache: [String: Lyrics] = [:]
    private var cacheOrder: [String] = []
    private var syncOffsetsByTrackId: [String: Int] = [:]
    private var syncOffsetOrder: [String] = []
    private var requestNonce: UInt64 = 0
    private var offsetSaveNonces: [String: UInt64] = [:]
    private var pendingOffsetSaveTasks: [String: Task<Void, Never>] = [:]

    public init(
        fetcher: TrackLyricsFetching?,
        offsetUpdater: TrackLyricsOffsetUpdating? = nil,
        offlineResolver: OfflineLyricsResolving? = nil,
        userDefaults: UserDefaults? = .standard,
        offsetSaveDebounceNanoseconds: UInt64 = 250_000_000
    ) {
        self.fetcher = fetcher
        self.offsetUpdater = offsetUpdater ?? (fetcher as? TrackLyricsOffsetUpdating)
        self.offlineResolver = offlineResolver
        self.userDefaults = userDefaults
        self.offsetSaveDebounceNanoseconds = offsetSaveDebounceNanoseconds
        loadPersistedSyncOffsets()
    }

    public func setOfflineResolver(_ resolver: OfflineLyricsResolving?) {
        self.offlineResolver = resolver
    }

    // MARK: - Derived Lyrics Properties

    public var loadedLyrics: Lyrics? {
        if case let .loaded(lyrics) = state {
            return lyrics
        }
        return nil
    }

    public var syncedLines: [SyncedLyricLine] {
        guard let lyrics = loadedLyrics else {
            return []
        }
        return LyricsParser.resolvedSyncedLines(for: lyrics)
    }

    public var hasSyncedLyrics: Bool {
        !syncedLines.isEmpty
    }

    public var hasWordTimings: Bool {
        guard let lyrics = loadedLyrics,
              case let .found(_, _, _, _, _, hasWordTimings, _, _) = lyrics
        else {
            return false
        }
        return hasWordTimings || syncedLines.contains(where: { ($0.words?.isEmpty == false) })
    }

    public var plainLyricsParagraphs: [String] {
        guard let lyrics = loadedLyrics,
              case let .found(_, _, plainLyrics, _, _, _, _, _) = lyrics,
              let plainLyrics
        else {
            return []
        }
        let normalized = plainLyrics
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else {
            return []
        }
        return normalized
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)
    }

    public var hasPlainLyrics: Bool {
        !plainLyricsParagraphs.isEmpty
    }

    public var isInstrumentalOrUnavailable: Bool {
        guard let lyrics = loadedLyrics else {
            return false
        }
        switch lyrics {
        case .notFound:
            return true
        case .found:
            return !hasSyncedLyrics && !hasPlainLyrics
        }
    }

    // MARK: - Sync Offset & Timing

    public nonisolated static func clampSyncOffsetMs(_ offsetMs: Int) -> Int {
        min(max(offsetMs, minSyncOffsetMs), maxSyncOffsetMs)
    }

    /// Formats a clamped `syncOffsetMs` value as a concise human-readable seconds label
    /// (`"0.0s"`, `"+0.25s"`, `"-0.5s"`, `"+1.25s"`).
    public nonisolated static func formatSyncOffset(_ offsetMs: Int) -> String {
        let clamped = clampSyncOffsetMs(offsetMs)
        if clamped == 0 {
            return "0.0s"
        }
        let sign = clamped > 0 ? "+" : "-"
        let absMs = abs(clamped)
        let seconds = Double(absMs) / 1000.0
        let formatted = absMs % 500 == 0
            ? String(format: "%.1f", seconds)
            : String(format: "%.2f", seconds)
        return "\(sign)\(formatted)s"
    }

    public func setSyncOffsetMs(_ offsetMs: Int, persistToServer: Bool = true) {
        let clamped = Self.clampSyncOffsetMs(offsetMs)
        syncOffsetMs = clamped
        syncOffsetSaveError = nil
        guard let trackId = activeTrackId, !trackId.isEmpty else {
            return
        }
        storeLocalSyncOffset(clamped, forTrackId: trackId)
        if let existing = cache[trackId] {
            let updated = existing.withSyncOffsetMs(clamped)
            cache[trackId] = updated
            if case .loaded = state {
                state = .loaded(updated)
            }
        }
        if persistToServer {
            scheduleServerSyncOffsetPersistence(trackId: trackId, syncOffsetMs: clamped)
        }
    }

    public func nudgeSyncOffset(by deltaMs: Int) {
        setSyncOffsetMs(syncOffsetMs + deltaMs)
    }

    public func resetSyncOffset() {
        setSyncOffsetMs(0)
    }

    /// Awaits any pending debounced server offset persistence tasks (primarily for deterministic tests).
    public func flushPendingSyncOffsetSave() async {
        let tasks = Array(pendingOffsetSaveTasks.values)
        for task in tasks {
            await task.value
        }
    }

    /// Computes effective synced-lyrics time in milliseconds from a playback position in seconds,
    /// applying the active track's `syncOffsetMs` and clamping to `>= 0`.
    public func effectiveTimeMs(forPlaybackSeconds playbackSeconds: Double) -> Int {
        guard playbackSeconds.isFinite else {
            return 0
        }
        let baseMs = Int((max(0, playbackSeconds) * 1000.0).rounded(.down))
        return max(0, baseMs + syncOffsetMs)
    }

    /// Computes effective synced-lyrics time in milliseconds from a monotonic `PlaybackTimeAnchor`.
    public func effectiveTimeMs(
        for anchor: PlaybackTimeAnchor,
        atUptime uptimeSeconds: TimeInterval = ProcessInfo.processInfo.systemUptime
    ) -> Int {
        anchor.effectiveLyricsTimeMs(atUptime: uptimeSeconds, syncOffsetMs: syncOffsetMs)
    }

    /// Returns the active synced line index for `currentTimeSeconds` (with `syncOffsetMs` applied),
    /// or `nil` before the first line / during instrumental breaks.
    public func activeLineIndex(atSeconds currentTimeSeconds: Double) -> Int? {
        guard currentTimeSeconds.isFinite, currentTimeSeconds >= 0 else {
            return nil
        }
        let timeMs = effectiveTimeMs(forPlaybackSeconds: currentTimeSeconds)
        return LyricsParser.findActiveLineIndex(in: syncedLines, atTimeMs: timeMs)
    }

    /// Returns the active synced line index for a monotonic `PlaybackTimeAnchor` at `uptimeSeconds`.
    public func activeLineIndex(
        for anchor: PlaybackTimeAnchor,
        atUptime uptimeSeconds: TimeInterval = ProcessInfo.processInfo.systemUptime
    ) -> Int? {
        let timeMs = effectiveTimeMs(for: anchor, atUptime: uptimeSeconds)
        return LyricsParser.findActiveLineIndex(in: syncedLines, atTimeMs: timeMs)
    }

    /// Returns the continuous `LyricsPlaybackSnapshot` for `currentTimeSeconds` (with `syncOffsetMs` applied).
    public func playbackSnapshot(atSeconds currentTimeSeconds: Double) -> LyricsPlaybackSnapshot {
        guard currentTimeSeconds.isFinite, currentTimeSeconds >= 0 else {
            return LyricsParser.playbackSnapshot(in: syncedLines, atTimeMs: -1)
        }
        let timeMs = effectiveTimeMs(forPlaybackSeconds: currentTimeSeconds)
        return LyricsParser.playbackSnapshot(in: syncedLines, atTimeMs: timeMs)
    }

    /// Returns the continuous `LyricsPlaybackSnapshot` for a monotonic `PlaybackTimeAnchor` at `uptimeSeconds`.
    public func playbackSnapshot(
        for anchor: PlaybackTimeAnchor,
        atUptime uptimeSeconds: TimeInterval = ProcessInfo.processInfo.systemUptime
    ) -> LyricsPlaybackSnapshot {
        let timeMs = effectiveTimeMs(for: anchor, atUptime: uptimeSeconds)
        return LyricsParser.playbackSnapshot(in: syncedLines, atTimeMs: timeMs)
    }

    // MARK: - Loading

    /// Loads `Lyrics` for `trackId`, checking in-memory cache and `OfflineLyricsResolving` first
    /// unless `forceRefresh` is true.
    public func loadLyrics(forTrackId trackId: String, forceRefresh: Bool = false) async {
        let trimmed = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            activeTrackId = nil
            syncOffsetMs = 0
            state = .idle
            return
        }

        activeTrackId = trimmed
        syncOffsetSaveError = nil
        syncOffsetMs = Self.clampSyncOffsetMs(syncOffsetsByTrackId[trimmed] ?? 0)
        requestNonce &+= 1
        let nonce = requestNonce

        if !forceRefresh {
            if let cached = cache[trimmed] {
                touchCacheKey(trimmed)
                adoptLoadedSyncOffset(for: cached, trackId: trimmed, preferServerValue: false)
                state = .loaded(cached)
                return
            }

            if let offlineLyrics = offlineResolver?.localLyrics(forTrackId: trimmed) {
                storeInCache(offlineLyrics, forTrackId: trimmed)
                adoptLoadedSyncOffset(for: offlineLyrics, trackId: trimmed, preferServerValue: false)
                state = .loaded(offlineLyrics)
                return
            }
        }

        guard let fetcher else {
            state = .error(
                trackId: trimmed,
                message: "Lyrics unavailable while offline."
            )
            return
        }

        state = .loading(trackId: trimmed)

        do {
            let lyrics = try await fetcher.getTrackLyrics(
                trackId: trimmed,
                refresh: forceRefresh ? true : nil
            )
            guard requestNonce == nonce, activeTrackId == trimmed else {
                return
            }
            storeInCache(lyrics, forTrackId: trimmed)
            adoptLoadedSyncOffset(for: lyrics, trackId: trimmed, preferServerValue: true)
            state = .loaded(lyrics)
        } catch {
            guard requestNonce == nonce, activeTrackId == trimmed else {
                return
            }
            // Fall back to offline cache on network failure even during forceRefresh.
            if let offlineLyrics = offlineResolver?.localLyrics(forTrackId: trimmed) {
                storeInCache(offlineLyrics, forTrackId: trimmed)
                adoptLoadedSyncOffset(for: offlineLyrics, trackId: trimmed, preferServerValue: false)
                state = .loaded(offlineLyrics)
                return
            }
            state = .error(trackId: trimmed, message: error.localizedDescription)
        }
    }

    public func clearCache() {
        requestNonce &+= 1
        for task in pendingOffsetSaveTasks.values {
            task.cancel()
        }
        pendingOffsetSaveTasks.removeAll()
        offsetSaveNonces.removeAll()
        isSavingSyncOffset = false
        syncOffsetSaveError = nil
        cache.removeAll()
        cacheOrder.removeAll()
        activeTrackId = nil
        syncOffsetMs = 0
        state = .idle
    }

    // MARK: - Private Cache Helpers

    private func adoptLoadedSyncOffset(
        for lyrics: Lyrics,
        trackId: String,
        preferServerValue: Bool
    ) {
        let serverOffset = Self.clampSyncOffsetMs(lyrics.syncOffsetMs)
        if preferServerValue {
            syncOffsetMs = serverOffset
            storeLocalSyncOffset(serverOffset, forTrackId: trackId)
        } else if let local = syncOffsetsByTrackId[trackId] {
            syncOffsetMs = Self.clampSyncOffsetMs(local)
        } else {
            syncOffsetMs = serverOffset
        }
    }

    private func storeLocalSyncOffset(_ clamped: Int, forTrackId trackId: String) {
        if clamped == 0 {
            syncOffsetsByTrackId.removeValue(forKey: trackId)
            if let idx = syncOffsetOrder.firstIndex(of: trackId) {
                syncOffsetOrder.remove(at: idx)
            }
        } else {
            syncOffsetsByTrackId[trackId] = clamped
            if let idx = syncOffsetOrder.firstIndex(of: trackId) {
                syncOffsetOrder.remove(at: idx)
            }
            syncOffsetOrder.append(trackId)
            while syncOffsetOrder.count > Self.maxStoredSyncOffsets {
                let evicted = syncOffsetOrder.removeFirst()
                syncOffsetsByTrackId.removeValue(forKey: evicted)
            }
        }
        persistSyncOffsets()
    }

    private func scheduleServerSyncOffsetPersistence(trackId: String, syncOffsetMs: Int) {
        guard let offsetUpdater else {
            return
        }
        pendingOffsetSaveTasks[trackId]?.cancel()
        let saveNonce = (offsetSaveNonces[trackId] ?? 0) &+ 1
        offsetSaveNonces[trackId] = saveNonce
        let delayNs = offsetSaveDebounceNanoseconds
        isSavingSyncOffset = true

        pendingOffsetSaveTasks[trackId] = Task { @MainActor [weak self] in
            if delayNs > 0 {
                do {
                    try await Task.sleep(nanoseconds: delayNs)
                } catch {
                    return
                }
            }
            guard !Task.isCancelled, let self else {
                return
            }
            do {
                let updated = try await offsetUpdater.updateTrackLyricsOffset(
                    trackId: trackId,
                    syncOffsetMs: syncOffsetMs
                )
                guard !Task.isCancelled, self.offsetSaveNonces[trackId] == saveNonce else {
                    return
                }
                self.pendingOffsetSaveTasks.removeValue(forKey: trackId)
                self.isSavingSyncOffset = !self.pendingOffsetSaveTasks.isEmpty
                self.syncOffsetSaveError = nil
                let persistedOffset = Self.clampSyncOffsetMs(updated.syncOffsetMs)
                self.storeInCache(updated, forTrackId: trackId)
                self.storeLocalSyncOffset(persistedOffset, forTrackId: trackId)
                if self.activeTrackId == trackId {
                    self.syncOffsetMs = persistedOffset
                    if case .loaded = self.state {
                        self.state = .loaded(updated)
                    }
                }
            } catch {
                guard !Task.isCancelled, self.offsetSaveNonces[trackId] == saveNonce else {
                    return
                }
                self.pendingOffsetSaveTasks.removeValue(forKey: trackId)
                self.isSavingSyncOffset = !self.pendingOffsetSaveTasks.isEmpty
                if self.activeTrackId == trackId {
                    if let apiError = error as? HumAPIError, case .forbidden = apiError {
                        self.syncOffsetSaveError = "Saved on this device."
                    } else {
                        self.syncOffsetSaveError = "Saved on this device; will sync when online."
                    }
                }
            }
        }
    }

    private func loadPersistedSyncOffsets() {
        guard let userDefaults,
              let stored = userDefaults.dictionary(forKey: Self.syncOffsetsDefaultsKey)
        else {
            return
        }
        for (trackId, rawValue) in stored {
            guard !trackId.isEmpty, let intValue = rawValue as? Int else {
                continue
            }
            let clamped = Self.clampSyncOffsetMs(intValue)
            if clamped != 0 {
                syncOffsetsByTrackId[trackId] = clamped
                syncOffsetOrder.append(trackId)
            }
        }
    }

    private func persistSyncOffsets() {
        guard let userDefaults else {
            return
        }
        if syncOffsetsByTrackId.isEmpty {
            userDefaults.removeObject(forKey: Self.syncOffsetsDefaultsKey)
        } else {
            userDefaults.set(syncOffsetsByTrackId, forKey: Self.syncOffsetsDefaultsKey)
        }
    }

    private func storeInCache(_ lyrics: Lyrics, forTrackId trackId: String) {
        cache[trackId] = lyrics
        touchCacheKey(trackId)
        while cacheOrder.count > Self.maxCachedTracks {
            let evicted = cacheOrder.removeFirst()
            cache.removeValue(forKey: evicted)
        }
    }

    private func touchCacheKey(_ trackId: String) {
        if let idx = cacheOrder.firstIndex(of: trackId) {
            cacheOrder.remove(at: idx)
        }
        cacheOrder.append(trackId)
    }
}
