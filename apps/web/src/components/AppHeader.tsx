import {
  type SmartPlaylist,
  type SortDirection,
  type Tag,
  type TrackListSortField,
  TrackListSortFieldSchema,
} from "@hum/domain";
import { ArrowDownUp, Hash, RefreshCw, Search, Upload, WifiOff, X } from "lucide-react";
import type { RefObject } from "react";
import type { SmartPlaylistBuilderMode } from "../hooks/use-smart-playlists";
import type { NavigationSection } from "./Sidebar";

const SORT_LABELS: Readonly<Record<TrackListSortField, string>> = {
  addedAt: "Date Added",
  title: "Title",
  artist: "Artist",
  playCount: "Play Count",
};

export function isLibraryTrackSection(section: NavigationSection): boolean {
  return (
    section === "library" || section === "liked" || section === "disliked" || section === "tags"
  );
}

export interface SectionHeadingContext {
  readonly activeSection: NavigationSection;
  readonly selectedTag: string | null;
  readonly selectedSmartPlaylist: SmartPlaylist | null;
  readonly smartPlaylistBuilderMode: SmartPlaylistBuilderMode;
}

export function computeSectionHeading(ctx: SectionHeadingContext): string {
  switch (ctx.activeSection) {
    case "queue":
      return "Playback Queue";
    case "offline":
      return "Offline Bundles";
    case "library-roots":
      return "Library Folders";
    case "smart-playlists":
      if (ctx.smartPlaylistBuilderMode === "create") {
        return "New Smart Playlist";
      }
      return ctx.selectedSmartPlaylist ? ctx.selectedSmartPlaylist.name : "Smart Playlists";
    case "liked":
      return "Liked Tracks";
    case "disliked":
      return "Disliked Tracks";
    case "tags":
      return ctx.selectedTag ? `#${ctx.selectedTag}` : "Tags";
    case "library":
      return ctx.selectedTag ? `#${ctx.selectedTag}` : "Library";
  }
}

export interface AppHeaderProps {
  readonly activeSection: NavigationSection;
  readonly sectionHeading: string;
  readonly headerTrackCount: number | null;
  readonly showLibraryTrackList: boolean;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly searchInput: string;
  readonly debouncedSearch: string;
  readonly sortBy: TrackListSortField;
  readonly sortDirection: SortDirection;
  readonly isOnline: boolean;
  readonly pendingPreferenceCount: number;
  readonly isSyncingPreferences: boolean;
  readonly tags: readonly Tag[];
  readonly selectedTag: string | null;
  readonly errorBannerMessage: string | null;
  readonly onSearchInputChange: (value: string) => void;
  readonly onSortByChange: (field: TrackListSortField) => void;
  readonly onToggleSortDirection: () => void;
  readonly onTriggerUpload: () => void;
  readonly onOpenOfflineBundles: () => void;
  readonly onSyncPendingPreferences: () => void;
  readonly onSelectTag: (tagName: string | null) => void;
  readonly onDismissError: () => void;
}

