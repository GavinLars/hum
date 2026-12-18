import {
  type Preference,
  type SortDirection,
  type Tag,
  type Track,
  type TrackListSortField,
  TrackListSortFieldSchema,
} from "@hum/domain";
import { ArrowDownUp, Hash, Search, Upload, X } from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type TrackMetadataUpdate, defaultApiClient } from "./api/client";
import { AuthGate } from "./components/AuthGate";
import { MobileNowPlaying } from "./components/MobileNowPlaying";
import { MobileTabBar } from "./components/MobileTabBar";
import { PlayerBar } from "./components/PlayerBar";
import { QueuePanel } from "./components/QueuePanel";
import { type NavigationSection, Sidebar } from "./components/Sidebar";
import { TrackList } from "./components/TrackList";
import { TrackMetadataDrawer } from "./components/TrackMetadataDrawer";
import { UploadDropzone, type UploadItemStatus } from "./components/UploadDropzone";
import { useDebouncedValue } from "./hooks/use-debounced-value";
import { usePaginatedTracks } from "./hooks/use-paginated-tracks";
import { useAudioPlayer } from "./player/use-audio-player";

const SORT_LABELS: Readonly<Record<TrackListSortField, string>> = {
  addedAt: "Date Added",
  title: "Title",
  artist: "Artist",
  playCount: "Play Count",
};

type AuthBootstrapState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "ready";
      readonly authEnabled: boolean;
      readonly authenticated: boolean;
    };

