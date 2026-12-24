import HumKit
import SwiftUI

/// Full-bleed editorial detail view for a personalized `EditorialCollection`
/// (`Heavy Rotation`, `Your Essentials`, `Unheard Gems`):
/// - Matching fluid-mesh silk hero extending behind Dynamic Island / status bar and
///   dissolving seamlessly into the dark ambient body (zero hard horizontal seam).
/// - Floating Liquid Glass `<` back & `•••` header pills via `EditorialFloatingHeaderBar`.
/// - Prominent **Play**, **Shuffle**, and **Flow Order** buttons + complete playable track list.
struct EditorialCollectionDetailView: View {
    @Environment(\.dismiss) private var dismiss

    let collection: EditorialCollection
    let homeViewModel: HomeViewModel
    let playlistsViewModel: PlaylistsViewModel
    let libraryViewModel: LibraryViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let makeTrackActions: (Track) -> TrackRowActions

    @State private var resolvedCollection: EditorialCollection
    @State private var tracks: [Track]
    @State private var isLoading: Bool
    @State private var errorMessage: String?
    @State private var scrollOffset: CGFloat = 0

    private static let scrollSpaceName = "editorialCollectionScroll"

    init(
        collection: EditorialCollection,
        homeViewModel: HomeViewModel,
        playlistsViewModel: PlaylistsViewModel,
        libraryViewModel: LibraryViewModel,
        audioEngine: HumAudioEngine,
        artworkCache: ArtworkCache,
        fetcher: ArtworkDataFetching?,
        makeTrackActions: @escaping (Track) -> TrackRowActions
    ) {
        self.collection = collection
        self.homeViewModel = homeViewModel
        self.playlistsViewModel = playlistsViewModel
        self.libraryViewModel = libraryViewModel
        self.audioEngine = audioEngine
        self.artworkCache = artworkCache
        self.fetcher = fetcher
        self.makeTrackActions = makeTrackActions
        let initialTracks = AudioStreamResolver.filterPlayableTracks(
            collection.previewTracks,
            familyMode: audioEngine.familyMode
        )
        _resolvedCollection = State(initialValue: collection)
        _tracks = State(initialValue: initialTracks)
        _isLoading = State(initialValue: initialTracks.isEmpty)
    }

    private var palette: EditorialPosterPalette {
        EditorialPosterPalette.forCollection(resolvedCollection.paletteKey)
    }

    private var contextSource: PlaybackContextSource {
        PlaybackContextSource(kind: .library, label: resolvedCollection.title)
    }

    var body: some View {
        ZStack(alignment: .top) {
            HumTheme.background
                .ignoresSafeArea()

            fluidMeshHeroBackdrop

            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 22) {
                    heroHeader

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.orange)
                            .padding(.horizontal, HumTheme.horizontalPadding)
                    }

