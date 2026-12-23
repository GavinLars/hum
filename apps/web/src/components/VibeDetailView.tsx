import {
  type OfflineBundle,
  type OfflineDownloadQuality,
  OfflineDownloadQualitySchema,
  type PlaybackContextSource,
  type Preference,
  type Track,
  type Vibe,
  type VibeId,
} from "@hum/domain";
import {
  ArrowLeft,
  CheckCircle2,
  CloudDownload,
  CopyPlus,
  Play,
  RefreshCw,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  WifiOff,
} from "lucide-react";
import { useState } from "react";
import { type OfflineBundleDownloadProgress, getBundleIdForVibe } from "../offline/offline-manager";
import { TrackList } from "./TrackList";
import { VibeIconGlyph } from "./VibeIconGlyph";
import { formatFileSize } from "./format";
import { PLAYLIST_COVER_PRESETS } from "./playlist-cover-presets";

export interface VibeDetailViewProps {
  readonly vibe: Vibe;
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
  readonly onSelectTag: (tagName: string) => void;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onAddToPlaylist: (track: Track) => void;
  readonly onDownloadOffline: (
    vibe: Vibe,
    tracks: readonly Track[],
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onDeleteOfflineBundle: (bundleId: string) => Promise<void>;
  readonly onSaveAsPlaylist: (vibe: Vibe, tracks: readonly Track[]) => void;
  readonly onCustomizeAsSmartPlaylist: (vibe: Vibe) => void;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

export function VibeDetailView({
  vibe,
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
  onSelectTag,
  onEditMetadata,
  onPlayTrackNext,
  onEnqueueTrack,
  onAddToPlaylist,
  onDownloadOffline,
  onDeleteOfflineBundle,
  onSaveAsPlaylist,
  onCustomizeAsSmartPlaylist,
  onNavigateToArtist,
  onNavigateToAlbum,
}: VibeDetailViewProps): React.JSX.Element {
  const [downloadQuality, setDownloadQuality] = useState<OfflineDownloadQuality>("mobile-compact");
  const preset = PLAYLIST_COVER_PRESETS[vibe.coverPreset];
  const bundleId = getBundleIdForVibe(vibe.id);
  const isDownloadingThis = activeDownload !== null && activeDownload.bundleId === bundleId;
  const progressPercent =
    isDownloadingThis && activeDownload.totalTracks > 0
      ? Math.round((activeDownload.completedTracks / activeDownload.totalTracks) * 100)
      : 0;
  const taggedCount = tracks.filter((track) => track.tags.includes(vibe.tagName)).length;
  const vibeContextSource: PlaybackContextSource = {
    kind: "vibe",
    label: `${vibe.label} Vibe`,
  };

  return (
    <div className="sp-detail-view">
      <div className="sp-detail-banner vibe-detail-banner">
        <div className="vibe-detail-hero">
          <div
            className="vibe-detail-artwork"
            style={{ background: preset.background, color: preset.accent }}
            aria-hidden="true"
          >
            <VibeIconGlyph icon={vibe.icon} size={34} />
          </div>

          <div className="sp-detail-info">
            <div className="sp-detail-title-row">
              <button type="button" className="btn-secondary btn-xs" onClick={onBack}>
                <ArrowLeft size={14} />
                <span>All Playlists</span>
              </button>
              <span className="playlist-kind-badge playlist-kind-badge--smart">
                <Sparkles size={12} />
                Vibe
              </span>
              <span className="tag-chip">#{vibe.tagName}</span>
              {isUsingOfflineCache ? (
                <span className="offline-pill offline-pill--cached">
                  <WifiOff size={12} />
                  Playing from Offline Bundle
                </span>
              ) : null}
              {bundle && bundle.status === "ready" ? (
                <span className="offline-pill offline-pill--ready">
                  <CheckCircle2 size={12} />
                  Offline Ready · {bundle.cachedTrackIds.length} tracks ·{" "}
                  {formatFileSize(bundle.totalBytes)}
                </span>
              ) : null}
            </div>

            <p className="sp-detail-summary">{vibe.subtitle}</p>

            <div className="sp-detail-meta">
              <span>
                {tracks.length} {tracks.length === 1 ? "track" : "tracks"}
              </span>
              <span>
                {taggedCount} tagged #{vibe.tagName} · plus smart fallback
              </span>
              <span>Excludes disliked</span>
            </div>
          </div>
        </div>

        <div className="sp-detail-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={tracks.length === 0}
            onClick={() => {
              const first = tracks[0];
              if (first) {
                onPlayTrack(first, tracks, vibeContextSource);
              }
            }}
          >
            <Play size={14} fill="currentColor" />
            <span>Play</span>
          </button>

          <button
            type="button"
            className="btn-secondary"
            disabled={tracks.length === 0}
            onClick={() => onShuffleTracks(tracks, vibeContextSource)}
          >
            <Shuffle size={14} />
            <span>Shuffle</span>
          </button>

          {onPlayFlowOrder ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={!isOnline || tracks.length < 2 || isFlowOrdering}
              title="Play tracks in harmonic, tempo, and energy Flow Order"
              onClick={() => onPlayFlowOrder(tracks, vibeContextSource)}
            >
              <Sparkles size={14} />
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
            disabled={!isOnline || tracks.length === 0 || activeDownload !== null}
            onClick={() => void onDownloadOffline(vibe, tracks, downloadQuality)}
          >
            {bundle?.status === "ready" ? <RefreshCw size={14} /> : <CloudDownload size={14} />}
            <span>
              {isDownloadingThis
                ? `Downloading ${activeDownload.completedTracks}/${activeDownload.totalTracks}…`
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
              <Trash2 size={14} />
              <span>Remove Offline</span>
            </button>
          ) : null}

          <button
            type="button"
            className="btn-secondary"
            disabled={!isOnline || tracks.length === 0}
            onClick={() => onSaveAsPlaylist(vibe, tracks)}
          >
            <CopyPlus size={14} />
            <span>Save as Playlist</span>
          </button>

          <button
            type="button"
            className="btn-secondary"
            disabled={!isOnline}
            onClick={() => onCustomizeAsSmartPlaylist(vibe)}
          >
            <SlidersHorizontal size={14} />
            <span>Customize as Smart Playlist</span>
          </button>
        </div>

        {isDownloadingThis ? (
          <div className="offline-progress-wrap" aria-live="polite">
            <div className="offline-progress-bar">
              <div className="offline-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
            <div className="offline-progress-meta">
              <span>
                Caching {activeDownload.completedTracks} / {activeDownload.totalTracks} tracks
                {activeDownload.currentTrackTitle ? ` — ${activeDownload.currentTrackTitle}` : ""}
              </span>
              <span>{formatFileSize(activeDownload.downloadedBytes)}</span>
            </div>
          </div>
        ) : null}
      </div>

      {tracksError ? (
        <div className="error-banner" role="alert">
          <span>{tracksError}</span>
        </div>
      ) : null}

      <TrackList
        tracks={tracks}
        totalCount={tracks.length}
        hasMore={false}
        isInitialLoading={isLoadingTracks}
        isLoadingMore={false}
        activeTrackId={activeTrackId}
        isPlaying={isPlaying}
        isOnline={isOnline}
        onPlayTrack={(track) => onPlayTrack(track, tracks, vibeContextSource)}
        onTogglePlayPause={onTogglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        onSelectTag={onSelectTag}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={onPlayTrackNext}
        onEnqueueTrack={onEnqueueTrack}
        onAddToPlaylist={onAddToPlaylist}
        onNavigateToArtist={onNavigateToArtist}
        onNavigateToAlbum={onNavigateToAlbum}
        onLoadMore={() => undefined}
      />
    </div>
  );
}
