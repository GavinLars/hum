import type { AuthUser, PlaylistSummary, SmartPlaylist, Tag } from "@hum/domain";
import {
  BarChart3,
  CloudDownload,
  Disc3,
  Hash,
  Heart,
  Home,
  ListMusic,
  LogOut,
  Plus,
  Search,
  Settings,
  Sparkles,
  ThumbsDown,
  Upload,
  WifiOff,
} from "lucide-react";

import { ProfileAvatar } from "./ProfileAvatar";

export type NavigationSection =
  | "home"
  | "library"
  | "recap"
  | "liked"
  | "disliked"
  | "tags"
  | "smart-playlists"
  | "settings"
  | "offline"
  | "queue";

export type ActiveSidebarItem =
  | {
      readonly kind: "section";
      readonly section: Exclude<NavigationSection, "tags" | "smart-playlists">;
    }
  | { readonly kind: "playlist"; readonly playlistId: string }
  | { readonly kind: "smart-playlist"; readonly smartPlaylistId: string }
  | { readonly kind: "tag"; readonly tagName: string }
  | { readonly kind: "none" };

export interface ResolveActiveSidebarItemInput {
  readonly activeSection: NavigationSection;
  readonly selectedTag: string | null;
  readonly selectedPlaylistId: string | null;
  readonly selectedSmartPlaylistId: string | null;
}

/**
 * Resolves the single active destination in the Sidebar so at most one nav item
 * can ever be highlighted at a time.
 */
