import type {
  AlbumSummary,
  ArtistSummary,
  PlaybackContextSource,
  Preference,
  RadioSeed,
  Track,
  VibeId,
} from "@hum/domain";
import { ArrowLeft, ChevronDown, ChevronUp, Play, Radio, RefreshCw, Shuffle } from "lucide-react";
import { useMemo, useState } from "react";
import { useArtistTopTracks } from "../hooks/use-artist-top-tracks";
import type { StartRadioOptions } from "../player/use-queue-autoplay";
import { AlbumCard, formatBrowseTotalDuration } from "./BrowseCards";
import { BrowseDetailTrackList } from "./BrowseDetailTrackList";
import { TrackArtwork } from "./TrackArtwork";

const TOP_TRACKS_COLLAPSED_COUNT = 5;

export interface ArtistDetailViewProps {
  readonly artistSummary: ArtistSummary;
  readonly tracks: readonly Track[];
  readonly albums: readonly AlbumSummary[];
  readonly detailLoading: boolean;
  readonly detailError: string | null;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly isOnline: boolean;
  readonly onCloseDetail: () => void;
  readonly onOpenAlbum: (album: AlbumSummary, returnToArtist: ArtistSummary) => void;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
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

export function ArtistDetailView({
  artistSummary,
  tracks,
  albums,
  detailLoading,
  detailError,
  activeTrackId,
  isPlaying,
  isOnline,
  onCloseDetail,
  onOpenAlbum,
  onNavigateToArtist,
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
}: ArtistDetailViewProps): React.JSX.Element {
  const [expandedArtistName, setExpandedArtistName] = useState<string | null>(null);
  const topTracksExpanded = expandedArtistName === artistSummary.artist;

  const topTracks = useArtistTopTracks({
    artistName: artistSummary.artist,
    enabled: isOnline,
    limit: 20,
  });

  // Keep Top Tracks synchronized with any preference/metadata updates applied to `tracks`.
  const tracksById = useMemo(() => {
    const map = new Map<string, Track>();
    for (const track of tracks) {
      map.set(track.id, track);
    }
    return map;
  }, [tracks]);

  const resolvedTopTracks = useMemo<readonly Track[]>(
    () => topTracks.items.map((item) => tracksById.get(item.track.id) ?? item.track),
    [topTracks.items, tracksById],
  );

  const visibleTopTracks = useMemo(
    () =>
      topTracksExpanded
        ? resolvedTopTracks
        : resolvedTopTracks.slice(0, TOP_TRACKS_COLLAPSED_COUNT),
    [resolvedTopTracks, topTracksExpanded],
  );

  const artistContextSource: PlaybackContextSource = {
    kind: "artist",
    label: artistSummary.artist,
  };
  const topTracksContextSource: PlaybackContextSource = {
    kind: "artist",
    label: `${artistSummary.artist} · Top Tracks`,
  };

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

  const canExpandTopTracks = resolvedTopTracks.length > TOP_TRACKS_COLLAPSED_COUNT;
  const topTracksOriginLabel =
    topTracks.origin === "deezer" || topTracks.origin === "listenbrainz"
      ? "Popular"
      : topTracks.origin === "library_fallback"
        ? "Most Played"
        : null;

  const primaryPlayTracks = resolvedTopTracks.length > 0 ? resolvedTopTracks : tracks;
  const primaryPlayContext =
    resolvedTopTracks.length > 0 ? topTracksContextSource : artistContextSource;

  return (
    <section className="browse-scroll" aria-label={`Artist: ${artistSummary.artist}`}>
      <div className="browse-detail">
        <button type="button" className="browse-back-btn" onClick={onCloseDetail}>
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
              {totalDuration > 0 ? <span>· {formatBrowseTotalDuration(totalDuration)}</span> : null}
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
                disabled={primaryPlayTracks.length === 0}
                onClick={() => {
                  const first = primaryPlayTracks[0];
                  if (first) {
                    onPlayTrack(first, primaryPlayTracks, primaryPlayContext);
                  }
                }}
              >
                <Play size={15} fill="currentColor" />
                <span>{resolvedTopTracks.length > 0 ? "Play Top Tracks" : "Play All"}</span>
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

        {detailLoading && tracks.length === 0 && albums.length === 0 ? (
          <div className="track-list-empty" aria-live="polite">
            <div className="pulse-orb" />
            <p>Loading artist catalog…</p>
          </div>
        ) : detailError ? (
          <div className="error-banner" role="alert">
            <span>{detailError}</span>
          </div>
        ) : (
          <>
            {topTracks.isLoading && resolvedTopTracks.length === 0 ? (
              <section className="browse-section" aria-label="Top Tracks">
                <div className="browse-section-bar">
                  <h3 className="browse-section-title">Top Tracks</h3>
                </div>
                <div className="artist-top-tracks-skeleton" aria-busy="true">
                  <div className="artist-top-tracks-skeleton-row" />
                  <div className="artist-top-tracks-skeleton-row" />
                  <div className="artist-top-tracks-skeleton-row" />
                </div>
              </section>
            ) : resolvedTopTracks.length > 0 ? (
              <section className="browse-section" aria-label="Top Tracks">
                <div className="browse-section-bar">
                  <div className="artist-top-tracks-heading">
                    <h3 className="browse-section-title">Top Tracks</h3>
                    {topTracksOriginLabel ? (
                      <span className="artist-top-tracks-badge">{topTracksOriginLabel}</span>
                    ) : null}
                  </div>
                  <div className="artist-top-tracks-controls">
                    {isOnline ? (
                      <button
                        type="button"
                        className="icon-btn artist-top-tracks-refresh"
                        title="Refresh Top Tracks ranking"
                        aria-label="Refresh Top Tracks ranking"
                        disabled={topTracks.isRefreshing}
                        onClick={topTracks.refresh}
                      >
                        <RefreshCw size={14} className={topTracks.isRefreshing ? "spin" : ""} />
                      </button>
                    ) : null}
                    {canExpandTopTracks ? (
                      <button
                        type="button"
                        className="btn-ghost btn-xs artist-top-tracks-toggle"
                        aria-expanded={topTracksExpanded}
                        onClick={() =>
                          setExpandedArtistName((prev) =>
                            prev === artistSummary.artist ? null : artistSummary.artist,
                          )
                        }
                      >
                        {topTracksExpanded ? (
                          <>
                            <span>Show Less</span>
                            <ChevronUp size={14} />
                          </>
                        ) : (
                          <>
                            <span>See All ({resolvedTopTracks.length})</span>
                            <ChevronDown size={14} />
                          </>
                        )}
                      </button>
                    ) : null}
                  </div>
                </div>

                <BrowseDetailTrackList
                  tracks={visibleTopTracks}
                  showTrackNumbers
                  useSequentialRank
                  alwaysShowArtwork
                  showAlbumColumn
                  activeTrackId={activeTrackId}
                  isPlaying={isPlaying}
                  isOnline={isOnline}
                  onPlayTrack={(track) =>
                    onPlayTrack(track, resolvedTopTracks, topTracksContextSource)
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
                  onNavigateToArtist={onNavigateToArtist}
                  onNavigateToAlbum={onNavigateToAlbum}
                />
              </section>
            ) : null}

            {albums.length > 0 ? (
              <section className="browse-section" aria-label="Albums">
                <h3 className="browse-section-title">Discography</h3>
                <div className="browse-albums-row">
                  {albums.map((album) => (
                    <AlbumCard
                      key={album.album}
                      album={album}
                      onSelect={(selected) => onOpenAlbum(selected, artistSummary)}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {topTracks.appearsOn.length > 0 ? (
              <section className="browse-section" aria-label="Appears On">
                <h3 className="browse-section-title">Appears On</h3>
                <div className="browse-albums-row">
                  {topTracks.appearsOn.map((album) => (
                    <AlbumCard
                      key={`appears-${album.album}`}
                      album={album}
                      onSelect={(selected) => onOpenAlbum(selected, artistSummary)}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            <section className="browse-section" aria-label="All Tracks">
              <h3 className="browse-section-title">All Tracks</h3>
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
                  onNavigateToArtist={onNavigateToArtist}
                  onNavigateToAlbum={onNavigateToAlbum}
                />
              )}
            </section>
          </>
        )}
      </div>
    </section>
  );
}
