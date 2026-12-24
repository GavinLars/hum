import HumKit
import SwiftUI

// MARK: - Editorial Fluid-Mesh Palette

/// Bespoke 3×3 fluid-mesh silk palette for `EditorialCollection`s and `Vibe`s.
/// Pure `Sendable` value type so it can be constructed and shared safely under Swift 6 strict concurrency.
struct EditorialPosterPalette: Equatable, Sendable {
    let meshColors: [Color]
    let meshPoints: [SIMD2<Float>]
    let ridgeHighlight: Color
    let ridgeSecondary: Color
    let ambientAccent: Color
    let ambientCanvas: Color

    static func forCollection(_ key: EditorialCollectionPaletteKey) -> EditorialPosterPalette {
        switch key {
        case .amberGold:
            // Heavy Rotation — luminous amber-gold / tangerine / burnt-sienna silk folds
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.96, green: 0.64, blue: 0.16),
                    Color(red: 0.98, green: 0.44, blue: 0.14),
                    Color(red: 0.64, green: 0.20, blue: 0.08),
                    Color(red: 0.99, green: 0.78, blue: 0.28),
                    Color(red: 0.92, green: 0.36, blue: 0.12),
                    Color(red: 0.46, green: 0.13, blue: 0.07),
                    Color(red: 0.58, green: 0.22, blue: 0.06),
                    Color(red: 0.32, green: 0.11, blue: 0.06),
                    Color(red: 0.18, green: 0.07, blue: 0.05),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.52, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.46), SIMD2<Float>(0.58, 0.40), SIMD2<Float>(1.0, 0.54),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.44, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 1.0, green: 0.88, blue: 0.52),
                ridgeSecondary: Color(red: 1.0, green: 0.52, blue: 0.20),
                ambientAccent: Color(red: 0.92, green: 0.45, blue: 0.14),
                ambientCanvas: Color(red: 0.14, green: 0.075, blue: 0.055)
            )

        case .violetRose:
            // Your Essentials — electric royal-violet / magenta-rose / deep-indigo silk wave
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.42, green: 0.18, blue: 0.88),
                    Color(red: 0.84, green: 0.22, blue: 0.62),
                    Color(red: 0.22, green: 0.12, blue: 0.54),
                    Color(red: 0.64, green: 0.24, blue: 0.96),
                    Color(red: 0.94, green: 0.28, blue: 0.58),
                    Color(red: 0.32, green: 0.10, blue: 0.48),
                    Color(red: 0.18, green: 0.09, blue: 0.38),
                    Color(red: 0.28, green: 0.08, blue: 0.32),
                    Color(red: 0.11, green: 0.06, blue: 0.22),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.46, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.52), SIMD2<Float>(0.42, 0.44), SIMD2<Float>(1.0, 0.46),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.56, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 1.0, green: 0.58, blue: 0.84),
                ridgeSecondary: Color(red: 0.68, green: 0.46, blue: 1.0),
                ambientAccent: Color(red: 0.72, green: 0.24, blue: 0.74),
                ambientCanvas: Color(red: 0.11, green: 0.06, blue: 0.16)
            )

        case .emeraldCyan:
            // Unheard Gems — deep teal / emerald-cyan / midnight-cobalt luminescence
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.06, green: 0.56, blue: 0.54),
                    Color(red: 0.10, green: 0.78, blue: 0.66),
                    Color(red: 0.08, green: 0.28, blue: 0.56),
                    Color(red: 0.08, green: 0.74, blue: 0.76),
                    Color(red: 0.06, green: 0.48, blue: 0.58),
                    Color(red: 0.07, green: 0.18, blue: 0.42),
                    Color(red: 0.04, green: 0.24, blue: 0.32),
                    Color(red: 0.05, green: 0.15, blue: 0.28),
                    Color(red: 0.04, green: 0.08, blue: 0.18),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.54, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.48), SIMD2<Float>(0.56, 0.46), SIMD2<Float>(1.0, 0.52),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.48, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 0.44, green: 0.96, blue: 0.86),
                ridgeSecondary: Color(red: 0.28, green: 0.74, blue: 0.96),
                ambientAccent: Color(red: 0.08, green: 0.64, blue: 0.62),
                ambientCanvas: Color(red: 0.045, green: 0.11, blue: 0.15)
            )
        }
    }

    static func forVibe(_ vibeId: VibeId) -> EditorialPosterPalette {
        switch vibeId {
        case .car:
            // Sunset crimson / coral-tangerine / deep plum highway glow
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.94, green: 0.34, blue: 0.24),
                    Color(red: 0.96, green: 0.54, blue: 0.22),
                    Color(red: 0.58, green: 0.14, blue: 0.38),
                    Color(red: 0.88, green: 0.24, blue: 0.36),
                    Color(red: 0.72, green: 0.18, blue: 0.44),
                    Color(red: 0.34, green: 0.10, blue: 0.34),
                    Color(red: 0.40, green: 0.10, blue: 0.22),
                    Color(red: 0.24, green: 0.08, blue: 0.22),
                    Color(red: 0.13, green: 0.06, blue: 0.16),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.48, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.50), SIMD2<Float>(0.55, 0.42), SIMD2<Float>(1.0, 0.50),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.52, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 1.0, green: 0.74, blue: 0.46),
                ridgeSecondary: Color(red: 0.98, green: 0.38, blue: 0.56),
                ambientAccent: Color(red: 0.88, green: 0.30, blue: 0.34),
                ambientCanvas: Color(red: 0.14, green: 0.06, blue: 0.11)
            )

        case .flight:
            // High-altitude sapphire / cerulean horizon / twilight navy
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.14, green: 0.56, blue: 0.92),
                    Color(red: 0.26, green: 0.72, blue: 0.96),
                    Color(red: 0.10, green: 0.30, blue: 0.68),
                    Color(red: 0.12, green: 0.44, blue: 0.84),
                    Color(red: 0.16, green: 0.34, blue: 0.72),
                    Color(red: 0.08, green: 0.18, blue: 0.46),
                    Color(red: 0.07, green: 0.20, blue: 0.44),
                    Color(red: 0.06, green: 0.13, blue: 0.30),
                    Color(red: 0.04, green: 0.08, blue: 0.20),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.54, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.46), SIMD2<Float>(0.46, 0.48), SIMD2<Float>(1.0, 0.54),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.46, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 0.60, green: 0.88, blue: 1.0),
                ridgeSecondary: Color(red: 0.34, green: 0.60, blue: 0.98),
                ambientAccent: Color(red: 0.16, green: 0.52, blue: 0.88),
                ambientCanvas: Color(red: 0.05, green: 0.09, blue: 0.18)
            )

        case .focus:
            // Calm slate-indigo / cool periwinkle / obsidian blue
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.28, green: 0.38, blue: 0.62),
                    Color(red: 0.42, green: 0.52, blue: 0.78),
                    Color(red: 0.18, green: 0.24, blue: 0.44),
                    Color(red: 0.24, green: 0.34, blue: 0.56),
                    Color(red: 0.32, green: 0.40, blue: 0.64),
                    Color(red: 0.14, green: 0.18, blue: 0.34),
                    Color(red: 0.12, green: 0.16, blue: 0.28),
                    Color(red: 0.09, green: 0.12, blue: 0.22),
                    Color(red: 0.06, green: 0.08, blue: 0.15),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.50, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.50), SIMD2<Float>(0.56, 0.46), SIMD2<Float>(1.0, 0.52),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.48, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 0.72, green: 0.82, blue: 1.0),
                ridgeSecondary: Color(red: 0.46, green: 0.58, blue: 0.88),
                ambientAccent: Color(red: 0.32, green: 0.42, blue: 0.68),
                ambientCanvas: Color(red: 0.07, green: 0.09, blue: 0.15)
            )

        case .gym:
            // High-voltage scarlet / molten orange / crimson charcoal
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.94, green: 0.18, blue: 0.24),
                    Color(red: 0.98, green: 0.42, blue: 0.16),
                    Color(red: 0.62, green: 0.08, blue: 0.18),
                    Color(red: 0.88, green: 0.14, blue: 0.28),
                    Color(red: 0.78, green: 0.24, blue: 0.12),
                    Color(red: 0.38, green: 0.06, blue: 0.14),
                    Color(red: 0.42, green: 0.07, blue: 0.12),
                    Color(red: 0.24, green: 0.05, blue: 0.09),
                    Color(red: 0.14, green: 0.04, blue: 0.07),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.46, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.48), SIMD2<Float>(0.60, 0.40), SIMD2<Float>(1.0, 0.48),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.54, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 1.0, green: 0.64, blue: 0.42),
                ridgeSecondary: Color(red: 1.0, green: 0.28, blue: 0.38),
                ambientAccent: Color(red: 0.90, green: 0.20, blue: 0.24),
                ambientCanvas: Color(red: 0.15, green: 0.05, blue: 0.07)
            )

        case .lateNight:
            // Midnight violet / neon orchid / abyssal indigo
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.26, green: 0.16, blue: 0.64),
                    Color(red: 0.56, green: 0.20, blue: 0.76),
                    Color(red: 0.12, green: 0.14, blue: 0.44),
                    Color(red: 0.36, green: 0.14, blue: 0.68),
                    Color(red: 0.20, green: 0.18, blue: 0.54),
                    Color(red: 0.10, green: 0.10, blue: 0.32),
                    Color(red: 0.12, green: 0.08, blue: 0.28),
                    Color(red: 0.08, green: 0.07, blue: 0.20),
                    Color(red: 0.05, green: 0.05, blue: 0.14),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.54, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.52), SIMD2<Float>(0.42, 0.46), SIMD2<Float>(1.0, 0.48),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.52, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 0.78, green: 0.54, blue: 1.0),
                ridgeSecondary: Color(red: 0.46, green: 0.56, blue: 0.98),
                ambientAccent: Color(red: 0.44, green: 0.22, blue: 0.74),
                ambientCanvas: Color(red: 0.07, green: 0.06, blue: 0.14)
            )

        case .chill:
            // Warm seafoam / botanical sage / deep pine teal
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.12, green: 0.64, blue: 0.50),
                    Color(red: 0.26, green: 0.76, blue: 0.62),
                    Color(red: 0.08, green: 0.38, blue: 0.42),
                    Color(red: 0.14, green: 0.56, blue: 0.48),
                    Color(red: 0.10, green: 0.46, blue: 0.46),
                    Color(red: 0.06, green: 0.24, blue: 0.30),
                    Color(red: 0.06, green: 0.28, blue: 0.26),
                    Color(red: 0.05, green: 0.18, blue: 0.20),
                    Color(red: 0.04, green: 0.10, blue: 0.13),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.48, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.48), SIMD2<Float>(0.54, 0.44), SIMD2<Float>(1.0, 0.52),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.46, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 0.62, green: 0.96, blue: 0.84),
                ridgeSecondary: Color(red: 0.36, green: 0.82, blue: 0.76),
                ambientAccent: Color(red: 0.16, green: 0.62, blue: 0.52),
                ambientCanvas: Color(red: 0.05, green: 0.11, blue: 0.11)
            )

        case .hype:
            // Electric magenta / hot coral / ultraviolet amethyst
            return EditorialPosterPalette(
                meshColors: [
                    Color(red: 0.92, green: 0.18, blue: 0.56),
                    Color(red: 0.98, green: 0.34, blue: 0.42),
                    Color(red: 0.52, green: 0.14, blue: 0.82),
                    Color(red: 0.96, green: 0.24, blue: 0.64),
                    Color(red: 0.74, green: 0.18, blue: 0.86),
                    Color(red: 0.34, green: 0.09, blue: 0.54),
                    Color(red: 0.42, green: 0.09, blue: 0.36),
                    Color(red: 0.24, green: 0.07, blue: 0.34),
                    Color(red: 0.12, green: 0.05, blue: 0.20),
                ],
                meshPoints: [
                    SIMD2<Float>(0.0, 0.0), SIMD2<Float>(0.52, 0.0), SIMD2<Float>(1.0, 0.0),
                    SIMD2<Float>(0.0, 0.46), SIMD2<Float>(0.46, 0.42), SIMD2<Float>(1.0, 0.54),
                    SIMD2<Float>(0.0, 1.0), SIMD2<Float>(0.56, 1.0), SIMD2<Float>(1.0, 1.0),
                ],
                ridgeHighlight: Color(red: 1.0, green: 0.62, blue: 0.84),
                ridgeSecondary: Color(red: 0.82, green: 0.48, blue: 1.0),
                ambientAccent: Color(red: 0.88, green: 0.22, blue: 0.62),
                ambientCanvas: Color(red: 0.14, green: 0.05, blue: 0.14)
            )
        }
    }
}

