import type { AlbumSummary, ArtistSummary } from "@hum/domain";
import { ArtistPortrait } from "./ArtistPortrait";
import { TrackArtwork } from "./TrackArtwork";

export function formatBrowseTotalDuration(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} hr ${mins} min` : `${hours} hr`;
}

export function AlbumCard({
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

export function ArtistCard({
  artist,
  isOnline = true,
  onSelect,
}: {
  readonly artist: ArtistSummary;
  readonly isOnline?: boolean | undefined;
  readonly onSelect: (artist: ArtistSummary) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="browse-card browse-card--artist"
      onClick={() => onSelect(artist)}
    >
      <div className="browse-card-art browse-card-art--round">
        <ArtistPortrait
          artistName={artist.artist}
          fallbackArtworkHash={artist.artworkHash}
          tryServerPortrait
          isOnline={isOnline}
        />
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
