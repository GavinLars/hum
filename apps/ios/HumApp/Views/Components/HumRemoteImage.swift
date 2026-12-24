import HumKit
import SwiftUI

/// Describes the authenticated image source rendered by `HumRemoteImage`.
enum HumRemoteImageSource: Hashable, Sendable {
    /// Content-addressed `Artwork` cover fetched via `GET /api/artwork/:hash`.
    case artwork(hash: String, square: Bool = true)
    /// Real `ArtistMedia` portrait (`GET /api/artists/:name/portrait`) with smooth fallback
    /// to the artist's cached album `Artwork` hash when no portrait exists on the server.
    case artistPortrait(artistName: String, fallbackArtworkHash: String?)
    /// Same-origin authenticated `hum` server image URL.
    case authenticatedURL(URL)
    /// Same-origin authenticated `hum` server image URL with smooth fallback to cached album `Artwork`.
    case authenticatedURLWithArtworkFallback(url: URL, fallbackArtworkHash: String?)

    var requestKey: String {
        switch self {
        case let .artwork(hash, square):
            return "art:\(hash.lowercased()):\(square ? "sq" : "orig")"
        case let .artistPortrait(artistName, fallbackArtworkHash):
            return "portrait:\(artistName.lowercased()):\(fallbackArtworkHash?.lowercased() ?? "")"
        case let .authenticatedURL(url):
            return "url:\(url.absoluteString)"
        case let .authenticatedURLWithArtworkFallback(url, fallbackArtworkHash):
            return "urlfb:\(url.absoluteString):\(fallbackArtworkHash?.lowercased() ?? "")"
        }
    }
}

/// Reusable 120fps remote image view backed by `ArtworkCache`:
/// - Performs an instant synchronous `NSCache` lookup directly in `body` so scrolling recycled rows
///   render cached thumbnails on frame 0 with zero placeholder flicker or main-thread decode.
/// - Downsamples cache misses off the main thread via ImageIO (`CGImageSourceCreateThumbnailAtIndex`)
///   to exact display pixel dimensions (`size * displayScale`).
/// - Animates asynchronous arrivals with a crisp cross-fade transition.
struct HumRemoteImage: View {
    @Environment(\.displayScale) private var displayScale

    let source: HumRemoteImageSource?
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let width: CGFloat
    let height: CGFloat
    var cornerRadius: CGFloat = 10
    var isCircular: Bool = false
    var fallbackSystemImage: String = "music.note"
    var placeholderBackground: Color = HumTheme.elevatedSurface
    var strokeOpacity: Double = 0.08

    @State private var asyncImage: DecodedArtworkImage?
    @State private var asyncLoadedKey: String?

    init(
        source: HumRemoteImageSource?,
        cache: ArtworkCache,
        fetcher: ArtworkDataFetching?,
        size: CGFloat,
        cornerRadius: CGFloat = 10,
        isCircular: Bool = false,
        fallbackSystemImage: String = "music.note",
        placeholderBackground: Color = HumTheme.elevatedSurface,
        strokeOpacity: Double = 0.08
    ) {
        self.source = source
        self.cache = cache
        self.fetcher = fetcher
        self.width = size
        self.height = size
        self.cornerRadius = cornerRadius
        self.isCircular = isCircular
        self.fallbackSystemImage = fallbackSystemImage
        self.placeholderBackground = placeholderBackground
        self.strokeOpacity = strokeOpacity
    }

    init(
        source: HumRemoteImageSource?,
        cache: ArtworkCache,
        fetcher: ArtworkDataFetching?,
        width: CGFloat,
        height: CGFloat,
        cornerRadius: CGFloat = 10,
        isCircular: Bool = false,
        fallbackSystemImage: String = "music.note",
        placeholderBackground: Color = HumTheme.elevatedSurface,
        strokeOpacity: Double = 0.08
    ) {
        self.source = source
        self.cache = cache
        self.fetcher = fetcher
        self.width = width
        self.height = height
        self.cornerRadius = cornerRadius
        self.isCircular = isCircular
        self.fallbackSystemImage = fallbackSystemImage
        self.placeholderBackground = placeholderBackground
        self.strokeOpacity = strokeOpacity
    }

