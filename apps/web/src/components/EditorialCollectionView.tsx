import type {
  EditorialCollection,
  EditorialCollectionId,
  PlaybackContextSource,
  Preference,
  Track,
  VibeId,
} from "@hum/domain";
import { ArrowLeft, Loader2, Play, RefreshCw, Shuffle, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { defaultApiClient } from "../api/client";
import { useFamilyModeActive } from "../hooks/use-family-mode";
import { BrowseDetailTrackList } from "./BrowseDetailTrackList";
import { formatEditorialArtistRoster } from "./EditorialPosterCard";
import { formatDuration } from "./format";

export interface EditorialCollectionViewProps {
  readonly collectionId: EditorialCollectionId;
  readonly initialCollection: EditorialCollection | null;
  readonly profileId: string;
  readonly hideLiveRecordings: boolean;
  readonly isOnline: boolean;
  readonly activeTrackId: string | null;
  readonly isPlaying: boolean;
  readonly isFlowOrdering: boolean;
  readonly onBack: () => void;
  readonly onPlayTrack: (
    track: Track,
    contextTracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onShuffleTracks: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onPlayFlowOrder: (
    tracks: readonly Track[],
    contextSource?: PlaybackContextSource | null,
  ) => void;
  readonly onTogglePlayPause: () => void;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onPlayTrackNext: (track: Track) => void;
  readonly onEnqueueTrack: (track: Track) => void;
  readonly onStartRadio: (track: Track) => void;
  readonly onAddToPlaylist: (track: Track) => void;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

const FALLBACK_TITLES: Readonly<Record<EditorialCollectionId, string>> = {
  "heavy-rotation": "Heavy Rotation",
  "your-essentials": "Your Essentials",
  "unheard-gems": "Unheard Gems",
};

const FALLBACK_PALETTES: Readonly<
  Record<EditorialCollectionId, EditorialCollection["paletteKey"]>
> = {
  "heavy-rotation": "amber-gold",
  "your-essentials": "violet-rose",
  "unheard-gems": "emerald-cyan",
};

export function EditorialCollectionView({
  collectionId,
  initialCollection,
  profileId,
  hideLiveRecordings,
  isOnline,
  activeTrackId,
  isPlaying,
  isFlowOrdering,
  onBack,
  onPlayTrack,
  onShuffleTracks,
  onPlayFlowOrder,
  onTogglePlayPause,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onPlayTrackNext,
  onEnqueueTrack,
  onStartRadio,
  onAddToPlaylist,
  onNavigateToArtist,
  onNavigateToAlbum,
}: EditorialCollectionViewProps): React.JSX.Element {
  const familyMode = useFamilyModeActive();
  const [collection, setCollection] = useState<EditorialCollection | null>(initialCollection);
  const [tracks, setTracks] = useState<readonly Track[]>(initialCollection?.previewTracks ?? []);
  const [isLoading, setIsLoading] = useState(initialCollection === null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: profileId, familyMode, hideLiveRecordings, and reloadNonce intentionally refetch the server-computed collection.
  useEffect(() => {
    if (!isOnline) {
      setIsLoading(false);
      return;
    }
    const controller = new AbortController();
    setIsLoading(true);
    setErrorMessage(null);

    void defaultApiClient
      .getEditorialCollection(collectionId, {}, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) {
          return;
        }
        setCollection(response.collection);
        setTracks(response.tracks);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setIsLoading(false);
        setErrorMessage(err instanceof Error ? err.message : "Failed to load collection");
      });

    return () => {
      controller.abort();
    };
  }, [collectionId, familyMode, hideLiveRecordings, isOnline, profileId, reloadNonce]);

  const title = collection?.title ?? initialCollection?.title ?? FALLBACK_TITLES[collectionId];
  const subtitle = collection?.subtitle ?? initialCollection?.subtitle ?? "Personalized for you";
  const paletteKey =
    collection?.paletteKey ?? initialCollection?.paletteKey ?? FALLBACK_PALETTES[collectionId];
  const artistNames = collection?.artistNames ?? initialCollection?.artistNames ?? [];
  const roster = formatEditorialArtistRoster(artistNames, subtitle);

  const totalDurationSeconds = useMemo(
    () => tracks.reduce((sum, track) => sum + track.durationSeconds, 0),
    [tracks],
  );

  const contextSource: PlaybackContextSource = useMemo(
    () => ({ kind: "library", label: title }),
    [title],
  );

  const handlePreferenceChange = (track: Track, next: Preference): void => {
    setTracks((prev) =>
      prev.map((item) => (item.id === track.id ? { ...item, preference: next } : item)),
    );
    onPreferenceChange(track, next);
  };

  return (
    <div className="panel-scroll editorial-collection-view" aria-label={title}>
      <header className={`editorial-collection-hero editorial-mesh--${paletteKey}`}>
        <div className="editorial-poster-mesh" aria-hidden="true" />
        <div className="editorial-poster-silk" aria-hidden="true" />
        <div className="editorial-collection-hero-dissolve" aria-hidden="true" />

        <div className="editorial-collection-hero-inner">
          <div className="editorial-collection-hero-top">
            <button
              type="button"
              className="btn-secondary editorial-collection-back-btn"
              onClick={onBack}
            >
              <ArrowLeft size={16} aria-hidden="true" />
              <span>Home</span>
            </button>

            <span className="editorial-collection-brand-pill" aria-hidden="true">
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <rect x="1.5" y="6" width="2" height="4" rx="1" fill="currentColor" />
                <rect x="5" y="3" width="2" height="10" rx="1" fill="currentColor" />
                <rect x="8.5" y="1.5" width="2" height="13" rx="1" fill="currentColor" />
                <rect x="12" y="4.5" width="2" height="7" rx="1" fill="currentColor" />
              </svg>
              <span>hum · Made for You</span>
            </span>
          </div>

          <div className="editorial-collection-hero-meta">
            <h1 className="editorial-collection-title">{title}</h1>
            <p className="editorial-collection-subtitle">{subtitle}</p>
            {artistNames.length >= 2 ? (
              <p className="editorial-collection-roster">{roster}</p>
            ) : null}
            <p className="editorial-collection-stats">
              {tracks.length} {tracks.length === 1 ? "track" : "tracks"}
              {tracks.length > 0 ? ` · ${formatDuration(totalDurationSeconds)}` : ""}
            </p>
          </div>

          <div className="editorial-collection-actions">
            <button
              type="button"
              className="btn-primary editorial-collection-action-btn"
              disabled={tracks.length === 0}
              onClick={() => {
                const first = tracks[0];
                if (first) {
                  onPlayTrack(first, tracks, contextSource);
                }
              }}
            >
              <Play size={16} fill="currentColor" aria-hidden="true" />
              <span>Play</span>
            </button>

            <button
              type="button"
              className="btn-secondary editorial-collection-action-btn"
              disabled={tracks.length === 0}
              onClick={() => onShuffleTracks(tracks, contextSource)}
            >
              <Shuffle size={15} aria-hidden="true" />
              <span>Shuffle</span>
            </button>

            <button
              type="button"
              className="btn-secondary editorial-collection-action-btn"
              disabled={tracks.length === 0 || isFlowOrdering}
              onClick={() => onPlayFlowOrder(tracks, contextSource)}
            >
              {isFlowOrdering ? (
                <Loader2 size={15} className="editorial-poster-spinner" aria-hidden="true" />
              ) : (
                <Sparkles size={15} aria-hidden="true" />
              )}
              <span>Flow Order</span>
            </button>
          </div>
        </div>
      </header>

      <div className="editorial-collection-body">
        {errorMessage && tracks.length === 0 ? (
          <section className="home-empty-state" role="alert">
            <p className="empty-title">Could not load {title}</p>
            <p className="empty-subtitle">{errorMessage}</p>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setReloadNonce((prev) => prev + 1)}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Retry</span>
            </button>
          </section>
        ) : isLoading && tracks.length === 0 ? (
          <div className="editorial-collection-loading" aria-busy="true">
            <Loader2 size={22} className="editorial-poster-spinner" aria-hidden="true" />
            <span>Loading {title}…</span>
          </div>
        ) : tracks.length === 0 ? (
          <section className="home-empty-state">
            <p className="empty-title">No playable tracks yet</p>
            <p className="empty-subtitle">
              Keep listening to build your personal {title} collection.
            </p>
          </section>
        ) : (
          <BrowseDetailTrackList
            tracks={tracks}
            showTrackNumbers={true}
            useSequentialRank={true}
            alwaysShowArtwork={true}
            showAlbumColumn={true}
            activeTrackId={activeTrackId}
            isPlaying={isPlaying}
            isOnline={isOnline}
            onPlayTrack={(track, contextTracks) => onPlayTrack(track, contextTracks, contextSource)}
            onTogglePlayPause={onTogglePlayPause}
            onPreferenceChange={handlePreferenceChange}
            onToggleVibe={onToggleVibe}
            onEditMetadata={onEditMetadata}
            onPlayTrackNext={onPlayTrackNext}
            onEnqueueTrack={onEnqueueTrack}
            onStartRadio={onStartRadio}
            onAddToPlaylist={onAddToPlaylist}
            onNavigateToArtist={onNavigateToArtist}
            onNavigateToAlbum={onNavigateToAlbum}
          />
        )}
      </div>
    </div>
  );
}
