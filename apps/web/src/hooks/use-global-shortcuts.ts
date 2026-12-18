import { type RefObject, useEffect } from "react";

export interface UseGlobalShortcutsOptions {
  readonly enabled: boolean;
  readonly isAuthenticated: boolean;
  readonly hasCurrentTrack: boolean;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly onTogglePlayPause: () => void;
}

/**
 * Global keyboard shortcuts: Space to play/pause, "/" to focus search.
 */
export function useGlobalShortcuts({
  enabled,
  isAuthenticated,
  hasCurrentTrack,
  searchInputRef,
  onTogglePlayPause,
}: UseGlobalShortcutsOptions): void {
  useEffect(() => {
    if (!enabled) {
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
        onTogglePlayPause();
      } else if (event.key === "/" && isAuthenticated) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, hasCurrentTrack, isAuthenticated, onTogglePlayPause, searchInputRef]);
}
