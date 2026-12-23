import type { Lyrics, Preference, Track, VibeId } from "@hum/domain";
import { useCallback, useEffect, useState } from "react";
import type { EqualizerController } from "../hooks/use-equalizer";
import type { AudioPlayerController } from "../player/use-audio-player";
import { DesktopExpandedPlayer } from "./DesktopExpandedPlayer";
import { DesktopLyricsPanel } from "./DesktopLyricsPanel";
import { EqualizerDrawer } from "./EqualizerDrawer";
import { MobileNowPlaying } from "./MobileNowPlaying";
import { PlayerBar } from "./PlayerBar";
import { QueueUndoToast } from "./QueueUndoToast";

export interface PlaybackChromeProps {
  readonly player: AudioPlayerController;
  readonly eq: EqualizerController;
  readonly isOnline: boolean;
  readonly isAuthenticated: boolean;
  readonly isAdmin?: boolean | undefined;
  readonly mobileSheetExpanded: boolean;
  readonly desktopLyricsOpen: boolean;
  readonly eqOpen: boolean;
  readonly getCachedLyrics: (trackId: string) => Promise<Lyrics | null>;
  readonly onMobileSheetExpandedChange: (expanded: boolean) => void;
  readonly onToggleDesktopLyrics: () => void;
  readonly onCloseDesktopLyrics: () => void;
  readonly onToggleEq: () => void;
  readonly onOpenEq: () => void;
  readonly onCloseEq: () => void;
  readonly onPreferenceChange: (track: Track, nextPreference: Preference) => void;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onEditMetadata?: ((track: Track) => void) | undefined;
  readonly onAddToPlaylist?: ((track: Track) => void) | undefined;
  readonly onSaveQueueAsPlaylist?: ((tracks: readonly Track[]) => void) | undefined;
  readonly onOpenQueue: () => void;
  readonly onPlayWhenEmpty?: (() => void) | undefined;
  readonly onNavigateToArtist?: ((artistName: string) => void) | undefined;
  readonly onNavigateToAlbum?: ((albumName: string, artist?: string | null) => void) | undefined;
}

/**
 * Shared persistent playback chrome (desktop PlayerBar, DesktopLyricsPanel,
 * MobileNowPlaying sheet, and EqualizerDrawer) rendered identically by both
 * the online App shell and the cold-start OfflineLocalShell.
 */
