import { z } from "zod";
import { parseLrc } from "./lyrics.js";

/**
 * Ranked LRCLIB candidate returned by `GET /api/tracks/:id/lyrics/candidates`.
 */
export const LyricsCandidateSchema = z.strictObject({
  id: z.string().trim().min(1),
  trackName: z.string(),
  artistName: z.string(),
  albumName: z.string().nullable(),
  durationSeconds: z.number().finite().nonnegative().nullable(),
  hasSyncedLyrics: z.boolean(),
  preview: z.string(),
  plainLyrics: z.string().nullable(),
  syncedLrc: z.string().nullable(),
  score: z.number().finite(),
});

export type LyricsCandidate = z.infer<typeof LyricsCandidateSchema>;

export interface LyricsMatchTarget {
  readonly title: string;
  readonly artist: string | null;
  readonly album: string | null;
  readonly durationSeconds: number;
}

export interface RawLrclibCandidate {
  readonly id?: number | string | undefined;
  readonly trackName?: string | null | undefined;
  readonly artistName?: string | null | undefined;
  readonly albumName?: string | null | undefined;
  readonly duration?: number | null | undefined;
  readonly instrumental?: boolean | undefined;
  readonly plainLyrics?: string | null | undefined;
  readonly syncedLyrics?: string | null | undefined;
}

const EDITION_MODIFIERS = [
  "live",
  "remix",
  "acoustic",
  "instrumental",
  "karaoke",
  "sped up",
  "slowed",
  "radio edit",
  "demo",
  "cover",
  "tribute",
  "nightcore",
  "reverb",
  "chopped",
  "8d",
  "clean",
  "explicit",
  "extended",
  "dub",
  "club mix",
  "unplugged",
] as const;

const PARENTHETICAL_RE = /\s*(?:\([^)]*\)|\[[^\]]*\])\s*/g;
const TRAILING_DASH_EDITION_RE =
  /\s+[-–—]\s+(?:remaster(?:ed)?|live|remix|radio edit|single version|album version|acoustic|demo|edit|mix|mono|stereo|bonus track|deluxe|feat\.?|ft\.?).*$/i;
const FEAT_SUFFIX_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;

function normalizeText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Strips parenthetical editions, trailing `- Remastered` suffixes, and `feat.` tags
 * for cleaner LRCLIB fallback searches and core-title comparisons.
 */
export function cleanTitleForLyricsLookup(rawTitle: string): string {
  const withoutParens = rawTitle.replace(PARENTHETICAL_RE, " ");
  const withoutDash = withoutParens.replace(TRAILING_DASH_EDITION_RE, "");
  const withoutFeat = withoutDash.replace(FEAT_SUFFIX_RE, "");
  const collapsed = withoutFeat.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : rawTitle.trim();
}

function tokenize(normalized: string): readonly string[] {
  if (normalized.length === 0) {
    return [];
  }
  return normalized.split(" ").filter((token) => token.length > 0);
}

function computeTokenSimilarity(aNormalized: string, bNormalized: string): number {
  const aTokens = tokenize(aNormalized);
  const bTokens = tokenize(bNormalized);
  if (aTokens.length === 0 || bTokens.length === 0) {
    return 0;
  }
  const aSet = new Set(aTokens);
  const bSet = new Set(bTokens);
  let overlap = 0;
  for (const token of aSet) {
    if (bSet.has(token)) {
      overlap += 1;
    }
  }
  const unionSize = aSet.size + bSet.size - overlap;
  return unionSize > 0 ? overlap / unionSize : 0;
}

function extractPrimaryArtist(rawArtist: string): string {
  const firstSegment = rawArtist.split(
    /\s*(?:,|&|\/|\bx\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b)\s*/i,
  )[0];
  return normalizeText(firstSegment ?? rawArtist);
}

function detectEditionModifiers(rawText: string): ReadonlySet<string> {
  const normalized = normalizeText(rawText);
  const found = new Set<string>();
  for (const modifier of EDITION_MODIFIERS) {
    const padded = ` ${normalized} `;
    if (padded.includes(` ${modifier} `)) {
      found.add(modifier);
    }
  }
  return found;
}

function buildPreviewSnippet(plainLyrics: string | null, syncedPlainText: string): string {
  const source = syncedPlainText.length > 0 ? syncedPlainText : (plainLyrics ?? "");
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const joined = lines.slice(0, 2).join(" / ");
  if (joined.length <= 140) {
    return joined;
  }
  return `${joined.slice(0, 137).trimEnd()}…`;
}

