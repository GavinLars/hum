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

/// Tap-anywhere-to-play `Track` row with `>= 44pt` touch targets, clean `E` badge,
/// and a `44x44pt` `•••` overflow menu.
struct TrackRowView: View {
    let track: Track
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let isCurrentTrack: Bool
    let isPlaying: Bool
    var trackNumberOverride: Int? = nil
    var showArtwork: Bool = true
    let onTap: () -> Void
    let actions: TrackRowActions

    var body: some View {
        HStack(spacing: 12) {
            Button(action: onTap) {
                HStack(spacing: 12) {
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
                        .frame(width: 28, alignment: .center)
                    } else if showArtwork {
                        ZStack {
                            ArtworkImageView(
                                artworkHash: track.artworkHash,
                                cache: artworkCache,
                                fetcher: fetcher,
                                size: 48,
                                cornerRadius: 8
                            )
                            if isCurrentTrack {
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(.black.opacity(0.45))
                                Image(systemName: isPlaying ? "waveform" : "pause.fill")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(.white)
                            }
                        }
                        .frame(width: 48, height: 48)
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(track.metadata.title)
                                .font(.body.weight(isCurrentTrack ? .semibold : .regular))
                                .foregroundStyle(isCurrentTrack ? Color.accentColor : Color.primary)
                                .lineLimit(1)

                            if track.isExplicit {
                                ContentRatingBadgeView()
                            }

                            if track.preference == .liked {
                                Image(systemName: "heart.fill")
                                    .font(.caption2)
                                    .foregroundStyle(.pink)
                                    .accessibilityLabel("Liked")
                            }
                        }

                        HStack(spacing: 6) {
                            Text(subtitleText)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)

                            Spacer(minLength: 4)

                            Text(HumFormatting.duration(track.durationSeconds))
                                .font(.caption.monospacedDigit())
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
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More options for \(track.metadata.title)")
        }
        .padding(.vertical, 4)
    }

    private var subtitleText: String {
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
