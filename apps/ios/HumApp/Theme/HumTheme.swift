import HumKit
import SwiftUI
import UIKit

// MARK: - Liquid Glass Design System Tokens

/// Dark-first Liquid Glass design tokens, radii, and spacing tuned for iPhone Air.
enum HumTheme {
    static let background = Color(red: 0.04, green: 0.045, blue: 0.06)
    static let elevatedSurface = Color(red: 0.10, green: 0.11, blue: 0.145)
    static let subtleBorder = Color.white.opacity(0.10)
    static let subtleDivider = Color.white.opacity(0.08)

    static let artworkRadius: CGFloat = 10
    static let cardRadius: CGFloat = 16
    static let heroRadius: CGFloat = 24
    static let pillRadius: CGFloat = 24

    static let horizontalPadding: CGFloat = 16
    static let sectionSpacing: CGFloat = 26

    /// Specular top-edge hairline gradient that gives Liquid Glass surfaces their crisp light catch.
    static var glassHighlightGradient: LinearGradient {
        LinearGradient(
            colors: [
                Color.white.opacity(0.28),
                Color.white.opacity(0.10),
                Color.white.opacity(0.03),
            ],
            startPoint: .top,
            endPoint: .bottom
        )
    }
}

/// Lightweight tactile feedback helper for swipe skips, playback toggles, and primary actions.
@MainActor
enum HumHaptics {
    private static let lightGenerator = UIImpactFeedbackGenerator(style: .light)
    private static let mediumGenerator = UIImpactFeedbackGenerator(style: .medium)
    private static let selectionGenerator = UISelectionFeedbackGenerator()

    static func lightTick() {
        lightGenerator.impactOccurred(intensity: 0.7)
    }

    static func mediumTick() {
        mediumGenerator.impactOccurred(intensity: 0.75)
    }

    static func selectionTick() {
        selectionGenerator.selectionChanged()
    }
}

// MARK: - Offline Availability Environment Snapshot (O(1) Scroll Lookups)

/// Immutable, `Sendable` snapshot of downloaded offline audio slots propagated via SwiftUI
/// `@Environment(\.offlineAvailability)` so scrolling `TrackRowView`s render `↓` badges in O(1)
/// with zero filesystem calls or actor hops.
struct OfflineAvailabilitySnapshot: Equatable, Sendable {
    static let empty = OfflineAvailabilitySnapshot(slotKeys: [], familyMode: false)

    let slotKeys: Set<String>
    let familyMode: Bool

    func isDownloaded(_ track: Track) -> Bool {
        guard !slotKeys.isEmpty,
              let requiredVariant = try? OfflineVariantGuard.requiredVariant(
                  for: track,
                  familyMode: familyMode
              )
        else {
            return false
        }
        return slotKeys.contains(OfflineStore.slotKey(trackId: track.id, variant: requiredVariant))
    }
}

private struct OfflineAvailabilityEnvironmentKey: EnvironmentKey {
    static let defaultValue: OfflineAvailabilitySnapshot = .empty
}

extension EnvironmentValues {
    var offlineAvailability: OfflineAvailabilitySnapshot {
        get { self[OfflineAvailabilityEnvironmentKey.self] }
        set { self[OfflineAvailabilityEnvironmentKey.self] = newValue }
    }
}

// MARK: - Liquid Glass Surfaces & Controls

/// Subtle translucent Liquid Glass card surface with top hairline light catch and soft depth shadow.
struct HumGlassCardModifier: ViewModifier {
    var cornerRadius: CGFloat = HumTheme.cardRadius
    var tint: Color = .clear
    var shadowRadius: CGFloat = 10

    func body(content: Content) -> some View {
        content
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .fill(.ultraThinMaterial)
                    if tint != .clear {
                        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                            .fill(tint)
                    }
                }
            }
            .overlay {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(HumTheme.glassHighlightGradient, lineWidth: 0.75)
            }
            .shadow(color: .black.opacity(0.24), radius: shadowRadius, x: 0, y: 5)
    }
}

extension View {
    func humGlassCard(
        cornerRadius: CGFloat = HumTheme.cardRadius,
        tint: Color = .clear,
        shadowRadius: CGFloat = 10
    ) -> some View {
        modifier(HumGlassCardModifier(cornerRadius: cornerRadius, tint: tint, shadowRadius: shadowRadius))
    }
}

/// Springy Liquid Glass pill button style for primary and secondary playback/navigation pills.
struct HumGlassPillButtonStyle: ButtonStyle {
    enum Emphasis {
        case prominent
        case glass
        case accentGlass
    }

