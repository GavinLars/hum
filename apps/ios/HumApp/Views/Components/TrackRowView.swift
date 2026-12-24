import HumKit
import SwiftUI

/// Actions invoked from a `TrackRowView`'s `•••` context menu.
struct TrackRowActions {
    let onPlayNext: () -> Void
    let onAddToQueue: () -> Void
    let onSetPreference: (Preference) -> Void
    let onStartRadio: () -> Void
    let onAddToPlaylist: () -> Void
    var onGoToArtist: ((String) -> Void)?
    var onGoToAlbum: ((String, String?) -> Void)?
    var onRemoveFromPlaylist: (() -> Void)?
}

/// Compact Apple Music-grade `Track` row:
/// - Tap-anywhere-to-play with `>= 44pt` touch targets
/// - Downsampled 120fps `ArtworkImageView`, crisp `↓` offline indicator, clean `E` badge,
///   liked heart indicator, and a single `44x44pt` `•••` overflow menu.
struct TrackRowView: View {
    @Environment(\.offlineAvailability) private var offlineAvailability

    let track: Track
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let isCurrentTrack: Bool
    let isPlaying: Bool
    var trackNumberOverride: Int? = nil
    var showArtwork: Bool = true
    var subtitleOverride: String? = nil
    var isDownloadedOffline: Bool? = nil
    let onTap: () -> Void
    let actions: TrackRowActions

    private var resolvedIsDownloaded: Bool {
        isDownloadedOffline ?? offlineAvailability.isDownloaded(track)
    }

    var body: some View {
        HStack(spacing: 10) {
            Button(action: onTap) {
                HStack(spacing: 11) {
                    if let number = trackNumberOverride {
                        ZStack {
                            if isCurrentTrack {
                                Image(systemName: isPlaying ? "waveform" : "pause.fill")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.tint)
                            } else {
                                Text("\(number)")
                                    .font(.subheadline.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .frame(width: 26, alignment: .center)
                    } else if showArtwork {
                        ZStack {
                            ArtworkImageView(
                                artworkHash: track.artworkHash,
                                cache: artworkCache,
                                fetcher: fetcher,
                                size: 46,
                                cornerRadius: 8
                            )
                            if isCurrentTrack {
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(.black.opacity(0.46))
                                Image(systemName: isPlaying ? "waveform" : "pause.fill")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.white)
                            }
                        }
                        .frame(width: 46, height: 46)
                    }

                    VStack(alignment: .leading, spacing: 2.5) {
                        HStack(spacing: 5) {
                            Text(track.metadata.title)
                                .font(.subheadline.weight(isCurrentTrack ? .semibold : .medium))
                                .foregroundStyle(isCurrentTrack ? Color.accentColor : Color.primary)
                                .lineLimit(1)

                            if track.isExplicit {
                                ContentRatingBadgeView()
                            }

                            if resolvedIsDownloaded {
                                Image(systemName: "arrow.down.circle.fill")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(.secondary)
                                    .accessibilityLabel("Downloaded for offline playback")
                            }

                            if track.preference == .liked {
                                Image(systemName: "heart.fill")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(.pink)
                                    .accessibilityLabel("Liked")
                            }
                        }

                        HStack(spacing: 6) {
                            Text(subtitleText)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)

                            Spacer(minLength: 4)

                            Text(HumFormatting.duration(track.durationSeconds))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(.tertiary)
                        }
                    }

                    Spacer(minLength: 0)
                }
                .frame(minHeight: 48, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Menu {
                Button {
                    actions.onPlayNext()
                } label: {
                    Label("Play Next", systemImage: "text.line.first.and.arrowtriangle.forward")
                }

                Button {
                    actions.onAddToQueue()
                } label: {
                    Label("Add to Queue", systemImage: "text.badge.plus")
                }

                Divider()

                Button {
                    actions.onSetPreference(track.preference == .liked ? .neutral : .liked)
                } label: {
                    Label(
                        track.preference == .liked ? "Remove Like" : "Like",
                        systemImage: track.preference == .liked ? "heart.slash" : "heart"
                    )
                }

                Button {
                    actions.onSetPreference(track.preference == .disliked ? .neutral : .disliked)
                } label: {
                    Label(
                        track.preference == .disliked ? "Remove Dislike" : "Dislike",
                        systemImage: track.preference == .disliked ? "hand.thumbsdown.fill" : "hand.thumbsdown"
                    )
                }

                Divider()

                Button {
                    actions.onStartRadio()
                } label: {
                    Label("Start Radio", systemImage: "dot.radiowaves.left.and.right")
                }

                Button {
                    actions.onAddToPlaylist()
                } label: {
                    Label("Add to Playlist", systemImage: "plus.rectangle.on.rectangle")
                }

                if let onGoToArtist = actions.onGoToArtist,
                   let artist = track.metadata.artist ?? track.metadata.albumArtist,
                   !artist.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                {
                    Button {
                        onGoToArtist(artist)
                    } label: {
                        Label("Go to Artist", systemImage: "person.wave.2")
                    }
                }

                if let onGoToAlbum = actions.onGoToAlbum,
                   let album = track.metadata.album,
                   !album.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                {
                    Button {
                        onGoToAlbum(album, track.metadata.albumArtist ?? track.metadata.artist)
                    } label: {
                        Label("Go to Album", systemImage: "square.stack")
                    }
                }

                if let onRemoveFromPlaylist = actions.onRemoveFromPlaylist {
                    Divider()
                    Button(role: .destructive) {
                        onRemoveFromPlaylist()
                    } label: {
                        Label("Remove from Playlist", systemImage: "trash")
                    }
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More options for \(track.metadata.title)")
        }
        .padding(.vertical, 2)
    }

    private var subtitleText: String {
        if let subtitleOverride, !subtitleOverride.isEmpty {
            return subtitleOverride
        }
        let artist = HumFormatting.artistDisplay(for: track)
        if trackNumberOverride != nil {
            return artist
        }
        if let album = track.metadata.album?.trimmingCharacters(in: .whitespacesAndNewlines), !album.isEmpty {
            return "\(artist) · \(album)"
        }
        return artist
    }
}
