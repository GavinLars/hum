import type { PlaylistCoverPreset, PlaylistCoverStyle } from "@hum/domain";
import { ListMusic } from "lucide-react";
import { useState } from "react";
import { getCanonicalArtworkCacheKey } from "../offline/sw-constants";
import { PLAYLIST_COVER_PRESETS, getPlaylistMonogram } from "./playlist-cover-presets";

export type PlaylistCoverVariant = "mini" | "card" | "hero" | "preview";

export interface PlaylistCoverProps {
  readonly name: string;
  readonly coverStyle: PlaylistCoverStyle;
  readonly coverPreset: PlaylistCoverPreset | null;
  readonly coverImageHash: string | null;
  readonly mosaicArtworkHashes: readonly string[];
  readonly customPreviewUrl?: string | null | undefined;
  readonly variant: PlaylistCoverVariant;
}

export function PlaylistCover({
  name,
  coverStyle,
  coverPreset,
  coverImageHash,
  mosaicArtworkHashes,
  customPreviewUrl = null,
  variant,
}: PlaylistCoverProps): React.JSX.Element {
  const [failedHashes, setFailedHashes] = useState<readonly string[]>([]);

  const markFailed = (hash: string): void => {
    setFailedHashes((prev) => (prev.includes(hash) ? prev : [...prev, hash]));
  };

  const monogram = getPlaylistMonogram(name);
  const showLargeGlyph = variant === "hero" || variant === "preview" || variant === "card";

  // 1. Custom uploaded image (or unsaved local preview in editor)
  if (coverStyle === "custom") {
    const customSrc =
      customPreviewUrl ??
      (coverImageHash && !failedHashes.includes(coverImageHash)
        ? getCanonicalArtworkCacheKey(coverImageHash)
        : null);
    if (customSrc) {
      return (
        <div className={`playlist-cover playlist-cover--${variant}`}>
          <img
            src={customSrc}
            alt={variant === "hero" ? `Cover for ${name}` : ""}
            loading={variant === "hero" || variant === "preview" ? "eager" : "lazy"}
            decoding="async"
            className="playlist-cover-img"
            onError={() => {
              if (!customPreviewUrl && coverImageHash) {
                markFailed(coverImageHash);
              }
            }}
          />
        </div>
      );
    }
  }

  // 2. Curated Gradient preset
  if (coverStyle === "gradient" && coverPreset !== null) {
    const presetMeta = PLAYLIST_COVER_PRESETS[coverPreset];
    return (
      <div
        className={`playlist-cover playlist-cover--${variant} playlist-cover--gradient`}
        style={{ background: presetMeta.background }}
        aria-hidden={variant === "hero" ? undefined : true}
      >
        <div className="playlist-cover-gradient-inner" style={{ color: presetMeta.accent }}>
          <ListMusic size={variant === "mini" ? 14 : showLargeGlyph ? 22 : 16} opacity={0.72} />
          <span className="playlist-cover-monogram">{monogram}</span>
        </div>
      </div>
    );
  }

  // 3. Auto Mosaic (default)
  const validMosaicHashes = mosaicArtworkHashes.filter((hash) => !failedHashes.includes(hash));

  if (validMosaicHashes.length >= 4) {
    const fourHashes = validMosaicHashes.slice(0, 4);
    return (
      <div
        className={`playlist-cover playlist-cover--${variant} playlist-cover--mosaic`}
        aria-hidden={variant === "hero" ? undefined : true}
      >
        {fourHashes.map((hash) => (
          <img
            key={hash}
            src={getCanonicalArtworkCacheKey(hash)}
            alt=""
            loading={variant === "hero" || variant === "preview" ? "eager" : "lazy"}
            decoding="async"
            className="playlist-cover-tile"
            onError={() => markFailed(hash)}
          />
        ))}
      </div>
    );
  }

  const singleHash = validMosaicHashes[0] ?? null;
  if (singleHash !== null) {
    return (
      <div className={`playlist-cover playlist-cover--${variant}`}>
        <img
          src={getCanonicalArtworkCacheKey(singleHash)}
          alt={variant === "hero" ? `Cover for ${name}` : ""}
          loading={variant === "hero" || variant === "preview" ? "eager" : "lazy"}
          decoding="async"
          className="playlist-cover-img"
          onError={() => markFailed(singleHash)}
        />
      </div>
    );
  }

  // Fallback default gradient when playlist has no tracks/artwork yet
  return (
    <div
      className={`playlist-cover playlist-cover--${variant} playlist-cover--default`}
      aria-hidden={variant === "hero" ? undefined : true}
    >
      <div className="playlist-cover-gradient-inner">
        <ListMusic size={variant === "mini" ? 14 : showLargeGlyph ? 22 : 16} opacity={0.75} />
        <span className="playlist-cover-monogram">{monogram}</span>
      </div>
    </div>
  );
}