    var emphasis: Emphasis = .glass
    var minHeight: CGFloat = 44

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(minHeight: minHeight)
            .background {
                switch emphasis {
                case .prominent:
                    Capsule(style: .continuous)
                        .fill(Color.accentColor)
                case .glass:
                    Capsule(style: .continuous)
                        .fill(.ultraThinMaterial)
                        .overlay {
                            Capsule(style: .continuous)
                                .fill(Color.white.opacity(0.06))
                        }
                case .accentGlass:
                    Capsule(style: .continuous)
                        .fill(.ultraThinMaterial)
                        .overlay {
                            Capsule(style: .continuous)
                                .fill(Color.accentColor.opacity(0.22))
                        }
                }
            }
            .overlay {
                Capsule(style: .continuous)
                    .strokeBorder(
                        emphasis == .prominent
                            ? Color.white.opacity(0.22)
                            : Color.white.opacity(0.16),
                        lineWidth: 0.75
                    )
            }
            .foregroundStyle(emphasis == .accentGlass ? Color.accentColor : Color.white)
            .scaleEffect(configuration.isPressed ? 0.965 : 1.0)
            .opacity(configuration.isPressed ? 0.88 : 1.0)
            .animation(.spring(response: 0.24, dampingFraction: 0.76), value: configuration.isPressed)
    }
}

/// Apple Music-inspired bold section header (`Title2.bold()`) with subtle `>` chevron and optional subtitle.
struct HumSectionHeader<Trailing: View>: View {
    let title: String
    var subtitle: String? = nil
    var showChevron: Bool = false
    var onTap: (() -> Void)? = nil
    @ViewBuilder var trailing: () -> Trailing

    init(
        title: String,
        subtitle: String? = nil,
        showChevron: Bool = false,
        onTap: (() -> Void)? = nil,
        @ViewBuilder trailing: @escaping () -> Trailing
    ) {
        self.title = title
        self.subtitle = subtitle
        self.showChevron = showChevron
        self.onTap = onTap
        self.trailing = trailing
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let onTap {
                Button(action: onTap) {
                    titleStack
                }
                .buttonStyle(.plain)
            } else {
                titleStack
            }

            Spacer(minLength: 8)

            trailing()
        }
        .padding(.horizontal, HumTheme.horizontalPadding)
    }

    private var titleStack: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                Text(title)
                    .font(.title2.bold())
                    .foregroundStyle(.primary)

                if showChevron || onTap != nil {
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.tertiary)
                }
            }

            if let subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

extension HumSectionHeader where Trailing == EmptyView {
    init(
        title: String,
        subtitle: String? = nil,
        showChevron: Bool = false,
        onTap: (() -> Void)? = nil
    ) {
        self.init(
            title: title,
            subtitle: subtitle,
            showChevron: showChevron,
            onTap: onTap,
            trailing: { EmptyView() }
        )
    }
}

// MARK: - Formatting & Domain Visual Mappings

enum HumFormatting {
    static func duration(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else {
            return "0:00"
        }
        let total = Int(seconds.rounded(.down))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let remainder = total % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, remainder)
        }
        return String(format: "%d:%02d", minutes, remainder)
    }

    static func trackCountLabel(_ count: Int) -> String {
        count == 1 ? "1 track" : "\(count) tracks"
    }

    static func albumCountLabel(_ count: Int) -> String {
        count == 1 ? "1 album" : "\(count) albums"
    }

    static func byteSize(_ bytes: Int64) -> String {
        let clamped = max(0, bytes)
        return ByteCountFormatter.string(fromByteCount: clamped, countStyle: .file)
    }

    static func artistDisplay(for track: Track) -> String {
        let primary = track.metadata.artist?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let primary, !primary.isEmpty {
            return primary
        }
        let albumArtist = track.metadata.albumArtist?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let albumArtist, !albumArtist.isEmpty {
            return albumArtist
        }
        return "Unknown Artist"
    }
}

extension ProfileAvatarColor {
    var swiftColor: Color {
        switch self {
        case .indigo: return .indigo
        case .emerald: return .green
        case .rose: return .pink
        case .amber: return .orange
        case .sky: return .cyan
        case .violet: return .purple
        case .teal: return .teal
        case .coral: return .red
        }
    }
}

extension PlaylistCoverPreset {
    var gradientColors: [Color] {
        switch self {
        case .sunset:
            return [Color(red: 0.94, green: 0.36, blue: 0.28), Color(red: 0.62, green: 0.16, blue: 0.42)]
        case .ocean:
            return [Color(red: 0.12, green: 0.48, blue: 0.78), Color(red: 0.08, green: 0.24, blue: 0.52)]
        case .midnight:
            return [Color(red: 0.18, green: 0.20, blue: 0.42), Color(red: 0.08, green: 0.09, blue: 0.18)]
        case .emerald:
            return [Color(red: 0.10, green: 0.62, blue: 0.46), Color(red: 0.06, green: 0.32, blue: 0.28)]
        case .rose:
            return [Color(red: 0.86, green: 0.24, blue: 0.48), Color(red: 0.48, green: 0.12, blue: 0.30)]
        case .amber:
            return [Color(red: 0.92, green: 0.58, blue: 0.14), Color(red: 0.58, green: 0.28, blue: 0.08)]
        case .violet:
            return [Color(red: 0.52, green: 0.28, blue: 0.86), Color(red: 0.24, green: 0.14, blue: 0.48)]
        case .slate:
            return [Color(red: 0.30, green: 0.36, blue: 0.44), Color(red: 0.14, green: 0.18, blue: 0.24)]
        }
    }
}

