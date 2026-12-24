import {
  type EditorialCollectionId,
  EditorialCollectionIdSchema,
  type VibeId,
  VibeIdSchema,
} from "@hum/domain";
import type { NavigationSection } from "../components/Sidebar";
import type { LibraryBrowseMode } from "./library-browse-state";

export type AppRoute =
  | { readonly kind: "home" }
  | { readonly kind: "collection"; readonly id: EditorialCollectionId }
  | { readonly kind: "library"; readonly tab: LibraryBrowseMode }
  | { readonly kind: "album"; readonly album: string; readonly artist: string | null }
  | { readonly kind: "artist"; readonly name: string }
  | { readonly kind: "playlists" }
  | { readonly kind: "playlist"; readonly id: string }
  | { readonly kind: "smart-playlist"; readonly id: string }
  | { readonly kind: "vibe"; readonly id: VibeId }
  | { readonly kind: "recap" }
  | { readonly kind: "offline" }
  | { readonly kind: "settings" }
  | { readonly kind: "queue" }
  | { readonly kind: "liked" }
  | { readonly kind: "disliked" }
  | { readonly kind: "tags"; readonly tag: string | null };

/**
 * Encodes a dynamic route segment so dots (`.`) and slashes (`/`) never
 * collide with Hono static-asset extension checks or path-segment splitting.
 */
export function encodeRouteSegment(value: string): string {
  return encodeURIComponent(value)
    .replaceAll(".", "%252E")
    .replaceAll("%2F", "%252F")
    .replaceAll("%2f", "%252F");
}

export function decodeRouteSegment(raw: string): string {
  try {
    const firstPass = decodeURIComponent(raw);
    return firstPass.replace(/%2e/gi, ".").replace(/%2f/gi, "/");
  } catch {
    return raw;
  }
}

function parseLibraryTab(searchParams: URLSearchParams): LibraryBrowseMode {
  const raw = searchParams.get("tab");
  if (raw === "artists" || raw === "tracks" || raw === "albums") {
    return raw;
  }
  return "albums";
}

export function parseAppRoute(pathname: string, search = ""): AppRoute {
  const normalizedPath = pathname.replace(/\/+$/, "") || "/";
  const segments = normalizedPath.split("/").filter((part) => part.length > 0);
  const searchParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);

  const head = segments[0];
  const second = segments[1];

  if (!head || head === "home") {
    return { kind: "home" };
  }

  if (head === "collections") {
    if (second) {
      const parsed = EditorialCollectionIdSchema.safeParse(decodeRouteSegment(second).trim());
      if (parsed.success) {
        return { kind: "collection", id: parsed.data };
      }
    }
    return { kind: "home" };
  }

  if (head === "library") {
    return { kind: "library", tab: parseLibraryTab(searchParams) };
  }

  if (head === "albums" && second) {
    const album = decodeRouteSegment(second).trim();
    if (album.length > 0) {
      const rawArtist = searchParams.get("artist");
      const artist = rawArtist && rawArtist.trim().length > 0 ? rawArtist.trim() : null;
      return { kind: "album", album, artist };
    }
    return { kind: "library", tab: "albums" };
  }

  if (head === "artists" && second) {
    const name = decodeRouteSegment(second).trim();
    if (name.length > 0) {
      return { kind: "artist", name };
    }
    return { kind: "library", tab: "artists" };
  }

  if (head === "playlists") {
    if (second) {
      const id = decodeRouteSegment(second).trim();
      if (id.length > 0) {
        return { kind: "playlist", id };
      }
    }
    return { kind: "playlists" };
  }

  if (head === "smart-playlists") {
    if (second) {
      const id = decodeRouteSegment(second).trim();
      if (id.length > 0) {
        return { kind: "smart-playlist", id };
      }
    }
    return { kind: "playlists" };
  }

  if (head === "vibes") {
    if (second) {
      const parsed = VibeIdSchema.safeParse(decodeRouteSegment(second).trim());
      if (parsed.success) {
        return { kind: "vibe", id: parsed.data };
      }
    }
    return { kind: "playlists" };
  }

  if (head === "recap") {
    return { kind: "recap" };
  }

  if (head === "offline") {
    return { kind: "offline" };
  }

  if (head === "settings" || head === "folders" || head === "library-roots") {
    return { kind: "settings" };
  }

  if (head === "queue") {
    return { kind: "queue" };
  }

  if (head === "liked") {
    return { kind: "liked" };
  }

  if (head === "disliked") {
    return { kind: "disliked" };
  }

  if (head === "tags") {
    const tag = second ? decodeRouteSegment(second).trim() : "";
    return { kind: "tags", tag: tag.length > 0 ? tag : null };
  }

  return { kind: "home" };
}