function scoreTitle(targetTitle: string, candidateTitle: string): number {
  const targetNorm = normalizeText(targetTitle);
  const candidateNorm = normalizeText(candidateTitle);
  if (targetNorm.length === 0 || candidateNorm.length === 0) {
    return 0;
  }
  if (targetNorm === candidateNorm) {
    return 40;
  }

  const targetCore = normalizeText(cleanTitleForLyricsLookup(targetTitle));
  const candidateCore = normalizeText(cleanTitleForLyricsLookup(candidateTitle));
  if (targetCore.length > 0 && targetCore === candidateCore) {
    return 30;
  }

  const similarity = computeTokenSimilarity(
    targetCore || targetNorm,
    candidateCore || candidateNorm,
  );
  if (similarity >= 0.75) {
    return 22;
  }
  if (similarity >= 0.45) {
    return 10;
  }
  return -28;
}

function scoreArtist(targetArtist: string | null, candidateArtist: string): number {
  if (!targetArtist || targetArtist.trim().length === 0) {
    return 0;
  }
  const targetNorm = normalizeText(targetArtist);
  const candidateNorm = normalizeText(candidateArtist);
  if (targetNorm.length === 0 || candidateNorm.length === 0) {
    return -10;
  }
  if (targetNorm === candidateNorm) {
    return 35;
  }

  const targetPrimary = extractPrimaryArtist(targetArtist);
  const candidatePrimary = extractPrimaryArtist(candidateArtist);
  if (targetPrimary.length > 0 && targetPrimary === candidatePrimary) {
    return 25;
  }
  if (candidateNorm.includes(targetNorm) || targetNorm.includes(candidateNorm)) {
    return 20;
  }

  const similarity = computeTokenSimilarity(targetNorm, candidateNorm);
  if (similarity >= 0.5) {
    return 14;
  }
  return -45;
}

function scoreAlbum(targetAlbum: string | null, candidateAlbum: string | null): number {
  if (
    !targetAlbum ||
    targetAlbum.trim().length === 0 ||
    !candidateAlbum ||
    candidateAlbum.trim().length === 0
  ) {
    return 0;
  }
  const targetNorm = normalizeText(targetAlbum);
  const candidateNorm = normalizeText(candidateAlbum);
  if (targetNorm.length === 0 || candidateNorm.length === 0) {
    return 0;
  }
  if (targetNorm === candidateNorm) {
    return 20;
  }
  const targetCore = normalizeText(cleanTitleForLyricsLookup(targetAlbum));
  const candidateCore = normalizeText(cleanTitleForLyricsLookup(candidateAlbum));
  if (targetCore.length > 0 && targetCore === candidateCore) {
    return 14;
  }
  const similarity = computeTokenSimilarity(
    targetCore || targetNorm,
    candidateCore || candidateNorm,
  );
  if (similarity >= 0.6) {
    return 8;
  }
  return 0;
}

function scoreDuration(
  targetDurationSeconds: number,
  candidateDurationSeconds: number | null,
): number {
  if (
    !Number.isFinite(targetDurationSeconds) ||
    targetDurationSeconds <= 0 ||
    candidateDurationSeconds === null ||
    !Number.isFinite(candidateDurationSeconds) ||
    candidateDurationSeconds <= 0
  ) {
    return 0;
  }

  const diff = Math.abs(targetDurationSeconds - candidateDurationSeconds);
  if (diff <= 1.5) {
    return 30;
  }
  if (diff <= 3) {
    return 22;
  }
  if (diff <= 6) {
    return 10;
  }
  if (diff <= 12) {
    return -22;
  }
  if (diff <= 25) {
    return -48;
  }
  return -80;
}

function scoreEditionMismatch(
  target: LyricsMatchTarget,
  candidateTrackName: string,
  candidateAlbumName: string | null,
): number {
  const targetMods = detectEditionModifiers(`${target.title} ${target.album ?? ""}`);
  const candidateMods = detectEditionModifiers(`${candidateTrackName} ${candidateAlbumName ?? ""}`);

  let delta = 0;
  for (const mod of candidateMods) {
    if (!targetMods.has(mod)) {
      delta -= 24;
    } else {
      delta += 6;
    }
  }
  for (const mod of targetMods) {
    if (!candidateMods.has(mod)) {
      delta -= 12;
    }
  }
  return delta;
}

