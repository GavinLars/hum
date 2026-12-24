import type { AlbumSummary } from "@hum/domain";

export type ArtistReleaseKind = "Album" | "EP" | "Single";

export interface SplitArtistDiscographyResult {
  readonly latestRelease: AlbumSummary | null;
  readonly albums: readonly AlbumSummary[];
  readonly singlesAndEps: readonly AlbumSummary[];
}

const SINGLE_TITLE_PATTERN = /(?:(?:^|\s)-\s*single\b|\(single\)|\[single\]|\bsingle\s+version\b)/i;
const EP_TITLE_PATTERN = /(?:(?:^|\s)-\s*ep\b|\(ep\)|\[ep\]|\bep$)/i;

export function classifyArtistRelease(album: AlbumSummary): ArtistReleaseKind {
  const title = album.album.trim();
  if (SINGLE_TITLE_PATTERN.test(title)) {
    return "Single";
  }
  if (EP_TITLE_PATTERN.test(title)) {
    return "EP";
  }
  if (album.trackCount <= 2) {
    return "Single";
  }
  if (album.trackCount <= 6) {
    return "EP";
  }
  return "Album";
}

function compareReleasesNewestFirst(a: AlbumSummary, b: AlbumSummary): number {
  if (a.year !== null && b.year !== null && a.year !== b.year) {
    return b.year - a.year;
  }
  if (a.year !== null && b.year === null) {
    return -1;
  }
  if (a.year === null && b.year !== null) {
    return 1;
  }
  if (a.trackCount !== b.trackCount) {
    return b.trackCount - a.trackCount;
  }
  return a.album.localeCompare(b.album, undefined, { sensitivity: "base" });
}

export function splitArtistDiscography(
  releases: readonly AlbumSummary[],
): SplitArtistDiscographyResult {
  if (releases.length === 0) {
    return {
      latestRelease: null,
      albums: [],
      singlesAndEps: [],
    };
  }

  const sorted = [...releases].sort(compareReleasesNewestFirst);
  const albums: AlbumSummary[] = [];
  const singlesAndEps: AlbumSummary[] = [];

  for (const release of sorted) {
    if (classifyArtistRelease(release) === "Album") {
      albums.push(release);
    } else {
      singlesAndEps.push(release);
    }
  }

  return {
    latestRelease: sorted[0] ?? null,
    albums,
    singlesAndEps,
  };
}
