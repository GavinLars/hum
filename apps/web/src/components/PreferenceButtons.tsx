import type { Preference } from "@hum/domain";
import { Heart, ThumbsDown } from "lucide-react";
import type { MouseEvent } from "react";

export interface PreferenceButtonsProps {
  readonly preference: Preference;
  readonly onChange: (next: Preference) => void;
  readonly size?: "sm" | "md" | undefined;
  readonly trackTitle?: string | undefined;
  readonly showDislike?: boolean | undefined;
}

export function PreferenceButtons({
  preference,
  onChange,
  size = "sm",
  trackTitle,
  showDislike = true,
}: PreferenceButtonsProps): React.JSX.Element {
  const iconSize = size === "md" ? 18 : 15;
  const labelSuffix = trackTitle ? ` for ${trackTitle}` : "";

  const handleLikeClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    onChange(preference === "liked" ? "neutral" : "liked");
  };

  const handleDislikeClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    onChange(preference === "disliked" ? "neutral" : "disliked");
  };

  return (
    <div className={`pref-group pref-group--${size}`}>
      <button
        type="button"
        className={`icon-btn pref-btn ${preference === "liked" ? "pref-btn--liked" : ""}`}
        onClick={handleLikeClick}
        aria-label={`Like${labelSuffix}`}
        aria-pressed={preference === "liked"}
        title={preference === "liked" ? "Clear liked preference" : "Mark as liked"}
      >
        <Heart size={iconSize} fill={preference === "liked" ? "currentColor" : "none"} />
      </button>
      {showDislike ? (
        <button
          type="button"
          className={`icon-btn pref-btn ${preference === "disliked" ? "pref-btn--disliked" : ""}`}
          onClick={handleDislikeClick}
          aria-label={`Dislike${labelSuffix}`}
          aria-pressed={preference === "disliked"}
          title={preference === "disliked" ? "Clear disliked preference" : "Mark as disliked"}
        >
          <ThumbsDown size={iconSize} fill={preference === "disliked" ? "currentColor" : "none"} />
        </button>
      ) : null}
    </div>
  );
}