// MARK: - Static Fluid-Mesh Silk Canvas

/// GPU-lightweight layered fluid-mesh silk artwork using iOS 18 `MeshGradient` (3×3 control points)
/// with an automatic layered multi-radial fallback on iOS 17, silk luminance ridges, and contrast vignette.
/// Static rendering ensures locked 120fps carousel scrolling and automatically respects Reduce Motion.
struct EditorialFluidMeshArtworkView: View {
    let palette: EditorialPosterPalette

    var body: some View {
        ZStack {
            baseMeshLayer

            // Layered diagonal silk luminance ridge catching upper-left to mid-right light.
            EllipticalGradient(
                colors: [
                    palette.ridgeHighlight.opacity(0.40),
                    palette.ridgeSecondary.opacity(0.16),
                    Color.clear,
                ],
                center: UnitPoint(x: 0.26, y: 0.24),
                startRadiusFraction: 0.04,
                endRadiusFraction: 0.72
            )
            .blendMode(.plusLighter)

            // Secondary counter-fold silk wave near mid-right for organic fabric depth.
            EllipticalGradient(
                colors: [
                    palette.ridgeSecondary.opacity(0.28),
                    Color.clear,
                ],
                center: UnitPoint(x: 0.82, y: 0.52),
                startRadiusFraction: 0.02,
                endRadiusFraction: 0.56
            )
            .blendMode(.screen)

            // Subtle contrast vignette ensuring crisp WCAG AA legibility for white editorial type.
            LinearGradient(
                stops: [
                    .init(color: Color.black.opacity(0.16), location: 0.0),
                    .init(color: Color.black.opacity(0.06), location: 0.34),
                    .init(color: Color.black.opacity(0.28), location: 0.68),
                    .init(color: Color.black.opacity(0.68), location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        }
        .drawingGroup()
    }

    @ViewBuilder
    private var baseMeshLayer: some View {
        if #available(iOS 18.0, *) {
            MeshGradient(
                width: 3,
                height: 3,
                points: palette.meshPoints,
                colors: palette.meshColors,
                smoothsColors: true
            )
        } else {
            ZStack {
                LinearGradient(
                    colors: [
                        palette.meshColors[0],
                        palette.meshColors[4],
                        palette.meshColors[8],
                    ],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )

                RadialGradient(
                    colors: [palette.meshColors[1].opacity(0.85), Color.clear],
                    center: UnitPoint(x: 0.75, y: 0.18),
                    startRadius: 8,
                    endRadius: 210
                )

                RadialGradient(
                    colors: [palette.meshColors[3].opacity(0.75), Color.clear],
                    center: UnitPoint(x: 0.20, y: 0.58),
                    startRadius: 10,
                    endRadius: 200
                )
            }
        }
    }
}

// MARK: - Editorial Poster Card Component

/// Tall Apple Music-inspired fluid-mesh editorial poster card with `hum`'s corner mark,
/// centered bold display title, dynamic owned-artist roster, and 1-tap Liquid Glass Play button.
struct EditorialPosterCardView: View {
    enum Style: Sendable {
        case madeForYou
        case quickVibe

        var width: CGFloat {
            switch self {
            case .madeForYou: return 216
            case .quickVibe: return 176
            }
        }

        var height: CGFloat {
            switch self {
            case .madeForYou: return 272
            case .quickVibe: return 224
            }
        }

        var cornerRadius: CGFloat {
            switch self {
            case .madeForYou: return 22
            case .quickVibe: return 20
            }
        }

        var titleFontSize: CGFloat {
            switch self {
            case .madeForYou: return 31
            case .quickVibe: return 26
            }
        }
    }

    let title: String
    let subtitle: String
    let artistNames: [String]
    let palette: EditorialPosterPalette
    let style: Style
    var leadingBadgeSystemImage: String? = nil
    let isStarting: Bool
    let isPlayDisabled: Bool
    let onOpen: () -> Void
    let onPlay: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let rosterText = Self.formatArtistRoster(artistNames, fallbackSubtitle: subtitle)
        let displayTitle = Self.formatDisplayTitle(title)

        ZStack(alignment: .bottomTrailing) {
            Button {
                HumHaptics.lightTick()
                onOpen()
            } label: {
                ZStack {
                    EditorialFluidMeshArtworkView(palette: palette)

                    VStack(spacing: 0) {
                        // Top bar: optional subtle Vibe icon on left + signature `hum` mark on right.
                        HStack(alignment: .center, spacing: 6) {
                            if let leadingBadgeSystemImage {
                                Image(systemName: leadingBadgeSystemImage)
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(.white.opacity(0.90))
                                    .frame(width: 26, height: 26)
                                    .background(.white.opacity(0.16), in: Circle())
                                    .overlay {
                                        Circle()
                                            .strokeBorder(.white.opacity(0.24), lineWidth: 0.6)
                                    }
                            }

                            Spacer(minLength: 8)

                            humBrandMark
                        }

                        Spacer(minLength: 10)

                        // Bold centered editorial display title.
                        Text(displayTitle)
                            .font(.system(size: style.titleFontSize, weight: .heavy, design: .rounded))
                            .tracking(-0.6)
                            .lineSpacing(-3)
                            .foregroundStyle(.white)
                            .multilineTextAlignment(.center)
                            .lineLimit(2)
                            .minimumScaleFactor(0.74)
                            .shadow(color: .black.opacity(0.32), radius: 10, x: 0, y: 3)
                            .padding(.horizontal, 6)

                        Spacer(minLength: 10)

                        // Bottom owned-artist roster (leaving breathing room for bottom-right Play pill).
                        HStack(alignment: .bottom, spacing: 0) {
                            Text(rosterText)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.white.opacity(0.90))
                                .lineLimit(3)
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                                .shadow(color: .black.opacity(0.36), radius: 4, x: 0, y: 1)

                            Spacer(minLength: 48)
                        }
                    }
                    .padding(14)
                }
                .frame(width: style.width, height: style.height)
                .clipShape(RoundedRectangle(cornerRadius: style.cornerRadius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: style.cornerRadius, style: .continuous)
                        .strokeBorder(HumTheme.glassHighlightGradient, lineWidth: 0.9)
                }
                .shadow(color: .black.opacity(0.32), radius: 14, x: 0, y: 7)
            }
            .buttonStyle(PosterCardPressStyle(reduceMotion: reduceMotion))
            .accessibilityLabel("\(title). \(rosterText)")
            .accessibilityHint("Opens \(title)")

            // Floating Liquid Glass 1-tap Play button (44×44pt hit target).
            Button {
                HumHaptics.lightTick()
                onPlay()
            } label: {
                ZStack {
                    Circle()
                        .fill(.ultraThinMaterial)
                        .overlay {
                            Circle()
                                .fill(Color.white.opacity(0.14))
                        }
                        .overlay {
                            Circle()
                                .strokeBorder(Color.white.opacity(0.34), lineWidth: 0.85)
                        }
                        .frame(width: 38, height: 38)
                        .shadow(color: .black.opacity(0.32), radius: 8, x: 0, y: 3)

                    if isStarting {
                        ProgressView()
                            .tint(.white)
                            .scaleEffect(0.82)
                    } else {
                        Image(systemName: "play.fill")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(.white)
                            .offset(x: 1)
                    }
                }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isPlayDisabled || isStarting)
            .padding(6)
            .accessibilityLabel("Play \(title)")
        }
    }