                    if isLoading && tracks.isEmpty {
                        ProgressView("Loading tracks…")
                            .tint(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 48)
                    } else if tracks.isEmpty {
                        ContentUnavailableView(
                            "No Playable Tracks",
                            systemImage: "music.note.list",
                            description: Text("No tracks are available for \(resolvedCollection.title) right now.")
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
                await loadCollection()
            }

            EditorialFloatingHeaderBar(
                title: resolvedCollection.title,
                collapseProgress: headerCollapseProgress,
                onBack: { dismiss() }
            ) {
                headerMenuItems
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .task(id: "\(collection.id.rawValue)-\(libraryViewModel.familyMode)-\(libraryViewModel.hideLiveRecordings)") {
            await loadCollection()
        }
    }

    // MARK: - Seamless Fluid-Mesh Hero Backdrop

    private var fluidMeshHeroBackdrop: some View {
        let stretch = max(0, scrollOffset)
        return ZStack(alignment: .top) {
            EditorialFluidMeshArtworkView(palette: palette)
                .frame(height: 440 + stretch)
                .mask {
                    LinearGradient(
                        stops: [
                            .init(color: .white, location: 0.0),
                            .init(color: .white, location: 0.52),
                            .init(color: .white.opacity(0.38), location: 0.80),
                            .init(color: .clear, location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }

            LinearGradient(
                stops: [
                    .init(color: Color.clear, location: 0.0),
                    .init(color: palette.ambientCanvas.opacity(0.62), location: 0.48),
                    .init(color: palette.ambientCanvas.opacity(0.88), location: 0.72),
                    .init(color: HumTheme.background, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 660 + stretch)
        }
        .ignoresSafeArea(edges: .top)
        .allowsHitTesting(false)
    }

    // MARK: - Hero Header

    private var heroHeader: some View {
        VStack(spacing: 16) {
            GeometryReader { proxy in
                Color.clear.preference(
                    key: EditorialScrollOffsetKey.self,
                    value: proxy.frame(in: .named(Self.scrollSpaceName)).minY
                )
            }
            .frame(height: 0)

            // Signature `hum` editorial mark pill.
            HStack(spacing: 5) {
                Image(systemName: "waveform")
                    .font(.caption.weight(.bold))
                Text("hum · Made for You")
                    .font(.caption.weight(.semibold))
            }
            .foregroundStyle(.white.opacity(0.94))
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(.ultraThinMaterial, in: Capsule())
            .overlay {
                Capsule()
                    .strokeBorder(Color.white.opacity(0.24), lineWidth: 0.75)
            }
            .padding(.top, 114)

            VStack(spacing: 8) {
                Text(resolvedCollection.title)
                    .font(.system(size: 36, weight: .heavy, design: .rounded))
                    .tracking(-0.6)
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .shadow(color: .black.opacity(0.32), radius: 10, x: 0, y: 3)

                Text(resolvedCollection.subtitle)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white.opacity(0.86))
                    .multilineTextAlignment(.center)

                if resolvedCollection.artistNames.count >= 2 {
                    Text(
                        EditorialPosterCardView.formatArtistRoster(
                            resolvedCollection.artistNames,
                            fallbackSubtitle: resolvedCollection.subtitle
                        )
                    )
                    .font(.footnote)
                    .foregroundStyle(.white.opacity(0.78))
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .padding(.top, 2)
                }

                if !tracks.isEmpty {
                    let totalDuration = tracks.reduce(0) { $0 + $1.durationSeconds }
                    Text("\(HumFormatting.trackCountLabel(tracks.count)) · \(HumFormatting.duration(totalDuration))")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.white.opacity(0.72))
                        .padding(.top, 2)
                }
            }
            .padding(.horizontal, HumTheme.horizontalPadding)

            actionButtonsRow
                .padding(.horizontal, HumTheme.horizontalPadding)
                .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
    }

    private var actionButtonsRow: some View {
        HStack(spacing: 10) {
            Button {
                HumHaptics.lightTick()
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
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(HumGlassPillButtonStyle(emphasis: .prominent, minHeight: 46))
            .disabled(tracks.isEmpty)

            Button {
                HumHaptics.lightTick()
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
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(HumGlassPillButtonStyle(emphasis: .glass, minHeight: 46))
            .disabled(tracks.isEmpty)

            Button {
                HumHaptics.lightTick()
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
                            .tint(.white)
                    } else {
                        Label("Flow", systemImage: "waveform.path")
                            .font(.subheadline.weight(.semibold))
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(HumGlassPillButtonStyle(emphasis: .glass, minHeight: 46))
            .disabled(tracks.isEmpty || playlistsViewModel.isApplyingFlowOrder)
            .accessibilityLabel("Play in Flow Order")
        }
    }

    // MARK: - Track List

    private var trackListSection: some View {
        LazyVStack(spacing: 0) {
            ForEach(tracks) { track in
                TrackRowView(
                    track: track,
                    artworkCache: artworkCache,
                    fetcher: fetcher,
                    isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                    isPlaying: audioEngine.isPlaying,
                    onTap: {
                        HumHaptics.lightTick()
                        audioEngine.play(
                            track: track,
                            in: tracks,
                            contextSource: contextSource
                        )
                    },
                    actions: makeTrackActions(track)
                )
                .padding(.horizontal, HumTheme.horizontalPadding)

                if track.id != tracks.last?.id {
                    Divider()
                        .overlay(HumTheme.subtleDivider)
                        .padding(.leading, 73)
                }
            }
        }
    }

    // MARK: - Floating Header Helpers

    private var headerCollapseProgress: CGFloat {
        let start: CGFloat = -110
        let end: CGFloat = -230
        if scrollOffset >= start { return 0 }
        if scrollOffset <= end { return 1 }
        return (start - scrollOffset) / (start - end)
    }

    @ViewBuilder
    private var headerMenuItems: some View {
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
        }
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
        }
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
            Label("Play in Flow Order", systemImage: "waveform.path")
        }
        .disabled(tracks.isEmpty || playlistsViewModel.isApplyingFlowOrder)
    }

    // MARK: - Data Loading

    private func loadCollection() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let detail = try await homeViewModel.loadEditorialCollection(
                id: collection.id,
                hideLiveRecordings: libraryViewModel.hideLiveRecordings
            )
            resolvedCollection = detail.collection
            tracks = detail.tracks
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
