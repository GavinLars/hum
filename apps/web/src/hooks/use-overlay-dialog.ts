import { type RefObject, useEffect, useRef } from "react";

interface OverlayEntry {
  readonly id: number;
  readonly onEscape: () => void;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

let nextOverlayId = 1;
const overlayStack: OverlayEntry[] = [];
let globalKeydownAttached = false;

function handleGlobalEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || overlayStack.length === 0) {
    return;
  }
  const top = overlayStack[overlayStack.length - 1];
  if (!top) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  top.onEscape();
}

function syncGlobalEscapeListener(): void {
  if (typeof window === "undefined") {
    return;
  }
  if (overlayStack.length > 0 && !globalKeydownAttached) {
    window.addEventListener("keydown", handleGlobalEscape, true);
    globalKeydownAttached = true;
  } else if (overlayStack.length === 0 && globalKeydownAttached) {
    window.removeEventListener("keydown", handleGlobalEscape, true);
    globalKeydownAttached = false;
  }
}

export function pushEscapeLayer(onEscape: () => void): () => void {
  const id = nextOverlayId;
  nextOverlayId += 1;
  overlayStack.push({ id, onEscape });
  syncGlobalEscapeListener();

  return () => {
    const idx = overlayStack.findIndex((entry) => entry.id === id);
    if (idx >= 0) {
      overlayStack.splice(idx, 1);
      syncGlobalEscapeListener();
    }
  };
}

export function getActiveEscapeLayerCount(): number {
  return overlayStack.length;
}

export function dispatchTopEscapeForTest(): boolean {
  const top = overlayStack[overlayStack.length - 1];
  if (!top) {
    return false;
  }
  top.onEscape();
  return true;
}

/**
 * Registers an overlay/sheet/popover on the global LIFO Escape stack so pressing
 * Escape dismisses ONLY the topmost open layer.
 */
export function useEscapeLayer(active: boolean, onEscape: () => void): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active) {
      return;
    }
    return pushEscapeLayer(() => {
      onEscapeRef.current();
    });
  }, [active]);
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") {
      return false;
    }
    if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") {
      return false;
    }
    return true;
  });
}

/**
 * Traps Tab/Shift+Tab keyboard focus inside an active modal/dialog container
 * and restores focus to the previously active element when closed.
 */
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active || typeof document === "undefined") {
      return;
    }
    const previousActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusInitial = (): void => {
      const container = containerRef.current;
      if (!container) {
        return;
      }
      if (container.contains(document.activeElement)) {
        return;
      }
      const focusables = getFocusableElements(container);
      const first = focusables[0];
      if (first) {
        first.focus({ preventScroll: true });
      } else {
        if (!container.hasAttribute("tabindex")) {
          container.setAttribute("tabindex", "-1");
        }
        container.focus({ preventScroll: true });
      }
    };

    const rafId =
      typeof requestAnimationFrame === "function" ? requestAnimationFrame(focusInitial) : null;
    if (rafId === null) {
      focusInitial();
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab") {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      // If a higher overlay is open on top of this dialog, don't hijack its Tab focus.
      if (
        document.activeElement instanceof Node &&
        !container.contains(document.activeElement) &&
        overlayStack.length > 1
      ) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const current = document.activeElement;
      if (event.shiftKey) {
        if (current === first || !container.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !container.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      document.removeEventListener("keydown", handleKeyDown);
      if (previousActive?.isConnected) {
        previousActive.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef]);
}
