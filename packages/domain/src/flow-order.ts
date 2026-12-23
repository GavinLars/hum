import { z } from "zod";
import { extractPrimaryArtist } from "./artist.js";
import type { AudioFeatures, CamelotKey } from "./audio-features.js";

export const MAX_FLOW_ORDER_TRACK_IDS = 500;

export const FlowOrderModeSchema = z.enum(["smooth", "build", "wind_down"]);
export type FlowOrderMode = z.infer<typeof FlowOrderModeSchema>;

const TrackIdSchema = z.string().trim().min(1).max(200);

export interface FlowOrderRequest {
  readonly trackIds: readonly string[];
  readonly anchorTrackId?: string | undefined;
  readonly mode?: FlowOrderMode | undefined;
}

export const FlowOrderRequestSchema: z.ZodType<FlowOrderRequest> = z.strictObject({
  trackIds: z
    .array(TrackIdSchema)
    .min(1, "At least one Track ID is required")
    .max(MAX_FLOW_ORDER_TRACK_IDS, `At most ${MAX_FLOW_ORDER_TRACK_IDS} Track IDs are allowed`),
  anchorTrackId: TrackIdSchema.optional(),
  mode: FlowOrderModeSchema.optional(),
});

export interface FlowOrderSummary {
  readonly averageScore: number;
  readonly harmonicMatches: number;
  readonly tempoMatches: number;
  readonly analyzedTrackCount: number;
  readonly transitionCount: number;
}

export const FlowOrderSummarySchema: z.ZodType<FlowOrderSummary> = z.strictObject({
  averageScore: z.number().finite().min(0).max(1),
  harmonicMatches: z.int().nonnegative(),
  tempoMatches: z.int().nonnegative(),
  analyzedTrackCount: z.int().nonnegative(),
  transitionCount: z.int().nonnegative(),
});

export interface FlowOrderResponse {
  readonly trackIds: readonly string[];
  readonly mode: FlowOrderMode;
  readonly summary: FlowOrderSummary;
}

export const FlowOrderResponseSchema: z.ZodType<FlowOrderResponse> = z.strictObject({
  trackIds: z.array(TrackIdSchema),
  mode: FlowOrderModeSchema,
  summary: FlowOrderSummarySchema,
});

export interface FlowOrderTrackInput {
  readonly id: string;
  readonly artist: string | null;
  readonly albumArtist?: string | null | undefined;
  readonly genres: readonly string[];
  readonly integratedLufs?: number | null | undefined;
  readonly audioFeatures?: AudioFeatures | null | undefined;
}

export interface ComputeFlowOrderOptions {
  readonly anchorTrackId?: string | undefined;
  readonly mode?: FlowOrderMode | undefined;
}

export interface TransitionScoreBreakdown {
  readonly score: number;
  readonly harmonicMatch: boolean;
  readonly tempoMatch: boolean;
}

interface ParsedCamelot {
  readonly number: number;
  readonly letter: "A" | "B";
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const clamped = Math.max(0, Math.min(1, value));
  return Object.is(clamped, -0) ? 0 : clamped;
}

function roundToDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseCamelotKey(key: CamelotKey): ParsedCamelot {
  const letter = key.endsWith("B") ? "B" : "A";
  const number = Number.parseInt(key.slice(0, -1), 10);
  return { number, letter };
}

/**
 * Scores harmonic compatibility between two Camelot wheel keys (`1A`–`12B`).
 * Exact match (`1.0`), relative major/minor (`0.92`), and ±1 step same mode (`0.90`)
 * are counted as harmonic matches.
 */
export function scoreCamelotCompatibility(
  keyA: CamelotKey,
  keyB: CamelotKey,
): Readonly<{ score: number; harmonicMatch: boolean }> {
  const a = parseCamelotKey(keyA);
  const b = parseCamelotKey(keyB);
  const rawDiff = Math.abs(a.number - b.number);
  const stepDistance = Math.min(rawDiff, 12 - rawDiff);
  const sameMode = a.letter === b.letter;

  if (stepDistance === 0 && sameMode) {
    return { score: 1.0, harmonicMatch: true };
  }
  if (stepDistance === 0 && !sameMode) {
    return { score: 0.92, harmonicMatch: true };
  }
  if (stepDistance === 1 && sameMode) {
    return { score: 0.9, harmonicMatch: true };
  }
  if (stepDistance === 1 && !sameMode) {
    return { score: 0.72, harmonicMatch: false };
  }
  if (stepDistance === 2 && sameMode) {
    return { score: 0.62, harmonicMatch: false };
  }
  return {
    score: clampUnit(0.5 - stepDistance * 0.06 - (sameMode ? 0 : 0.05)),
    harmonicMatch: false,
  };
}

