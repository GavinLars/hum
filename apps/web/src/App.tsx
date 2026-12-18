import {
  type Preference,
  type SmartPlaylist,
  type SortDirection,
  type Tag,
  type Track,
  type TrackListSortField,
  TrackListSortFieldSchema,
} from "@hum/domain";
import { ArrowDownUp, Hash, RefreshCw, Search, Upload, WifiOff, X } from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type CreateSmartPlaylistInput,
  HumApiError,
  type TrackMetadataUpdate,
  defaultApiClient,
} from "./api/client";
import { AuthGate } from "./components/AuthGate";
import { MobileNowPlaying } from "./components/MobileNowPlaying";
import { MobileTabBar } from "./components/MobileTabBar";
import { OfflineBundlesView } from "./components/OfflineBundlesView";
import { PlayerBar } from "./components/PlayerBar";
import { QueuePanel } from "./components/QueuePanel";
import { type NavigationSection, Sidebar } from "./components/Sidebar";
import { SmartPlaylistsView } from "./components/SmartPlaylistsView";
import { TrackList } from "./components/TrackList";
import { TrackMetadataDrawer } from "./components/TrackMetadataDrawer";
import { UploadDropzone, type UploadItemStatus } from "./components/UploadDropzone";
import { useDebouncedValue } from "./hooks/use-debounced-value";
import { usePaginatedTracks } from "./hooks/use-paginated-tracks";
import type { OfflineDownloadQuality } from "./offline/profile-selection";
import { useOfflineBundles } from "./offline/use-offline-bundles";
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
  | { readonly status: "offline-local"; readonly message: string }
  | {
      readonly status: "ready";
      readonly authEnabled: boolean;
      readonly authenticated: boolean;
    };

interface SmartPlaylistTracksViewState {
  readonly tracks: readonly Track[];
  readonly isLoading: boolean;
  readonly isUsingOfflineCache: boolean;
  readonly errorMessage: string | null;
}

