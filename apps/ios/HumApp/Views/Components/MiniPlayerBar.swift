import HumKit
import SwiftUI

/// Persistent Mini-Player bar docked directly above the tab bar whenever a `Track` is active.
/// Displays square artwork, title/artist, play/pause, next track, and opens the Now Playing sheet on tap.
struct MiniPlayerBar: View {
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let onExpandNowPlaying: () -> Void

    var body: some View {
        if let currentTrack = audioEngine.currentTrack {
            VStack(spacing: 0) {
                GeometryReader { proxy in
                    let progress = audioEngine.durationSeconds > 0
                        ? min(1, max(0, audioEngine.currentTimeSeconds / audioEngine.durationSeconds))
                        : 0
                    ZStack(alignment: .leading) {
                        Rectangle()
                            .fill(Color.primary.opacity(0.08))
                        Rectangle()
                            .fill(Color.accentColor)
                            .frame(width: proxy.size.width * progress)
                    }
                }
                .frame(height: 2)

                HStack(spacing: 10) {
                    Button(action: onExpandNowPlaying) {
                        HStack(spacing: 10) {
                            ArtworkImageView(
                                artworkHash: currentTrack.artworkHash,
                                cache: artworkCache,
                                fetcher: fetcher,
                                size: 44,
                                cornerRadius: 8
                            )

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
                                        .background(Color.accentColor.opacity(0.16), in: Capsule())
                                        .accessibilityLabel("Sleep Timer: \(timerLabel)")
                                    }
                                }

                                if let djSet = audioEngine.dj.currentSet, audioEngine.dj.isActive {
                                    Text("hum DJ · \(djSet.headline)")
                                        .font(.caption)
                                        .foregroundStyle(.tint)
                                        .lineLimit(1)
                                } else {
                                    Text(HumFormatting.artistDisplay(for: currentTrack))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }

                            Spacer(minLength: 4)
                        }
                        .frame(minHeight: 48, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Now Playing: \(currentTrack.metadata.title) by \(HumFormatting.artistDisplay(for: currentTrack))")
                    .accessibilityHint("Double tap to open Now Playing")

                    Button {
                        audioEngine.togglePlayPause()
                    } label: {
                        Image(systemName: audioEngine.isPlaying ? "pause.fill" : "play.fill")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(audioEngine.isPlaying ? "Pause" : "Play")

                    Button {
                        audioEngine.nextTrack()
                    } label: {
                        Image(systemName: "forward.fill")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(canSkipNext ? Color.primary : Color.secondary.opacity(0.4))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSkipNext)
                    .accessibilityLabel("Next Track")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
            }
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.75)
            }
            .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 4)
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
        }
    }

    private var canSkipNext: Bool {
        audioEngine.queue.state.canAdvance(reason: .manual)
    }
}
