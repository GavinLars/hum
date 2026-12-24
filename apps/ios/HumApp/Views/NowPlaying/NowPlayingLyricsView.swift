import HumKit
import SwiftUI

/// Live time-synced `Lyrics` view with `ScrollViewReader` auto-centering, enhanced word-level
/// highlighting when available, tap-a-line-to-seek, and clean plain/instrumental fallbacks.
struct NowPlayingLyricsView: View {
    @Environment(\.scenePhase) private var scenePhase

    let lyricsViewModel: LyricsViewModel
    let audioEngine: HumAudioEngine
    let onRefresh: () -> Void

    @State private var isUserScrolling = false
    @State private var isVisible = false
    @State private var isShowingOffsetPopover = false
    @State private var resumeAutoScrollTask: Task<Void, Never>?

    var body: some View {
        Group {
            switch lyricsViewModel.state {
            case .idle, .loading:
                loadingView
            case let .error(_, message):
                errorView(message: message)
            case .loaded:
                if lyricsViewModel.hasSyncedLyrics {
                    syncedLyricsList
                } else if lyricsViewModel.hasPlainLyrics {
                    plainLyricsList
                } else {
                    instrumentalFallbackView
                }
            }
        }
        .onAppear {
            isVisible = true
        }
        .onDisappear {
            isVisible = false
            resumeAutoScrollTask?.cancel()
        }
    }

    // MARK: - Synced Lyrics

    private var syncedLyricsList: some View {
        let lines = lyricsViewModel.syncedLines
        // Observe `syncOffsetMs` directly so nudging offset updates active-line emphasis even while paused.
        let _ = lyricsViewModel.syncOffsetMs

        return ZStack(alignment: .bottom) {
            ScrollViewReader { proxy in
                TimelineView(
                    .animation(
                        minimumInterval: 1.0 / 60.0,
                        paused: !audioEngine.isPlaying || !isVisible || scenePhase != .active
                    )
                ) { _ in
                    let interpolatedPlaybackSeconds = audioEngine.interpolatedPlaybackSeconds()
                    let effectiveTimeMs = lyricsViewModel.effectiveTimeMs(
                        forPlaybackSeconds: interpolatedPlaybackSeconds
                    )
                    let activeIndex = LyricsParser.findActiveLineIndex(
                        in: lines,
                        atTimeMs: effectiveTimeMs
                    )

                    syncedLyricsScrollView(
                        lines: lines,
                        effectiveTimeMs: effectiveTimeMs,
                        activeIndex: activeIndex,
                        proxy: proxy
                    )
                }
            }
        }
    }

    private func syncedLyricsScrollView(
        lines: [SyncedLyricLine],
        effectiveTimeMs: Int,
        activeIndex: Int?,
        proxy: ScrollViewProxy
    ) -> some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                Spacer(minLength: 44)

                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    let isActive = activeIndex == index
                    let isPast = activeIndex.map { index < $0 } ?? false
                    let lineDistance = activeIndex.map { abs(index - $0) } ?? 1

                    Button {
                        HumHaptics.selectionTick()
                        isUserScrolling = false
                        resumeAutoScrollTask?.cancel()
                        let targetSeconds = max(
                            0,
                            Double(line.startTimeMs - lyricsViewModel.syncOffsetMs) / 1000.0
                        )
                        audioEngine.seek(to: targetSeconds)
                        withAnimation(.spring(response: 0.34, dampingFraction: 0.82)) {
                            proxy.scrollTo(index, anchor: .center)
                        }
                    } label: {
                        lyricLineText(
                            line: line,
                            isActive: isActive,
                            isPast: isPast,
                            distanceFromActive: lineDistance,
                            currentTimeMs: effectiveTimeMs
                        )
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .id(index)
                    .accessibilityLabel(line.text)
                    .accessibilityHint("Double tap to jump to this line")
                }

