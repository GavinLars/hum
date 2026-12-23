import {
  type AudioFeatures,
  type DjChapterKind,
  type DjFeedbackEvent,
  type FlowOrderMode,
  MIN_DJ_SET_TRACK_COUNT,
  type Track,
  type VibeId,
  extractPrimaryArtist,
} from "@hum/domain";
import {
  buildArtistSpotlightChapter,
  buildEnergyLiftChapter,
  buildFreshAdditionsChapter,
  buildGenreDeepDiveChapter,
  buildHeavyRotationChapter,
  buildRediscoverLikedChapter,
  buildTimeOfDayVibeChapter,
} from "./dj-chapters.js";

export interface DjTrackPlayStats {
  readonly completedCount: number;
  readonly recentPlayCount: number;
  readonly lastPlayedAtMs: number | null;
}

export interface DjCandidate {
  readonly track: Track;
  readonly primaryArtist: string;
  readonly primaryArtistNormalized: string;
  readonly normalizedGenres: readonly string[];
  readonly displayGenres: readonly string[];
  readonly vibes: readonly VibeId[];
  readonly audioFeatures: AudioFeatures | null;
  readonly integratedLufs: number | null;
  readonly playStats: DjTrackPlayStats;
  readonly addedAtMs: number;
}

export interface DjFeedbackSignalRow {
  readonly chapterKind: DjChapterKind;
  readonly vibeSlug: VibeId | null;
  readonly artist: string | null;
  readonly genre: string | null;
  readonly trackId: string | null;
  readonly event: DjFeedbackEvent;
  readonly createdAt: string;
}

export interface DjFeedbackWeights {
  readonly chapterKind: ReadonlyMap<DjChapterKind, number>;
  readonly vibe: ReadonlyMap<VibeId, number>;
  readonly artist: ReadonlyMap<string, number>;
  readonly genre: ReadonlyMap<string, number>;
  readonly track: ReadonlyMap<string, number>;
}

export interface DjProfileContext {
  readonly totalProfilePlays: number;
  readonly likedTrackCount: number;
  readonly feedbackCount: number;
  readonly isColdStart: boolean;
  readonly nowMs: number;
}

export interface DjChapterSelectionOptions {
  readonly localHour: number;
  readonly recentChapterKinds: readonly DjChapterKind[];
  readonly pivotRequested: boolean;
  readonly previousChapterKind?: DjChapterKind | undefined;
  readonly previousVibeSlug?: VibeId | undefined;
}

export interface SelectedDjChapter {
  readonly kind: DjChapterKind;
  readonly headline: string;
  readonly subtitle: string;
  readonly vibeSlug?: VibeId | undefined;
  readonly flowMode: FlowOrderMode;
  readonly candidates: readonly DjCandidate[];
}

export interface ScoredCandidate {
  readonly candidate: DjCandidate;
  readonly score: number;
}

export interface ProposedChapter extends SelectedDjChapter {
  readonly chapterScore: number;
  readonly meanEnergy: number;
}

const FEEDBACK_DECAY_BASE = 0.94;

/**
 * Hard bounds on decayed `dj_feedback` dimension weights so sustained listening history
 * strongly steers chapter curation while remaining strictly below the `-100` back-to-back
 * variety guard and `-140` explicit pivot penalty in `selectBestDjChapter`.
 */
export const DJ_FEEDBACK_WEIGHT_BOUNDS = {
  chapterKind: { min: -6, max: 6 },
  vibe: { min: -5, max: 5 },
  artist: { min: -6, max: 6 },
  genre: { min: -5, max: 5 },
  track: { min: -8, max: 4 },
} as const;

export const DJ_CANDIDATE_FEEDBACK_SCORE_BOUNDS = { min: -10, max: 6 } as const;

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(min, Math.min(max, value));
}

