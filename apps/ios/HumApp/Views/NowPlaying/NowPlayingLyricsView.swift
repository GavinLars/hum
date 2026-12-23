import HumKit
import SwiftUI

/// Live time-synced `Lyrics` view with `ScrollViewReader` auto-centering, enhanced word-level
/// highlighting when available, tap-a-line-to-seek, and clean plain/instrumental fallbacks.
struct NowPlayingLyricsView: View {
    let lyricsViewModel: LyricsViewModel
    let audioEngine: HumAudioEngine
    let onRefresh: () -> Void

    @State private var isUserScrolling = false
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
        .onDisappear {
            resumeAutoScrollTask?.cancel()
        }
    }

    // MARK: - Synced Lyrics

    private var syncedLyricsList: some View {
        let lines = lyricsViewModel.syncedLines
        let currentTimeMs = Int((max(0, audioEngine.currentTimeSeconds) * 1000.0).rounded(.down))
        let activeIndex = LyricsParser.findActiveLineIndex(in: lines, atTimeMs: currentTimeMs)

        return ZStack(alignment: .bottom) {
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 18) {
                        Spacer(minLength: 44)

                        ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                            let isActive = activeIndex == index
                            let isPast = activeIndex.map { index < $0 } ?? false

                            Button {
                                isUserScrolling = false
                                resumeAutoScrollTask?.cancel()
                                audioEngine.seek(to: Double(line.startTimeMs) / 1000.0)
                                withAnimation(.easeInOut(duration: 0.3)) {
                                    proxy.scrollTo(index, anchor: .center)
                                }
                            } label: {
                                lyricLineText(
                                    line: line,
                                    isActive: isActive,
                                    isPast: isPast,
                                    currentTimeMs: currentTimeMs
                                )
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .id(index)
                            .accessibilityLabel(line.text)
                            .accessibilityHint("Double tap to jump to this line")
                        }

                        Spacer(minLength: 88)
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
                    if let activeIndex {
                        proxy.scrollTo(activeIndex, anchor: .center)
                    }
                }
                .onChange(of: activeIndex) { _, newIndex in
                    guard !isUserScrolling, let newIndex else {
                        return
                    }
                    withAnimation(.easeInOut(duration: 0.32)) {
                        proxy.scrollTo(newIndex, anchor: .center)
                    }
                }
                .overlay(alignment: .bottom) {
                    if isUserScrolling, let activeIndex {
                        Button {
                            isUserScrolling = false
                            resumeAutoScrollTask?.cancel()
                            withAnimation(.easeInOut(duration: 0.3)) {
                                proxy.scrollTo(activeIndex, anchor: .center)
                            }
                        } label: {
                            Label("Sync", systemImage: "arrow.down.to.line")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(.ultraThinMaterial, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .padding(.bottom, 8)
                        .transition(.opacity.combined(with: .move(edge: .bottom)))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func lyricLineText(
        line: SyncedLyricLine,
        isActive: Bool,
        isPast: Bool,
        currentTimeMs: Int
    ) -> some View {
        if isActive, let words = line.words, !words.isEmpty {
            enhancedWordsText(words: words, currentTimeMs: currentTimeMs)
                .font(.title2.weight(.bold))
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .animation(.easeOut(duration: 0.12), value: currentTimeMs / 80)
        } else {
            Text(line.text)
                .font(isActive ? .title2.weight(.bold) : .title3.weight(.semibold))
                .foregroundStyle(
                    isActive
                        ? Color.white
                        : (isPast ? Color.white.opacity(0.36) : Color.white.opacity(0.56))
                )
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .scaleEffect(isActive ? 1.0 : 0.97, anchor: .leading)
                .animation(.easeInOut(duration: 0.2), value: isActive)
        }
    }

    private func enhancedWordsText(words: [SyncedLyricWord], currentTimeMs: Int) -> Text {
        words.reduce(Text("")) { partial, word in
            let progress = LyricsParser.wordProgress(for: word, atTimeMs: currentTimeMs)
            let wordColor: Color = if progress >= 0.5 {
                .white
            } else if progress > 0 {
                .white.opacity(0.82)
            } else {
                .white.opacity(0.42)
            }
            return partial + Text(word.text).foregroundStyle(wordColor)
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