/**
 * Ranks raw LRCLIB candidates against a `Track`'s metadata and duration.
 * Rewards exact/normalized title + artist + album matches, tight duration proximity
 * (heavily penalizing candidates > ±6s off), edition consistency, and synced LRC availability.
 */
export function rankLrclibCandidates(
  target: LyricsMatchTarget,
  rawCandidates: readonly RawLrclibCandidate[],
): readonly LyricsCandidate[] {
  const ranked: LyricsCandidate[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < rawCandidates.length; i += 1) {
    const raw = rawCandidates[i];
    if (!raw || raw.instrumental === true) {
      continue;
    }

    const syncedRaw =
      typeof raw.syncedLyrics === "string" && raw.syncedLyrics.trim().length > 0
        ? raw.syncedLyrics
        : null;
    const plainRaw =
      typeof raw.plainLyrics === "string" && raw.plainLyrics.trim().length > 0
        ? raw.plainLyrics
        : null;

    const parsedSynced = syncedRaw ? parseLrc(syncedRaw) : null;
    const syncedLrc = parsedSynced && parsedSynced.lines.length > 0 ? syncedRaw : null;
    const syncedPlain = parsedSynced ? parsedSynced.plainText : "";
    const plainLyrics = plainRaw ?? (syncedPlain.length > 0 ? syncedPlain : null);

    if (syncedLrc === null && plainLyrics === null) {
      continue;
    }

    const trackName = (raw.trackName ?? "").trim();
    const artistName = (raw.artistName ?? "").trim();
    const albumName =
      typeof raw.albumName === "string" && raw.albumName.trim().length > 0
        ? raw.albumName.trim()
        : null;
    const durationSeconds =
      typeof raw.duration === "number" && Number.isFinite(raw.duration) && raw.duration >= 0
        ? Math.round(raw.duration)
        : null;

    const id =
      raw.id !== undefined && String(raw.id).trim().length > 0
        ? String(raw.id).trim()
        : `cand-${i}-${normalizeText(trackName).slice(0, 24)}-${durationSeconds ?? "na"}`;

    const dedupeKey =
      raw.id !== undefined
        ? `id:${String(raw.id)}`
        : `sig:${normalizeText(trackName)}|${normalizeText(artistName)}|${durationSeconds ?? ""}|${syncedLrc !== null ? "s" : "p"}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);

    const hasSyncedLyrics = syncedLrc !== null;
    const score =
      scoreTitle(target.title, trackName) +
      scoreArtist(target.artist, artistName) +
      scoreAlbum(target.album, albumName) +
      scoreDuration(target.durationSeconds, durationSeconds) +
      scoreEditionMismatch(target, trackName, albumName) +
      (hasSyncedLyrics ? 8 : 0);

    ranked.push({
      id,
      trackName: trackName.length > 0 ? trackName : target.title,
      artistName: artistName.length > 0 ? artistName : (target.artist ?? "Unknown Artist"),
      albumName,
      durationSeconds,
      hasSyncedLyrics,
      preview: buildPreviewSnippet(plainLyrics, syncedPlain),
      plainLyrics,
      syncedLrc,
      score,
    });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (a.hasSyncedLyrics !== b.hasSyncedLyrics) {
      return a.hasSyncedLyrics ? -1 : 1;
    }
    const aDiff =
      a.durationSeconds !== null && target.durationSeconds > 0
        ? Math.abs(target.durationSeconds - a.durationSeconds)
        : Number.POSITIVE_INFINITY;
    const bDiff =
      b.durationSeconds !== null && target.durationSeconds > 0
        ? Math.abs(target.durationSeconds - b.durationSeconds)
        : Number.POSITIVE_INFINITY;
    return aDiff - bDiff;
  });

  return ranked;
}

/**
 * Gate for automatic background LRCLIB selection: prevents saving blatantly mismatched
 * tracks or wildly different edits when no good match exists.
 */
export function isAcceptableLrclibAutoMatch(
  candidate: LyricsCandidate,
  target: LyricsMatchTarget,
): boolean {
  if (candidate.score < 20) {
    return false;
  }
  if (
    Number.isFinite(target.durationSeconds) &&
    target.durationSeconds > 0 &&
    candidate.durationSeconds !== null &&
    candidate.durationSeconds > 0
  ) {
    const durationDiff = Math.abs(target.durationSeconds - candidate.durationSeconds);
    if (durationDiff > 15 && candidate.score < 60) {
      return false;
    }
  }
  return true;
}
