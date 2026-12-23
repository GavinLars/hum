import HumKit
import SwiftUI

/// Offline-first detail view for any stored `OfflineBundle` (`Playlist`, `SmartPlaylist`, `Vibe`, or Album).
/// Operates 100% from local `OfflineStore` metadata, audio, square artwork, and lyrics so playback
/// works seamlessly in Airplane Mode and cellular dead zones.
struct OfflineBundleDetailView: View {
    @Environment(\.dismiss) private var dismiss

    let bundleId: String
    let downloadManager: OfflineDownloadManager
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let makeTrackActions: (Track) -> TrackRowActions

    @State private var isConfirmingRemove = false

    private var bundle: StoredOfflineBundle? {
        downloadManager.bundle(forId: bundleId)
    }

    private var progress: OfflineBundleProgress? {
        downloadManager.progress(forBundleId: bundleId)
    }

    private var displayedTracks: [Track] {
        _ = downloadManager.storeRevision
        return downloadManager.store.bundleTracks(
            forBundleId: bundleId,
            familyMode: audioEngine.familyMode
        )
    }

    private var playableTracks: [Track] {
        _ = downloadManager.storeRevision
        return downloadManager.store.playableOfflineTracks(
            forBundleId: bundleId,
            familyMode: audioEngine.familyMode
        )
    }

    var body: some View {
        Group {
            if let bundle {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 20) {
                        headerView(for: bundle)

                        if displayedTracks.isEmpty {
                            ContentUnavailableView(
                                audioEngine.familyMode ? "No Family Mode Tracks Cached" : "No Cached Tracks",
                                systemImage: "arrow.down.circle",
                                description: Text(
                                    audioEngine.familyMode
                                        ? "Turn off Family Mode or re-download with Family Mode enabled to play clean tracks offline."
                                        : "Tracks will appear here as soon as they finish downloading."
                                )
                            )
                            .padding(.vertical, 36)
                        } else {
                            LazyVStack(spacing: 0) {
                                ForEach(displayedTracks) { track in
                                    let isCachedOnDisk = downloadManager.store.localAudioURL(
                                        for: track,
                                        familyMode: audioEngine.familyMode
                                    ) != nil

                                    HStack(spacing: 6) {
                                        TrackRowView(
                                            track: track,
                                            artworkCache: artworkCache,
                                            fetcher: fetcher,
                                            isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                                            isPlaying: audioEngine.isPlaying,
                                            onTap: {
                                                guard isCachedOnDisk || fetcher != nil else {
                                                    return
                                                }
                                                let context = isCachedOnDisk ? playableTracks : displayedTracks
                                                audioEngine.play(
                                                    track: track,
                                                    in: context,
                                                    contextSource: PlaybackContextSource(
                                                        kind: bundle.kind.contextKind,
                                                        label: bundle.name
                                                    )
                                                )
                                            },
                                            actions: makeTrackActions(track)
                                        )
                                        .opacity(isCachedOnDisk ? 1.0 : 0.52)
                                    }
                                    .padding(.horizontal, 16)

                                    Divider().padding(.leading, 76)
                                }
                            }
                        }
                    }
                    .padding(.vertical, 12)
                }
                .navigationTitle(bundle.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(role: .destructive) {
                            isConfirmingRemove = true
                        } label: {
                            Image(systemName: "trash")
                                .frame(minWidth: 44, minHeight: 44)
                        }
                        .accessibilityLabel("Remove offline bundle")
                    }
                }
                .confirmationDialog(
                    "Remove Offline Download?",
                    isPresented: $isConfirmingRemove,
                    titleVisibility: .visible
                ) {
                    Button("Remove Download", role: .destructive) {
                        Task {
                            await downloadManager.deleteBundle(id: bundleId)
                            dismiss()
                        }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("Tracks shared with other offline downloads will remain saved on this iPhone.")
                }
            } else {
                ContentUnavailableView(
                    "Offline Bundle Removed",
                    systemImage: "arrow.down.circle",
                    description: Text("This offline download is no longer stored on this device.")
                )
            }
        }
    }

    private func headerView(for bundle: StoredOfflineBundle) -> some View {
        let state = progress?.state ?? bundle.status
        let fraction = progress?.fractionCompleted ?? bundle.completionFraction
        let totalDuration = displayedTracks.reduce(0) { $0 + $1.durationSeconds }

        return VStack(spacing: 14) {
            ArtworkImageView(
                artworkHash: bundle.artworkHash ?? displayedTracks.first?.artworkHash,
                cache: artworkCache,
                fetcher: fetcher,
                size: 184,
                cornerRadius: 16,
                fallbackSystemImage: iconName(for: bundle.kind)
            )
            .shadow(color: .black.opacity(0.32), radius: 14, x: 0, y: 8)

            VStack(spacing: 4) {
                Text(bundle.name)
                    .font(.title2.weight(.bold))
                    .multilineTextAlignment(.center)

                Text("\(bundle.kind.displayName) · \(bundle.qualityTier == .compact ? "128k AAC" : "256k AAC") · \(HumFormatting.byteSize(bundle.downloadedBytes))")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)

                if !displayedTracks.isEmpty {
                    Text("\(HumFormatting.trackCountLabel(playableTracks.count)) ready · \(HumFormatting.duration(totalDuration))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            // Active download progress / pause / resume controls if not yet ready
            if state == .downloading || state == .pending || state == .paused || state == .error {
                VStack(spacing: 8) {
                    ProgressView(value: fraction)
                        .tint(state == .error ? .orange : .accentColor)

                    HStack(spacing: 10) {
                        if state == .downloading || state == .pending {
                            Button {
                                Task { await downloadManager.pauseBundle(id: bundleId) }
                            } label: {
                                Label("Pause", systemImage: "pause.fill")
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.bordered)
                        } else {
                            Button {
                                Task { await downloadManager.resumeBundle(id: bundleId) }
                            } label: {
                                Label(state == .error ? "Retry" : "Resume", systemImage: "play.fill")
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.borderedProminent)
                        }

                        Button(role: .destructive) {
                            Task {
                                await downloadManager.cancelBundle(id: bundleId)
                                dismiss()
                            }
                        } label: {
                            Label("Cancel", systemImage: "xmark")
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                    }
                }
                .padding(12)
                .background(
                    Color(.secondarySystemGroupedBackground),
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                )
            }

            HStack(spacing: 10) {
                Button {
                    guard let first = playableTracks.first else { return }
                    audioEngine.play(
                        track: first,
                        in: playableTracks,
                        contextSource: PlaybackContextSource(
                            kind: bundle.kind.contextKind,
                            label: bundle.name
                        ),
                        shuffle: false
                    )
                } label: {
                    Label("Play", systemImage: "play.fill")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .disabled(playableTracks.isEmpty)

                Button {
                    audioEngine.playShuffled(
                        tracks: playableTracks,
                        contextSource: PlaybackContextSource(
                            kind: bundle.kind.contextKind,
                            label: bundle.name
                        )
                    )
                } label: {
                    Label("Shuffle", systemImage: "shuffle")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(playableTracks.isEmpty)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
    }

    private func iconName(for kind: OfflineBundleKind) -> String {
        switch kind {
        case .playlist:
            return "music.note.list"
        case .smartPlaylist:
            return "wand.and.stars"
        case .vibe:
            return "sparkles"
        case .album:
            return "square.stack"
        }
    }
}
