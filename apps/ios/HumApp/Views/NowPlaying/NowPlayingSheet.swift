import HumKit
import SwiftUI
import UIKit

/// Full-screen iPhone Air Now Playing sheet launched from the persistent Mini-Player.
/// Provides high-craft artwork presentation with ambient color backdrop, clickable Artist & Album
/// navigation, `hum` DJ chapter pivot, smooth scrubbing, Like/Dislike (`Preference`), AirPlay
/// route switching, live time-synced Lyrics, interactive Queue (`FlowOrder`), and `SleepTimer`.
struct NowPlayingSheet: View {
    @Environment(\.dismiss) private var dismiss

    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let lyricsViewModel: LyricsViewModel
    let onSetPreference: (Track, Preference) async -> Void
    let onPivotDj: () async -> Void
    let onNavigate: (HumNavigationRoute) -> Void

    @State private var isScrubbing = false
    @State private var scrubTimeSeconds: Double = 0
    @State private var isShowingLyrics = false
    @State private var isQueuePresented = false
    @State private var isSleepTimerPresented = false
    @State private var ambientColor: Color = ArtworkAmbientColor.defaultAccent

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
            await updateAmbientColor(forHash: audioEngine.currentTrack?.artworkHash)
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
    }

    // MARK: - Ambient Backdrop

    private var ambientBackdrop: some View {
        LinearGradient(
            colors: [
                ambientColor,
                ambientColor.opacity(0.65),
                Color(red: 0.06, green: 0.07, blue: 0.10),
            ],
            startPoint: .top,
            endPoint: .bottom
        )
        .ignoresSafeArea()
        .animation(.easeInOut(duration: 0.45), value: ambientColor)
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
                .scaleEffect(audioEngine.isPlaying ? 1.0 : 0.92)
                .shadow(color: .black.opacity(0.45), radius: 22, x: 0, y: 12)
                .animation(.spring(response: 0.35, dampingFraction: 0.78), value: audioEngine.isPlaying)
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
        let remaining = max(0, audioEngine.durationSeconds - displayTime)

        return VStack(spacing: 6) {
            Slider(
                value: Binding(
                    get: { min(max(0, displayTime), totalDuration) },
                    set: { scrubTimeSeconds = $0 }
                ),
                in: 0 ... totalDuration,
                onEditingChanged: { editing in
                    isScrubbing = editing
                    if editing {
                        scrubTimeSeconds = audioEngine.currentTimeSeconds
                    } else {
                        audioEngine.seek(to: scrubTimeSeconds)
                    }
                }
            )
            .tint(.white)

            HStack {
                Text(HumFormatting.duration(displayTime))
                Spacer()
                Text("-\(HumFormatting.duration(remaining))")
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.white.opacity(0.68))
        }
    }

    private var transportControls: some View {
        HStack(spacing: 0) {
            Button {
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
                audioEngine.togglePlayPause()
            } label: {
                Image(systemName: audioEngine.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 64))
                    .foregroundStyle(.white)
                    .frame(width: 72, height: 72)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(audioEngine.isPlaying ? "Pause" : "Play")

            Spacer()

            Button {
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

    private func updateAmbientColor(forHash hash: String?) async {
        guard let hash, !hash.isEmpty else {
            ambientColor = ArtworkAmbientColor.defaultAccent
            return
        }
        let data = await artworkCache.artworkData(forHash: hash, fetcher: fetcher, square: true)
        guard !Task.isCancelled else { return }
        if let data, let image = UIImage(data: data) {
            ambientColor = ArtworkAmbientColor.extractAccentColor(from: image)
        } else {
            ambientColor = ArtworkAmbientColor.defaultAccent
        }
    }
}
