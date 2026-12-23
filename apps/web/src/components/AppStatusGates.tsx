import type { Preference, Track } from "@hum/domain";
import type { AuthBootstrapController } from "../hooks/use-auth-bootstrap";
import type { EqualizerController } from "../hooks/use-equalizer";
import type { OfflineBundlesController } from "../offline/use-offline-bundles";
import type { AudioPlayerController } from "../player/use-audio-player";
import { AuthGate } from "./AuthGate";
import { OfflineLocalShell } from "./OfflineLocalShell";
import type { NavigationSection } from "./Sidebar";

export interface AppStatusGatesProps {
  readonly auth: AuthBootstrapController;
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
  readonly onPreferenceChange: (track: Track, preference: Preference) => void;
}

/**
 * Renders early-exit boot, connection-error, offline-local, or authentication gates.
 * Returns `null` when the main authenticated online shell should render.
 */
export function renderAppStatusGate(props: AppStatusGatesProps): React.JSX.Element | null {
  const { auth, offline } = props;
  const { authState } = auth;

  if (authState.status === "loading") {
    return (
      <div className="boot-screen">
        <div className="pulse-orb" />
      </div>
    );
  }

  if (
    authState.status === "offline-local" ||
    (authState.status === "error" && !offline.isOnline && offline.bundles.length > 0)
  ) {
    return (
      <OfflineLocalShell
        activeSection={props.activeSection}
        offline={offline}
        player={props.player}
        eq={props.eq}
        mobileSheetExpanded={props.mobileSheetExpanded}
        desktopLyricsOpen={props.desktopLyricsOpen}
        eqOpen={props.eqOpen}
        onMobileSheetExpandedChange={props.onMobileSheetExpandedChange}
        onDesktopLyricsOpenChange={props.onDesktopLyricsOpenChange}
        onEqOpenChange={props.onEqOpenChange}
        onSelectSection={props.onSelectSection}
        onReconnect={auth.retry}
        onPreferenceChange={props.onPreferenceChange}
      />
    );
  }

  if (authState.status === "error") {
    return (
      <div className="boot-screen" role="alert">
        <p className="empty-title">Unable to connect to hum</p>
        <p className="empty-subtitle">{authState.message}</p>
        <div className="sp-detail-actions">
          <button type="button" className="btn-primary" onClick={auth.retry}>
            Retry
          </button>
          {offline.bundles.length > 0 ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                props.onSelectSection("offline");
                auth.enterOfflineLocalMode();
              }}
            >
              Open Offline Bundles ({offline.bundles.length})
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (authState.status === "needs_admin_setup" || authState.status === "unauthenticated") {
    return (
      <AuthGate
        mode={authState.status}
        onSetupAdmin={auth.setupAdmin}
        onLogin={auth.login}
        onRegister={auth.register}
      />
    );
  }

  return null;
}
