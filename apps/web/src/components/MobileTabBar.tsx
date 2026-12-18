import { BarChart3, CloudDownload, Disc3, Sparkles } from "lucide-react";
import type { NavigationSection } from "./Sidebar";

export interface MobileTabBarProps {
  readonly activeSection: NavigationSection;
  readonly offlineBundleCount: number;
  readonly isOnline: boolean;
  readonly onSelectSection: (section: NavigationSection) => void;
  readonly onClearTag: () => void;
}

export function MobileTabBar({
  activeSection,
  offlineBundleCount,
  isOnline,
  onSelectSection,
  onClearTag,
}: MobileTabBarProps): React.JSX.Element {
  return (
    <nav className="mobile-tab-bar" aria-label="Mobile navigation">
      <button
        type="button"
        className={`mobile-tab ${activeSection === "library" || activeSection === "liked" || activeSection === "disliked" || activeSection === "tags" ? "mobile-tab--active" : ""}`}
        onClick={() => {
          onClearTag();
          onSelectSection("library");
        }}
      >
        <Disc3 size={20} />
        <span>Library</span>
      </button>

      <button
        type="button"
        className={`mobile-tab ${activeSection === "smart-playlists" ? "mobile-tab--active" : ""}`}
        onClick={() => {
          onClearTag();
          onSelectSection("smart-playlists");
        }}
      >
        <Sparkles size={20} />
        <span>Playlists</span>
      </button>

      <button
        type="button"
        className={`mobile-tab ${activeSection === "offline" ? "mobile-tab--active" : ""}`}
        onClick={() => {
          onClearTag();
          onSelectSection("offline");
        }}
      >
        <span className="mobile-tab-icon-wrap">
          <CloudDownload size={20} />
          {!isOnline || offlineBundleCount > 0 ? <span className="mobile-tab-dot" /> : null}
        </span>
        <span>Offline</span>
      </button>

      <button
        type="button"
        className={`mobile-tab ${activeSection === "recap" ? "mobile-tab--active" : ""}`}
        onClick={() => {
          onClearTag();
          onSelectSection("recap");
        }}
      >
        <BarChart3 size={20} />
        <span>Recap</span>
      </button>
    </nav>
  );
}
