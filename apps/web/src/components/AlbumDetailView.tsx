import type {
  OfflineBundle,
  PlaybackContextSource,
  Preference,
  RadioSeed,
  Track,
  VibeId,
} from "@hum/domain";
import {
  ArrowLeft,
  CheckCircle2,
  CloudDownload,
  Play,
  Radio,
  RefreshCw,
  Shuffle,
  Trash2,
} from "lucide-react";
import type { AlbumDetailSortMode, SelectedAlbumTarget } from "../hooks/use-library-browse";
import {
  type AlbumBundleTarget,
  type OfflineBundleDownloadProgress,
  getBundleIdForAlbum,
} from "../offline/offline-manager";
import type { OfflineDownloadQuality } from "../offline/profile-selection";
import type { StartRadioOptions } from "../player/use-queue-autoplay";
import { formatBrowseTotalDuration } from "./BrowseCards";
import { BrowseDetailTrackList } from "./BrowseDetailTrackList";
import { TrackArtwork } from "./TrackArtwork";
import { formatFileSize } from "./format";

export interface AlbumDetailViewProps {
  readonly albumTarget: SelectedAlbumTarget;
  readonly tracks: readonly Track[];
  readonly detailLoading: boolean;
  readonly detailError: string | null;
  readonly albumDetailSort: AlbumDetailSortMode;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly isOnline: boolean;
  readonly activeDownload: OfflineBundleDownloadProgress | null;
  readonly getBundleForAlbum: (artist: string, album: string) => OfflineBundle | null;
  readonly onDownloadAlbumOffline: (
    albumSummary: AlbumBundleTarget,
    tracks: readonly Track[],
    quality?: OfflineDownloadQuality,
  ) => Promise<OfflineBundle | null>;
  readonly onDeleteOfflineBundle: (bundleId: string) => Promise<void>;
  readonly onCloseDetail: () => void;
  readonly onSetAlbumDetailSort: (sort: AlbumDetailSortMode) => void;
  readonly onOpenArtistByName: (artistName: string) => void;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onShuffleTracks: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onTogglePlayPause: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onStartRadio?: ((seed: RadioSeed, options?: StartRadioOptions) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
}

export function AlbumDetailView({
  albumTarget,
  tracks,
  detailLoading,
  detailError,
  albumDetailSort,
  activeTrackId,
  isPlaying,
  isOnline,
  activeDownload,
  getBundleForAlbum,
  onDownloadAlbumOffline,
  onDeleteOfflineBundle,
  onCloseDetail,
  onSetAlbumDetailSort,
  onOpenArtistByName,
  onNavigateToAlbum,
  onPlayTrack,
  onShuffleTracks,
  onTogglePlayPause,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onPlayTrackNext,
  onEnqueueTrack,
  onStartRadio,
  onAddToPlaylist,
}: AlbumDetailViewProps): React.JSX.Element {
  const summary = albumTarget.summary;
  const heroArtwork =
    summary?.artworkHash ?? tracks.find((t) => t.artworkHash !== null)?.artworkHash ?? null;
  const artistLabel =
    summary?.artist ??
    tracks[0]?.metadata.albumArtist ??
    tracks[0]?.metadata.artist ??
    "Unknown Artist";
  const yearValue = summary?.year ?? tracks.find((t) => t.metadata.year !== null)?.metadata.year;
  const totalDuration =
    tracks.length > 0
      ? tracks.reduce((sum, t) => sum + t.durationSeconds, 0)
      : (summary?.totalDurationSeconds ?? 0);
  const trackCount = tracks.length > 0 ? tracks.length : (summary?.trackCount ?? 0);
  const albumBundleId = getBundleIdForAlbum(artistLabel, albumTarget.album);
  const albumBundle = getBundleForAlbum(artistLabel, albumTarget.album);
  const isDownloadingThisAlbum =
    activeDownload !== null && activeDownload.bundleId === albumBundleId;
  const albumDownloadPercent =
    isDownloadingThisAlbum && activeDownload.totalTracks > 0
      ? Math.round((activeDownload.completedTracks / activeDownload.totalTracks) * 100)
      : 0;
  const albumBundleTarget: AlbumBundleTarget = {
    album: albumTarget.album,
    artist: artistLabel === "Unknown Artist" ? null : artistLabel,
  };
  const albumContextSource: PlaybackContextSource = {
    kind: "album",
    label: albumTarget.album,
  };

  return (
    <section className="browse-scroll" aria-label={`Album: ${albumTarget.album}`}>
      <div className="browse-detail">
        <button type="button" className="browse-back-btn" onClick={onCloseDetail}>
          <ArrowLeft size={15} />
          <span>
            {albumTarget.returnToArtist
              ? `Back to ${albumTarget.returnToArtist.artist}`
              : "Back to Albums"}
          </span>
        </button>

        <header className="browse-hero">
          <div className="browse-hero-art">
            <TrackArtwork artworkHash={heroArtwork} title={albumTarget.album} variant="hero" />
          </div>
          <div className="browse-hero-info">
            <div className="browse-hero-eyebrow-row">
              <span className="browse-hero-eyebrow">Album</span>
              {albumBundle?.status === "ready" ? (
                <span className="offline-pill offline-pill--ready">
                  <CheckCircle2 size={12} />
                  Offline Ready · {formatFileSize(albumBundle.totalBytes)}
                </span>
              ) : albumBundle?.status === "error" ? (
                <span className="offline-pill offline-pill--error">Offline Incomplete</span>
              ) : null}
            </div>
            <h2 className="browse-hero-title">{albumTarget.album}</h2>
            <div className="browse-hero-meta">
              {artistLabel !== "Unknown Artist" ? (
                <button
                  type="button"
                  className="browse-artist-link"
                  onClick={() => onOpenArtistByName(artistLabel)}
                >
                  {artistLabel}
                </button>
              ) : (
                <span>{artistLabel}</span>
              )}
              {yearValue ? <span>· {yearValue}</span> : null}
              <span>
                · {trackCount} {trackCount === 1 ? "track" : "tracks"}
              </span>
              {totalDuration > 0 ? <span>· {formatBrowseTotalDuration(totalDuration)}</span> : null}
            </div>

            <div className="browse-hero-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={tracks.length === 0}
                onClick={() => {
                  const first = tracks[0];
                  if (first) {
                    onPlayTrack(first, tracks, albumContextSource);
                  }
                }}
              >
                <Play size={15} fill="currentColor" />
                <span>Play Album</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={tracks.length === 0}
                onClick={() => onShuffleTracks(tracks, albumContextSource)}
              >
                <Shuffle size={15} />
                <span>Shuffle</span>
              </button>
              {onStartRadio ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!isOnline || tracks.length === 0}
                  onClick={() =>
                    onStartRadio(
                      {
                        kind: "album",
                        album: albumTarget.album,
                        ...(artistLabel !== "Unknown Artist" ? { albumArtist: artistLabel } : {}),
                      },
                      { label: `${albumTarget.album} Radio` },
                    )
                  }
                >
                  <Radio size={15} />
                  <span>Start Radio</span>
                </button>
              ) : null}
              <button
                type="button"
                className="btn-secondary"
                disabled={!isOnline || tracks.length === 0 || activeDownload !== null}
                onClick={() => void onDownloadAlbumOffline(albumBundleTarget, tracks)}
              >
                {albumBundle?.status === "ready" && !isDownloadingThisAlbum ? (
                  <RefreshCw size={15} />
                ) : (
                  <CloudDownload size={15} />
                )}
                <span>
                  {isDownloadingThisAlbum
                    ? `Caching ${activeDownload.completedTracks}/${activeDownload.totalTracks}…`
                    : albumBundle?.status === "ready"
                      ? "Re-sync Offline"
                      : "Download Album"}
                </span>
              </button>
              {albumBundle ? (
                <button
                  type="button"
                  className="btn-ghost btn-danger-ghost"
                  disabled={activeDownload !== null}
                  onClick={() => void onDeleteOfflineBundle(albumBundle.id)}
                >
                  <Trash2 size={15} />
                  <span>Remove Offline</span>
                </button>
              ) : null}
            </div>

