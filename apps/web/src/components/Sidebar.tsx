import type { PlaylistSummary, SmartPlaylist, Tag } from "@hum/domain";
import {
  BarChart3,
  CloudDownload,
  Disc3,
  FolderOpen,
  Hash,
  Heart,
  ListMusic,
  LogOut,
  Plus,
  Sparkles,
  ThumbsDown,
  Upload,
  WifiOff,
} from "lucide-react";

export type NavigationSection =
  | "library"
  | "recap"
  | "liked"
  | "disliked"
  | "tags"
  | "smart-playlists"
  | "library-roots"
  | "offline"
  | "queue";

export interface SidebarProps {
  readonly activeSection: NavigationSection;
  readonly selectedTag: string | null;
  readonly selectedPlaylistId: string | null;
  readonly selectedSmartPlaylistId: string | null;
  readonly tags: readonly Tag[];
  readonly playlists: readonly PlaylistSummary[];
  readonly smartPlaylists: readonly SmartPlaylist[];
  readonly libraryRootCount: number;
  readonly queueCount: number;
  readonly offlineBundleCount: number;
  readonly pendingPreferenceCount: number;
  readonly isOnline: boolean;
  readonly authEnabled: boolean;
  readonly onSelectSection: (section: NavigationSection) => void;
  readonly onSelectTag: (tagName: string | null) => void;
  readonly onSelectPlaylist: (playlistId: string | null) => void;
  readonly onSelectSmartPlaylist: (playlistId: string | null) => void;
  readonly onCreatePlaylist: () => void;
  readonly onCreateSmartPlaylist: () => void;
  readonly onTriggerUpload: () => void;
  readonly onLogout: () => void;
}

export function Sidebar({
  activeSection,
  selectedTag,
  selectedPlaylistId,
  selectedSmartPlaylistId,
  tags,
  playlists,
  smartPlaylists,
  libraryRootCount,
  queueCount,
  offlineBundleCount,
  pendingPreferenceCount,
  isOnline,
  authEnabled,
  onSelectSection,
  onSelectTag,
  onSelectPlaylist,
  onSelectSmartPlaylist,
  onCreatePlaylist,
  onCreateSmartPlaylist,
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
          <div className="brand-sub">{isOnline ? "local audio" : "offline mode"}</div>
        </div>
        {!isOnline ? (
          <span className="sidebar-offline-chip" title="Offline Mode">
            <WifiOff size={12} />
          </span>
        ) : null}
      </div>

      <nav className="sidebar-nav">
        <div className="sidebar-group-label">Collection</div>
        <button
          type="button"
          className={`nav-item ${activeSection === "library" && !selectedTag ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSmartPlaylist(null);
            onSelectSection("library");
          }}
        >
          <Disc3 size={16} />
          <span>All Tracks</span>
        </button>

        <button
          type="button"
          className={`nav-item ${activeSection === "recap" ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSmartPlaylist(null);
            onSelectSection("recap");
          }}
        >
          <BarChart3 size={16} />
          <span>Recap</span>
        </button>

        <button
          type="button"
          className={`nav-item ${activeSection === "liked" ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSmartPlaylist(null);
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
            onSelectSmartPlaylist(null);
            onSelectSection("disliked");
          }}
        >
          <ThumbsDown size={16} />
          <span>Disliked</span>
        </button>

        <button
          type="button"
          className={`nav-item ${activeSection === "library-roots" ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSmartPlaylist(null);
            onSelectSection("library-roots");
          }}
        >
          <FolderOpen size={16} />
          <span>Library Folders</span>
          {libraryRootCount > 0 ? <span className="nav-badge">{libraryRootCount}</span> : null}
        </button>

        <button
          type="button"
          className={`nav-item ${activeSection === "offline" ? "nav-item--active" : ""}`}
          onClick={() => {
            onSelectTag(null);
            onSelectSmartPlaylist(null);
            onSelectSection("offline");
          }}
        >
          <CloudDownload size={16} />
          <span>Offline Bundles</span>
          {offlineBundleCount > 0 || pendingPreferenceCount > 0 ? (
            <span className="nav-badge">
              {offlineBundleCount}
              {pendingPreferenceCount > 0 ? ` · ${pendingPreferenceCount}↑` : ""}
            </span>
          ) : null}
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

        <div className="sidebar-group-header sidebar-group-label--spaced">
          <button
            type="button"
            className="sidebar-group-link"
            onClick={() => {
              onSelectTag(null);
              onSelectPlaylist(null);
              onSelectSmartPlaylist(null);
              onSelectSection("smart-playlists");
            }}
          >
            My Playlists
          </button>
          <button
            type="button"
            className="icon-btn sidebar-add-btn"
            title="New Playlist"
            aria-label="New Playlist"
            disabled={!isOnline}
            onClick={onCreatePlaylist}
          >
            <Plus size={14} />
          </button>
        </div>

        <div className="sidebar-tags">
          {playlists.length === 0 ? (
            <button
              type="button"
              className="nav-item nav-item--tag nav-item--subtle"
              disabled={!isOnline}
              onClick={onCreatePlaylist}
            >
              <ListMusic size={13} />
              <span>Create Playlist</span>
            </button>
          ) : (
            playlists.map((playlist) => {
              const isSelected =
                activeSection === "smart-playlists" && selectedPlaylistId === playlist.id;
              return (
                <button
                  key={playlist.id}
                  type="button"
                  className={`nav-item nav-item--tag ${isSelected ? "nav-item--active" : ""}`}
                  onClick={() => {
                    onSelectTag(null);
                    onSelectSmartPlaylist(null);
                    onSelectPlaylist(playlist.id);
                    onSelectSection("smart-playlists");
                  }}
                >
                  <ListMusic size={13} />
                  <span className="nav-item-label">{playlist.name}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="sidebar-group-header sidebar-group-label--spaced">
          <button
            type="button"
            className="sidebar-group-link"
            onClick={() => {
              onSelectTag(null);
              onSelectPlaylist(null);
              onSelectSmartPlaylist(null);
              onSelectSection("smart-playlists");
            }}
          >
            Smart Playlists
          </button>
          <button
            type="button"
            className="icon-btn sidebar-add-btn"
            title="New Smart Playlist"
            aria-label="New Smart Playlist"
            disabled={!isOnline}
            onClick={onCreateSmartPlaylist}
          >
            <Plus size={14} />
          </button>
        </div>

        <div className="sidebar-tags">
          {smartPlaylists.length === 0 ? (
            <button
              type="button"
              className="nav-item nav-item--tag nav-item--subtle"
              disabled={!isOnline}
              onClick={onCreateSmartPlaylist}
            >
              <Sparkles size={13} />
              <span>Create Smart Playlist</span>
            </button>
          ) : (
            smartPlaylists.map((playlist) => {
              const isSelected =
                activeSection === "smart-playlists" && selectedSmartPlaylistId === playlist.id;
              return (
                <button
                  key={playlist.id}
                  type="button"
                  className={`nav-item nav-item--tag ${isSelected ? "nav-item--active" : ""}`}
                  onClick={() => {
                    onSelectTag(null);
                    onSelectPlaylist(null);
                    onSelectSmartPlaylist(playlist.id);
                    onSelectSection("smart-playlists");
                  }}
                >
                  <Sparkles size={13} />
                  <span className="nav-item-label">{playlist.name}</span>
                </button>
              );
            })
          )}
        </div>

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
                    onSelectSmartPlaylist(null);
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
        <button type="button" className="btn-upload" disabled={!isOnline} onClick={onTriggerUpload}>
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