export function formatAppRoute(route: AppRoute): string {
  switch (route.kind) {
    case "home":
      return "/";
    case "collection":
      return `/collections/${route.id}`;
    case "library":
      return route.tab === "albums" ? "/library" : `/library?tab=${route.tab}`;
    case "album": {
      const base = `/albums/${encodeRouteSegment(route.album)}`;
      return route.artist ? `${base}?artist=${encodeURIComponent(route.artist)}` : base;
    }
    case "artist":
      return `/artists/${encodeRouteSegment(route.name)}`;
    case "playlists":
      return "/playlists";
    case "playlist":
      return `/playlists/${encodeRouteSegment(route.id)}`;
    case "smart-playlist":
      return `/smart-playlists/${encodeRouteSegment(route.id)}`;
    case "vibe":
      return `/vibes/${route.id}`;
    case "recap":
      return "/recap";
    case "offline":
      return "/offline";
    case "settings":
      return "/settings";
    case "queue":
      return "/queue";
    case "liked":
      return "/liked";
    case "disliked":
      return "/disliked";
    case "tags":
      return route.tag ? `/tags/${encodeRouteSegment(route.tag)}` : "/tags";
  }
}

export interface RouteStateSnapshot {
  readonly activeSection: NavigationSection;
  readonly selectedEditorialCollectionId: EditorialCollectionId | null;
  readonly selectedTag: string | null;
  readonly libraryBrowseMode: LibraryBrowseMode;
  readonly selectedAlbum: { readonly album: string; readonly artist: string | null } | null;
  readonly selectedArtistName: string | null;
  readonly selectedPlaylistId: string | null;
  readonly selectedSmartPlaylistId: string | null;
  readonly selectedVibeId: VibeId | null;
}

export function deriveAppRouteFromState(state: RouteStateSnapshot): AppRoute {
  switch (state.activeSection) {
    case "home":
      if (state.selectedEditorialCollectionId) {
        return { kind: "collection", id: state.selectedEditorialCollectionId };
      }
      return { kind: "home" };
    case "library":
      if (state.selectedTag) {
        return { kind: "tags", tag: state.selectedTag };
      }
      if (state.selectedAlbum) {
        return {
          kind: "album",
          album: state.selectedAlbum.album,
          artist: state.selectedAlbum.artist,
        };
      }
      if (state.selectedArtistName) {
        return { kind: "artist", name: state.selectedArtistName };
      }
      return { kind: "library", tab: state.libraryBrowseMode };
    case "smart-playlists":
      if (state.selectedPlaylistId) {
        return { kind: "playlist", id: state.selectedPlaylistId };
      }
      if (state.selectedSmartPlaylistId) {
        return { kind: "smart-playlist", id: state.selectedSmartPlaylistId };
      }
      if (state.selectedVibeId) {
        return { kind: "vibe", id: state.selectedVibeId };
      }
      return { kind: "playlists" };
    case "recap":
      return { kind: "recap" };
    case "offline":
      return { kind: "offline" };
    case "settings":
      return { kind: "settings" };
    case "queue":
      return { kind: "queue" };
    case "liked":
      return { kind: "liked" };
    case "disliked":
      return { kind: "disliked" };
    case "tags":
      return { kind: "tags", tag: state.selectedTag };
  }
}

export function getInitialSectionFromRoute(route: AppRoute): NavigationSection {
  switch (route.kind) {
    case "home":
    case "collection":
      return "home";
    case "library":
    case "album":
    case "artist":
      return "library";
    case "playlists":
    case "playlist":
    case "smart-playlist":
    case "vibe":
      return "smart-playlists";
    case "recap":
      return "recap";
    case "offline":
      return "offline";
    case "settings":
      return "settings";
    case "queue":
      return "queue";
    case "liked":
      return "liked";
    case "disliked":
      return "disliked";
    case "tags":
      return "tags";
  }
}
