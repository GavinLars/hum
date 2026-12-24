import CoreGraphics
import CoreImage
import HumKit
import SwiftUI
import UIKit

/// Multi-stop dark-mode-safe ambient palette extracted from square `Artwork` for rich Now Playing washes.
struct ArtworkAmbientPalette: Equatable, Sendable {
    let primary: Color
    let secondary: Color
    let deep: Color

    static let `default` = ArtworkAmbientPalette(
        primary: ArtworkAmbientColor.defaultAccent,
        secondary: Color(red: 0.12, green: 0.15, blue: 0.28),
        deep: Color(red: 0.07, green: 0.08, blue: 0.14)
    )
}

/// Extracts and caches contrast-safe ambient backdrop & Liquid Glass tints from square `Artwork` images.
@MainActor
enum ArtworkAmbientColor {
    static let defaultAccent = Color(red: 0.16, green: 0.18, blue: 0.30)

    private static let ciContext = CIContext(options: [.workingColorSpace: NSNull()])
    private static var colorCache: [String: Color] = [:]
    private static var paletteCache: [String: ArtworkAmbientPalette] = [:]
    private static let maxCachedColors = 128

    /// Returns a cached ambient color for `artworkHash` if previously extracted.
    static func cachedAccentColor(forHash hash: String?) -> Color? {
        guard let hash, !hash.isEmpty else { return nil }
        return colorCache[hash.lowercased()]
    }

    /// Returns a cached multi-stop ambient palette for `artworkHash` if previously extracted.
    static func cachedPalette(forHash hash: String?) -> ArtworkAmbientPalette? {
        guard let hash, !hash.isEmpty else { return nil }
        return paletteCache[hash.lowercased()]
    }

    /// Parses a server-supplied 6-digit hex accent (`#RRGGBB`, e.g. `ArtistMedia.accentHex`)
    /// into a dark-mode-safe, contrast-preserving ambient `Color` suitable behind white overlays.
    static func color(fromHex hex: String?) -> Color? {
        guard let hex else { return nil }
        var cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.hasPrefix("#") {
            cleaned.removeFirst()
        }
        guard cleaned.count == 6, let rgb = UInt64(cleaned, radix: 16) else {
            return nil
        }

        let red = CGFloat((rgb & 0xFF0000) >> 16) / 255.0
        let green = CGFloat((rgb & 0x00FF00) >> 8) / 255.0
        let blue = CGFloat(rgb & 0x0000FF) / 255.0

        let rawColor = UIColor(red: red, green: green, blue: blue, alpha: 1.0)
        var hue: CGFloat = 0
        var saturation: CGFloat = 0
        var brightness: CGFloat = 0
        var alpha: CGFloat = 0
        guard rawColor.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha) else {
            return nil
        }

