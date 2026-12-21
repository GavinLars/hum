import type {
  OfflineBundle,
  PlaybackContextSource,
  PlaylistSummary,
  Preference,
  RadioSeed,
  Track,
  VibeId,
} from "@hum/domain";
import type { LibraryBrowseController } from "../hooks/use-library-browse";
import type { AlbumBundleTarget, OfflineBundleDownloadProgress } from "../offline/offline-manager";
import type { OfflineDownloadQuality } from "../offline/profile-selection";
import type { StartRadioOptions } from "../player/use-queue-autoplay";
import { AlbumDetailView } from "./AlbumDetailView";
import { ArtistDetailView } from "./ArtistDetailView";
import { AlbumCard, ArtistCard } from "./BrowseCards";
import { QuickAccessHub, type QuickAccessTarget } from "./QuickAccessHub";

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
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
  readonly quickAccessPlaylists?: readonly PlaylistSummary[] | undefined;
  readonly getBundleForVibe?: ((vibeId: VibeId) => OfflineBundle | null) | undefined;
  readonly onQuickAccess?: ((target: QuickAccessTarget) => void) | undefined;
  readonly showQuickAccess?: boolean | undefined;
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
  onNavigateToArtist,
  onNavigateToAlbum,
  quickAccessPlaylists,
  getBundleForVibe,
  onQuickAccess,
  showQuickAccess = false,
}: LibraryBrowseViewProps): React.JSX.Element {
  // Album Detail View
  if (browse.selectedAlbum !== null) {
    return (
      <AlbumDetailView
        albumTarget={browse.selectedAlbum}
        tracks={browse.detailTracks}
        detailLoading={browse.detailLoading}
        detailError={browse.detailError}
        albumDetailSort={browse.albumDetailSort}
        activeTrackId={activeTrackId}
        isPlaying={isPlaying}
        isOnline={isOnline}
        activeDownload={activeDownload}
        getBundleForAlbum={getBundleForAlbum}
        onDownloadAlbumOffline={onDownloadAlbumOffline}
        onDeleteOfflineBundle={onDeleteOfflineBundle}
        onCloseDetail={browse.closeDetail}
        onSetAlbumDetailSort={browse.setAlbumDetailSort}
        onOpenArtistByName={onNavigateToArtist ?? browse.openArtistByName}
        onNavigateToAlbum={onNavigateToAlbum}
        onPlayTrack={onPlayTrack}
        onShuffleTracks={onShuffleTracks}
        onTogglePlayPause={onTogglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={onPlayTrackNext}
        onEnqueueTrack={onEnqueueTrack}
        onStartRadio={onStartRadio}
        onAddToPlaylist={onAddToPlaylist}
      />
    );
  }

  // Artist Detail View
  if (browse.selectedArtist !== null) {
    return (
      <ArtistDetailView
        artistSummary={browse.selectedArtist}
        tracks={browse.detailTracks}
        albums={browse.artistAlbums}
        detailLoading={browse.detailLoading}
        detailError={browse.detailError}
        activeTrackId={activeTrackId}
        isPlaying={isPlaying}
        isOnline={isOnline}
        onCloseDetail={browse.closeDetail}
        onOpenAlbum={browse.openAlbum}
        onNavigateToArtist={onNavigateToArtist ?? browse.openArtistByName}
        onNavigateToAlbum={onNavigateToAlbum ?? browse.openAlbumByKey}
        onPlayTrack={onPlayTrack}
        onShuffleTracks={onShuffleTracks}
        onTogglePlayPause={onTogglePlayPause}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        onEditMetadata={onEditMetadata}
        onPlayTrackNext={onPlayTrackNext}
        onEnqueueTrack={onEnqueueTrack}
        onStartRadio={onStartRadio}
        onAddToPlaylist={onAddToPlaylist}
      />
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
