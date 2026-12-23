import HumKit
import SwiftUI

/// Reusable 1-tap **Download for Offline** control for `Playlist`, `SmartPlaylist`, `Vibe`, and Album
/// detail headers with live progress bar, Pause/Resume/Cancel, quality picker (`high` 256k / `compact` 128k),
/// and 1-tap Remove Download.
struct OfflineDownloadControlView: View {
    let bundleId: String
    let kind: OfflineBundleKind
    let sourceId: String
    let name: String
    let subtitle: String?
    let artworkHash: String?
    let tracks: [Track]
    let defaultQuality: AudioQualityTier
    let familyMode: Bool
    let downloadManager: OfflineDownloadManager?

    @State private var isConfirmingRemove = false

    private var storedBundle: StoredOfflineBundle? {
        downloadManager?.bundle(forId: bundleId)
    }

    private var progress: OfflineBundleProgress? {
        downloadManager?.progress(forBundleId: bundleId)
    }

    var body: some View {
        if let downloadManager {
            Group {
                if let bundle = storedBundle {
                    activeOrSavedView(bundle: bundle, manager: downloadManager)
                } else {
                    notDownloadedView(manager: downloadManager)
                }
            }
            .confirmationDialog(
                "Remove Offline Download?",
                isPresented: $isConfirmingRemove,
                titleVisibility: .visible
            ) {
                Button("Remove Download", role: .destructive) {
                    Task { await downloadManager.deleteBundle(id: bundleId) }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Tracks shared with other offline downloads will stay on your iPhone.")
            }
        }
    }

    // MARK: - States

    private func notDownloadedView(manager: OfflineDownloadManager) -> some View {
        HStack(spacing: 8) {
            Button {
                startDownload(manager: manager, quality: defaultQuality)
            } label: {
                Label("Download for Offline", systemImage: "arrow.down.circle")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.bordered)
            .disabled(tracks.isEmpty)

            Menu {
                Button {
                    startDownload(manager: manager, quality: .high)
                } label: {
                    Label("Download High (256k AAC)", systemImage: "hifispeaker")
                }

                Button {
                    startDownload(manager: manager, quality: .compact)
                } label: {
                    Label("Download Compact (128k AAC)", systemImage: "internaldrive")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.title3)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.bordered)
            .disabled(tracks.isEmpty)
            .accessibilityLabel("Choose offline download quality")
        }
    }

    @ViewBuilder
    private func activeOrSavedView(
        bundle: StoredOfflineBundle,
        manager: OfflineDownloadManager
    ) -> some View {
        let state = progress?.state ?? bundle.status
        let fraction = progress?.fractionCompleted ?? bundle.completionFraction
        let completed = progress?.completedTracks ?? bundle.cachedTrackIds.count
        let total = max(bundle.trackIds.count, progress?.totalTracks ?? 0)

        VStack(alignment: .leading, spacing: 8) {
            switch state {
            case .downloading, .pending:
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text("Downloading \(completed)/\(total)")
                                .font(.subheadline.weight(.semibold).monospacedDigit())
                            Text("· \(qualityShortLabel(bundle.qualityTier))")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        ProgressView(value: fraction)
                            .tint(.accentColor)
                    }

                    Button {
                        Task { await manager.pauseBundle(id: bundleId) }
                    } label: {
                        Image(systemName: "pause.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel("Pause offline download")

                    Button(role: .destructive) {
                        Task { await manager.cancelBundle(id: bundleId) }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel("Cancel offline download")
                }

            case .paused:
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Paused · \(completed)/\(total) tracks")
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(.secondary)
                        ProgressView(value: fraction)
                            .tint(.secondary)
                    }

                    Button {
                        Task { await manager.resumeBundle(id: bundleId) }
                    } label: {
                        Image(systemName: "play.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityLabel("Resume offline download")

                    Button(role: .destructive) {
                        Task { await manager.cancelBundle(id: bundleId) }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel("Cancel offline download")
                }

            case .ready:
                HStack(spacing: 10) {
                    Image(systemName: "arrow.down.circle.fill")
                        .font(.title3)
                        .foregroundStyle(.green)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text("Downloaded")
                                .font(.subheadline.weight(.semibold))
                            if bundle.familyModeVariant == .clean {
                                Text("Family")
                                    .font(.caption2.weight(.semibold))
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.green.opacity(0.18), in: Capsule())
                            }
                        }
                        Text("\(qualityShortLabel(bundle.qualityTier)) · \(HumFormatting.byteSize(bundle.downloadedBytes))")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }

                    Spacer()

                    Menu {
                        if !tracks.isEmpty {
                            Button {
                                startDownload(manager: manager, quality: defaultQuality)
                            } label: {
                                Label("Update Download", systemImage: "arrow.clockwise")
                            }
                        }

                        Button(role: .destructive) {
                            isConfirmingRemove = true
                        } label: {
                            Label("Remove Download", systemImage: "trash")
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.title3)
                            .foregroundStyle(.secondary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Offline download options")
                }

            case .error:
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        Label("Download Incomplete (\(completed)/\(total))", systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.orange)
                        if let errorMessage = progress?.errorMessage ?? bundle.lastError {
                            Text(errorMessage)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }

                    Spacer(minLength: 4)

                    Button {
                        Task { await manager.resumeBundle(id: bundleId) }
                    } label: {
                        Text("Retry")
                            .font(.subheadline.weight(.semibold))
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)

                    Button(role: .destructive) {
                        isConfirmingRemove = true
                    } label: {
                        Image(systemName: "trash")
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel("Remove failed download")
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            Color(.secondarySystemGroupedBackground),
            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
        )
    }

    // MARK: - Helpers

    private func startDownload(manager: OfflineDownloadManager, quality: AudioQualityTier) {
        let request = OfflineBundleRequest(
            kind: kind,
            sourceId: sourceId,
            name: name,
            subtitle: subtitle,
            artworkHash: artworkHash,
            tracks: tracks,
            qualityTier: quality,
            familyMode: familyMode
        )
        Task {
            await manager.downloadBundle(request)
        }
    }

    private func qualityShortLabel(_ tier: AudioQualityTier) -> String {
        switch tier {
        case .compact:
            return "128k AAC"
        case .high, .direct:
            return "256k AAC"
        }
    }
}
