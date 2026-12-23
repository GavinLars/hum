import Foundation

/// Narrow authenticated artwork fetcher seam conformed to by `HumAPIClient`.
public protocol ArtworkDataFetching: Sendable {
    func fetchArtworkData(forHash hash: String, square: Bool) async throws -> Data
}

extension HumAPIClient: ArtworkDataFetching {}

/// Content-addressed local cache for **square `512x512` Artwork** (`/api/artwork/:hash?square=1`)
/// displayed in `MPNowPlayingInfoCenter` (Lock Screen & CarPlay).
/// - Validates hashes strictly (`[0-9a-f]{64}`) before touching disk so path traversal is impossible.
/// - Checks `OfflineMediaResolving` first for instant zero-network artwork in offline dead zones.
/// - Deduplicates concurrent in-flight network requests per `artworkHash`.
public actor NowPlayingArtworkCache {
    public static let defaultMaxMemoryEntries = 64

    private let cacheDirectoryURL: URL?
    private let maxMemoryEntries: Int
    private var memoryCache: [String: Data] = [:]
    private var memoryOrder: [String] = []
    private var inFlightTasks: [String: Task<Data?, Never>] = [:]

    public init(
        cacheDirectoryURL: URL? = NowPlayingArtworkCache.defaultCacheDirectory(),
        maxMemoryEntries: Int = NowPlayingArtworkCache.defaultMaxMemoryEntries
    ) {
        self.cacheDirectoryURL = cacheDirectoryURL
        self.maxMemoryEntries = max(4, maxMemoryEntries)
    }

    /// Strict 64-character lowercase/uppercase hex check matching `ArtworkHashSchema` in `@hum/domain`.
    public static func isValidArtworkHash(_ hash: String) -> Bool {
        guard hash.count == 64 else {
            return false
        }
        for scalar in hash.unicodeScalars {
            let isDigit = scalar.value >= 48 && scalar.value <= 57
            let isLowerHex = scalar.value >= 97 && scalar.value <= 102
            let isUpperHex = scalar.value >= 65 && scalar.value <= 70
            if !isDigit && !isLowerHex && !isUpperHex {
                return false
            }
        }
        return true
    }

    public static func defaultCacheDirectory() -> URL? {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return caches.appendingPathComponent("HumSquareArtwork", isDirectory: true)
    }

    /// Resolves square `512x512` artwork bytes from:
    /// 1. In-memory LRU cache
    /// 2. `OfflineMediaResolving` local `file://` URL (Ticket 070 seam)
    /// 3. Local app caches directory (`Caches/HumSquareArtwork/<hash>-square.jpg`)
    /// 4. Authenticated `GET /api/artwork/:hash?square=1` via `fetcher`
    public func squareArtworkData(
        forHash hash: String,
        fetcher: ArtworkDataFetching?,
        offlineResolver: OfflineMediaResolving? = nil
    ) async -> Data? {
        let normalizedHash = hash.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard Self.isValidArtworkHash(normalizedHash) else {
            return nil
        }

        if let cached = memoryCache[normalizedHash] {
            touchMemoryKey(normalizedHash)
            return cached
        }

        if let offlineURL = offlineResolver?.localArtworkURL(forHash: normalizedHash, square: true),
           offlineURL.isFileURL,
           let offlineData = try? Data(contentsOf: offlineURL),
           !offlineData.isEmpty
        {
            storeInMemory(offlineData, forKey: normalizedHash)
            return offlineData
        }

        if let diskURL = diskCacheURL(forNormalizedHash: normalizedHash),
           let diskData = try? Data(contentsOf: diskURL),
           !diskData.isEmpty
        {
            storeInMemory(diskData, forKey: normalizedHash)
            return diskData
        }

        guard let fetcher else {
            return nil
        }

        if let existingTask = inFlightTasks[normalizedHash] {
            return await existingTask.value
        }

        let downloadTask = Task<Data?, Never> {
            do {
                let data = try await fetcher.fetchArtworkData(forHash: normalizedHash, square: true)
                return data.isEmpty ? nil : data
            } catch {
                return nil
            }
        }
        inFlightTasks[normalizedHash] = downloadTask
        let downloaded = await downloadTask.value
        inFlightTasks.removeValue(forKey: normalizedHash)

        if let downloaded {
            storeInMemory(downloaded, forKey: normalizedHash)
            writeToDisk(downloaded, forNormalizedHash: normalizedHash)
        }
        return downloaded
    }

    public func clearMemoryCache() {
        memoryCache.removeAll()
        memoryOrder.removeAll()
    }

    /// Clears in-memory cache, cancels in-flight downloads, and removes the local disk artwork
    /// cache directory (e.g. on Sign Out or `401` session revocation).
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

    // MARK: - Private Helpers

    private func diskCacheURL(forNormalizedHash hash: String) -> URL? {
        guard let cacheDirectoryURL else {
            return nil
        }
        return cacheDirectoryURL.appendingPathComponent("\(hash)-square.jpg", isDirectory: false)
    }

    private func storeInMemory(_ data: Data, forKey key: String) {
        memoryCache[key] = data
        touchMemoryKey(key)
        while memoryOrder.count > maxMemoryEntries {
            let evicted = memoryOrder.removeFirst()
            memoryCache.removeValue(forKey: evicted)
        }
    }

    private func touchMemoryKey(_ key: String) {
        if let index = memoryOrder.firstIndex(of: key) {
            memoryOrder.remove(at: index)
        }
        memoryOrder.append(key)
    }

    private func writeToDisk(_ data: Data, forNormalizedHash hash: String) {
        guard let cacheDirectoryURL,
              let fileURL = diskCacheURL(forNormalizedHash: hash)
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
