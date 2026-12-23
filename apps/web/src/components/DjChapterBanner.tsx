import { Loader2, Radio, Shuffle } from "lucide-react";
import type { DjSessionController } from "../player/use-dj-session";

export interface DjChapterBannerProps {
  readonly dj: DjSessionController;
  readonly isOnline: boolean;
  readonly variant?: "queue" | "now-playing" | undefined;
}

/**
 * Live `hum` DJ chapter banner displaying the active `DjSet` headline & subtitle
 * along with a 1-tap "Switch Vibe / Next Set" pivot action.
 */
export function DjChapterBanner({
  dj,
  isOnline,
  variant = "queue",
}: DjChapterBannerProps): React.JSX.Element | null {
  if (!dj.active || !dj.currentSet) {
    return null;
  }

  const { currentSet, isPivoting, isLoadingNextSet } = dj;

  return (
    <section
      className={`dj-chapter-banner dj-chapter-banner--${variant}`}
      aria-label={`hum DJ chapter: ${currentSet.headline}`}
    >
      <div className="dj-chapter-banner-info">
        <div className="dj-chapter-banner-eyebrow">
          <Radio size={13} aria-hidden="true" />
          <span>hum DJ</span>
          {isLoadingNextSet ? (
            <span className="dj-chapter-banner-prefetch">Queueing next set…</span>
          ) : null}
        </div>
        <div className="dj-chapter-banner-headline">{currentSet.headline}</div>
        <div className="dj-chapter-banner-subtitle">{currentSet.subtitle}</div>
      </div>

      <button
        type="button"
        className="dj-pivot-btn"
        disabled={!isOnline || isPivoting}
        onClick={() => void dj.pivotSet()}
        aria-label="Switch Vibe or start Next Set"
      >
        {isPivoting ? <Loader2 size={14} className="spin" /> : <Shuffle size={14} />}
        <span>{isPivoting ? "Switching…" : "Switch Vibe / Next Set"}</span>
      </button>
    </section>
  );
}
