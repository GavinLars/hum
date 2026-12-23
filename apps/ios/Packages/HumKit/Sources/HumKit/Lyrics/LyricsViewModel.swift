import Foundation
import Observation

/// Narrow API seam for fetching Track `Lyrics` (`GET /api/tracks/:id/lyrics`).
public protocol TrackLyricsFetching: Sendable {
    func getTrackLyrics(trackId: String, refresh: Bool?) async throws -> Lyrics
}

extension HumAPIClient: TrackLyricsFetching {}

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
    public static let maxCachedTracks = 40

    public private(set) var state: LyricsLoadState = .idle
    public private(set) var activeTrackId: String?

    private let fetcher: TrackLyricsFetching?
    private var offlineResolver: OfflineLyricsResolving?
    private var cache: [String: Lyrics] = [:]
    private var cacheOrder: [String] = []
    private var requestNonce: UInt64 = 0

    public init(
        fetcher: TrackLyricsFetching?,
        offlineResolver: OfflineLyricsResolving? = nil
    ) {
        self.fetcher = fetcher
        self.offlineResolver = offlineResolver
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
              case let .found(_, _, _, _, _, hasWordTimings, _) = lyrics
        else {
            return false
        }
        return hasWordTimings || syncedLines.contains(where: { ($0.words?.isEmpty == false) })
    }

    public var plainLyricsParagraphs: [String] {
        guard let lyrics = loadedLyrics,
              case let .found(_, _, plainLyrics, _, _, _, _) = lyrics,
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

    /// Returns the active synced line index for `currentTimeSeconds`, or `nil` before the first
    /// line / during instrumental breaks.
    public func activeLineIndex(atSeconds currentTimeSeconds: Double) -> Int? {
        LyricsParser.findActiveLineIndex(in: syncedLines, atSeconds: currentTimeSeconds)
    }

    // MARK: - Loading

    /// Loads `Lyrics` for `trackId`, checking in-memory cache and `OfflineLyricsResolving` first
    /// unless `forceRefresh` is true.
    public func loadLyrics(forTrackId trackId: String, forceRefresh: Bool = false) async {
        let trimmed = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            activeTrackId = nil
            state = .idle
            return
        }

        activeTrackId = trimmed
        requestNonce &+= 1
        let nonce = requestNonce

        if !forceRefresh {
            if let cached = cache[trimmed] {
                touchCacheKey(trimmed)
                state = .loaded(cached)
                return
            }

            if let offlineLyrics = offlineResolver?.localLyrics(forTrackId: trimmed) {
                storeInCache(offlineLyrics, forTrackId: trimmed)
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
            state = .loaded(lyrics)
        } catch {
            guard requestNonce == nonce, activeTrackId == trimmed else {
                return
            }
            // Fall back to offline cache on network failure even during forceRefresh.
            if let offlineLyrics = offlineResolver?.localLyrics(forTrackId: trimmed) {
                storeInCache(offlineLyrics, forTrackId: trimmed)
                state = .loaded(offlineLyrics)
                return
            }
            state = .error(trackId: trimmed, message: error.localizedDescription)
        }
    }

    public func clearCache() {
        requestNonce &+= 1
        cache.removeAll()
        cacheOrder.removeAll()
        activeTrackId = nil
        state = .idle
    }

    // MARK: - Private Cache Helpers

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