            {isDownloadingThisAlbum ? (
              <div className="offline-progress-wrap browse-hero-progress" aria-live="polite">
                <div className="offline-progress-bar">
                  <div
                    className="offline-progress-fill"
                    style={{ width: `${albumDownloadPercent}%` }}
                  />
                </div>
                <div className="offline-progress-meta">
                  <span>
                    Caching {activeDownload.completedTracks}/{activeDownload.totalTracks}…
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

        {detailLoading && tracks.length === 0 ? (
          <div className="track-list-empty" aria-live="polite">
            <div className="pulse-orb" />
            <p>Loading album tracks…</p>
          </div>
        ) : detailError ? (
          <div className="error-banner" role="alert">
            <span>{detailError}</span>
          </div>
        ) : tracks.length === 0 ? (
          <div className="track-list-empty">
            <p className="empty-title">No tracks found in this album</p>
          </div>
        ) : (
          <div className="browse-section">
            {tracks.length > 1 ? (
              <div className="browse-section-bar">
                <span className="browse-section-label">Tracks</span>
                <div
                  className="segmented-control browse-album-sort-control"
                  role="tablist"
                  aria-label="Album track sort order"
                >
                  <button
                    type="button"
                    role="tab"
                    className={`segmented-tab ${albumDetailSort === "canonical" ? "segmented-tab--active" : ""}`}
                    aria-selected={albumDetailSort === "canonical"}
                    onClick={() => onSetAlbumDetailSort("canonical")}
                  >
                    Track Order
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className={`segmented-tab ${albumDetailSort === "title" ? "segmented-tab--active" : ""}`}
                    aria-selected={albumDetailSort === "title"}
                    onClick={() => onSetAlbumDetailSort("title")}
                  >
                    A–Z
                  </button>
                </div>
              </div>
            ) : null}
            <BrowseDetailTrackList
              tracks={tracks}
              showTrackNumbers
              showDiscHeaders={albumDetailSort === "canonical"}
              showAlbumColumn={false}
              activeTrackId={activeTrackId}
              isPlaying={isPlaying}
              isOnline={isOnline}
              onPlayTrack={(track, contextTracks) =>
                onPlayTrack(track, contextTracks, albumContextSource)
              }
              onTogglePlayPause={onTogglePlayPause}
              onPreferenceChange={onPreferenceChange}
              onToggleVibe={onToggleVibe}
              onEditMetadata={onEditMetadata}
              onPlayTrackNext={onPlayTrackNext}
              onEnqueueTrack={onEnqueueTrack}
              onStartRadio={
                onStartRadio
                  ? (track) =>
                      onStartRadio(
                        { kind: "track", trackId: track.id },
                        { seedTrack: track, label: `${track.metadata.title} Radio` },
                      )
                  : undefined
              }
              onAddToPlaylist={onAddToPlaylist}
              onNavigateToArtist={onOpenArtistByName}
              onNavigateToAlbum={onNavigateToAlbum}
            />
          </div>
        )}
      </div>
    </section>
  );
}
