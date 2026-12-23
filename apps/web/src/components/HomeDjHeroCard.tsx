import { Loader2, Pause, Play, Radio, Shuffle, Sparkles } from "lucide-react";
import type { AudioPlayerController } from "../player/use-audio-player";

export interface HomeDjHeroCardProps {
  readonly player: AudioPlayerController;
  readonly isOnline: boolean;
}

/**
 * Prominent one-tap "Start DJ" hero card rendered on Home (Desktop + Mobile).
 * Transitions into a live On-Air chapter card with quick Play/Pause & Switch Vibe controls
 * while a `DjSession` is active.
 */
export function HomeDjHeroCard({ player, isOnline }: HomeDjHeroCardProps): React.JSX.Element {
  const { dj, isPlaying } = player;
  const isLive = dj.active && dj.currentSet !== null;

  return (
    <section
      className={`home-dj-card ${isLive ? "home-dj-card--live" : ""}`}
      aria-label="hum DJ personal radio"
    >
      <div className="home-dj-card-emblem" aria-hidden="true">
        <Radio size={26} />
      </div>

      <div className="home-dj-card-body">
        <div className="home-dj-card-eyebrow">
          <Sparkles size={12} aria-hidden="true" />
          <span>{isLive ? "hum DJ · On Air" : "hum DJ"}</span>
        </div>

        <h2 className="home-dj-card-title">
          {isLive && dj.currentSet ? dj.currentSet.headline : "Your Personal Radio"}
        </h2>

        <p className="home-dj-card-subtitle">
          {isLive && dj.currentSet
            ? dj.currentSet.subtitle
            : isOnline
              ? "Adaptive chapters sequenced to flow with your listening habits and time of day."
              : "Reconnect to your library to start a personalized hum DJ session."}
        </p>
      </div>

      <div className="home-dj-card-actions">
        {isLive ? (
          <>
            <button
              type="button"
              className="btn-primary home-dj-primary-btn"
              onClick={player.togglePlayPause}
              aria-label={isPlaying ? "Pause hum DJ" : "Resume hum DJ"}
            >
              {isPlaying ? (
                <Pause size={16} fill="currentColor" />
              ) : (
                <Play size={16} fill="currentColor" />
              )}
              <span>{isPlaying ? "Pause" : "Resume"}</span>
            </button>
            <button
              type="button"
              className="btn-secondary home-dj-pivot-btn"
              disabled={!isOnline || dj.isPivoting}
              onClick={() => void dj.pivotSet()}
              aria-label="Switch Vibe or start Next Set"
            >
              {dj.isPivoting ? <Loader2 size={15} className="spin" /> : <Shuffle size={15} />}
              <span>{dj.isPivoting ? "Switching…" : "Switch Vibe"}</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn-primary home-dj-primary-btn"
            disabled={!isOnline || dj.isStarting}
            onClick={() => void dj.startDj()}
          >
            {dj.isStarting ? (
              <Loader2 size={16} className="spin" />
            ) : (
              <Play size={16} fill="currentColor" />
            )}
            <span>{dj.isStarting ? "Tuning in…" : "Start DJ"}</span>
          </button>
        )}
      </div>
    </section>
  );
}
