import HumKit
import SwiftUI

/// Cursor-paginated Albums grid (`LazyVGrid` infinite scroll).
struct AlbumsListView: View {
    let viewModel: LibraryViewModel
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let onNavigate: (HumNavigationRoute) -> Void

    private let columns = [
        GridItem(.flexible(), spacing: 14),
        GridItem(.flexible(), spacing: 14),
    ]

    var body: some View {
        ScrollView {
            if let error = viewModel.albumsError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .padding(16)
            }

            if viewModel.albums.isEmpty && viewModel.isLoadingAlbums {
                ProgressView("Loading albums…")
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
            } else if viewModel.albums.isEmpty {
                ContentUnavailableView(
                    "No Albums",
                    systemImage: "square.stack",
                    description: Text("Pull down to refresh your albums.")
                )
                .padding(.vertical, 48)
            } else {
                LazyVGrid(columns: columns, spacing: 18) {
                    ForEach(viewModel.albums, id: \.self) { album in
                        Button {
                            onNavigate(.album(
                                album: album.album,
                                artist: album.artist,
                                artworkHash: album.artworkHash,
                                year: album.year
                            ))
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                GeometryReader { proxy in
                                    ArtworkImageView(
                                        artworkHash: album.artworkHash,
                                        cache: artworkCache,
                                        fetcher: fetcher,
                                        size: proxy.size.width,
                                        cornerRadius: 14
                                    )
                                }
                                .aspectRatio(1, contentMode: .fit)
                                .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 5)

                                Text(album.album)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)

                                Text(album.artist ?? "Unknown Artist")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .onAppear {
                            Task {
                                await viewModel.loadNextAlbumsPageIfNeeded(currentAlbum: album)
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)

                if viewModel.isLoadingMoreAlbums {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                }
            }
        }
        .navigationTitle("Albums")
        .navigationBarTitleDisplayMode(.large)
        .refreshable {
            await viewModel.loadAlbums(reset: true)
        }
        .task {
            if viewModel.albums.isEmpty {
                await viewModel.loadAlbums(reset: true)
            }
        }
    }
}
