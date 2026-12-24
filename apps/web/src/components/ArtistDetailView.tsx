import {
  type AlbumSummary,
  type ArtistSummary,
  type PlaybackContextSource,
  type Preference,
  type RadioSeed,
  type Track,
  type VibeId,
  deriveEditorialAccentHex,
} from "@hum/domain";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Info,
  Play,
  Radio,
  RefreshCw,
  Shuffle,
} from "lucide-react";
import { type CSSProperties, useMemo, useState } from "react";
import { useArtistMedia } from "../hooks/use-artist-media";
import { useArtistTopTracks } from "../hooks/use-artist-top-tracks";
import type { StartRadioOptions } from "../player/use-queue-autoplay";
import { ArtistBioModal } from "./ArtistBioModal";
import { ArtistPortrait } from "./ArtistPortrait";
import { AlbumCard, formatBrowseTotalDuration } from "./BrowseCards";
import { BrowseDetailTrackList } from "./BrowseDetailTrackList";
import { TrackArtwork } from "./TrackArtwork";
import { classifyArtistRelease, splitArtistDiscography } from "./artist-discography";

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
  const [bioModalArtist, setBioModalArtist] = useState<string | null>(null);
  const [failedVideoUrl, setFailedVideoUrl] = useState<string | null>(null);
  const [failedHeroImageUrl, setFailedHeroImageUrl] = useState<string | null>(null);
  const [failedWordmarkUrl, setFailedWordmarkUrl] = useState<string | null>(null);

  const topTracksExpanded = expandedArtistName === artistSummary.artist;
  const bioModalOpen = bioModalArtist === artistSummary.artist;

  const topTracks = useArtistTopTracks({
    artistName: artistSummary.artist,
    enabled: isOnline,
    limit: 20,
  });

  const artistMedia = useArtistMedia({
    artistName: artistSummary.artist,
    enabled: isOnline,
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

  const discography = useMemo(() => splitArtistDiscography(albums), [albums]);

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

  const media = artistMedia.media;
  const accentHex = media?.accentHex ?? deriveEditorialAccentHex(artistSummary.artist);
  const heroVideoUrl = media?.hasHeroVideo ? media.heroVideoUrl : null;
  const showHeroVideo = heroVideoUrl !== null && failedVideoUrl !== heroVideoUrl;

  const heroBackdropCandidate = media?.hasHeroImage
    ? media.heroImageUrl
    : media?.hasPortrait
      ? media.portraitUrl
      : null;
  const showHeroBackdrop =
    !showHeroVideo &&
    heroBackdropCandidate !== null &&
    failedHeroImageUrl !== heroBackdropCandidate;
  const hasFullBleedMedia = showHeroVideo || showHeroBackdrop;

  const wordmarkUrl = media?.hasWordmark ? media.wordmarkUrl : null;
  const showWordmark = wordmarkUrl !== null && failedWordmarkUrl !== wordmarkUrl;

  const artistBio = media?.bio?.trim() ? media.bio.trim() : null;
  const similarArtists = media?.similarArtists ?? [];

  const heroStyle = { "--artist-accent": accentHex } as CSSProperties;

  return (
    <section className="browse-scroll" aria-label={`Artist: ${artistSummary.artist}`}>
      <div className="browse-detail artist-detail-page">
        <header
          className={`artist-editorial-hero${hasFullBleedMedia ? " artist-editorial-hero--media" : ""}`}
          style={heroStyle}
        >
          <div className="artist-editorial-hero-backdrop" aria-hidden="true">
            {showHeroVideo ? (
              <video
                className="artist-editorial-hero-video"
                src={heroVideoUrl}
                poster={media?.heroImageUrl ?? media?.portraitUrl ?? undefined}
                autoPlay
                loop
                muted
                playsInline
                onError={() => setFailedVideoUrl(heroVideoUrl)}
              />
            ) : showHeroBackdrop ? (
              <img
                className="artist-editorial-hero-image"
                src={heroBackdropCandidate}
                alt=""
                decoding="async"
                onError={() => setFailedHeroImageUrl(heroBackdropCandidate)}
              />
            ) : null}
            <div className="artist-editorial-hero-wash" />
          </div>

          <div className="artist-editorial-hero-top">
            <button
              type="button"
              className="browse-back-btn artist-editorial-back-btn"
              onClick={onCloseDetail}
            >
              <ArrowLeft size={15} />
              <span>Back to Artists</span>
            </button>
          </div>

          <div className="artist-editorial-hero-body">
            {!hasFullBleedMedia ? (
              <div className="browse-hero-art browse-hero-art--round artist-editorial-avatar">
                <ArtistPortrait
                  artistName={artistSummary.artist}
                  portraitUrl={media?.hasPortrait ? media.portraitUrl : null}
                  fallbackArtworkHash={heroArtwork}
                  isOnline={isOnline}
                />
              </div>
            ) : null}

            <div className="browse-hero-info artist-editorial-info">
              <span className="browse-hero-eyebrow">Artist</span>
              {showWordmark ? (
                <>
                  <img
                    src={wordmarkUrl}
                    alt={artistSummary.artist}
                    className="artist-editorial-wordmark"
                    onError={() => setFailedWordmarkUrl(wordmarkUrl)}
                  />
                  <h2 className="sr-only">{artistSummary.artist}</h2>
                </>
              ) : (
                <h2 className="artist-editorial-title">{artistSummary.artist}</h2>
              )}

              <div className="browse-hero-meta artist-editorial-meta">
                <span>
                  {albumCount} {albumCount === 1 ? "album" : "albums"}
                </span>
                <span>
                  · {trackCount} {trackCount === 1 ? "track" : "tracks"}
                </span>
                {totalDuration > 0 ? (
                  <span>· {formatBrowseTotalDuration(totalDuration)}</span>
                ) : null}
              </div>

              {artistBio ? <p className="artist-editorial-bio-preview">{artistBio}</p> : null}

              <div className="browse-hero-actions">
                <button
                  type="button"
                  className="btn-primary"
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
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={tracks.length === 0}
                  onClick={() => onShuffleTracks(tracks, artistContextSource)}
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
                        { kind: "artist", artist: artistSummary.artist },
                        { label: `${artistSummary.artist} Radio` },
                      )
                    }
                  >
                    <Radio size={15} />
                    <span>Start Radio</span>
                  </button>
                ) : null}
                {artistBio ? (
                  <button
                    type="button"
                    className="btn-secondary artist-editorial-info-btn"
                    onClick={() => setBioModalArtist(artistSummary.artist)}
                    aria-label={`Read biography for ${artistSummary.artist}`}
                  >
                    <Info size={15} />
                    <span>About</span>
                  </button>
                ) : null}
              </div>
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
            {discography.latestRelease !== null ? (
              <section className="browse-section" aria-label="Latest Release">
                <h3 className="browse-section-title">Latest Release</h3>
                <button
                  type="button"
                  className="artist-latest-release-card"
                  style={heroStyle}
                  onClick={() => {
                    if (discography.latestRelease) {
                      onOpenAlbum(discography.latestRelease, artistSummary);
                    }
                  }}
                >
                  <div className="artist-latest-release-art">
                    <TrackArtwork
                      artworkHash={discography.latestRelease.artworkHash}
                      title={discography.latestRelease.album}
                      variant="card"
                    />
                  </div>
                  <div className="artist-latest-release-copy">
                    <span className="artist-latest-release-eyebrow">
                      {discography.latestRelease.year !== null
                        ? `${discography.latestRelease.year} · `
                        : ""}
                      {classifyArtistRelease(discography.latestRelease)}
                    </span>
                    <span className="artist-latest-release-title">
                      {discography.latestRelease.album}
                    </span>
                    <span className="artist-latest-release-meta">
                      {discography.latestRelease.trackCount}{" "}
                      {discography.latestRelease.trackCount === 1 ? "track" : "tracks"}
                      {discography.latestRelease.totalDurationSeconds > 0
                        ? ` · ${formatBrowseTotalDuration(discography.latestRelease.totalDurationSeconds)}`
                        : ""}
                    </span>
                  </div>
                  <ChevronRight size={18} className="artist-latest-release-chevron" />
                </button>
              </section>
            ) : null}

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

            {discography.albums.length > 0 ? (
              <section className="browse-section" aria-label="Albums">
                <h3 className="browse-section-title">Albums</h3>
                <div className="browse-albums-row">
                  {discography.albums.map((album) => (
                    <AlbumCard
                      key={album.album}
                      album={album}
                      onSelect={(selected) => onOpenAlbum(selected, artistSummary)}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {discography.singlesAndEps.length > 0 ? (
              <section className="browse-section" aria-label="Singles and EPs">
                <h3 className="browse-section-title">Singles &amp; EPs</h3>
                <div className="browse-albums-row">
                  {discography.singlesAndEps.map((release) => (
                    <AlbumCard
                      key={`single-${release.album}`}
                      album={release}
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

            {similarArtists.length > 0 ? (
              <section className="browse-section" aria-label="Similar Artists">
                <h3 className="browse-section-title">Similar Artists</h3>
                <div className="similar-artists-carousel">
                  {similarArtists.map((similar) => (
                    <button
                      key={similar.artistKey}
                      type="button"
                      className="similar-artist-card"
                      disabled={!onNavigateToArtist}
                      onClick={() => onNavigateToArtist?.(similar.displayName)}
                    >
                      <div className="similar-artist-avatar">
                        <ArtistPortrait
                          artistName={similar.displayName}
                          portraitUrl={similar.hasPortrait ? similar.portraitUrl : null}
                          fallbackArtworkHash={similar.fallbackArtworkHash}
                          isOnline={isOnline}
                        />
                      </div>
                      <span className="similar-artist-name" title={similar.displayName}>
                        {similar.displayName}
                      </span>
                    </button>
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

      {artistBio ? (
        <ArtistBioModal
          open={bioModalOpen}
          artistName={artistSummary.artist}
          bio={artistBio}
          portraitUrl={media?.hasPortrait ? media.portraitUrl : null}
          fallbackArtworkHash={heroArtwork}
          onClose={() => setBioModalArtist(null)}
        />
      ) : null}
    </section>
  );
}
