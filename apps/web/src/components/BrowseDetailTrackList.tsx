import type { Preference, Track, VibeId } from "@hum/domain";
import { FolderPlus, ListPlus, ListStart, MoreHorizontal, Pause, Pencil, Play } from "lucide-react";
import { useState } from "react";
import { PreferenceButtons } from "./PreferenceButtons";
import { TrackActionSheet } from "./TrackActionSheet";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

export interface BrowseDetailTrackListProps {
  readonly tracks: readonly Track[];
  readonly showTrackNumbers: boolean;
  readonly showAlbumColumn: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly isOnline?: boolean | undefined;
  readonly onPlayTrack: (track: Track, contextTracks: readonly Track[]) => void;
  readonly onTogglePlayPause: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata: (track: Track) => void;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
}

export function BrowseDetailTrackList({
  tracks,
  showTrackNumbers,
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
  onAddToPlaylist,
}: BrowseDetailTrackListProps): React.JSX.Element {
  const [actionSheetTrackId, setActionSheetTrackId] = useState<string | null>(null);
  const actionSheetTrack =
    actionSheetTrackId !== null ? (tracks.find((t) => t.id === actionSheetTrackId) ?? null) : null;

  return (
    <>
      <ul className="browse-detail-tracks" aria-label={`Tracks (${tracks.length})`}>
        {tracks.map((track, index) => {
          const isCurrent = track.id === activeTrackId;
          const isCurrentlyPlaying = isCurrent && isPlaying;
          const isDisliked = track.preference === "disliked";
          const displayNumber = track.metadata.trackNumber ?? index + 1;

          const activate = (): void => {
            if (isCurrent) {
              onTogglePlayPause();
            } else {
              onPlayTrack(track, tracks);
            }
          };

          return (
            <li
              key={track.id}
              data-track-id={track.id}
              className={`browse-track-row ${isCurrent ? "browse-track-row--active" : ""} ${isDisliked ? "browse-track-row--disliked" : ""}`}
              onClick={activate}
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

              {!showTrackNumbers ? (
                <TrackArtwork
                  artworkHash={track.artworkHash}
                  title={track.metadata.title}
                  variant="row"
                  isPlaying={isCurrentlyPlaying}
                />
              ) : null}

              <div className="browse-track-main">
                <span className="browse-track-title">{track.metadata.title}</span>
                <span className="browse-track-sub">
                  {showAlbumColumn
                    ? (track.metadata.album ?? track.metadata.artist ?? "Single")
                    : (track.metadata.artist ?? "Unknown Artist")}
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

              <span className="browse-track-duration">{formatDuration(track.durationSeconds)}</span>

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
        onAddToPlaylist={onAddToPlaylist}
        onToggleVibe={onToggleVibe}
        onEditMetadata={onEditMetadata}
      />
    </>
  );
}
