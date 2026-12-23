import type { Preference, Track, VibeId } from "@hum/domain";
import {
  Disc3,
  FolderPlus,
  ListPlus,
  ListStart,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Radio,
} from "lucide-react";
import { Fragment, useState } from "react";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { PreferenceButtons } from "./PreferenceButtons";
import { TrackActionSheet } from "./TrackActionSheet";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

export interface BrowseDetailTrackListProps {
  readonly tracks: readonly Track[];
  readonly showTrackNumbers: boolean;
  readonly useSequentialRank?: boolean | undefined;
  readonly alwaysShowArtwork?: boolean | undefined;
  readonly showDiscHeaders?: boolean | undefined;
  readonly showAlbumColumn: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly isOnline?: boolean | undefined;
  readonly onPlayTrack: (track: Track, contextTracks: readonly Track[]) => void;
  readonly onTogglePlayPause: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onStartRadio?: ((track: Track) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

export function BrowseDetailTrackList({
  tracks,
  showTrackNumbers,
  useSequentialRank = false,
  alwaysShowArtwork = false,
  showDiscHeaders = false,
  showAlbumColumn,
  activeTrackId,
  isPlaying,
  isOnline = true,
  onPlayTrack,
  onTogglePlayPause,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onPlayTrackNext,
  onEnqueueTrack,
  onStartRadio,
  onAddToPlaylist,
  onNavigateToArtist,
  onNavigateToAlbum,
}: BrowseDetailTrackListProps): React.JSX.Element {
  const [actionSheetTrackId, setActionSheetTrackId] = useState<string | null>(null);
  const actionSheetTrack =
    actionSheetTrackId !== null ? (tracks.find((t) => t.id === actionSheetTrackId) ?? null) : null;

  const distinctDiscCount =
    showTrackNumbers && showDiscHeaders
      ? new Set(tracks.map((track) => track.metadata.discNumber ?? 1)).size
      : 1;
  const shouldRenderDiscHeaders = showTrackNumbers && showDiscHeaders && distinctDiscCount > 1;

  return (
    <>
      <ul className="browse-detail-tracks" aria-label={`Tracks (${tracks.length})`}>
        {tracks.map((track, index) => {
          const isCurrent = track.id === activeTrackId;
          const isCurrentlyPlaying = isCurrent && isPlaying;
          const isDisliked = track.preference === "disliked";
          const displayNumber = useSequentialRank
            ? index + 1
            : (track.metadata.trackNumber ?? index + 1);
          const currentDisc = track.metadata.discNumber ?? 1;
          const prevDisc = index > 0 ? (tracks[index - 1]?.metadata.discNumber ?? 1) : null;
          const showDiscDivider = shouldRenderDiscHeaders && currentDisc !== prevDisc;

          const activate = (): void => {
            if (isCurrent) {
              onTogglePlayPause();
            } else {
              onPlayTrack(track, tracks);
            }
          };

          return (
            <Fragment key={track.id}>
              {showDiscDivider ? (
                <li className="browse-disc-header" aria-label={`Disc ${currentDisc}`}>
                  <Disc3 size={14} aria-hidden="true" />
                  <span>Disc {currentDisc}</span>
                </li>
              ) : null}
              <li
                data-track-id={track.id}
                className={`browse-track-row ${isCurrent ? "browse-track-row--active" : ""} ${isDisliked ? "browse-track-row--disliked" : ""}`}
                onClick={(event) => {
                  if (event.detail > 1) {
                    return;
                  }
                  activate();
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setActionSheetTrackId(track.id);
                }}
                onKeyDown={(event) => {
                  if (
                    event.target === event.currentTarget &&
                    (event.key === "Enter" || event.key === " ")
                  ) {
                    event.preventDefault();
                    activate();
                  }
                }}
              >
                <button
                  type="button"
                  className={`browse-track-num-btn ${isCurrent ? "browse-track-num-btn--active" : ""}`}
                  aria-label={
                    isCurrentlyPlaying
                      ? `Pause ${track.metadata.title}`
                      : `Play ${track.metadata.title}`
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    activate();
                  }}
                >
                  {isCurrentlyPlaying ? (
                    <Pause size={14} fill="currentColor" />
                  ) : isCurrent ? (
                    <Play size={14} fill="currentColor" />
                  ) : showTrackNumbers ? (
                    <span className="browse-track-num">{displayNumber}</span>
                  ) : (
                    <Play size={14} fill="currentColor" />
                  )}
                </button>

                {!showTrackNumbers || alwaysShowArtwork ? (
                  <TrackArtwork
                    artworkHash={track.artworkHash}
                    title={track.metadata.title}
                    variant="row"
                    isPlaying={isCurrentlyPlaying}
                  />
                ) : null}

                <div className="browse-track-main">
                  <span className="browse-track-title track-title-with-badge">
                    <span className="track-title-text">{track.metadata.title}</span>
                    <ContentRatingBadge track={track} compact />
                  </span>
                  <span className="browse-track-sub">
                    {showAlbumColumn ? (
                      track.metadata.album ? (
                        onNavigateToAlbum && isOnline ? (
                          <button
                            type="button"
                            className="inline-entity-link"
                            onClick={(event) => {
                              event.stopPropagation();
                              if (track.metadata.album) {
                                onNavigateToAlbum(
                                  track.metadata.album,
                                  track.metadata.albumArtist ?? track.metadata.artist,
                                );
                              }
                            }}
                          >
                            {track.metadata.album}
                          </button>
                        ) : (
                          track.metadata.album
                        )
                      ) : (
                        (track.metadata.artist ?? "Single")
                      )
                    ) : track.metadata.artist && onNavigateToArtist && isOnline ? (
                      <button
                        type="button"
                        className="inline-entity-link"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (track.metadata.artist) {
                            onNavigateToArtist(track.metadata.artist);
                          }
                        }}
                      >
                        {track.metadata.artist}
                      </button>
                    ) : (
                      (track.metadata.artist ?? "Unknown Artist")
                    )}
                  </span>
                </div>

                <div className="browse-track-pref">
                  <PreferenceButtons
                    preference={track.preference}
                    size="sm"
                    trackTitle={track.metadata.title}
                    onChange={(next) => onPreferenceChange(track, next)}
                  />
                </div>

                <span className="browse-track-duration">
                  {formatDuration(track.durationSeconds)}
                </span>

                <div className="browse-track-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="Play Next"
                    aria-label={`Play ${track.metadata.title} next`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onPlayTrackNext(track);
                    }}
                  >
                    <ListStart size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Add to Queue"
                    aria-label={`Add ${track.metadata.title} to queue`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onEnqueueTrack(track);
                    }}
                  >
                    <ListPlus size={15} />
                  </button>
                  {onStartRadio ? (
                    <button
                      type="button"
                      className="icon-btn"
                      title="Start Radio"
                      disabled={!isOnline}
                      aria-label={`Start radio from ${track.metadata.title}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onStartRadio(track);
                      }}
                    >
                      <Radio size={15} />
                    </button>
                  ) : null}
                  {onAddToPlaylist ? (
                    <button
                      type="button"
                      className="icon-btn"
                      title="Add to Playlist"
                      aria-label={`Add ${track.metadata.title} to playlist`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onAddToPlaylist(track);
                      }}
                    >
                      <FolderPlus size={14} />
                    </button>
                  ) : null}
                  {onEditMetadata ? (
                    <button
                      type="button"
                      className="icon-btn"
                      title="Edit Track Metadata & Tags"
                      aria-label={`Edit metadata for ${track.metadata.title}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onEditMetadata(track);
                      }}
                    >
                      <Pencil size={14} />
                    </button>
                  ) : null}
                </div>

                <button
                  type="button"
                  className="icon-btn track-overflow-btn"
                  aria-label={`More actions for ${track.metadata.title}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setActionSheetTrackId(track.id);
                  }}
                >
                  <MoreHorizontal size={20} />
                </button>
              </li>
            </Fragment>
          );
        })}
      </ul>

      <TrackActionSheet
        track={actionSheetTrack}
        isOnline={isOnline}
        onClose={() => setActionSheetTrackId(null)}
        onPreferenceChange={onPreferenceChange}
        onPlayTrackNext={onPlayTrackNext}
        onEnqueueTrack={onEnqueueTrack}
        onStartRadio={onStartRadio}
        onAddToPlaylist={onAddToPlaylist}
        onToggleVibe={onToggleVibe}
        onGoToAlbum={onNavigateToAlbum}
        onGoToArtist={onNavigateToArtist}
        onEditMetadata={onEditMetadata}
      />
    </>
  );
}