/**
 * Scores BPM compatibility with smooth tolerance within `±8%`, including
 * half-time (`0.5×`) and double-time (`2×`) tempo alignment (e.g. `70 BPM ↔ 140 BPM`).
 */
export function scoreBpmCompatibility(
  bpmA: number,
  bpmB: number,
): Readonly<{ score: number; tempoMatch: boolean }> {
  if (!Number.isFinite(bpmA) || !Number.isFinite(bpmB) || bpmA <= 0 || bpmB <= 0) {
    return { score: 0.5, tempoMatch: false };
  }

  const directDiff = Math.abs(bpmB / bpmA - 1);
  const doubleDiff = Math.abs((bpmB * 2) / bpmA - 1);
  const halfDiff = Math.abs(bpmB / 2 / bpmA - 1);
  const octaveDiff = Math.min(doubleDiff, halfDiff);

  const useDirect = directDiff <= octaveDiff;
  const bestDiff = useDirect ? directDiff : octaveDiff;
  const octaveMultiplier = useDirect ? 1.0 : 0.95;

  if (bestDiff <= 0.08) {
    const score = clampUnit((1.0 - (bestDiff / 0.08) * 0.14) * octaveMultiplier);
    return { score, tempoMatch: true };
  }
  if (bestDiff <= 0.25) {
    const t = (bestDiff - 0.08) / 0.17;
    const score = clampUnit((0.86 - t * 0.56) * octaveMultiplier);
    return { score, tempoMatch: false };
  }
  const score = clampUnit(Math.max(0.05, 0.3 - (bestDiff - 0.25) * 0.55) * octaveMultiplier);
  return { score, tempoMatch: false };
}

function scoreEnergyTransition(energyA: number, energyB: number, mode: FlowOrderMode): number {
  const delta = energyB - energyA;
  const absDelta = Math.abs(delta);

  if (mode === "smooth") {
    // Reward gentle changes and sharply penalize jarring leaps (> 0.35).
    const base = 1 - absDelta * 1.15;
    const cliffPenalty = absDelta > 0.35 ? (absDelta - 0.35) * 0.9 : 0;
    return clampUnit(base - cliffPenalty);
  }

  if (mode === "build") {
    // Prefer gentle upward progression (+0.02 to +0.18); penalize sharp drops or cliffs.
    if (delta >= 0 && delta <= 0.2) {
      return clampUnit(1 - Math.abs(delta - 0.08) * 0.8);
    }
    if (delta > 0.2) {
      return clampUnit(0.86 - (delta - 0.2) * 1.4);
    }
    return clampUnit(0.76 - Math.abs(delta) * 1.5);
  }

  // "wind_down": prefer gentle downward progression (-0.18 to -0.02); penalize energy spikes.
  if (delta <= 0 && delta >= -0.2) {
    return clampUnit(1 - Math.abs(delta + 0.08) * 0.8);
  }
  if (delta < -0.2) {
    return clampUnit(0.86 - (Math.abs(delta) - 0.2) * 1.4);
  }
  return clampUnit(0.76 - delta * 1.5);
}

function normalizeGenres(genres: readonly string[]): ReadonlySet<string> {
  const set = new Set<string>();
  for (const genre of genres) {
    const normalized = genre.trim().toLowerCase();
    if (normalized.length > 0) {
      set.add(normalized);
    }
  }
  return set;
}

function scoreGenreOverlap(
  genresA: ReadonlySet<string>,
  genresB: ReadonlySet<string>,
): number | null {
  if (genresA.size === 0 || genresB.size === 0) {
    return null;
  }
  let intersection = 0;
  for (const genre of genresA) {
    if (genresB.has(genre)) {
      intersection += 1;
    }
  }
  const union = genresA.size + genresB.size - intersection;
  if (union === 0) {
    return null;
  }
  // Map Jaccard [0..1] into [0.2..1.0] so partial overlap still rewards continuity.
  return clampUnit(0.2 + (intersection / union) * 0.8);
}

