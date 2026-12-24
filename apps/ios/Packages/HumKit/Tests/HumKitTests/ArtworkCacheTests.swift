#if canImport(CoreGraphics)
import CoreGraphics
#endif
import Foundation
#if canImport(ImageIO)
import ImageIO
#endif
import XCTest
@testable import HumKit

final class ArtworkCacheTests: XCTestCase {
    // MARK: - Helpers

    #if canImport(CoreGraphics) && canImport(ImageIO)
    private static func makeSamplePNGData(width: Int, height: Int) throws -> Data {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            throw NSError(domain: "ArtworkCacheTests", code: 1)
        }
        context.setFillColor(red: 0.24, green: 0.42, blue: 0.86, alpha: 1.0)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let cgImage = context.makeImage() else {
            throw NSError(domain: "ArtworkCacheTests", code: 2)
        }

        let mutableData = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(
            mutableData as CFMutableData,
            "public.png" as CFString,
            1,
            nil
        ) else {
            throw NSError(domain: "ArtworkCacheTests", code: 3)
        }
        CGImageDestinationAddImage(destination, cgImage, nil)
        guard CGImageDestinationFinalize(destination) else {
            throw NSError(domain: "ArtworkCacheTests", code: 4)
        }
        return mutableData as Data
    }
    #endif

    private actor CountingArtworkFetcher: ArtworkDataFetching, ArtistPortraitFetching, RemoteImageDataFetching {
        let artworkBytes: Data
        let portraitBytesByArtist: [String: Data]
        let delayNanoseconds: UInt64

        private(set) var artworkFetchCount = 0
        private(set) var portraitFetchCount = 0
        private(set) var remoteFetchCount = 0

        init(
            artworkBytes: Data,
            portraitBytesByArtist: [String: Data] = [:],
            delayNanoseconds: UInt64 = 0
        ) {
            self.artworkBytes = artworkBytes
            self.portraitBytesByArtist = portraitBytesByArtist
            self.delayNanoseconds = delayNanoseconds
        }

        func fetchArtworkData(forHash _: String, square _: Bool) async throws -> Data {
            artworkFetchCount += 1
            if delayNanoseconds > 0 {
                try? await Task.sleep(nanoseconds: delayNanoseconds)
            }
            return artworkBytes
        }

        func fetchArtistPortraitData(forArtist artist: String) async throws -> Data {
            portraitFetchCount += 1
            if delayNanoseconds > 0 {
                try? await Task.sleep(nanoseconds: delayNanoseconds)
            }
            if let data = portraitBytesByArtist[artist.lowercased()] {
                return data
            }
            throw HumAPIError.notFound(message: "Artist portrait not found")
        }

        func fetchImageData(from _: URL) async throws -> Data {
            remoteFetchCount += 1
            if delayNanoseconds > 0 {
                try? await Task.sleep(nanoseconds: delayNanoseconds)
            }
            return artworkBytes
        }
    }

    // MARK: - 1. ImageIO Downsampling

    #if canImport(CoreGraphics) && canImport(ImageIO)
    func testDownsampleImageScalesToDisplayPixelSizeAndComputesByteCost() throws {
        let largePNG = try Self.makeSamplePNGData(width: 600, height: 400)
        let decoded = try XCTUnwrap(ArtworkCache.downsampleImage(from: largePNG, maxPixelSize: 120))

        XCTAssertLessThanOrEqual(decoded.pixelWidth, 120)
        XCTAssertLessThanOrEqual(decoded.pixelHeight, 120)
        XCTAssertEqual(decoded.pixelWidth, 120)
        XCTAssertEqual(decoded.pixelHeight, 80)
        XCTAssertGreaterThan(decoded.byteCost, 0)

        // Corrupt/empty payloads fail cleanly without throwing or crashing.
        XCTAssertNil(ArtworkCache.downsampleImage(from: Data(), maxPixelSize: 120))
        XCTAssertNil(ArtworkCache.downsampleImage(from: Data("not-an-image".utf8), maxPixelSize: 120))
    }

    // MARK: - 2. Synchronous Memory-Hit Fast Path & Disk Persistence

    func testThumbnailMemoryHitFastPathAndDiskFallback() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumArtworkCacheThumb-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let pngData = try Self.makeSamplePNGData(width: 512, height: 512)
        let fetcher = CountingArtworkFetcher(artworkBytes: pngData)
        let cache = ArtworkCache(cacheDirectoryURL: tempDir)
        let hash = ContractFixtures.sampleArtworkHash

        // Cold miss: synchronous memory lookup returns nil.
        XCTAssertNil(cache.cachedThumbnail(forHash: hash, maxPixelSize: 144, square: true))

        // Invalid traversal hash is rejected before hitting fetcher.
        let rejected = await cache.thumbnail(forHash: "../escape", maxPixelSize: 144, fetcher: fetcher)
        XCTAssertNil(rejected)
        let fetchesAfterReject = await fetcher.artworkFetchCount
        XCTAssertEqual(fetchesAfterReject, 0)

        // Initial load fetches once, writes disk, downsamples off-main-thread, and populates NSCache.
        let loadedOpt = await cache.thumbnail(forHash: hash, maxPixelSize: 144, fetcher: fetcher, square: true)
        let loaded = try XCTUnwrap(loadedOpt)
        XCTAssertEqual(loaded.pixelWidth, 144)
        XCTAssertEqual(loaded.pixelHeight, 144)
        let fetchesAfterFirst = await fetcher.artworkFetchCount
        XCTAssertEqual(fetchesAfterFirst, 1)

        // Synchronous nonisolated memory-hit fast path succeeds immediately without awaiting actor.
        let syncHit = try XCTUnwrap(cache.cachedThumbnail(forHash: hash, maxPixelSize: 144, square: true))
        XCTAssertEqual(syncHit.pixelWidth, 144)
        XCTAssertEqual(syncHit.pixelHeight, 144)

        // Subsequent async call hits NSCache with zero network traffic.
        let secondOpt = await cache.thumbnail(forHash: hash, maxPixelSize: 144, fetcher: fetcher, square: true)
        let second = try XCTUnwrap(secondOpt)
        XCTAssertEqual(second.pixelWidth, 144)
        let fetchesAfterSecond = await fetcher.artworkFetchCount
        XCTAssertEqual(fetchesAfterSecond, 1)

        // Clearing memory clears synchronous NSCache hit, but reloads from disk with zero network fetches.
        await cache.clearMemoryCache()
        XCTAssertNil(cache.cachedThumbnail(forHash: hash, maxPixelSize: 144, square: true))

        let diskReloadedOpt = await cache.thumbnail(forHash: hash, maxPixelSize: 144, fetcher: fetcher, square: true)
        let diskReloaded = try XCTUnwrap(diskReloadedOpt)
        XCTAssertEqual(diskReloaded.pixelWidth, 144)
        let fetchesAfterDiskReload = await fetcher.artworkFetchCount
        XCTAssertEqual(fetchesAfterDiskReload, 1)
    }

    // MARK: - 3. In-Flight Task Deduplication

    func testInFlightDeduplicationCoalescesConcurrentThumbnailRequests() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumArtworkCacheDedup-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let pngData = try Self.makeSamplePNGData(width: 512, height: 512)
        let fetcher = CountingArtworkFetcher(
            artworkBytes: pngData,
            delayNanoseconds: 60_000_000 // 60ms simulated latency
        )
        let cache = ArtworkCache(cacheDirectoryURL: tempDir)
        let hash = String(repeating: "b", count: 64)

        // Fire 10 concurrent thumbnail loads for the same hash (same size + a second size).
        let results: [DecodedArtworkImage?] = await withTaskGroup(of: DecodedArtworkImage?.self) { group in
            for i in 0 ..< 10 {
                let targetSize = i < 7 ? 138 : 288
                group.addTask {
                    await cache.thumbnail(
                        forHash: hash,
                        maxPixelSize: targetSize,
                        fetcher: fetcher,
                        square: true
                    )
                }
            }
            var collected: [DecodedArtworkImage?] = []
            for await image in group {
                collected.append(image)
            }
            return collected
        }

        XCTAssertEqual(results.count, 10)
        XCTAssertTrue(results.allSatisfy { $0 != nil })

        // Despite 10 concurrent callers across two sizes, only ONE network fetch must occur.
        let totalFetches = await fetcher.artworkFetchCount
        XCTAssertEqual(totalFetches, 1)

        // Both sizes are now resident in the synchronous NSCache fast path.
        XCTAssertEqual(cache.cachedThumbnail(forHash: hash, maxPixelSize: 138)?.pixelWidth, 138)
        XCTAssertEqual(cache.cachedThumbnail(forHash: hash, maxPixelSize: 288)?.pixelWidth, 288)
    }

    // MARK: - 4. Artist Portrait Caching, Deduplication & 404 Negative Cache

    func testArtistPortraitDownsamplingDeduplicationAndMissingCache() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumArtistPortraitCache-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let portraitPNG = try Self.makeSamplePNGData(width: 640, height: 640)
        let fetcher = CountingArtworkFetcher(
            artworkBytes: portraitPNG,
            portraitBytesByArtist: ["blink-182": portraitPNG],
            delayNanoseconds: 40_000_000
        )
        let cache = ArtworkCache(cacheDirectoryURL: tempDir)

        // Concurrent requests for the same artist portrait coalesce into a single fetch.
        let portraits: [DecodedArtworkImage?] = await withTaskGroup(of: DecodedArtworkImage?.self) { group in
            for _ in 0 ..< 5 {
                group.addTask {
                    await cache.artistPortrait(forArtist: "blink-182", maxPixelSize: 156, fetcher: fetcher)
                }
            }
            var items: [DecodedArtworkImage?] = []
            for await item in group {
                items.append(item)
            }
            return items
        }

        XCTAssertEqual(portraits.compactMap { $0 }.count, 5)
        XCTAssertEqual(cache.cachedArtistPortrait(forArtist: "blink-182", maxPixelSize: 156)?.pixelWidth, 156)
        let fetchesForExisting = await fetcher.portraitFetchCount
        XCTAssertEqual(fetchesForExisting, 1)

        // Missing artist portrait (404) is negative-cached so scrolling doesn't spam 404 requests.
        let missingFirst = await cache.artistPortrait(forArtist: "Unknown Band", maxPixelSize: 156, fetcher: fetcher)
        XCTAssertNil(missingFirst)
        XCTAssertTrue(cache.isArtistPortraitKnownMissing(forArtist: "Unknown Band"))

        let missingSecond = await cache.artistPortrait(forArtist: "Unknown Band", maxPixelSize: 156, fetcher: fetcher)
        XCTAssertNil(missingSecond)
        let fetchesAfterNegativeCache = await fetcher.portraitFetchCount
        XCTAssertEqual(fetchesAfterNegativeCache, 2) // 1 for blink-182 + 1 for Unknown Band

        // Clearing missing portrait cache allows re-checking on pull-to-refresh.
        await cache.clearMissingArtistPortraits()
        XCTAssertFalse(cache.isArtistPortraitKnownMissing(forArtist: "Unknown Band"))
    }

    // MARK: - 5. ClearAll Sign-Out Non-Resurrection Guard

    func testClearAllDuringInFlightFetchDoesNotResurrectMemoryOrDiskCache() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("HumArtworkCacheClearRace-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let pngData = try Self.makeSamplePNGData(width: 256, height: 256)
        let fetcher = CountingArtworkFetcher(
            artworkBytes: pngData,
            delayNanoseconds: 80_000_000
        )
        let cache = ArtworkCache(cacheDirectoryURL: tempDir)
        let hash = String(repeating: "c", count: 64)

        let fetchTask = Task {
            await cache.thumbnail(forHash: hash, maxPixelSize: 128, fetcher: fetcher, square: true)
        }

        try? await Task.sleep(nanoseconds: 20_000_000)
        await cache.clearAll()

        let result = await fetchTask.value
        XCTAssertNil(result)
        XCTAssertNil(cache.cachedThumbnail(forHash: hash, maxPixelSize: 128, square: true))
        let countAfterClear = await cache.memoryEntryCount()
        XCTAssertEqual(countAfterClear, 0)
        XCTAssertFalse(FileManager.default.fileExists(atPath: tempDir.path))
    }

    // MARK: - 6. Same-Origin Security Check for Authenticated Remote Image Fetch

    func testClientRefusesCrossOriginAuthenticatedImageFetch() async throws {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let client = HumAPIClient(baseURL: baseURL, bearerToken: "secret-bearer-token")
        let foreignURL = try XCTUnwrap(URL(string: "https://evil.example.com/api/artists/test/portrait"))

        do {
            _ = try await client.fetchImageData(from: foreignURL)
            XCTFail("Expected cross-origin authenticated image fetch to be refused")
        } catch let apiError as HumAPIError {
            guard case .invalidServerURL = apiError else {
                return XCTFail("Expected invalidServerURL, got \(apiError)")
            }
        }
    }
    #endif
}
