import type {
  AlbumSummary,
  ArtistSummary,
  PlaybackContextSource,
  PlaylistSummary,
  SearchTopResult,
  SmartPlaylist,
  Track,
  Vibe,
} from "@hum/domain";
import {
  Clock,
  Disc3,
  ListEnd,
  ListMusic,
  ListPlus,
  Play,
  Search,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { useUniversalSearch } from "../hooks/use-universal-search";
import { ContentRatingBadge } from "./ContentRatingBadge";
import { PlaylistCover } from "./PlaylistCover";
import { TrackArtwork } from "./TrackArtwork";
import { VibeIconGlyph } from "./VibeIconGlyph";
import { formatDuration } from "./format";

export interface UniversalSearchModalProps {
  readonly open: boolean;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onOpenAlbum: (album: AlbumSummary) => void;
  readonly onOpenArtist: (artist: ArtistSummary) => void;
  readonly onOpenPlaylist: (playlist: PlaylistSummary) => void;
  readonly onOpenSmartPlaylist: (playlist: SmartPlaylist) => void;
  readonly onOpenVibe: (vibe: Vibe) => void;
}

function getTopResultKindLabel(top: SearchTopResult): string {
  switch (top.kind) {
    case "track":
      return "Track";
    case "album":
      return "Album";
    case "artist":
      return "Artist";
    case "playlist":
      return "Playlist";
    case "smartPlaylist":
      return "Smart Playlist";
    case "vibe":
      return "Vibe";
  }
}

export function UniversalSearchModal({
  open,
  isAuthenticated,
  isOnline,
  onClose,
  onPlayTrack,
  onPlayTrackNext,
  onEnqueueTrack,
  onOpenAlbum,
  onOpenArtist,
  onOpenPlaylist,
  onOpenSmartPlaylist,
  onOpenVibe,
}: UniversalSearchModalProps): React.JSX.Element | null {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEscapeLayer(open, onClose);
  useFocusTrap(dialogRef, open);

  const search = useUniversalSearch({
    open,
    isAuthenticated,
    isOnline,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const rafId = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const trimmedQuery = search.query.trim();
  const result = search.result;
  const hasAnyResults =
    result !== null &&
    (result.topResult !== null ||
      result.tracks.length > 0 ||
      result.albums.length > 0 ||
      result.artists.length > 0 ||
      result.playlists.length > 0 ||
      result.smartPlaylists.length > 0 ||
      result.vibes.length > 0);

  const commitRecent = (): void => {
    if (trimmedQuery.length > 0) {
      search.recordRecentSearch(trimmedQuery);
    }
  };

  const searchContextSource: PlaybackContextSource = {
    kind: "search",
    label: trimmedQuery.length > 0 ? `Search: “${trimmedQuery}”` : "Search Results",
  };

  const handleTrackPlay = (track: Track, contextTracks: readonly Track[]): void => {
    commitRecent();
    onPlayTrack(track, contextTracks, searchContextSource);
    onClose();
  };

  const handleTrackPlayNext = (track: Track): void => {
    commitRecent();
    onPlayTrackNext(track);
  };

  const handleTrackEnqueue = (track: Track): void => {
    commitRecent();
    onEnqueueTrack(track);
  };

  const handleTopResultPrimaryAction = (top: SearchTopResult): void => {
    commitRecent();
    switch (top.kind) {
      case "track":
        onPlayTrack(top.track, result?.tracks ?? [top.track], searchContextSource);
        break;
      case "album":
        onOpenAlbum(top.album);
        break;
      case "artist":
        onOpenArtist(top.artist);
        break;
      case "playlist":
        onOpenPlaylist(top.playlist);
        break;
      case "smartPlaylist":
        onOpenSmartPlaylist(top.smartPlaylist);
        break;
      case "vibe":
        onOpenVibe(top.vibe);
        break;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop universal-search-backdrop">
      <button
        type="button"
        className="modal-backdrop-btn"
        aria-label="Close Universal Search"
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        className="universal-search-dialog"
        aria-modal="true"
        aria-label="Universal Search"
      >
        <div className="universal-search-header">
          <div className="universal-search-input-wrap">
            <Search size={18} className="universal-search-icon" aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              className="universal-search-input"
              placeholder="Search Tracks, Albums, Artists, Playlists, Vibes…"
              value={search.query}
              onChange={(event) => search.setQuery(event.target.value)}
              aria-label="Search entire library"
            />
            {search.query.length > 0 ? (
              <button
                type="button"
                className="icon-btn universal-search-clear-btn"
                onClick={() => {
                  search.clearQuery();
                  inputRef.current?.focus();
                }}
                aria-label="Clear search query"
              >
                <X size={16} />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="btn-secondary universal-search-close-btn"
            onClick={onClose}
            aria-label="Close Universal Search"
          >
            <X size={16} />
            <span className="universal-search-close-label">Close</span>
          </button>
        </div>

        <div className="universal-search-body">
          {trimmedQuery.length === 0 ? (
            <div className="universal-search-empty-state">
              {search.recentSearches.length > 0 ? (
                <section className="universal-search-section" aria-label="Recent Searches">
                  <div className="universal-search-section-head">
                    <h2>Recent Searches</h2>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={search.clearRecentSearches}
                    >
                      Clear Recent
                    </button>
                  </div>
                  <div className="universal-search-recents">
                    {search.recentSearches.map((recent) => (
                      <div key={recent} className="universal-search-recent-chip">
                        <button
                          type="button"
                          className="universal-search-recent-trigger"
                          onClick={() => search.setQuery(recent)}
                        >
                          <Clock size={13} />
                          <span>{recent}</span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn universal-search-recent-remove"
                          aria-label={`Remove ${recent} from recent searches`}
                          onClick={() => search.removeRecentSearch(recent)}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              <div className="universal-search-hint-box">
                <Search size={24} className="universal-search-hint-icon" />
                <p className="universal-search-hint-title">Search your entire library</p>
                <p className="universal-search-hint-sub">
                  Find Tracks, Albums, Artists, Playlists, Smart Playlists, and Vibes from any
                  screen. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> anytime.
                </p>
              </div>
            </div>
          ) : search.errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{search.errorMessage}</span>
            </div>
          ) : search.isLoading && !result ? (
            <div className="universal-search-loading">Searching library…</div>
          ) : !hasAnyResults && !search.isLoading ? (
            <div className="universal-search-hint-box">
              <p className="universal-search-hint-title">
                No matches for &ldquo;{trimmedQuery}&rdquo;
              </p>
              <p className="universal-search-hint-sub">
                Try another title, artist, album, playlist name, or vibe.
              </p>
            </div>
          ) : result ? (
            <div className="universal-search-results">
              {result.topResult
                ? (() => {
                    const topResult = result.topResult;
                    return (
                      <section className="universal-search-section" aria-label="Top Result">
                        <div className="universal-search-section-head">
                          <h2>Top Result</h2>
                        </div>
                        <div className="universal-search-top-card">
                          <button
                            type="button"
                            className="universal-search-top-main"
                            onClick={() => handleTopResultPrimaryAction(topResult)}
                          >
                            {topResult.kind === "track" ? (
                              <TrackArtwork
                                artworkHash={topResult.track.artworkHash}
                                title={topResult.track.metadata.title}
                                variant="bar"
                              />
                            ) : topResult.kind === "album" ? (
                              <TrackArtwork
                                artworkHash={topResult.album.artworkHash}
                                title={topResult.album.album}
                                variant="bar"
                              />
                            ) : topResult.kind === "artist" ? (
                              <div className="universal-search-avatar">
                                {topResult.artist.artworkHash ? (
                                  <TrackArtwork
                                    artworkHash={topResult.artist.artworkHash}
                                    title={topResult.artist.artist}
                                    variant="bar"
                                  />
                                ) : (
                                  <User size={24} />
                                )}
                              </div>
                            ) : topResult.kind === "playlist" ? (
                              <PlaylistCover
                                name={topResult.playlist.name}
                                coverStyle={topResult.playlist.coverStyle}
                                coverPreset={topResult.playlist.coverPreset}
                                coverImageHash={topResult.playlist.coverImageHash}
                                mosaicArtworkHashes={topResult.playlist.mosaicArtworkHashes}
                                variant="mini"
                              />
                            ) : topResult.kind === "vibe" ? (
                              <div
                                className={`universal-search-badge-tile universal-search-badge-tile--${topResult.vibe.coverPreset}`}
                              >
                                <VibeIconGlyph icon={topResult.vibe.icon} size={24} />
                              </div>
                            ) : (
                              <div className="universal-search-badge-tile">
                                <Sparkles size={22} />
                              </div>
                            )}

                            <div className="universal-search-top-meta">
                              <span className="universal-search-kind-pill">
                                {getTopResultKindLabel(topResult)}
                              </span>
                              <div className="universal-search-top-title track-title-with-badge">
                                <span className="track-title-text">
                                  {topResult.kind === "track"
                                    ? topResult.track.metadata.title
                                    : topResult.kind === "album"
                                      ? topResult.album.album
                                      : topResult.kind === "artist"
                                        ? topResult.artist.artist
                                        : topResult.kind === "playlist"
                                          ? topResult.playlist.name
                                          : topResult.kind === "smartPlaylist"
                                            ? topResult.smartPlaylist.name
                                            : topResult.vibe.label}
                                </span>
                                {topResult.kind === "track" ? (
                                  <ContentRatingBadge track={topResult.track} compact />
                                ) : null}
                              </div>
                              <div className="universal-search-top-sub">
                                {topResult.kind === "track"
                                  ? `${topResult.track.metadata.artist ?? "Unknown Artist"}${
                                      topResult.track.metadata.album
                                        ? ` · ${topResult.track.metadata.album}`
                                        : ""
                                    }`
                                  : topResult.kind === "album"
                                    ? `${topResult.album.artist ?? "Unknown Artist"} · ${topResult.album.trackCount} tracks`
                                    : topResult.kind === "artist"
                                      ? `${topResult.artist.albumCount} albums · ${topResult.artist.trackCount} tracks`
                                      : topResult.kind === "playlist"
                                        ? `${topResult.playlist.trackCount} tracks`
                                        : topResult.kind === "smartPlaylist"
                                          ? "Smart Playlist"
                                          : topResult.vibe.subtitle}
                              </div>
                            </div>
                          </button>

                          {topResult.kind === "track" ? (
                            <div className="universal-search-row-actions">
                              <button
                                type="button"
                                className="btn-primary btn-xs"
                                onClick={() => handleTrackPlay(topResult.track, result.tracks)}
                              >
                                <Play size={13} />
                                <span>Play</span>
                              </button>
                              <button
                                type="button"
                                className="icon-btn universal-search-action-btn"
                                title="Play Next"
                                aria-label={`Play ${topResult.track.metadata.title} next`}
                                onClick={() => handleTrackPlayNext(topResult.track)}
                              >
                                <ListEnd size={16} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn universal-search-action-btn"
                                title="Add to Queue"
                                aria-label={`Add ${topResult.track.metadata.title} to queue`}
                                onClick={() => handleTrackEnqueue(topResult.track)}
                              >
                                <ListPlus size={16} />
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </section>
                    );
                  })()
                : null}

              {result.tracks.length > 0 ? (
                <section className="universal-search-section" aria-label="Tracks">
                  <div className="universal-search-section-head">
                    <h2>Tracks</h2>
                    <span className="track-count-pill">{result.tracks.length}</span>
                  </div>
                  <div className="universal-search-list">
                    {result.tracks.map((track) => (
                      <div key={track.id} className="universal-search-row">
                        <button
                          type="button"
                          className="universal-search-row-main"
                          onClick={() => handleTrackPlay(track, result.tracks)}
                        >
                          <TrackArtwork
                            artworkHash={track.artworkHash}
                            title={track.metadata.title}
                            variant="row"
                          />
                          <div className="universal-search-row-text">
                            <span className="universal-search-row-title track-title-with-badge">
                              <span className="track-title-text">{track.metadata.title}</span>
                              <ContentRatingBadge track={track} compact />
                            </span>
                            <span className="universal-search-row-sub">
                              {track.metadata.artist ?? "Unknown Artist"}
                              {track.metadata.album ? ` · ${track.metadata.album}` : ""}
                            </span>
                          </div>
                          <span className="universal-search-row-duration">
                            {formatDuration(track.durationSeconds)}
                          </span>
                        </button>
                        <div className="universal-search-row-actions">
                          <button
                            type="button"
                            className="icon-btn universal-search-action-btn"
                            title="Play"
                            aria-label={`Play ${track.metadata.title}`}
                            onClick={() => handleTrackPlay(track, result.tracks)}
                          >
                            <Play size={15} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn universal-search-action-btn"
                            title="Play Next"
                            aria-label={`Play ${track.metadata.title} next`}
                            onClick={() => handleTrackPlayNext(track)}
                          >
                            <ListEnd size={15} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn universal-search-action-btn"
                            title="Add to Queue"
                            aria-label={`Add ${track.metadata.title} to queue`}
                            onClick={() => handleTrackEnqueue(track)}
                          >
                            <ListPlus size={15} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {result.albums.length > 0 ? (
                <section className="universal-search-section" aria-label="Albums">
                  <div className="universal-search-section-head">
                    <h2>Albums</h2>
                    <span className="track-count-pill">{result.albums.length}</span>
                  </div>
                  <div className="universal-search-grid">
                    {result.albums.map((album) => (
                      <button
                        key={`${album.album}::${album.artist ?? ""}`}
                        type="button"
                        className="universal-search-entity-card"
                        onClick={() => {
                          commitRecent();
                          onOpenAlbum(album);
                          onClose();
                        }}
                      >
                        <TrackArtwork
                          artworkHash={album.artworkHash}
                          title={album.album}
                          variant="bar"
                        />
                        <div className="universal-search-row-text">
                          <span className="universal-search-row-title">{album.album}</span>
                          <span className="universal-search-row-sub">
                            {album.artist ?? "Unknown Artist"}
                            {album.year ? ` · ${album.year}` : ""} · {album.trackCount} tracks
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {result.artists.length > 0 ? (
                <section className="universal-search-section" aria-label="Artists">
                  <div className="universal-search-section-head">
                    <h2>Artists</h2>
                    <span className="track-count-pill">{result.artists.length}</span>
                  </div>
                  <div className="universal-search-grid">
                    {result.artists.map((artist) => (
                      <button
                        key={artist.artist}
                        type="button"
                        className="universal-search-entity-card"
                        onClick={() => {
                          commitRecent();
                          onOpenArtist(artist);
                          onClose();
                        }}
                      >
                        <div className="universal-search-avatar universal-search-avatar--sm">
                          {artist.artworkHash ? (
                            <TrackArtwork
                              artworkHash={artist.artworkHash}
                              title={artist.artist}
                              variant="bar"
                            />
                          ) : (
                            <User size={18} />
                          )}
                        </div>
                        <div className="universal-search-row-text">
                          <span className="universal-search-row-title">{artist.artist}</span>
                          <span className="universal-search-row-sub">
                            {artist.albumCount} albums · {artist.trackCount} tracks
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {result.playlists.length > 0 ||
              result.smartPlaylists.length > 0 ||
              result.vibes.length > 0 ? (
                <section
                  className="universal-search-section"
                  aria-label="Playlists, Smart Playlists, and Vibes"
                >
                  <div className="universal-search-section-head">
                    <h2>Playlists &amp; Vibes</h2>
                    <span className="track-count-pill">
                      {result.playlists.length + result.smartPlaylists.length + result.vibes.length}
                    </span>
                  </div>
                  <div className="universal-search-grid">
                    {result.playlists.map((playlist) => (
                      <button
                        key={playlist.id}
                        type="button"
                        className="universal-search-entity-card"
                        onClick={() => {
                          commitRecent();
                          onOpenPlaylist(playlist);
                          onClose();
                        }}
                      >
                        <PlaylistCover
                          name={playlist.name}
                          coverStyle={playlist.coverStyle}
                          coverPreset={playlist.coverPreset}
                          coverImageHash={playlist.coverImageHash}
                          mosaicArtworkHashes={playlist.mosaicArtworkHashes}
                          variant="mini"
                        />
                        <div className="universal-search-row-text">
                          <span className="universal-search-row-title">{playlist.name}</span>
                          <span className="universal-search-row-sub">
                            <ListMusic size={11} /> Playlist · {playlist.trackCount} tracks
                          </span>
                        </div>
                      </button>
                    ))}

                    {result.smartPlaylists.map((playlist) => (
                      <button
                        key={playlist.id}
                        type="button"
                        className="universal-search-entity-card"
                        onClick={() => {
                          commitRecent();
                          onOpenSmartPlaylist(playlist);
                          onClose();
                        }}
                      >
                        <div className="universal-search-badge-tile universal-search-badge-tile--sm">
                          <Sparkles size={18} />
                        </div>
                        <div className="universal-search-row-text">
                          <span className="universal-search-row-title">{playlist.name}</span>
                          <span className="universal-search-row-sub">Smart Playlist</span>
                        </div>
                      </button>
                    ))}

                    {result.vibes.map((vibe) => (
                      <button
                        key={vibe.id}
                        type="button"
                        className="universal-search-entity-card"
                        onClick={() => {
                          commitRecent();
                          onOpenVibe(vibe);
                          onClose();
                        }}
                      >
                        <div
                          className={`universal-search-badge-tile universal-search-badge-tile--sm universal-search-badge-tile--${vibe.coverPreset}`}
                        >
                          <VibeIconGlyph icon={vibe.icon} size={18} />
                        </div>
                        <div className="universal-search-row-text">
                          <span className="universal-search-row-title">{vibe.label}</span>
                          <span className="universal-search-row-sub">
                            <Disc3 size={11} /> Vibe · {vibe.subtitle}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}
        </div>
      </dialog>
    </div>
  );
}
