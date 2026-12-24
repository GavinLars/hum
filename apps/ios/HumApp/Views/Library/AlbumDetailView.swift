import HumKit
import SwiftUI

/// Editorial Album detail view matching `ArtistDetailView`'s full-bleed ambient wash:
/// - Edge-to-edge color-extracted ambient backdrop extending behind Dynamic Island / status bar
/// - Floating Liquid Glass `<` back & `•••` header pills transitioning to a frosted title bar on scroll
/// - Crisp square artwork with ambient & depth shadow, clickable Artist link, and Play / Shuffle /
///   Smart Flow (`FlowOrder`) / Download glass pills
/// - Canonical `(discNumber, trackNumber)` track list with multi-disc headers and `↓` offline badges
struct AlbumDetailView: View {
    @Environment(\.dismiss) private var dismiss

    let albumName: String
    let artistName: String?
    let initialArtworkHash: String?
    let initialYear: Int?
    let libraryViewModel: LibraryViewModel
    let playlistsViewModel: PlaylistsViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let offlineDownloadManager: OfflineDownloadManager?
    let preferredOfflineQuality: AudioQualityTier
    let onNavigate: (HumNavigationRoute) -> Void
    let makeTrackActions: (Track) -> TrackRowActions

    @State private var tracks: [Track] = []
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var ambientColor: Color = ArtworkAmbientColor.defaultAccent
    @State private var scrollOffset: CGFloat = 0

    private static let scrollSpaceName = "albumEditorialScroll"

    var body: some View {
        ZStack(alignment: .top) {
            HumTheme.background
                .ignoresSafeArea()

            // Full-bleed edge-to-edge ambient wash extending behind Dynamic Island / status bar.
            ambientBackdrop

            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 22) {
                    albumHeroHeader

                    if isLoading && tracks.isEmpty {
                        ProgressView("Loading album…")
                            .tint(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 48)
                    } else if let errorMessage {
                        ContentUnavailableView(
                            "Unable to Load Album",
                            systemImage: "exclamationmark.triangle",
                            description: Text(errorMessage)
                        )
                        .padding(.vertical, 40)
                    } else if tracks.isEmpty {
                        ContentUnavailableView(
                            "No Playable Tracks",
                            systemImage: "music.note",
                            description: Text("No tracks are available for this album with your current filters.")
                        )
                        .padding(.vertical, 40)
                    } else {
                        trackListSection
                    }
                }
                .padding(.bottom, 32)
            }
            .coordinateSpace(name: Self.scrollSpaceName)
            .ignoresSafeArea(edges: .top)
            .onPreferenceChange(EditorialScrollOffsetKey.self) { newValue in
                if abs(newValue - scrollOffset) >= 0.5 {
                    scrollOffset = newValue
                }
            }
            .refreshable {
                await loadAlbum()
            }

            EditorialFloatingHeaderBar(
                title: albumName,
                collapseProgress: headerCollapseProgress,
                onBack: { dismiss() }
            ) {
                headerMenuItems
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .animation(.easeInOut(duration: 0.45), value: ambientColor)
        .task(id: "\(albumName)-\(artistName ?? "")-\(libraryViewModel.familyMode)-\(libraryViewModel.hideLiveRecordings)") {
            await loadAlbum()
        }
        .task(id: resolvedArtworkHash) {
            await refreshAmbientColor()
        }
    }

    // MARK: - Ambient Full-Bleed Wash

    private var ambientCanvasColor: Color {
        ArtworkAmbientColor.editorialCanvasColor(from: ambientColor)
    }

