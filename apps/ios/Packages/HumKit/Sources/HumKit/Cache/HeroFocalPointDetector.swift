#if canImport(CoreGraphics)
import CoreGraphics
#endif
import Foundation
#if canImport(Vision)
import Vision
#endif

/// Normalized top-down face bounding box in image coordinates (`0.0` = top/left, `1.0` = bottom/right).
public struct NormalizedFaceBox: Equatable, Sendable {
    public let minX: CGFloat
    public let minY: CGFloat
    public let width: CGFloat
    public let height: CGFloat

    public var maxX: CGFloat { minX + width }
    public var maxY: CGFloat { minY + height }
    public var area: CGFloat { max(0, width) * max(0, height) }

    public init(minX: CGFloat, minY: CGFloat, width: CGFloat, height: CGFloat) {
        let clampedX = min(max(0, minX), 1)
        let clampedY = min(max(0, minY), 1)
        let clampedW = min(max(0, width), 1 - clampedX)
        let clampedH = min(max(0, height), 1 - clampedY)
        self.minX = clampedX
        self.minY = clampedY
        self.width = clampedW
        self.height = clampedH
    }

    /// Converts an Apple Vision bottom-left normalized bounding box (`VNFaceObservation.boundingBox`)
    /// into top-down image coordinates (`0.0` at top edge, `1.0` at bottom edge).
    public static func fromVisionBoundingBox(_ rect: CGRect) -> NormalizedFaceBox {
        let topY = 1.0 - (rect.origin.y + rect.size.height)
        return NormalizedFaceBox(
            minX: rect.origin.x,
            minY: topY,
            width: rect.size.width,
            height: rect.size.height
        )
    }
}

/// Pure, deterministic framing parameters for full-bleed editorial artist hero photography.
public struct HeroFocalFraming: Equatable, Sendable {
    /// Default vertical anchor used when no face is detected (upper-third framing).
    public static let defaultNoFaceVerticalAnchor: CGFloat = 0.24
    /// Forehead headroom ratio added above Vision's chin-to-eyebrows face bounding box.
    public static let defaultForeheadHeadroomRatio: CGFloat = 0.18
    /// Default Dynamic Island + floating glass header pill clearance in points.
    public static let defaultTopSafeInset: CGFloat = 104
    /// Maximum fraction of hero height to shift a tightly cropped portrait downward under a top feather.
    public static let maxSafeTopOffsetRatio: CGFloat = 0.26

    /// Normalized vertical crop anchor (`0.0` = top-aligned, `0.5` = centered, `1.0` = bottom-aligned).
    public let verticalAnchor: CGFloat
    /// `true` when a tightly cropped portrait sits near the top edge and must be nudged downward
    /// with a soft upper ambient feather so the artist's forehead/eyes clear the Dynamic Island.
    public let needsTopSafeFeather: Bool
    /// Normalized downward shift ratio (`0.0...maxSafeTopOffsetRatio`) relative to hero height
    /// applied when `needsTopSafeFeather == true`.
    public let safeTopOffsetRatio: CGFloat
    /// `true` when at least one valid face was detected in the image.
    public let hasDetectedFace: Bool

    public static let noFaceFallback = HeroFocalFraming(
        verticalAnchor: defaultNoFaceVerticalAnchor,
        needsTopSafeFeather: false,
        safeTopOffsetRatio: 0,
        hasDetectedFace: false
    )

    public init(
        verticalAnchor: CGFloat,
        needsTopSafeFeather: Bool,
        safeTopOffsetRatio: CGFloat,
        hasDetectedFace: Bool = false
    ) {
        self.verticalAnchor = min(max(0, verticalAnchor), 1)
        self.needsTopSafeFeather = needsTopSafeFeather
        self.safeTopOffsetRatio = min(max(0, safeTopOffsetRatio), Self.maxSafeTopOffsetRatio)
        self.hasDetectedFace = hasDetectedFace
    }
}

#if canImport(CoreGraphics)
/// Immutable box stored inside `NSCache` for O(1) synchronous face-box cache hits.
private final class CachedFaceBoxesEntry: @unchecked Sendable {
    let faces: [NormalizedFaceBox]

    init(faces: [NormalizedFaceBox]) {
        self.faces = faces
    }
}

/// Thread-safe bounded `NSCache` wrapper enabling synchronous frame-0 focal lookups on `@MainActor`.
private final class FaceBoxesNSCacheBox: @unchecked Sendable {
    private let cache = NSCache<NSString, CachedFaceBoxesEntry>()

    init(countLimit: Int) {
        cache.countLimit = max(16, countLimit)
    }

    func faces(forKey key: String) -> [NormalizedFaceBox]? {
        cache.object(forKey: key as NSString)?.faces
    }

    func setFaces(_ faces: [NormalizedFaceBox], forKey key: String) {
        cache.setObject(CachedFaceBoxesEntry(faces: faces), forKey: key as NSString)
    }

