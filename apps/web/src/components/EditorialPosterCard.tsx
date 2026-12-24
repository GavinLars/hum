import type { EditorialCollectionPaletteKey, VibeId } from "@hum/domain";
import { CheckCircle2, Loader2, Play } from "lucide-react";
import type { ReactNode } from "react";

export type EditorialPosterPaletteClass = EditorialCollectionPaletteKey | `vibe-${VibeId}`;

export interface EditorialPosterCardProps {
  readonly title: string;
  readonly subtitle: string;
  readonly artistNames: readonly string[];
  readonly paletteClass: EditorialPosterPaletteClass;
  readonly variant: "made-for-you" | "quick-vibe";
  readonly leadingIcon?: ReactNode | undefined;
  readonly offlineReady?: boolean | undefined;
  readonly isBusy: boolean;
  readonly disabled: boolean;
  readonly onOpen: () => void;
  readonly onPlay: () => void;
}

export function formatEditorialArtistRoster(
  artistNames: readonly string[],
  fallbackSubtitle: string,
): string {
  const cleaned = artistNames.map((name) => name.trim()).filter((name) => name.length > 0);
  if (cleaned.length < 2) {
    return fallbackSubtitle;
  }
  return `${cleaned.slice(0, 4).join(", ")}, and more`;
}

function splitEditorialDisplayTitle(title: string): readonly string[] {
  const trimmed = title.trim();
  const words = trimmed.split(/\s+/);
  if (words.length === 2 && words[0] && words[1]) {
    return [words[0], words[1]];
  }
  return [trimmed];
}

export function EditorialPosterCard({
  title,
  subtitle,
  artistNames,
  paletteClass,
  variant,
  leadingIcon,
  offlineReady = false,
  isBusy,
  disabled,
  onOpen,
  onPlay,
}: EditorialPosterCardProps): React.JSX.Element {
  const roster = formatEditorialArtistRoster(artistNames, subtitle);
  const titleLines = splitEditorialDisplayTitle(title);

  return (
    <article
      className={`editorial-poster-card editorial-poster-card--${variant} editorial-mesh--${paletteClass}`}
    >
      <div className="editorial-poster-mesh" aria-hidden="true" />
      <div className="editorial-poster-silk" aria-hidden="true" />
      <div className="editorial-poster-vignette" aria-hidden="true" />

      <button
        type="button"
        className="editorial-poster-surface"
        onClick={onOpen}
        aria-label={`Open ${title}. ${roster}`}
      >
        <div className="editorial-poster-top">
          <div className="editorial-poster-top-left">
            {leadingIcon ? (
              <span className="editorial-poster-badge-icon" aria-hidden="true">
                {leadingIcon}
              </span>
            ) : null}
            {offlineReady ? (
              <span className="editorial-poster-offline-pill">
                <CheckCircle2 size={11} aria-hidden="true" />
                <span>Offline</span>
              </span>
            ) : null}
          </div>

          <span className="editorial-poster-brand" aria-hidden="true">
            <svg
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <rect x="1.5" y="6" width="2" height="4" rx="1" fill="currentColor" />
              <rect x="5" y="3" width="2" height="10" rx="1" fill="currentColor" />
              <rect x="8.5" y="1.5" width="2" height="13" rx="1" fill="currentColor" />
              <rect x="12" y="4.5" width="2" height="7" rx="1" fill="currentColor" />
            </svg>
            <span>hum</span>
          </span>
        </div>

        <div className="editorial-poster-title-wrap">
          <span className="editorial-poster-title">
            {titleLines.map((line) => (
              <span key={line} className="editorial-poster-title-line">
                {line}
              </span>
            ))}
          </span>
        </div>

        <div className="editorial-poster-bottom">
          <span className="editorial-poster-roster">{roster}</span>
        </div>
      </button>

      <button
        type="button"
        className="editorial-poster-play-btn"
        disabled={disabled || isBusy}
        onClick={onPlay}
        aria-label={`Play ${title}`}
        title={`Play ${title}`}
      >
        {isBusy ? (
          <Loader2 size={16} className="editorial-poster-spinner" aria-hidden="true" />
        ) : (
          <Play size={16} fill="currentColor" aria-hidden="true" />
        )}
      </button>
    </article>
  );
}