export function AppHeader({
  activeSection,
  sectionHeading,
  headerTrackCount,
  showLibraryTrackList,
  searchInputRef,
  searchInput,
  debouncedSearch,
  sortBy,
  sortDirection,
  isOnline,
  pendingPreferenceCount,
  isSyncingPreferences,
  tags,
  selectedTag,
  errorBannerMessage,
  onSearchInputChange,
  onSortByChange,
  onToggleSortDirection,
  onTriggerUpload,
  onOpenOfflineBundles,
  onSyncPendingPreferences,
  onSelectTag,
  onDismissError,
}: AppHeaderProps): React.JSX.Element {
  return (
    <>
      <header className="top-bar">
        <div className="top-bar-heading">
          <h1>{sectionHeading}</h1>
          {headerTrackCount !== null ? (
            <span className="track-count-pill">
              {headerTrackCount.toLocaleString()} {headerTrackCount === 1 ? "track" : "tracks"}
            </span>
          ) : null}
        </div>

        <div className="top-bar-controls">
          {showLibraryTrackList ? (
            <>
              <div className="search-box">
                <Search size={15} className="search-icon" />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="search-input"
                  placeholder="Search title, artist, album…"
                  value={searchInput}
                  onChange={(event) => onSearchInputChange(event.target.value)}
                  aria-label="Search tracks"
                />
                {searchInput.length > 0 ? (
                  <button
                    type="button"
                    className="icon-btn search-clear-btn"
                    onClick={() => onSearchInputChange("")}
                    aria-label="Clear search"
                  >
                    <X size={14} />
                  </button>
                ) : null}
              </div>

              <div className="sort-group">
                <select
                  className="sort-select"
                  aria-label="Sort tracks by"
                  value={sortBy}
                  disabled={debouncedSearch.trim().length > 0}
                  onChange={(event) => {
                    const parsed = TrackListSortFieldSchema.safeParse(event.target.value);
                    if (parsed.success) {
                      onSortByChange(parsed.data);
                    }
                  }}
                >
                  {TrackListSortFieldSchema.options.map((field) => (
                    <option key={field} value={field}>
                      {SORT_LABELS[field]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="icon-btn sort-dir-btn"
                  disabled={debouncedSearch.trim().length > 0}
                  title={`Sort direction: ${sortDirection}`}
                  aria-label={`Toggle sort direction (currently ${sortDirection})`}
                  onClick={onToggleSortDirection}
                >
                  <ArrowDownUp size={15} />
                </button>
              </div>
            </>
          ) : null}

          <button
            type="button"
            className="btn-secondary mobile-upload-btn"
            disabled={!isOnline}
            onClick={onTriggerUpload}
            aria-label="Upload audio files"
          >
            <Upload size={14} />
            <span>Upload</span>
          </button>
        </div>
      </header>

      {!isOnline ? (
        <output className="offline-status-banner">
          <WifiOff size={14} />
          <span>
            Offline Mode — cached Offline Bundles play and seek locally.
            {pendingPreferenceCount > 0
              ? ` ${pendingPreferenceCount} preference ${
                  pendingPreferenceCount === 1 ? "change" : "changes"
                } queued for sync.`
              : ""}
          </span>
          {activeSection !== "offline" ? (
            <button type="button" className="btn-ghost btn-xs" onClick={onOpenOfflineBundles}>
              Open Offline Bundles
            </button>
          ) : null}
        </output>
      ) : pendingPreferenceCount > 0 ? (
        <output className="offline-status-banner offline-status-banner--sync">
          <RefreshCw size={14} />
          <span>
            {pendingPreferenceCount} offline preference{" "}
            {pendingPreferenceCount === 1 ? "change" : "changes"} pending sync.
          </span>
          <button
            type="button"
            className="btn-ghost btn-xs"
            disabled={isSyncingPreferences}
            onClick={onSyncPendingPreferences}
          >
            {isSyncingPreferences ? "Syncing…" : "Sync Now"}
          </button>
        </output>
      ) : null}

      {activeSection === "tags" || selectedTag ? (
        <div className="tag-filter-bar" aria-label="Filter by Tag">
          <button
            type="button"
            className={`tag-pill ${selectedTag === null ? "tag-pill--active" : ""}`}
            onClick={() => onSelectTag(null)}
          >
            All Tags
          </button>
          {tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className={`tag-pill ${selectedTag === tag.name ? "tag-pill--active" : ""}`}
              onClick={() => onSelectTag(selectedTag === tag.name ? null : tag.name)}
            >
              <Hash size={12} />
              {tag.name}
            </button>
          ))}
        </div>
      ) : null}

      {errorBannerMessage ? (
        <div className="error-banner" role="alert">
          <span>{errorBannerMessage}</span>
          <button
            type="button"
            className="icon-btn"
            onClick={onDismissError}
            aria-label="Dismiss error"
          >
            <X size={14} />
          </button>
        </div>
      ) : null}
    </>
  );
}
