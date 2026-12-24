import { describe, expect, it } from "vitest";
import {
  type AppRoute,
  decodeRouteSegment,
  deriveAppRouteFromState,
  encodeRouteSegment,
  formatAppRoute,
  getInitialSectionFromRoute,
  parseAppRoute,
} from "./app-routes";

describe("app-routes", () => {
  it("parses and formats all canonical application routes", () => {
    const cases: ReadonlyArray<{ readonly url: string; readonly route: AppRoute }> = [
      { url: "/", route: { kind: "home" } },
      { url: "/collections/heavy-rotation", route: { kind: "collection", id: "heavy-rotation" } },
      { url: "/collections/your-essentials", route: { kind: "collection", id: "your-essentials" } },
      { url: "/collections/unheard-gems", route: { kind: "collection", id: "unheard-gems" } },
      { url: "/library", route: { kind: "library", tab: "albums" } },
      { url: "/library?tab=artists", route: { kind: "library", tab: "artists" } },
      { url: "/library?tab=tracks", route: { kind: "library", tab: "tracks" } },
      { url: "/albums/Meteora", route: { kind: "album", album: "Meteora", artist: null } },
      {
        url: "/albums/Meteora?artist=Linkin%20Park",
        route: { kind: "album", album: "Meteora", artist: "Linkin Park" },
      },
      { url: "/artists/Linkin%20Park", route: { kind: "artist", name: "Linkin Park" } },
      { url: "/playlists", route: { kind: "playlists" } },
      { url: "/playlists/pl-123", route: { kind: "playlist", id: "pl-123" } },
      { url: "/smart-playlists/sp-456", route: { kind: "smart-playlist", id: "sp-456" } },
      { url: "/vibes/late-night", route: { kind: "vibe", id: "late-night" } },
      { url: "/recap", route: { kind: "recap" } },
      { url: "/offline", route: { kind: "offline" } },
      { url: "/settings", route: { kind: "settings" } },
      { url: "/queue", route: { kind: "queue" } },
      { url: "/liked", route: { kind: "liked" } },
      { url: "/disliked", route: { kind: "disliked" } },
      { url: "/tags", route: { kind: "tags", tag: null } },
      { url: "/tags/chill", route: { kind: "tags", tag: "chill" } },
    ];

    for (const entry of cases) {
      const parsedUrl = new URL(entry.url, "http://localhost");
      expect(parseAppRoute(parsedUrl.pathname, parsedUrl.search)).toEqual(entry.route);
      expect(formatAppRoute(entry.route)).toBe(entry.url);
    }
  });

  it("handles root slash, legacy aliases, and unknown paths gracefully", () => {
    expect(parseAppRoute("/")).toEqual({ kind: "home" });
    expect(parseAppRoute("/home")).toEqual({ kind: "home" });
    expect(parseAppRoute("/folders")).toEqual({ kind: "settings" });
    expect(parseAppRoute("/vibes/nonexistent")).toEqual({ kind: "playlists" });
    expect(parseAppRoute("/collections/nonexistent")).toEqual({ kind: "home" });
    expect(parseAppRoute("/unknown/path")).toEqual({ kind: "home" });
  });

  it("encodes dots and slashes safely for Hono static-asset SPA fallback", () => {
    const artistEncoded = encodeRouteSegment("Dr. Dre");
    expect(artistEncoded).not.toContain(".");
    // Simulates Hono decodeURIComponent(rawPathname) once on the server
    expect(decodeURIComponent(artistEncoded)).not.toContain(".");
    expect(decodeRouteSegment(artistEncoded)).toBe("Dr. Dre");

    const slashEncoded = encodeRouteSegment("AC/DC");
    expect(decodeURIComponent(slashEncoded)).not.toContain("/");
    expect(decodeRouteSegment(slashEncoded)).toBe("AC/DC");

    const albumUrl = formatAppRoute({ kind: "album", album: "Vol. 2 / Live", artist: "Dr. Dre" });
    const parsedUrl = new URL(albumUrl, "http://localhost");
    expect(decodeURIComponent(parsedUrl.pathname)).not.toContain(".");
    expect(parseAppRoute(parsedUrl.pathname, parsedUrl.search)).toEqual({
      kind: "album",
      album: "Vol. 2 / Live",
      artist: "Dr. Dre",
    });

    // Regression: literal '%' combined with '.' or '/' must not throw URIError on decode.
    const pctAlbumUrl = formatAppRoute({
      kind: "album",
      album: "Vol. 1 (50% / 50%)",
      artist: "100% R.E.M.",
    });
    const parsedPctUrl = new URL(pctAlbumUrl, "http://localhost");
    expect(decodeURIComponent(parsedPctUrl.pathname)).not.toContain(".");
    expect(parseAppRoute(parsedPctUrl.pathname, parsedPctUrl.search)).toEqual({
      kind: "album",
      album: "Vol. 1 (50% / 50%)",
      artist: "100% R.E.M.",
    });
  });

  it("derives AppRoute from view state and maps back to NavigationSection", () => {
    const route = deriveAppRouteFromState({
      activeSection: "library",
      selectedEditorialCollectionId: null,
      selectedTag: null,
      libraryBrowseMode: "albums",
      selectedAlbum: { album: "Hybrid Theory", artist: "Linkin Park" },
      selectedArtistName: null,
      selectedPlaylistId: null,
      selectedSmartPlaylistId: null,
      selectedVibeId: null,
    });
    expect(route).toEqual({ kind: "album", album: "Hybrid Theory", artist: "Linkin Park" });
    expect(getInitialSectionFromRoute(route)).toBe("library");

    const collectionRoute = deriveAppRouteFromState({
      activeSection: "home",
      selectedEditorialCollectionId: "your-essentials",
      selectedTag: null,
      libraryBrowseMode: "albums",
      selectedAlbum: null,
      selectedArtistName: null,
      selectedPlaylistId: null,
      selectedSmartPlaylistId: null,
      selectedVibeId: null,
    });
    expect(collectionRoute).toEqual({ kind: "collection", id: "your-essentials" });
    expect(getInitialSectionFromRoute(collectionRoute)).toBe("home");
  });
});
