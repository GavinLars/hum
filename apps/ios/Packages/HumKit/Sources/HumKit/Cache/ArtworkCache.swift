#if canImport(CoreGraphics)
import CoreGraphics
#endif
import CryptoKit
import Foundation
#if canImport(ImageIO)
import ImageIO
#endif

/// Narrow authenticated image fetcher seam for `ArtistMedia` portraits
/// (`GET /api/artists/:name/portrait`), conformed to by `HumAPIClient`.
public protocol ArtistPortraitFetching: Sendable {
    func fetchArtistPortraitData(forArtist artist: String) async throws -> Data
}

/// Narrow authenticated image fetcher seam for same-origin `hum` server image URLs,
/// conformed to by `HumAPIClient`.
public protocol RemoteImageDataFetching: Sendable {
    func fetchImageData(from url: URL) async throws -> Data
}

extension HumAPIClient: ArtistPortraitFetching {}
extension HumAPIClient: RemoteImageDataFetching {}

#if canImport(CoreGraphics)
/// Immutable, pre-decoded downsampled `CGImage` entry stored in `ArtworkCache`'s bounded `NSCache`.
/// `CGImage` is immutable by CoreGraphics contract, allowing zero-copy synchronous reads from
/// `@MainActor` SwiftUI views while decoding happens strictly off the main thread.
public final class DecodedArtworkImage: @unchecked Sendable {
    public let cgImage: CGImage
    public let pixelWidth: Int
    public let pixelHeight: Int
    public let byteCost: Int

    public init(cgImage: CGImage) {
        self.cgImage = cgImage
        self.pixelWidth = cgImage.width
        self.pixelHeight = cgImage.height
        let bytesPerRow = cgImage.bytesPerRow > 0 ? cgImage.bytesPerRow : max(1, cgImage.width * 4)
        self.byteCost = max(1, bytesPerRow * max(1, cgImage.height))
    }
}

/// Thread-safe bounded `NSCache` box enabling instant synchronous memory-hit lookups from
/// `@MainActor` views without awaiting actor hops.
private final class ThumbnailNSCacheBox: @unchecked Sendable {
    private let cache = NSCache<NSString, DecodedArtworkImage>()

    init(countLimit: Int, totalCostLimit: Int) {
        cache.countLimit = max(8, countLimit)
        cache.totalCostLimit = max(1024 * 1024, totalCostLimit)
    }

    func object(forKey key: String) -> DecodedArtworkImage? {
        cache.object(forKey: key as NSString)
    }

    func setObject(_ image: DecodedArtworkImage, forKey key: String) {
        cache.setObject(image, forKey: key as NSString, cost: image.byteCost)
    }

    func removeAll() {
        cache.removeAllObjects()
    }
}
#endif

/// Thread-safe lock-protected set tracking artist portrait 404 misses for the current session
/// so scrolling artist lists skips redundant network requests and renders album-art fallback immediately.
private final class LockedStringSet: @unchecked Sendable {
    private let lock = NSLock()
    private var values = Set<String>()

    func contains(_ value: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return values.contains(value)
    }

    func insert(_ value: String) {
        lock.lock()
        values.insert(value)
        lock.unlock()
    }

    func remove(_ value: String) {
        lock.lock()
        values.remove(value)
        lock.unlock()
    }

    func removeAll() {
        lock.lock()
        values.removeAll()
        lock.unlock()
    }
}