export function normalizeDjKey(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function addMapWeight<K>(
  map: Map<K, number>,
  key: K,
  delta: number,
  bounds: Readonly<{ min: number; max: number }>,
): void {
  map.set(key, clampNumber((map.get(key) ?? 0) + delta, bounds.min, bounds.max));
}

/**
 * Aggregates recent `dj_feedback` records with exponential recency decay so recent
 * completions boost a dimension and early skips (`< 30s`) / chapter pivots cool it down.
 */
export function buildDjFeedbackWeights(rows: readonly DjFeedbackSignalRow[]): DjFeedbackWeights {
  const chapterKind = new Map<DjChapterKind, number>();
  const vibe = new Map<VibeId, number>();
  const artist = new Map<string, number>();
  const genre = new Map<string, number>();
  const track = new Map<string, number>();

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    if (!row) {
      continue;
    }
    const decay = FEEDBACK_DECAY_BASE ** idx;
    let chapterDelta = 0;
    let vibeDelta = 0;
    let artistDelta = 0;
    let genreDelta = 0;
    let trackDelta = 0;

    switch (row.event) {
      case "completed":
        chapterDelta = 1.0 * decay;
        vibeDelta = 0.75 * decay;
        artistDelta = 0.85 * decay;
        genreDelta = 0.65 * decay;
        trackDelta = 0.55 * decay;
        break;
      case "early_skip":
        chapterDelta = -1.4 * decay;
        vibeDelta = -1.0 * decay;
        artistDelta = -1.25 * decay;
        genreDelta = -0.85 * decay;
        trackDelta = -3.2 * decay;
        break;
      case "pivot_set":
        chapterDelta = -2.4 * decay;
        vibeDelta = -1.75 * decay;
        artistDelta = -0.65 * decay;
        genreDelta = -0.65 * decay;
        trackDelta = -0.5 * decay;
        break;
    }

    addMapWeight(chapterKind, row.chapterKind, chapterDelta, DJ_FEEDBACK_WEIGHT_BOUNDS.chapterKind);
    if (row.vibeSlug !== null) {
      addMapWeight(vibe, row.vibeSlug, vibeDelta, DJ_FEEDBACK_WEIGHT_BOUNDS.vibe);
    }
    const normArtist = normalizeDjKey(row.artist);
    if (normArtist.length > 0) {
      addMapWeight(artist, normArtist, artistDelta, DJ_FEEDBACK_WEIGHT_BOUNDS.artist);
    }
    const normGenre = normalizeDjKey(row.genre);
    if (normGenre.length > 0) {
      addMapWeight(genre, normGenre, genreDelta, DJ_FEEDBACK_WEIGHT_BOUNDS.genre);
    }
    if (row.trackId !== null && row.trackId.length > 0) {
      addMapWeight(track, row.trackId, trackDelta, DJ_FEEDBACK_WEIGHT_BOUNDS.track);
    }
  }

  return { chapterKind, vibe, artist, genre, track };
}

export function scoreFeedbackForCandidate(
  candidate: DjCandidate,
  weights: DjFeedbackWeights,
): number {
  let score = weights.track.get(candidate.track.id) ?? 0;
  if (candidate.primaryArtistNormalized.length > 0) {
    score += (weights.artist.get(candidate.primaryArtistNormalized) ?? 0) * 0.85;
  }
  let bestGenreWeight = 0;
  for (const g of candidate.normalizedGenres) {
    const w = weights.genre.get(g) ?? 0;
    if (Math.abs(w) > Math.abs(bestGenreWeight)) {
      bestGenreWeight = w;
    }
  }
  score += bestGenreWeight * 0.6;

  let bestVibeWeight = 0;
  for (const v of candidate.vibes) {
    const w = weights.vibe.get(v) ?? 0;
    if (Math.abs(w) > Math.abs(bestVibeWeight)) {
      bestVibeWeight = w;
    }
  }
  score += bestVibeWeight * 0.6;
  return clampNumber(
    score,
    DJ_CANDIDATE_FEEDBACK_SCORE_BOUNDS.min,
    DJ_CANDIDATE_FEEDBACK_SCORE_BOUNDS.max,
  );
}

export function estimateCandidateEnergy(candidate: DjCandidate): number {
  if (candidate.audioFeatures?.energy !== null && candidate.audioFeatures?.energy !== undefined) {
    return candidate.audioFeatures.energy;
  }
  if (candidate.vibes.includes("gym") || candidate.vibes.includes("hype")) {
    return 0.8;
  }
  if (candidate.vibes.includes("car")) {
    return 0.65;
  }
  if (candidate.vibes.includes("late-night") || candidate.vibes.includes("chill")) {
    return 0.35;
  }
  if (candidate.vibes.includes("focus") || candidate.vibes.includes("flight")) {
    return 0.42;
  }
  return 0.55;
}

function estimatePreviousEnergy(
  previousKind: DjChapterKind | undefined,
  previousVibe: VibeId | undefined,
): number | null {
  if (previousVibe === "gym" || previousVibe === "hype") {
    return 0.82;
  }
  if (previousVibe === "late-night" || previousVibe === "chill" || previousVibe === "flight") {
    return 0.34;
  }
  if (previousVibe === "focus") {
    return 0.42;
  }
  if (previousVibe === "car") {
    return 0.66;
  }
  if (previousKind === "energy_lift") {
    return 0.82;
  }
  if (previousKind === "time_of_day_vibe") {
    return 0.5;
  }
  return null;
}

