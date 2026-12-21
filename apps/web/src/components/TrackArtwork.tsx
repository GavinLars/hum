import { useState } from "react";
import { getCanonicalArtworkCacheKey } from "../offline/sw-constants";

export type TrackArtworkVariant = "row" | "bar" | "mini" | "sheet" | "card" | "hero" | "artist";

export interface TrackArtworkProps {
  readonly artworkHash: string | null;
  readonly title: string;
  readonly variant: TrackArtworkVariant;
  readonly isPlaying?: boolean | undefined;
}

const VARIANT_DIMENSIONS: Record<TrackArtworkVariant, number> = {
  row: 40,
  bar: 44,
  mini: 40,
  sheet: 360,
  card: 240,
  hero: 220,
  artist: 160,
};

export function TrackArtwork({
  artworkHash,
  title,
  variant,
  isPlaying = false,
}: TrackArtworkProps): React.JSX.Element {
  const [failedHash, setFailedHash] = useState<string | null>(null);
  const [loadedHash, setLoadedHash] = useState<string | null>(null);
  const showImage = artworkHash !== null && failedHash !== artworkHash;
  const isLoadingImage = showImage && loadedHash !== artworkHash;
  const dimension = VARIANT_DIMENSIONS[variant];
  const isSheet = variant === "sheet" || variant === "hero";

  return (
    <div
      className={`track-artwork track-artwork--${variant}${isPlaying ? " track-artwork--playing" : ""}${isLoadingImage ? " track-artwork--loading" : ""}`}
      aria-hidden={isSheet ? undefined : true}
    >
      {showImage ? (
        <img
          src={getCanonicalArtworkCacheKey(artworkHash)}
          alt={isSheet ? `Album artwork for ${title}` : ""}
          width={dimension}
          height={dimension}
          loading={isSheet ? "eager" : "lazy"}
          decoding="async"
          className={`track-artwork-img${isLoadingImage ? " track-artwork-img--loading" : ""}`}
          onLoad={() => {
            setLoadedHash(artworkHash);
          }}
          onError={() => {
            setFailedHash(artworkHash);
          }}
        />
      ) : (
        <div className="track-artwork-fallback" aria-hidden="true">
          <svg
            viewBox="0 0 64 64"
            className="track-artwork-vinyl"
            fill="none"
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
          >
            <circle
              cx="32"
              cy="32"
              r="26"
              stroke="currentColor"
              strokeOpacity="0.18"
              strokeWidth="1.5"
            />
            <circle
              cx="32"
              cy="32"
              r="19"
              stroke="currentColor"
              strokeOpacity="0.14"
              strokeWidth="1.2"
            />
            <circle
              cx="32"
              cy="32"
              r="11"
              stroke="currentColor"
              strokeOpacity="0.32"
              strokeWidth="1.5"
            />
          </svg>
          <span className="track-artwork-monogram">{isSheet ? "hum" : "h"}</span>
        </div>
      )}
    </div>
  );
}