extension VibeIcon {
    var systemImageName: String {
        switch self {
        case .car: return "car.fill"
        case .plane: return "airplane"
        case .brain: return "brain.head.profile"
        case .dumbbell: return "figure.strengthtraining.traditional"
        case .moon: return "moon.stars.fill"
        case .coffee: return "cup.and.saucer.fill"
        case .flame: return "flame.fill"
        }
    }
}

/// Clean `E` advisory badge rendered for explicit `Track`s.
struct ContentRatingBadgeView: View {
    var body: some View {
        Text("E")
            .font(.system(size: 9.5, weight: .bold, design: .rounded))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
            .padding(.vertical, 1.5)
            .background(Color.white.opacity(0.11), in: RoundedRectangle(cornerRadius: 3.5, style: .continuous))
            .accessibilityLabel("Explicit")
    }
}

/// Efficient downsampled disk- and `NSCache`-backed square `Artwork` view delegating directly to
/// `HumRemoteImage` for instant frame-0 memory hits and off-main-thread ImageIO decoding.
struct ArtworkImageView: View {
    let artworkHash: String?
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let size: CGFloat
    var cornerRadius: CGFloat = 8
    var fallbackSystemImage: String = "music.note"

    var body: some View {
        let resolvedSource: HumRemoteImageSource? = artworkHash
            .flatMap { $0.isEmpty ? nil : .artwork(hash: $0, square: true) }

        HumRemoteImage(
            source: resolvedSource,
            cache: cache,
            fetcher: fetcher,
            size: size,
            cornerRadius: cornerRadius,
            isCircular: false,
            fallbackSystemImage: fallbackSystemImage,
            strokeOpacity: cornerRadius > 0 ? 0.08 : 0
        )
    }
}

/// Circular real `ArtistMedia` portrait view (`GET /api/artists/:name/portrait`) with smooth
/// fallback to the artist's cached album `Artwork` and a crisp circular `music.mic` placeholder.
struct ArtistPortraitView: View {
    let artistName: String
    let fallbackArtworkHash: String?
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let size: CGFloat

    var body: some View {
        HumRemoteImage(
            source: .artistPortrait(artistName: artistName, fallbackArtworkHash: fallbackArtworkHash),
            cache: cache,
            fetcher: fetcher,
            size: size,
            isCircular: true,
            fallbackSystemImage: "music.mic",
            strokeOpacity: 0.14
        )
    }
}

/// Cover tile for manual `Playlist`s supporting mosaic (2x2), curated gradient preset, or custom cover.
struct PlaylistCoverView: View {
    let playlist: Playlist
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let size: CGFloat
    var cornerRadius: CGFloat = 10

    var body: some View {
        Group {
            if playlist.coverStyle == .custom, let customHash = playlist.coverImageHash {
                ArtworkImageView(
                    artworkHash: customHash,
                    cache: cache,
                    fetcher: fetcher,
                    size: size,
                    cornerRadius: cornerRadius,
                    fallbackSystemImage: "music.note.list"
                )
            } else if playlist.coverStyle == .gradient || playlist.mosaicArtworkHashes.isEmpty {
                let preset = playlist.coverPreset ?? .midnight
                LinearGradient(
                    colors: preset.gradientColors,
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .overlay {
                    Image(systemName: "music.note.list")
                        .font(.system(size: max(16, size * 0.34), weight: .semibold))
                        .foregroundStyle(.white.opacity(0.9))
                }
                .frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.75)
                }
            } else if playlist.mosaicArtworkHashes.count >= 4 {
                let tileSize = size / 2
                VStack(spacing: 0) {
                    HStack(spacing: 0) {
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[0], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[1], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                    }
                    HStack(spacing: 0) {
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[2], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[3], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                    }
                }
                .frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.10), lineWidth: 0.75)
                }
            } else {
                ArtworkImageView(
                    artworkHash: playlist.mosaicArtworkHashes.first,
                    cache: cache,
                    fetcher: fetcher,
                    size: size,
                    cornerRadius: cornerRadius,
                    fallbackSystemImage: "music.note.list"
                )
            }
        }
    }
}