const EMPTY_SMART_PLAYLIST_TRACKS: SmartPlaylistTracksViewState = {
  tracks: [],
  isLoading: false,
  isUsingOfflineCache: false,
  errorMessage: null,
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
  const [smartPlaylists, setSmartPlaylists] = useState<readonly SmartPlaylist[]>([]);
  const [selectedSmartPlaylistId, setSelectedSmartPlaylistId] = useState<string | null>(null);
  const [smartPlaylistBuilderMode, setSmartPlaylistBuilderMode] = useState<
    "closed" | "create" | "edit"
  >("closed");
  const [smartPlaylistTracksState, setSmartPlaylistTracksState] =
    useState<SmartPlaylistTracksViewState>(EMPTY_SMART_PLAYLIST_TRACKS);
  const [smartPlaylistRefreshNonce, setSmartPlaylistRefreshNonce] = useState(0);
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploads, setUploads] = useState<readonly UploadItemStatus[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const dragCounterRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const syncTrackRef = useRef<(updated: Track) => void>(() => undefined);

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

  const handlePreferencesSynced = useCallback((syncedTracks: readonly Track[]): void => {
    for (const track of syncedTracks) {
      syncTrackRef.current(track);
    }
    setSmartPlaylistRefreshNonce((prev) => prev + 1);
  }, []);

  const offline = useOfflineBundles({
    apiClient: defaultApiClient,
    enabled: isAuthenticated,
    onPreferencesSynced: handlePreferencesSynced,
  });

  const refreshTags = useCallback((): void => {
    if (!isAuthenticated || !offline.isOnline) {
      return;
    }
    void defaultApiClient
      .listTags()
      .then((items) => setTags(items))
      .catch(() => {
        // Non-fatal; tag list can reload on next mutation.
      });
  }, [isAuthenticated, offline.isOnline]);

  const refreshSmartPlaylists = useCallback((): void => {
    if (!isAuthenticated || !offline.isOnline) {
      return;
    }
    void defaultApiClient
      .listSmartPlaylists()
      .then((items) => setSmartPlaylists(items))
      .catch(() => {
        // Non-fatal when offline; previously loaded list stays visible.
      });
  }, [isAuthenticated, offline.isOnline]);

  useEffect(() => {
    refreshTags();
  }, [refreshTags]);

  useEffect(() => {
    refreshSmartPlaylists();
  }, [refreshSmartPlaylists]);

  const selectedSmartPlaylist = useMemo(
    () => smartPlaylists.find((item) => item.id === selectedSmartPlaylistId) ?? null,
    [selectedSmartPlaylistId, smartPlaylists],
  );

  // Evaluate selected SmartPlaylist tracks (with automatic OfflineBundle fallback when offline).
  // biome-ignore lint/correctness/useExhaustiveDependencies: smartPlaylistRefreshNonce intentionally retriggers evaluation.
  useEffect(() => {
    if (
      !isAuthenticated ||
      activeSection !== "smart-playlists" ||
      !selectedSmartPlaylistId ||
      smartPlaylistBuilderMode !== "closed"
    ) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const loadOfflineFallback = async (fallbackReason: string): Promise<void> => {
      const bundle = offline.getBundleForSmartPlaylist(selectedSmartPlaylistId);
      if (bundle) {
        const cachedTracks = await offline.getBundleTracks(bundle.id);
        if (!cancelled) {
          setSmartPlaylistTracksState({
            tracks: cachedTracks,
            isLoading: false,
            isUsingOfflineCache: true,
            errorMessage: null,
          });
        }
        return;
      }
      if (!cancelled) {
        setSmartPlaylistTracksState({
          tracks: [],
          isLoading: false,
          isUsingOfflineCache: false,
          errorMessage: fallbackReason,
        });
      }
    };

    setSmartPlaylistTracksState((prev) => ({
      ...prev,
      isLoading: true,
      errorMessage: null,
    }));

    if (!offline.isOnline) {
      void loadOfflineFallback(
        "Offline mode: this Smart Playlist has not been downloaded as an Offline Bundle.",
      );
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    void defaultApiClient
      .evaluateSmartPlaylistTracks(selectedSmartPlaylistId, controller.signal)
      .then((result) => {
        if (!cancelled) {
          setSmartPlaylistTracksState({
            tracks: result.items,
            isLoading: false,
            isUsingOfflineCache: false,
            errorMessage: null,
          });
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || cancelled) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Failed to evaluate Smart Playlist tracks";
        void loadOfflineFallback(message);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    activeSection,
    isAuthenticated,
    offline.getBundleForSmartPlaylist,
    offline.getBundleTracks,
    offline.isOnline,
    selectedSmartPlaylistId,
    smartPlaylistBuilderMode,
    smartPlaylistRefreshNonce,
  ]);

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

  const paginatedTracks = usePaginatedTracks(trackQueryFilter, isAuthenticated && offline.isOnline);

  const replacePaginatedTrack = paginatedTracks.replaceTrack;
  const prependPaginatedTrack = paginatedTracks.prependTrack;

  const handleTrackPlayed = useCallback(
    (updated: Track): void => {
      replacePaginatedTrack(updated);
      setSmartPlaylistTracksState((prev) => ({
        ...prev,
        tracks: prev.tracks.map((item) => (item.id === updated.id ? updated : item)),
      }));
    },
    [replacePaginatedTrack],
  );

  const player = useAudioPlayer(defaultApiClient, {
    onTrackPlayed: handleTrackPlayed,
    resolveOfflineAudioUrl: offline.resolveOfflineAudioBlobUrl,
  });

  const syncPlayerTrack = player.syncTrack;
  const syncOfflineCachedTrack = offline.syncCachedTrack;
  const queueOfflinePreference = offline.queuePreference;
  const downloadOfflineSmartPlaylist = offline.downloadSmartPlaylist;
  const isOnline = offline.isOnline;

  const syncTrackEverywhere = useCallback(
    (updated: Track): void => {
      replacePaginatedTrack(updated);
      syncPlayerTrack(updated);
      setEditingTrack((prev) => (prev?.id === updated.id ? updated : prev));
      setSmartPlaylistTracksState((prev) => ({
        ...prev,
        tracks: prev.tracks.map((item) => (item.id === updated.id ? updated : item)),
      }));
      void syncOfflineCachedTrack(updated);
    },
    [replacePaginatedTrack, syncOfflineCachedTrack, syncPlayerTrack],
  );

  syncTrackRef.current = syncTrackEverywhere;

  const handlePreferenceChange = useCallback(
    (track: Track, nextPreference: Preference): void => {
      setActionError(null);
      const optimistic: Track = { ...track, preference: nextPreference };
      syncTrackEverywhere(optimistic);

      if (!isAuthenticated || !isOnline) {
        void queueOfflinePreference(track.id, nextPreference);
        return;
      }

      void defaultApiClient
        .setTrackPreference(track.id, nextPreference)
        .then((saved) => {
          syncTrackEverywhere(saved);
        })
        .catch((err: unknown) => {
          if (!(err instanceof HumApiError)) {
            void queueOfflinePreference(track.id, nextPreference);
            return;
          }
          syncTrackEverywhere(track);
          setActionError(err.message);
        });
    },
    [isAuthenticated, isOnline, queueOfflinePreference, syncTrackEverywhere],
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

  const handleSaveSmartPlaylist = useCallback(
    async (input: CreateSmartPlaylistInput, existingId: string | null): Promise<void> => {
      const saved = existingId
        ? await defaultApiClient.updateSmartPlaylist(existingId, input)
        : await defaultApiClient.createSmartPlaylist(input);

      setSmartPlaylists((prev) => {
        const without = prev.filter((item) => item.id !== saved.id);
        return [saved, ...without];
      });
      setSelectedSmartPlaylistId(saved.id);
      setSmartPlaylistBuilderMode("closed");
      setActiveSection("smart-playlists");
      setSmartPlaylistRefreshNonce((prev) => prev + 1);
    },
    [],
  );

  const handleDeleteSmartPlaylist = useCallback(
    async (playlist: SmartPlaylist): Promise<void> => {
      setActionError(null);
      try {
        await defaultApiClient.deleteSmartPlaylist(playlist.id);
        setSmartPlaylists((prev) => prev.filter((item) => item.id !== playlist.id));
        if (selectedSmartPlaylistId === playlist.id) {
          setSelectedSmartPlaylistId(null);
          setSmartPlaylistBuilderMode("closed");
          setSmartPlaylistTracksState(EMPTY_SMART_PLAYLIST_TRACKS);
        }
      } catch (err: unknown) {
        setActionError(err instanceof Error ? err.message : "Failed to delete Smart Playlist");
      }
    },
    [selectedSmartPlaylistId],
  );

  const handleDownloadSmartPlaylistOffline = useCallback(
    async (playlist: SmartPlaylist, quality: OfflineDownloadQuality): Promise<void> => {
      await downloadOfflineSmartPlaylist(playlist, quality);
    },
    [downloadOfflineSmartPlaylist],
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
          prependPaginatedTrack(result.track);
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
    [prependPaginatedTrack],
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

  const hasCurrentTrack = player.currentTrack !== null;
  const togglePlayerPlayPause = player.togglePlayPause;

  // Global keyboard shortcuts: Space to play/pause, "/" to focus search
  useEffect(() => {
    if (!isAuthenticated && authState.status !== "offline-local") {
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

      if (event.key === " " && hasCurrentTrack) {
        event.preventDefault();
        togglePlayerPlayPause();
      } else if (event.key === "/" && isAuthenticated) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [authState.status, hasCurrentTrack, isAuthenticated, togglePlayerPlayPause]);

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
        <div className="sp-detail-actions">
          <button
            type="button"
            className="btn-primary"
            onClick={() => setAuthRetryNonce((prev) => prev + 1)}
          >
            Retry
          </button>
          {offline.bundles.length > 0 ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setActiveSection("offline");
                setAuthState({ status: "offline-local", message: authState.message });
              }}
            >
              Open Offline Bundles ({offline.bundles.length})
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (authState.status === "offline-local") {
    return (
      <div
        className={`app-shell ${player.isPlaying ? "app-shell--playing" : ""} ${player.currentTrack ? "app-shell--has-track" : ""}`}
      >
        <div className="ambient-backdrop" aria-hidden="true" />
        <main className="main-content">
          <header className="top-bar">
            <div className="top-bar-heading">
              <h1>{activeSection === "queue" ? "Playback Queue" : "Offline Bundles"}</h1>
            </div>
            <div className="top-bar-controls">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setActiveSection(activeSection === "queue" ? "offline" : "queue")}
              >
                {activeSection === "queue"
                  ? "Back to Offline Bundles"
                  : `Queue (${player.queue.trackIds.length})`}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => setAuthRetryNonce((prev) => prev + 1)}
              >
                Reconnect
              </button>
            </div>
          </header>

          <output className="offline-status-banner">
            <WifiOff size={14} />
            <span>
              Local Offline Mode — playing downloaded Offline Bundles without server authentication.
              {offline.pendingPreferences.length > 0
                ? ` ${offline.pendingPreferences.length} preference ${
                    offline.pendingPreferences.length === 1 ? "change" : "changes"
                  } queued for sync.`
                : ""}
            </span>
          </output>

          {activeSection === "queue" ? (
            <QueuePanel player={player} />
          ) : (
            <OfflineBundlesView
              offline={offline}
              smartPlaylists={[]}
              activeTrackId={player.currentTrack?.id ?? null}
              isPlaying={player.isPlaying}
              onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
              onTogglePlayPause={player.togglePlayPause}
              onPreferenceChange={handlePreferenceChange}
              onSelectTag={() => undefined}
              onEditMetadata={() => undefined}
              onEnqueueTrack={player.enqueueTrack}
            />
          )}
        </main>

        <PlayerBar
          player={player}
          onPreferenceChange={handlePreferenceChange}
          onEditMetadata={() => undefined}
          onOpenQueue={() => setActiveSection("queue")}
        />

        <MobileNowPlaying
          player={player}
          expanded={mobileSheetExpanded}
          onExpandedChange={setMobileSheetExpanded}
          onPreferenceChange={handlePreferenceChange}
          onEditMetadata={() => undefined}
          onOpenQueue={() => setActiveSection("queue")}
        />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthGate onLogin={handleLogin} />;
  }

  const sectionHeading =
    activeSection === "queue"
      ? "Playback Queue"
      : activeSection === "offline"
        ? "Offline Bundles"
        : activeSection === "smart-playlists"
          ? smartPlaylistBuilderMode === "create"
            ? "New Smart Playlist"
            : selectedSmartPlaylist
              ? selectedSmartPlaylist.name
              : "Smart Playlists"
          : activeSection === "liked"
            ? "Liked Tracks"
            : activeSection === "disliked"
              ? "Disliked Tracks"
              : selectedTag
                ? `#${selectedTag}`
                : activeSection === "tags"
                  ? "Tags"
                  : "Library";

  const showLibraryTrackList =
    activeSection === "library" ||
    activeSection === "liked" ||
    activeSection === "disliked" ||
    activeSection === "tags";

  const headerTrackCount = showLibraryTrackList
    ? paginatedTracks.totalCount
    : activeSection === "smart-playlists" &&
        selectedSmartPlaylist &&
        smartPlaylistBuilderMode === "closed"
      ? smartPlaylistTracksState.tracks.length
      : null;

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
        selectedSmartPlaylistId={selectedSmartPlaylistId}
        tags={tags}
        smartPlaylists={smartPlaylists}
        queueCount={player.queue.trackIds.length}
        offlineBundleCount={offline.bundles.length}
        pendingPreferenceCount={offline.pendingPreferences.length}
        isOnline={offline.isOnline}
        authEnabled={authState.authEnabled}
        onSelectSection={(section) => {
          setSmartPlaylistBuilderMode("closed");
          setActiveSection(section);
        }}
        onSelectTag={setSelectedTag}
        onSelectSmartPlaylist={(playlistId) => {
          setSmartPlaylistBuilderMode("closed");
          setSelectedSmartPlaylistId(playlistId);
        }}
        onCreateSmartPlaylist={() => {
          setSelectedTag(null);
          setSelectedSmartPlaylistId(null);
          setSmartPlaylistBuilderMode("create");
          setActiveSection("smart-playlists");
        }}
        onTriggerUpload={() => fileInputRef.current?.click()}
        onLogout={handleLogout}
      />

      <main className="main-content">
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
              disabled={!offline.isOnline}
              onClick={() => fileInputRef.current?.click()}
              aria-label="Upload audio files"
            >
              <Upload size={14} />
              <span>Upload</span>
            </button>
          </div>
        </header>

        {!offline.isOnline ? (
          <output className="offline-status-banner">
            <WifiOff size={14} />
            <span>
              Offline Mode — cached Offline Bundles play and seek locally.
              {offline.pendingPreferences.length > 0
                ? ` ${offline.pendingPreferences.length} preference ${
                    offline.pendingPreferences.length === 1 ? "change" : "changes"
                  } queued for sync.`
                : ""}
            </span>
            {activeSection !== "offline" ? (
              <button
                type="button"
                className="btn-ghost btn-xs"
                onClick={() => setActiveSection("offline")}
              >
                Open Offline Bundles
              </button>
            ) : null}
          </output>
        ) : offline.pendingPreferences.length > 0 ? (
          <output className="offline-status-banner offline-status-banner--sync">
            <RefreshCw size={14} />
            <span>
              {offline.pendingPreferences.length} offline preference{" "}
              {offline.pendingPreferences.length === 1 ? "change" : "changes"} pending sync.
            </span>
            <button
              type="button"
              className="btn-ghost btn-xs"
              disabled={offline.isSyncingPreferences}
              onClick={() => void offline.syncPendingPreferences()}
            >
              {offline.isSyncingPreferences ? "Syncing…" : "Sync Now"}
            </button>
          </output>
        ) : null}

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

        {actionError ||
        (showLibraryTrackList && paginatedTracks.errorMessage && offline.isOnline) ? (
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

        {showLibraryTrackList ? (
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
        ) : activeSection === "smart-playlists" ? (
          <SmartPlaylistsView
            smartPlaylists={smartPlaylists}
            selectedPlaylist={selectedSmartPlaylist}
            tracks={smartPlaylistTracksState.tracks}
            isLoadingTracks={smartPlaylistTracksState.isLoading}
            isUsingOfflineCache={smartPlaylistTracksState.isUsingOfflineCache}
            tracksError={smartPlaylistTracksState.errorMessage}
            builderMode={smartPlaylistBuilderMode}
            tags={tags}
            isOnline={offline.isOnline}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            activeDownload={offline.activeDownload}
            getBundleForSmartPlaylist={offline.getBundleForSmartPlaylist}
            onSelectPlaylist={(id) => {
              setSmartPlaylistBuilderMode("closed");
              setSelectedSmartPlaylistId(id);
            }}
            onOpenCreate={() => {
              setSelectedSmartPlaylistId(null);
              setSmartPlaylistBuilderMode("create");
            }}
            onOpenEdit={(playlist) => {
              setSelectedSmartPlaylistId(playlist.id);
              setSmartPlaylistBuilderMode("edit");
            }}
            onCloseBuilder={() => setSmartPlaylistBuilderMode("closed")}
            onSavePlaylist={handleSaveSmartPlaylist}
            onDeletePlaylist={handleDeleteSmartPlaylist}
            onDownloadOffline={handleDownloadSmartPlaylistOffline}
            onDeleteOfflineBundle={offline.deleteBundle}
            onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onSelectTag={(tagName) => {
              setSelectedTag(tagName);
              setActiveSection("tags");
            }}
            onEditMetadata={setEditingTrack}
            onEnqueueTrack={player.enqueueTrack}
          />
        ) : activeSection === "offline" ? (
          <OfflineBundlesView
            offline={offline}
            smartPlaylists={smartPlaylists}
            activeTrackId={player.currentTrack?.id ?? null}
            isPlaying={player.isPlaying}
            onPlayTrack={(track, contextTracks) => player.playTrackFromList(track, contextTracks)}
            onTogglePlayPause={player.togglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onSelectTag={(tagName) => {
              setSelectedTag(tagName);
              setActiveSection("tags");
            }}
            onEditMetadata={setEditingTrack}
            onEnqueueTrack={player.enqueueTrack}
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
        offlineBundleCount={offline.bundles.length}
        isOnline={offline.isOnline}
        onSelectSection={(section) => {
          setSmartPlaylistBuilderMode("closed");
          setActiveSection(section);
        }}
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
