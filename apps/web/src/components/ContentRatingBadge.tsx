import { type Track, isTrackCleanSwappedInFamilyMode, isTrackExplicit } from "@hum/domain";
import { useFamilyModeActive } from "../hooks/use-family-mode";

export interface ContentRatingBadgeProps {
  readonly track: Pick<Track, "contentRating" | "cleanVariantKind">;
  readonly compact?: boolean | undefined;
}

/**
 * Renders a crisp `E` badge beside explicit Tracks, plus a subtle `Clean` indicator
 * when a CleanVariant is actively substituted in FamilyMode.
 */
export function ContentRatingBadge({
  track,
  compact = false,
}: ContentRatingBadgeProps): React.JSX.Element | null {
  const familyMode = useFamilyModeActive();

  if (!isTrackExplicit(track)) {
    return null;
  }

  const isSwappedClean = isTrackCleanSwappedInFamilyMode(track, familyMode);

  if (isSwappedClean) {
    return (
      <span
        className={`content-rating-clean-badge ${compact ? "content-rating-clean-badge--compact" : ""}`}
        title="Playing clean version in Family Mode"
        aria-label="Clean version active"
      >
        Clean
      </span>
    );
  }

  return (
    <span
      className={`content-rating-explicit-badge ${compact ? "content-rating-explicit-badge--compact" : ""}`}
      title="Explicit"
      aria-label="Explicit"
    >
      E
    </span>
  );
}
