import HumKit
import SwiftUI

/// Unified detail view for manual `Playlist`s, `SmartPlaylist`s, and `Vibe`s
/// with 1-tap Play, Shuffle, and Smart Flow (`FlowOrder`) controls.
struct PlaylistDetailView: View {
    enum Source: Hashable {
        case playlist(Playlist)
        case smartPlaylist(SmartPlaylist)
        case vibe(Vibe)
    }

    let source: Source
    let playlistsViewModel: PlaylistsViewModel
    let libraryViewModel: LibraryViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let offlineDownloadManager: OfflineDownloadManager?
    let preferredOfflineQuality: AudioQualityTier
    let makeTrackActions: (Track, (() -> Void)?) -> TrackRowActions

    @State private var tracks: [Track] = []
    @State private var currentPlaylist: Playlist?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var isPresentingRenameAlert = false
    @State private var renameText = ""

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                headerView

                if let errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 16)
                }

                if isLoading && tracks.isEmpty {
                    ProgressView("Loading tracks…")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                } else if tracks.isEmpty {
                    ContentUnavailableView(
                        "No Tracks",
                        systemImage: "music.note.list",
                        description: Text("No tracks match this collection right now.")
                    )
                    .padding(.vertical, 40)
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(tracks) { track in
                            let removeHandler: (() -> Void)? = manualPlaylistId.map { playlistId in
                                {
                                    Task { await removeTrack(track.id, from: playlistId) }
                                }
                            }
                            TrackRowView(
                                track: track,
                                artworkCache: artworkCache,
                                fetcher: fetcher,
                                isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                                isPlaying: audioEngine.isPlaying,
                                onTap: {
                                    audioEngine.play(
                                        track: track,
                                        in: tracks,
                                        contextSource: contextSource
                                    )
                                },
                                actions: makeTrackActions(track, removeHandler)
                            )
                            .padding(.horizontal, 16)
                            Divider().padding(.leading, 76)
                        }
                    }
                }
            }
            .padding(.vertical, 12)
        }
        .navigationTitle(displayTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if manualPlaylistId != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        renameText = displayTitle
                        isPresentingRenameAlert = true
                    } label: {
                        Text("Rename")
                            .frame(minHeight: 44)
                    }
                }
            }
        }
        .alert("Rename Playlist", isPresented: $isPresentingRenameAlert) {
            TextField("Playlist name", text: $renameText)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                Task { await renameCurrentPlaylist() }
            }
            .disabled(renameText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .refreshable {
            await loadTracks()
        }
        .task(id: "\(sourceTaskKey)-\(libraryViewModel.familyMode)-\(libraryViewModel.hideLiveRecordings)") {
            await loadTracks()
        }
    }

    // MARK: - Header

    private var headerView: some View {
        VStack(spacing: 14) {
            coverView

            VStack(spacing: 4) {
                Text(displayTitle)
                    .font(.title2.weight(.bold))
                    .multilineTextAlignment(.center)

                if let subtitle = displaySubtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                if !tracks.isEmpty {
                    let totalDuration = tracks.reduce(0) { $0 + $1.durationSeconds }
                    Text("\(HumFormatting.trackCountLabel(tracks.count)) · \(HumFormatting.duration(totalDuration))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            // 1-Tap Play, Shuffle, and Smart Flow (FlowOrder)
            HStack(spacing: 8) {
                Button {
                    Task {
                        await playlistsViewModel.playCollection(
                            tracks: tracks,
                            mode: .inOrder,
                            contextSource: contextSource
                        )
                    }
                } label: {
                    Label("Play", systemImage: "play.fill")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .disabled(tracks.isEmpty)

                Button {
                    Task {
                        await playlistsViewModel.playCollection(
                            tracks: tracks,
                            mode: .shuffle,
                            contextSource: contextSource
                        )
                    }
                } label: {
                    Label("Shuffle", systemImage: "shuffle")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(tracks.isEmpty)

                Button {
                    Task {
                        await playlistsViewModel.playCollection(
                            tracks: tracks,
                            mode: .flowOrder(.smooth),
                            contextSource: contextSource
                        )
                    }
                } label: {
                    Group {
                        if playlistsViewModel.isApplyingFlowOrder {
                            ProgressView()
                        } else {
                            Label("Flow", systemImage: "waveform.path")
                                .font(.subheadline.weight(.semibold))
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(tracks.isEmpty || playlistsViewModel.isApplyingFlowOrder)
                .accessibilityLabel("Play with Smart Flow")
            }

            OfflineDownloadControlView(
                bundleId: offlineBundleId,
                kind: offlineBundleKind,
                sourceId: offlineSourceId,
                name: displayTitle,
                subtitle: displaySubtitle,
                artworkHash: offlineArtworkHash,
                tracks: tracks,
                defaultQuality: preferredOfflineQuality,
                familyMode: audioEngine.familyMode,
                downloadManager: offlineDownloadManager
            )
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
    }

    @ViewBuilder
    private var coverView: some View {
        switch source {
        case let .playlist(playlist):
            PlaylistCoverView(
                playlist: currentPlaylist ?? playlist,
                cache: artworkCache,
                fetcher: fetcher,
                size: 184,
                cornerRadius: 16
            )
            .shadow(color: .black.opacity(0.32), radius: 14, x: 0, y: 8)

        case .smartPlaylist:
            LinearGradient(
                colors: PlaylistCoverPreset.violet.gradientColors,
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .overlay {
                Image(systemName: "wand.and.stars")
                    .font(.system(size: 56, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.92))
            }
            .frame(width: 184, height: 184)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .shadow(color: .black.opacity(0.32), radius: 14, x: 0, y: 8)

        case let .vibe(vibe):
            LinearGradient(
                colors: vibe.coverPreset.gradientColors,
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .overlay {
                Image(systemName: vibe.icon.systemImageName)
                    .font(.system(size: 56, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.92))
            }
            .frame(width: 184, height: 184)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .shadow(color: .black.opacity(0.32), radius: 14, x: 0, y: 8)
        }
    }

    // MARK: - Helpers

    private var sourceTaskKey: String {
        switch source {
        case let .playlist(playlist):
            return "playlist:\(playlist.id)"
        case let .smartPlaylist(smart):
            return "smart:\(smart.id)"
        case let .vibe(vibe):
            return "vibe:\(vibe.id.rawValue)"
        }
    }

    private var offlineBundleKind: OfflineBundleKind {
        switch source {
        case .playlist:
            return .playlist
        case .smartPlaylist:
            return .smartPlaylist
        case .vibe:
            return .vibe
        }
    }

    private var offlineSourceId: String {
        switch source {
        case let .playlist(playlist):
            return playlist.id
        case let .smartPlaylist(smart):
            return smart.id
        case let .vibe(vibe):
            return vibe.id.rawValue
        }
    }

    private var offlineBundleId: String {
        OfflineBundleIdentifier.make(kind: offlineBundleKind, sourceId: offlineSourceId)
    }

    private var offlineArtworkHash: String? {
        switch source {
        case let .playlist(playlist):
            return (currentPlaylist ?? playlist).coverImageHash
                ?? (currentPlaylist ?? playlist).mosaicArtworkHashes.first
                ?? tracks.first?.artworkHash
        case .smartPlaylist, .vibe:
            return tracks.first?.artworkHash
        }
    }

    private var manualPlaylistId: String? {
        if case let .playlist(playlist) = source {
            return playlist.id
        }
        return nil
    }

    private var displayTitle: String {
        switch source {
        case let .playlist(playlist):
            return currentPlaylist?.name ?? playlist.name
        case let .smartPlaylist(smart):
            return smart.name
        case let .vibe(vibe):
            return vibe.label
        }
    }

    private var displaySubtitle: String? {
        switch source {
        case let .playlist(playlist):
            let description = (currentPlaylist?.description ?? playlist.description)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return description.isEmpty ? nil : description
        case .smartPlaylist:
            return "Smart Playlist"
        case let .vibe(vibe):
            return vibe.subtitle
        }
    }

    private var contextSource: PlaybackContextSource {
        switch source {
        case .playlist:
            return PlaybackContextSource(kind: .playlist, label: displayTitle)
        case .smartPlaylist:
            return PlaybackContextSource(kind: .smartPlaylist, label: displayTitle)
        case .vibe:
            return PlaybackContextSource(kind: .vibe, label: displayTitle)
        }
    }

    private func loadTracks() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            switch source {
            case let .playlist(playlist):
                let detail = try await playlistsViewModel.loadPlaylistDetail(id: playlist.id)
                currentPlaylist = detail.playlist
                tracks = detail.items
            case let .smartPlaylist(smart):
                let response = try await playlistsViewModel.loadSmartPlaylistTracks(
                    id: smart.id,
                    hideLiveRecordings: libraryViewModel.hideLiveRecordings
                )
                tracks = response.items
            case let .vibe(vibe):
                tracks = try await playlistsViewModel.loadVibeTracks(
                    vibe,
                    hideLiveRecordings: libraryViewModel.hideLiveRecordings
                )
            }
        } catch let apiError as HumAPIError {
            if loadFromOfflineFallbackIfAvailable() {
                return
            }
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            if loadFromOfflineFallbackIfAvailable() {
                return
            }
            errorMessage = error.localizedDescription
        }
    }

    private func loadFromOfflineFallbackIfAvailable() -> Bool {
        guard let store = offlineDownloadManager?.store,
              store.bundle(id: offlineBundleId) != nil
        else {
            return false
        }
        tracks = store.bundleTracks(
            forBundleId: offlineBundleId,
            familyMode: audioEngine.familyMode
        )
        errorMessage = nil
        return true
    }

    private func removeTrack(_ trackId: String, from playlistId: String) async {
        errorMessage = nil
        do {
            let updated = try await playlistsViewModel.removeTrack(playlistId: playlistId, trackId: trackId)
            currentPlaylist = updated
            tracks.removeAll { $0.id == trackId }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func renameCurrentPlaylist() async {
        guard let playlistId = manualPlaylistId else { return }
        let trimmed = renameText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        errorMessage = nil
        do {
            let updated = try await playlistsViewModel.renamePlaylist(id: playlistId, newName: trimmed)
            currentPlaylist = updated
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
