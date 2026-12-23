import {
  type OfflineBundle,
  type OfflineDownloadQuality,
  OfflineDownloadQualitySchema,
  type PlaybackContextSource,
  type PlaylistSummary,
  type Preference,
  type SmartPlaylist,
  type Track,
  type VibeId,
} from "@hum/domain";
import {
  ArrowLeft,
  CheckCircle2,
  CloudDownload,
  Disc3,
  HardDrive,
  ListMusic,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useEffect, useState } from "react";
import { readDefaultOfflineDownloadQuality } from "../offline/download-quality-storage";
import {
  getBundleIdForPlaylist,
  isAlbumBundleId,
  isPlaylistBundleId,
  isVibeBundleId,
} from "../offline/offline-manager";
import type { OfflineBundlesController } from "../offline/use-offline-bundles";
import { PlaybackDebugLogPanel } from "./PlaybackDebugLogPanel";
import { TrackList } from "./TrackList";
import { formatFileSize } from "./format";

export interface OfflineBundlesViewProps {
  readonly offline: OfflineBundlesController;
  readonly playlists?: readonly PlaylistSummary[] | undefined;
  readonly smartPlaylists: readonly SmartPlaylist[];
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onTogglePlayPause: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onSelectTag: (tagName: string) => void;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly resetNonce?: number | undefined;
}