export function PlaybackChrome({
  player,
  eq,
  isOnline,
  isAuthenticated,
  isAdmin = false,
  mobileSheetExpanded,
  desktopLyricsOpen,
  eqOpen,
  getCachedLyrics,
  onMobileSheetExpandedChange,
  onToggleDesktopLyrics,
  onCloseDesktopLyrics,
  onToggleEq,
  onOpenEq,
  onCloseEq,
  onPreferenceChange,
  onToggleVibe,
  onEditMetadata,
  onAddToPlaylist,
  onSaveQueueAsPlaylist,
  onOpenQueue,
  onPlayWhenEmpty,
  onNavigateToArtist,
  onNavigateToAlbum,
}: PlaybackChromeProps): React.JSX.Element {
  const [desktopExpandedOpen, setDesktopExpandedOpen] = useState(false);
  const hasCurrentTrack = player.currentTrack !== null;

  useEffect(() => {
    if (!hasCurrentTrack) {
      setDesktopExpandedOpen(false);
    }
  }, [hasCurrentTrack]);

  const handleToggleDesktopExpanded = useCallback((): void => {
    if (!hasCurrentTrack) {
      return;
    }
    if (!desktopExpandedOpen && desktopLyricsOpen) {
      onCloseDesktopLyrics();
    }
    setDesktopExpandedOpen((prev) => !prev);
  }, [desktopExpandedOpen, desktopLyricsOpen, hasCurrentTrack, onCloseDesktopLyrics]);

  const handleCloseDesktopExpanded = useCallback((): void => {
    setDesktopExpandedOpen(false);
  }, []);

  const handleNavigateToArtistFromChrome = useCallback(
    (artistName: string): void => {
      setDesktopExpandedOpen(false);
      onMobileSheetExpandedChange(false);
      onCloseDesktopLyrics();
      onCloseEq();
      onNavigateToArtist?.(artistName);
    },
    [onCloseDesktopLyrics, onCloseEq, onMobileSheetExpandedChange, onNavigateToArtist],
  );

  const handleNavigateToAlbumFromChrome = useCallback(
    (albumName: string, artist?: string | null): void => {
      setDesktopExpandedOpen(false);
      onMobileSheetExpandedChange(false);
      onCloseDesktopLyrics();
      onCloseEq();
      onNavigateToAlbum?.(albumName, artist);
    },
    [onCloseDesktopLyrics, onCloseEq, onMobileSheetExpandedChange, onNavigateToAlbum],
  );

  const canNavigateToArtist = onNavigateToArtist ? handleNavigateToArtistFromChrome : undefined;
  const canNavigateToAlbum = onNavigateToAlbum ? handleNavigateToAlbumFromChrome : undefined;

  return (
    <>
      <PlayerBar
        player={player}
        lyricsOpen={desktopLyricsOpen}
        onToggleLyrics={onToggleDesktopLyrics}
        eqOpen={eqOpen}
        eqEnabled={eq.enabled}
        eqProfileName={eq.activeProfile.name}
        onToggleEq={onToggleEq}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        isOnline={isOnline}
        onEditMetadata={onEditMetadata}
        onAddToPlaylist={onAddToPlaylist}
        onOpenQueue={onOpenQueue}
        onPlayWhenEmpty={onPlayWhenEmpty}
        onNavigateToArtist={canNavigateToArtist}
        onNavigateToAlbum={canNavigateToAlbum}
        expandedPlayerOpen={desktopExpandedOpen}
        onToggleExpandedPlayer={handleToggleDesktopExpanded}
      />

      <DesktopExpandedPlayer
        open={desktopExpandedOpen}
        player={player}
        eqOpen={eqOpen}
        eqEnabled={eq.enabled}
        eqProfileName={eq.activeProfile.name}
        isOnline={isOnline}
        isAuthenticated={isAuthenticated}
        isAdmin={isAdmin}
        getCachedLyrics={getCachedLyrics}
        onClose={handleCloseDesktopExpanded}
        onToggleEq={onToggleEq}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        onEditMetadata={onEditMetadata}
        onAddToPlaylist={onAddToPlaylist}
        onSaveQueueAsPlaylist={onSaveQueueAsPlaylist}
        onNavigateToArtist={canNavigateToArtist}
        onNavigateToAlbum={canNavigateToAlbum}
      />

      <DesktopLyricsPanel
        open={desktopLyricsOpen}
        player={player}
        isOnline={isOnline}
        isAuthenticated={isAuthenticated}
        isAdmin={isAdmin}
        getCachedLyrics={getCachedLyrics}
        onClose={onCloseDesktopLyrics}
      />

      <MobileNowPlaying
        player={player}
        expanded={mobileSheetExpanded}
        onExpandedChange={onMobileSheetExpandedChange}
        onPreferenceChange={onPreferenceChange}
        onToggleVibe={onToggleVibe}
        onEditMetadata={onEditMetadata}
        onAddToPlaylist={onAddToPlaylist}
        onSaveQueueAsPlaylist={onSaveQueueAsPlaylist}
        onOpenQueue={onOpenQueue}
        eqEnabled={eq.enabled}
        eqProfileName={eq.activeProfile.name}
        onOpenEq={onOpenEq}
        isOnline={isOnline}
        isAuthenticated={isAuthenticated}
        isAdmin={isAdmin}
        getCachedLyrics={getCachedLyrics}
        onNavigateToArtist={canNavigateToArtist}
        onNavigateToAlbum={canNavigateToAlbum}
      />

      <EqualizerDrawer
        open={eqOpen}
        eq={eq}
        currentTrack={player.currentTrack}
        isAuthenticated={isAuthenticated}
        isAdmin={isAdmin}
        isOnline={isOnline}
        onClose={onCloseEq}
      />

      <QueueUndoToast
        action={player.undoAction}
        onUndo={player.undoQueueChange}
        onDismiss={player.dismissUndoAction}
      />
    </>
  );
}
