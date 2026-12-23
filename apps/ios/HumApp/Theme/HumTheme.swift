import HumKit
import SwiftUI
import UIKit

enum HumFormatting {
    static func duration(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else {
            return "0:00"
        }
        let total = Int(seconds.rounded(.down))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let remainder = total % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, remainder)
        }
        return String(format: "%d:%02d", minutes, remainder)
    }

    static func trackCountLabel(_ count: Int) -> String {
        count == 1 ? "1 track" : "\(count) tracks"
    }

    static func albumCountLabel(_ count: Int) -> String {
        count == 1 ? "1 album" : "\(count) albums"
    }

    static func byteSize(_ bytes: Int64) -> String {
        let clamped = max(0, bytes)
        return ByteCountFormatter.string(fromByteCount: clamped, countStyle: .file)
    }

    static func artistDisplay(for track: Track) -> String {
        let primary = track.metadata.artist?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let primary, !primary.isEmpty {
            return primary
        }
        let albumArtist = track.metadata.albumArtist?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let albumArtist, !albumArtist.isEmpty {
            return albumArtist
        }
        return "Unknown Artist"
    }
}

extension ProfileAvatarColor {
    var swiftColor: Color {
        switch self {
        case .indigo: return .indigo
        case .emerald: return .green
        case .rose: return .pink
        case .amber: return .orange
        case .sky: return .cyan
        case .violet: return .purple
        case .teal: return .teal
        case .coral: return .red
        }
    }
}

extension PlaylistCoverPreset {
    var gradientColors: [Color] {
        switch self {
        case .sunset:
            return [Color(red: 0.94, green: 0.36, blue: 0.28), Color(red: 0.62, green: 0.16, blue: 0.42)]
        case .ocean:
            return [Color(red: 0.12, green: 0.48, blue: 0.78), Color(red: 0.08, green: 0.24, blue: 0.52)]
        case .midnight:
            return [Color(red: 0.18, green: 0.20, blue: 0.42), Color(red: 0.08, green: 0.09, blue: 0.18)]
        case .emerald:
            return [Color(red: 0.10, green: 0.62, blue: 0.46), Color(red: 0.06, green: 0.32, blue: 0.28)]
        case .rose:
            return [Color(red: 0.86, green: 0.24, blue: 0.48), Color(red: 0.48, green: 0.12, blue: 0.30)]
        case .amber:
            return [Color(red: 0.92, green: 0.58, blue: 0.14), Color(red: 0.58, green: 0.28, blue: 0.08)]
        case .violet:
            return [Color(red: 0.52, green: 0.28, blue: 0.86), Color(red: 0.24, green: 0.14, blue: 0.48)]
        case .slate:
            return [Color(red: 0.30, green: 0.36, blue: 0.44), Color(red: 0.14, green: 0.18, blue: 0.24)]
        }
    }
}

extension VibeIcon {
    var systemImageName: String {
        switch self {
        case .car: return "car.fill"
        case .plane: return "airplane"
        case .brain: return "brain.head.profile"
        case .dumbbell: return "figure.strengthtraining.traditional"
        case .moon: return "moon.stars.fill"
        case .coffee: return "cup.and.saucer.fill"
        case .flame: return "flame.fill"
        }
    }
}

/// Clean `E` advisory badge rendered for explicit `Track`s.
struct ContentRatingBadgeView: View {
    var body: some View {
        Text("E")
            .font(.system(size: 10, weight: .bold, design: .rounded))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
            .padding(.vertical, 1.5)
            .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 3, style: .continuous))
            .accessibilityLabel("Explicit")
    }
}

/// Efficient disk- and memory-cached square `Artwork` view for scrolling lists, shelves, and Mini-Player.
struct ArtworkImageView: View {
    let artworkHash: String?
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let size: CGFloat
    var cornerRadius: CGFloat = 8
    var fallbackSystemImage: String = "music.note"

    @State private var image: UIImage?
    @State private var loadedHash: String?

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))

            if let image {
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
                    .transition(.opacity.animation(.easeIn(duration: 0.14)))
            } else {
                Image(systemName: fallbackSystemImage)
                    .font(.system(size: max(14, size * 0.34), weight: .medium))
                    .foregroundStyle(.secondary.opacity(0.65))
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .task(id: artworkHash) {
            await loadArtworkIfNeeded()
        }
    }

    private func loadArtworkIfNeeded() async {
        guard let artworkHash, !artworkHash.isEmpty else {
            image = nil
            loadedHash = nil
            return
        }
        if loadedHash == artworkHash, image != nil {
            return
        }
        if let memoryData = await cache.cachedMemoryData(forHash: artworkHash),
           let decoded = UIImage(data: memoryData)
        {
            image = decoded
            loadedHash = artworkHash
            return
        }

        let data = await cache.artworkData(forHash: artworkHash, fetcher: fetcher, square: true)
        guard !Task.isCancelled else { return }
        if let data, let decoded = UIImage(data: data) {
            image = decoded
            loadedHash = artworkHash
        } else {
            image = nil
            loadedHash = nil
        }
    }
}

/// Cover tile for manual `Playlist`s supporting mosaic (2x2), curated gradient preset, or custom cover.
struct PlaylistCoverView: View {
    let playlist: Playlist
    let cache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let size: CGFloat
    var cornerRadius: CGFloat = 10

    var body: some View {
        Group {
            if playlist.coverStyle == .custom, let customHash = playlist.coverImageHash {
                ArtworkImageView(
                    artworkHash: customHash,
                    cache: cache,
                    fetcher: fetcher,
                    size: size,
                    cornerRadius: cornerRadius,
                    fallbackSystemImage: "music.note.list"
                )
            } else if playlist.coverStyle == .gradient || playlist.mosaicArtworkHashes.isEmpty {
                let preset = playlist.coverPreset ?? .midnight
                LinearGradient(
                    colors: preset.gradientColors,
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .overlay {
                    Image(systemName: "music.note.list")
                        .font(.system(size: max(16, size * 0.34), weight: .semibold))
                        .foregroundStyle(.white.opacity(0.9))
                }
                .frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            } else if playlist.mosaicArtworkHashes.count >= 4 {
                let tileSize = size / 2
                VStack(spacing: 0) {
                    HStack(spacing: 0) {
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[0], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[1], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                    }
                    HStack(spacing: 0) {
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[2], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                        ArtworkImageView(artworkHash: playlist.mosaicArtworkHashes[3], cache: cache, fetcher: fetcher, size: tileSize, cornerRadius: 0)
                    }
                }
                .frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            } else {
                ArtworkImageView(
                    artworkHash: playlist.mosaicArtworkHashes.first,
                    cache: cache,
                    fetcher: fetcher,
                    size: size,
                    cornerRadius: cornerRadius,
                    fallbackSystemImage: "music.note.list"
                )
            }
        }
    }
}
