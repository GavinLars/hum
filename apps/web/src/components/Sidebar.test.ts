import { describe, expect, it } from "vitest";
import { type NavigationSection, resolveActiveSidebarItem } from "./Sidebar.js";

describe("Sidebar active highlight resolution", () => {
  it("highlights exactly one destination when switching from Recap to Offline Bundles or Queue", () => {
    expect(
      resolveActiveSidebarItem({
        activeSection: "recap",
        selectedTag: null,
        selectedPlaylistId: null,
        selectedSmartPlaylistId: null,
      }),
    ).toEqual({ kind: "section", section: "recap" });

    // Even if stale playlist/tag IDs are passed, Offline Bundles is the sole active destination.
    expect(
      resolveActiveSidebarItem({
        activeSection: "offline",
        selectedTag: "gym",
        selectedPlaylistId: "pl-1",
        selectedSmartPlaylistId: "sp-1",
      }),
    ).toEqual({ kind: "section", section: "offline" });

    expect(
      resolveActiveSidebarItem({
        activeSection: "queue",
        selectedTag: "late-night",
        selectedPlaylistId: null,
        selectedSmartPlaylistId: "sp-unheard",
      }),
    ).toEqual({ kind: "section", section: "queue" });
  });

  it("never highlights two playlists or smart playlists simultaneously", () => {
    expect(
      resolveActiveSidebarItem({
        activeSection: "smart-playlists",
        selectedTag: null,
        selectedPlaylistId: "pl-1",
        selectedSmartPlaylistId: "sp-1",
      }),
    ).toEqual({ kind: "playlist", playlistId: "pl-1" });

    expect(
      resolveActiveSidebarItem({
        activeSection: "smart-playlists",
        selectedTag: null,
        selectedPlaylistId: null,
        selectedSmartPlaylistId: "sp-unheard",
      }),
    ).toEqual({ kind: "smart-playlist", smartPlaylistId: "sp-unheard" });

    expect(
      resolveActiveSidebarItem({
        activeSection: "smart-playlists",
        selectedTag: null,
        selectedPlaylistId: null,
        selectedSmartPlaylistId: null,
      }),
    ).toEqual({ kind: "none" });
  });

  it("highlights a Tag only when activeSection is tags", () => {
    expect(
      resolveActiveSidebarItem({
        activeSection: "tags",
        selectedTag: "ambient",
        selectedPlaylistId: null,
        selectedSmartPlaylistId: null,
      }),
    ).toEqual({ kind: "tag", tagName: "ambient" });

    expect(
      resolveActiveSidebarItem({
        activeSection: "tags",
        selectedTag: null,
        selectedPlaylistId: null,
        selectedSmartPlaylistId: null,
      }),
    ).toEqual({ kind: "section", section: "library" });

    const nonTagSections: readonly NavigationSection[] = [
      "home",
      "library",
      "recap",
      "liked",
      "disliked",
      "settings",
      "offline",
      "queue",
    ];
    for (const section of nonTagSections) {
      expect(
        resolveActiveSidebarItem({
          activeSection: section,
          selectedTag: "ambient",
          selectedPlaylistId: null,
          selectedSmartPlaylistId: null,
        }),
      ).toEqual({ kind: "section", section });
    }
  });
});
