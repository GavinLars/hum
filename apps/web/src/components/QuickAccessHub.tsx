import { BUILT_IN_VIBES, type OfflineBundle, type PlaylistSummary, type VibeId } from "@hum/domain";
import { CheckCircle2, Heart, ListMusic } from "lucide-react";
import { VibeIconGlyph } from "./VibeIconGlyph";
import { PLAYLIST_COVER_PRESETS } from "./playlist-cover-presets";

const FEATURED_VIBE_IDS: readonly VibeId[] = ["car", "flight", "late-night", "gym"];

export type QuickAccessTarget =
  | { readonly kind: "liked" }
  | { readonly kind: "vibe"; readonly vibeId: VibeId }
  | { readonly kind: "playlist"; readonly playlistId: string };

export interface QuickAccessHubProps {
  readonly playlists: readonly PlaylistSummary[];
  readonly getBundleForVibe: (vibeId: VibeId) => OfflineBundle | null;
  readonly onSelectTarget: (target: QuickAccessTarget) => void;
}

/**
 * Compact 2-col (mobile) / 3-col (desktop) Quick-Access Hub surfaced at the top
 * of the Library Albums view in the Hybrid UI direction.
 */
export function QuickAccessHub({
  playlists,
  getBundleForVibe,
  onSelectTarget,
}: QuickAccessHubProps): React.JSX.Element {
  const featuredVibes = FEATURED_VIBE_IDS.map((id) =>
    BUILT_IN_VIBES.find((vibe) => vibe.id === id),
  ).filter((vibe): vibe is (typeof BUILT_IN_VIBES)[number] => vibe !== undefined);

  const topPlaylist = playlists[0] ?? null;
  const fallbackVibe = BUILT_IN_VIBES.find((vibe) => vibe.id === "focus");

  return (
    <section className="quick-access-hub" aria-label="Quick access">
      <div className="quick-access-grid">
        <button
          type="button"
          className="quick-access-tile"
          onClick={() => onSelectTarget({ kind: "liked" })}
        >
          <span className="quick-access-art quick-access-art--liked" aria-hidden="true">
            <Heart size={18} />
          </span>
          <span className="quick-access-meta">
            <span className="quick-access-title">Liked Tracks</span>
            <span className="quick-access-sub">Collection</span>
          </span>
        </button>

        {featuredVibes.map((vibe) => {
          const preset = PLAYLIST_COVER_PRESETS[vibe.coverPreset];
          const isOfflineReady = getBundleForVibe(vibe.id)?.status === "ready";
          return (
            <button
              key={vibe.id}
              type="button"
              className="quick-access-tile"
              onClick={() => onSelectTarget({ kind: "vibe", vibeId: vibe.id })}
            >
              <span
                className="quick-access-art"
                style={{ background: preset.background, color: preset.accent }}
                aria-hidden="true"
              >
                <VibeIconGlyph icon={vibe.icon} size={18} />
              </span>
              <span className="quick-access-meta">
                <span className="quick-access-title">{vibe.label}</span>
                <span className="quick-access-sub">
                  {isOfflineReady ? (
                    <span className="quick-access-offline">
                      <CheckCircle2 size={11} />
                      Offline Vibe
                    </span>
                  ) : (
                    `#${vibe.tagName} Vibe`
                  )}
                </span>
              </span>
            </button>
          );
        })}

        {topPlaylist ? (
          <button
            type="button"
            className="quick-access-tile"
            onClick={() => onSelectTarget({ kind: "playlist", playlistId: topPlaylist.id })}
          >
            <span
              className="quick-access-art"
              style={{
                background: PLAYLIST_COVER_PRESETS[topPlaylist.coverPreset ?? "violet"].background,
                color: PLAYLIST_COVER_PRESETS[topPlaylist.coverPreset ?? "violet"].accent,
              }}
              aria-hidden="true"
            >
              <ListMusic size={18} />
            </span>
            <span className="quick-access-meta">
              <span className="quick-access-title">{topPlaylist.name}</span>
              <span className="quick-access-sub">
                {topPlaylist.trackCount} {topPlaylist.trackCount === 1 ? "Track" : "Tracks"}
              </span>
            </span>
          </button>
        ) : fallbackVibe ? (
          <button
            type="button"
            className="quick-access-tile"
            onClick={() => onSelectTarget({ kind: "vibe", vibeId: fallbackVibe.id })}
          >
            <span
              className="quick-access-art"
              style={{
                background: PLAYLIST_COVER_PRESETS[fallbackVibe.coverPreset].background,
                color: PLAYLIST_COVER_PRESETS[fallbackVibe.coverPreset].accent,
              }}
              aria-hidden="true"
            >
              <VibeIconGlyph icon={fallbackVibe.icon} size={18} />
            </span>
            <span className="quick-access-meta">
              <span className="quick-access-title">{fallbackVibe.label}</span>
              <span className="quick-access-sub">#{fallbackVibe.tagName} Vibe</span>
            </span>
          </button>
        ) : null}
      </div>
    </section>
  );
}
