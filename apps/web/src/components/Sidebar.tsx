import type { Tag } from "@hum/domain";
import { Disc3, Hash, Heart, ListMusic, LogOut, ThumbsDown, Upload } from "lucide-react";

export type NavigationSection = "library" | "liked" | "disliked" | "tags" | "queue";

export interface SidebarProps {
  readonly activeSection: NavigationSection;
  readonly selectedTag: string | null;
  readonly tags: readonly Tag[];
  readonly queueCount: number;
  readonly authEnabled: boolean;
  readonly onSelectSection: (section: NavigationSection) => void;
  readonly onSelectTag: (tagName: string | null) => void;
  readonly onTriggerUpload: () => void;
  readonly onLogout: () => void;
}

export function Sidebar({
  activeSection,
  selectedTag,
  tags,
  queueCount,
  authEnabled,
  onSelectSection,
  onSelectTag,
  onTriggerUpload,
  onLogout,
}: SidebarProps): React.JSX.Element {
  return (
    <aside className="sidebar" aria-label="Library navigation">
      <div className="sidebar-brand">
        <div className="brand-mark" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div>
          <div className="brand-name">hum</div>
          <div className="brand-sub">local audio</div>
        </div>
      </div>

      <nav className="sidebar-nav">
        <div className="sidebar-group-label">Collection</div>
        <button
          type="button"
          className={`nav-item ${activeSection === "library" && !selectedTag ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSection("library");
          }}
        >
          <Disc3 size={16} />
          <span>All Tracks</span>
        </button>

        <button
          type="button"
          className={`nav-item ${activeSection === "liked" ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSection("liked");
          }}
        >
          <Heart size={16} />
          <span>Liked</span>
        </button>

        <button
          type="button"
          className={`nav-item ${activeSection === "disliked" ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSection("disliked");
          }}
        >
          <ThumbsDown size={16} />
          <span>Disliked</span>
        </button>

        <button
          type="button"
          className={`nav-item ${activeSection === "queue" ? "nav-item--active" : ""}`}
          onClick={() => onSelectSection("queue")}
        >
          <ListMusic size={16} />
          <span>Playback Queue</span>
          {queueCount > 0 ? <span className="nav-badge">{queueCount}</span> : null}
        </button>

        <div className="sidebar-group-label sidebar-group-label--spaced">Tags</div>
        <div className="sidebar-tags">
          {tags.length === 0 ? (
            <div className="sidebar-empty-tags">No tags yet</div>
          ) : (
            tags.map((tag) => {
              const isSelected = selectedTag === tag.name;
              return (
                <button
                  key={tag.id}
                  type="button"
                  className={`nav-item nav-item--tag ${isSelected ? "nav-item--active" : ""}`}
                  onClick={() => {
                    if (isSelected) {
                      onSelectTag(null);
                      onSelectSection("library");
                    } else {
                      onSelectTag(tag.name);
                      onSelectSection("tags");
                    }
                  }}
                >
                  <Hash size={14} />
                  <span>{tag.name}</span>
                </button>
              );
            })
          )}
        </div>
      </nav>

      <div className="sidebar-footer">
        <button type="button" className="btn-upload" onClick={onTriggerUpload}>
          <Upload size={15} />
          <span>Upload Audio</span>
        </button>
        {authEnabled ? (
          <button type="button" className="nav-item nav-item--subtle" onClick={onLogout}>
            <LogOut size={15} />
            <span>Lock Session</span>
          </button>
        ) : null}
      </div>
    </aside>
  );
}