/// High-performance disk- and memory-backed cache for `Artwork` covers, `ArtistMedia` portraits,
/// and authenticated same-origin remote images across scrolling library lists, carousels, and
/// the floating Mini-Player.
/// - Validates `Artwork` hashes strictly (`[0-9a-f]{64}`) and SHA-256 hashes artist/URL keys before
///   touching disk so path traversal is impossible.
/// - Downsamples encoded bytes directly to display pixel size off the main thread via ImageIO
///   (`CGImageSourceCreateThumbnailAtIndex`) with `kCGImageSourceShouldCacheImmediately: true`.
/// - Stores pre-decoded thumbnails in a bounded `NSCache` (count + byte-cost limits) with
///   `nonisolated` synchronous memory-hit lookups for instant frame-0 SwiftUI rendering.
/// - Deduplicates concurrent in-flight network fetches AND concurrent thumbnail downsampling tasks.
public actor ArtworkCache {
    public static let defaultMaxMemoryEntries = 200
    public static let defaultMaxMemoryBytes = 32 * 1024 * 1024 // 32 MB
    public static let defaultMaxThumbnailEntries = 320
    public static let defaultMaxThumbnailBytes = 48 * 1024 * 1024 // 48 MB

    private let cacheDirectoryURL: URL?
    private let maxMemoryEntries: Int
    private let maxMemoryBytes: Int
    private var memoryCache: [String: Data] = [:]
    private var memoryOrder: [String] = []
    private var currentMemoryBytes = 0
    private var clearGeneration: UInt64 = 0
    private var inFlightTasks: [String: Task<Data?, Never>] = [:]
    private var inFlightArtistDataTasks: [String: Task<Data?, Never>] = [:]
    private var inFlightRemoteDataTasks: [String: Task<Data?, Never>] = [:]
    private var defaultOfflineResolver: OfflineMediaResolving?

    #if canImport(CoreGraphics)
    private nonisolated let thumbnailCache: ThumbnailNSCacheBox
    private var inFlightThumbnails: [String: Task<DecodedArtworkImage?, Never>] = [:]
    #endif
    private nonisolated let missingArtistPortraits = LockedStringSet()

    public init(
        cacheDirectoryURL: URL? = NowPlayingArtworkCache.defaultCacheDirectory(),
        maxMemoryEntries: Int = ArtworkCache.defaultMaxMemoryEntries,
        maxMemoryBytes: Int = ArtworkCache.defaultMaxMemoryBytes,
        maxThumbnailEntries: Int = ArtworkCache.defaultMaxThumbnailEntries,
        maxThumbnailBytes: Int = ArtworkCache.defaultMaxThumbnailBytes,
        offlineResolver: OfflineMediaResolving? = nil
    ) {
        self.cacheDirectoryURL = cacheDirectoryURL
        self.maxMemoryEntries = max(8, maxMemoryEntries)
        self.maxMemoryBytes = max(1024 * 1024, maxMemoryBytes)
        self.defaultOfflineResolver = offlineResolver
        #if canImport(CoreGraphics)
        self.thumbnailCache = ThumbnailNSCacheBox(
            countLimit: maxThumbnailEntries,
            totalCostLimit: maxThumbnailBytes
        )
        #endif
    }

    public func setOfflineResolver(_ resolver: OfflineMediaResolving?) {
        self.defaultOfflineResolver = resolver
    }

    // MARK: - ImageIO Downsampling (Off-Main-Thread Safe)

    #if canImport(CoreGraphics) && canImport(ImageIO)
    /// Decodes and downsamples encoded image bytes directly to `maxPixelSize` using ImageIO
    /// (`CGImageSourceCreateThumbnailAtIndex`) without decoding the full-resolution image first.
    /// Safe to invoke from any background thread.
    public nonisolated static func downsampleImage(
        from data: Data,
        maxPixelSize: Int
    ) -> DecodedArtworkImage? {
        guard !data.isEmpty else {
            return nil
        }
        let clampedPixels = clampPixelSize(maxPixelSize)
        let sourceOptions: [CFString: Any] = [
            kCGImageSourceShouldCache: false,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
            return nil
        }
        let thumbnailOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: clampedPixels,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(
            source,
            0,
            thumbnailOptions as CFDictionary
        ) else {
            return nil
        }
        return DecodedArtworkImage(cgImage: cgImage)
    }
    #endif

    // MARK: - Synchronous Memory-Hit Fast Path (Zero Async Hop)

    #if canImport(CoreGraphics)
    /// Synchronously returns a pre-decoded, downsampled `Artwork` thumbnail if already resident
    /// in the bounded `NSCache`. Callable directly on `@MainActor` inside SwiftUI `body`.
    public nonisolated func cachedThumbnail(
        forHash hash: String,
        maxPixelSize: Int,
        square: Bool = true
    ) -> DecodedArtworkImage? {
        let normalizedHash = Self.normalizeHash(hash)
        guard NowPlayingArtworkCache.isValidArtworkHash(normalizedHash) else {
            return nil
        }
        let key = Self.artworkThumbnailKey(
            normalizedHash: normalizedHash,
            square: square,
            maxPixelSize: maxPixelSize
        )
        return thumbnailCache.object(forKey: key)
    }

    /// Synchronously returns a pre-decoded, downsampled `ArtistMedia` portrait if already resident
    /// in the bounded `NSCache`.
    public nonisolated func cachedArtistPortrait(
        forArtist artist: String,
        maxPixelSize: Int
    ) -> DecodedArtworkImage? {
        guard let normalizedArtist = Self.normalizeArtistKey(artist) else {
            return nil
        }
        let key = Self.artistPortraitThumbnailKey(
            normalizedArtist: normalizedArtist,
            maxPixelSize: maxPixelSize
        )
        return thumbnailCache.object(forKey: key)
    }

    /// Synchronously checks whether an artist portrait already returned HTTP `404` in this session
    /// so views can show cached album-art fallback immediately on frame 0 without flashing.
    public nonisolated func isArtistPortraitKnownMissing(forArtist artist: String) -> Bool {
        guard let normalizedArtist = Self.normalizeArtistKey(artist) else {
            return false
        }
        return missingArtistPortraits.contains(normalizedArtist)
    }

    /// Synchronously returns a pre-decoded, downsampled remote image thumbnail if already resident
    /// in the bounded `NSCache`.
    public nonisolated func cachedRemoteThumbnail(
        forURL url: URL,
        maxPixelSize: Int
    ) -> DecodedArtworkImage? {
        let key = Self.remoteThumbnailKey(url: url, maxPixelSize: maxPixelSize)
        return thumbnailCache.object(forKey: key)
    }
    #endif

    // MARK: - Async Downsampled Thumbnail Loaders (Off-Main-Thread + Deduplicated)

    #if canImport(CoreGraphics) && canImport(ImageIO)
    /// Loads and downsamples an `Artwork` image to `maxPixelSize` pixels off the main thread.
    /// Resolves `NSCache` -> deduplicated in-flight task -> memory/OfflineStore/disk/network -> ImageIO downsample.
    public func thumbnail(
        forHash hash: String,
        maxPixelSize: Int,
        fetcher: ArtworkDataFetching?,
        offlineResolver: OfflineMediaResolving? = nil,
        square: Bool = true
    ) async -> DecodedArtworkImage? {
        let normalizedHash = Self.normalizeHash(hash)
        guard NowPlayingArtworkCache.isValidArtworkHash(normalizedHash) else {
            return nil
        }
        let clampedPixels = Self.clampPixelSize(maxPixelSize)
        let thumbKey = Self.artworkThumbnailKey(
            normalizedHash: normalizedHash,
            square: square,
            maxPixelSize: clampedPixels
        )

        if let hit = thumbnailCache.object(forKey: thumbKey) {
            return hit
        }

        if let existingTask = inFlightThumbnails[thumbKey] {
            return await existingTask.value
        }

        let task = Task<DecodedArtworkImage?, Never> { [self] in
            guard let rawData = await self.artworkData(
                forHash: normalizedHash,
                fetcher: fetcher,
                offlineResolver: offlineResolver,
                square: square
            ) else {
                return nil
            }
            guard !Task.isCancelled else { return nil }
            let decoded = await Task.detached(priority: .userInitiated) {
                Self.downsampleImage(from: rawData, maxPixelSize: clampedPixels)
            }.value
            guard !Task.isCancelled else { return nil }
            return decoded
        }

        let generation = clearGeneration
        inFlightThumbnails[thumbKey] = task
        let decoded = await task.value
        if clearGeneration == generation {
            inFlightThumbnails.removeValue(forKey: thumbKey)
            if let decoded {
                thumbnailCache.setObject(decoded, forKey: thumbKey)
            }
            return decoded
        }
        return nil
    }

    /// Loads and downsamples a real `ArtistMedia` portrait (`GET /api/artists/:name/portrait`)
    /// to `maxPixelSize` pixels off the main thread, persisting bytes safely to disk and deduplicating
    /// concurrent requests.
    public func artistPortrait(
        forArtist artist: String,
        maxPixelSize: Int,
        fetcher: ArtistPortraitFetching?
    ) async -> DecodedArtworkImage? {
        let trimmed = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let normalizedArtist = Self.normalizeArtistKey(trimmed) else {
            return nil
        }
        let clampedPixels = Self.clampPixelSize(maxPixelSize)
        let thumbKey = Self.artistPortraitThumbnailKey(
            normalizedArtist: normalizedArtist,
            maxPixelSize: clampedPixels
        )

        if let hit = thumbnailCache.object(forKey: thumbKey) {
            return hit
        }

        if missingArtistPortraits.contains(normalizedArtist) {
            return nil
        }

        if let existingTask = inFlightThumbnails[thumbKey] {
            return await existingTask.value
        }

        let task = Task<DecodedArtworkImage?, Never> { [self] in
            guard let rawData = await self.artistPortraitData(
                trimmedArtist: trimmed,
                normalizedArtist: normalizedArtist,
                fetcher: fetcher
            ) else {
                return nil
            }
            guard !Task.isCancelled else { return nil }
            let decoded = await Task.detached(priority: .userInitiated) {
                Self.downsampleImage(from: rawData, maxPixelSize: clampedPixels)
            }.value
            guard !Task.isCancelled else { return nil }
            return decoded
        }

        let generation = clearGeneration
        inFlightThumbnails[thumbKey] = task
        let decoded = await task.value
        if clearGeneration == generation {
            inFlightThumbnails.removeValue(forKey: thumbKey)
            if let decoded {
                thumbnailCache.setObject(decoded, forKey: thumbKey)
            }
            return decoded
        }
        return nil
    }

    /// Loads and downsamples an authenticated remote image URL to `maxPixelSize` pixels off the main thread.
    public func remoteThumbnail(
        forURL url: URL,
        maxPixelSize: Int,
        fetcher: RemoteImageDataFetching?
    ) async -> DecodedArtworkImage? {
        let clampedPixels = Self.clampPixelSize(maxPixelSize)
        let thumbKey = Self.remoteThumbnailKey(url: url, maxPixelSize: clampedPixels)

        if let hit = thumbnailCache.object(forKey: thumbKey) {
            return hit
        }

        if let existingTask = inFlightThumbnails[thumbKey] {
            return await existingTask.value
        }

        let task = Task<DecodedArtworkImage?, Never> { [self] in
            guard let rawData = await self.remoteImageData(forURL: url, fetcher: fetcher) else {
                return nil
            }
            guard !Task.isCancelled else { return nil }
            let decoded = await Task.detached(priority: .userInitiated) {
                Self.downsampleImage(from: rawData, maxPixelSize: clampedPixels)
            }.value
            guard !Task.isCancelled else { return nil }
            return decoded
        }

        let generation = clearGeneration
        inFlightThumbnails[thumbKey] = task
        let decoded = await task.value
        if clearGeneration == generation {
            inFlightThumbnails.removeValue(forKey: thumbKey)
            if let decoded {
                thumbnailCache.setObject(decoded, forKey: thumbKey)
            }
            return decoded
        }
        return nil
    }
    #endif

    // MARK: - Raw Encoded Bytes Cache (Backwards-Compatible Public API)

    /// Returns cached artwork bytes from memory if already loaded.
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
        let generation = clearGeneration
        inFlightTasks[key] = downloadTask
        let downloaded = await downloadTask.value
        if clearGeneration == generation {
            inFlightTasks.removeValue(forKey: key)
            if let downloaded {
                storeInMemory(downloaded, forKey: key)
                writeToDisk(downloaded, to: diskCacheURL(forNormalizedHash: normalizedHash, square: square))
            }
            return downloaded
        }
        return nil
    }

    // MARK: - Cache Invalidation & Diagnostics

    /// Clears the in-memory missing-portrait negative cache (e.g. on pull-to-refresh after artist enrichment).
    public func clearMissingArtistPortraits(forArtist artist: String? = nil) {
        if let artist, let normalized = Self.normalizeArtistKey(artist) {
            missingArtistPortraits.remove(normalized)
        } else {
            missingArtistPortraits.removeAll()
        }
    }

    /// Clears all in-memory caches (encoded LRU + downsampled `NSCache` thumbnails + negative portrait misses).
    public func clearMemoryCache() {
        clearGeneration &+= 1
        memoryCache.removeAll()
        memoryOrder.removeAll()
        currentMemoryBytes = 0
        #if canImport(CoreGraphics)
        thumbnailCache.removeAll()
        #endif
        missingArtistPortraits.removeAll()
    }

    /// Clears in-memory caches, cancels in-flight downloads/decodes, and wipes the local disk cache
    /// (e.g. on Sign Out or `401` session revocation).
    public func clearAll() {
        for task in inFlightTasks.values {
            task.cancel()
        }
        inFlightTasks.removeAll()
        for task in inFlightArtistDataTasks.values {
            task.cancel()
        }
        inFlightArtistDataTasks.removeAll()
        for task in inFlightRemoteDataTasks.values {
            task.cancel()
        }
        inFlightRemoteDataTasks.removeAll()
        #if canImport(CoreGraphics)
        for task in inFlightThumbnails.values {
            task.cancel()
        }
        inFlightThumbnails.removeAll()
        #endif
        clearMemoryCache()
        if let cacheDirectoryURL, FileManager.default.fileExists(atPath: cacheDirectoryURL.path) {
            try? FileManager.default.removeItem(at: cacheDirectoryURL)
        }
    }

    public func memoryEntryCount() -> Int {
        memoryCache.count
    }

    // MARK: - Private Artist Portrait & Remote Data Helpers

    private func artistPortraitData(
        trimmedArtist: String,
        normalizedArtist: String,
        fetcher: ArtistPortraitFetching?
    ) async -> Data? {
        let digest = Self.sha256Hex(normalizedArtist)
        let memKey = "portrait-\(digest)"

        if let cached = memoryCache[memKey] {
            touchMemoryKey(memKey)
            return cached
        }

        let diskURL = artistPortraitDiskCacheURL(forDigest: digest)
        if let diskURL,
           let diskData = try? Data(contentsOf: diskURL),
           !diskData.isEmpty
        {
            storeInMemory(diskData, forKey: memKey)
            return diskData
        }

        guard let fetcher else {
            return nil
        }

        if let existingTask = inFlightArtistDataTasks[normalizedArtist] {
            return await existingTask.value
        }

        let missingSet = missingArtistPortraits
        let downloadTask = Task<Data?, Never> {
            do {
                let data = try await fetcher.fetchArtistPortraitData(forArtist: trimmedArtist)
                return data.isEmpty ? nil : data
            } catch let apiError as HumAPIError {
                if case .notFound = apiError {
                    missingSet.insert(normalizedArtist)
                }
                return nil
            } catch {
                return nil
            }
        }
        let generation = clearGeneration
        inFlightArtistDataTasks[normalizedArtist] = downloadTask
        let downloaded = await downloadTask.value
        if clearGeneration == generation {
            inFlightArtistDataTasks.removeValue(forKey: normalizedArtist)
            if let downloaded {
                missingArtistPortraits.remove(normalizedArtist)
                storeInMemory(downloaded, forKey: memKey)
                writeToDisk(downloaded, to: diskURL)
            }
            return downloaded
        }
        return nil
    }

    private func remoteImageData(
        forURL url: URL,
        fetcher: RemoteImageDataFetching?
    ) async -> Data? {
        let digest = Self.sha256Hex(url.absoluteString)
        let memKey = "remote-\(digest)"

        if let cached = memoryCache[memKey] {
            touchMemoryKey(memKey)
            return cached
        }

        let diskURL = remoteDiskCacheURL(forDigest: digest)
        if let diskURL,
           let diskData = try? Data(contentsOf: diskURL),
           !diskData.isEmpty
        {
            storeInMemory(diskData, forKey: memKey)
            return diskData
        }

        guard let fetcher else {
            return nil
        }

        if let existingTask = inFlightRemoteDataTasks[digest] {
            return await existingTask.value
        }

        let downloadTask = Task<Data?, Never> {
            do {
                let data = try await fetcher.fetchImageData(from: url)
                return data.isEmpty ? nil : data
            } catch {
                return nil
            }
        }
        let generation = clearGeneration
        inFlightRemoteDataTasks[digest] = downloadTask
        let downloaded = await downloadTask.value
        if clearGeneration == generation {
            inFlightRemoteDataTasks.removeValue(forKey: digest)
            if let downloaded {
                storeInMemory(downloaded, forKey: memKey)
                writeToDisk(downloaded, to: diskURL)
            }
            return downloaded
        }
        return nil
    }

    // MARK: - Private Key & Storage Helpers

    private nonisolated static func normalizeHash(_ hash: String) -> String {
        hash.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private nonisolated static func normalizeArtistKey(_ artist: String) -> String? {
        let normalized = artist.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return normalized.isEmpty ? nil : normalized
    }

    private nonisolated static func clampPixelSize(_ pixelSize: Int) -> Int {
        max(16, min(4096, pixelSize))
    }

    private nonisolated static func cacheKey(forNormalizedHash hash: String, square: Bool) -> String {
        square ? "\(hash)-square" : "\(hash)-orig"
    }

    private nonisolated static func artworkThumbnailKey(
        normalizedHash: String,
        square: Bool,
        maxPixelSize: Int
    ) -> String {
        "art:\(normalizedHash):\(square ? "sq" : "orig"):\(clampPixelSize(maxPixelSize))"
    }

    private nonisolated static func artistPortraitThumbnailKey(
        normalizedArtist: String,
        maxPixelSize: Int
    ) -> String {
        "portrait:\(sha256Hex(normalizedArtist)):\(clampPixelSize(maxPixelSize))"
    }

    private nonisolated static func remoteThumbnailKey(url: URL, maxPixelSize: Int) -> String {
        "remote:\(sha256Hex(url.absoluteString)):\(clampPixelSize(maxPixelSize))"
    }

    private nonisolated static func sha256Hex(_ input: String) -> String {
        let digest = SHA256.hash(data: Data(input.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private func diskCacheURL(forNormalizedHash hash: String, square: Bool) -> URL? {
        guard let cacheDirectoryURL else {
            return nil
        }
        let suffix = square ? "square" : "orig"
        return cacheDirectoryURL.appendingPathComponent("\(hash)-\(suffix).jpg", isDirectory: false)
    }

    private func artistPortraitDiskCacheURL(forDigest digest: String) -> URL? {
        guard let cacheDirectoryURL else {
            return nil
        }
        return cacheDirectoryURL.appendingPathComponent("portrait-\(digest).img", isDirectory: false)
    }

    private func remoteDiskCacheURL(forDigest digest: String) -> URL? {
        guard let cacheDirectoryURL else {
            return nil
        }
        return cacheDirectoryURL.appendingPathComponent("remote-\(digest).img", isDirectory: false)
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

    private func writeToDisk(_ data: Data, to fileURL: URL?) {
        guard let cacheDirectoryURL, let fileURL else {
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
