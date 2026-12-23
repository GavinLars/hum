import HumKit
import SwiftUI

/// Cursor-paginated Liked Tracks browse view (`preference = .liked`).
struct LikedTracksView: View {
    let viewModel: LibraryViewModel
    let playlistsViewModel: PlaylistsViewModel
    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let makeTrackActions: (Track) -> TrackRowActions

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                if !viewModel.likedTracks.isEmpty {
                    HStack(spacing: 10) {
                        Button {
                            Task {
                                await playlistsViewModel.playCollection(
                                    tracks: viewModel.likedTracks,
                                    mode: .inOrder,
                                    contextSource: PlaybackContextSource(kind: .library, label: "Liked Tracks")
                                )
                            }
                        } label: {
                            Label("Play", systemImage: "play.fill")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.borderedProminent)

                        Button {
                            Task {
                                await playlistsViewModel.playCollection(
                                    tracks: viewModel.likedTracks,
                                    mode: .shuffle,
                                    contextSource: PlaybackContextSource(kind: .library, label: "Liked Tracks")
                                )
                            }
                        } label: {
                            Label("Shuffle", systemImage: "shuffle")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                    }
                    .padding(.horizontal, 16)
                }

                if let error = viewModel.likedError {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 16)
                }

                if viewModel.likedTracks.isEmpty && viewModel.isLoadingLiked {
                    ProgressView("Loading liked tracks…")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                } else if viewModel.likedTracks.isEmpty {
                    ContentUnavailableView(
                        "No Liked Tracks",
                        systemImage: "heart",
                        description: Text("Tap the heart on any track to build your Liked Tracks collection.")
                    )
                    .padding(.vertical, 48)
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(viewModel.likedTracks) { track in
                            TrackRowView(
                                track: track,
                                artworkCache: artworkCache,
                                fetcher: fetcher,
                                isCurrentTrack: audioEngine.currentTrack?.id == track.id,
                                isPlaying: audioEngine.isPlaying,
                                onTap: {
                                    audioEngine.play(
                                        track: track,
                                        in: viewModel.likedTracks,
                                        contextSource: PlaybackContextSource(kind: .library, label: "Liked Tracks")
                                    )
                                },
                                actions: makeTrackActions(track)
                            )
                            .padding(.horizontal, 16)
                            .onAppear {
                                Task {
                                    await viewModel.loadNextLikedPageIfNeeded(currentTrackId: track.id)
                                }
                            }
                            Divider().padding(.leading, 76)
                        }

                        if viewModel.isLoadingMoreLiked {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 16)
                        }
                    }
                }
            }
            .padding(.vertical, 12)
        }
        .navigationTitle("Liked Tracks")
        .navigationBarTitleDisplayMode(.large)
        .refreshable {
            await viewModel.loadLikedTracks(reset: true)
        }
        .task {
            if viewModel.likedTracks.isEmpty {
                await viewModel.loadLikedTracks(reset: true)
            }
        }
    }
}
