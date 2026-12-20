import type { OfflineBundle, Vibe, VibeId } from "@hum/domain";
import { CheckCircle2, Sparkles } from "lucide-react";
import { VibeIconGlyph } from "./VibeIconGlyph";
import { PLAYLIST_COVER_PRESETS } from "./playlist-cover-presets";

export interface VibesStripProps {
  readonly vibes: readonly Vibe[];
  readonly getBundleForVibe: (vibeId: VibeId) => OfflineBundle | null;
  readonly onSelectVibe: (vibeId: VibeId) => void;
}

/**
 * Curated 7-Vibe strip rendered inside the Smart Playlists section.
 */
export function VibesStrip({
  vibes,
  getBundleForVibe,
  onSelectVibe,
}: VibesStripProps): React.JSX.Element {
  return (
    <div className="vibes-subsection" aria-label="Vibes">
      <div className="vibes-subsection-header">
        <div className="vibes-subsection-title-row">
          <Sparkles size={14} className="sp-accent-icon" aria-hidden="true" />
          <h3>Vibes</h3>
          <span className="track-count-pill">{vibes.length}</span>
        </div>
        <p className="vibes-subsection-sub">
          Ready-to-play moods backed by multi-vibe tags and smart fallback rules.
        </p>
      </div>

      <ul className="vibes-card-strip" aria-label="Built-in Vibes">
        {vibes.map((vibe) => {
          const preset = PLAYLIST_COVER_PRESETS[vibe.coverPreset];
          const bundle = getBundleForVibe(vibe.id);
          const isOfflineReady = bundle?.status === "ready";

          return (
            <li key={vibe.id} className="vibes-card-item">
              <button
                type="button"
                className="vibe-card"
                style={{ background: preset.background }}
                onClick={() => onSelectVibe(vibe.id)}
                aria-label={`Open ${vibe.label} Vibe`}
              >
                <div className="vibe-card-top">
                  <span className="vibe-card-icon" style={{ color: preset.accent }}>
                    <VibeIconGlyph icon={vibe.icon} size={18} />
                  </span>
                  {isOfflineReady ? (
                    <span className="vibe-card-offline-badge" title="Available offline">
                      <CheckCircle2 size={11} />
                      Offline
                    </span>
                  ) : (
                    <span className="vibe-card-tag-pill">#{vibe.tagName}</span>
                  )}
                </div>

                <div className="vibe-card-body">
                  <span className="vibe-card-label">{vibe.label}</span>
                  <span className="vibe-card-subtitle">{vibe.subtitle}</span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