        let clampedSaturation = min(max(saturation, 0.30), 0.78)
        let clampedBrightness = min(max(brightness * 0.62, 0.24), 0.46)
        return Color(
            UIColor(
                hue: hue,
                saturation: clampedSaturation,
                brightness: clampedBrightness,
                alpha: 1.0
            )
        )
    }

    /// Derives a rich, darkened editorial canvas color from an extracted ambient accent `Color`
    /// so primary and secondary white labels maintain >= 4.5:1 contrast while eliminating any
    /// hard horizontal seam between full-bleed heroes and scrolling body sections.
    static func editorialCanvasColor(from accent: Color) -> Color {
        let uiColor = UIColor(accent)
        var hue: CGFloat = 0
        var saturation: CGFloat = 0
        var brightness: CGFloat = 0
        var alpha: CGFloat = 0
        guard uiColor.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha) else {
            return Color(red: 0.075, green: 0.082, blue: 0.125)
        }

        let canvasSaturation = min(max(saturation * 0.78, 0.18), 0.56)
        let canvasBrightness = min(max(brightness * 0.42, 0.10), 0.19)
        return Color(
            UIColor(
                hue: hue,
                saturation: canvasSaturation,
                brightness: canvasBrightness,
                alpha: 1.0
            )
        )
    }

    /// Resolves a contrast-safe ambient tint for `artworkHash` using a compact 64px downsampled
    /// thumbnail from `ArtworkCache` so CoreImage sampling stays instantaneous off the main decode path.
    static func resolveAccentColor(
        forHash hash: String?,
        cache: ArtworkCache,
        fetcher: ArtworkDataFetching?
    ) async -> Color {
        guard let hash, !hash.isEmpty else {
            return defaultAccent
        }
        let key = hash.lowercased()
        if let cached = colorCache[key] {
            return cached
        }
        if let decoded = await cache.thumbnail(
            forHash: key,
            maxPixelSize: 64,
            fetcher: fetcher,
            square: true
        ) {
            let color = extractAccentColor(from: decoded.cgImage)
            remember(color, forKey: key)
            return color
        }
        return defaultAccent
    }

    /// Resolves and caches a 3-stop contrast-safe ambient palette (`primary`, `secondary`, `deep`)
    /// from a compact 64px thumbnail so Now Playing track transitions cross-fade instantaneously.
    static func resolvePalette(
        forHash hash: String?,
        cache: ArtworkCache,
        fetcher: ArtworkDataFetching?
    ) async -> ArtworkAmbientPalette {
        guard let hash, !hash.isEmpty else {
            return .default
        }
        let key = hash.lowercased()
        if let cached = paletteCache[key] {
            return cached
        }
        if let decoded = await cache.thumbnail(
            forHash: key,
            maxPixelSize: 64,
            fetcher: fetcher,
            square: true
        ) {
            let palette = extractPalette(from: decoded.cgImage)
            rememberPalette(palette, forKey: key)
            remember(palette.primary, forKey: key)
            return palette
        }
        return .default
    }

    /// Computes a muted, dark-mode-safe accent `Color` from `image` using `CIAreaAverage`,
    /// keeping brightness bounded so foreground white text preserves >= 4.5:1 contrast.
    static func extractAccentColor(from image: UIImage) -> Color {
        if let cgImage = image.cgImage {
            return extractAccentColor(from: cgImage)
        }
        guard let ciImage = CIImage(image: image) else {
            return defaultAccent
        }
        return extractAccentColor(from: ciImage)
    }

    /// Computes a muted, dark-mode-safe accent `Color` directly from a downsampled `CGImage`.
    static func extractAccentColor(from cgImage: CGImage) -> Color {
        extractAccentColor(from: CIImage(cgImage: cgImage))
    }

    /// Extracts a 3-stop contrast-safe ambient palette by sampling upper and lower halves
    /// of a downsampled `CGImage` and deriving a deep dark anchor for the bottom wash.
    static func extractPalette(from cgImage: CGImage) -> ArtworkAmbientPalette {
        let ciImage = CIImage(cgImage: cgImage)
        let extent = ciImage.extent
        guard extent.width > 0, extent.height > 0 else {
            return .default
        }

        let topRect = CGRect(
            x: extent.origin.x,
            y: extent.origin.y + extent.height * 0.45,
            width: extent.width,
            height: extent.height * 0.55
        )
        let bottomRect = CGRect(
            x: extent.origin.x,
            y: extent.origin.y,
            width: extent.width,
            height: extent.height * 0.55
        )

        let primaryHSB = sampleHSB(from: ciImage, in: topRect)
        let secondaryHSB = sampleHSB(from: ciImage, in: bottomRect) ?? primaryHSB

        guard let primaryHSB else {
            return .default
        }

        let primary = Color(
            UIColor(
                hue: primaryHSB.hue,
                saturation: min(max(primaryHSB.saturation * 1.08, 0.28), 0.74),
                brightness: min(max(primaryHSB.brightness * 0.56, 0.22), 0.44),
                alpha: 1.0
            )
        )

        let secondarySource = secondaryHSB ?? primaryHSB
        let shiftedHue = (secondarySource.hue + 0.04).truncatingRemainder(dividingBy: 1.0)
        let secondary = Color(
            UIColor(
                hue: shiftedHue,
                saturation: min(max(secondarySource.saturation * 1.12, 0.30), 0.78),
                brightness: min(max(secondarySource.brightness * 0.46, 0.16), 0.36),
                alpha: 1.0
            )
        )

        let deep = Color(
            UIColor(
                hue: primaryHSB.hue,
                saturation: min(max(primaryHSB.saturation * 0.85, 0.22), 0.60),
                brightness: min(max(primaryHSB.brightness * 0.22, 0.08), 0.16),
                alpha: 1.0
            )
        )

        return ArtworkAmbientPalette(primary: primary, secondary: secondary, deep: deep)
    }

    private struct SampledHSB {
        let hue: CGFloat
        let saturation: CGFloat
        let brightness: CGFloat
    }

    private static func sampleHSB(from ciImage: CIImage, in rect: CGRect) -> SampledHSB? {
        guard rect.width > 0, rect.height > 0 else {
            return nil
        }

        let extentVector = CIVector(
            x: rect.origin.x,
            y: rect.origin.y,
            z: rect.size.width,
            w: rect.size.height
        )

        guard let filter = CIFilter(
            name: "CIAreaAverage",
            parameters: [
                kCIInputImageKey: ciImage,
                kCIInputExtentKey: extentVector,
            ]
        ),
              let outputImage = filter.outputImage
        else {
            return nil
        }

        var bitmap = [UInt8](repeating: 0, count: 4)
        ciContext.render(
            outputImage,
            toBitmap: &bitmap,
            rowBytes: 4,
            bounds: CGRect(x: 0, y: 0, width: 1, height: 1),
            format: .RGBA8,
            colorSpace: nil
        )

        let rawColor = UIColor(
            red: CGFloat(bitmap[0]) / 255.0,
            green: CGFloat(bitmap[1]) / 255.0,
            blue: CGFloat(bitmap[2]) / 255.0,
            alpha: 1.0
        )

        var hue: CGFloat = 0
        var saturation: CGFloat = 0
        var brightness: CGFloat = 0
        var alpha: CGFloat = 0
        guard rawColor.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha) else {
            return nil
        }
        return SampledHSB(hue: hue, saturation: saturation, brightness: brightness)
    }

    private static func extractAccentColor(from ciImage: CIImage) -> Color {
        guard let hsb = sampleHSB(from: ciImage, in: ciImage.extent) else {
            return defaultAccent
        }

        // Clamp brightness and boost muted saturation slightly so dark gradients look rich
        // without washing out white text overlays.
        let clampedSaturation = min(max(hsb.saturation, 0.25), 0.72)
        let clampedBrightness = min(max(hsb.brightness * 0.55, 0.22), 0.44)
        return Color(
            UIColor(
                hue: hsb.hue,
                saturation: clampedSaturation,
                brightness: clampedBrightness,
                alpha: 1.0
            )
        )
    }

    private static func remember(_ color: Color, forKey key: String) {
        if colorCache.count >= maxCachedColors {
            colorCache.removeAll(keepingCapacity: true)
        }
        colorCache[key] = color
    }

    private static func rememberPalette(_ palette: ArtworkAmbientPalette, forKey key: String) {
        if paletteCache.count >= maxCachedColors {
            paletteCache.removeAll(keepingCapacity: true)
        }
        paletteCache[key] = palette
    }
}
