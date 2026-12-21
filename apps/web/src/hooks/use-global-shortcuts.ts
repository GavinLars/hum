import { useEffect } from "react";

export interface UseGlobalShortcutsOptions {
  readonly enabled: boolean;
  readonly isAuthenticated: boolean;
  readonly hasCurrentTrack: boolean;
  readonly onTogglePlayPause: () => void;
  readonly onToggleUniversalSearch: () => void;
}

/**
 * Global keyboard shortcuts:
 * - Ctrl+K / Cmd+K: Toggle Universal Search (works even inside inputs)
 * - "/": Open Universal Search (when not typing in an input)
 * - Space: Play/Pause (when not typing in an input)
 */
export function useGlobalShortcuts({
  enabled,
  isAuthenticated,
  hasCurrentTrack,
  onTogglePlayPause,
  onToggleUniversalSearch,
}: UseGlobalShortcutsOptions): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && isAuthenticated) {
        event.preventDefault();
        onToggleUniversalSearch();
        return;
      }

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
        onToggleUniversalSearch();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, hasCurrentTrack, isAuthenticated, onTogglePlayPause, onToggleUniversalSearch]);
}
