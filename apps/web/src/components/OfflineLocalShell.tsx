import type { Preference, Track } from "@hum/domain";
import { WifiOff } from "lucide-react";
import type { EqualizerController } from "../hooks/use-equalizer";
import type { OfflineBundlesController } from "../offline/use-offline-bundles";
import type { AudioPlayerController } from "../player/use-audio-player";
import { OfflineBundlesView } from "./OfflineBundlesView";
import { PlaybackChrome } from "./PlaybackChrome";
import { QueuePanel } from "./QueuePanel";
import type { NavigationSection } from "./Sidebar";

export interface OfflineLocalShellProps {
  readonly activeSection: NavigationSection;
  readonly offline: OfflineBundlesController;
  readonly player: AudioPlayerController;
  readonly eq: EqualizerController;
  readonly mobileSheetExpanded: boolean;
  readonly desktopLyricsOpen: boolean;
  readonly eqOpen: boolean;
  readonly onMobileSheetExpandedChange: (expanded: boolean) => void;
  readonly onDesktopLyricsOpenChange: (open: boolean) => void;
  readonly onEqOpenChange: (open: boolean) => void;
  readonly onSelectSection: (section: NavigationSection) => void;
  readonly onReconnect: () => void;
  readonly onPreferenceChange: (track: Track, nextPreference: Preference) => void;
}

/**
 * Cold-start offline shell shown when the server is unreachable and the user explicitly
 * chooses to play downloaded OfflineBundles locally without server authentication.
 */
export function OfflineLocalShell({
  activeSection,
  offline,
  player,
  eq,
  mobileSheetExpanded,
  desktopLyricsOpen,
  eqOpen,
  onMobileSheetExpandedChange,
  onDesktopLyricsOpenChange,
  onEqOpenChange,
  onSelectSection,
  onReconnect,
  onPreferenceChange,
}: OfflineLocalShellProps): React.JSX.Element {
  return (
    <div
      className={`app-shell ${player.isPlaying ? "app-shell--playing" : ""} ${player.currentTrack ? "app-shell--has-track" : ""}`}
    >
      <div className="ambient-backdrop" aria-hidden="true" />
      <main className="main-content">
        <header className="top-bar">
          <div className="top-bar-heading">
            <h1>{activeSection === "queue" ? "Playback Queue" : "Offline Bundles"}</h1>
          </div>
          <div className="top-bar-controls">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => onSelectSection(activeSection === "queue" ? "offline" : "queue")}
            >
              {activeSection === "queue"
                ? "Back to Offline Bundles"
                : `Queue (${player.queueMetrics.upNextCount})`}
            </button>
            <button type="button" className="btn-primary" onClick={onReconnect}>
              Reconnect
            </button>
          </div>
        </header>

        <output className="offline-status-banner">
          <WifiOff size={14} />
          <span>
            Local Offline Mode — playing downloaded Offline Bundles without server authentication.
            {offline.pendingPreferences.length > 0
              ? ` ${offline.pendingPreferences.length} preference ${
                  offline.pendingPreferences.length === 1 ? "change" : "changes"
                } queued for sync.`
              : ""}
          </span>
        </output>

        {activeSection === "queue" ? (
          <QueuePanel player={player} />
        ) : (
          <OfflineBundlesView
            offline={offline}
            smartPlaylists={[]}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            onPlayTrack={(track, contextTracks, contextSource) =>
              player.playTrackFromList(track, contextTracks, contextSource)
            }
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={onPreferenceChange}
            onSelectTag={() => undefined}
            onEditMetadata={() => undefined}
            onPlayTrackNext={player.playTrackNext}
            onEnqueueTrack={player.enqueueTrack}
          />
        )}
      </main>

      <PlaybackChrome
        player={player}
        eq={eq}
        isOnline={false}
        isAuthenticated={false}
        mobileSheetExpanded={mobileSheetExpanded}
        desktopLyricsOpen={desktopLyricsOpen}
        eqOpen={eqOpen}
        getCachedLyrics={offline.getCachedLyrics}
        onMobileSheetExpandedChange={onMobileSheetExpandedChange}
        onToggleDesktopLyrics={() => onDesktopLyricsOpenChange(!desktopLyricsOpen)}
        onCloseDesktopLyrics={() => onDesktopLyricsOpenChange(false)}
        onToggleEq={() => onEqOpenChange(!eqOpen)}
        onOpenEq={() => onEqOpenChange(true)}
        onCloseEq={() => onEqOpenChange(false)}
        onPreferenceChange={onPreferenceChange}
        onEditMetadata={() => undefined}
        onOpenQueue={() => onSelectSection("queue")}
      />
    </div>
  );
}
