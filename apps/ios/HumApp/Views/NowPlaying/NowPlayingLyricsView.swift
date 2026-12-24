import HumKit
import SwiftUI

/// Live time-synced `Lyrics` view with `ScrollViewReader` auto-centering, enhanced word-level
/// highlighting when available, tap-a-line-to-seek, and clean plain/instrumental fallbacks.
struct NowPlayingLyricsView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
                    let snapshot = LyricsParser.playbackSnapshot(
                        in: lines,
                        atTimeMs: effectiveTimeMs
                    )

                    syncedLyricsScrollView(
                        lines: lines,
                        effectiveTimeMs: effectiveTimeMs,
                        snapshot: snapshot,
                        proxy: proxy
                    )
                }
            }
        }
    }

    private func syncedLyricsScrollView(
        lines: [SyncedLyricLine],
        effectiveTimeMs: Int,
        snapshot: LyricsPlaybackSnapshot,
        proxy: ScrollViewProxy
    ) -> some View {
        let focusIndex = snapshot.activeLineIndex
            ?? snapshot.upcomingLineIndex
            ?? snapshot.lastCompletedLineIndex
        let isInInstrumentalBreak = snapshot.instrumentalBreak != nil

        return ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                Spacer(minLength: 44)

                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    if snapshot.upcomingLineIndex == index,
                       let instrumentalBreak = snapshot.instrumentalBreak
                    {
                        InstrumentalBreakDotsView(
                            progress: instrumentalBreak.progress,
                            reduceMotion: reduceMotion
                        )
                        .id("instrumental-break-\(index)")
                        .transition(.opacity.combined(with: .scale(scale: 0.92, anchor: .leading)))
                    }

                    let isActive = snapshot.activeLineIndex == index
                    let isPast: Bool = {
                        if let activeIndex = snapshot.activeLineIndex {
                            return index < activeIndex
                        }
                        if let lastCompleted = snapshot.lastCompletedLineIndex {
                            return index <= lastCompleted
                        }
                        return false
                    }()
                    let referenceIndex = focusIndex ?? 0
                    let lineDistance = abs(index - referenceIndex)

                    Button {
                        HumHaptics.selectionTick()
                        isUserScrolling = false
                        resumeAutoScrollTask?.cancel()
                        let targetSeconds = max(
                            0,
                            Double(line.startTimeMs - lyricsViewModel.syncOffsetMs) / 1000.0
                        )
                        audioEngine.seek(to: targetSeconds)
                        withAnimation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.82)) {
                            proxy.scrollTo(index, anchor: .center)
                        }
                    } label: {
                        lyricLineContent(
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
            .animation(reduceMotion ? .easeOut(duration: 0.16) : .easeInOut(duration: 0.24), value: isInInstrumentalBreak)
        }
        .simultaneousGesture(
            DragGesture(minimumDistance: 12)
                .onChanged { _ in
                    pauseAutoScrollTemporarily()
                }
        )
        .onAppear {
            scrollToActiveLine(activeIndex: focusIndex, lineCount: lines.count, proxy: proxy, animated: false)
        }
        .task(id: lyricsViewModel.activeTrackId) {
            isUserScrolling = false
            isShowingOffsetPopover = false
            resumeAutoScrollTask?.cancel()
            scrollToActiveLine(activeIndex: focusIndex, lineCount: lines.count, proxy: proxy, animated: false)
            await Task.yield()
            guard !Task.isCancelled, !isUserScrolling else { return }
            let refreshedTimeMs = lyricsViewModel.effectiveTimeMs(
                forPlaybackSeconds: audioEngine.interpolatedPlaybackSeconds()
            )
            let refreshedSnapshot = LyricsParser.playbackSnapshot(
                in: lines,
                atTimeMs: refreshedTimeMs
            )
            let refreshedFocus = refreshedSnapshot.activeLineIndex
                ?? refreshedSnapshot.upcomingLineIndex
                ?? refreshedSnapshot.lastCompletedLineIndex
            scrollToActiveLine(activeIndex: refreshedFocus, lineCount: lines.count, proxy: proxy, animated: false)
        }
        .onChange(of: snapshot.activeLineIndex) { _, newIndex in
            guard !isUserScrolling, let newIndex else {
                return
            }
            withAnimation(reduceMotion ? nil : .spring(response: 0.36, dampingFraction: 0.82)) {
                proxy.scrollTo(newIndex, anchor: .center)
            }
        }
        .onChange(of: isInInstrumentalBreak) { _, enteredBreak in
            guard !isUserScrolling, enteredBreak, let upcomingIndex = snapshot.upcomingLineIndex else {
                return
            }
            withAnimation(reduceMotion ? nil : .spring(response: 0.36, dampingFraction: 0.82)) {
                proxy.scrollTo("instrumental-break-\(upcomingIndex)", anchor: .center)
            }
        }
        .overlay(alignment: .bottom) {
            VStack(spacing: 8) {
                if isShowingOffsetPopover {
                    syncOffsetPopoverPill
                        .transition(.opacity.combined(with: .scale(scale: 0.94, anchor: .bottom)))
                }

                HStack(spacing: 10) {
                    if isUserScrolling, let targetIndex = focusIndex {
                        Button {
                            HumHaptics.selectionTick()
                            isUserScrolling = false
                            resumeAutoScrollTask?.cancel()
                            withAnimation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.82)) {
                                proxy.scrollTo(targetIndex, anchor: .center)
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
            .animation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.80), value: isShowingOffsetPopover)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: isUserScrolling)
        }
    }

    private var syncOffsetTogglePill: some View {
        let hasActiveOffset = lyricsViewModel.syncOffsetMs != 0
        let formatted = LyricsViewModel.formatSyncOffset(lyricsViewModel.syncOffsetMs)

        return Button {
            HumHaptics.selectionTick()
            withAnimation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.80)) {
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
    private func lyricLineContent(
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

        // Branch strictly on immutable line data (never on `isActive`) so SwiftUI preserves
        // view identity across active / past / upcoming transitions.
        if let words = line.words, !words.isEmpty {
            WordSyncedLyricLineView(
                words: words,
                isActive: isActive,
                isPast: isPast,
                inactiveBlurRadius: inactiveBlurRadius,
                currentTimeMs: currentTimeMs,
                isUserScrolling: isUserScrolling,
                reduceMotion: reduceMotion
            )
        } else {
            LineSyncedLyricLineView(
                text: line.text,
                isActive: isActive,
                isPast: isPast,
                inactiveBlurRadius: inactiveBlurRadius,
                isUserScrolling: isUserScrolling,
                reduceMotion: reduceMotion
            )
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

// MARK: - Word-Synced & Line-Synced Subviews

/// Wrapping flow layout for enhanced word-synced lyrics, preserving exact word spacing and
/// consistent row baselines across multi-line wraps.
private struct LyricWordFlowLayout: Layout {
    let lineSpacing: CGFloat

    init(lineSpacing: CGFloat = 4) {
        self.lineSpacing = lineSpacing
    }

    private struct Row {
        var items: [(index: Int, size: CGSize)] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        let rows = computeRows(maxWidth: maxWidth, subviews: subviews)
        let totalHeight = rows.enumerated().reduce(CGFloat(0)) { acc, pair in
            acc + pair.element.height + (pair.offset > 0 ? lineSpacing : 0)
        }
        let resolvedWidth: CGFloat
        if let proposedWidth = proposal.width, proposedWidth.isFinite {
            resolvedWidth = proposedWidth
        } else {
            resolvedWidth = rows.map(\.width).max() ?? 0
        }
        return CGSize(width: resolvedWidth, height: totalHeight)
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        let maxWidth = bounds.width > 0 ? bounds.width : (proposal.width ?? .infinity)
        let rows = computeRows(maxWidth: maxWidth, subviews: subviews)
        var y = bounds.minY
        for row in rows {
            var x = bounds.minX
            for item in row.items {
                let subview = subviews[item.index]
                let itemY = y + (row.height - item.size.height)
                subview.place(
                    at: CGPoint(x: x, y: itemY),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(item.size)
                )
                x += item.size.width
            }
            y += row.height + lineSpacing
        }
    }

    private func computeRows(maxWidth: CGFloat, subviews: Subviews) -> [Row] {
        guard !subviews.isEmpty else { return [] }
        var rows: [Row] = []
        var current = Row()

        for index in subviews.indices {
            let unconstrained = subviews[index].sizeThatFits(.unspecified)
            let size: CGSize
            if maxWidth.isFinite, unconstrained.width > maxWidth {
                size = subviews[index].sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
            } else {
                size = unconstrained
            }

            if !current.items.isEmpty, maxWidth.isFinite, current.width + size.width > maxWidth {
                rows.append(current)
                current = Row()
            }

            current.items.append((index: index, size: size))
            current.width += size.width
            current.height = max(current.height, size.height)
        }

        if !current.items.isEmpty {
            rows.append(current)
        }
        return rows
    }
}

/// Stable-identity word-synced lyric line rendering each word with a smooth left-to-right
/// feathered horizontal gradient sweep, subtle `-1.5pt` vertical lift, and soft active glow.
private struct WordSyncedLyricLineView: View {
    let words: [SyncedLyricWord]
    let isActive: Bool
    let isPast: Bool
    let inactiveBlurRadius: CGFloat
    let currentTimeMs: Int
    let isUserScrolling: Bool
    let reduceMotion: Bool

    var body: some View {
        LyricWordFlowLayout(lineSpacing: 4) {
            ForEach(Array(words.enumerated()), id: \.offset) { _, word in
                let progress: Double = if isActive {
                    LyricsParser.smoothedWordProgress(for: word, atTimeMs: currentTimeMs)
                } else {
                    isPast ? 1.0 : 0.0
                }
                LyricSweepWordView(
                    text: word.text,
                    isActive: isActive,
                    isPast: isPast,
                    progress: progress,
                    reduceMotion: reduceMotion
                )
            }
        }
        .font(.title2.weight(.bold))
        .padding(.vertical, 2)
        .scaleEffect(isActive ? 1.03 : 0.92, anchor: .leading)
        .blur(radius: inactiveBlurRadius)
        .animation(
            reduceMotion ? .easeOut(duration: 0.16) : .spring(response: 0.34, dampingFraction: 0.78),
            value: isActive
        )
        .animation(.easeOut(duration: 0.22), value: isUserScrolling)
    }
}

/// Single word inside `WordSyncedLyricLineView` with a continuous horizontal feathered mask sweep.
private struct LyricSweepWordView: View {
    let text: String
    let isActive: Bool
    let isPast: Bool
    let progress: Double
    let reduceMotion: Bool

    private static let featherWidth: CGFloat = 0.22

    var body: some View {
        let clampedProgress = CGFloat(min(1.0, max(0.0, progress)))
        let baseOpacity: Double = isActive ? 0.36 : (isPast ? 0.30 : 0.48)
        let liftOffset: CGFloat = (isActive && !reduceMotion) ? (-1.5 * clampedProgress) : 0
        let glowOpacity: Double = isActive ? (0.28 * Double(clampedProgress)) : 0

        Text(text)
            .foregroundStyle(Color.white.opacity(baseOpacity))
            .overlay(alignment: .leading) {
                Text(text)
                    .foregroundStyle(Color.white)
                    .opacity(isActive ? 1.0 : 0.0)
                    .mask {
                        sweepMask(progress: clampedProgress)
                    }
            }
            .shadow(
                color: .white.opacity(glowOpacity),
                radius: isActive ? 7 : 0,
                x: 0,
                y: 0
            )
            .offset(y: liftOffset)
    }

    @ViewBuilder
    private func sweepMask(progress p: CGFloat) -> some View {
        if p <= 0.0001 {
            Color.clear
        } else if p >= 0.9999 {
            Color.white
        } else {
            let feather = Self.featherWidth
            let fadeEnd = p * (1.0 + feather)
            let solidEnd = fadeEnd - feather
            let alphaAtZero = Double(min(1.0, max(0.0, fadeEnd / feather)))
            let alphaAtOne = Double(min(1.0, max(0.0, (fadeEnd - 1.0) / feather)))
            let solidStop = min(1.0, max(0.0, solidEnd))
            let fadeStop = min(1.0, max(solidStop, fadeEnd))

            LinearGradient(
                stops: [
                    .init(color: .white.opacity(alphaAtZero), location: 0),
                    .init(color: .white.opacity(solidEnd >= 0 ? 1.0 : alphaAtZero), location: solidStop),
                    .init(color: .white.opacity(fadeEnd <= 1.0 ? 0.0 : alphaAtOne), location: fadeStop),
                    .init(color: .white.opacity(alphaAtOne), location: 1),
                ],
                startPoint: .leading,
                endPoint: .trailing
            )
        }
    }
}

/// Crisp whole-line emphasis view for line-synced-only tracks without word tags.
private struct LineSyncedLyricLineView: View {
    let text: String
    let isActive: Bool
    let isPast: Bool
    let inactiveBlurRadius: CGFloat
    let isUserScrolling: Bool
    let reduceMotion: Bool

    var body: some View {
        Text(text)
            .font(.title2.weight(.bold))
            .foregroundStyle(
                isActive
                    ? Color.white
                    : (isPast ? Color.white.opacity(0.30) : Color.white.opacity(0.48))
            )
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .scaleEffect(isActive ? 1.03 : 0.92, anchor: .leading)
            .blur(radius: inactiveBlurRadius)
            .shadow(
                color: isActive ? .white.opacity(0.18) : .clear,
                radius: isActive ? 8 : 0,
                x: 0,
                y: 0
            )
            .animation(
                reduceMotion ? .easeOut(duration: 0.16) : .spring(response: 0.34, dampingFraction: 0.78),
                value: isActive
            )
            .animation(.easeOut(duration: 0.22), value: isUserScrolling)
    }
}

/// Inline pulsing 3-dot (`• • •`) instrumental break indicator driven deterministically by
/// `InstrumentalBreakState.progress` so it automatically pauses with the parent `TimelineView`.
private struct InstrumentalBreakDotsView: View {
    let progress: Double
    let reduceMotion: Bool

    var body: some View {
        let clamped = min(1.0, max(0.0, progress))
        HStack(spacing: 8) {
            ForEach(0..<3, id: \.self) { index in
                let segmentStart = Double(index) / 3.0
                let dotFill = min(1.0, max(0.0, (clamped - segmentStart) * 3.0))
                let wave = sin(clamped * .pi * 6.0 - Double(index) * 0.85)
                let pulseScale: CGFloat = reduceMotion
                    ? 1.0
                    : CGFloat(0.90 + 0.16 * dotFill + 0.06 * max(0.0, wave))
                let opacity = 0.26 + 0.72 * dotFill

                Circle()
                    .fill(Color.white.opacity(opacity))
                    .frame(width: 9, height: 9)
                    .scaleEffect(pulseScale)
                    .shadow(color: .white.opacity(0.24 * dotFill), radius: 6, x: 0, y: 0)
            }
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Instrumental break")
    }
}
