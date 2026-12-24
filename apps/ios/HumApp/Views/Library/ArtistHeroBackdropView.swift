import HumKit
import SwiftUI

// MARK: - Scroll Offset Tracking

struct EditorialScrollOffsetKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

// MARK: - Floating Liquid Glass Editorial Header

/// Floating Liquid Glass `<` back and `•••` header pills hovering cleanly over full-bleed
/// Artist and Album heroes, transitioning smoothly into a frosted navigation bar title on scroll.
struct EditorialFloatingHeaderBar<TrailingMenuContent: View>: View {
    let title: String
    let collapseProgress: CGFloat
    let onBack: () -> Void
    @ViewBuilder let trailingMenu: () -> TrailingMenuContent

    var body: some View {
        HStack(spacing: 12) {
            Button {
                HumHaptics.lightTick()
                onBack()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 38, height: 38)
                    .background(.ultraThinMaterial, in: Circle())
                    .overlay {
                        Circle()
                            .strokeBorder(Color.white.opacity(0.24), lineWidth: 0.75)
                    }
                    .shadow(color: .black.opacity(0.28), radius: 8, x: 0, y: 3)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back")

            Text(title)
                .font(.headline.weight(.semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .opacity(Double(collapseProgress))
                .offset(y: (1 - collapseProgress) * 6)
                .accessibilityHidden(collapseProgress < 0.25)

            Menu {
                trailingMenu()
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 38, height: 38)
                    .background(.ultraThinMaterial, in: Circle())
                    .overlay {
                        Circle()
                            .strokeBorder(Color.white.opacity(0.24), lineWidth: 0.75)
                    }
                    .shadow(color: .black.opacity(0.28), radius: 8, x: 0, y: 3)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More options for \(title)")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .background {
            Rectangle()
                .fill(.ultraThinMaterial)
                .overlay(alignment: .bottom) {
                    Rectangle()
                        .fill(Color.white.opacity(0.10))
                        .frame(height: 0.5)
                }
                .opacity(Double(collapseProgress))
                .ignoresSafeArea(edges: .top)
        }
    }
}

// MARK: - Editorial Hero Image with Smooth Cinematic Ken Burns Motion

/// Full-bleed high-resolution hero image loaded off the main thread via `ArtworkCache` with
/// cached on-device Apple Vision face-aware top-safe framing and subtle Ken Burns motion
/// (respecting Reduce Motion and `scenePhase`).
struct EditorialHeroPhotoView: View {
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    let primaryURL: URL?
    let fallbackArtistName: String?
    let fallbackArtworkHash: String?
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let accentColor: Color
    let width: CGFloat
    let height: CGFloat
    var baseHeight: CGFloat = 490
    var ambientCanvasColor: Color = HumTheme.background
    var topSafeInset: CGFloat = HeroFocalFraming.defaultTopSafeInset
    var enableKenBurns: Bool = true
    var focalPointDetector: HeroFocalPointDetector = .shared

    @State private var loadedImage: DecodedArtworkImage?
    @State private var loadedKey: String?
    @State private var detectedFaces: [NormalizedFaceBox]?
    @State private var detectedFacesKey: String?
    @State private var kenBurnsExpanded = false

    var body: some View {
        // Compute a stable quantized pixel target from resting dimensions (`baseHeight`) rather than
        // stretchy pull-down `height` so pull-to-stretch never invalidates `taskKey` or re-decodes.
        let rawPixels = Int((max(width, baseHeight) * max(1, displayScale)).rounded(.up))
        let quantizedPixels = ((rawPixels + 63) / 64) * 64
        let pixelTarget = min(1440, max(480, quantizedPixels))
        let taskKey = "\(primaryURL?.absoluteString ?? "none")|\(fallbackArtistName ?? "")|\(fallbackArtworkHash ?? "")|\(pixelTarget)"
        let focalKey = resolvedFocalCacheKey(fallbackTaskKey: taskKey)

        let cachedFaces: [NormalizedFaceBox] = {
            if detectedFacesKey == focalKey, let detectedFaces {
                return detectedFaces
            }
            return focalPointDetector.cachedFaceBoxes(forKey: focalKey) ?? []
        }()

        let framing: HeroFocalFraming = {
            guard let loadedImage, loadedKey == taskKey else {
                return .noFaceFallback
            }
            return HeroFocalPointDetector.computeFraming(
                imageSize: CGSize(width: loadedImage.pixelWidth, height: loadedImage.pixelHeight),
                heroSize: CGSize(width: width, height: baseHeight),
                topSafeInset: topSafeInset,
                faces: cachedFaces
            )
        }()

        ZStack {
            // Rich ambient gradient base matched to `ambientCanvasColor` so hero never flashes
            // black or exposes a harsh edge behind top-safe-shifted portraits.
            LinearGradient(
                colors: [
                    ambientCanvasColor,
                    accentColor.opacity(0.52),
                    ambientCanvasColor,
                ],
                startPoint: .top,
                endPoint: .bottom
            )

            if let loadedImage, loadedKey == taskKey {
                let imageWidth = max(1, CGFloat(loadedImage.pixelWidth))
                let imageHeight = max(1, CGFloat(loadedImage.pixelHeight))
                let fillScale = max(width / imageWidth, height / imageHeight)
                let renderedHeight = imageHeight * fillScale
                let verticalOverflow = max(0, renderedHeight - height)

                // SwiftUI's centered `.fill` places the image at verticalAnchor = 0.5.
                // Shifting by `(0.5 - framing.verticalAnchor) * verticalOverflow` aligns to `verticalAnchor`.
                let anchorOffsetY = (0.5 - framing.verticalAnchor) * verticalOverflow
                let topSafeOffsetY = framing.needsTopSafeFeather ? framing.safeTopOffsetRatio * baseHeight : 0

                // Tighten Ken Burns vertical drift when a face is detected so motion never drifts
                // upward into the Dynamic Island or floating header pills.
                let kenBurnsScale: CGFloat = effectiveKenBurnsActive
                    ? (kenBurnsExpanded ? (framing.hasDetectedFace ? 1.05 : 1.075) : 1.0)
                    : 1.0
                let kenBurnsX: CGFloat = effectiveKenBurnsActive
                    ? (kenBurnsExpanded ? (framing.hasDetectedFace ? -5 : -8) : (framing.hasDetectedFace ? 5 : 8))
                    : 0
                let kenBurnsY: CGFloat = effectiveKenBurnsActive
                    ? (framing.hasDetectedFace
                        ? (kenBurnsExpanded ? 4 : 0)
                        : (kenBurnsExpanded ? -6 : 4))
                    : 0

                Image(decorative: loadedImage.cgImage, scale: max(1, displayScale))
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fill)
                    .frame(width: width, height: height)
                    .scaleEffect(kenBurnsScale)
                    .offset(
                        x: kenBurnsX,
                        y: anchorOffsetY + topSafeOffsetY + kenBurnsY
                    )
                    .transition(.opacity)
                    .onAppear {
                        startKenBurnsIfNeeded()
                    }
                    .onDisappear {
                        kenBurnsExpanded = false
                    }
                    .onChange(of: effectiveKenBurnsActive) { _, isActive in
                        if isActive {
                            startKenBurnsIfNeeded()
                        } else {
                            kenBurnsExpanded = false
                        }
                    }

                // Soft upper ambient feather dissolves the shifted top edge of tightly cropped
                // portraits seamlessly into the area behind the Dynamic Island & floating pills.
                if framing.needsTopSafeFeather {
                    VStack(spacing: 0) {
                        LinearGradient(
                            stops: [
                                .init(color: ambientCanvasColor, location: 0.0),
                                .init(color: ambientCanvasColor.opacity(0.96), location: 0.44),
                                .init(color: ambientCanvasColor.opacity(0.68), location: 0.72),
                                .init(color: Color.clear, location: 1.0),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        .frame(height: max(128, topSafeOffsetY + 72))

                        Spacer(minLength: 0)
                    }
                    .allowsHitTesting(false)
                }
            }
        }
        .frame(width: width, height: height)
        .clipped()
        .task(id: taskKey) {
            await loadBackdrop(taskKey: taskKey, focalKey: focalKey, maxPixelSize: pixelTarget)
        }
    }

    private var effectiveKenBurnsActive: Bool {
        enableKenBurns && !reduceMotion && scenePhase == .active
    }

    private func resolvedFocalCacheKey(fallbackTaskKey: String) -> String {
        if let primaryURL {
            return "url:\(primaryURL.absoluteString)"
        }
        if let fallbackArtistName, !fallbackArtistName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "artist:\(fallbackArtistName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())"
        }
        if let fallbackArtworkHash, !fallbackArtworkHash.isEmpty {
            return "art:\(fallbackArtworkHash.lowercased())"
        }
        return fallbackTaskKey
    }

    private func startKenBurnsIfNeeded() {
        guard effectiveKenBurnsActive else { return }
        kenBurnsExpanded = false
        withAnimation(.easeInOut(duration: 16.0).repeatForever(autoreverses: true)) {
            kenBurnsExpanded = true
        }
    }

    private func loadBackdrop(taskKey: String, focalKey: String, maxPixelSize: Int) async {
        var resolved: DecodedArtworkImage?

        if let primaryURL {
            if let cached = cache.cachedRemoteThumbnail(forURL: primaryURL, maxPixelSize: maxPixelSize) {
                resolved = cached
            } else if let remoteFetcher = fetcher as? RemoteImageDataFetching {
                resolved = await cache.remoteThumbnail(
                    forURL: primaryURL,
                    maxPixelSize: maxPixelSize,
                    fetcher: remoteFetcher
                )
            }
        }

        if resolved == nil, let fallbackArtistName, !fallbackArtistName.isEmpty {
            if let cachedPortrait = cache.cachedArtistPortrait(forArtist: fallbackArtistName, maxPixelSize: maxPixelSize) {
                resolved = cachedPortrait
            } else if !cache.isArtistPortraitKnownMissing(forArtist: fallbackArtistName),
                      let portraitFetcher = fetcher as? ArtistPortraitFetching
            {
                resolved = await cache.artistPortrait(
                    forArtist: fallbackArtistName,
                    maxPixelSize: maxPixelSize,
                    fetcher: portraitFetcher
                )
            }
        }

        if resolved == nil, let fallbackArtworkHash, !fallbackArtworkHash.isEmpty {
            if let cachedArt = cache.cachedThumbnail(forHash: fallbackArtworkHash, maxPixelSize: maxPixelSize, square: false) {
                resolved = cachedArt
            } else {
                resolved = await cache.thumbnail(
                    forHash: fallbackArtworkHash,
                    maxPixelSize: maxPixelSize,
                    fetcher: fetcher,
                    square: false
                )
            }
        }

        guard !Task.isCancelled else { return }

        // Apply cached face boxes synchronously before presenting the image so repeat visits
        // open on frame 0 with zero framing shift.
        let cachedFaces = focalPointDetector.cachedFaceBoxes(forKey: focalKey)
        withAnimation(.easeOut(duration: 0.28)) {
            if let cachedFaces {
                detectedFaces = cachedFaces
                detectedFacesKey = focalKey
            }
            loadedImage = resolved
            loadedKey = resolved != nil ? taskKey : nil
        }

        guard let resolved, cachedFaces == nil else {
            return
        }

        let faces = await focalPointDetector.detectFaces(in: resolved, cacheKey: focalKey)
        guard !Task.isCancelled else { return }
        withAnimation(.easeOut(duration: 0.28)) {
            detectedFaces = faces
            detectedFacesKey = focalKey
        }
    }
}

// MARK: - Artist Wordmark or Expressive Title

/// Renders the artist's cached transparent `wordmark` when available, gracefully falling back
/// to centered expressive editorial typography with zero flicker.
struct ArtistHeroIdentityTitleView: View {
    @Environment(\.displayScale) private var displayScale

    let artistName: String
    let wordmarkURL: URL?
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?

    @State private var wordmarkImage: DecodedArtworkImage?
    @State private var loadedURLString: String?

    var body: some View {
        Group {
            if let wordmarkURL,
               let wordmarkImage,
               loadedURLString == wordmarkURL.absoluteString
            {
                Image(decorative: wordmarkImage.cgImage, scale: max(1, displayScale))
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .frame(maxWidth: 280, maxHeight: 68)
                    .shadow(color: .black.opacity(0.55), radius: 12, x: 0, y: 4)
                    .accessibilityLabel(artistName)
                    .accessibilityAddTraits(.isHeader)
            } else {
                Text(artistName)
                    .font(.system(size: 36, weight: .bold, design: .default))
                    .tracking(-0.4)
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.68)
                    .shadow(color: .black.opacity(0.45), radius: 10, x: 0, y: 3)
                    .accessibilityAddTraits(.isHeader)
            }
        }
        .task(id: wordmarkURL?.absoluteString ?? "none") {
            await loadWordmarkIfNeeded()
        }
    }

    private func loadWordmarkIfNeeded() async {
        guard let wordmarkURL else {
            wordmarkImage = nil
            loadedURLString = nil
            return
        }

        let targetPixels = Int((300 * max(1, displayScale)).rounded(.up))
        if let cached = cache.cachedRemoteThumbnail(forURL: wordmarkURL, maxPixelSize: targetPixels) {
            wordmarkImage = cached
            loadedURLString = wordmarkURL.absoluteString
            return
        }

        guard let remoteFetcher = fetcher as? RemoteImageDataFetching else {
            return
        }
        let loaded = await cache.remoteThumbnail(
            forURL: wordmarkURL,
            maxPixelSize: targetPixels,
            fetcher: remoteFetcher
        )
        guard !Task.isCancelled else { return }
        withAnimation(.easeOut(duration: 0.2)) {
            wordmarkImage = loaded
            loadedURLString = loaded != nil ? wordmarkURL.absoluteString : nil
        }
    }
}

/// Subtle tactile spring press style for prominent hero Play capsules across Artist and Album pages.
struct EditorialSpringPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.96 : 1.0)
            .opacity(configuration.isPressed ? 0.9 : 1.0)
            .animation(.spring(response: 0.24, dampingFraction: 0.76), value: configuration.isPressed)
    }
}