export function resolveActiveSidebarItem(input: ResolveActiveSidebarItemInput): ActiveSidebarItem {
  if (input.activeSection === "tags") {
    if (input.selectedTag !== null) {
      return { kind: "tag", tagName: input.selectedTag };
    }
    return { kind: "section", section: "library" };
  }
  if (input.activeSection === "smart-playlists") {
    if (input.selectedPlaylistId !== null) {
      return { kind: "playlist", playlistId: input.selectedPlaylistId };
    }
    if (input.selectedSmartPlaylistId !== null) {
      return { kind: "smart-playlist", smartPlaylistId: input.selectedSmartPlaylistId };
    }
    return { kind: "none" };
  }
  return { kind: "section", section: input.activeSection };
}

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
  readonly isAdmin: boolean;
  readonly isImpersonating?: boolean | undefined;
  readonly effectiveProfile?: AuthUser | null | undefined;
  readonly onOpenAccountSettings?: (() => void) | undefined;
  readonly onSelectSection: (section: NavigationSection) => void;
  readonly onSelectTag: (tagName: string | null) => void;
  readonly onSelectPlaylist: (playlistId: string | null) => void;
  readonly onSelectSmartPlaylist: (playlistId: string | null) => void;
  readonly onCreatePlaylist: () => void;
  readonly onCreateSmartPlaylist: () => void;
  readonly onOpenUniversalSearch: () => void;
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
  isAdmin,
  isImpersonating = false,
  effectiveProfile,
  onOpenAccountSettings,
  onSelectSection,
  onSelectTag,
  onSelectPlaylist,
  onSelectSmartPlaylist,
  onCreatePlaylist,
  onCreateSmartPlaylist,
  onOpenUniversalSearch,
  onTriggerUpload,
  onLogout,
}: SidebarProps): React.JSX.Element {
  const activeItem = resolveActiveSidebarItem({
    activeSection,
    selectedTag,
    selectedPlaylistId,
    selectedSmartPlaylistId,
  });

  const isSectionActive = (
    section: Exclude<NavigationSection, "tags" | "smart-playlists">,
  ): boolean => activeItem.kind === "section" && activeItem.section === section;

  const selectPrimarySection = (
    section: Exclude<NavigationSection, "tags" | "smart-playlists">,
  ): void => {
    onSelectTag(null);
    onSelectPlaylist(null);
    onSelectSmartPlaylist(null);
    onSelectSection(section);
  };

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
        {effectiveProfile ? (
          <button
            type="button"
            className="sidebar-profile-trigger"
            onClick={onOpenAccountSettings}
            aria-label={`Signed in as ${effectiveProfile.name}. Open Account Settings`}
          >
            <ProfileAvatar
              name={effectiveProfile.name}
              avatarColor={effectiveProfile.avatarColor}
              size="sm"
            />
            <span className="sidebar-profile-copy">
              <span className="sidebar-profile-name">{effectiveProfile.name}</span>
              <span className="sidebar-profile-hint">
                {isImpersonating
                  ? "Impersonating"
                  : effectiveProfile.username
                    ? `@${effectiveProfile.username}`
                    : effectiveProfile.role === "admin"
                      ? "Admin"
                      : "Member"}
              </span>
            </span>
          </button>
        ) : null}

        <button
          type="button"
          className="sidebar-search-trigger"
          disabled={!isOnline}
          onClick={onOpenUniversalSearch}
          aria-label="Universal Search (Ctrl+K)"
        >
          <Search size={15} />
          <span>Search…</span>
          <kbd className="sidebar-search-kbd">Ctrl K</kbd>
        </button>

        <div className="sidebar-group-label">Collection</div>
        <button
          type="button"
          className={`nav-item ${isSectionActive("home") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("home") ? "page" : undefined}
          onClick={() => selectPrimarySection("home")}
        >
          <Home size={16} />
          <span>Home</span>
        </button>

        <button
          type="button"
          className={`nav-item ${isSectionActive("library") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("library") ? "page" : undefined}
          onClick={() => selectPrimarySection("library")}
        >
          <Disc3 size={16} />
          <span>Library</span>
        </button>

        <button
          type="button"
          className={`nav-item ${isSectionActive("recap") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("recap") ? "page" : undefined}
          onClick={() => selectPrimarySection("recap")}
        >
          <BarChart3 size={16} />
          <span>Recap</span>
        </button>

        <button
          type="button"
          className={`nav-item ${isSectionActive("liked") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("liked") ? "page" : undefined}
          onClick={() => selectPrimarySection("liked")}
        >
          <Heart size={16} />
          <span>Liked</span>
        </button>

        <button
          type="button"
          className={`nav-item ${isSectionActive("disliked") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("disliked") ? "page" : undefined}
          onClick={() => selectPrimarySection("disliked")}
        >
          <ThumbsDown size={16} />
          <span>Disliked</span>
        </button>

        <button
          type="button"
          className={`nav-item ${isSectionActive("settings") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("settings") ? "page" : undefined}
          onClick={() => selectPrimarySection("settings")}
        >
          <Settings size={16} />
          <span>Settings</span>
          {isAdmin && libraryRootCount > 0 ? (
            <span className="nav-badge">{libraryRootCount}</span>
          ) : null}
        </button>

        <button
          type="button"
          className={`nav-item ${isSectionActive("offline") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("offline") ? "page" : undefined}
          onClick={() => selectPrimarySection("offline")}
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
          className={`nav-item ${isSectionActive("queue") ? "nav-item--active" : ""}`}
          aria-current={isSectionActive("queue") ? "page" : undefined}
          onClick={() => selectPrimarySection("queue")}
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
                activeItem.kind === "playlist" && activeItem.playlistId === playlist.id;
              return (
                <button
                  key={playlist.id}
                  type="button"
                  className={`nav-item nav-item--tag ${isSelected ? "nav-item--active" : ""}`}
                  aria-current={isSelected ? "page" : undefined}
                  onClick={() => {
                    onSelectTag(null);
                    onSelectPlaylist(playlist.id);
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
                activeItem.kind === "smart-playlist" && activeItem.smartPlaylistId === playlist.id;
              return (
                <button
                  key={playlist.id}
                  type="button"
                  className={`nav-item nav-item--tag ${isSelected ? "nav-item--active" : ""}`}
                  aria-current={isSelected ? "page" : undefined}
                  onClick={() => {
                    onSelectTag(null);
                    onSelectSmartPlaylist(playlist.id);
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
              const isSelected = activeItem.kind === "tag" && activeItem.tagName === tag.name;
              return (
                <button
                  key={tag.id}
                  type="button"
                  className={`nav-item nav-item--tag ${isSelected ? "nav-item--active" : ""}`}
                  aria-current={isSelected ? "page" : undefined}
                  onClick={() => {
                    onSelectPlaylist(null);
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
        {isAdmin ? (
          <button
            type="button"
            className="btn-upload"
            disabled={!isOnline}
            onClick={onTriggerUpload}
          >
            <Upload size={15} />
            <span>Upload Audio</span>
          </button>
        ) : null}
        <button type="button" className="nav-item nav-item--subtle" onClick={onLogout}>
          <LogOut size={15} />
          <span>Sign Out</span>
        </button>
      </div>
    </aside>
  );
}
