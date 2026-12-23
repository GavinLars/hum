import type {
  OfflineBundle,
  OfflineDownloadQuality,
  PlaybackContextSource,
  PlaylistSummary,
  Preference,
  SmartPlaylist,
  Tag,
  Track,
  Vibe,
  VibeId,
} from "@hum/domain";
import { CheckCircle2, CloudDownload, ListMusic, Pencil, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import type { CreateSmartPlaylistInput } from "../api/client";
import type { PlaylistsController } from "../hooks/use-playlists";
import type { SmartPlaylistsController } from "../hooks/use-smart-playlists";
import type { VibesController } from "../hooks/use-vibes";
import {
  type OfflineBundleDownloadProgress,
  getBundleIdForPlaylist,
  getBundleIdForSmartPlaylist,
} from "../offline/offline-manager";
import { SMART_PLAYLIST_SORT_LABELS, summarizeRuleGroup } from "../smart-playlist/rule-tree";
import { ManualPlaylistDetailView } from "./ManualPlaylistDetailView";
import { PlaylistCover } from "./PlaylistCover";
import { SmartPlaylistsView } from "./SmartPlaylistsView";
import { VibeDetailView } from "./VibeDetailView";
import { VibesStrip } from "./VibesStrip";
import { formatFileSize } from "./format";

type PlaylistsFilterSegment = "all" | "manual" | "smart";

export interface PlaylistsViewProps {
  readonly manualPlaylists: PlaylistsController;
  readonly smartPlaylists: SmartPlaylistsController;
  readonly vibes: VibesController;
  readonly tags: readonly Tag[];
  readonly isOnline: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly activeDownload: OfflineBundleDownloadProgress | null;
  readonly getBundleForPlaylist: (playlistId: string) => OfflineBundle | null;
  readonly getBundleForSmartPlaylist: (smartPlaylistId: string) => OfflineBundle | null;
  readonly getBundleForVibe: (vibeId: VibeId) => OfflineBundle | null;
  readonly onOpenCreateManual: () => void;
  readonly onOpenEditManual: (playlist: PlaylistSummary) => void;
  readonly onDeleteManualPlaylist: (playlist: PlaylistSummary) => Promise<void>;
  readonly onDownloadManualPlaylistOffline: (
    playlist: PlaylistSummary,
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onSaveSmartPlaylist: (
    input: CreateSmartPlaylistInput,
    existingId: string | null,
  ) => Promise<void>;
  readonly onDeleteSmartPlaylist: (playlist: SmartPlaylist) => Promise<void>;
  readonly onDownloadSmartPlaylistOffline: (
    playlist: SmartPlaylist,
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onDownloadVibeOffline: (
    vibe: Vibe,
    tracks: readonly Track[],
    quality: OfflineDownloadQuality,
  ) => Promise<void>;
  readonly onSaveSmartPlaylistAsManual: (playlist: SmartPlaylist, tracks: readonly Track[]) => void;
  readonly onSaveVibeAsManual: (vibe: Vibe, tracks: readonly Track[]) => void;
  readonly onDeleteOfflineBundle: (bundleId: string) => Promise<void>;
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
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

function formatShortDuration(seconds: number): string {
  if (seconds <= 0) {
    return "";
  }
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) {
    return `${mins} min`;
  }
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

export function PlaylistsView({
  manualPlaylists,
  smartPlaylists,
  vibes,
  tags,
  isOnline,
  activeTrackId,
  isPlaying,
  activeDownload,
  getBundleForPlaylist,
  getBundleForSmartPlaylist,
  getBundleForVibe,
  onOpenCreateManual,
  onOpenEditManual,
  onDeleteManualPlaylist,
  onDownloadManualPlaylistOffline,
  onSaveSmartPlaylist,
  onDeleteSmartPlaylist,
  onDownloadSmartPlaylistOffline,
  onDownloadVibeOffline,
  onSaveSmartPlaylistAsManual,
  onSaveVibeAsManual,
  onDeleteOfflineBundle,
  onPlayTrack,
  onShuffleTracks,
  onPlayFlowOrder,
  isFlowOrdering,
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
}: PlaylistsViewProps): React.JSX.Element {
  const [segment, setSegment] = useState<PlaylistsFilterSegment>("all");

  // 1. SmartPlaylist builder or detail view active
  if (smartPlaylists.builderMode !== "closed" || smartPlaylists.selectedPlaylist !== null) {
    return (
      <SmartPlaylistsView
        smartPlaylists={smartPlaylists.smartPlaylists}
        selectedPlaylist={smartPlaylists.selectedPlaylist}
        tracks={smartPlaylists.tracksState.tracks}
        isLoadingTracks={smartPlaylists.tracksState.isLoading}
        isUsingOfflineCache={smartPlaylists.tracksState.isUsingOfflineCache}
        tracksError={smartPlaylists.tracksState.errorMessage}
        builderMode={smartPlaylists.builderMode}
        builderSeedDraft={smartPlaylists.builderSeedDraft}
        tags={tags}
        isOnline={isOnline}
        activeTrackId={activeTrackId}
        isPlaying={isPlaying}
        activeDownload={activeDownload}
        getBundleForSmartPlaylist={getBundleForSmartPlaylist}
        onSelectPlaylist={smartPlaylists.selectPlaylist}
        onOpenCreate={() => smartPlaylists.openCreate()}
        onOpenEdit={smartPlaylists.openEdit}
        onCloseBuilder={smartPlaylists.closeBuilder}
        onSavePlaylist={onSaveSmartPlaylist}
        onDeletePlaylist={onDeleteSmartPlaylist}
        onDownloadOffline={onDownloadSmartPlaylistOffline}
        onSaveAsManualPlaylist={onSaveSmartPlaylistAsManual}
        onDeleteOfflineBundle={onDeleteOfflineBundle}
        onPlayTrack={onPlayTrack}
        onShuffleTracks={onShuffleTracks}
        onPlayFlowOrder={onPlayFlowOrder}
        isFlowOrdering={isFlowOrdering}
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
      />
    );
  }

  // 2. Built-in Vibe detail view active
  if (vibes.selectedVibe !== null) {
    return (
      <VibeDetailView
        vibe={vibes.selectedVibe}
        tracks={vibes.tracksState.tracks}
        isLoadingTracks={vibes.tracksState.isLoading}
        isUsingOfflineCache={vibes.tracksState.isUsingOfflineCache}
        tracksError={vibes.tracksState.errorMessage}
        isOnline={isOnline}
        activeTrackId={activeTrackId}
        isPlaying={isPlaying}
        activeDownload={activeDownload}
        bundle={getBundleForVibe(vibes.selectedVibe.id)}
        onBack={() => vibes.selectVibe(null)}
        onPlayTrack={onPlayTrack}
        onShuffleTracks={onShuffleTracks}
        onPlayFlowOrder={onPlayFlowOrder}
        isFlowOrdering={isFlowOrdering}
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
        onDownloadOffline={onDownloadVibeOffline}
        onDeleteOfflineBundle={onDeleteOfflineBundle}
        onSaveAsPlaylist={onSaveVibeAsManual}
        onCustomizeAsSmartPlaylist={(vibe) => {
          vibes.selectVibe(null);
          manualPlaylists.selectPlaylist(null);
          smartPlaylists.openCreate({
            name: `${vibe.label} Vibe`,
            ruleGroup: vibe.ruleGroup,
            sortOrder: vibe.sortOrder,
            limit: vibe.limit,
          });
        }}
      />
    );
  }

  // 2. Manual Playlist detail view active
  if (manualPlaylists.selectedPlaylist !== null) {
    return (
      <ManualPlaylistDetailView
        playlist={manualPlaylists.selectedPlaylist}
        tracks={manualPlaylists.tracksState.tracks}
        isLoadingTracks={manualPlaylists.tracksState.isLoading}
        isUsingOfflineCache={manualPlaylists.tracksState.isUsingOfflineCache}
        tracksError={manualPlaylists.tracksState.errorMessage}
        isOnline={isOnline}
        activeTrackId={activeTrackId}
        isPlaying={isPlaying}
        activeDownload={activeDownload}
        bundle={getBundleForPlaylist(manualPlaylists.selectedPlaylist.id)}
        onBack={() => manualPlaylists.selectPlaylist(null)}
        onPlayTrack={onPlayTrack}
        onShuffleTracks={onShuffleTracks}
        onPlayFlowOrder={onPlayFlowOrder}
        isFlowOrdering={isFlowOrdering}
        onTogglePlayPause={onTogglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={onPlayTrackNext}
        onEnqueueTrack={onEnqueueTrack}
        onAddToPlaylist={onAddToPlaylist}
        onNavigateToArtist={onNavigateToArtist}
        onNavigateToAlbum={onNavigateToAlbum}
        onEditPlaylist={onOpenEditManual}
        onDeletePlaylist={onDeleteManualPlaylist}
        onRemoveTrack={manualPlaylists.removeTrackFromPlaylist}
        onReorderTracks={manualPlaylists.reorderPlaylistTracks}
        onDownloadOffline={onDownloadManualPlaylistOffline}
        onDeleteOfflineBundle={onDeleteOfflineBundle}
      />
    );
  }

  // 3. Unified Playlists Overview (My Playlists + Vibes + Smart Playlists)
  const showManual = segment === "all" || segment === "manual";
  const showSmart = segment === "all" || segment === "smart";
  const hasManualPlaylists = manualPlaylists.playlists.length > 0;
  const placeSmartFirst = segment === "all" && !hasManualPlaylists;

  const manualSection = showManual ? (
    <section className="playlists-section" aria-label="My Playlists">
      <div className="playlists-section-header">
        <div className="playlists-section-title">
          <span className="playlist-kind-badge playlist-kind-badge--manual">
            <ListMusic size={12} />
            Manual
          </span>
          <h2>My Playlists</h2>
          <span className="track-count-pill">{manualPlaylists.playlists.length}</span>
        </div>
        {hasManualPlaylists ? (
          <p className="playlists-section-sub">
            Hand-picked, ordered playlists with custom covers and one-tap offline downloads.
          </p>
        ) : null}
      </div>

      {!hasManualPlaylists ? (
        <button
          type="button"
          className="playlists-compact-create-row"
          disabled={!isOnline}
          onClick={onOpenCreateManual}
        >
          <span className="playlists-compact-create-icon" aria-hidden="true">
            <Plus size={16} />
          </span>
          <span className="playlists-compact-create-text">
            <strong>No manual playlists yet</strong>
            <span>Create one in your own order, or save any Vibe or Queue.</span>
          </span>
        </button>
      ) : (
        <div className="manual-playlist-grid">
          {manualPlaylists.playlists.map((playlist) => {
            const bundle = getBundleForPlaylist(playlist.id);
            const isDownloadingThis =
              activeDownload !== null &&
              activeDownload.bundleId === getBundleIdForPlaylist(playlist.id);
            const durationLabel = formatShortDuration(playlist.totalDurationSeconds);

            return (
              <article key={playlist.id} className="manual-playlist-card">
                <button
                  type="button"
                  className="manual-playlist-card-main"
                  onClick={() => {
                    smartPlaylists.selectPlaylist(null);
                    manualPlaylists.selectPlaylist(playlist.id);
                  }}
                >
                  <div className="manual-playlist-cover-wrap">
                    <PlaylistCover
                      name={playlist.name}
                      coverStyle={playlist.coverStyle}
                      coverPreset={playlist.coverPreset}
                      coverImageHash={playlist.coverImageHash}
                      mosaicArtworkHashes={playlist.mosaicArtworkHashes}
                      variant="card"
                    />
                    <span className="manual-playlist-cover-badge">
                      <ListMusic size={11} />
                      Manual
                    </span>
                  </div>

                  <div className="manual-playlist-card-body">
                    <h3 className="manual-playlist-card-title" title={playlist.name}>
                      {playlist.name}
                    </h3>
                    {playlist.description ? (
                      <p className="manual-playlist-card-desc">{playlist.description}</p>
                    ) : null}
                    <div className="sp-card-meta">
                      <span>
                        {playlist.trackCount} {playlist.trackCount === 1 ? "track" : "tracks"}
                      </span>
                      {durationLabel ? <span>{durationLabel}</span> : null}
                      {bundle && bundle.status === "ready" ? (
                        <span className="offline-pill offline-pill--ready">
                          <CheckCircle2 size={12} />
                          Offline · {formatFileSize(bundle.totalBytes)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>

                <div className="sp-card-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={!isOnline || playlist.trackCount === 0 || activeDownload !== null}
                    onClick={() => void onDownloadManualPlaylistOffline(playlist, "mobile-compact")}
                  >
                    <CloudDownload size={13} />
                    <span>
                      {isDownloadingThis
                        ? `Caching ${activeDownload.completedTracks}/${activeDownload.totalTracks}…`
                        : bundle?.status === "ready"
                          ? "Re-sync Offline"
                          : "Download Offline"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={`Edit ${playlist.name}`}
                    aria-label={`Edit ${playlist.name}`}
                    disabled={!isOnline}
                    onClick={() => onOpenEditManual(playlist)}
                  >
                    <Pencil size={14} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  ) : null;

  const smartSection = showSmart ? (
    <section className="playlists-section" aria-label="Vibes and Smart Playlists">
      <VibesStrip
        vibes={vibes.vibes}
        getBundleForVibe={getBundleForVibe}
        onSelectVibe={(vibeId) => {
          manualPlaylists.selectPlaylist(null);
          smartPlaylists.selectPlaylist(null);
          vibes.selectVibe(vibeId);
        }}
      />

      <div className="playlists-section-header">
        <div className="playlists-section-title">
          <span className="playlist-kind-badge playlist-kind-badge--smart">
            <Sparkles size={12} />
            Smart
          </span>
          <h2>Smart Playlists</h2>
          <span className="track-count-pill">{smartPlaylists.smartPlaylists.length}</span>
        </div>
        <p className="playlists-section-sub">
          Dynamic rule-driven playlists that stay up to date automatically as your library grows.
        </p>
      </div>

      {smartPlaylists.smartPlaylists.length === 0 ? (
        <div className="playlists-empty-card">
          <Sparkles size={24} className="sp-accent-icon" />
          <div>
            <p className="empty-title">No Smart Playlists yet</p>
            <p className="empty-subtitle">
              Combine Preference, Genre, Tag, Artist, Album, Play Count, and Date Added rules to
              slice your library dynamically.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            disabled={!isOnline}
            onClick={() => {
              manualPlaylists.selectPlaylist(null);
              smartPlaylists.openCreate();
            }}
          >
            <Plus size={15} />
            <span>Create Smart Playlist</span>
          </button>
        </div>
      ) : (
        <div className="sp-card-grid">
          {smartPlaylists.smartPlaylists.map((playlist) => {
            const bundle = getBundleForSmartPlaylist(playlist.id);
            const isDownloadingThis =
              activeDownload !== null &&
              activeDownload.bundleId === getBundleIdForSmartPlaylist(playlist.id);

            return (
              <article key={playlist.id} className="sp-card">
                <button
                  type="button"
                  className="sp-card-main"
                  onClick={() => {
                    manualPlaylists.selectPlaylist(null);
                    smartPlaylists.selectPlaylist(playlist.id);
                  }}
                >
                  <div className="sp-card-title-row">
                    <span className="playlist-kind-badge playlist-kind-badge--smart">
                      <Sparkles size={11} />
                      Smart
                    </span>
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
                    onClick={() => void onDownloadSmartPlaylistOffline(playlist, "mobile-compact")}
                  >
                    <CloudDownload size={13} />
                    <span>
                      {isDownloadingThis
                        ? `Caching ${activeDownload.completedTracks}/${activeDownload.totalTracks}…`
                        : bundle?.status === "ready"
                          ? "Re-sync Offline"
                          : "Download Offline"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={`Edit ${playlist.name}`}
                    aria-label={`Edit ${playlist.name}`}
                    disabled={!isOnline}
                    onClick={() => {
                      manualPlaylists.selectPlaylist(null);
                      smartPlaylists.selectPlaylist(playlist.id);
                      smartPlaylists.openEdit(playlist);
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
    </section>
  ) : null;

  return (
    <div className="panel-scroll playlists-overview">
      <div className="playlists-toolbar">
        <div className="segmented-control" role="tablist" aria-label="Filter playlists">
          <button
            type="button"
            role="tab"
            aria-selected={segment === "all"}
            className={`segmented-tab ${segment === "all" ? "segmented-tab--active" : ""}`}
            onClick={() => setSegment("all")}
          >
            All
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={segment === "manual"}
            className={`segmented-tab ${segment === "manual" ? "segmented-tab--active" : ""}`}
            onClick={() => setSegment("manual")}
          >
            My Playlists ({manualPlaylists.playlists.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={segment === "smart"}
            className={`segmented-tab ${segment === "smart" ? "segmented-tab--active" : ""}`}
            onClick={() => setSegment("smart")}
          >
            Vibes &amp; Smart ({vibes.vibes.length + smartPlaylists.smartPlaylists.length})
          </button>
        </div>

        <div className="playlists-toolbar-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={!isOnline}
            onClick={onOpenCreateManual}
          >
            <Plus size={15} />
            <span>New Playlist</span>
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!isOnline}
            onClick={() => {
              manualPlaylists.selectPlaylist(null);
              smartPlaylists.openCreate();
            }}
          >
            <Sparkles size={14} />
            <span>New Smart Playlist</span>
          </button>
        </div>
      </div>

      {placeSmartFirst ? (
        <>
          {smartSection}
          {manualSection}
        </>
      ) : (
        <>
          {manualSection}
          {smartSection}
        </>
      )}
    </div>
  );
}