export function App(): React.JSX.Element {
  const [authState, setAuthState] = useState<AuthBootstrapState>({ status: "loading" });
  const [authRetryNonce, setAuthRetryNonce] = useState(0);
  const [activeSection, setActiveSection] = useState<NavigationSection>("library");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [sortBy, setSortBy] = useState<TrackListSortField>("addedAt");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [tags, setTags] = useState<readonly Tag[]>([]);
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploads, setUploads] = useState<readonly UploadItemStatus[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const dragCounterRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const debouncedSearch = useDebouncedValue(searchInput, 220);

  const isAuthenticated =
    authState.status === "ready" && (!authState.authEnabled || authState.authenticated);

  // Check server auth status on mount (fail closed on network/server errors)
  // biome-ignore lint/correctness/useExhaustiveDependencies: authRetryNonce intentionally retriggers bootstrap.
  useEffect(() => {
    const controller = new AbortController();
    setAuthState({ status: "loading" });
    void defaultApiClient
      .getAuthStatus(controller.signal)
      .then((status) => {
        if (!controller.signal.aborted) {
          setAuthState({
            status: "ready",
            authEnabled: status.authEnabled,
            authenticated: status.authenticated,
          });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setAuthState({
            status: "error",
            message: err instanceof Error ? err.message : "Unable to reach the hum server",
          });
        }
      });
    return () => {
      controller.abort();
    };
  }, [authRetryNonce]);

  const refreshTags = useCallback((): void => {
    if (!isAuthenticated) {
      return;
    }
    void defaultApiClient
      .listTags()
      .then((items) => setTags(items))
      .catch(() => {
        // Non-fatal; tag list can reload on next mutation.
      });
  }, [isAuthenticated]);

  useEffect(() => {
    refreshTags();
  }, [refreshTags]);

  const activePreferenceFilter: Preference | undefined =
    activeSection === "liked" ? "liked" : activeSection === "disliked" ? "disliked" : undefined;

  const trackQueryFilter = useMemo(
    () => ({
      searchQuery: debouncedSearch,
      preference: activePreferenceFilter,
      tag: selectedTag ?? undefined,
      sortBy,
      sortDirection,
    }),
    [activePreferenceFilter, debouncedSearch, selectedTag, sortBy, sortDirection],
  );

  const paginatedTracks = usePaginatedTracks(trackQueryFilter, isAuthenticated);

  const handleTrackPlayed = useCallback(
    (updated: Track): void => {
      paginatedTracks.replaceTrack(updated);
    },
    [paginatedTracks],
  );

  const player = useAudioPlayer(defaultApiClient, handleTrackPlayed);

  const syncTrackEverywhere = useCallback(
    (updated: Track): void => {
      paginatedTracks.replaceTrack(updated);
      player.syncTrack(updated);
      setEditingTrack((prev) => (prev?.id === updated.id ? updated : prev));
    },
    [paginatedTracks, player],
  );

  const handlePreferenceChange = useCallback(
    (track: Track, nextPreference: Preference): void => {
      setActionError(null);
      const optimistic: Track = { ...track, preference: nextPreference };
      syncTrackEverywhere(optimistic);

      void defaultApiClient
        .setTrackPreference(track.id, nextPreference)
        .then((saved) => {
          syncTrackEverywhere(saved);
        })
        .catch((err: unknown) => {
          syncTrackEverywhere(track);
          setActionError(err instanceof Error ? err.message : "Failed to update preference");
        });
    },
    [syncTrackEverywhere],
  );

  const handleSaveMetadata = useCallback(
    async (trackId: string, patch: TrackMetadataUpdate): Promise<void> => {
      const updated = await defaultApiClient.updateTrackMetadata(trackId, patch);
      syncTrackEverywhere(updated);
    },
    [syncTrackEverywhere],
  );

  const handleAttachTag = useCallback(
    async (trackId: string, tagName: string): Promise<void> => {
      const updated = await defaultApiClient.attachTrackTag(trackId, tagName);
      syncTrackEverywhere(updated);
      refreshTags();
    },
    [refreshTags, syncTrackEverywhere],
  );

  const handleDetachTag = useCallback(
    async (trackId: string, tagName: string): Promise<void> => {
      const updated = await defaultApiClient.detachTrackTag(trackId, tagName);
      syncTrackEverywhere(updated);
      refreshTags();
    },
    [refreshTags, syncTrackEverywhere],
  );

  const handleUploadFiles = useCallback(
    async (fileList: readonly File[]): Promise<void> => {
      if (fileList.length === 0) {
        return;
      }

      const batch: UploadItemStatus[] = fileList.map((file, idx) => ({
        id: `${Date.now()}-${idx}-${file.name}`,
        filename: file.name,
        status: "uploading",
      }));
      setUploads((prev) => [...batch, ...prev].slice(0, 12));

      for (let i = 0; i < fileList.length; i += 1) {
        const file = fileList[i];
        const statusItem = batch[i];
        if (!file || !statusItem) {
          continue;
        }
        try {
          const result = await defaultApiClient.uploadTrackFile(file);
          paginatedTracks.prependTrack(result.track);
          setUploads((prev) =>
            prev.map((item) => (item.id === statusItem.id ? { ...item, status: "done" } : item)),
          );
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Upload failed";
          setUploads((prev) =>
            prev.map((item) =>
              item.id === statusItem.id
                ? { ...item, status: "error", errorMessage: message }
                : item,
            ),
          );
        }
      }
    },
    [paginatedTracks],
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    void handleUploadFiles(files);
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingFiles(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      void handleUploadFiles(files);
    }
  };

  // Global keyboard shortcuts: Space to play/pause, "/" to focus search
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable);

      if (isEditable) {
        return;
      }

      if (event.key === " " && player.currentTrack) {
        event.preventDefault();
        player.togglePlayPause();
      } else if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isAuthenticated, player]);

  const handleLogin = async (passphrase: string): Promise<void> => {
    const status = await defaultApiClient.login(passphrase);
    setAuthState({
      status: "ready",
      authEnabled: status.authEnabled,
      authenticated: status.authenticated,
    });
  };

  const handleLogout = (): void => {
    void defaultApiClient.logout().then((status) => {
      player.clearQueue();
      setAuthState({
        status: "ready",
        authEnabled: status.authEnabled,
        authenticated: status.authenticated,
      });
    });
  };

  if (authState.status === "loading") {
    return (
      <div className="boot-screen">
        <div className="pulse-orb" />
      </div>
    );
  }

  if (authState.status === "error") {
    return (
      <div className="boot-screen" role="alert">
        <p className="empty-title">Unable to connect to hum</p>
        <p className="empty-subtitle">{authState.message}</p>
        <button
          type="button"
          className="btn-primary"
          onClick={() => setAuthRetryNonce((prev) => prev + 1)}
        >
          Retry
        </button>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthGate onLogin={handleLogin} />;
  }

  const sectionHeading =
    activeSection === "queue"
      ? "Playback Queue"
      : activeSection === "liked"
        ? "Liked Tracks"
        : activeSection === "disliked"
          ? "Disliked Tracks"
          : selectedTag
            ? `#${selectedTag}`
            : activeSection === "tags"
              ? "Tags"
              : "Library";

  const showTrackList = activeSection !== "queue";

  return (
    <div
      className={`app-shell ${player.isPlaying ? "app-shell--playing" : ""} ${player.currentTrack ? "app-shell--has-track" : ""}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="ambient-backdrop" aria-hidden="true" />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.flac,.m4a,.aac,.ogg,.opus,.wav"
        className="sr-only"
        onChange={handleFileInputChange}
      />

      <Sidebar
        activeSection={activeSection}
        selectedTag={selectedTag}
        tags={tags}
        queueCount={player.queue.trackIds.length}
        authEnabled={authState.authEnabled}
        onSelectSection={setActiveSection}
        onSelectTag={setSelectedTag}
        onTriggerUpload={() => fileInputRef.current?.click()}
        onLogout={handleLogout}
      />

      <main className="main-content">
        <header className="top-bar">
          <div className="top-bar-heading">
            <h1>{sectionHeading}</h1>
            {showTrackList ? (
              <span className="track-count-pill">
                {paginatedTracks.totalCount.toLocaleString()} tracks
              </span>
            ) : null}
          </div>

          <div className="top-bar-controls">
            {showTrackList ? (
              <>
                <div className="search-box">
                  <Search size={15} className="search-icon" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    className="search-input"
                    placeholder="Search title, artist, album…"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    aria-label="Search tracks"
                  />
                  {searchInput.length > 0 ? (
                    <button
                      type="button"
                      className="icon-btn search-clear-btn"
                      onClick={() => setSearchInput("")}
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
                        setSortBy(parsed.data);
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
                    onClick={() => setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"))}
                  >
                    <ArrowDownUp size={15} />
                  </button>
                </div>
              </>
            ) : null}

            <button
              type="button"
              className="btn-secondary mobile-upload-btn"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Upload audio files"
            >
              <Upload size={14} />
              <span>Upload</span>
            </button>
          </div>
        </header>

        {activeSection === "tags" || selectedTag ? (
          <div className="tag-filter-bar" aria-label="Filter by Tag">
            <button
              type="button"
              className={`tag-pill ${selectedTag === null ? "tag-pill--active" : ""}`}
              onClick={() => setSelectedTag(null)}
            >
              All Tags
            </button>
            {tags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                className={`tag-pill ${selectedTag === tag.name ? "tag-pill--active" : ""}`}
                onClick={() => setSelectedTag(selectedTag === tag.name ? null : tag.name)}
              >
                <Hash size={12} />
                {tag.name}
              </button>
            ))}
          </div>
        ) : null}

        {actionError || paginatedTracks.errorMessage ? (
          <div className="error-banner" role="alert">
            <span>{actionError ?? paginatedTracks.errorMessage}</span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setActionError(null);
                paginatedTracks.refresh();
              }}
              aria-label="Dismiss error"
            >
              <X size={14} />
            </button>
          </div>
        ) : null}

        {showTrackList ? (
          <TrackList
            tracks={paginatedTracks.tracks}
            totalCount={paginatedTracks.totalCount}
            hasMore={paginatedTracks.hasMore}
            isInitialLoading={paginatedTracks.isInitialLoading}
            isLoadingMore={paginatedTracks.isLoadingMore}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            onPlayTrack={(track) => player.playTrackFromList(track, paginatedTracks.tracks)}
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onSelectTag={(tagName) => {
              setSelectedTag(tagName);
              setActiveSection("tags");
            }}
            onEditMetadata={setEditingTrack}
            onEnqueueTrack={player.enqueueTrack}
            onLoadMore={paginatedTracks.loadMore}
          />
        ) : (
          <QueuePanel player={player} />
        )}
      </main>

      <PlayerBar
        player={player}
        onPreferenceChange={handlePreferenceChange}
        onEditMetadata={setEditingTrack}
        onOpenQueue={() => setActiveSection("queue")}
      />

      <MobileNowPlaying
        player={player}
        expanded={mobileSheetExpanded}
        onExpandedChange={setMobileSheetExpanded}
        onPreferenceChange={handlePreferenceChange}
        onEditMetadata={setEditingTrack}
        onOpenQueue={() => setActiveSection("queue")}
      />

      <MobileTabBar
        activeSection={activeSection}
        queueCount={player.queue.trackIds.length}
        onSelectSection={setActiveSection}
        onClearTag={() => setSelectedTag(null)}
      />

      <TrackMetadataDrawer
        track={editingTrack}
        onClose={() => setEditingTrack(null)}
        onSaveMetadata={handleSaveMetadata}
        onAttachTag={handleAttachTag}
        onDetachTag={handleDetachTag}
        onPreferenceChange={handlePreferenceChange}
      />

      <UploadDropzone
        isDragging={isDraggingFiles}
        uploads={uploads}
        onDismissUploads={() => setUploads([])}
      />
    </div>
  );
}
