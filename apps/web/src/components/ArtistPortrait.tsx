import { buildArtistMediaAssetUrl } from "@hum/domain";
import { useState } from "react";
import { TrackArtwork } from "./TrackArtwork";

export interface ArtistPortraitProps {
  readonly artistName: string;
  readonly portraitUrl?: string | null | undefined;
  readonly fallbackArtworkHash: string | null;
  readonly tryServerPortrait?: boolean | undefined;
  readonly isOnline?: boolean | undefined;
  readonly className?: string | undefined;
}

export function ArtistPortrait({
  artistName,
  portraitUrl,
  fallbackArtworkHash,
  tryServerPortrait = false,
  isOnline = true,
  className,
}: ArtistPortraitProps): React.JSX.Element {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  const candidateSrc =
    portraitUrl ??
    (tryServerPortrait && isOnline && artistName.trim().length > 0
      ? buildArtistMediaAssetUrl(artistName, "portrait")
      : null);

  const showPortrait = candidateSrc !== null && failedSrc !== candidateSrc;
  const isLoaded = showPortrait && loadedSrc === candidateSrc;

  return (
    <div className={`artist-portrait${className ? ` ${className}` : ""}`}>
      {!isLoaded ? (
        <TrackArtwork artworkHash={fallbackArtworkHash} title={artistName} variant="artist" />
      ) : null}
      {showPortrait ? (
        <img
          src={candidateSrc}
          alt=""
          loading="lazy"
          decoding="async"
          className={`artist-portrait-img${isLoaded ? " artist-portrait-img--loaded" : ""}`}
          onLoad={() => {
            setLoadedSrc(candidateSrc);
          }}
          onError={() => {
            setFailedSrc(candidateSrc);
          }}
        />
      ) : null}
    </div>
  );
}
