import HumKit
import SwiftUI

/// Floating iOS 26-inspired Liquid Glass Mini-Player pill hovering cleanly above the tab bar:
/// - `ultraThinMaterial` glass pill with top specular hairline, soft elevation shadow, and ambient
///   tint extracted from the active `Track`'s `Artwork`.
/// - Bottom-edge progress hairline, tap-to-expand Now Playing sheet, Play/Pause, Next Track, and
///   horizontal swipe-left/right to skip tracks with subtle haptic ticks.
struct MiniPlayerBar: View {
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let onExpandNowPlaying: () -> Void

    @State private var ambientColor: Color = ArtworkAmbientColor.defaultAccent
    @State private var dragOffsetX: CGFloat = 0
    @State private var didTriggerDragHaptic = false

    private static let swipeSkipThreshold: CGFloat = 54
    private static let maxRubberBandOffset: CGFloat = 68

    var body: some View {
        if let currentTrack = audioEngine.currentTrack {
            ZStack(alignment: .bottom) {
                HStack(spacing: 10) {
                    Button {
                        HumHaptics.lightTick()
                        onExpandNowPlaying()
                    } label: {
                        HStack(spacing: 11) {
                            ArtworkImageView(
                                artworkHash: currentTrack.artworkHash,
                                cache: artworkCache,
                                fetcher: fetcher,
                                size: 42,
                                cornerRadius: 10
                            )
                            .shadow(color: .black.opacity(0.28), radius: 6, x: 0, y: 2)

                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 5) {
                                    Text(currentTrack.metadata.title)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)

                                    if currentTrack.isExplicit {
                                        ContentRatingBadgeView()
                                    }

                                    if let timerLabel = audioEngine.sleepTimer.snapshot.label,
                                       audioEngine.sleepTimer.snapshot.isActive
                                    {
                                        HStack(spacing: 3) {
                                            Image(systemName: "moon.zzz.fill")
                                                .font(.system(size: 9, weight: .semibold))
                                            Text(timerLabel)
                                                .font(.caption2.weight(.semibold).monospacedDigit())
                                        }
                                        .foregroundStyle(Color.accentColor)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Color.accentColor.opacity(0.18), in: Capsule())
                                        .accessibilityLabel("Sleep Timer: \(timerLabel)")
                                    }
                                }

                                if let djSet = audioEngine.dj.currentSet, audioEngine.dj.isActive {
                                    HStack(spacing: 4) {
                                        Image(systemName: "sparkles")
                                            .font(.system(size: 9, weight: .bold))
                                        Text("hum DJ · \(djSet.headline)")
                                            .font(.caption.weight(.medium))
                                            .lineLimit(1)
                                    }
                                    .foregroundStyle(Color.accentColor)
                                } else {
                                    Text(HumFormatting.artistDisplay(for: currentTrack))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }

                            Spacer(minLength: 2)
                        }
                        .frame(minHeight: 46, alignment: .leading)
                        .contentShape(Rectangle())
                        .offset(x: dragOffsetX * 0.45)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Now Playing: \(currentTrack.metadata.title) by \(HumFormatting.artistDisplay(for: currentTrack))")
                    .accessibilityHint("Double tap to open Now Playing, or swipe left or right to skip tracks")

                    HStack(spacing: 2) {
                        Button {
                            HumHaptics.lightTick()
                            audioEngine.togglePlayPause()
                        } label: {
                            Image(systemName: audioEngine.isPlaying ? "pause.fill" : "play.fill")
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(.primary)
                                .contentTransition(.symbolEffect(.replace))
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(audioEngine.isPlaying ? "Pause" : "Play")

                        Button {
                            HumHaptics.selectionTick()
                            audioEngine.nextTrack()
                        } label: {
                            Image(systemName: "forward.fill")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(canSkipNext ? Color.primary : Color.secondary.opacity(0.36))
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!canSkipNext)
                        .accessibilityLabel("Next Track")
                    }
                }
                .padding(.leading, 10)
                .padding(.trailing, 6)
                .padding(.top, 7)
                .padding(.bottom, 9)

                // Clean bottom progress hairline nested inside the floating glass pill
                GeometryReader { proxy in
                    let progress = audioEngine.durationSeconds > 0
                        ? min(1, max(0, audioEngine.currentTimeSeconds / audioEngine.durationSeconds))
                        : 0
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(Color.white.opacity(0.12))
                        Capsule()
                            .fill(
                                LinearGradient(
                                    colors: [Color.white.opacity(0.92), Color.accentColor.opacity(0.95)],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )
                            .frame(width: max(progress > 0 ? 4 : 0, proxy.size.width * progress))
                    }
                }
                .frame(height: 2.5)
                .padding(.horizontal, 18)
                .padding(.bottom, 2.5)
            }
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius: HumTheme.pillRadius, style: .continuous)
                        .fill(.ultraThinMaterial)

