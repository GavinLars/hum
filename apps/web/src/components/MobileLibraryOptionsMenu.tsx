import {
  type AlbumListSortField,
  AlbumListSortFieldSchema,
  type ArtistListSortField,
  ArtistListSortFieldSchema,
  type SortDirection,
  type TrackListSortField,
  TrackListSortFieldSchema,
} from "@hum/domain";
import { ArrowDownUp, MicOff, SlidersHorizontal, Upload, X } from "lucide-react";
import { useState } from "react";
import type { LibraryBrowseMode } from "../hooks/use-library-browse";
import type { LibrarySettingsController } from "../hooks/use-library-settings";
import { useEscapeLayer } from "../hooks/use-overlay-dialog";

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

export interface MobileLibraryOptionsMenuProps {
  readonly isAlbumsGrid: boolean;
  readonly isArtistsGrid: boolean;
  readonly libraryBrowseMode: LibraryBrowseMode;
  readonly showSort: boolean;
  readonly showUpload: boolean;
  readonly albumSortBy: AlbumListSortField;
  readonly albumSortDirection: SortDirection;
  readonly artistSortBy: ArtistListSortField;
  readonly artistSortDirection: SortDirection;
  readonly sortBy: TrackListSortField;
  readonly sortDirection: SortDirection;
  readonly debouncedSearch: string;
  readonly isOnline: boolean;
  readonly librarySettings?: LibrarySettingsController | undefined;
  readonly onAlbumSortByChange: (field: AlbumListSortField) => void;
  readonly onToggleAlbumSortDirection: () => void;
  readonly onArtistSortByChange: (field: ArtistListSortField) => void;
  readonly onToggleArtistSortDirection: () => void;
  readonly onSortByChange: (field: TrackListSortField) => void;
  readonly onToggleSortDirection: () => void;
  readonly onTriggerUpload: () => void;
  readonly onOpenHiddenLiveDrawer?: (() => void) | undefined;
}

export function MobileLibraryOptionsMenu({
  isAlbumsGrid,
  isArtistsGrid,
  showSort,
  showUpload,
  albumSortBy,
  albumSortDirection,
  artistSortBy,
  artistSortDirection,
  sortBy,
  sortDirection,
  debouncedSearch,
  isOnline,
  librarySettings,
  onAlbumSortByChange,
  onToggleAlbumSortDirection,
  onArtistSortByChange,
  onToggleArtistSortDirection,
  onSortByChange,
  onToggleSortDirection,
  onTriggerUpload,
  onOpenHiddenLiveDrawer,
}: MobileLibraryOptionsMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false);

  useEscapeLayer(open, () => setOpen(false));

  const hasActiveFilter = Boolean(librarySettings?.hideLiveRecordings);

  return (
    <div className="mobile-library-menu-wrap">
      <button
        type="button"
        className={`icon-btn top-bar-utility-btn mobile-library-menu-trigger ${
          open || hasActiveFilter ? "top-bar-utility-btn--active" : ""
        }`}
        aria-label="Library sort, filter, and upload options"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Library options"
        onClick={() => setOpen((prev) => !prev)}
      >
        <SlidersHorizontal size={18} />
      </button>

      {open ? (
        <>
          <button
            type="button"
            className="mobile-library-menu-backdrop"
            aria-label="Close Library options"
            onClick={() => setOpen(false)}
          />
          <dialog open className="mobile-library-menu-popover" aria-label="Library options">
            <div className="mobile-library-menu-header">
              <span>Library Options</span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close Library options"
                onClick={() => setOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            {showSort ? (
              <div className="mobile-library-menu-section">
                <label className="mobile-library-menu-label" htmlFor="mobile-library-sort-select">
                  Sort order
                </label>
                <div className="mobile-library-menu-sort-row">
                  {isAlbumsGrid ? (
                    <>
                      <select
                        id="mobile-library-sort-select"
                        className="sort-select"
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
                        aria-label={`Toggle sort direction (currently ${albumSortDirection})`}
                        onClick={onToggleAlbumSortDirection}
                      >
                        <ArrowDownUp size={15} />
                      </button>
                    </>
                  ) : isArtistsGrid ? (
                    <>
                      <select
                        id="mobile-library-sort-select"
                        className="sort-select"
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
                        aria-label={`Toggle sort direction (currently ${artistSortDirection})`}
                        onClick={onToggleArtistSortDirection}
                      >
                        <ArrowDownUp size={15} />
                      </button>
                    </>
                  ) : (
                    <>
                      <select
                        id="mobile-library-sort-select"
                        className="sort-select"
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
                        aria-label={`Toggle sort direction (currently ${sortDirection})`}
                        onClick={onToggleSortDirection}
                      >
                        <ArrowDownUp size={15} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : null}

            {librarySettings ? (
              <div className="mobile-library-menu-section">
                <button
                  type="button"
                  role="switch"
                  aria-checked={librarySettings.hideLiveRecordings}
                  className={`mobile-library-menu-action ${
                    librarySettings.hideLiveRecordings ? "mobile-library-menu-action--active" : ""
                  }`}
                  disabled={!isOnline || librarySettings.isUpdating}
                  onClick={() =>
                    void librarySettings.setHideLiveRecordings(!librarySettings.hideLiveRecordings)
                  }
                >
                  <MicOff size={15} />
                  <span>Hide Live Recordings</span>
                  <span className="mobile-library-menu-badge">
                    {librarySettings.hideLiveRecordings ? "On" : "Off"}
                  </span>
                </button>

                {onOpenHiddenLiveDrawer &&
                (librarySettings.hiddenLiveTrackCount > 0 || librarySettings.hideLiveRecordings) ? (
                  <button
                    type="button"
                    className="mobile-library-menu-action"
                    disabled={!isOnline}
                    onClick={() => {
                      setOpen(false);
                      onOpenHiddenLiveDrawer();
                    }}
                  >
                    <span>Review Hidden Live</span>
                    {librarySettings.hiddenLiveTrackCount > 0 ? (
                      <span className="mobile-library-menu-badge">
                        {librarySettings.hiddenLiveTrackCount.toLocaleString()}
                      </span>
                    ) : null}
                  </button>
                ) : null}
              </div>
            ) : null}

            {showUpload ? (
              <div className="mobile-library-menu-section">
                <button
                  type="button"
                  className="mobile-library-menu-action"
                  disabled={!isOnline}
                  onClick={() => {
                    setOpen(false);
                    onTriggerUpload();
                  }}
                >
                  <Upload size={15} />
                  <span>Upload Audio</span>
                </button>
              </div>
            ) : null}
          </dialog>
        </>
      ) : null}
    </div>
  );
}
