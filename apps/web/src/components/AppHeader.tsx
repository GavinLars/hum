import {
  type AlbumListSortField,
  AlbumListSortFieldSchema,
  type ArtistListSortField,
  ArtistListSortFieldSchema,
  type AuthUser,
  type PlaylistSummary,
  type SmartPlaylist,
  type SortDirection,
  type Tag,
  type TrackListSortField,
  TrackListSortFieldSchema,
  type Vibe,
} from "@hum/domain";
import {
  ArrowDownUp,
  BarChart3,
  Hash,
  MicOff,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import type { RefObject } from "react";
import type { LibraryBrowseMode } from "../hooks/use-library-browse";
import type { LibrarySettingsController } from "../hooks/use-library-settings";
import type { SmartPlaylistBuilderMode } from "../hooks/use-smart-playlists";
import { MobileLibraryOptionsMenu } from "./MobileLibraryOptionsMenu";
import { ProfileAvatar } from "./ProfileAvatar";
import type { NavigationSection } from "./Sidebar";

const SORT_LABELS: Readonly<Record<TrackListSortField, string>> = {
  addedAt: "Recently Added",
  title: "Title",
  artist: "Artist",
  playCount: "Most Played",
  trackNumber: "Track Number",
};

const ALBUM_SORT_LABELS: Readonly<Record<AlbumListSortField, string>> = {
  album: "A–Z",
  artist: "Artist",
  year: "Year",
  recent: "Recently Added",
};

const ARTIST_SORT_LABELS: Readonly<Record<ArtistListSortField, string>> = {
  artist: "A–Z",
  trackCount: "Most Tracks",
};

const BROWSE_MODE_LABELS: Readonly<Record<LibraryBrowseMode, string>> = {
  albums: "Albums",
  artists: "Artists",
  tracks: "Tracks",
};

const BROWSE_MODES: readonly LibraryBrowseMode[] = ["albums", "artists", "tracks"];

export function isLibraryTrackSection(section: NavigationSection): boolean {
  return (
    section === "library" || section === "liked" || section === "disliked" || section === "tags"
  );
}

export interface SectionHeadingContext {
  readonly activeSection: NavigationSection;
  readonly selectedTag: string | null;
  readonly selectedPlaylist?: PlaylistSummary | null | undefined;
  readonly selectedSmartPlaylist: SmartPlaylist | null;
  readonly selectedVibe?: Vibe | null | undefined;
  readonly smartPlaylistBuilderMode: SmartPlaylistBuilderMode;
}

export function computeSectionHeading(ctx: SectionHeadingContext): string {
  switch (ctx.activeSection) {
    case "home":
      return "Home";
    case "queue":
      return "Playback Queue";
    case "recap":
      return "Recap";
    case "offline":
      return "Offline Bundles";
    case "settings":
      return "Settings";
    case "smart-playlists":
      if (ctx.smartPlaylistBuilderMode === "create") {
        return "New Smart Playlist";
      }
      if (ctx.selectedSmartPlaylist) {
        return ctx.selectedSmartPlaylist.name;
      }
      if (ctx.selectedVibe) {
        return `${ctx.selectedVibe.label} Vibe`;
      }
      if (ctx.selectedPlaylist) {
        return ctx.selectedPlaylist.name;
      }
      return "Playlists";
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

export interface HeaderTrackCountContext {
  readonly activeSection: NavigationSection;
  readonly showBrowseView: boolean;
  readonly isBrowseDetailOpen: boolean;
  readonly showLibraryTrackList: boolean;
  readonly libraryBrowseMode: LibraryBrowseMode;
  readonly albumsTotalCount: number;
  readonly artistsTotalCount: number;
  readonly paginatedTotalCount: number;
  readonly smartPlaylistBuilderMode: SmartPlaylistBuilderMode;
  readonly hasSelectedSmartPlaylist: boolean;
  readonly smartPlaylistTracksCount: number;
  readonly hasSelectedVibe: boolean;
  readonly vibeTracksCount: number;
  readonly hasSelectedManualPlaylist: boolean;
  readonly manualPlaylistTracksCount: number;
}

export function computeHeaderTrackCount(ctx: HeaderTrackCountContext): number | null {
  if (ctx.isBrowseDetailOpen) {
    return null;
  }
  if (ctx.showBrowseView) {
    return ctx.libraryBrowseMode === "albums" ? ctx.albumsTotalCount : ctx.artistsTotalCount;
  }
  if (ctx.showLibraryTrackList) {
    return ctx.paginatedTotalCount;
  }
  if (ctx.activeSection !== "smart-playlists" || ctx.smartPlaylistBuilderMode !== "closed") {
    return null;
  }
  if (ctx.hasSelectedSmartPlaylist) {
    return ctx.smartPlaylistTracksCount;
  }
  if (ctx.hasSelectedVibe) {
    return ctx.vibeTracksCount;
  }
  if (ctx.hasSelectedManualPlaylist) {
    return ctx.manualPlaylistTracksCount;
  }
  return null;
}

export interface AppHeaderProps {
  readonly activeSection: NavigationSection;
  readonly sectionHeading: string;
  readonly headerTrackCount: number | null;
  readonly headerCountUnit?: "track" | "album" | "artist" | undefined;
  readonly showLibraryTrackList: boolean;
  readonly showLibraryBrowseSwitcher: boolean;
  readonly libraryBrowseMode: LibraryBrowseMode;
  readonly isBrowseDetailOpen: boolean;
  readonly albumSortBy: AlbumListSortField;
  readonly albumSortDirection: SortDirection;
  readonly artistSortBy: ArtistListSortField;
  readonly artistSortDirection: SortDirection;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly searchInput: string;
  readonly debouncedSearch: string;
  readonly sortBy: TrackListSortField;
  readonly sortDirection: SortDirection;
  readonly isOnline: boolean;
  readonly isAdmin?: boolean | undefined;
  readonly pendingPreferenceCount: number;
  readonly isSyncingPreferences: boolean;
  readonly tags: readonly Tag[];
  readonly selectedTag: string | null;
  readonly errorBannerMessage: string | null;
  readonly onLibraryBrowseModeChange: (mode: LibraryBrowseMode) => void;
  readonly onAlbumSortByChange: (field: AlbumListSortField) => void;
  readonly onToggleAlbumSortDirection: () => void;
  readonly onArtistSortByChange: (field: ArtistListSortField) => void;
  readonly onToggleArtistSortDirection: () => void;
  readonly onSearchInputChange: (value: string) => void;
  readonly onSortByChange: (field: TrackListSortField) => void;
  readonly onToggleSortDirection: () => void;
  readonly onTriggerUpload: () => void;
  readonly onOpenOfflineBundles: () => void;
  readonly onOpenUniversalSearch: () => void;
  readonly onOpenRecap: () => void;
  readonly onOpenSettings: () => void;
  readonly onSyncPendingPreferences: () => void;
  readonly onSelectTag: (tagName: string | null) => void;
  readonly onDismissError: () => void;
  readonly librarySettings?: LibrarySettingsController | undefined;
  readonly effectiveProfile?: AuthUser | null | undefined;
  readonly onOpenHiddenLiveDrawer?: (() => void) | undefined;
  readonly onOpenFamilyModeDrawer?: (() => void) | undefined;
}

export function AppHeader({
  activeSection,
  sectionHeading,
  headerTrackCount,
  headerCountUnit = "track",
  showLibraryTrackList,
  showLibraryBrowseSwitcher,
  libraryBrowseMode,
  isBrowseDetailOpen,
  albumSortBy,
  albumSortDirection,
  artistSortBy,
  artistSortDirection,
  searchInputRef,
  searchInput,
  debouncedSearch,
  sortBy,
  sortDirection,
  isOnline,
  isAdmin = false,
  pendingPreferenceCount,
  isSyncingPreferences,
  tags,
  selectedTag,
  errorBannerMessage,
  onLibraryBrowseModeChange,
  onAlbumSortByChange,
  onToggleAlbumSortDirection,
  onArtistSortByChange,
  onToggleArtistSortDirection,
  onSearchInputChange,
  onSortByChange,
  onToggleSortDirection,
  onTriggerUpload,
  onOpenOfflineBundles,
  onOpenUniversalSearch,
  onOpenRecap,
  onOpenSettings,
  onSyncPendingPreferences,
  onSelectTag,
  onDismissError,
  librarySettings,
  effectiveProfile,
  onOpenHiddenLiveDrawer,
  onOpenFamilyModeDrawer,
}: AppHeaderProps): React.JSX.Element {
  const isAlbumsGrid = showLibraryBrowseSwitcher && libraryBrowseMode === "albums";
  const isArtistsGrid = showLibraryBrowseSwitcher && libraryBrowseMode === "artists";
  const showSearchAndSort = showLibraryTrackList && !isBrowseDetailOpen;
  const showMobileUpload =
    isAdmin &&
    ((activeSection === "library" && !isBrowseDetailOpen) || activeSection === "settings");
  const showTopBarControls = showSearchAndSort || showMobileUpload;
  const searchPlaceholder = isAlbumsGrid
    ? "Filter albums or artists…"
    : isArtistsGrid
      ? "Filter artists…"
      : "Filter title, artist, album…";

  return (
    <>
      <header className={`top-bar ${isBrowseDetailOpen ? "top-bar--hide-mobile" : ""}`}>
        <div className="top-bar-heading-row">
          <div className="top-bar-heading">
            <h1>{sectionHeading}</h1>
            {headerTrackCount !== null ? (
              <span className="track-count-pill">
                {headerTrackCount.toLocaleString()}{" "}
                {headerTrackCount === 1 ? headerCountUnit : `${headerCountUnit}s`}
              </span>
            ) : null}
          </div>

          <div className="top-bar-utility-actions">
            {librarySettings?.familyMode ? (
              <button
                type="button"
                className="family-mode-header-pill"
                disabled={!isOnline}
                onClick={onOpenFamilyModeDrawer ?? onOpenSettings}
                aria-label={
                  onOpenFamilyModeDrawer
                    ? "Family Mode active — manage explicit and clean tracks"
                    : "Family Mode active — open Settings"
                }
                title={
                  onOpenFamilyModeDrawer
                    ? "Family Mode is active — click to manage explicit and clean tracks"
                    : "Family Mode is active — click to open Settings"
                }
              >
                <ShieldCheck size={13} />
                <span>Family Mode</span>
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn top-bar-utility-btn"
              disabled={!isOnline}
              onClick={onOpenUniversalSearch}
              aria-label="Open Universal Search"
              title="Universal Search (Ctrl+K)"
            >
              <Search size={18} />
            </button>
            {showSearchAndSort ? (
              <MobileLibraryOptionsMenu
                isAlbumsGrid={isAlbumsGrid}
                isArtistsGrid={isArtistsGrid}
                libraryBrowseMode={libraryBrowseMode}
                showSort={showSearchAndSort}
                showUpload={showMobileUpload}
                albumSortBy={albumSortBy}
                albumSortDirection={albumSortDirection}
                artistSortBy={artistSortBy}
                artistSortDirection={artistSortDirection}
                sortBy={sortBy}
                sortDirection={sortDirection}
                debouncedSearch={debouncedSearch}
                isOnline={isOnline}
                librarySettings={librarySettings}
                onAlbumSortByChange={onAlbumSortByChange}
                onToggleAlbumSortDirection={onToggleAlbumSortDirection}
                onArtistSortByChange={onArtistSortByChange}
                onToggleArtistSortDirection={onToggleArtistSortDirection}
                onSortByChange={onSortByChange}
                onToggleSortDirection={onToggleSortDirection}
                onTriggerUpload={onTriggerUpload}
                onOpenHiddenLiveDrawer={onOpenHiddenLiveDrawer}
              />
            ) : null}
            <button
              type="button"
              className={`icon-btn top-bar-utility-btn top-bar-mobile-recap-btn ${
                activeSection === "recap" ? "top-bar-utility-btn--active" : ""
              }`}
              onClick={onOpenRecap}
              aria-label="Open Recap"
              aria-current={activeSection === "recap" ? "page" : undefined}
              title="Recap"
            >
              <BarChart3 size={18} />
            </button>
            <button
              type="button"
              className={`icon-btn top-bar-utility-btn top-bar-settings-btn ${
                activeSection === "settings" ? "top-bar-utility-btn--active" : ""
              }`}
              onClick={onOpenSettings}
              aria-label="Open Settings"
              aria-current={activeSection === "settings" ? "page" : undefined}
              title="Settings"
            >
              <Settings size={18} />
            </button>
            {effectiveProfile ? (
              <button
                type="button"
                className="top-bar-profile-btn"
                onClick={onOpenSettings}
                aria-label={`Signed in as ${effectiveProfile.name}. Open Settings`}
                title={`Account: ${effectiveProfile.name}`}
              >
                <ProfileAvatar
                  name={effectiveProfile.name}
                  avatarColor={effectiveProfile.avatarColor}
                  size="xs"
                />
              </button>
            ) : null}
          </div>
        </div>

        {showTopBarControls ? (
          <div className="top-bar-controls">
            {showSearchAndSort ? (
              <>
                <div className="search-box">
                  <Search size={15} className="search-icon" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    inputMode="search"
                    autoComplete="off"
                    className="search-input"
                    placeholder={searchPlaceholder}
                    value={searchInput}
                    onChange={(event) => onSearchInputChange(event.target.value)}
                    aria-label={searchPlaceholder}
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

                {isAlbumsGrid ? (
                  <div className="sort-group">
                    <span className="sort-label" aria-hidden="true">
                      Sort
                    </span>
                    <select
                      className="sort-select"
                      aria-label="Sort albums by"
                      value={albumSortBy}
                      onChange={(event) => {
                        const parsed = AlbumListSortFieldSchema.safeParse(event.target.value);
                        if (parsed.success) {
                          onAlbumSortByChange(parsed.data);
                        }
                      }}
                    >
                      {AlbumListSortFieldSchema.options.map((field) => (
                        <option key={field} value={field}>
                          {ALBUM_SORT_LABELS[field]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="icon-btn sort-dir-btn"
                      title={`Sort direction: ${albumSortDirection}`}
                      aria-label={`Toggle sort direction (currently ${albumSortDirection})`}
                      onClick={onToggleAlbumSortDirection}
                    >
                      <ArrowDownUp size={15} />
                    </button>
                  </div>
                ) : isArtistsGrid ? (
                  <div className="sort-group">
                    <span className="sort-label" aria-hidden="true">
                      Sort
                    </span>
                    <select
                      className="sort-select"
                      aria-label="Sort artists by"
                      value={artistSortBy}
                      onChange={(event) => {
                        const parsed = ArtistListSortFieldSchema.safeParse(event.target.value);
                        if (parsed.success) {
                          onArtistSortByChange(parsed.data);
                        }
                      }}
                    >
                      {ArtistListSortFieldSchema.options.map((field) => (
                        <option key={field} value={field}>
                          {ARTIST_SORT_LABELS[field]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="icon-btn sort-dir-btn"
                      title={`Sort direction: ${artistSortDirection}`}
                      aria-label={`Toggle sort direction (currently ${artistSortDirection})`}
                      onClick={onToggleArtistSortDirection}
                    >
                      <ArrowDownUp size={15} />
                    </button>
                  </div>
                ) : (
                  <div className="sort-group">
                    <span className="sort-label" aria-hidden="true">
                      Sort
                    </span>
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
                )}
              </>
            ) : null}

            {showMobileUpload ? (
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
            ) : null}
          </div>
        ) : null}
      </header>

      {showLibraryBrowseSwitcher && !isBrowseDetailOpen ? (
        <div className="library-mode-bar">
          <div className="segmented-control" role="tablist" aria-label="Library view">
            {BROWSE_MODES.map((modeOption) => {
              const isSelected = libraryBrowseMode === modeOption;
              return (
                <button
                  key={modeOption}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`segmented-tab ${isSelected ? "segmented-tab--active" : ""}`}
                  onClick={() => onLibraryBrowseModeChange(modeOption)}
                >
                  {BROWSE_MODE_LABELS[modeOption]}
                </button>
              );
            })}
          </div>

          {librarySettings ? (
            <div className="live-filter-bar">
              <button
                type="button"
                role="switch"
                aria-checked={librarySettings.hideLiveRecordings}
                className={`live-filter-pill ${
                  librarySettings.hideLiveRecordings ? "live-filter-pill--active" : ""
                }`}
                disabled={!isOnline || librarySettings.isUpdating}
                onClick={() =>
                  void librarySettings.setHideLiveRecordings(!librarySettings.hideLiveRecordings)
                }
                title="Hide unliked live concert recordings across Library, Albums, Artists, Smart Playlists, and Vibes. Liked live tracks always stay visible."
              >
                <MicOff size={13} />
                <span>Hide Live</span>
                {librarySettings.hideLiveRecordings && librarySettings.hiddenLiveTrackCount > 0 ? (
                  <span className="live-filter-count">
                    {librarySettings.hiddenLiveTrackCount.toLocaleString()}
                  </span>
                ) : null}
              </button>
              {onOpenHiddenLiveDrawer &&
              (librarySettings.hiddenLiveTrackCount > 0 || librarySettings.hideLiveRecordings) ? (
                <button
                  type="button"
                  className="btn-ghost btn-xs live-review-trigger"
                  disabled={!isOnline}
                  onClick={onOpenHiddenLiveDrawer}
                >
                  Review
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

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