function scoreLufsSimilarity(
  lufsA: number | null | undefined,
  lufsB: number | null | undefined,
): number | null {
  if (
    lufsA === null ||
    lufsA === undefined ||
    lufsB === null ||
    lufsB === undefined ||
    !Number.isFinite(lufsA) ||
    !Number.isFinite(lufsB)
  ) {
    return null;
  }
  const diff = Math.abs(lufsA - lufsB);
  return clampUnit(1 - diff / 14);
}

function normalizePrimaryArtist(track: FlowOrderTrackInput): string {
  const primary = extractPrimaryArtist(track.artist, track.albumArtist ?? null)
    .trim()
    .toLowerCase();
  return primary === "unknown artist" ? "" : primary;
}

interface PreparedFlowTrack {
  readonly input: FlowOrderTrackInput;
  readonly primaryArtist: string;
  readonly genres: ReadonlySet<string>;
  readonly hasAudioFeatures: boolean;
}

function scorePreparedTransition(
  a: PreparedFlowTrack,
  b: PreparedFlowTrack,
  mode: FlowOrderMode,
): TransitionScoreBreakdown {
  const featA = a.input.audioFeatures ?? null;
  const featB = b.input.audioFeatures ?? null;

  let weightedSum = 0;
  let totalWeight = 0;
  let harmonicMatch = false;
  let tempoMatch = false;

  if (featA?.musicalKey && featB?.musicalKey) {
    const camelot = scoreCamelotCompatibility(featA.musicalKey, featB.musicalKey);
    harmonicMatch = camelot.harmonicMatch;
    weightedSum += camelot.score * 0.3;
    totalWeight += 0.3;
  }

  if (
    featA?.bpm !== null &&
    featA?.bpm !== undefined &&
    featB?.bpm !== null &&
    featB?.bpm !== undefined
  ) {
    const bpm = scoreBpmCompatibility(featA.bpm, featB.bpm);
    tempoMatch = bpm.tempoMatch;
    weightedSum += bpm.score * 0.28;
    totalWeight += 0.28;
  }

  if (
    featA?.energy !== null &&
    featA?.energy !== undefined &&
    featB?.energy !== null &&
    featB?.energy !== undefined
  ) {
    const energyScore = scoreEnergyTransition(featA.energy, featB.energy, mode);
    weightedSum += energyScore * 0.24;
    totalWeight += 0.24;
  }

  if (
    featA?.valence !== null &&
    featA?.valence !== undefined &&
    featB?.valence !== null &&
    featB?.valence !== undefined
  ) {
    const valenceScore = clampUnit(1 - Math.abs(featA.valence - featB.valence));
    weightedSum += valenceScore * 0.1;
    totalWeight += 0.1;
  }

  const genreScore = scoreGenreOverlap(a.genres, b.genres);
  if (genreScore !== null) {
    weightedSum += genreScore * 0.08;
    totalWeight += 0.08;
  }

  const lufsScore = scoreLufsSimilarity(a.input.integratedLufs, b.input.integratedLufs);
  if (lufsScore !== null) {
    // Slightly higher fallback weight when full AudioFeatures are absent.
    const lufsWeight = featA && featB ? 0.05 : 0.16;
    weightedSum += lufsScore * lufsWeight;
    totalWeight += lufsWeight;
  }

  let score = totalWeight > 0 ? clampUnit(weightedSum / totalWeight) : 0.5;

  // Soft penalty for back-to-back tracks by the exact same primary artist so
  // playlists breathe naturally while still sequencing single-artist sets cleanly.
  if (a.primaryArtist.length > 0 && a.primaryArtist === b.primaryArtist) {
    score = clampUnit(score * 0.55);
  }

  return {
    score: roundToDecimals(score, 4),
    harmonicMatch,
    tempoMatch,
  };
}

/**
 * Pure transition compatibility scorer between two consecutive tracks.
 * Combines Camelot harmonic compatibility, BPM (±8% + half/double-time),
 * energy & valence continuity, genre/LUFS fallback, and same-artist spacing.
 */