    private var ambientBackdrop: some View {
        let stretch = max(0, scrollOffset)
        return ZStack(alignment: .top) {
            // Continuous editorial ambient dissolve into `ambientCanvasColor` and gently down into
            // `HumTheme.background` across the track list with zero hard horizontal seam.
            LinearGradient(
                stops: [
                    .init(color: ambientColor.opacity(0.84), location: 0.0),
                    .init(color: ambientCanvasColor, location: 0.44),
                    .init(color: ambientCanvasColor.opacity(0.76), location: 0.70),
                    .init(color: HumTheme.background, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 680 + stretch)

            RadialGradient(
                colors: [
                    ambientColor.opacity(0.42),
                    Color.clear,
                ],
                center: .top,
                startRadius: 20,
                endRadius: 340
            )
            .frame(height: 440 + stretch)
        }
        .ignoresSafeArea(edges: .top)
        .allowsHitTesting(false)
    }

    // MARK: - Editorial Album Hero

    private var albumHeroHeader: some View {
        VStack(spacing: 18) {
            // Scroll offset tracker anchored at top of hero content.
            GeometryReader { proxy in
                Color.clear.preference(
                    key: EditorialScrollOffsetKey.self,
                    value: proxy.frame(in: .named(Self.scrollSpaceName)).minY
                )
            }
            .frame(height: 0)

            let stretchScale = 1.0 + min(0.08, max(0, scrollOffset) / 900.0)

            ArtworkImageView(
                artworkHash: resolvedArtworkHash,
                cache: artworkCache,
                fetcher: fetcher,
                size: 228,
                cornerRadius: 16
            )
            .scaleEffect(stretchScale)
            .shadow(color: .black.opacity(0.42), radius: 22, x: 0, y: 12)
            .shadow(color: ambientColor.opacity(0.40), radius: 18, x: 0, y: 6)
            .padding(.top, 118)

            VStack(spacing: 5) {
                HStack(spacing: 6) {
                    Text(albumName)
                        .font(.title2.weight(.bold))
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)

                    if albumHasExplicitTracks {
                        ContentRatingBadgeView()
                    }
                }

                if let resolvedArtist = resolvedArtistName {
                    Button {
                        HumHaptics.lightTick()
                        onNavigate(.artist(name: resolvedArtist))
                    } label: {
                        HStack(spacing: 4) {
                            Text(resolvedArtist)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(Color.accentColor.opacity(0.75))
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Go to Artist \(resolvedArtist)")
                }

                if !metadataLine.isEmpty {
                    Text(metadataLine)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.white.opacity(0.70))
                }
            }
            .padding(.horizontal, 20)

            // Play / Shuffle / Smart Flow (FlowOrder) Liquid Glass Pills
            VStack(spacing: 10) {
                HStack(spacing: 10) {
                    Button {
                        HumHaptics.lightTick()
                        Task {
                            await playlistsViewModel.playCollection(
                                tracks: tracks,
                                mode: .inOrder,
                                contextSource: PlaybackContextSource(kind: .album, label: albumName)
                            )
                        }
                    } label: {
                        Label("Play", systemImage: "play.fill")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(Color(red: 0.05, green: 0.06, blue: 0.09))
                            .frame(maxWidth: .infinity, minHeight: 46)
                            .background(Color.white, in: Capsule(style: .continuous))
                            .shadow(color: .black.opacity(0.26), radius: 10, x: 0, y: 4)
                    }
                    .buttonStyle(EditorialSpringPressStyle())
                    .disabled(tracks.isEmpty)
                    .opacity(tracks.isEmpty ? 0.45 : 1)

                    Button {
                        HumHaptics.lightTick()
                        Task {
                            await playlistsViewModel.playCollection(
                                tracks: tracks,
                                mode: .shuffle,
                                contextSource: PlaybackContextSource(kind: .album, label: albumName)
                            )
                        }
                    } label: {
                        Label("Shuffle", systemImage: "shuffle")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.horizontal, 10)
                    }
                    .buttonStyle(HumGlassPillButtonStyle(emphasis: .glass, minHeight: 46))
                    .disabled(tracks.isEmpty)
                    .opacity(tracks.isEmpty ? 0.45 : 1)
                }

                // Smart Flow (FlowOrder) & Download Liquid Glass Controls
                HStack(spacing: 10) {
                    Button {
                        HumHaptics.lightTick()
                        Task {
                            await playlistsViewModel.playCollection(
                                tracks: tracks,
                                mode: .flowOrder(.smooth),
                                contextSource: PlaybackContextSource(kind: .album, label: albumName)
                            )
                        }
                    } label: {
                        Group {
                            if playlistsViewModel.isApplyingFlowOrder {
                                ProgressView()
                                    .tint(.white)
                            } else {
                                Label("Smart Flow", systemImage: "waveform.path")
                                    .font(.subheadline.weight(.semibold))
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 12)
                    }
                    .buttonStyle(HumGlassPillButtonStyle(emphasis: .accentGlass, minHeight: 44))
                    .disabled(tracks.isEmpty || playlistsViewModel.isApplyingFlowOrder)
                    .opacity(tracks.isEmpty ? 0.45 : 1)
                    .accessibilityLabel("Play album with Smart Flow")
                }

                OfflineDownloadControlView(
                    bundleId: offlineBundleId,
                    kind: .album,
                    sourceId: offlineSourceId,
                    name: albumName,
                    subtitle: resolvedArtistName,
                    artworkHash: resolvedArtworkHash,
                    tracks: tracks,
                    defaultQuality: preferredOfflineQuality,
                    familyMode: audioEngine.familyMode,
                    downloadManager: offlineDownloadManager
                )
            }
            .padding(.horizontal, HumTheme.horizontalPadding)
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Canonical (discNumber, trackNumber) Track List

    private var trackListSection: some View {
        let groupedDiscs = discGroups
        let showDiscHeaders = groupedDiscs.count > 1

        return LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(groupedDiscs, id: \.discNumber) { group in
                if showDiscHeaders {
                    Text("Disc \(group.discNumber)")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, HumTheme.horizontalPadding)
                        .padding(.top, 16)
                        .padding(.bottom, 8)
                }

                ForEach(Array(group.tracks.enumerated()), id: \.element.id) { index, track in
                    TrackRowView(
                        track: track,
                        artworkCache: artworkCache,
                        fetcher: fetcher,
                        isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                        isPlaying: audioEngine.isPlaying,
                        trackNumberOverride: track.metadata.trackNumber ?? (index + 1),
                        showArtwork: false,
                        onTap: {
                            audioEngine.play(
                                track: track,
                                in: tracks,
                                contextSource: PlaybackContextSource(kind: .album, label: albumName)
                            )
                        },
                        actions: makeTrackActions(track)
                    )
                    .padding(.horizontal, HumTheme.horizontalPadding)

                    if track.id != group.tracks.last?.id {
                        Divider()
                            .overlay(HumTheme.subtleDivider)
                            .padding(.leading, 56)
                    }
                }
            }
        }
    }

    // MARK: - Header Overflow Menu

    @ViewBuilder
    private var headerMenuItems: some View {
        if !tracks.isEmpty {
            Button {
                Task {
                    await playlistsViewModel.playCollection(
                        tracks: tracks,
                        mode: .inOrder,
                        contextSource: PlaybackContextSource(kind: .album, label: albumName)
                    )
                }
            } label: {
                Label("Play", systemImage: "play.fill")
            }

            Button {
                Task {
                    await playlistsViewModel.playCollection(
                        tracks: tracks,
                        mode: .shuffle,
                        contextSource: PlaybackContextSource(kind: .album, label: albumName)
                    )
                }
            } label: {
                Label("Shuffle", systemImage: "shuffle")
            }

            Button {
                Task {
                    await playlistsViewModel.playCollection(
                        tracks: tracks,
                        mode: .flowOrder(.smooth),
                        contextSource: PlaybackContextSource(kind: .album, label: albumName)
                    )
                }
            } label: {
                Label("Play with Smart Flow", systemImage: "waveform.path")
            }

            Divider()

            Button {
                for track in tracks.reversed() {
                    audioEngine.playNext(track)
                }
            } label: {
                Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
            }

            Button {
                for track in tracks {
                    audioEngine.addToQueue(track)
                }
            } label: {
                Label("Add to Queue", systemImage: "text.badge.plus")
            }

            Divider()

            Button {
                Task {
                    try? await libraryViewModel.startRadio(
                        seed: .album(album: albumName, albumArtist: resolvedArtistName),
                        label: "\(albumName) Radio"
                    )
                }
            } label: {
                Label("Start Album Radio", systemImage: "dot.radiowaves.left.and.right")
            }
        }

        if let resolvedArtist = resolvedArtistName {
            Divider()
            Button {
                onNavigate(.artist(name: resolvedArtist))
            } label: {
                Label("Go to Artist", systemImage: "person.wave.2")
            }
        }
    }

    // MARK: - Derived Properties

    private var headerCollapseProgress: CGFloat {
        min(1, max(0, (-scrollOffset - 260) / 80))
    }

    private var resolvedArtworkHash: String? {
        initialArtworkHash ?? tracks.first?.artworkHash
    }

    private var resolvedArtistName: String? {
        artistName ?? tracks.first?.metadata.albumArtist ?? tracks.first?.metadata.artist
    }

    private var albumHasExplicitTracks: Bool {
        tracks.contains(where: \.isExplicit)
    }

    private var offlineSourceId: String {
        OfflineBundleIdentifier.albumSourceId(album: albumName, artist: artistName)
    }

    private var offlineBundleId: String {
        OfflineBundleIdentifier.make(kind: .album, sourceId: offlineSourceId)
    }

    private var metadataLine: String {
        var parts: [String] = []
        if let year = initialYear ?? tracks.first?.metadata.year {
            parts.append(String(year))
        }
        if !tracks.isEmpty {
            parts.append(HumFormatting.trackCountLabel(tracks.count))
            let totalDuration = tracks.reduce(0) { $0 + $1.durationSeconds }
            parts.append(HumFormatting.duration(totalDuration))
        }
        return parts.joined(separator: " · ")
    }

    private struct DiscGroup {
        let discNumber: Int
        let tracks: [Track]
    }

    private var discGroups: [DiscGroup] {
        var groups: [DiscGroup] = []
        for track in tracks {
            let disc = track.metadata.discNumber ?? 1
            if let lastIndex = groups.indices.last, groups[lastIndex].discNumber == disc {
                groups[lastIndex] = DiscGroup(discNumber: disc, tracks: groups[lastIndex].tracks + [track])
            } else {
                groups.append(DiscGroup(discNumber: disc, tracks: [track]))
            }
        }
        return groups
    }

    // MARK: - Data & Ambient Color Loading

    private func loadAlbum() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            tracks = try await libraryViewModel.loadAlbumTracks(album: albumName, artist: artistName)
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

    private func refreshAmbientColor() async {
        if let cached = ArtworkAmbientColor.cachedAccentColor(forHash: resolvedArtworkHash) {
            ambientColor = cached
            return
        }
        let resolved = await ArtworkAmbientColor.resolveAccentColor(
            forHash: resolvedArtworkHash,
            cache: artworkCache,
            fetcher: fetcher
        )
        guard !Task.isCancelled else { return }
        ambientColor = resolved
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
        ).sortedInCanonicalAlbumOrder()
        errorMessage = nil
        return true
    }
}
