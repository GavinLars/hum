import CarPlay
import Foundation
import HumKit
import UIKit

/// Safe `@MainActor` one-shot wrapper around CarPlay's non-`@Sendable` `CPListItem` completion
/// callback so strict concurrency (`SWIFT_STRICT_CONCURRENCY = complete`) passes cleanly and
/// every handler guarantees `completion()` runs once on the main actor.
final class CarPlayCompletionBox: @unchecked Sendable {
    private var completion: (() -> Void)?

    init(_ completion: @escaping () -> Void) {
        self.completion = completion
    }

    @MainActor
    func finish() {
        let callback = completion
        completion = nil
        callback?()
    }
}

/// Weak `@MainActor`-only reference wrapper for CarPlay UIKit objects (`CPListItem`, `CPListTemplate`)
/// that are not marked `Sendable` in Objective-C headers, ensuring clean strict concurrency.
final class WeakCarPlayBox<Object: AnyObject>: @unchecked Sendable {
    @MainActor private weak var object: Object?

    @MainActor
    init(_ object: Object) {
        self.object = object
    }

    @MainActor
    var value: Object? {
        object
    }
}

/// Renders square `Artwork` thumbnails and crisp SF Symbol icons sized for CarPlay lists
/// (`CPListItem.maximumImageSize`) and `CPNowPlayingImageButton` controls.
///
/// Offline invariant: passing `allowNetwork: false` (always used on the **Offline** tab) passes
/// `fetcher: nil` to `ArtworkCache` so ZERO HTTP requests are ever triggered in cellular dead zones.
@MainActor
final class CarPlayArtworkLoader {
    private let artworkCache: ArtworkCache
    private var displayScale: CGFloat

    init(artworkCache: ArtworkCache, displayScale: CGFloat = 2.0) {
        self.artworkCache = artworkCache
        self.displayScale = max(1.0, displayScale)
    }

    func updateDisplayScale(_ scale: CGFloat) {
        displayScale = max(1.0, scale)
    }

    /// Renders a clean square placeholder icon for a CarPlay list row before artwork loads
    /// (or for rows without cover artwork such as Vibes, Smart Playlists, and actions).
    func placeholderImage(systemImageName: String?, tintColor: UIColor = .label) -> UIImage? {
        guard let systemImageName, !systemImageName.isEmpty else {
            return nil
        }
        let targetSize = CPListItem.maximumImageSize
        let side = max(24, min(targetSize.width, targetSize.height))
        let config = UIImage.SymbolConfiguration(pointSize: side * 0.48, weight: .semibold)
        guard let symbol = UIImage(systemName: systemImageName, withConfiguration: config)?
            .withTintColor(tintColor, renderingMode: .alwaysOriginal)
        else {
            return nil
        }

        let format = UIGraphicsImageRendererFormat()
        format.scale = displayScale
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format)
        return renderer.image { _ in
            UIColor.secondarySystemFill.setFill()
            let rect = CGRect(x: 0, y: 0, width: side, height: side)
            UIBezierPath(roundedRect: rect, cornerRadius: max(6, side * 0.16)).fill()

            let drawWidth = min(side * 0.62, symbol.size.width)
            let drawHeight = min(side * 0.62, symbol.size.height)
            let drawRect = CGRect(
                x: (side - drawWidth) / 2,
                y: (side - drawHeight) / 2,
                width: drawWidth,
                height: drawHeight
            )
            symbol.draw(in: drawRect)
        }
    }

    /// Renders a crisp SF Symbol icon for `CPNowPlayingImageButton`.
    func nowPlayingButtonImage(for button: CarPlayNowPlayingButtonKind) -> UIImage {
        let config = UIImage.SymbolConfiguration(pointSize: 20, weight: .semibold)
        let symbol = UIImage(systemName: button.systemImageName, withConfiguration: config)
            ?? UIImage(systemName: "music.note", withConfiguration: config)
            ?? UIImage()

        let rendered: UIImage
        switch button {
        case .like(isSelected: true):
            rendered = symbol.withTintColor(.systemPink, renderingMode: .alwaysOriginal)
        case .dislike(isSelected: true):
            rendered = symbol.withTintColor(.systemOrange, renderingMode: .alwaysOriginal)
        default:
            rendered = symbol.withRenderingMode(.alwaysTemplate)
        }
        rendered.accessibilityLabel = button.accessibilityLabel
        return rendered
    }

    /// Loads square `512x512` `Artwork` and scales it to `CPListItem.maximumImageSize`, applying it
    /// asynchronously to `item`. When `allowNetwork == false`, reads ONLY memory/OfflineStore/disk.
    func loadListItemArtwork(
        hash: String?,
        into item: CPListItem,
        fetcher: ArtworkDataFetching?,
        offlineResolver: OfflineMediaResolving?,
        allowNetwork: Bool
    ) {
        guard let hash, !hash.isEmpty else {
            return
        }

        let cache = artworkCache
        let resolvedFetcher: ArtworkDataFetching? = allowNetwork ? fetcher : nil
        let targetSize = CPListItem.maximumImageSize
        let scale = displayScale
        let itemBox = WeakCarPlayBox(item)

        Task { @MainActor in
            let data = await cache.artworkData(
                forHash: hash,
                fetcher: resolvedFetcher,
                offlineResolver: offlineResolver,
                square: true
            )
            guard !Task.isCancelled,
                  let item = itemBox.value,
                  let data,
                  let decoded = UIImage(data: data)
            else {
                return
            }
            let rendered = Self.renderSquareThumbnail(decoded, targetSize: targetSize, scale: scale)
            item.setImage(rendered)
        }
    }

    private static func renderSquareThumbnail(
        _ image: UIImage,
        targetSize: CGSize,
        scale: CGFloat
    ) -> UIImage {
        let side = max(32, min(targetSize.width, targetSize.height))
        let canvasSize = CGSize(width: side, height: side)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: canvasSize, format: format)

        return renderer.image { _ in
            let rect = CGRect(origin: .zero, size: canvasSize)
            UIBezierPath(roundedRect: rect, cornerRadius: max(6, side * 0.14)).addClip()

            let imageSize = image.size
            guard imageSize.width > 0, imageSize.height > 0 else {
                image.draw(in: rect)
                return
            }
            let fillScale = max(side / imageSize.width, side / imageSize.height)
            let drawWidth = imageSize.width * fillScale
            let drawHeight = imageSize.height * fillScale
            let drawRect = CGRect(
                x: (side - drawWidth) / 2,
                y: (side - drawHeight) / 2,
                width: drawWidth,
                height: drawHeight
            )
            image.draw(in: drawRect)
        }
    }
}
