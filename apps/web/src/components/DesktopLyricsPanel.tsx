import type { Lyrics } from "@hum/domain";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTrackLyrics } from "../hooks/use-track-lyrics";
import { getCanonicalArtworkCacheKey } from "../offline/sw-constants";
import type { AudioPlayerController } from "../player/use-audio-player";
import { SyncedLyricsView } from "./SyncedLyricsView";
import { TrackArtwork } from "./TrackArtwork";

export interface DesktopLyricsPanelProps {
  readonly open: boolean;
  readonly player: AudioPlayerController;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly getCachedLyrics?: ((trackId: string) => Promise<Lyrics | null>) | undefined;
  readonly onClose: () => void;
}

export function DesktopLyricsPanel({
  open,
  player,
  isOnline,
  isAuthenticated,
  getCachedLyrics,
  onClose,
}: DesktopLyricsPanelProps): React.JSX.Element | null {
  const { currentTrack, isPlaying, currentTime, seekTo } = player;
  const [failedBackdropHash, setFailedBackdropHash] = useState<string | null>(null);

  const lyricsState = useTrackLyrics({
    trackId: currentTrack?.id ?? null,
    enabled: open && currentTrack !== null,
    isOnline,
    isAuthenticated,
    getCachedLyrics,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, open]);

  if (!open || !currentTrack) {
    return null;
  }

  const artworkHash = currentTrack.artworkHash;
  const showAmbientArtwork = artworkHash !== null && failedBackdropHash !== artworkHash;

  return (
    <aside className="desktop-lyrics-panel" aria-label="Synced lyrics panel">
      <div className="desktop-lyrics-backdrop" aria-hidden="true">
        {showAmbientArtwork ? (
          <img
            key={artworkHash}
            src={getCanonicalArtworkCacheKey(artworkHash)}
            alt=""
            decoding="async"
            className="desktop-lyrics-ambient-img"
            onError={() => {
              setFailedBackdropHash(artworkHash);
            }}
          />
        ) : (
          <div className="desktop-lyrics-ambient-fallback" />
        )}
        <div className="desktop-lyrics-ambient-scrim" />
      </div>

      <div className="desktop-lyrics-content">
        <header className="desktop-lyrics-header">
          <div className="desktop-lyrics-track">
            <TrackArtwork
              artworkHash={artworkHash}
              title={currentTrack.metadata.title}
              variant="mini"
              isPlaying={isPlaying}
            />
            <div className="desktop-lyrics-meta">
              <div className="desktop-lyrics-title" title={currentTrack.metadata.title}>
                {currentTrack.metadata.title}
              </div>
              <div className="desktop-lyrics-artist">
                {currentTrack.metadata.artist ?? "Unknown Artist"}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close Lyrics"
            title="Close Lyrics"
          >
            <X size={18} />
          </button>
        </header>

        <SyncedLyricsView
          state={lyricsState}
          currentTime={currentTime}
          getCurrentAudioTime={player.getCurrentAudioTime}
          isPlaying={isPlaying}
          onSeekTo={seekTo}
          variant="desktop"
          track={currentTrack}
          canFixLyrics={isOnline && isAuthenticated}
        />
      </div>
    </aside>
  );
}