    func removeAll() {
        cache.removeAllObjects()
    }
}

/// Off-main-thread cached Apple Vision (`VNDetectFaceRectanglesRequest`) detector and pure
/// top-safe editorial framing calculator for Artist hero backdrops.
///
/// - Executes Vision requests strictly off the main thread inside `Task.detached(priority: .userInitiated)`.
/// - Caches detected normalized face boxes in a bounded `NSCache` keyed by image URL / cache key
///   so repeated visits to an Artist page resolve synchronously in `0ms`.
/// - Deduplicates concurrent in-flight Vision requests for the same key.
public actor HeroFocalPointDetector {
    public typealias FaceDetectionHandler = @Sendable (DecodedArtworkImage) -> [NormalizedFaceBox]

    public static let defaultMaxCacheEntries = 256
    public static let shared = HeroFocalPointDetector()

    private nonisolated let cache: FaceBoxesNSCacheBox
    private let detectionHandler: FaceDetectionHandler
    private var inFlightTasks: [String: Task<[NormalizedFaceBox], Never>] = [:]
    private var clearGeneration: UInt64 = 0

    public init(
        maxCacheEntries: Int = HeroFocalPointDetector.defaultMaxCacheEntries,
        detector: FaceDetectionHandler? = nil
    ) {
        self.cache = FaceBoxesNSCacheBox(countLimit: maxCacheEntries)
        self.detectionHandler = detector ?? Self.defaultVisionDetectFaces
    }

    // MARK: - Pure Deterministic Framing Math

    /// Computes top-safe `HeroFocalFraming` from natural image dimensions, hero container dimensions,
    /// Dynamic Island / floating header `topSafeInset`, and detected top-down face bounding boxes.
    public nonisolated static func computeFraming(
        imageSize: CGSize,
        heroSize: CGSize,
        topSafeInset: CGFloat = HeroFocalFraming.defaultTopSafeInset,
        foreheadHeadroomRatio: CGFloat = HeroFocalFraming.defaultForeheadHeadroomRatio,
        faces: [NormalizedFaceBox]
    ) -> HeroFocalFraming {
        guard imageSize.width > 0,
              imageSize.height > 0,
              heroSize.width > 0,
              heroSize.height > 0
        else {
            return .noFaceFallback
        }

        let validFaces = faces.filter { $0.width > 0.005 && $0.height > 0.005 }
        guard let primaryFace = validFaces.max(by: { $0.area < $1.area }) else {
            return .noFaceFallback
        }

        // Include prominent companion faces (e.g., duos/bands) that are at least 35% of the primary
        // face's area while ignoring tiny distant background faces.
        let prominenceThreshold = primaryFace.area * 0.35
        let prominentFaces = validFaces.filter { $0.area >= prominenceThreshold }

        let topMostFace = prominentFaces.min(by: { $0.minY < $1.minY }) ?? primaryFace
        let bottomMostMaxY = prominentFaces.map(\.maxY).max() ?? primaryFace.maxY

        let headroom = max(0, foreheadHeadroomRatio) * topMostFace.height
        let foreheadMinY = min(max(0, topMostFace.minY - headroom), 1)
        let faceCenterY = min(max(foreheadMinY, (foreheadMinY + bottomMostMaxY) * 0.5), 1)

        // Aspect-fill rendered geometry inside the hero container.
        let fillScale = max(heroSize.width / imageSize.width, heroSize.height / imageSize.height)
        let renderedHeight = imageSize.height * fillScale
        let verticalOverflow = max(0, renderedHeight - heroSize.height)

        let effectiveTopSafeInset = min(max(0, topSafeInset), heroSize.height * 0.45)
        let foreheadYAtTopAnchor = foreheadMinY * renderedHeight

        // Case 1: Tightly cropped source portrait where even top-aligned (`verticalAnchor = 0.0`)
        // places the artist's forehead inside the Dynamic Island / floating pill clearance zone.
        if foreheadYAtTopAnchor < effectiveTopSafeInset {
            let requiredShiftDown = effectiveTopSafeInset - foreheadYAtTopAnchor
            let safeRatio = min(
                HeroFocalFraming.maxSafeTopOffsetRatio,
                max(0, requiredShiftDown / heroSize.height)
            )
            return HeroFocalFraming(
                verticalAnchor: 0.0,
                needsTopSafeFeather: true,
                safeTopOffsetRatio: safeRatio,
                hasDetectedFace: true
            )
        }

        // Case 2: Image already clears `topSafeInset` without needing a top feather.
        guard verticalOverflow > 0.5 else {
            return HeroFocalFraming(
                verticalAnchor: 0.0,
                needsTopSafeFeather: false,
                safeTopOffsetRatio: 0.0,
                hasDetectedFace: true
            )
        }

        // Maximum anchor that mathematically guarantees `foreheadY >= effectiveTopSafeInset`.
        let maxSafeAnchor = min(
            1.0,
            max(0.0, (foreheadYAtTopAnchor - effectiveTopSafeInset) / verticalOverflow)
        )

        // Target sweet spot: upper-middle of the unobstructed editorial band between `topSafeInset`
        // and the lower title/action cluster reserve.
        let bottomClusterReserve = min(155, heroSize.height * 0.32)
        let unobstructedHeight = max(0, (heroSize.height - bottomClusterReserve) - effectiveTopSafeInset)
        let sweetSpotY = effectiveTopSafeInset + unobstructedHeight * 0.42

        let desiredAnchor = (faceCenterY * renderedHeight - sweetSpotY) / verticalOverflow
        let clampedAnchor = min(max(0.0, desiredAnchor), maxSafeAnchor)

        return HeroFocalFraming(
            verticalAnchor: clampedAnchor,
            needsTopSafeFeather: false,
            safeTopOffsetRatio: 0.0,
            hasDetectedFace: true
        )
    }

    // MARK: - Synchronous Cache Fast Path (Zero Async Hop)

    /// Synchronously returns cached normalized face boxes for `cacheKey` if previously analyzed.
    public nonisolated func cachedFaceBoxes(forKey cacheKey: String) -> [NormalizedFaceBox]? {
        let normalizedKey = Self.normalizeCacheKey(cacheKey)
        guard !normalizedKey.isEmpty else { return nil }
        return cache.faces(forKey: normalizedKey)
    }

    /// Synchronously computes `HeroFocalFraming` from cached face boxes when already resident in memory.
    public nonisolated func cachedFraming(
        forKey cacheKey: String,
        imageSize: CGSize,
        heroSize: CGSize,
        topSafeInset: CGFloat = HeroFocalFraming.defaultTopSafeInset
    ) -> HeroFocalFraming? {
        guard let faces = cachedFaceBoxes(forKey: cacheKey) else {
            return nil
        }
        return Self.computeFraming(
            imageSize: imageSize,
            heroSize: heroSize,
            topSafeInset: topSafeInset,
            faces: faces
        )
    }

    // MARK: - Off-Main-Thread Cached Detection

    /// Detects normalized face boxes off the main thread, caching results in the bounded `NSCache`
    /// and coalescing concurrent requests for the same `cacheKey`.
    public func detectFaces(
        in decodedImage: DecodedArtworkImage,
        cacheKey: String
    ) async -> [NormalizedFaceBox] {
        let normalizedKey = Self.normalizeCacheKey(cacheKey)
        guard !normalizedKey.isEmpty else {
            return []
        }

        if let cached = cache.faces(forKey: normalizedKey) {
            return cached
        }

        if let existingTask = inFlightTasks[normalizedKey] {
            return await existingTask.value
        }

        let handler = detectionHandler
        let task = Task.detached(priority: .userInitiated) {
            handler(decodedImage)
        }

        let generation = clearGeneration
        inFlightTasks[normalizedKey] = task
        let faces = await task.value

        if clearGeneration == generation {
            inFlightTasks.removeValue(forKey: normalizedKey)
            cache.setFaces(faces, forKey: normalizedKey)
            return faces
        }
        return []
    }

    /// Detects faces (or hits cache) and returns the resulting top-safe `HeroFocalFraming`.
    public func detectFraming(
        in decodedImage: DecodedArtworkImage,
        cacheKey: String,
        heroSize: CGSize,
        topSafeInset: CGFloat = HeroFocalFraming.defaultTopSafeInset
    ) async -> HeroFocalFraming {
        let faces = await detectFaces(in: decodedImage, cacheKey: cacheKey)
        return Self.computeFraming(
            imageSize: CGSize(width: decodedImage.pixelWidth, height: decodedImage.pixelHeight),
            heroSize: heroSize,
            topSafeInset: topSafeInset,
            faces: faces
        )
    }

    /// Clears all cached face-detection results and cancels any in-flight detection tasks.
    public func clearCache() {
        clearGeneration &+= 1
        for task in inFlightTasks.values {
            task.cancel()
        }
        inFlightTasks.removeAll()
        cache.removeAll()
    }

    // MARK: - Private Vision Runner

    private nonisolated static func normalizeCacheKey(_ key: String) -> String {
        key.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private nonisolated static func defaultVisionDetectFaces(in decodedImage: DecodedArtworkImage) -> [NormalizedFaceBox] {
        #if canImport(Vision)
        let request = VNDetectFaceRectanglesRequest()
        let handler = VNImageRequestHandler(cgImage: decodedImage.cgImage, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return []
        }
        guard let observations = request.results, !observations.isEmpty else {
            return []
        }
        return observations.map { NormalizedFaceBox.fromVisionBoundingBox($0.boundingBox) }
        #else
        return []
        #endif
    }
}
#endif