    var body: some View {
        let targetPixels = resolvedPixelSize
        let taskKey = "\(source?.requestKey ?? "none")@\(targetPixels)"
        let syncPrimaryHit = lookupPrimaryMemoryHit(maxPixelSize: targetPixels)
        let syncFallbackHit = syncPrimaryHit == nil ? lookupFallbackMemoryHit(maxPixelSize: targetPixels) : nil
        let activeImage = syncPrimaryHit ?? (asyncLoadedKey == taskKey ? asyncImage : nil) ?? syncFallbackHit

        ZStack {
            placeholderFill

            if let activeImage {
                Image(decorative: activeImage.cgImage, scale: max(1, displayScale))
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fill)
                    .frame(width: width, height: height)
                    .transition(.opacity)
            } else {
                Image(systemName: fallbackSystemImage)
                    .font(.system(size: max(14, min(width, height) * 0.34), weight: .medium))
                    .foregroundStyle(.secondary.opacity(0.65))
            }
        }
        .frame(width: width, height: height)
        .modifier(HumRemoteImageClipModifier(isCircular: isCircular, cornerRadius: cornerRadius, strokeOpacity: strokeOpacity))
        .task(id: taskKey) {
            await loadIfNeeded(taskKey: taskKey, maxPixelSize: targetPixels)
        }
    }

    // MARK: - Shapes & Pixel Sizing

    private var resolvedPixelSize: Int {
        let maxPoints = max(16, max(width, height))
        let scale = max(1, displayScale)
        return Int((maxPoints * scale).rounded(.up))
    }

    @ViewBuilder
    private var placeholderFill: some View {
        if isCircular {
            Circle()
                .fill(placeholderBackground)
        } else {
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(placeholderBackground)
        }
    }

    // MARK: - Synchronous Fast Path & Async Loader

    private func lookupPrimaryMemoryHit(maxPixelSize: Int) -> DecodedArtworkImage? {
        guard let source else { return nil }
        switch source {
        case let .artwork(hash, square):
            guard !hash.isEmpty else { return nil }
            return cache.cachedThumbnail(forHash: hash, maxPixelSize: maxPixelSize, square: square)

        case let .artistPortrait(artistName, fallbackArtworkHash):
            if let portrait = cache.cachedArtistPortrait(forArtist: artistName, maxPixelSize: maxPixelSize) {
                return portrait
            }
            if cache.isArtistPortraitKnownMissing(forArtist: artistName),
               let fallbackHash = fallbackArtworkHash,
               !fallbackHash.isEmpty
            {
                return cache.cachedThumbnail(forHash: fallbackHash, maxPixelSize: maxPixelSize, square: true)
            }
            return nil

        case let .authenticatedURL(url):
            return cache.cachedRemoteThumbnail(forURL: url, maxPixelSize: maxPixelSize)

        case let .authenticatedURLWithArtworkFallback(url, _):
            return cache.cachedRemoteThumbnail(forURL: url, maxPixelSize: maxPixelSize)
        }
    }

    private func lookupFallbackMemoryHit(maxPixelSize: Int) -> DecodedArtworkImage? {
        guard let source else { return nil }
        switch source {
        case let .authenticatedURLWithArtworkFallback(_, fallbackArtworkHash):
            if let fallbackHash = fallbackArtworkHash, !fallbackHash.isEmpty {
                return cache.cachedThumbnail(forHash: fallbackHash, maxPixelSize: maxPixelSize, square: true)
            }
            return nil
        case .artwork, .artistPortrait, .authenticatedURL:
            return nil
        }
    }

    private func loadIfNeeded(taskKey: String, maxPixelSize: Int) async {
        guard let source else {
            asyncImage = nil
            asyncLoadedKey = nil
            return
        }

        if let hit = lookupPrimaryMemoryHit(maxPixelSize: maxPixelSize) {
            asyncImage = hit
            asyncLoadedKey = taskKey
            return
        }

        let loaded: DecodedArtworkImage?
        switch source {
        case let .artwork(hash, square):
            guard !hash.isEmpty else {
                asyncImage = nil
                asyncLoadedKey = nil
                return
            }
            loaded = await cache.thumbnail(
                forHash: hash,
                maxPixelSize: maxPixelSize,
                fetcher: fetcher,
                square: square
            )

        case let .artistPortrait(artistName, fallbackArtworkHash):
            let portraitFetcher = fetcher as? ArtistPortraitFetching
            if let portrait = await cache.artistPortrait(
                forArtist: artistName,
                maxPixelSize: maxPixelSize,
                fetcher: portraitFetcher
            ) {
                loaded = portrait
            } else if let fallbackHash = fallbackArtworkHash, !fallbackHash.isEmpty {
                loaded = await cache.thumbnail(
                    forHash: fallbackHash,
                    maxPixelSize: maxPixelSize,
                    fetcher: fetcher,
                    square: true
                )
            } else {
                loaded = nil
            }

        case let .authenticatedURL(url):
            let remoteFetcher = fetcher as? RemoteImageDataFetching
            loaded = await cache.remoteThumbnail(
                forURL: url,
                maxPixelSize: maxPixelSize,
                fetcher: remoteFetcher
            )

        case let .authenticatedURLWithArtworkFallback(url, fallbackArtworkHash):
            let remoteFetcher = fetcher as? RemoteImageDataFetching
            if let remote = await cache.remoteThumbnail(
                forURL: url,
                maxPixelSize: maxPixelSize,
                fetcher: remoteFetcher
            ) {
                loaded = remote
            } else if let fallbackHash = fallbackArtworkHash, !fallbackHash.isEmpty {
                loaded = await cache.thumbnail(
                    forHash: fallbackHash,
                    maxPixelSize: maxPixelSize,
                    fetcher: fetcher,
                    square: true
                )
            } else {
                loaded = nil
            }
        }

        guard !Task.isCancelled else { return }
        withAnimation(.easeOut(duration: 0.18)) {
            asyncImage = loaded
            asyncLoadedKey = loaded != nil ? taskKey : nil
        }
    }
}

private struct HumRemoteImageClipModifier: ViewModifier {
    let isCircular: Bool
    let cornerRadius: CGFloat
    let strokeOpacity: Double

    func body(content: Content) -> some View {
        if isCircular {
            content
                .clipShape(Circle())
                .overlay {
                    if strokeOpacity > 0 {
                        Circle()
                            .strokeBorder(Color.white.opacity(strokeOpacity), lineWidth: 0.75)
                    }
                }
        } else {
            content
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                .overlay {
                    if strokeOpacity > 0 {
                        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                            .strokeBorder(Color.white.opacity(strokeOpacity), lineWidth: 0.75)
                    }
                }
        }
    }
}
