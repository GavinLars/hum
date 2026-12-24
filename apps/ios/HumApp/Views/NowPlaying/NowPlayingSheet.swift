import HumKit
import SwiftUI
import UIKit

/// Full-screen iPhone Air Now Playing sheet launched from the persistent Mini-Player.
/// Provides high-craft artwork presentation with ambient color backdrop, clickable Artist & Album
/// navigation, `hum` DJ chapter pivot, smooth scrubbing, Like/Dislike (`Preference`), AirPlay
/// route switching, live time-synced Lyrics, interactive Queue (`FlowOrder`), and `SleepTimer`.
struct NowPlayingSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let lyricsViewModel: LyricsViewModel
    let eqViewModel: EqSettingsViewModel
    let onSetPreference: (Track, Preference) async -> Void
    let onPivotDj: () async -> Void
    let onNavigate: (HumNavigationRoute) -> Void
    let onOpenFullEqualizer: () -> Void

    @State private var isScrubbing = false
    @State private var scrubTimeSeconds: Double = 0
    @State private var isShowingLyrics = false
    @State private var isQueuePresented = false
    @State private var isSleepTimerPresented = false
    @State private var isEqSheetPresented = false
    @State private var ambientPalette: ArtworkAmbientPalette = .default
    @State private var ambientDriftPhase = false

    var body: some View {
        ZStack {
            ambientBackdrop

            if let track = audioEngine.currentTrack {
                VStack(spacing: 0) {
                    topBar

                    if isShowingLyrics {
                        lyricsModeBody(for: track)
                    } else {
                        artworkModeBody(for: track)
                    }

                    scrubberSection
                        .padding(.top, isShowingLyrics ? 8 : 16)

                    transportControls
                        .padding(.top, isShowingLyrics ? 10 : 18)

                    bottomUtilityBar
                        .padding(.top, isShowingLyrics ? 10 : 18)
                        .padding(.bottom, 12)
                }
                .padding(.horizontal, 24)
            } else {
                emptyState
            }
        }
        .preferredColorScheme(.dark)
        .presentationDragIndicator(.visible)
        .task(id: audioEngine.currentTrack?.artworkHash) {
            await updateAmbientPalette(forHash: audioEngine.currentTrack?.artworkHash)
        }
        .onAppear {
            updateAmbientDrift(isPlaying: audioEngine.isPlaying)
        }
        .onDisappear {
            ambientDriftPhase = false
        }
        .onChange(of: audioEngine.isPlaying) { _, playing in
            updateAmbientDrift(isPlaying: playing)
        }
        .onChange(of: scenePhase) { _, _ in
            updateAmbientDrift(isPlaying: audioEngine.isPlaying)
        }
        .onChange(of: reduceMotion) { _, _ in
            updateAmbientDrift(isPlaying: audioEngine.isPlaying)
        }
        .task(id: audioEngine.currentTrack?.id) {
            if isShowingLyrics, let trackId = audioEngine.currentTrack?.id {
                await lyricsViewModel.loadLyrics(forTrackId: trackId)
            }
        }
        .onChange(of: isShowingLyrics) { _, showing in
            if showing, let trackId = audioEngine.currentTrack?.id {
                Task {
                    await lyricsViewModel.loadLyrics(forTrackId: trackId)
                }
            }
        }
        .sheet(isPresented: $isQueuePresented) {
            NowPlayingQueueSheet(
                audioEngine: audioEngine,
                artworkCache: artworkCache,
                fetcher: fetcher
            )
        }
        .sheet(isPresented: $isSleepTimerPresented) {
            SleepTimerSheet(audioEngine: audioEngine)
        }
        .sheet(isPresented: $isEqSheetPresented) {
            NowPlayingEqSheet(
                viewModel: eqViewModel,
                audioEngine: audioEngine,
                onOpenFullEqualizer: {
                    isEqSheetPresented = false
                    dismiss()
                    onOpenFullEqualizer()
                }
            )
        }
    }

    // MARK: - Ambient Backdrop

    private var ambientBackdrop: some View {
        ZStack {
            LinearGradient(
                colors: [
                    ambientPalette.primary,
                    ambientPalette.deep,
                    Color(red: 0.04, green: 0.045, blue: 0.07),
                ],
                startPoint: .top,
                endPoint: .bottom
            )

            RadialGradient(
                colors: [
                    ambientPalette.primary.opacity(0.68),
                    ambientPalette.primary.opacity(0.18),
                    .clear,
                ],
                center: ambientDriftPhase ? UnitPoint(x: 0.22, y: 0.14) : UnitPoint(x: 0.34, y: 0.22),
                startRadius: 20,
                endRadius: 380
            )

            RadialGradient(
                colors: [
                    ambientPalette.secondary.opacity(0.62),
                    ambientPalette.secondary.opacity(0.14),
                    .clear,
                ],
                center: ambientDriftPhase ? UnitPoint(x: 0.84, y: 0.62) : UnitPoint(x: 0.70, y: 0.50),
                startRadius: 24,
                endRadius: 340
            )
        }
        .ignoresSafeArea()
        .animation(.easeInOut(duration: 0.55), value: ambientPalette)
    }

    // MARK: - Header Bar

    private var topBar: some View {
        HStack(spacing: 12) {
            Button {
                dismiss()
            } label: {
                Image(systemName: "chevron.down")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.85))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close Now Playing")

            Spacer(minLength: 4)

            VStack(spacing: 2) {
                HStack(spacing: 5) {
                    Text(headerSubtitle)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.62))
                        .textCase(.uppercase)
                        .lineLimit(1)

                    if audioEngine.activeSourceIsOffline {
                        Label("Offline", systemImage: "arrow.down.circle.fill")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.green)
                            .lineLimit(1)
                            .accessibilityLabel("Playing from offline storage")
                    }
                }

                if let contextLabel = audioEngine.queue.contextSource?.label,
                   !contextLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                {
                    Text(contextLabel)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.92))
                        .lineLimit(1)
                }
            }

            Spacer(minLength: 4)

            if let timerLabel = audioEngine.sleepTimer.snapshot.label,
               audioEngine.sleepTimer.snapshot.isActive
            {
                Button {
                    isSleepTimerPresented = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "moon.zzz.fill")
                            .font(.caption2)
                        Text(timerLabel)
                            .font(.caption.weight(.semibold).monospacedDigit())
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.accentColor.opacity(0.85), in: Capsule())
                }
                .buttonStyle(.plain)
                .frame(minHeight: 44)
                .accessibilityLabel("Sleep Timer active: \(timerLabel)")
            } else {
                Color.clear
                    .frame(width: 44, height: 44)
            }
        }
        .padding(.top, 8)
    }

    private var headerSubtitle: String {
        if audioEngine.dj.isActive {
            return "hum DJ"
        }
        if audioEngine.queue.contextSource != nil {
            return "Playing From"
        }
        return "Now Playing"
    }

    // MARK: - Artwork Mode

    private func artworkModeBody(for track: Track) -> some View {
        VStack(spacing: 16) {
            Spacer(minLength: 4)

            GeometryReader { proxy in
                let artSize = min(proxy.size.width, proxy.size.height, 340)
                ArtworkImageView(
                    artworkHash: track.artworkHash,
                    cache: artworkCache,
                    fetcher: fetcher,
                    size: max(180, artSize),
                    cornerRadius: 18
                )
                .scaleEffect(audioEngine.isPlaying ? 1.0 : 0.86)
                .shadow(
                    color: ambientPalette.primary.opacity(audioEngine.isPlaying ? 0.42 : 0.16),
                    radius: audioEngine.isPlaying ? 26 : 10,
                    x: 0,
                    y: audioEngine.isPlaying ? 10 : 4
                )
                .shadow(
                    color: .black.opacity(audioEngine.isPlaying ? 0.54 : 0.32),
                    radius: audioEngine.isPlaying ? 28 : 12,
                    x: 0,
                    y: audioEngine.isPlaying ? 16 : 6
                )
                .animation(.spring(response: 0.42, dampingFraction: 0.72), value: audioEngine.isPlaying)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(minHeight: 200, maxHeight: 340)

            if let djSet = audioEngine.dj.currentSet, audioEngine.dj.isActive {
                djChapterPill(for: djSet)
            }

            Spacer(minLength: 4)

            trackMetadataAndPreferenceRow(for: track)

            statusBannerRow
        }
    }

    private func djChapterPill(for djSet: DjSet) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Image(systemName: "sparkles")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(Color.accentColor)
                    Text(djSet.headline)
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                }
                Text(djSet.subtitle)
                    .font(.caption2)
                    .foregroundStyle(.white.opacity(0.72))
                    .lineLimit(1)
            }

            Spacer(minLength: 6)

            Button {
                HumHaptics.mediumTick()
                Task { await onPivotDj() }
            } label: {
                HStack(spacing: 5) {
                    if audioEngine.dj.isPivoting {
                        ProgressView()
                            .controlSize(.mini)
                            .tint(.white)
                    } else {
                        Image(systemName: "arrow.triangle.2.circlepath")
                            .font(.caption2.weight(.bold))
                    }
                    Text("Next Set")
                        .font(.caption.weight(.semibold))
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(.white.opacity(0.16), in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(audioEngine.dj.isPivoting)
            .accessibilityLabel("Switch Vibe or Next Set")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.white.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func trackMetadataAndPreferenceRow(for track: Track) -> some View {
        HStack(alignment: .center, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(track.metadata.title)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.white)
                        .lineLimit(1)

                    if track.isExplicit {
                        ContentRatingBadgeView()
                    }
                }

                clickableArtistAndAlbumLine(for: track)
            }

            Spacer(minLength: 4)

            HStack(spacing: 4) {
                Button {
                    HumHaptics.lightTick()
                    let next: Preference = track.preference == .disliked ? .neutral : .disliked
                    Task { await onSetPreference(track, next) }
                } label: {
                    Image(systemName: track.preference == .disliked ? "hand.thumbsdown.fill" : "hand.thumbsdown")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(track.preference == .disliked ? .orange : .white.opacity(0.72))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(track.preference == .disliked ? "Remove Dislike" : "Dislike Track")

                Button {
                    HumHaptics.lightTick()
                    let next: Preference = track.preference == .liked ? .neutral : .liked
                    Task { await onSetPreference(track, next) }
                } label: {
                    Image(systemName: track.preference == .liked ? "heart.fill" : "heart")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(track.preference == .liked ? .pink : .white.opacity(0.78))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(track.preference == .liked ? "Remove Like" : "Like Track")
            }
        }
    }

    private func clickableArtistAndAlbumLine(for track: Track) -> some View {
        let artistName = (track.metadata.artist ?? track.metadata.albumArtist)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let albumName = track.metadata.album?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        return HStack(spacing: 6) {
            if let artistName, !artistName.isEmpty {
                Button {
                    dismiss()
                    onNavigate(.artist(name: artistName))
                } label: {
                    Text(artistName)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white.opacity(0.82))
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Go to artist \(artistName)")
            } else {
                Text("Unknown Artist")
                    .font(.subheadline)
                    .foregroundStyle(.white.opacity(0.68))
                    .lineLimit(1)
            }

            if let albumName, !albumName.isEmpty {
                Text("·")
                    .font(.subheadline)
                    .foregroundStyle(.white.opacity(0.45))

                Button {
                    dismiss()
                    onNavigate(
                        .album(
                            album: albumName,
                            artist: track.metadata.albumArtist ?? track.metadata.artist,
                            artworkHash: track.artworkHash,
                            year: track.metadata.year
                        )
                    )
                } label: {
                    Text(albumName)
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.68))
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Go to album \(albumName)")
            }
        }
    }

    // MARK: - Lyrics Mode

    private func lyricsModeBody(for track: Track) -> some View {
        VStack(spacing: 12) {
            HStack(spacing: 12) {
                ArtworkImageView(
                    artworkHash: track.artworkHash,
                    cache: artworkCache,
                    fetcher: fetcher,
                    size: 48,
                    cornerRadius: 8
                )

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(track.metadata.title)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                        if track.isExplicit {
                            ContentRatingBadgeView()
                        }
                    }

                    Text(HumFormatting.artistDisplay(for: track))
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.72))
                        .lineLimit(1)
                }

                Spacer()

                Button {
                    HumHaptics.lightTick()
                    let next: Preference = track.preference == .liked ? .neutral : .liked
                    Task { await onSetPreference(track, next) }
                } label: {
                    Image(systemName: track.preference == .liked ? "heart.fill" : "heart")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(track.preference == .liked ? .pink : .white.opacity(0.78))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(track.preference == .liked ? "Remove Like" : "Like Track")
            }
            .padding(.top, 4)

            NowPlayingLyricsView(
                lyricsViewModel: lyricsViewModel,
                audioEngine: audioEngine,
                onRefresh: {
                    Task {
                        await lyricsViewModel.loadLyrics(forTrackId: track.id, forceRefresh: true)
                    }
                }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    // MARK: - Scrubber & Transport

    private var scrubberSection: some View {
        let displayTime = isScrubbing ? scrubTimeSeconds : audioEngine.currentTimeSeconds
        let totalDuration = max(1, audioEngine.durationSeconds)
        let progress = min(max(0, displayTime / totalDuration), 1)
        let remaining = max(0, audioEngine.durationSeconds - displayTime)

        return VStack(spacing: 4) {
            GeometryReader { proxy in
                let width = max(1, proxy.size.width)
                let trackHeight: CGFloat = isScrubbing ? 11 : 6

                ZStack(alignment: .leading) {
                    Capsule(style: .continuous)
                        .fill(Color.white.opacity(isScrubbing ? 0.28 : 0.20))
                        .frame(height: trackHeight)

                    Capsule(style: .continuous)
                        .fill(Color.white.opacity(isScrubbing ? 0.98 : 0.86))
                        .frame(width: max(trackHeight, width * progress), height: trackHeight)
                        .shadow(
                            color: .white.opacity(isScrubbing ? 0.35 : 0),
                            radius: isScrubbing ? 6 : 0
                        )
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
                .contentShape(Rectangle())
                .animation(.spring(response: 0.26, dampingFraction: 0.72), value: isScrubbing)
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            if !isScrubbing {
                                isScrubbing = true
                                HumHaptics.selectionTick()
                            }
                            let clampedRatio = min(max(0, value.location.x / width), 1)
                            scrubTimeSeconds = clampedRatio * totalDuration
                        }
                        .onEnded { value in
                            let clampedRatio = min(max(0, value.location.x / width), 1)
                            let targetSeconds = clampedRatio * totalDuration
                            scrubTimeSeconds = targetSeconds
                            isScrubbing = false
                            audioEngine.seek(to: targetSeconds)
                        }
                )
            }
            .frame(height: 44)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Playback Position")
            .accessibilityValue("\(HumFormatting.duration(displayTime)) of \(HumFormatting.duration(totalDuration))")
            .accessibilityAdjustableAction { direction in
                let step = 10.0
                switch direction {
                case .increment:
                    audioEngine.seek(to: min(totalDuration, audioEngine.currentTimeSeconds + step))
                case .decrement:
                    audioEngine.seek(to: max(0, audioEngine.currentTimeSeconds - step))
                @unknown default:
                    break
                }
            }

            HStack {
                Text(HumFormatting.duration(displayTime))
                Spacer()
                Text("-\(HumFormatting.duration(remaining))")
            }
            .font(.caption.weight(isScrubbing ? .semibold : .regular).monospacedDigit())
            .foregroundStyle(isScrubbing ? .white.opacity(0.95) : .white.opacity(0.68))
            .animation(.easeInOut(duration: 0.18), value: isScrubbing)
        }
    }

    private var transportControls: some View {
        HStack(spacing: 0) {
            Button {
                HumHaptics.selectionTick()
                audioEngine.toggleShuffle()
            } label: {
                Image(systemName: "shuffle")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(audioEngine.queue.shuffled ? Color.accentColor : .white.opacity(0.72))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(audioEngine.queue.shuffled ? "Shuffle On" : "Shuffle Off")

            Spacer()

            Button {
                HumHaptics.selectionTick()
                audioEngine.previousTrack()
            } label: {
                Image(systemName: "backward.fill")
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 52, height: 52)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Previous Track")

            Spacer()

            Button {
                HumHaptics.mediumTick()
                audioEngine.togglePlayPause()
            } label: {
                Image(systemName: audioEngine.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 64))
                    .foregroundStyle(.white)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 72, height: 72)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(audioEngine.isPlaying ? "Pause" : "Play")

            Spacer()

            Button {
                HumHaptics.selectionTick()
                audioEngine.nextTrack()
            } label: {
                Image(systemName: "forward.fill")
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(canSkipNext ? .white : .white.opacity(0.32))
                    .frame(width: 52, height: 52)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canSkipNext)
            .accessibilityLabel("Next Track")

            Spacer()

            Button {
                HumHaptics.selectionTick()
                audioEngine.cycleRepeatMode()
            } label: {
                Image(systemName: repeatSymbol)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(audioEngine.queue.repeatMode == .off ? .white.opacity(0.72) : Color.accentColor)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(repeatLabel)
        }
    }

    // MARK: - Bottom Utility Bar (Lyrics, AirPlay, SleepTimer, Queue)

    private var bottomUtilityBar: some View {
        HStack {
            // Lyrics Toggle
            Button {
                HumHaptics.selectionTick()
                withAnimation(.easeInOut(duration: 0.22)) {
                    isShowingLyrics.toggle()
                }
            } label: {
                Image(systemName: isShowingLyrics ? "quote.bubble.fill" : "quote.bubble")
                    .font(.title3)
                    .foregroundStyle(isShowingLyrics ? Color.accentColor : .white.opacity(0.82))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isShowingLyrics ? "Hide Lyrics" : "Show Lyrics")

            Spacer()

            // AirPlay Route Picker
            AirPlayRoutePickerView()
                .frame(width: 44, height: 44)

            Spacer()

            // Compact EQ Quick-Picker Pill
            Button {
                HumHaptics.selectionTick()
                isEqSheetPresented = true
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "slider.vertical.3")
                        .font(.caption.weight(.bold))
                    Text(compactEqPillLabel)
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(eqViewModel.eqEnabled ? Color.white : Color.white.opacity(0.65))
                .padding(.horizontal, 11)
                .padding(.vertical, 7)
                .background(
                    (eqViewModel.eqEnabled ? Color.accentColor.opacity(0.32) : Color.white.opacity(0.10)),
                    in: Capsule()
                )
                .overlay {
                    Capsule()
                        .strokeBorder(
                            eqViewModel.eqEnabled ? Color.accentColor.opacity(0.55) : Color.white.opacity(0.16),
                            lineWidth: 0.75
                        )
                }
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(eqAccessibilityLabel)

            Spacer()

            // Sleep Timer
            Button {
                isSleepTimerPresented = true
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: audioEngine.sleepTimer.snapshot.isActive ? "moon.zzz.fill" : "moon.zzz")
                        .font(.title3)
                    if let label = audioEngine.sleepTimer.snapshot.label,
                       audioEngine.sleepTimer.snapshot.isActive
                    {
                        Text(label)
                            .font(.caption2.weight(.bold).monospacedDigit())
                    }
                }
                .foregroundStyle(audioEngine.sleepTimer.snapshot.isActive ? Color.accentColor : .white.opacity(0.82))
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(sleepTimerAccessibilityLabel)

            Spacer()

            // Interactive Queue
            Button {
                isQueuePresented = true
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "list.bullet")
                        .font(.title3)
                    let upNextCount = audioEngine.queue.metrics.upNextCount
                    if upNextCount > 0 {
                        Text("\(upNextCount)")
                            .font(.caption2.weight(.bold).monospacedDigit())
                    }
                }
                .foregroundStyle(.white.opacity(0.82))
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open Queue")
        }
    }

    // MARK: - Status & Empty State

    @ViewBuilder
    private var statusBannerRow: some View {
        if let error = audioEngine.errorMessage {
            Text(error)
                .font(.footnote)
                .foregroundStyle(.orange)
                .multilineTextAlignment(.center)
                .lineLimit(2)
        } else if let notice = audioEngine.statusNotice {
            Text(notice)
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.7))
                .multilineTextAlignment(.center)
                .lineLimit(2)
        } else if let eqNotice = eqViewModel.routeSwitchNotice {
            Label(eqNotice, systemImage: "slider.vertical.3")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.white.opacity(0.88))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(.white.opacity(0.12), in: Capsule())
                .lineLimit(1)
        }
    }

    private var emptyState: some View {
        VStack(spacing: 16) {
            HStack {
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.85))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)

            Spacer()

            ContentUnavailableView(
                "Nothing Playing",
                systemImage: "music.note",
                description: Text("Pick a track or start hum DJ to begin listening.")
            )

            Spacer()
        }
    }

    // MARK: - Helpers

    private var canSkipNext: Bool {
        audioEngine.queue.state.canAdvance(reason: .manual)
    }

    private var repeatSymbol: String {
        switch audioEngine.queue.repeatMode {
        case .off, .all:
            return "repeat"
        case .one:
            return "repeat.1"
        }
    }

    private var repeatLabel: String {
        switch audioEngine.queue.repeatMode {
        case .off:
            return "Repeat Off"
        case .all:
            return "Repeat All"
        case .one:
            return "Repeat One"
        }
    }

    private var sleepTimerAccessibilityLabel: String {
        if let label = audioEngine.sleepTimer.snapshot.label,
           audioEngine.sleepTimer.snapshot.isActive
        {
            return "Sleep Timer: \(label)"
        }
        return "Sleep Timer"
    }

    private var compactEqPillLabel: String {
        guard eqViewModel.eqEnabled else {
            return "EQ Off"
        }
        guard let name = eqViewModel.activeProfile?.name else {
            return "EQ"
        }
        if name.count <= 12 {
            return name
        }
        if name.localizedCaseInsensitiveContains("SLK300") {
            return "SLK300"
        }
        if name.localizedCaseInsensitiveContains("AirPods") {
            return "AirPods"
        }
        if name.localizedCaseInsensitiveContains("Logitech") {
            return "Pro X"
        }
        return String(name.prefix(10)) + "…"
    }

    private var eqAccessibilityLabel: String {
        if eqViewModel.eqEnabled, let name = eqViewModel.activeProfile?.name {
            return "Equalizer: \(name)"
        }
        return "Equalizer Off"
    }

    private func updateAmbientDrift(isPlaying: Bool) {
        if isPlaying && scenePhase == .active && !reduceMotion {
            withAnimation(.easeInOut(duration: 6.5).repeatForever(autoreverses: true)) {
                ambientDriftPhase = true
            }
        } else {
            withAnimation(.easeInOut(duration: 0.55)) {
                ambientDriftPhase = false
            }
        }
    }

    private func updateAmbientPalette(forHash hash: String?) async {
        if let cached = ArtworkAmbientColor.cachedPalette(forHash: hash) {
            ambientPalette = cached
            return
        }
        let resolved = await ArtworkAmbientColor.resolvePalette(
            forHash: hash,
            cache: artworkCache,
            fetcher: fetcher
        )
        guard !Task.isCancelled else { return }
        ambientPalette = resolved
    }
}