    private var humBrandMark: some View {
        HStack(spacing: 4) {
            Image(systemName: "waveform")
                .font(.system(size: 11, weight: .bold))
            Text("hum")
                .font(.system(size: 13, weight: .bold, design: .rounded))
                .tracking(-0.3)
        }
        .foregroundStyle(.white.opacity(0.92))
        .shadow(color: .black.opacity(0.28), radius: 4, x: 0, y: 1)
        .accessibilityHidden(true)
    }

    // MARK: - Pure Formatting Helpers (`nonisolated` for Swift 6)

    nonisolated static func formatArtistRoster(_ artistNames: [String], fallbackSubtitle: String) -> String {
        let cleaned = artistNames
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard cleaned.count >= 2 else {
            return fallbackSubtitle
        }
        let featured = Array(cleaned.prefix(4))
        return "\(featured.joined(separator: ", ")), and more"
    }

    nonisolated static func formatDisplayTitle(_ title: String) -> String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let words = trimmed.split(separator: " ")
        if words.count == 2 {
            return "\(words[0])\n\(words[1])"
        }
        return trimmed
    }
}

private struct PosterCardPressStyle: ButtonStyle {
    let reduceMotion: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.975 : 1.0)
            .opacity(configuration.isPressed ? 0.93 : 1.0)
            .animation(
                reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.78),
                value: configuration.isPressed
            )
    }
}
