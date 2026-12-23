import {
  type OfflineBundle,
  type OfflineDownloadQuality,
  OfflineDownloadQualitySchema,
  type PlaybackContextSource,
  type PlaylistSummary,
  type Preference,
  type Track,
  type VibeId,
} from "@hum/domain";
import {
  ArrowLeft,
  CheckCircle2,
  CloudDownload,
  ListMusic,
  Pencil,
  Play,
  RefreshCw,
  Shuffle,
  Sparkles,
  Trash2,
  WifiOff,
} from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import {
  type OfflineBundleDownloadProgress,
  getBundleIdForPlaylist,
} from "../offline/offline-manager";
import { computeDragAutoScrollDelta } from "../player/drag-auto-scroll";
import { ManualPlaylistTrackRow } from "./ManualPlaylistTrackRow";
import { PlaylistCover } from "./PlaylistCover";
import { TrackActionSheet } from "./TrackActionSheet";
import { formatFileSize } from "./format";

export interface ManualPlaylistDetailViewProps {
  readonly playlist: PlaylistSummary;
  readonly tracks: readonly Track[];
  readonly isLoadingTracks: boolean;
  readonly isUsingOfflineCache: boolean;
  readonly tracksError: string | null;
  readonly isOnline: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly activeDownload: OfflineBundleDownloadProgress | null;
  readonly bundle: OfflineBundle | null;
  readonly onBack: () => void;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onShuffleTracks: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onPlayFlowOrder?:
    | ((tracks: readonly Track[], contextSource?: PlaybackContextSource | null) => void)
    | undefined;
  readonly isFlowOrdering?: boolean | undefined;
  readonly onTogglePlayPause: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onAddToPlaylist: (track: Track) => void;
  readonly onEditPlaylist: (playlist: PlaylistSummary) => void;
  readonly onDeletePlaylist: (playlist: PlaylistSummary) => Promise<void>;
  readonly onRemoveTrack: (playlistId: string, trackId: string) => Promise<void>;
  readonly onReorderTracks: (
    playlistId: string,
    fromIndex: number,
    toIndex: number,
  ) => Promise<void>;
  readonly onDownloadOffline: (
    playlist: PlaylistSummary,
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onDeleteOfflineBundle: (bundleId: string) => Promise<void>;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

interface DragReorderState {
  readonly fromIndex: number;
  readonly overIndex: number;
  readonly pointerId: number;
}

function formatTotalDuration(seconds: number): string {
  if (seconds <= 0) {
    return "0 min";
  }
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} hr ${mins} min` : `${hours} hr`;
}

function findDropIndex(listElement: HTMLUListElement | null, clientY: number): number | null {
  if (!listElement) {
    return null;
  }
  const rows = listElement.querySelectorAll<HTMLLIElement>("li[data-playlist-index]");
  let bestIndex: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const row of rows) {
    const rawIdx = row.dataset.playlistIndex;
    if (rawIdx === undefined) {
      continue;
    }
    const idx = Number.parseInt(rawIdx, 10);
    if (!Number.isInteger(idx)) {
      continue;
    }
    const rect = row.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const distance = Math.abs(clientY - midY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = idx;
    }
  }
  return bestIndex;
}

export function ManualPlaylistDetailView({
  playlist,
  tracks,
  isLoadingTracks,
  isUsingOfflineCache,
  tracksError,
  isOnline,
  activeTrackId,
  isPlaying,
  activeDownload,
  bundle,
  onBack,
  onPlayTrack,
  onShuffleTracks,
  onPlayFlowOrder,
  isFlowOrdering = false,
  onTogglePlayPause,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onPlayTrackNext,
  onEnqueueTrack,
  onAddToPlaylist,
  onEditPlaylist,
  onDeletePlaylist,
  onRemoveTrack,
  onReorderTracks,
  onDownloadOffline,
  onDeleteOfflineBundle,
  onNavigateToArtist,
  onNavigateToAlbum,
}: ManualPlaylistDetailViewProps): React.JSX.Element {
  const [downloadQuality, setDownloadQuality] = useState<OfflineDownloadQuality>("mobile-compact");
  const [dragState, setDragState] = useState<DragReorderState | null>(null);
  const [actionSheetTrackId, setActionSheetTrackId] = useState<string | null>(null);
  const actionSheetTrack =
    actionSheetTrackId !== null ? (tracks.find((t) => t.id === actionSheetTrackId) ?? null) : null;
  const scrollRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const pointerYRef = useRef<number | null>(null);
  const isDraggingActive = dragState !== null;

  useEffect(() => {
    if (!isDraggingActive) {
      return;
    }

    let rafId: number | null = null;
    let lastTimestamp: number | null = null;

    const step = (timestamp: number): void => {
      const scrollEl = scrollRef.current;
      const listEl = listRef.current;
      const clientY = pointerYRef.current;
      if (scrollEl && listEl && clientY !== null) {
        const deltaMs =
          lastTimestamp === null ? 16.67 : Math.min(64, Math.max(1, timestamp - lastTimestamp));
        const rect = scrollEl.getBoundingClientRect();
        const delta = computeDragAutoScrollDelta(clientY, rect.top, rect.bottom, deltaMs);
        if (delta !== 0) {
          const prevScrollTop = scrollEl.scrollTop;
          scrollEl.scrollTop = prevScrollTop + delta;
          if (scrollEl.scrollTop !== prevScrollTop) {
            const targetIndex = findDropIndex(listEl, clientY);
            if (targetIndex !== null) {
              setDragState((prev) =>
                prev && prev.overIndex !== targetIndex ? { ...prev, overIndex: targetIndex } : prev,
              );
            }
          }
        }
      }
      lastTimestamp = timestamp;
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [isDraggingActive]);

  const handleDragStart = (event: PointerEvent<HTMLButtonElement>, index: number): void => {
    if (!isOnline || (event.button !== 0 && event.pointerType === "mouse")) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events in tests without active pointers.
    }
    pointerYRef.current = event.clientY;
    setDragState({ fromIndex: index, overIndex: index, pointerId: event.pointerId });
  };

  const handleDragMove = (event: PointerEvent<HTMLButtonElement>): void => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    event.stopPropagation();
    pointerYRef.current = event.clientY;
    const targetIndex = findDropIndex(listRef.current, event.clientY);
    if (targetIndex !== null && targetIndex !== dragState.overIndex) {
      setDragState((prev) => (prev ? { ...prev, overIndex: targetIndex } : null));
    }
  };

  const finishDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean): void => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    event.stopPropagation();
    pointerYRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors if pointer capture was already dropped.
    }
    const { fromIndex, overIndex } = dragState;
    setDragState(null);
    if (commit && fromIndex !== overIndex) {
      void onReorderTracks(playlist.id, fromIndex, overIndex);
    }
  };

  const playlistBundleId = getBundleIdForPlaylist(playlist.id);
  const isDownloadingThis = activeDownload !== null && activeDownload.bundleId === playlistBundleId;
  const progressPercent =
    isDownloadingThis && activeDownload.totalTracks > 0
      ? Math.round((activeDownload.completedTracks / activeDownload.totalTracks) * 100)
      : 0;
  const displayTrackCount = tracks.length > 0 ? tracks.length : playlist.trackCount;
  const displayDuration =
    tracks.length > 0
      ? tracks.reduce((sum, track) => sum + track.durationSeconds, 0)
      : playlist.totalDurationSeconds;
  const playlistContextSource: PlaybackContextSource = {
    kind: "playlist",
    label: playlist.name,
  };

  return (
    <section
      ref={scrollRef}
      className="browse-scroll"
      aria-label={`Manual Playlist: ${playlist.name}`}
    >
      <div className="browse-detail">
        <button type="button" className="btn-secondary btn-xs playlist-back-btn" onClick={onBack}>
          <ArrowLeft size={14} />
          <span>All Playlists</span>
        </button>

        <header className="browse-hero">
          <div className="browse-hero-art">
            <PlaylistCover
              name={playlist.name}
              coverStyle={playlist.coverStyle}
              coverPreset={playlist.coverPreset}
              coverImageHash={playlist.coverImageHash}
              mosaicArtworkHashes={playlist.mosaicArtworkHashes}
              variant="hero"
            />
          </div>

          <div className="browse-hero-info">
            <div className="browse-hero-eyebrow-row">
              <span className="playlist-kind-badge playlist-kind-badge--manual">
                <ListMusic size={12} />
                Manual Playlist
              </span>
              {isUsingOfflineCache ? (
                <span className="offline-pill offline-pill--cached">
                  <WifiOff size={12} />
                  Playing from Offline Bundle
                </span>
              ) : null}
              {bundle?.status === "ready" ? (
                <span className="offline-pill offline-pill--ready">
                  <CheckCircle2 size={12} />
                  Offline Ready · {bundle.cachedTrackIds.length} tracks ·{" "}
                  {formatFileSize(bundle.totalBytes)}
                </span>
              ) : bundle?.status === "error" ? (
                <span className="offline-pill offline-pill--error">Offline Incomplete</span>
              ) : null}
            </div>

            <h2 className="browse-hero-title">{playlist.name}</h2>

            {playlist.description ? (
              <p className="playlist-hero-desc">{playlist.description}</p>
            ) : null}

            <div className="browse-hero-meta">
              <span>
                {displayTrackCount} {displayTrackCount === 1 ? "track" : "tracks"}
              </span>
              {displayDuration > 0 ? <span>· {formatTotalDuration(displayDuration)}</span> : null}
            </div>

            <div className="browse-hero-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={tracks.length === 0}
                onClick={() => {
                  const first = tracks[0];
                  if (first) {
                    onPlayTrack(first, tracks, playlistContextSource);
                  }
                }}
              >
                <Play size={15} fill="currentColor" />
                <span>Play</span>
              </button>

              <button
                type="button"
                className="btn-secondary"
                disabled={tracks.length === 0}
                onClick={() => onShuffleTracks(tracks, playlistContextSource)}
              >
                <Shuffle size={15} />
                <span>Shuffle</span>
              </button>

              {onPlayFlowOrder ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!isOnline || tracks.length < 2 || isFlowOrdering}
                  title="Play tracks in harmonic, tempo, and energy Flow Order"
                  onClick={() => onPlayFlowOrder(tracks, playlistContextSource)}
                >
                  <Sparkles size={15} />
                  <span>{isFlowOrdering ? "Ordering…" : "Flow Order"}</span>
                </button>
              ) : null}

              <select
                className="rule-control sp-quality-select"
                aria-label="Offline download profile"
                value={downloadQuality}
                disabled={activeDownload !== null}
                onChange={(event) => {
                  const parsed = OfflineDownloadQualitySchema.safeParse(event.target.value);
                  if (parsed.success) {
                    setDownloadQuality(parsed.data);
                  }
                }}
              >
                <option value="mobile-compact">Compact AAC</option>
                <option value="direct">Original (Direct)</option>
              </select>

              <button
                type="button"
                className="btn-secondary"
                disabled={!isOnline || displayTrackCount === 0 || activeDownload !== null}
                onClick={() => void onDownloadOffline(playlist, downloadQuality)}
              >
                {bundle?.status === "ready" && !isDownloadingThis ? (
                  <RefreshCw size={15} />
                ) : (
                  <CloudDownload size={15} />
                )}
                <span>
                  {isDownloadingThis
                    ? `Caching ${activeDownload.completedTracks}/${activeDownload.totalTracks}…`
                    : bundle?.status === "ready"
                      ? "Update Offline Bundle"
                      : "Download for Offline"}
                </span>
              </button>

              {bundle ? (
                <button
                  type="button"
                  className="btn-ghost btn-danger-ghost"
                  disabled={activeDownload !== null}
                  onClick={() => void onDeleteOfflineBundle(bundle.id)}
                >
                  <Trash2 size={15} />
                  <span>Remove Offline</span>
                </button>
              ) : null}

              <button
                type="button"
                className="btn-secondary"
                disabled={!isOnline}
                onClick={() => onEditPlaylist(playlist)}
              >
                <Pencil size={14} />
                <span>Edit / Cover</span>
              </button>

              <button
                type="button"
                className="icon-btn rule-remove-btn"
                title="Delete Playlist"
                aria-label={`Delete ${playlist.name}`}
                disabled={!isOnline}
                onClick={() => void onDeletePlaylist(playlist)}
              >
                <Trash2 size={15} />
              </button>
            </div>

            {isDownloadingThis ? (
              <div className="offline-progress-wrap browse-hero-progress" aria-live="polite">
                <div className="offline-progress-bar">
                  <div className="offline-progress-fill" style={{ width: `${progressPercent}%` }} />
                </div>
                <div className="offline-progress-meta">
                  <span>
                    Caching {activeDownload.completedTracks} / {activeDownload.totalTracks} tracks
                    {activeDownload.currentTrackTitle
                      ? ` — ${activeDownload.currentTrackTitle}`
                      : ""}
                  </span>
                  <span>{formatFileSize(activeDownload.downloadedBytes)}</span>
                </div>
              </div>
            ) : null}
          </div>
        </header>

        {tracksError ? (
          <div className="error-banner" role="alert">
            <span>{tracksError}</span>
          </div>
        ) : null}

        {isLoadingTracks && tracks.length === 0 ? (
          <div className="track-list-empty" aria-live="polite">
            <div className="pulse-orb" />
            <p>Loading playlist tracks…</p>
          </div>
        ) : tracks.length === 0 ? (
          <div className="track-list-empty">
            <ListMusic size={26} className="sp-accent-icon" />
            <p className="empty-title">This playlist is empty</p>
            <p className="empty-subtitle">
              Use “Add to Playlist” on any track in your Library, Albums, Artists, or Now Playing to
              build this list.
            </p>
          </div>
        ) : (
          <ul
            ref={listRef}
            className={`browse-detail-tracks playlist-tracks-list ${isDraggingActive ? "queue-list--dragging" : ""}`}
            aria-label={`Tracks in ${playlist.name} (${tracks.length})`}
          >
            {tracks.map((track, index) => {
              const isCurrent = track.id === activeTrackId;
              const isCurrentlyPlaying = isCurrent && isPlaying;
              const isDragging = dragState !== null && dragState.fromIndex === index;
              const isDropBefore =
                dragState !== null && dragState.overIndex === index && dragState.fromIndex > index;
              const isDropAfter =
                dragState !== null && dragState.overIndex === index && dragState.fromIndex < index;

              return (
                <ManualPlaylistTrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  totalTracks={tracks.length}
                  playlistName={playlist.name}
                  isOnline={isOnline}
                  isCurrent={isCurrent}
                  isCurrentlyPlaying={isCurrentlyPlaying}
                  isDragging={isDragging}
                  isDropBefore={isDropBefore}
                  isDropAfter={isDropAfter}
                  onActivate={() => {
                    if (isCurrent) {
                      onTogglePlayPause();
                    } else {
                      onPlayTrack(track, tracks, playlistContextSource);
                    }
                  }}
                  onDragStart={handleDragStart}
                  onDragMove={handleDragMove}
                  onFinishDrag={finishDrag}
                  onReorder={(from, to) => void onReorderTracks(playlist.id, from, to)}
                  onPreferenceChange={onPreferenceChange}
                  onPlayTrackNext={onPlayTrackNext}
                  onEnqueueTrack={onEnqueueTrack}
                  onAddToPlaylist={onAddToPlaylist}
                  onEditMetadata={onEditMetadata}
                  onRemoveTrack={(trackId) => void onRemoveTrack(playlist.id, trackId)}
                  onOpenActionSheet={setActionSheetTrackId}
                  onNavigateToArtist={onNavigateToArtist}
                  onNavigateToAlbum={onNavigateToAlbum}
                />
              );
            })}
          </ul>
        )}
      </div>
      <TrackActionSheet
        track={actionSheetTrack}
        isOnline={isOnline}
        onClose={() => setActionSheetTrackId(null)}
        onPreferenceChange={onPreferenceChange}
        onPlayTrackNext={onPlayTrackNext}
        onEnqueueTrack={onEnqueueTrack}
        onAddToPlaylist={onAddToPlaylist}
        onToggleVibe={onToggleVibe}
        onGoToAlbum={onNavigateToAlbum}
        onGoToArtist={onNavigateToArtist}
        onEditMetadata={onEditMetadata}
        onRemoveFromPlaylist={(t) => void onRemoveTrack(playlist.id, t.id)}
      />
    </section>
  );
}