export function scoreTransition(
  trackA: FlowOrderTrackInput,
  trackB: FlowOrderTrackInput,
  mode: FlowOrderMode = "smooth",
): TransitionScoreBreakdown {
  const prepA: PreparedFlowTrack = {
    input: trackA,
    primaryArtist: normalizePrimaryArtist(trackA),
    genres: normalizeGenres(trackA.genres),
    hasAudioFeatures: trackA.audioFeatures !== null && trackA.audioFeatures !== undefined,
  };
  const prepB: PreparedFlowTrack = {
    input: trackB,
    primaryArtist: normalizePrimaryArtist(trackB),
    genres: normalizeGenres(trackB.genres),
    hasAudioFeatures: trackB.audioFeatures !== null && trackB.audioFeatures !== undefined,
  };
  return scorePreparedTransition(prepA, prepB, mode);
}

function selectStartIndex(
  prepared: readonly PreparedFlowTrack[],
  anchorTrackId: string | undefined,
  mode: FlowOrderMode,
): number {
  if (anchorTrackId !== undefined) {
    const anchorIndex = prepared.findIndex((item) => item.input.id === anchorTrackId);
    if (anchorIndex >= 0) {
      return anchorIndex;
    }
  }

  if (mode === "build") {
    let bestIndex = 0;
    let bestEnergy = Number.POSITIVE_INFINITY;
    let bestBpm = Number.POSITIVE_INFINITY;
    for (let i = 0; i < prepared.length; i += 1) {
      const feat = prepared[i]?.input.audioFeatures;
      const energy = feat?.energy ?? 0.5;
      const bpm = feat?.bpm ?? 112;
      if (energy < bestEnergy - 1e-6 || (Math.abs(energy - bestEnergy) <= 1e-6 && bpm < bestBpm)) {
        bestEnergy = energy;
        bestBpm = bpm;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  if (mode === "wind_down") {
    let bestIndex = 0;
    let bestEnergy = Number.NEGATIVE_INFINITY;
    let bestBpm = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < prepared.length; i += 1) {
      const feat = prepared[i]?.input.audioFeatures;
      const energy = feat?.energy ?? 0.5;
      const bpm = feat?.bpm ?? 112;
      if (energy > bestEnergy + 1e-6 || (Math.abs(energy - bestEnergy) <= 1e-6 && bpm > bestBpm)) {
        bestEnergy = energy;
        bestBpm = bpm;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  return 0;
}

function runTwoOptRefinement(
  order: number[],
  scores: Float64Array,
  n: number,
  maxPasses: number,
): void {
  if (n < 4) {
    return;
  }

  const edge = (from: number, to: number): number => scores[from * n + to] ?? 0;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    let improved = false;

    for (let i = 1; i < n - 1; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const prevNode = order[i - 1];
        const firstNode = order[i];
        const lastNode = order[j];
        const nextNode = j + 1 < n ? order[j + 1] : undefined;
        if (prevNode === undefined || firstNode === undefined || lastNode === undefined) {
          continue;
        }

        // Exact directed gain for reversing order[i..j].
        let currentSegment = edge(prevNode, firstNode);
        for (let k = i; k < j; k += 1) {
          const a = order[k];
          const b = order[k + 1];
          if (a !== undefined && b !== undefined) {
            currentSegment += edge(a, b);
          }
        }
        if (nextNode !== undefined) {
          currentSegment += edge(lastNode, nextNode);
        }

        let reversedSegment = edge(prevNode, lastNode);
        for (let k = j; k > i; k -= 1) {
          const a = order[k];
          const b = order[k - 1];
          if (a !== undefined && b !== undefined) {
            reversedSegment += edge(a, b);
          }
        }
        if (nextNode !== undefined) {
          reversedSegment += edge(firstNode, nextNode);
        }

        if (reversedSegment > currentSegment + 1e-9) {
          let left = i;
          let right = j;
          while (left < right) {
            const tmp = order[left];
            const rightVal = order[right];
            if (tmp !== undefined && rightVal !== undefined) {
              order[left] = rightVal;
              order[right] = tmp;
            }
            left += 1;
            right -= 1;
          }
          improved = true;
        }
      }
    }

    if (!improved) {
      break;
    }
  }
}

/**
 * Computes a deterministic, transition-aware `FlowOrder` sequence using
 * greedy nearest-neighbor construction followed by directed 2-opt local refinement.
 * Sequences 50–250 tracks in well under 20ms.
 */
export function computeFlowOrder(
  tracks: readonly FlowOrderTrackInput[],
  options: ComputeFlowOrderOptions = {},
): FlowOrderResponse {
  const mode: FlowOrderMode = options.mode ?? "smooth";
  const seen = new Set<string>();
  const prepared: PreparedFlowTrack[] = [];

  for (const track of tracks) {
    if (track.id.length === 0 || seen.has(track.id)) {
      continue;
    }
    seen.add(track.id);
    prepared.push({
      input: track,
      primaryArtist: normalizePrimaryArtist(track),
      genres: normalizeGenres(track.genres),
      hasAudioFeatures: track.audioFeatures !== null && track.audioFeatures !== undefined,
    });
  }

  const n = prepared.length;
  const analyzedTrackCount = prepared.filter((item) => item.hasAudioFeatures).length;

  if (n <= 1) {
    return {
      trackIds: prepared.map((item) => item.input.id),
      mode,
      summary: {
        averageScore: 1,
        harmonicMatches: 0,
        tempoMatches: 0,
        analyzedTrackCount,
        transitionCount: 0,
      },
    };
  }

  const scores = new Float64Array(n * n);
  const harmonicFlags = new Uint8Array(n * n);
  const tempoFlags = new Uint8Array(n * n);

  for (let i = 0; i < n; i += 1) {
    const a = prepared[i];
    if (!a) {
      continue;
    }
    for (let j = 0; j < n; j += 1) {
      if (i === j) {
        continue;
      }
      const b = prepared[j];
      if (!b) {
        continue;
      }
      const breakdown = scorePreparedTransition(a, b, mode);
      const offset = i * n + j;
      scores[offset] = breakdown.score;
      harmonicFlags[offset] = breakdown.harmonicMatch ? 1 : 0;
      tempoFlags[offset] = breakdown.tempoMatch ? 1 : 0;
    }
  }

  const startIndex = selectStartIndex(prepared, options.anchorTrackId, mode);
  const visited = new Uint8Array(n);
  const order: number[] = new Array<number>(n);
  order[0] = startIndex;
  visited[startIndex] = 1;

  for (let step = 1; step < n; step += 1) {
    const current = order[step - 1] ?? startIndex;
    const rowOffset = current * n;
    let bestNext = -1;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let candidate = 0; candidate < n; candidate += 1) {
      if (visited[candidate] === 1) {
        continue;
      }
      const candidateScore = scores[rowOffset + candidate] ?? 0;
      if (candidateScore > bestScore + 1e-12) {
        bestScore = candidateScore;
        bestNext = candidate;
      }
    }

    if (bestNext === -1) {
      break;
    }
    order[step] = bestNext;
    visited[bestNext] = 1;
  }

  // Cap 2-opt passes so even 500-track lists stay fast and deterministic.
  const maxPasses = n > 250 ? 12 : 30;
  runTwoOptRefinement(order, scores, n, maxPasses);

  let scoreSum = 0;
  let harmonicMatches = 0;
  let tempoMatches = 0;
  const transitionCount = n - 1;

  for (let i = 0; i < transitionCount; i += 1) {
    const from = order[i];
    const to = order[i + 1];
    if (from === undefined || to === undefined) {
      continue;
    }
    const offset = from * n + to;
    scoreSum += scores[offset] ?? 0;
    harmonicMatches += harmonicFlags[offset] ?? 0;
    tempoMatches += tempoFlags[offset] ?? 0;
  }

  const orderedIds: string[] = [];
  for (const idx of order) {
    const item = prepared[idx];
    if (item) {
      orderedIds.push(item.input.id);
    }
  }

  return {
    trackIds: orderedIds,
    mode,
    summary: {
      averageScore: roundToDecimals(clampUnit(scoreSum / transitionCount), 3),
      harmonicMatches,
      tempoMatches,
      analyzedTrackCount,
      transitionCount,
    },
  };
}
