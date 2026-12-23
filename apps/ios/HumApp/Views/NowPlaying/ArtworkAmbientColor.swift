import CoreImage
import SwiftUI
import UIKit

/// Extracts a subtle, contrast-safe ambient backdrop tint from square `Artwork` images.
@MainActor
enum ArtworkAmbientColor {
    static let defaultAccent = Color(red: 0.16, green: 0.18, blue: 0.30)

    private static let ciContext = CIContext(options: [.workingColorSpace: NSNull()])

    /// Computes a muted, dark-mode-safe accent `Color` from `image` using `CIAreaAverage`,
    /// keeping brightness bounded so foreground white text preserves >= 4.5:1 contrast.
    static func extractAccentColor(from image: UIImage) -> Color {
        guard let ciImage = CIImage(image: image) else {
            return defaultAccent
        }

        let extent = ciImage.extent
        guard extent.width > 0, extent.height > 0 else {
            return defaultAccent
        }

        let extentVector = CIVector(
            x: extent.origin.x,
            y: extent.origin.y,
            z: extent.size.width,
            w: extent.size.height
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
            return defaultAccent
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
            return defaultAccent
        }

        // Clamp brightness and boost muted saturation slightly so dark gradients look rich
        // without washing out white text overlays.
        let clampedSaturation = min(max(saturation, 0.25), 0.72)
        let clampedBrightness = min(max(brightness * 0.55, 0.22), 0.44)
        return Color(
            UIColor(
                hue: hue,
                saturation: clampedSaturation,
                brightness: clampedBrightness,
                alpha: 1.0
            )
        )
    }
}
