#if canImport(CoreGraphics)
import CoreGraphics
#endif
import Foundation
import XCTest
@testable import HumKit

final class HeroFocalFramingTests: XCTestCase {
    #if canImport(CoreGraphics)
    // MARK: - Helpers

    private static func makeSampleCGImage(width: Int = 128, height: Int = 128) throws -> CGImage {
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
            throw NSError(domain: "HeroFocalFramingTests", code: 1)
        }
        context.setFillColor(red: 0.14, green: 0.18, blue: 0.28, alpha: 1.0)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let image = context.makeImage() else {
            throw NSError(domain: "HeroFocalFramingTests", code: 2)
        }
        return image
    }

    private final class AtomicCounter: @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        private var ranOffMainThreadFlags: [Bool] = []

        func record(isMainThread: Bool) {
            lock.lock()
            count += 1
            ranOffMainThreadFlags.append(!isMainThread)
            lock.unlock()
        }

        var value: Int {
            lock.lock()
            defer { lock.unlock() }
            return count
        }

        var allRanOffMainThread: Bool {
            lock.lock()
            defer { lock.unlock() }
            return !ranOffMainThreadFlags.isEmpty && ranOffMainThreadFlags.allSatisfy { $0 }
        }
    }

    // MARK: - 1. Pure Framing Math: Tightly Cropped Top-of-Frame Portrait

    func testTightTopCroppedSquarePortraitShiftsDownwardWithTopSafeFeather() {
        // 1:1 Deezer-style 1000x1000 portrait where the artist's face sits very close to the top edge.
        let imageSize = CGSize(width: 1000, height: 1000)
        let heroSize = CGSize(width: 393, height: 490)
        let topSafeInset: CGFloat = 104
        let face = NormalizedFaceBox(minX: 0.30, minY: 0.06, width: 0.36, height: 0.28)

        let framing = HeroFocalPointDetector.computeFraming(
            imageSize: imageSize,
            heroSize: heroSize,
            topSafeInset: topSafeInset,
            faces: [face]
        )

        XCTAssertTrue(framing.hasDetectedFace)
        XCTAssertEqual(framing.verticalAnchor, 0.0, accuracy: 0.0001)
        XCTAssertTrue(framing.needsTopSafeFeather)
        XCTAssertGreaterThan(framing.safeTopOffsetRatio, 0.15)
        XCTAssertLessThanOrEqual(framing.safeTopOffsetRatio, HeroFocalFraming.maxSafeTopOffsetRatio)

        // Verify forehead (with 18% headroom) lands strictly at or below topSafeInset once shifted.
        let renderedHeight = imageSize.height * max(heroSize.width / imageSize.width, heroSize.height / imageSize.height)
        let foreheadMinY = max(0, face.minY - face.height * HeroFocalFraming.defaultForeheadHeadroomRatio)
        let shiftedForeheadY = foreheadMinY * renderedHeight + framing.safeTopOffsetRatio * heroSize.height
        XCTAssertGreaterThanOrEqual(shiftedForeheadY, topSafeInset - 0.5)
    }

    // MARK: - 2. Pure Framing Math: Center-Framed Tall Portrait

    func testCenterFramedTallPortraitAlignsInSweetSpotWithoutTopFeather() {
        let imageSize = CGSize(width: 800, height: 1400)
        let heroSize = CGSize(width: 393, height: 490)
        let topSafeInset: CGFloat = 104
        let face = NormalizedFaceBox(minX: 0.32, minY: 0.36, width: 0.30, height: 0.20)

        let framing = HeroFocalPointDetector.computeFraming(
            imageSize: imageSize,
            heroSize: heroSize,
            topSafeInset: topSafeInset,
            faces: [face]
        )

        XCTAssertTrue(framing.hasDetectedFace)
        XCTAssertFalse(framing.needsTopSafeFeather)
        XCTAssertEqual(framing.safeTopOffsetRatio, 0.0, accuracy: 0.0001)
        XCTAssertGreaterThan(framing.verticalAnchor, 0.35)
        XCTAssertLessThan(framing.verticalAnchor, 0.70)

        // Verify forehead clears Dynamic Island and face center sits above bottom title cluster (~335pt).
        let fillScale = max(heroSize.width / imageSize.width, heroSize.height / imageSize.height)
        let renderedHeight = imageSize.height * fillScale
        let overflow = max(0, renderedHeight - heroSize.height)
        let foreheadMinY = max(0, face.minY - face.height * HeroFocalFraming.defaultForeheadHeadroomRatio)
        let foreheadY = foreheadMinY * renderedHeight - framing.verticalAnchor * overflow
        let faceBottomY = face.maxY * renderedHeight - framing.verticalAnchor * overflow

        XCTAssertGreaterThanOrEqual(foreheadY, topSafeInset - 0.5)
        XCTAssertLessThan(faceBottomY, heroSize.height - 120)
    }

    // MARK: - 3. Pure Framing Math: No-Face Fallback & Degenerate Guards

    func testNoFaceFallbackReturnsUpperThirdAnchor() {
        let framing = HeroFocalPointDetector.computeFraming(
            imageSize: CGSize(width: 1200, height: 1200),
            heroSize: CGSize(width: 393, height: 490),
            topSafeInset: 104,
            faces: []
        )

        XCTAssertEqual(framing.verticalAnchor, HeroFocalFraming.defaultNoFaceVerticalAnchor, accuracy: 0.0001)
        XCTAssertEqual(framing.verticalAnchor, 0.24, accuracy: 0.0001)
        XCTAssertFalse(framing.needsTopSafeFeather)
        XCTAssertEqual(framing.safeTopOffsetRatio, 0.0, accuracy: 0.0001)
        XCTAssertFalse(framing.hasDetectedFace)
    }

    func testZeroDimensionsFallBackCleanlyWithoutNaN() {
        let face = NormalizedFaceBox(minX: 0.3, minY: 0.2, width: 0.25, height: 0.25)
        let zeroImage = HeroFocalPointDetector.computeFraming(
            imageSize: .zero,
            heroSize: CGSize(width: 393, height: 490),
            faces: [face]
        )
        let zeroHero = HeroFocalPointDetector.computeFraming(
            imageSize: CGSize(width: 1000, height: 1000),
            heroSize: .zero,
            faces: [face]
        )

        XCTAssertEqual(zeroImage, .noFaceFallback)
        XCTAssertEqual(zeroHero, .noFaceFallback)
    }

    // MARK: - 4. Vision Coordinate Conversion & Multi-Face Prominence Filtering

    func testVisionBottomLeftBoundingBoxConvertsToTopDownCoordinates() {
        // Vision bottom-left: origin.y = 0.65, height = 0.25 -> top edge is 0.90 from bottom = 0.10 from top.
        let visionRect = CGRect(x: 0.25, y: 0.65, width: 0.30, height: 0.25)
        let box = NormalizedFaceBox.fromVisionBoundingBox(visionRect)

        XCTAssertEqual(box.minX, 0.25, accuracy: 0.0001)
        XCTAssertEqual(box.minY, 0.10, accuracy: 0.0001)
        XCTAssertEqual(box.width, 0.30, accuracy: 0.0001)
        XCTAssertEqual(box.height, 0.25, accuracy: 0.0001)
        XCTAssertEqual(box.maxY, 0.35, accuracy: 0.0001)
    }

    func testTinyBackgroundFaceDoesNotHijackPrimaryFaceFraming() {
        let imageSize = CGSize(width: 800, height: 1400)
        let heroSize = CGSize(width: 393, height: 490)
        let primaryFace = NormalizedFaceBox(minX: 0.30, minY: 0.38, width: 0.32, height: 0.22)
        // Tiny distant background face near top edge (< 35% of primary face area).
        let tinyBackgroundFace = NormalizedFaceBox(minX: 0.05, minY: 0.02, width: 0.05, height: 0.05)

        let soloFraming = HeroFocalPointDetector.computeFraming(
            imageSize: imageSize,
            heroSize: heroSize,
            topSafeInset: 104,
            faces: [primaryFace]
        )
        let withTinyBackground = HeroFocalPointDetector.computeFraming(
            imageSize: imageSize,
            heroSize: heroSize,
            topSafeInset: 104,
            faces: [primaryFace, tinyBackgroundFace]
        )

        XCTAssertEqual(soloFraming, withTinyBackground)
        XCTAssertFalse(withTinyBackground.needsTopSafeFeather)
    }

    // MARK: - 5. Off-Main-Thread Execution, NSCache Hit & In-Flight Deduplication

    func testDetectorRunsOffMainThreadCachesByKeyAndCoalescesConcurrentRequests() async throws {
        let cgImage = try Self.makeSampleCGImage(width: 200, height: 200)
        let decoded = DecodedArtworkImage(cgImage: cgImage)
        let counter = AtomicCounter()
        let stubFace = NormalizedFaceBox(minX: 0.28, minY: 0.05, width: 0.36, height: 0.30)

        let detector = HeroFocalPointDetector(maxCacheEntries: 32) { _ in
            counter.record(isMainThread: Thread.isMainThread)
            Thread.sleep(forTimeInterval: 0.03)
            return [stubFace]
        }

        let cacheKey = "url:https://hum.example.com/api/artists/test/hero?v=1"
        XCTAssertNil(detector.cachedFaceBoxes(forKey: cacheKey))

        // Fire 6 concurrent calls for the same key; they must coalesce into a single off-main-thread run.
        let results: [[NormalizedFaceBox]] = await withTaskGroup(of: [NormalizedFaceBox].self) { group in
            for _ in 0 ..< 6 {
                group.addTask {
                    await detector.detectFaces(in: decoded, cacheKey: cacheKey)
                }
            }
            var collected: [[NormalizedFaceBox]] = []
            for await faces in group {
                collected.append(faces)
            }
            return collected
        }

        XCTAssertEqual(results.count, 6)
        XCTAssertTrue(results.allSatisfy { $0 == [stubFace] })
        XCTAssertEqual(counter.value, 1)
        XCTAssertTrue(counter.allRanOffMainThread)

        // Synchronous NSCache fast path hits immediately with zero actor hop.
        let syncCached = try XCTUnwrap(detector.cachedFaceBoxes(forKey: cacheKey))
        XCTAssertEqual(syncCached, [stubFace])

        let syncFraming = try XCTUnwrap(
            detector.cachedFraming(
                forKey: cacheKey,
                imageSize: CGSize(width: 1000, height: 1000),
                heroSize: CGSize(width: 393, height: 490),
                topSafeInset: 104
            )
        )
        XCTAssertTrue(syncFraming.needsTopSafeFeather)

        // Subsequent async call hits cache with zero extra detector invocations.
        let repeatFaces = await detector.detectFaces(in: decoded, cacheKey: cacheKey)
        XCTAssertEqual(repeatFaces, [stubFace])
        XCTAssertEqual(counter.value, 1)

        // Clearing cache evicts stored entries.
        await detector.clearCache()
        XCTAssertNil(detector.cachedFaceBoxes(forKey: cacheKey))
    }

    func testDefaultVisionDetectorHandlesSyntheticBlankImageSafely() async throws {
        let cgImage = try Self.makeSampleCGImage(width: 128, height: 128)
        let decoded = DecodedArtworkImage(cgImage: cgImage)
        let detector = HeroFocalPointDetector(maxCacheEntries: 16)
        let key = "synthetic-blank-image"

        let faces = await detector.detectFaces(in: decoded, cacheKey: key)
        XCTAssertTrue(faces.isEmpty)
        XCTAssertEqual(detector.cachedFaceBoxes(forKey: key), [])
    }
    #endif
}
