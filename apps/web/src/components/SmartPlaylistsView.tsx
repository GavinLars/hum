import {
  type OfflineBundle,
  type OfflineDownloadQuality,
  OfflineDownloadQualitySchema,
  type PlaybackContextSource,
  type Preference,
  type SmartPlaylist,
  type Tag,
  type Track,
  type VibeId,
} from "@hum/domain";
import {
  ArrowLeft,
  CheckCircle2,
  CloudDownload,
  CopyPlus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Shuffle,
  Sparkles,
  Trash2,
  WifiOff,
} from "lucide-react";
import { useState } from "react";
import type { CreateSmartPlaylistInput } from "../api/client";
import {
  type OfflineBundleDownloadProgress,
  getBundleIdForSmartPlaylist,
} from "../offline/offline-manager";
import { SMART_PLAYLIST_SORT_LABELS, summarizeRuleGroup } from "../smart-playlist/rule-tree";
import { SmartPlaylistBuilder } from "./SmartPlaylistBuilder";
import { TrackList } from "./TrackList";
import { formatFileSize } from "./format";

export interface SmartPlaylistsViewProps {
  readonly smartPlaylists: readonly SmartPlaylist[];
  readonly selectedPlaylist: SmartPlaylist | null;
  readonly tracks: readonly Track[];
  readonly isLoadingTracks: boolean;
  readonly isUsingOfflineCache: boolean;
  readonly tracksError: string | null;
  readonly builderMode: "closed" | "create" | "edit";
  readonly builderSeedDraft?: CreateSmartPlaylistInput | null | undefined;
  readonly tags: readonly Tag[];
  readonly isOnline: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly activeDownload: OfflineBundleDownloadProgress | null;
  readonly getBundleForSmartPlaylist: (smartPlaylistId: string) => OfflineBundle | null;
  readonly onSelectPlaylist: (playlistId: string | null) => void;
  readonly onOpenCreate: () => void;
  readonly onOpenEdit: (playlist: SmartPlaylist) => void;
  readonly onCloseBuilder: () => void;
  readonly onSavePlaylist: (
    input: CreateSmartPlaylistInput,
    existingId: string | null,
  ) => Promise<void>;
  readonly onDeletePlaylist: (playlist: SmartPlaylist) => Promise<void>;
  readonly onDownloadOffline: (
    playlist: SmartPlaylist,
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onSaveAsManualPlaylist?:
    | ((playlist: SmartPlaylist, tracks: readonly Track[]) => void)
    | undefined;
  readonly onDeleteOfflineBundle: (bundleId: string) => Promise<void>;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onShuffleTracks?:
    | ((tracks: readonly Track[], contextSource?: PlaybackContextSource | null) => void)
    | undefined;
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
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

export function SmartPlaylistsView({
  smartPlaylists,
  selectedPlaylist,
  tracks,
  isLoadingTracks,
  isUsingOfflineCache,
  tracksError,
  builderMode,
  builderSeedDraft,
  tags,
  isOnline,
  activeTrackId,
  isPlaying,
  activeDownload,
  getBundleForSmartPlaylist,
  onSelectPlaylist,
  onOpenCreate,
  onOpenEdit,
  onCloseBuilder,
  onSavePlaylist,
  onDeletePlaylist,
  onDownloadOffline,
  onSaveAsManualPlaylist,
  onDeleteOfflineBundle,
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
  onNavigateToArtist,
  onNavigateToAlbum,
}: SmartPlaylistsViewProps): React.JSX.Element {
  const [downloadQuality, setDownloadQuality] = useState<OfflineDownloadQuality>("mobile-compact");

  if (builderMode === "create" || builderMode === "edit") {
    return (
      <div className="panel-scroll">
        <SmartPlaylistBuilder
          initialPlaylist={builderMode === "edit" ? selectedPlaylist : null}
          seedDraft={builderMode === "create" ? builderSeedDraft : null}
          tags={tags}
          isOnline={isOnline}
          onSave={onSavePlaylist}
          onCancel={onCloseBuilder}
          onPlayPreviewTrack={onPlayTrack}
        />
      </div>
    );
  }

  if (!selectedPlaylist) {
    return (
      <div className="panel-scroll">
        <div className="sp-overview-header">
          <div>
            <p className="sp-overview-lead">
              Build dynamic playlists with nested AND / OR rules and cache any playlist as an
              Offline Bundle for iPhone or airplane playback.
            </p>
          </div>
          <button type="button" className="btn-primary" disabled={!isOnline} onClick={onOpenCreate}>
            <Plus size={15} />
            <span>New Smart Playlist</span>
          </button>
        </div>

        {smartPlaylists.length === 0 ? (
          <div className="track-list-empty">
            <Sparkles size={26} className="sp-accent-icon" />
            <p className="empty-title">No Smart Playlists yet</p>
            <p className="empty-subtitle">
              Combine Preference, Genre, Tag, Artist, Album, Play Count, and Date Added rules to
              slice your library dynamically.
            </p>
            <button
              type="button"
              className="btn-primary"
              disabled={!isOnline}
              onClick={onOpenCreate}
            >
              <Plus size={15} />
              <span>Create First Smart Playlist</span>
            </button>
          </div>
        ) : (
          <div className="sp-card-grid">
            {smartPlaylists.map((playlist) => {
              const bundle = getBundleForSmartPlaylist(playlist.id);
              const isDownloadingThis =
                activeDownload !== null &&
                activeDownload.bundleId === getBundleIdForSmartPlaylist(playlist.id);
              return (
                <article key={playlist.id} className="sp-card">
                  <button
                    type="button"
                    className="sp-card-main"
                    onClick={() => onSelectPlaylist(playlist.id)}
                  >
                    <div className="sp-card-title-row">
                      <Sparkles size={15} className="sp-accent-icon" />
                      <h3>{playlist.name}</h3>
                    </div>
                    <p className="sp-card-summary">{summarizeRuleGroup(playlist.ruleGroup)}</p>
                    <div className="sp-card-meta">
                      <span>
                        Sort: {SMART_PLAYLIST_SORT_LABELS[playlist.sortOrder.field]} (
                        {playlist.sortOrder.direction})
                      </span>
                      {playlist.limit !== null ? <span>Limit: {playlist.limit}</span> : null}
                      {bundle && bundle.status === "ready" ? (
                        <span className="offline-pill offline-pill--ready">
                          <CheckCircle2 size={12} />
                          Offline · {formatFileSize(bundle.totalBytes)}
                        </span>
                      ) : null}
                    </div>
                  </button>

                  <div className="sp-card-actions">
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!isOnline || activeDownload !== null}
                      onClick={() => void onDownloadOffline(playlist, downloadQuality)}
                    >
                      <CloudDownload size={13} />
                      <span>
                        {isDownloadingThis
                          ? `Caching ${activeDownload.completedTracks}/${activeDownload.totalTracks}…`
                          : bundle?.status === "ready"
                            ? "Re-sync Offline"
                            : "Download for Offline"}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title={`Edit ${playlist.name}`}
                      aria-label={`Edit ${playlist.name}`}
                      disabled={!isOnline}
                      onClick={() => {
                        onSelectPlaylist(playlist.id);
                        onOpenEdit(playlist);
                      }}
                    >
                      <Pencil size={14} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  const bundle = getBundleForSmartPlaylist(selectedPlaylist.id);
  const isDownloadingThis =
    activeDownload !== null &&
    activeDownload.bundleId === getBundleIdForSmartPlaylist(selectedPlaylist.id);
  const progressPercent =
    isDownloadingThis && activeDownload.totalTracks > 0
      ? Math.round((activeDownload.completedTracks / activeDownload.totalTracks) * 100)
      : 0;
  const smartPlaylistContextSource: PlaybackContextSource = {
    kind: "smart-playlist",
    label: selectedPlaylist.name,
  };

  return (
    <div className="sp-detail-view">
      <div className="sp-detail-banner">
        <div className="sp-detail-info">
          <div className="sp-detail-title-row">
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => onSelectPlaylist(null)}
            >
              <ArrowLeft size={14} />
              <span>All Playlists</span>
            </button>
            <span className="playlist-kind-badge playlist-kind-badge--smart">
              <Sparkles size={12} />
              Smart Playlist
            </span>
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

          <p className="sp-detail-summary">{summarizeRuleGroup(selectedPlaylist.ruleGroup)}</p>

          <div className="sp-detail-meta">
            <span>
              Sorted by {SMART_PLAYLIST_SORT_LABELS[selectedPlaylist.sortOrder.field]} (
              {selectedPlaylist.sortOrder.direction})
            </span>
            {selectedPlaylist.limit !== null ? (
              <span>Limit {selectedPlaylist.limit.toLocaleString()} tracks</span>
            ) : null}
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
                onPlayTrack(first, tracks, smartPlaylistContextSource);
              }
            }}
          >
            <Play size={14} fill="currentColor" />
            <span>Play</span>
          </button>

          {onShuffleTracks ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={tracks.length === 0}
              onClick={() => onShuffleTracks(tracks, smartPlaylistContextSource)}
            >
              <Shuffle size={14} />
              <span>Shuffle</span>
            </button>
          ) : null}

          {onPlayFlowOrder ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={!isOnline || tracks.length < 2 || isFlowOrdering}
              title="Play tracks in harmonic, tempo, and energy Flow Order"
              onClick={() => onPlayFlowOrder(tracks, smartPlaylistContextSource)}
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
            disabled={!isOnline || activeDownload !== null}
            onClick={() => void onDownloadOffline(selectedPlaylist, downloadQuality)}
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

          {onSaveAsManualPlaylist ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={!isOnline || tracks.length === 0}
              onClick={() => onSaveAsManualPlaylist(selectedPlaylist, tracks)}
            >
              <CopyPlus size={14} />
              <span>Save as Playlist</span>
            </button>
          ) : null}

          <button
            type="button"
            className="btn-secondary"
            disabled={!isOnline}
            onClick={() => onOpenEdit(selectedPlaylist)}
          >
            <Pencil size={14} />
            <span>Edit Rules</span>
          </button>

          <button
            type="button"
            className="icon-btn rule-remove-btn"
            title="Delete Smart Playlist"
            aria-label="Delete Smart Playlist"
            disabled={!isOnline}
            onClick={() => void onDeletePlaylist(selectedPlaylist)}
          >
            <Trash2 size={15} />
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
        onPlayTrack={(track) => onPlayTrack(track, tracks, smartPlaylistContextSource)}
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
