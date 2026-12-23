import type { Preference, Track, VibeId } from "@hum/domain";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  FolderPlus,
  ListPlus,
  ListStart,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Radio,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { PreferenceButtons } from "./PreferenceButtons";
import { TrackActionSheet } from "./TrackActionSheet";
import { TrackArtwork } from "./TrackArtwork";
import { formatDuration } from "./format";

export interface TrackListProps {
  readonly tracks: readonly Track[];
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly isInitialLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly isOnline?: boolean | undefined;
  readonly onPlayTrack: (track: Track) => void;
  readonly onTogglePlayPause: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onSelectTag: (tagName: string) => void;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onStartRadio?: ((track: Track) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
  readonly onLoadMore: () => void;
}

const ROW_ESTIMATE_PX = 64;

export function TrackList({
  tracks,
  totalCount,
  hasMore,
  isInitialLoading,
  isLoadingMore,
  activeTrackId,
  isPlaying,
  isOnline = true,
  onPlayTrack,
  onTogglePlayPause,
  onPreferenceChange,
  onToggleVibe,
  onSelectTag,
  onEditMetadata,
  onPlayTrackNext,
  onEnqueueTrack,
  onStartRadio,
  onAddToPlaylist,
  onNavigateToArtist,
  onNavigateToAlbum,
  onLoadMore,
}: TrackListProps): React.JSX.Element {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [actionSheetTrackId, setActionSheetTrackId] = useState<string | null>(null);
  const actionSheetTrack =
    actionSheetTrackId !== null ? (tracks.find((t) => t.id === actionSheetTrackId) ?? null) : null;

  const rowCount = hasMore ? tracks.length + 1 : tracks.length;

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    overscan: 12,
  });

  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    const lastItem = virtualItems[virtualItems.length - 1];
    if (!lastItem) {
      return;
    }
    if (lastItem.index >= tracks.length - 12 && hasMore && !isLoadingMore && !isInitialLoading) {
      onLoadMore();
    }
  }, [hasMore, isInitialLoading, isLoadingMore, onLoadMore, tracks.length, virtualItems]);

  if (isInitialLoading && tracks.length === 0) {
    return (
      <div className="track-list-empty" aria-live="polite">
        <div className="pulse-orb" />
        <p>Loading library…</p>
      </div>
    );
  }

  if (!isInitialLoading && tracks.length === 0) {
    return (
      <div className="track-list-empty">
        <p className="empty-title">No tracks match this view</p>
        <p className="empty-subtitle">
          Adjust your search or filter, or drop audio files anywhere to upload.
        </p>
      </div>
    );
  }

  return (
    <div className="track-list-wrapper">
      <div className="track-list-header" aria-hidden="true">
        <span className="col-play" />
        <span className="col-title">Track</span>
        <span className="col-album">Album</span>
        <span className="col-tags">Tags</span>
        <span className="col-pref">Taste</span>
        <span className="col-duration">Time</span>
        <span className="col-actions" />
      </div>

      <div ref={scrollContainerRef} className="track-list-scroll">
        <ul
          className="track-list-spacer"
          aria-label={`Tracks (${totalCount})`}
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualItems.map((virtualRow) => {
            const isLoaderRow = virtualRow.index >= tracks.length;
            const track = tracks[virtualRow.index];

            if (isLoaderRow || !track) {
              return (
                <li
                  key={`loader-${virtualRow.index}`}
                  className="track-row track-row--loader"
                  style={{
                    transform: `translateY(${virtualRow.start}px)`,
                    height: `${virtualRow.size}px`,
                  }}
                >
                  {isLoadingMore ? "Loading more tracks…" : "Scroll for more…"}
                </li>
              );
            }

            const isCurrent = track.id === activeTrackId;
            const isCurrentlyPlaying = isCurrent && isPlaying;
            const isDisliked = track.preference === "disliked";
            const activateRow = (): void => {
              if (isCurrent) {
                onTogglePlayPause();
              } else {
                onPlayTrack(track);
              }
            };

            return (
              <li
                key={track.id}
                data-track-id={track.id}
                className={`track-row ${isCurrent ? "track-row--active" : ""} ${isDisliked ? "track-row--disliked" : ""}`}
                style={{
                  transform: `translateY(${virtualRow.start}px)`,
                  height: `${virtualRow.size}px`,
                }}
                onClick={(event) => {
                  if (event.detail > 1) {
                    return;
                  }
                  activateRow();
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
                    activateRow();
                  }
                }}
              >
                <div className="col-play">
                  <button
                    type="button"
                    className={`track-play-btn ${isCurrent ? "track-play-btn--active" : ""}`}
                    aria-label={
                      isCurrentlyPlaying
                        ? `Pause ${track.metadata.title}`
                        : `Play ${track.metadata.title}`
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      if (isCurrent) {
                        onTogglePlayPause();
                      } else {
                        onPlayTrack(track);
                      }
                    }}
                  >
                    {isCurrentlyPlaying ? (
                      <Pause size={15} fill="currentColor" />
                    ) : (
                      <Play size={15} fill="currentColor" />
                    )}
                  </button>
                </div>

                <div className="col-title">
                  <TrackArtwork
                    artworkHash={track.artworkHash}
                    title={track.metadata.title}
                    variant="row"
                    isPlaying={isCurrentlyPlaying}
                  />
                  <div className="track-title-meta">
                    <div className="track-title track-title-with-badge">
                      <span className="track-title-text">{track.metadata.title}</span>
                      <ContentRatingBadge track={track} />
                    </div>
                    <div className="track-subline">
                      {track.metadata.artist && onNavigateToArtist && isOnline ? (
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
                        <span>{track.metadata.artist ?? "Unknown Artist"}</span>
                      )}
                      <span className="track-codec-badge">{track.codec.toUpperCase()}</span>
                    </div>
                  </div>
                </div>

                <div className="col-album" title={track.metadata.album ?? undefined}>
                  {track.metadata.album && onNavigateToAlbum && isOnline ? (
                    <button
                      type="button"
                      className="inline-entity-link inline-entity-link--ellipsis"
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
                    (track.metadata.album ?? "—")
                  )}
                </div>

                <div className="col-tags">
                  {track.tags.slice(0, 3).map((tagName) => (
                    <button
                      key={tagName}
                      type="button"
                      className="tag-chip"
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelectTag(tagName);
                      }}
                    >
                      #{tagName}
                    </button>
                  ))}
                  {track.tags.length > 3 ? (
                    <span className="tag-chip tag-chip--muted">+{track.tags.length - 3}</span>
                  ) : null}
                </div>

                <div className="col-pref">
                  <PreferenceButtons
                    preference={track.preference}
                    trackTitle={track.metadata.title}
                    onChange={(next) => onPreferenceChange(track, next)}
                  />
                </div>

                <div className="col-duration">{formatDuration(track.durationSeconds)}</div>

                <div className="col-actions">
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
                      <Pencil size={15} />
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
            );
          })}
        </ul>
      </div>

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
    </div>
  );
}
