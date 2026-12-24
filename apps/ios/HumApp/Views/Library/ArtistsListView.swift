import HumKit
import SwiftUI

/// Cursor-paginated Artists list (`LazyVStack` infinite scroll) displaying circular real
/// `ArtistMedia` portraits (`GET /api/artists/:name/portrait`) with smooth downsampled
/// album-art fallback for locked 120fps scrolling.
struct ArtistsListView: View {
    let viewModel: LibraryViewModel
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let onNavigate: (HumNavigationRoute) -> Void

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                if let error = viewModel.artistsError {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .padding(HumTheme.horizontalPadding)
                }

                if viewModel.artists.isEmpty && viewModel.isLoadingArtists {
                    ProgressView("Loading artists…")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                } else if viewModel.artists.isEmpty {
                    ContentUnavailableView(
                        "No Artists",
                        systemImage: "music.mic",
                        description: Text("Pull down to refresh your artists.")
                    )
                    .padding(.vertical, 48)
                } else {
                    ForEach(viewModel.artists, id: \.artist) { artist in
                        Button {
                            onNavigate(.artist(name: artist.artist))
                        } label: {
                            HStack(spacing: 13) {
                                ArtistPortraitView(
                                    artistName: artist.artist,
                                    fallbackArtworkHash: artist.artworkHash,
                                    cache: artworkCache,
                                    fetcher: fetcher,
                                    size: 52
                                )
                                .shadow(color: .black.opacity(0.24), radius: 6, x: 0, y: 3)

                                VStack(alignment: .leading, spacing: 2.5) {
                                    Text(artist.artist)
                                        .font(.body.weight(.semibold))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text("\(HumFormatting.albumCountLabel(artist.albumCount)) · \(HumFormatting.trackCountLabel(artist.trackCount))")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }

                                Spacer()

                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.horizontal, HumTheme.horizontalPadding)
                            .padding(.vertical, 7)
                            .frame(minHeight: 66)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .onAppear {
                            Task {
                                await viewModel.loadNextArtistsPageIfNeeded(currentArtist: artist.artist)
                            }
                        }

                        Divider()
                            .overlay(HumTheme.subtleDivider)
                            .padding(.leading, 81)
                    }

                    if viewModel.isLoadingMoreArtists {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                    }
                }
            }
            .padding(.bottom, 16)
        }
        .navigationTitle("Artists")
        .navigationBarTitleDisplayMode(.large)
        .refreshable {
            await artworkCache.clearMissingArtistPortraits()
            await viewModel.loadArtists(reset: true)
        }
        .task {
            if viewModel.artists.isEmpty {
                await viewModel.loadArtists(reset: true)
            }
        }
    }
}
