import { Disc3, Hash, Heart, ListMusic } from "lucide-react";
import type { NavigationSection } from "./Sidebar";

export interface MobileTabBarProps {
  readonly activeSection: NavigationSection;
  readonly queueCount: number;
  readonly onSelectSection: (section: NavigationSection) => void;
  readonly onClearTag: () => void;
}

export function MobileTabBar({
  activeSection,
  queueCount,
  onSelectSection,
  onClearTag,
}: MobileTabBarProps): React.JSX.Element {
  return (
    <nav className="mobile-tab-bar" aria-label="Mobile navigation">
      <button
        type="button"
        className={`mobile-tab ${activeSection === "library" ? "mobile-tab--active" : ""}`}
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
        className={`mobile-tab ${activeSection === "liked" ? "mobile-tab--active" : ""}`}
        onClick={() => {
          onClearTag();
          onSelectSection("liked");
        }}
      >
        <Heart size={20} />
        <span>Liked</span>
      </button>

      <button
        type="button"
        className={`mobile-tab ${activeSection === "tags" ? "mobile-tab--active" : ""}`}
        onClick={() => onSelectSection("tags")}
      >
        <Hash size={20} />
        <span>Tags</span>
      </button>

      <button
        type="button"
        className={`mobile-tab ${activeSection === "queue" ? "mobile-tab--active" : ""}`}
        onClick={() => onSelectSection("queue")}
      >
        <span className="mobile-tab-icon-wrap">
          <ListMusic size={20} />
          {queueCount > 0 ? <span className="mobile-tab-dot" /> : null}
        </span>
        <span>Queue</span>
      </button>
    </nav>
  );
}