export function OfflineBundlesView({
  offline,
  playlists = [],
  smartPlaylists,
  activeTrackId,
  isPlaying,
  onPlayTrack,
  onTogglePlayPause,
  onPreferenceChange,
  onToggleVibe,
  onSelectTag,
  onEditMetadata,
  onPlayTrackNext,
  onEnqueueTrack,
  onAddToPlaylist,
  resetNonce = 0,
}: OfflineBundlesViewProps): React.JSX.Element {
  const [selectedBundleId, setSelectedBundleId] = useState<string | null>(null);
  const [selectedTracks, setSelectedTracks] = useState<readonly Track[]>([]);
  const [loadingBundleTracks, setLoadingBundleTracks] = useState(false);
  const [quality, setQuality] = useState<OfflineDownloadQuality>(() =>
    readDefaultOfflineDownloadQuality(),
  );

  useEffect(() => {
    if (resetNonce > 0) {
      setSelectedBundleId(null);
    }
  }, [resetNonce]);

  const selectedBundle = offline.bundles.find((bundle) => bundle.id === selectedBundleId) ?? null;
  const selectedBundleUpdatedAt = selectedBundle?.updatedAt ?? null;
  const getBundleTracks = offline.getBundleTracks;

  useEffect(() => {
    if (!selectedBundleId || !selectedBundleUpdatedAt) {
      setSelectedTracks([]);
      return;
    }
    let cancelled = false;
    setLoadingBundleTracks(true);
    void getBundleTracks(selectedBundleId)
      .then((items) => {
        if (!cancelled) {
          setSelectedTracks(items);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingBundleTracks(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [getBundleTracks, selectedBundleId, selectedBundleUpdatedAt]);

  const handlePlayBundle = async (bundle: OfflineBundle): Promise<void> => {
    const tracks = await offline.getBundleTracks(bundle.id);
    const first = tracks[0];
    if (first) {
      onPlayTrack(first, tracks, { kind: "offline", label: bundle.name });
    }
  };

  const uncachedManualPlaylists = playlists.filter(
    (playlist) => playlist.trackCount > 0 && !offline.getBundleForPlaylist(playlist.id),
  );
  const uncachedPlaylists = smartPlaylists.filter(
    (playlist) => !offline.getBundleForSmartPlaylist(playlist.id),
  );

  if (selectedBundle) {
    return (
      <div className="sp-detail-view">
        <div className="sp-detail-banner">
          <div className="sp-detail-info">
            <div className="sp-detail-title-row">
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={() => setSelectedBundleId(null)}
              >
                <ArrowLeft size={14} />
                <span>All Offline</span>
              </button>
              <span className="offline-pill offline-pill--ready">
                <CheckCircle2 size={12} />
                {selectedBundle.cachedTrackIds.length} / {selectedBundle.trackIds.length} tracks ·{" "}
                {formatFileSize(selectedBundle.totalBytes)}
              </span>
              {isAlbumBundleId(selectedBundle.id) ? (
                <span className="offline-pill offline-pill--cached">
                  <Disc3 size={12} />
                  Album
                </span>
              ) : isPlaylistBundleId(selectedBundle.id) ? (
                <span className="offline-pill offline-pill--cached">
                  <ListMusic size={12} />
                  Playlist
                </span>
              ) : isVibeBundleId(selectedBundle.id) ? (
                <span className="offline-pill offline-pill--cached">
                  <Sparkles size={12} />
                  Vibe
                </span>
              ) : null}
              <span className="offline-pill">
                {selectedBundle.streamProfile === "transcoded"
                  ? "Compact AAC Profile"
                  : "Direct Profile"}
              </span>
            </div>
            <h2 className="offline-bundle-heading">{selectedBundle.name}</h2>
          </div>

          <div className="sp-detail-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={selectedTracks.length === 0}
              onClick={() => {
                const first = selectedTracks[0];
                if (first) {
                  onPlayTrack(first, selectedTracks, {
                    kind: "offline",
                    label: selectedBundle.name,
                  });
                }
              }}
            >
              <Play size={14} fill="currentColor" />
              <span>Play Offline</span>
            </button>
            <button
              type="button"
              className="btn-ghost btn-danger-ghost"
              onClick={() => {
                void offline.deleteBundle(selectedBundle.id);
                setSelectedBundleId(null);
              }}
            >
              <Trash2 size={14} />
              <span>Evict Bundle</span>
            </button>
          </div>
        </div>

        <TrackList
          tracks={selectedTracks}
          totalCount={selectedTracks.length}
          hasMore={false}
          isInitialLoading={loadingBundleTracks}
          isLoadingMore={false}
          activeTrackId={activeTrackId}
          isPlaying={isPlaying}
          isOnline={offline.isOnline}
          onPlayTrack={(track) =>
            onPlayTrack(track, selectedTracks, { kind: "offline", label: selectedBundle.name })
          }
          onTogglePlayPause={onTogglePlayPause}
          onPreferenceChange={(track, next) => {
            onPreferenceChange(track, next);
            setSelectedTracks((prev) =>
              prev.map((item) => (item.id === track.id ? { ...item, preference: next } : item)),
            );
          }}
          onToggleVibe={onToggleVibe}
          onSelectTag={onSelectTag}
          onEditMetadata={onEditMetadata}
          onPlayTrackNext={onPlayTrackNext}
          onEnqueueTrack={onEnqueueTrack}
          onAddToPlaylist={onAddToPlaylist}
          onLoadMore={() => undefined}
        />
      </div>
    );
  }

  const activeProgressPercent =
    offline.activeDownload && offline.activeDownload.totalTracks > 0
      ? Math.round(
          (offline.activeDownload.completedTracks / offline.activeDownload.totalTracks) * 100,
        )
      : 0;

  return (
    <div className="panel-scroll">
      <div className="offline-summary-grid">
        <div className="offline-stat-card">
          <div className="offline-stat-label">
            <HardDrive size={14} />
            <span>Cached Audio</span>
          </div>
          <div className="offline-stat-value">{formatFileSize(offline.totalCachedBytes)}</div>
          <div className="offline-stat-sub">
            {offline.cachedTrackIds.size} cached{" "}
            {offline.cachedTrackIds.size === 1 ? "track" : "tracks"} across {offline.bundles.length}{" "}
            {offline.bundles.length === 1 ? "bundle" : "bundles"}
          </div>
        </div>

        <div className="offline-stat-card">
          <div className="offline-stat-label">
            <ShieldCheck size={14} />
            <span>Storage Persistence</span>
          </div>
          <div className="offline-stat-value">
            {offline.storageInfo.persisted
              ? "Persistent"
              : offline.storageInfo.supported
                ? "Best-Effort"
                : "Standard"}
          </div>
          <div className="offline-stat-sub">
            {offline.storageInfo.persisted
              ? "Protected against automatic browser eviction."
              : offline.storageInfo.supported
                ? "Request persistence or install to iOS Home Screen."
                : "Browser manages cache retention automatically."}
          </div>
          {offline.storageInfo.supported && !offline.storageInfo.persisted ? (
            <button
              type="button"
              className="btn-secondary btn-xs offline-persist-btn"
              onClick={() => void offline.requestPersistentStorage()}
            >
              Request Persistent Storage
            </button>
          ) : null}
        </div>

        <div className="offline-stat-card">
          <div className="offline-stat-label">
            {offline.isOnline ? <Wifi size={14} /> : <WifiOff size={14} />}
            <span>Connection & Sync</span>
          </div>
          <div className="offline-stat-value">{offline.isOnline ? "Online" : "Offline Mode"}</div>
          <div className="offline-stat-sub">
            {offline.pendingPreferences.length > 0
              ? `${offline.pendingPreferences.length} preference ${
                  offline.pendingPreferences.length === 1 ? "change" : "changes"
                } queued for sync`
              : "All preferences synced with server"}
          </div>
          {offline.pendingPreferences.length > 0 && offline.isOnline ? (
            <button
              type="button"
              className="btn-secondary btn-xs offline-persist-btn"
              disabled={offline.isSyncingPreferences}
              onClick={() => void offline.syncPendingPreferences()}
            >
              <RefreshCw size={12} />
              <span>{offline.isSyncingPreferences ? "Syncing…" : "Sync Preferences Now"}</span>
            </button>
          ) : null}
        </div>
      </div>

      {offline.activeDownload ? (
        <div className="offline-progress-card" aria-live="polite">
          <div className="offline-progress-title">
            Downloading “{offline.activeDownload.bundleName}”…
          </div>
          <div className="offline-progress-bar">
            <div className="offline-progress-fill" style={{ width: `${activeProgressPercent}%` }} />
          </div>
          <div className="offline-progress-meta">
            <span>
              {offline.activeDownload.completedTracks} / {offline.activeDownload.totalTracks} tracks
              {offline.activeDownload.currentTrackTitle
                ? ` — ${offline.activeDownload.currentTrackTitle}`
                : ""}
            </span>
            <span>{formatFileSize(offline.activeDownload.downloadedBytes)}</span>
          </div>
        </div>
      ) : null}

      {offline.errorMessage ? (
        <div className="error-banner" role="alert">
          <span>{offline.errorMessage}</span>
          <button type="button" className="btn-ghost btn-xs" onClick={offline.clearError}>
            Dismiss
          </button>
        </div>
      ) : null}

      <section className="offline-section">
        <div className="offline-section-header">
          <h2>Downloaded Offline Bundles</h2>
          <span className="track-count-pill">{offline.bundles.length}</span>
        </div>

        {offline.bundles.length === 0 ? (
          <div className="offline-empty-box">
            <p className="empty-title">No Offline Bundles downloaded on this device</p>
            <p className="empty-subtitle">
              Download any album or Smart Playlist to cache its audio, artwork, and lyrics locally
              for offline playback and seeking.
            </p>
          </div>
        ) : (
          <div className="offline-bundle-list">
            {offline.bundles.map((bundle) => {
              const linkedPlaylist = bundle.smartPlaylistId
                ? (smartPlaylists.find((p) => p.id === bundle.smartPlaylistId) ?? null)
                : null;
              const isAlbumBundle = isAlbumBundleId(bundle.id);
              const isManualPlaylistBundle = isPlaylistBundleId(bundle.id);
              const linkedManualPlaylist = isManualPlaylistBundle
                ? (playlists.find((p) => getBundleIdForPlaylist(p.id) === bundle.id) ?? null)
                : null;
              return (
                <article key={bundle.id} className="offline-bundle-card">
                  <div className="offline-bundle-info">
                    <div className="offline-bundle-title-row">
                      <h3>{bundle.name}</h3>
                      {isAlbumBundle ? (
                        <span className="offline-pill offline-pill--cached">
                          <Disc3 size={12} />
                          Album
                        </span>
                      ) : isManualPlaylistBundle ? (
                        <span className="offline-pill offline-pill--cached">
                          <ListMusic size={12} />
                          Playlist
                        </span>
                      ) : null}
                      <span
                        className={`offline-pill ${
                          bundle.status === "ready"
                            ? "offline-pill--ready"
                            : bundle.status === "error"
                              ? "offline-pill--error"
                              : ""
                        }`}
                      >
                        {bundle.status}
                      </span>
                      <span className="offline-pill">
                        {bundle.streamProfile === "transcoded" ? "Compact AAC" : "Direct"}
                      </span>
                    </div>
                    <div className="offline-bundle-meta">
                      <span>
                        {bundle.cachedTrackIds.length} / {bundle.trackIds.length} tracks cached
                      </span>
                      <span>{formatFileSize(bundle.totalBytes)}</span>
                    </div>
                  </div>

                  <div className="offline-bundle-actions">
                    <button
                      type="button"
                      className="btn-primary btn-xs"
                      disabled={bundle.cachedTrackIds.length === 0}
                      onClick={() => void handlePlayBundle(bundle)}
                    >
                      <Play size={13} fill="currentColor" />
                      <span>Play</span>
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      onClick={() => setSelectedBundleId(bundle.id)}
                    >
                      Tracks
                    </button>
                    {linkedPlaylist && offline.isOnline ? (
                      <button
                        type="button"
                        className="icon-btn"
                        title="Re-sync Offline Bundle"
                        aria-label={`Re-sync ${bundle.name}`}
                        disabled={offline.activeDownload !== null}
                        onClick={() => void offline.downloadSmartPlaylist(linkedPlaylist, quality)}
                      >
                        <RefreshCw size={14} />
                      </button>
                    ) : linkedManualPlaylist && offline.isOnline ? (
                      <button
                        type="button"
                        className="icon-btn"
                        title="Re-sync Offline Bundle"
                        aria-label={`Re-sync ${bundle.name}`}
                        disabled={offline.activeDownload !== null}
                        onClick={() => void offline.downloadPlaylist(linkedManualPlaylist, quality)}
                      >
                        <RefreshCw size={14} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="icon-btn rule-remove-btn"
                      title="Delete Offline Bundle"
                      aria-label={`Delete Offline Bundle ${bundle.name}`}
                      disabled={offline.activeDownload !== null}
                      onClick={() => void offline.deleteBundle(bundle.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {offline.isOnline && (uncachedManualPlaylists.length > 0 || uncachedPlaylists.length > 0) ? (
        <section className="offline-section">
          <div className="offline-section-header">
            <div className="offline-section-title-group">
              <h2>Available Playlists</h2>
              <span className="offline-quality-hint">
                {quality === "mobile-compact"
                  ? "Compact AAC recommended for iPhone & mobile"
                  : "Original audio files (best for desktop)"}
              </span>
            </div>
            <select
              className="rule-control sp-quality-select"
              aria-label="Download profile for new Offline Bundles"
              value={quality}
              onChange={(event) => {
                const parsed = OfflineDownloadQualitySchema.safeParse(event.target.value);
                if (parsed.success) {
                  setQuality(parsed.data);
                }
              }}
            >
              <option value="mobile-compact">Compact AAC</option>
              <option value="direct">Original (Direct)</option>
            </select>
          </div>
          <div className="offline-bundle-list">
            {uncachedManualPlaylists.map((playlist) => (
              <article key={`manual-${playlist.id}`} className="offline-bundle-card">
                <div className="offline-bundle-info">
                  <div className="offline-bundle-title-row">
                    <h3>{playlist.name}</h3>
                    <span className="offline-pill offline-pill--cached">
                      <ListMusic size={12} />
                      Manual
                    </span>
                  </div>
                  <div className="offline-bundle-meta">
                    <span>
                      {playlist.trackCount} {playlist.trackCount === 1 ? "track" : "tracks"} · Not
                      cached on this device
                    </span>
                  </div>
                </div>
                <div className="offline-bundle-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={offline.activeDownload !== null}
                    onClick={() => void offline.downloadPlaylist(playlist, quality)}
                  >
                    <CloudDownload size={13} />
                    <span>Download for Offline</span>
                  </button>
                </div>
              </article>
            ))}
            {uncachedPlaylists.map((playlist) => (
              <article key={playlist.id} className="offline-bundle-card">
                <div className="offline-bundle-info">
                  <h3>{playlist.name}</h3>
                  <div className="offline-bundle-meta">
                    <span>Smart Playlist · Not cached on this device</span>
                  </div>
                </div>
                <div className="offline-bundle-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={offline.activeDownload !== null}
                    onClick={() => void offline.downloadSmartPlaylist(playlist, quality)}
                  >
                    <CloudDownload size={13} />
                    <span>Download for Offline</span>
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      <PlaybackDebugLogPanel />
    </div>
  );
}
