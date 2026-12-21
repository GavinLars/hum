import type {
  AlbumSummary,
  ArtistSummary,
  OfflineBundle,
  PlaybackContextSource,
  PlaylistSummary,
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
import type { LibraryBrowseController } from "../hooks/use-library-browse";
import {
  type AlbumBundleTarget,
  type OfflineBundleDownloadProgress,
  getBundleIdForAlbum,
} from "../offline/offline-manager";
import type { OfflineDownloadQuality } from "../offline/profile-selection";
import type { StartRadioOptions } from "../player/use-queue-autoplay";
import { BrowseDetailTrackList } from "./BrowseDetailTrackList";
import { QuickAccessHub, type QuickAccessTarget } from "./QuickAccessHub";
import { TrackArtwork } from "./TrackArtwork";
import { formatFileSize } from "./format";

export interface LibraryBrowseViewProps {
  readonly browse: LibraryBrowseController;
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
  readonly onEditMetadata: (track: Track) => void;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onStartRadio?: ((seed: RadioSeed, options?: StartRadioOptions) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly quickAccessPlaylists?: readonly PlaylistSummary[] | undefined;
  readonly getBundleForVibe?: ((vibeId: VibeId) => OfflineBundle | null) | undefined;
  readonly onQuickAccess?: ((target: QuickAccessTarget) => void) | undefined;
  readonly showQuickAccess?: boolean | undefined;
}

function formatTotalDuration(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} hr ${mins} min` : `${hours} hr`;
}

function AlbumCard({
  album,
  onSelect,
}: {
  readonly album: AlbumSummary;
  readonly onSelect: (album: AlbumSummary) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="browse-card browse-card--album"
      onClick={() => onSelect(album)}
    >
      <div className="browse-card-art">
        <TrackArtwork artworkHash={album.artworkHash} title={album.album} variant="card" />
      </div>
      <div className="browse-card-meta">
        <span className="browse-card-title" title={album.album}>
          {album.album}
        </span>
        <span className="browse-card-subtitle" title={album.artist ?? "Unknown Artist"}>
          {album.artist ?? "Unknown Artist"}
        </span>
        <span className="browse-card-footnote">
          {album.year ? `${album.year} · ` : ""}
          {album.trackCount} {album.trackCount === 1 ? "track" : "tracks"}
        </span>
      </div>
    </button>
  );
}

function ArtistCard({
  artist,
  onSelect,
}: {
  readonly artist: ArtistSummary;
  readonly onSelect: (artist: ArtistSummary) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="browse-card browse-card--artist"
      onClick={() => onSelect(artist)}
    >
      <div className="browse-card-art browse-card-art--round">
        <TrackArtwork artworkHash={artist.artworkHash} title={artist.artist} variant="artist" />
      </div>
      <div className="browse-card-meta browse-card-meta--center">
        <span className="browse-card-title" title={artist.artist}>
          {artist.artist}
        </span>
        <span className="browse-card-footnote">
          {artist.albumCount} {artist.albumCount === 1 ? "album" : "albums"} · {artist.trackCount}{" "}
          {artist.trackCount === 1 ? "track" : "tracks"}
        </span>
      </div>
    </button>
  );
}

export function LibraryBrowseView({
  browse,
  activeTrackId,
  isPlaying,
  isOnline,
  activeDownload,
  getBundleForAlbum,
  onDownloadAlbumOffline,
  onDeleteOfflineBundle,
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
  quickAccessPlaylists,
  getBundleForVibe,
  onQuickAccess,
  showQuickAccess = false,
}: LibraryBrowseViewProps): React.JSX.Element {
  // Album Detail View
  if (browse.selectedAlbum !== null) {
    const albumTarget = browse.selectedAlbum;
    const tracks = browse.detailTracks;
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
          <button type="button" className="browse-back-btn" onClick={browse.closeDetail}>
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
                    onClick={() => browse.openArtistByName(artistLabel)}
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
                {totalDuration > 0 ? <span>· {formatTotalDuration(totalDuration)}</span> : null}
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

          {browse.detailLoading && tracks.length === 0 ? (
            <div className="track-list-empty" aria-live="polite">
              <div className="pulse-orb" />
              <p>Loading album tracks…</p>
            </div>
          ) : browse.detailError ? (
            <div className="error-banner" role="alert">
              <span>{browse.detailError}</span>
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
                      className={`segmented-tab ${browse.albumDetailSort === "canonical" ? "segmented-tab--active" : ""}`}
                      aria-selected={browse.albumDetailSort === "canonical"}
                      onClick={() => browse.setAlbumDetailSort("canonical")}
                    >
                      Track Order
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className={`segmented-tab ${browse.albumDetailSort === "title" ? "segmented-tab--active" : ""}`}
                      aria-selected={browse.albumDetailSort === "title"}
                      onClick={() => browse.setAlbumDetailSort("title")}
                    >
                      A–Z
                    </button>
                  </div>
                </div>
              ) : null}
              <BrowseDetailTrackList
                tracks={tracks}
                showTrackNumbers
                showDiscHeaders={browse.albumDetailSort === "canonical"}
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
              />
            </div>
          )}
        </div>
      </section>
    );
  }

  // Artist Detail View
  if (browse.selectedArtist !== null) {
    const artistSummary = browse.selectedArtist;
    const artistContextSource: PlaybackContextSource = {
      kind: "artist",
      label: artistSummary.artist,
    };
    const tracks = browse.detailTracks;
    const albums = browse.artistAlbums;
    const heroArtwork =
      artistSummary.artworkHash ??
      albums.find((a) => a.artworkHash !== null)?.artworkHash ??
      tracks.find((t) => t.artworkHash !== null)?.artworkHash ??
      null;
    const totalDuration =
      tracks.length > 0
        ? tracks.reduce((sum, t) => sum + t.durationSeconds, 0)
        : artistSummary.totalDurationSeconds;
    const trackCount = tracks.length > 0 ? tracks.length : artistSummary.trackCount;
    const albumCount = albums.length > 0 ? albums.length : artistSummary.albumCount;

    return (
      <section className="browse-scroll" aria-label={`Artist: ${artistSummary.artist}`}>
        <div className="browse-detail">
          <button type="button" className="browse-back-btn" onClick={browse.closeDetail}>
            <ArrowLeft size={15} />
            <span>Back to Artists</span>
          </button>

          <header className="browse-hero browse-hero--artist">
            <div className="browse-hero-art browse-hero-art--round">
              <TrackArtwork artworkHash={heroArtwork} title={artistSummary.artist} variant="hero" />
            </div>
            <div className="browse-hero-info">
              <span className="browse-hero-eyebrow">Artist</span>
              <h2 className="browse-hero-title">{artistSummary.artist}</h2>
              <div className="browse-hero-meta">
                <span>
                  {albumCount} {albumCount === 1 ? "album" : "albums"}
                </span>
                <span>
                  · {trackCount} {trackCount === 1 ? "track" : "tracks"}
                </span>
                {totalDuration > 0 ? <span>· {formatTotalDuration(totalDuration)}</span> : null}
              </div>

              <div className="browse-hero-actions">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={tracks.length === 0}
                  onClick={() => onShuffleTracks(tracks, artistContextSource)}
                >
                  <Shuffle size={15} />
                  <span>Shuffle Artist</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={tracks.length === 0}
                  onClick={() => {
                    const first = tracks[0];
                    if (first) {
                      onPlayTrack(first, tracks, artistContextSource);
                    }
                  }}
                >
                  <Play size={15} fill="currentColor" />
                  <span>Play All</span>
                </button>
                {onStartRadio ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!isOnline || tracks.length === 0}
                    onClick={() =>
                      onStartRadio(
                        { kind: "artist", artist: artistSummary.artist },
                        { label: `${artistSummary.artist} Radio` },
                      )
                    }
                  >
                    <Radio size={15} />
                    <span>Start Radio</span>
                  </button>
                ) : null}
              </div>
            </div>
          </header>

          {browse.detailLoading && tracks.length === 0 && albums.length === 0 ? (
            <div className="track-list-empty" aria-live="polite">
              <div className="pulse-orb" />
              <p>Loading artist catalog…</p>
            </div>
          ) : browse.detailError ? (
            <div className="error-banner" role="alert">
              <span>{browse.detailError}</span>
            </div>
          ) : (
            <>
              {albums.length > 0 ? (
                <div className="browse-section">
                  <h3 className="browse-section-title">Albums</h3>
                  <div className="browse-albums-row">
                    {albums.map((album) => (
                      <AlbumCard
                        key={album.album}
                        album={album}
                        onSelect={(selected) => browse.openAlbum(selected, artistSummary)}
                      />
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="browse-section">
                <h3 className="browse-section-title">Tracks</h3>
                {tracks.length === 0 ? (
                  <p className="empty-subtitle">No tracks found for this artist.</p>
                ) : (
                  <BrowseDetailTrackList
                    tracks={tracks}
                    showTrackNumbers={false}
                    showAlbumColumn
                    activeTrackId={activeTrackId}
                    isPlaying={isPlaying}
                    isOnline={isOnline}
                    onPlayTrack={(track, contextTracks) =>
                      onPlayTrack(track, contextTracks, artistContextSource)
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
                  />
                )}
              </div>
            </>
          )}
        </div>
      </section>
    );
  }

  // Albums Grid View
  if (browse.mode === "albums") {
    if (browse.albumsLoading && browse.albums.length === 0) {
      return (
        <div className="track-list-empty" aria-live="polite">
          <div className="pulse-orb" />
          <p>Loading albums…</p>
        </div>
      );
    }

    if (!browse.albumsLoading && browse.albums.length === 0) {
      return (
        <div className="track-list-empty">
          <p className="empty-title">No albums match this view</p>
          <p className="empty-subtitle">
            Adjust your search filter or scan folders containing tagged albums.
          </p>
        </div>
      );
    }

    return (
      <section className="browse-scroll" aria-label="Albums">
        {showQuickAccess && onQuickAccess && getBundleForVibe ? (
          <QuickAccessHub
            playlists={quickAccessPlaylists ?? []}
            getBundleForVibe={getBundleForVibe}
            onSelectTarget={onQuickAccess}
          />
        ) : null}
        <div className="browse-grid browse-grid--albums">
          {browse.albums.map((album) => (
            <AlbumCard
              key={album.album}
              album={album}
              onSelect={(selected) => browse.openAlbum(selected)}
            />
          ))}
        </div>
        {browse.albumsHasMore ? (
          <div className="browse-load-more">
            <button
              type="button"
              className="btn-secondary"
              disabled={browse.albumsLoadingMore}
              onClick={browse.loadMoreAlbums}
            >
              {browse.albumsLoadingMore ? "Loading more albums…" : "Load more albums"}
            </button>
          </div>
        ) : null}
      </section>
    );
  }

  // Artists Grid View
  if (browse.artistsLoading && browse.artists.length === 0) {
    return (
      <div className="track-list-empty" aria-live="polite">
        <div className="pulse-orb" />
        <p>Loading artists…</p>
      </div>
    );
  }

  if (!browse.artistsLoading && browse.artists.length === 0) {
    return (
      <div className="track-list-empty">
        <p className="empty-title">No artists match this view</p>
        <p className="empty-subtitle">
          Adjust your search filter or scan folders containing tagged artists.
        </p>
      </div>
    );
  }

  return (
    <section className="browse-scroll" aria-label="Artists">
      <div className="browse-grid browse-grid--artists">
        {browse.artists.map((artist) => (
          <ArtistCard key={artist.artist} artist={artist} onSelect={browse.openArtist} />
        ))}
      </div>
      {browse.artistsHasMore ? (
        <div className="browse-load-more">
          <button
            type="button"
            className="btn-secondary"
            disabled={browse.artistsLoadingMore}
            onClick={browse.loadMoreArtists}
          >
            {browse.artistsLoadingMore ? "Loading more artists…" : "Load more artists"}
          </button>
        </div>
      ) : null}
    </section>
  );
}