                    LinearGradient(
                        colors: [
                            ambientColor.opacity(0.36),
                            ambientColor.opacity(0.16),
                            Color.black.opacity(0.10),
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: HumTheme.pillRadius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: HumTheme.pillRadius, style: .continuous)
                    .strokeBorder(HumTheme.glassHighlightGradient, lineWidth: 0.85)
            }
            .shadow(color: .black.opacity(0.36), radius: 16, x: 0, y: 8)
            .shadow(color: ambientColor.opacity(0.22), radius: 10, x: 0, y: 3)
            .offset(x: dragOffsetX * 0.22)
            .gesture(horizontalSwipeGesture)
            .padding(.horizontal, 12)
            .padding(.top, 4)
            .padding(.bottom, 8)
            .animation(.easeInOut(duration: 0.45), value: ambientColor)
            .task(id: currentTrack.artworkHash) {
                await refreshAmbientTint(forHash: currentTrack.artworkHash)
            }
        }
    }

    // MARK: - Horizontal Swipe-to-Skip Gesture

    private var horizontalSwipeGesture: some Gesture {
        DragGesture(minimumDistance: 18, coordinateSpace: .local)
            .onChanged { value in
                let dx = value.translation.width
                let dy = value.translation.height
                guard abs(dx) > abs(dy) * 1.15 else { return }

                let clamped = max(-Self.maxRubberBandOffset, min(Self.maxRubberBandOffset, dx))
                let resistance = 1.0 - (abs(clamped) / (Self.maxRubberBandOffset * 2.2))
                dragOffsetX = clamped * resistance

                let crossedThreshold = abs(dx) >= Self.swipeSkipThreshold
                if crossedThreshold && !didTriggerDragHaptic {
                    didTriggerDragHaptic = true
                    HumHaptics.selectionTick()
                } else if !crossedThreshold && didTriggerDragHaptic {
                    didTriggerDragHaptic = false
                }
            }
            .onEnded { value in
                let dx = value.translation.width
                let dy = value.translation.height
                let predictedDx = value.predictedEndTranslation.width
                let isHorizontal = abs(dx) > abs(dy) * 1.1

                if isHorizontal {
                    if (dx <= -Self.swipeSkipThreshold || predictedDx <= -96), canSkipNext {
                        if !didTriggerDragHaptic {
                            HumHaptics.selectionTick()
                        }
                        audioEngine.nextTrack()
                    } else if (dx >= Self.swipeSkipThreshold || predictedDx >= 96), canSkipPrevious {
                        if !didTriggerDragHaptic {
                            HumHaptics.selectionTick()
                        }
                        audioEngine.previousTrack()
                    }
                }

                didTriggerDragHaptic = false
                withAnimation(.spring(response: 0.34, dampingFraction: 0.78)) {
                    dragOffsetX = 0
                }
            }
    }

    // MARK: - Helpers

    private var canSkipNext: Bool {
        audioEngine.queue.state.canAdvance(reason: .manual)
    }

    private var canSkipPrevious: Bool {
        audioEngine.currentTrack != nil
    }

    private func refreshAmbientTint(forHash hash: String?) async {
        if let cached = ArtworkAmbientColor.cachedAccentColor(forHash: hash) {
            ambientColor = cached
            return
        }
        let resolved = await ArtworkAmbientColor.resolveAccentColor(
            forHash: hash,
            cache: artworkCache,
            fetcher: fetcher
        )
        guard !Task.isCancelled else { return }
        ambientColor = resolved
    }
}
