import HumKit
import SwiftUI

/// Cursor-paginated Artists list (`LazyVStack` infinite scroll).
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
                        .padding(16)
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
                            HStack(spacing: 12) {
                                ArtworkImageView(
                                    artworkHash: artist.artworkHash,
                                    cache: artworkCache,
                                    fetcher: fetcher,
                                    size: 50,
                                    cornerRadius: 25,
                                    fallbackSystemImage: "music.mic"
                                )
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(artist.artist)
                                        .font(.body.weight(.medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text("\(HumFormatting.albumCountLabel(artist.albumCount)) · \(HumFormatting.trackCountLabel(artist.trackCount))")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.horizontal, 16)
                            .padding(.vertical, 8)
                            .frame(minHeight: 62)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .onAppear {
                            Task {
                                await viewModel.loadNextArtistsPageIfNeeded(currentArtist: artist.artist)
                            }
                        }

                        Divider().padding(.leading, 78)
                    }

                    if viewModel.isLoadingMoreArtists {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                    }
                }
            }
        }
        .navigationTitle("Artists")
        .navigationBarTitleDisplayMode(.large)
        .refreshable {
            await viewModel.loadArtists(reset: true)
        }
        .task {
            if viewModel.artists.isEmpty {
                await viewModel.loadArtists(reset: true)
            }
        }
    }
}
