import Foundation

/// Disk- and memory-backed content-addressed cache for square `Artwork` images across
/// scrolling library lists, shelves, and the Mini-Player.
/// - Validates hashes strictly (`[0-9a-f]{64}`) before touching disk so path traversal is impossible.
/// - Checks in-memory LRU cache, then `OfflineMediaResolving`, then local disk cache
///   (`Caches/HumSquareArtwork/<hash>-square.jpg`), then fetches via `ArtworkDataFetching`.
/// - Deduplicates concurrent in-flight network requests per `artworkHash`.
public actor ArtworkCache {
    public static let defaultMaxMemoryEntries = 200
    public static let defaultMaxMemoryBytes = 32 * 1024 * 1024 // 32 MB

    private let cacheDirectoryURL: URL?
    private let maxMemoryEntries: Int
    private let maxMemoryBytes: Int
    private var memoryCache: [String: Data] = [:]
    private var memoryOrder: [String] = []
    private var currentMemoryBytes = 0
    private var inFlightTasks: [String: Task<Data?, Never>] = [:]
    private var defaultOfflineResolver: OfflineMediaResolving?

    public init(
        cacheDirectoryURL: URL? = NowPlayingArtworkCache.defaultCacheDirectory(),
        maxMemoryEntries: Int = ArtworkCache.defaultMaxMemoryEntries,
        maxMemoryBytes: Int = ArtworkCache.defaultMaxMemoryBytes,
        offlineResolver: OfflineMediaResolving? = nil
    ) {
        self.cacheDirectoryURL = cacheDirectoryURL
        self.maxMemoryEntries = max(8, maxMemoryEntries)
        self.maxMemoryBytes = max(1024 * 1024, maxMemoryBytes)
        self.defaultOfflineResolver = offlineResolver
    }

    public func setOfflineResolver(_ resolver: OfflineMediaResolving?) {
        self.defaultOfflineResolver = resolver
    }

    /// Returns cached artwork bytes synchronously from memory if already loaded.
    public func cachedMemoryData(forHash hash: String, square: Bool = true) -> Data? {
        let normalizedHash = Self.normalizeHash(hash)
        guard NowPlayingArtworkCache.isValidArtworkHash(normalizedHash) else {
            return nil
        }
        let key = Self.cacheKey(forNormalizedHash: normalizedHash, square: square)
        if let cached = memoryCache[key] {
            touchMemoryKey(key)
            return cached
        }
        return nil
    }

    /// Loads artwork bytes from memory -> offline store -> disk cache -> authenticated network fetch.
    public func artworkData(
        forHash hash: String,
        fetcher: ArtworkDataFetching?,
        offlineResolver: OfflineMediaResolving? = nil,
        square: Bool = true
    ) async -> Data? {
        let normalizedHash = Self.normalizeHash(hash)
        guard NowPlayingArtworkCache.isValidArtworkHash(normalizedHash) else {
            return nil
        }

        let key = Self.cacheKey(forNormalizedHash: normalizedHash, square: square)
        if let cached = memoryCache[key] {
            touchMemoryKey(key)
            return cached
        }

        let resolvedOffline = offlineResolver ?? defaultOfflineResolver
        if let offlineURL = resolvedOffline?.localArtworkURL(forHash: normalizedHash, square: square),
           offlineURL.isFileURL,
           let offlineData = try? Data(contentsOf: offlineURL),
           !offlineData.isEmpty
        {
            storeInMemory(offlineData, forKey: key)
            return offlineData
        }

        if let diskURL = diskCacheURL(forNormalizedHash: normalizedHash, square: square),
           let diskData = try? Data(contentsOf: diskURL),
           !diskData.isEmpty
        {
            storeInMemory(diskData, forKey: key)
            return diskData
        }

        guard let fetcher else {
            return nil
        }

        if let existingTask = inFlightTasks[key] {
            return await existingTask.value
        }

        let downloadTask = Task<Data?, Never> {
            do {
                let data = try await fetcher.fetchArtworkData(forHash: normalizedHash, square: square)
                return data.isEmpty ? nil : data
            } catch {
                return nil
            }
        }
        inFlightTasks[key] = downloadTask
        let downloaded = await downloadTask.value
        inFlightTasks.removeValue(forKey: key)

        if let downloaded {
            storeInMemory(downloaded, forKey: key)
            writeToDisk(downloaded, forNormalizedHash: normalizedHash, square: square)
        }
        return downloaded
    }

    /// Clears the in-memory LRU cache (e.g. on memory warning).
    public func clearMemoryCache() {
        memoryCache.removeAll()
        memoryOrder.removeAll()
        currentMemoryBytes = 0
    }

    /// Clears in-memory cache, cancels in-flight downloads, and wipes the local disk artwork cache
    /// (e.g. on Sign Out or `401` session revocation).
    public func clearAll() {
        for task in inFlightTasks.values {
            task.cancel()
        }
        inFlightTasks.removeAll()
        clearMemoryCache()
        if let cacheDirectoryURL, FileManager.default.fileExists(atPath: cacheDirectoryURL.path) {
            try? FileManager.default.removeItem(at: cacheDirectoryURL)
        }
    }

    public func memoryEntryCount() -> Int {
        memoryCache.count
    }

    // MARK: - Private Helpers

    private static func normalizeHash(_ hash: String) -> String {
        hash.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private static func cacheKey(forNormalizedHash hash: String, square: Bool) -> String {
        square ? "\(hash)-square" : "\(hash)-orig"
    }

    private func diskCacheURL(forNormalizedHash hash: String, square: Bool) -> URL? {
        guard let cacheDirectoryURL else {
            return nil
        }
        let suffix = square ? "square" : "orig"
        return cacheDirectoryURL.appendingPathComponent("\(hash)-\(suffix).jpg", isDirectory: false)
    }

    private func storeInMemory(_ data: Data, forKey key: String) {
        if let existing = memoryCache[key] {
            currentMemoryBytes = max(0, currentMemoryBytes - existing.count)
        }
        memoryCache[key] = data
        currentMemoryBytes += data.count
        touchMemoryKey(key)

        while memoryOrder.count > maxMemoryEntries || (currentMemoryBytes > maxMemoryBytes && memoryOrder.count > 1) {
            let evicted = memoryOrder.removeFirst()
            if let removed = memoryCache.removeValue(forKey: evicted) {
                currentMemoryBytes = max(0, currentMemoryBytes - removed.count)
            }
        }
    }

    private func touchMemoryKey(_ key: String) {
        if let index = memoryOrder.firstIndex(of: key) {
            memoryOrder.remove(at: index)
        }
        memoryOrder.append(key)
    }

    private func writeToDisk(_ data: Data, forNormalizedHash hash: String, square: Bool) {
        guard let cacheDirectoryURL,
              let fileURL = diskCacheURL(forNormalizedHash: hash, square: square)
        else {
            return
        }
        do {
            try FileManager.default.createDirectory(
                at: cacheDirectoryURL,
                withIntermediateDirectories: true
            )
            try data.write(to: fileURL, options: [.atomic])
        } catch {
            // Non-fatal: memory cache remains available if disk cache write fails.
        }
    }
}