                Spacer(minLength: 108)
            }
            .padding(.horizontal, 8)
        }
        .simultaneousGesture(
            DragGesture(minimumDistance: 12)
                .onChanged { _ in
                    pauseAutoScrollTemporarily()
                }
        )
        .onAppear {
            scrollToActiveLine(activeIndex: activeIndex, lineCount: lines.count, proxy: proxy, animated: false)
        }
        .task(id: lyricsViewModel.activeTrackId) {
            isUserScrolling = false
            isShowingOffsetPopover = false
            resumeAutoScrollTask?.cancel()
            scrollToActiveLine(activeIndex: activeIndex, lineCount: lines.count, proxy: proxy, animated: false)
            await Task.yield()
            guard !Task.isCancelled, !isUserScrolling else { return }
            let refreshedTimeMs = lyricsViewModel.effectiveTimeMs(
                forPlaybackSeconds: audioEngine.interpolatedPlaybackSeconds()
            )
            let refreshedIndex = LyricsParser.findActiveLineIndex(
                in: lines,
                atTimeMs: refreshedTimeMs
            )
            scrollToActiveLine(activeIndex: refreshedIndex, lineCount: lines.count, proxy: proxy, animated: false)
        }
        .onChange(of: activeIndex) { _, newIndex in
            guard !isUserScrolling, let newIndex else {
                return
            }
            withAnimation(.spring(response: 0.36, dampingFraction: 0.82)) {
                proxy.scrollTo(newIndex, anchor: .center)
            }
        }
        .overlay(alignment: .bottom) {
            VStack(spacing: 8) {
                if isShowingOffsetPopover {
                    syncOffsetPopoverPill
                        .transition(.opacity.combined(with: .scale(scale: 0.94, anchor: .bottom)))
                }

                HStack(spacing: 10) {
                    if isUserScrolling, let activeIndex {
                        Button {
                            HumHaptics.selectionTick()
                            isUserScrolling = false
                            resumeAutoScrollTask?.cancel()
                            withAnimation(.spring(response: 0.34, dampingFraction: 0.82)) {
                                proxy.scrollTo(activeIndex, anchor: .center)
                            }
                        } label: {
                            Label("Sync", systemImage: "arrow.down.to.line")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(.ultraThinMaterial, in: Capsule())
                                .overlay {
                                    Capsule().strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75)
                                }
                        }
                        .buttonStyle(.plain)
                        .frame(minHeight: 44)
                        .transition(.opacity.combined(with: .move(edge: .bottom)))
                    }

                    Spacer(minLength: 0)

                    syncOffsetTogglePill
                }
            }
            .padding(.horizontal, 4)
            .padding(.bottom, 6)
            .animation(.spring(response: 0.28, dampingFraction: 0.80), value: isShowingOffsetPopover)
            .animation(.easeInOut(duration: 0.2), value: isUserScrolling)
        }
    }

    private var syncOffsetTogglePill: some View {
        let hasActiveOffset = lyricsViewModel.syncOffsetMs != 0
        let formatted = LyricsViewModel.formatSyncOffset(lyricsViewModel.syncOffsetMs)

        return Button {
            HumHaptics.selectionTick()
            withAnimation(.spring(response: 0.28, dampingFraction: 0.80)) {
                isShowingOffsetPopover.toggle()
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "timer")
                    .font(.caption.weight(.semibold))
                Text(hasActiveOffset ? formatted : "Timing")
                    .font(.caption.weight(.semibold).monospacedDigit())
            }
            .foregroundStyle(hasActiveOffset || isShowingOffsetPopover ? .white : .white.opacity(0.84))
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background {
                Capsule(style: .continuous)
                    .fill(.ultraThinMaterial)
                    .overlay {
                        if hasActiveOffset || isShowingOffsetPopover {
                            Capsule(style: .continuous)
                                .fill(Color.accentColor.opacity(0.28))
                        }
                    }
            }
            .overlay {
                Capsule(style: .continuous)
                    .strokeBorder(
                        hasActiveOffset || isShowingOffsetPopover
                            ? Color.accentColor.opacity(0.65)
                            : Color.white.opacity(0.18),
                        lineWidth: 0.75
                    )
            }
        }
        .buttonStyle(.plain)
        .frame(minHeight: 44)
        .accessibilityLabel(hasActiveOffset ? "Sync Offset \(formatted)" : "Adjust Sync Offset")
    }

    private var syncOffsetPopoverPill: some View {
        let offsetMs = lyricsViewModel.syncOffsetMs
        let formatted = LyricsViewModel.formatSyncOffset(offsetMs)
        let atMin = offsetMs <= LyricsViewModel.minSyncOffsetMs
        let atMax = offsetMs >= LyricsViewModel.maxSyncOffsetMs

        return VStack(spacing: 4) {
            HStack(spacing: 6) {
                Button {
                    HumHaptics.selectionTick()
                    lyricsViewModel.nudgeSyncOffset(by: -LyricsViewModel.syncOffsetStepMs)
                } label: {
                    Text("-0.25s")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(atMin ? .white.opacity(0.32) : .white)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                        .background(.white.opacity(0.10), in: Capsule(style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(atMin)
                .accessibilityLabel("Earlier 0.25 seconds")

                Button {
                    HumHaptics.lightTick()
                    lyricsViewModel.resetSyncOffset()
                } label: {
                    VStack(spacing: 1) {
                        Text(formatted)
                            .font(.caption.weight(.bold).monospacedDigit())
                            .foregroundStyle(offsetMs == 0 ? .white.opacity(0.75) : Color.accentColor)
                        Text("Reset")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(offsetMs == 0 ? .white.opacity(0.35) : .white.opacity(0.72))
                    }
                    .frame(minWidth: 64, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(offsetMs == 0)
                .accessibilityLabel("Reset Sync Offset")

                Button {
                    HumHaptics.selectionTick()
                    lyricsViewModel.nudgeSyncOffset(by: LyricsViewModel.syncOffsetStepMs)
                } label: {
                    Text("+0.25s")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(atMax ? .white.opacity(0.32) : .white)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                        .background(.white.opacity(0.10), in: Capsule(style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(atMax)
                .accessibilityLabel("Later 0.25 seconds")
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(.ultraThinMaterial, in: Capsule(style: .continuous))
            .overlay {
                Capsule(style: .continuous)
                    .strokeBorder(HumTheme.glassHighlightGradient, lineWidth: 0.75)
            }
            .shadow(color: .black.opacity(0.35), radius: 14, x: 0, y: 6)

            if let saveError = lyricsViewModel.syncOffsetSaveError {
                Text(saveError)
                    .font(.caption2)
                    .foregroundStyle(.white.opacity(0.72))
                    .lineLimit(1)
            }
        }
    }

    private func scrollToActiveLine(
        activeIndex: Int?,
        lineCount: Int,
        proxy: ScrollViewProxy,
        animated: Bool
    ) {
        guard lineCount > 0 else {
            return
        }
        let targetIndex = activeIndex ?? 0
        if animated {
            withAnimation(.easeInOut(duration: 0.32)) {
                proxy.scrollTo(targetIndex, anchor: .center)
            }
        } else {
            proxy.scrollTo(targetIndex, anchor: .center)
        }
    }

    @ViewBuilder
    private func lyricLineText(
        line: SyncedLyricLine,
        isActive: Bool,
        isPast: Bool,
        distanceFromActive: Int,
        currentTimeMs: Int
    ) -> some View {
        let inactiveBlurRadius: CGFloat = if isActive || isUserScrolling {
            0
        } else if distanceFromActive == 1 {
            0.55
        } else {
            1.25
        }

        if isActive, let words = line.words, !words.isEmpty {
            enhancedWordsText(words: words, currentTimeMs: currentTimeMs)
                .font(.title2.weight(.bold))
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .scaleEffect(1.03, anchor: .leading)
                .shadow(color: .white.opacity(0.16), radius: 8, x: 0, y: 0)
                .animation(.spring(response: 0.34, dampingFraction: 0.78), value: isActive)
        } else {
            Text(line.text)
                .font(isActive ? .title2.weight(.bold) : .title3.weight(.semibold))
                .foregroundStyle(
                    isActive
                        ? Color.white
                        : (isPast ? Color.white.opacity(0.30) : Color.white.opacity(0.48))
                )
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .scaleEffect(isActive ? 1.03 : 0.96, anchor: .leading)
                .blur(radius: inactiveBlurRadius)
                .shadow(
                    color: isActive ? .white.opacity(0.16) : .clear,
                    radius: isActive ? 8 : 0,
                    x: 0,
                    y: 0
                )
                .animation(.spring(response: 0.34, dampingFraction: 0.78), value: isActive)
                .animation(.easeOut(duration: 0.22), value: isUserScrolling)
        }
    }

    private func enhancedWordsText(words: [SyncedLyricWord], currentTimeMs: Int) -> Text {
        words.reduce(Text("")) { partial, word in
            let progress = LyricsParser.wordProgress(for: word, atTimeMs: currentTimeMs)
            let opacity = 0.42 + (0.58 * progress)
            return partial + Text(word.text).foregroundStyle(Color.white.opacity(opacity))
        }
    }

    // MARK: - Plain & Empty Fallbacks

    private var plainLyricsList: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Plain Lyrics")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.6))
                    .textCase(.uppercase)
                    .padding(.bottom, 4)

                ForEach(Array(lyricsViewModel.plainLyricsParagraphs.enumerated()), id: \.offset) { _, paragraph in
                    if paragraph.trimmingCharacters(in: .whitespaces).isEmpty {
                        Spacer(minLength: 10)
                    } else {
                        Text(paragraph)
                            .font(.title3.weight(.medium))
                            .foregroundStyle(.white.opacity(0.9))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 8)
            .padding(.vertical, 20)
        }
    }

    private var loadingView: some View {
        VStack(spacing: 12) {
            ProgressView()
                .tint(.white)
            Text("Loading lyrics…")
                .font(.subheadline)
                .foregroundStyle(.white.opacity(0.7))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var instrumentalFallbackView: some View {
        VStack(spacing: 14) {
            Image(systemName: "waveform")
                .font(.system(size: 36, weight: .medium))
                .foregroundStyle(.white.opacity(0.5))

            Text("No Lyrics Available")
                .font(.headline)
                .foregroundStyle(.white)

            Text("This track may be instrumental or does not have lyrics yet.")
                .font(.subheadline)
                .foregroundStyle(.white.opacity(0.65))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)

            Button(action: onRefresh) {
                Label("Refresh Lyrics", systemImage: "arrow.clockwise")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.white.opacity(0.14), in: Capsule())
            }
            .buttonStyle(.plain)
            .frame(minHeight: 44)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func errorView(message: String) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "text.quote")
                .font(.system(size: 34, weight: .medium))
                .foregroundStyle(.white.opacity(0.5))

            Text("Couldn't Load Lyrics")
                .font(.headline)
                .foregroundStyle(.white)

            Text(message)
                .font(.subheadline)
                .foregroundStyle(.white.opacity(0.65))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)

            Button(action: onRefresh) {
                Label("Try Again", systemImage: "arrow.clockwise")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.white.opacity(0.14), in: Capsule())
            }
            .buttonStyle(.plain)
            .frame(minHeight: 44)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func pauseAutoScrollTemporarily() {
        isUserScrolling = true
        resumeAutoScrollTask?.cancel()
        resumeAutoScrollTask = Task {
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            isUserScrolling = false
        }
    }
}