export function pickDiverseCandidates(
  scored: readonly ScoredCandidate[],
  targetCount: number,
  maxPerArtist: number,
): readonly DjCandidate[] {
  const sorted = [...scored].sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.candidate.track.id.localeCompare(b.candidate.track.id);
  });

  const selected: DjCandidate[] = [];
  const selectedIds = new Set<string>();
  const artistCounts = new Map<string, number>();

  for (const item of sorted) {
    if (selected.length >= targetCount) {
      break;
    }
    const artistKey = item.candidate.primaryArtistNormalized;
    const used = artistKey.length > 0 ? (artistCounts.get(artistKey) ?? 0) : 0;
    if (artistKey.length > 0 && used >= maxPerArtist) {
      continue;
    }
    selected.push(item.candidate);
    selectedIds.add(item.candidate.track.id);
    if (artistKey.length > 0) {
      artistCounts.set(artistKey, used + 1);
    }
  }

  if (selected.length < Math.min(MIN_DJ_SET_TRACK_COUNT, sorted.length)) {
    for (const item of sorted) {
      if (selected.length >= Math.min(targetCount, sorted.length)) {
        break;
      }
      if (selectedIds.has(item.candidate.track.id)) {
        continue;
      }
      selected.push(item.candidate);
      selectedIds.add(item.candidate.track.id);
    }
  }

  return selected;
}

export function meanPickedScore(
  scored: readonly ScoredCandidate[],
  picked: readonly DjCandidate[],
): number {
  if (picked.length === 0) {
    return 0;
  }
  const scoreById = new Map(scored.map((item) => [item.candidate.track.id, item.score]));
  let sum = 0;
  for (const item of picked) {
    sum += scoreById.get(item.track.id) ?? 0;
  }
  return sum / picked.length;
}

export function computeMeanEnergy(candidates: readonly DjCandidate[]): number {
  if (candidates.length === 0) {
    return 0.5;
  }
  const total = candidates.reduce((acc, item) => acc + estimateCandidateEnergy(item), 0);
  return total / candidates.length;
}

/**
 * Evaluates all viable DJ chapters, applies `dj_feedback` adaptation, prevents back-to-back
 * chapter repeats, and enforces contrasting mood shifts when `pivotRequested` is true.
 */
export function selectBestDjChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
  profile: DjProfileContext,
  options: DjChapterSelectionOptions,
): SelectedDjChapter | null {
  if (candidates.length === 0) {
    return null;
  }

  const proposals: ProposedChapter[] = [];
  const builders: readonly (ProposedChapter | null)[] = [
    buildHeavyRotationChapter(candidates, weights, profile),
    buildTimeOfDayVibeChapter(candidates, weights, options),
    buildRediscoverLikedChapter(candidates, weights, profile),
    buildEnergyLiftChapter(candidates, weights, options),
    buildArtistSpotlightChapter(candidates, weights),
    buildGenreDeepDiveChapter(candidates, weights),
    buildFreshAdditionsChapter(candidates, weights, profile),
  ];

  for (const proposal of builders) {
    if (proposal !== null && proposal.candidates.length > 0) {
      proposals.push(proposal);
    }
  }

  if (proposals.length === 0) {
    return null;
  }

  const immediatePreviousKind =
    options.previousChapterKind ??
    (options.recentChapterKinds.length > 0
      ? options.recentChapterKinds[options.recentChapterKinds.length - 1]
      : undefined);
  const previousEnergy = options.pivotRequested
    ? estimatePreviousEnergy(immediatePreviousKind, options.previousVibeSlug)
    : null;

  let best: { proposal: ProposedChapter; totalScore: number } | null = null;
  for (const proposal of proposals) {
    let totalScore = proposal.chapterScore;

    totalScore += (weights.chapterKind.get(proposal.kind) ?? 0) * 3.5;
    if (proposal.vibeSlug !== undefined) {
      totalScore += (weights.vibe.get(proposal.vibeSlug) ?? 0) * 1.8;
    }

    if (immediatePreviousKind !== undefined && proposal.kind === immediatePreviousKind) {
      totalScore -= options.pivotRequested ? 140 : 100;
    }

    for (let i = 0; i < options.recentChapterKinds.length; i += 1) {
      if (options.recentChapterKinds[i] === proposal.kind) {
        const recencyPos = options.recentChapterKinds.length - i;
        totalScore -= Math.max(1.2, 5.5 - recencyPos * 0.7);
      }
    }

    if (options.pivotRequested) {
      if (
        options.previousVibeSlug !== undefined &&
        proposal.vibeSlug === options.previousVibeSlug
      ) {
        totalScore -= 32;
      }
      if (previousEnergy !== null) {
        totalScore += Math.abs(proposal.meanEnergy - previousEnergy) * 5.0;
      }
    }

    if (
      best === null ||
      totalScore > best.totalScore ||
      (totalScore === best.totalScore && proposal.kind.localeCompare(best.proposal.kind) < 0)
    ) {
      best = { proposal, totalScore };
    }
  }

  if (!best) {
    return null;
  }

  return {
    kind: best.proposal.kind,
    headline: best.proposal.headline,
    subtitle: best.proposal.subtitle,
    ...(best.proposal.vibeSlug !== undefined ? { vibeSlug: best.proposal.vibeSlug } : {}),
    flowMode: best.proposal.flowMode,
    candidates: best.proposal.candidates,
  };
}

export function derivePrimaryArtistName(track: Track): string {
  return extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist);
}
