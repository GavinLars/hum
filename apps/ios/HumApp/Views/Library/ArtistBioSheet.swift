import HumKit
import SwiftUI

/// Editorial Artist biography sheet opened from the hero's circular glass `i` button.
struct ArtistBioSheet: View {
    @Environment(\.dismiss) private var dismiss

    let artistName: String
    let bio: String?
    let fallbackArtworkHash: String?
    let albumCount: Int
    let trackCount: Int
    let totalDurationSeconds: Double
    let accentColor: Color
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(
                    colors: [
                        accentColor.opacity(0.48),
                        HumTheme.background,
                        HumTheme.background,
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea()

                ScrollView {
                    VStack(spacing: 20) {
                        ArtistPortraitView(
                            artistName: artistName,
                            fallbackArtworkHash: fallbackArtworkHash,
                            cache: artworkCache,
                            fetcher: fetcher,
                            size: 112
                        )
                        .shadow(color: .black.opacity(0.35), radius: 14, x: 0, y: 6)

                        VStack(spacing: 6) {
                            Text(artistName)
                                .font(.title2.weight(.bold))
                                .foregroundStyle(.primary)
                                .multilineTextAlignment(.center)

                            Text(catalogSummary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                        }

                        if let bio, !bio.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Text(bio)
                                .font(.body)
                                .foregroundStyle(.primary.opacity(0.92))
                                .lineSpacing(5)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(18)
                                .humGlassCard(cornerRadius: 18, tint: accentColor.opacity(0.10))
                        } else {
                            VStack(spacing: 8) {
                                Image(systemName: "text.alignleft")
                                    .font(.title2)
                                    .foregroundStyle(.secondary)
                                Text("No biography available yet for \(artistName).")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 28)
                            .padding(.horizontal, 18)
                            .humGlassCard(cornerRadius: 18)
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 12)
                    .padding(.bottom, 32)
                }
            }
            .navigationTitle("About")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var catalogSummary: String {
        var parts = [
            HumFormatting.albumCountLabel(albumCount),
            HumFormatting.trackCountLabel(trackCount),
        ]
        if totalDurationSeconds > 0 {
            parts.append(HumFormatting.duration(totalDurationSeconds))
        }
        return parts.joined(separator: " · ")
    }
}

/// Expanded grid sheet opened when tapping `Similar Artists >` on an Artist page.
struct SimilarArtistsGridSheet: View {
    @Environment(\.dismiss) private var dismiss

    let sourceArtistName: String
    let similarArtists: [SimilarArtist]
    let apiClient: HumAPIClient
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let onSelectArtist: (String) -> Void

    private let columns = [
        GridItem(.flexible(), spacing: 18),
        GridItem(.flexible(), spacing: 18),
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: columns, spacing: 22) {
                    ForEach(similarArtists) { similar in
                        Button {
                            HumHaptics.lightTick()
                            dismiss()
                            onSelectArtist(similar.displayName)
                        } label: {
                            VStack(spacing: 10) {
                                similarArtistPortrait(for: similar)
                                    .shadow(color: .black.opacity(0.28), radius: 10, x: 0, y: 5)

                                Text(similar.displayName)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 16)
                .padding(.bottom, 32)
            }
            .background(HumTheme.background.ignoresSafeArea())
            .navigationTitle("Similar to \(sourceArtistName)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private func similarArtistPortrait(for similar: SimilarArtist) -> some View {
        if similar.hasPortrait,
           let relativePath = similar.portraitUrl,
           let versionedURL = try? apiClient.urlBuilder.resolveArtistMediaURL(relativePath)
        {
            HumRemoteImage(
                source: .authenticatedURLWithArtworkFallback(
                    url: versionedURL,
                    fallbackArtworkHash: similar.fallbackArtworkHash
                ),
                cache: artworkCache,
                fetcher: fetcher,
                size: 120,
                isCircular: true,
                fallbackSystemImage: "music.mic",
                strokeOpacity: 0.16
            )
        } else {
            ArtistPortraitView(
                artistName: similar.displayName,
                fallbackArtworkHash: similar.fallbackArtworkHash,
                cache: artworkCache,
                fetcher: fetcher,
                size: 120
            )
        }
    }
}
