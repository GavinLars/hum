import HumKit
import SwiftUI

/// Interactive structured `PlaybackQueue` sheet displaying:
/// - **Now Playing**
/// - **Next in Queue** (manual queue)
/// - **Continue Playing From** (active listening context)
/// - **History**
/// Supports tap-to-jump, swipe-to-remove, drag-to-reorder, and 1-tap Smart Flow (`FlowOrder`) + Undo toast.
struct NowPlayingQueueSheet: View {
    @Environment(\.dismiss) private var dismiss

    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?

    @State private var isApplyingFlowOrder = false
    @State private var flowErrorMessage: String?

    private var queue: ObservablePlaybackQueue {
        audioEngine.queue
    }

    private var currentIndex: Int {
        queue.state.queue.currentIndex
    }

    private var manualStartIndex: Int {
        currentIndex + 1
    }

    private var contextStartIndex: Int {
        currentIndex + 1 + queue.state.manualTrackIds.count
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                List {
                    if let error = flowErrorMessage {
                        Section {
                            HStack(spacing: 10) {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .foregroundStyle(.orange)
                                Text(error)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button("Dismiss") {
                                    flowErrorMessage = nil
                                }
                                .font(.caption.weight(.semibold))
                            }
                        }
                    }

                    // 1. Now Playing
                    if let currentTrack = queue.currentTrack {
                        Section {
                            queueTrackRow(
                                track: currentTrack,
                                isCurrent: true,
                                onTap: {}
                            )
                        } header: {
                            Text("Now Playing")
                        }
                    }

                    // 2. Next in Queue (Manual Queue)
                    if !queue.manualUpNextTracks.isEmpty {
                        Section {
                            ForEach(Array(queue.manualUpNextTracks.enumerated()), id: \.element.id) { offset, track in
                                queueTrackRow(
                                    track: track,
                                    isCurrent: false,
                                    onTap: {
                                        audioEngine.jumpToQueueIndex(manualStartIndex + offset)
                                    }
                                )
                            }
                            .onDelete { offsets in
                                deleteOffsets(offsets, baseFlatIndex: manualStartIndex)
                            }
                            .onMove { fromOffsets, toOffset in
                                audioEngine.moveManualUpNext(fromOffsets: fromOffsets, toOffset: toOffset)
                            }
                        } header: {
                            HStack {
                                Text("Next in Queue")
                                Spacer()
                                Button("Clear") {
                                    audioEngine.clearManualQueue()
                                }
                                .font(.caption.weight(.semibold))
                                .textCase(nil)
                            }
                        }
                    }

                    // 3. Continue Playing From
                    if !queue.contextUpNextTracks.isEmpty {
                        Section {
                            ForEach(Array(queue.contextUpNextTracks.enumerated()), id: \.element.id) { offset, track in
                                queueTrackRow(
                                    track: track,
                                    isCurrent: false,
                                    onTap: {
                                        audioEngine.jumpToQueueIndex(contextStartIndex + offset)
                                    }
                                )
                            }
                            .onDelete { offsets in
                                deleteOffsets(offsets, baseFlatIndex: contextStartIndex)
                            }
                            .onMove { fromOffsets, toOffset in
                                audioEngine.moveContextUpNext(fromOffsets: fromOffsets, toOffset: toOffset)
                            }
                        } header: {
                            Text(continuePlayingHeader)
                        }
                    }

                    // 4. History
                    if !queue.historyTracks.isEmpty {
                        Section {
                            ForEach(Array(queue.historyTracks.enumerated()), id: \.element.id) { offset, track in
                                queueTrackRow(
                                    track: track,
                                    isCurrent: false,
                                    isHistory: true,
                                    onTap: {
                                        audioEngine.jumpToQueueIndex(offset)
                                    }
                                )
                            }
                            .onDelete { offsets in
                                deleteOffsets(offsets, baseFlatIndex: 0)
                            }
                        } header: {
                            Text("History")
                        }
                    }
                }
                .listStyle(.insetGrouped)
                .safeAreaInset(edge: .top, spacing: 0) {
                    queueActionBar
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if queue.undoSnapshot != nil {
                        Color.clear.frame(height: 68)
                    }
                }

                if let undoSnapshot = queue.undoSnapshot {
                    undoToast(snapshot: undoSnapshot)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 12)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.easeInOut(duration: 0.2), value: queue.undoSnapshot?.label)
            .navigationTitle("Queue")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    EditButton()
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDragIndicator(.visible)
    }

    // MARK: - Subviews

    private var queueActionBar: some View {
        let metrics = queue.metrics
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(metricsSummary(metrics))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }

            Spacer()

            Button {
                Task { await triggerFlowOrder() }
            } label: {
                HStack(spacing: 6) {
                    if isApplyingFlowOrder {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: "wand.and.stars")
                    }
                    Text("Smart Flow")
                }
                .font(.footnote.weight(.semibold))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(isApplyingFlowOrder || metrics.upNextCount <= 1)
            .accessibilityLabel("Reorder queue with Smart Flow")

            if queue.state.queue.trackIds.count > 1 {
                Button(role: .destructive) {
                    audioEngine.clearQueue()
                } label: {
                    Text("Clear")
                        .font(.footnote.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityLabel("Clear upcoming queue")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func queueTrackRow(
        track: Track,
        isCurrent: Bool,
        isHistory: Bool = false,
        onTap: @escaping () -> Void
    ) -> some View {
        Button(action: onTap) {
            HStack(spacing: 12) {
                ZStack {
                    ArtworkImageView(
                        artworkHash: track.artworkHash,
                        cache: artworkCache,
                        fetcher: fetcher,
                        size: 44,
                        cornerRadius: 7
                    )
                    if isCurrent {
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(.black.opacity(0.45))
                        Image(systemName: audioEngine.isPlaying ? "waveform" : "pause.fill")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                    }
                }
                .frame(width: 44, height: 44)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(track.metadata.title)
                            .font(.subheadline.weight(isCurrent ? .semibold : .regular))
                            .foregroundStyle(isCurrent ? Color.accentColor : (isHistory ? .secondary : .primary))
                            .lineLimit(1)

                        if track.isExplicit {
                            ContentRatingBadgeView()
                        }
                    }

                    Text(HumFormatting.artistDisplay(for: track))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 8)

                Text(HumFormatting.duration(track.durationSeconds))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.tertiary)
            }
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isCurrent)
    }

    private func undoToast(snapshot: PlaybackQueueUndoSnapshot) -> some View {
        HStack(spacing: 12) {
            Text(snapshot.label)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.primary)
                .lineLimit(1)

            Spacer()

            Button("Undo") {
                audioEngine.undoQueueChange()
            }
            .font(.subheadline.weight(.bold))
            .foregroundStyle(Color.accentColor)
            .frame(minWidth: 44, minHeight: 44)

            Button {
                queue.clearUndoSnapshot()
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 32, height: 32)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss undo notice")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(color: .black.opacity(0.25), radius: 10, x: 0, y: 4)
    }

    // MARK: - Helpers

    private var continuePlayingHeader: String {
        if let label = queue.contextSource?.label, !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Continue Playing From \(label)"
        }
        return "Continue Playing"
    }

    private func metricsSummary(_ metrics: PlaybackQueueMetrics) -> String {
        if metrics.upNextCount == 0 {
            return "No upcoming tracks"
        }
        let tracksLabel = metrics.upNextCount == 1 ? "1 up next" : "\(metrics.upNextCount) up next"
        return "\(tracksLabel) · \(HumFormatting.duration(metrics.upNextDurationSeconds))"
    }

    private func deleteOffsets(_ offsets: IndexSet, baseFlatIndex: Int) {
        for offset in offsets.sorted(by: >) {
            audioEngine.removeFromQueue(atIndex: baseFlatIndex + offset)
        }
    }

    private func triggerFlowOrder() async {
        flowErrorMessage = nil
        isApplyingFlowOrder = true
        defer { isApplyingFlowOrder = false }

        do {
            _ = try await audioEngine.applyFlowOrder(mode: .smooth)
        } catch {
            flowErrorMessage = error.localizedDescription
        }
    }
}
