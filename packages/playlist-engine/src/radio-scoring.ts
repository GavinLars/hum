import {
  EXCLUDED_SEASONAL_GENRE_TERMS,
  type RadioMode,
  type RadioSeed,
  type Track,
  type VibeId,
  extractPrimaryArtist,
  getBuiltInVibeById,
  getTrackVibeIds,
  isGenericGenre,
} from "@hum/domain";

export interface RadioAudioProfile {
  readonly integratedLufs: number;
  readonly bands: readonly [number, number, number, number, number];
}

export interface RadioCandidate {
  readonly track: Track;
  readonly primaryArtistNormalized: string;
  readonly normalizedGenres: readonly string[];
  readonly vibes: readonly VibeId[];
  readonly audioProfile: RadioAudioProfile | null;
}

export interface RadioSeedProfile {
  readonly seed: RadioSeed;
  readonly seedKey: string;
  readonly seedLabel: string;
  readonly seedArtistNames: ReadonlySet<string>;
  readonly seedAlbumNormalized: string | null;
  readonly genreWeights: ReadonlyMap<string, number>;
  readonly topGenres: readonly string[];
  readonly vibes: ReadonlySet<VibeId>;
  readonly vibeTagNames: ReadonlySet<string>;
  readonly tags: ReadonlySet<string>;
  readonly medianYear: number | null;
  readonly audioProfile: RadioAudioProfile | null;
  readonly isSeasonalSeed: boolean;
}

export interface ScoredRadioCandidate {
  readonly candidate: RadioCandidate;
  readonly totalScore: number;
  readonly genreScore: number;
  readonly vibeScore: number;
  readonly acousticScore: number;
  readonly eraScore: number;
}

export function normalizeRadioText(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function isSeasonalGenre(genre: string): boolean {
  const normalized = normalizeRadioText(genre);
  if (normalized.length === 0) {
    return false;
  }
  for (const term of EXCLUDED_SEASONAL_GENRE_TERMS) {
    if (normalized.includes(term)) {
      return true;
    }
  }
  return false;
}

export function hasSeasonalGenre(genres: readonly string[]): boolean {
  return genres.some((genre) => isSeasonalGenre(genre));
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid];
  if (upper === undefined) {
    return null;
  }
  if (sorted.length % 2 === 1) {
    return upper;
  }
  const lower = sorted[mid - 1];
  return lower !== undefined ? (lower + upper) / 2 : upper;
}

function averageAudioProfiles(profiles: readonly RadioAudioProfile[]): RadioAudioProfile | null {
  if (profiles.length === 0) {
    return null;
  }
  let lufsSum = 0;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  for (const profile of profiles) {
    lufsSum += profile.integratedLufs;
    b0 += profile.bands[0];
    b1 += profile.bands[1];
    b2 += profile.bands[2];
    b3 += profile.bands[3];
    b4 += profile.bands[4];
  }
  const count = profiles.length;
  return {
    integratedLufs: lufsSum / count,
    bands: [b0 / count, b1 / count, b2 / count, b3 / count, b4 / count],
  };
}

/**
 * Deterministic 32-bit FNV-1a hash normalized to [0, 1) for stable tie-breaking.
 */
function deterministicUnitHash(seedKey: string, trackId: string): number {
  const input = `${seedKey}::${trackId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x100000000;
}

export function buildRadioSeedProfile(
  seed: RadioSeed,
  seedTracks: readonly Track[],
  audioByTrackId: ReadonlyMap<string, RadioAudioProfile>,
): RadioSeedProfile {
  const seedArtistNames = new Set<string>();
  const rawGenreCounts = new Map<string, { display: string; count: number }>();
  const vibes = new Set<VibeId>();
  const vibeTagNames = new Set<string>();
  const tags = new Set<string>();
  const years: number[] = [];
  const audioProfiles: RadioAudioProfile[] = [];
  let isSeasonalSeed = false;

  if (seed.kind === "artist") {
    const normalized = normalizeRadioText(seed.artist);
    if (normalized.length > 0) {
      seedArtistNames.add(normalized);
    }
  } else if (seed.kind === "album" && seed.albumArtist) {
    const normalized = normalizeRadioText(seed.albumArtist);
    if (normalized.length > 0) {
      seedArtistNames.add(normalized);
    }
  }

  for (const track of seedTracks) {
    const primary = normalizeRadioText(
      extractPrimaryArtist(track.metadata.artist, track.metadata.albumArtist),
    );
    if (primary.length > 0) {
      seedArtistNames.add(primary);
    }
    for (const genre of track.metadata.genres) {
      const normalized = normalizeRadioText(genre);
      if (normalized.length === 0) {
        continue;
      }
      if (isSeasonalGenre(normalized)) {
        isSeasonalSeed = true;
      }
      const existing = rawGenreCounts.get(normalized);
      if (existing) {
        existing.count += 1;
      } else {
        rawGenreCounts.set(normalized, { display: genre.trim(), count: 1 });
      }
    }
    for (const vibeId of getTrackVibeIds(track.tags)) {
      vibes.add(vibeId);
      vibeTagNames.add(vibeId);
    }
    for (const tag of track.tags) {
      tags.add(tag);
    }
    if (track.metadata.year !== null) {
      years.push(track.metadata.year);
    }
    const analysis = audioByTrackId.get(track.id);
    if (analysis) {
      audioProfiles.push(analysis);
    }
  }

  const genreWeights = new Map<string, number>();
  const hasSpecificGenres = [...rawGenreCounts.keys()].some((g) => !isGenericGenre(g));
  const maxGenreCount = Math.max(1, ...[...rawGenreCounts.values()].map((entry) => entry.count));
  for (const [normalized, entry] of rawGenreCounts) {
    const genericFactor = hasSpecificGenres && isGenericGenre(normalized) ? 0.2 : 1;
    genreWeights.set(normalized, (entry.count / maxGenreCount) * genericFactor);
  }

  const topGenres = [...rawGenreCounts.entries()]
    .filter(([normalized]) => !isGenericGenre(normalized))
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([, entry]) => entry.display);

  const firstSeedTrack = seedTracks[0];
  let seedLabel: string;
  let seedKey: string;
  let seedAlbumNormalized: string | null = null;

  switch (seed.kind) {
    case "track":
      seedLabel = firstSeedTrack?.metadata.title ?? seed.trackId;
      seedKey = `track:${seed.trackId}`;
      seedAlbumNormalized = firstSeedTrack?.metadata.album
        ? normalizeRadioText(firstSeedTrack.metadata.album)
        : null;
      break;
    case "artist":
      seedLabel = seed.artist;
      seedKey = `artist:${normalizeRadioText(seed.artist)}`;
      break;
    case "album":
      seedLabel = seed.album;
      seedKey = `album:${normalizeRadioText(seed.album)}:${normalizeRadioText(seed.albumArtist)}`;
      seedAlbumNormalized = normalizeRadioText(seed.album);
      break;
  }

  return {
    seed,
    seedKey,
    seedLabel,
    seedArtistNames,
    seedAlbumNormalized,
    genreWeights,
    topGenres,
    vibes,
    vibeTagNames,
    tags,
    medianYear: computeMedian(years),
    audioProfile: averageAudioProfiles(audioProfiles),
    isSeasonalSeed,
  };
}

function splitGenreTokens(genre: string): readonly string[] {
  return genre
    .split(/[\s/&,-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 3);
}

function computeGenreScore(
  candidateGenres: readonly string[],
  seedProfile: RadioSeedProfile,
): number {
  if (candidateGenres.length === 0 || seedProfile.genreWeights.size === 0) {
    return 0;
  }

  let exactWeightSum = 0;
  let partialWeightSum = 0;
  const seedEntries = [...seedProfile.genreWeights.entries()];

  for (const candGenre of candidateGenres) {
    const exact = seedProfile.genreWeights.get(candGenre);
    if (exact !== undefined) {
      exactWeightSum += exact;
      continue;
    }
    const candTokens = splitGenreTokens(candGenre);
    if (candTokens.length === 0) {
      continue;
    }
    let bestPartial = 0;
    for (const [seedGenre, weight] of seedEntries) {
      if (candGenre.includes(seedGenre) || seedGenre.includes(candGenre)) {
        bestPartial = Math.max(bestPartial, weight * 0.55);
        continue;
      }
      const seedTokens = splitGenreTokens(seedGenre);
      const sharedTokens = candTokens.filter((token) => seedTokens.includes(token)).length;
      if (sharedTokens > 0) {
        bestPartial = Math.max(bestPartial, weight * 0.35);
      }
    }
    partialWeightSum += bestPartial;
  }

  const totalSeedWeight = Math.max(
    1,
    seedEntries.reduce((sum, [, weight]) => sum + weight, 0),
  );
  const normalizedOverlap = (exactWeightSum + partialWeightSum * 0.6) / Math.sqrt(totalSeedWeight);
  return Math.min(35, normalizedOverlap * 24);
}

function computeVibeAndTagScore(candidate: RadioCandidate, seedProfile: RadioSeedProfile): number {
  let score = 0;
  if (seedProfile.vibes.size > 0 && candidate.vibes.length > 0) {
    let sharedVibes = 0;
    for (const vibeId of candidate.vibes) {
      if (seedProfile.vibes.has(vibeId)) {
        sharedVibes += 1;
      }
    }
    score += Math.min(18, sharedVibes * 12);
  }

  if (seedProfile.tags.size > 0 && candidate.track.tags.length > 0) {
    let sharedCustomTags = 0;
    for (const tag of candidate.track.tags) {
      if (seedProfile.tags.has(tag) && !seedProfile.vibeTagNames.has(tag)) {
        sharedCustomTags += 1;
      }
    }
    score += Math.min(8, sharedCustomTags * 5);
  }

  return Math.min(22, score);
}

function computeAcousticScore(
  candidateProfile: RadioAudioProfile | null,
  seedProfile: RadioAudioProfile | null,
): number {
  if (!candidateProfile || !seedProfile) {
    return 0;
  }

  const lufsDiff = Math.abs(candidateProfile.integratedLufs - seedProfile.integratedLufs);
  const lufsCloseness = Math.max(0, 1 - lufsDiff / 10);

  let bandDistanceSum = 0;
  for (let i = 0; i < 5; i += 1) {
    const a = candidateProfile.bands[i] ?? 0;
    const b = seedProfile.bands[i] ?? 0;
    bandDistanceSum += Math.abs(a - b);
  }
  const meanBandDiff = bandDistanceSum / 5;
  const spectralCloseness = Math.max(0, 1 - meanBandDiff / 3.5);

  return lufsCloseness * 9 + spectralCloseness * 9;
}

function computeEraScore(candidateYear: number | null, seedMedianYear: number | null): number {
  if (candidateYear === null || seedMedianYear === null) {
    return 0;
  }
  const yearDiff = Math.abs(candidateYear - seedMedianYear);
  if (yearDiff <= 3) {
    return 10;
  }
  if (yearDiff >= 30) {
    return 0;
  }
  return 10 * (1 - (yearDiff - 3) / 27);
}

function computeTasteAndVarietyScore(track: Track, mode: RadioMode): number {
  const likedBoost =
    track.preference === "liked" ? (mode === "familiar" ? 14 : mode === "balanced" ? 9 : 4) : 0;

  let playWeight = 0;
  switch (mode) {
    case "familiar":
      playWeight = Math.min(8, Math.log1p(track.playCount) * 2.5);
      break;
    case "balanced":
      if (track.playCount === 0) {
        playWeight = 4.5;
      } else if (track.playCount <= 3) {
        playWeight = 3.5;
      } else {
        playWeight = Math.min(4, Math.log1p(track.playCount) * 1.1);
      }
      break;
    case "adventurous":
      if (track.playCount === 0) {
        playWeight = 10;
      } else if (track.playCount <= 2) {
        playWeight = 6;
      } else {
        playWeight = Math.max(-4, 2 - Math.log1p(track.playCount) * 1.5);
      }
      break;
  }

  return likedBoost + playWeight;
}

export function scoreRadioCandidate(
  candidate: RadioCandidate,
  seedProfile: RadioSeedProfile,
  mode: RadioMode,
): ScoredRadioCandidate {
  const genreScore = computeGenreScore(candidate.normalizedGenres, seedProfile);
  const vibeScore = computeVibeAndTagScore(candidate, seedProfile);
  const acousticScore = computeAcousticScore(candidate.audioProfile, seedProfile.audioProfile);
  const eraScore = computeEraScore(candidate.track.metadata.year, seedProfile.medianYear);
  const tasteScore = computeTasteAndVarietyScore(candidate.track, mode);

  const isSeedArtist =
    candidate.primaryArtistNormalized.length > 0 &&
    seedProfile.seedArtistNames.has(candidate.primaryArtistNormalized);
  const isSeedAlbum =
    seedProfile.seedAlbumNormalized !== null &&
    normalizeRadioText(candidate.track.metadata.album) === seedProfile.seedAlbumNormalized;

  let affinityScore = 0;
  if (seedProfile.seed.kind === "artist" && isSeedArtist) {
    affinityScore = mode === "adventurous" ? 5 : 11;
  } else if (seedProfile.seed.kind === "album") {
    if (isSeedAlbum) {
      affinityScore = mode === "adventurous" ? 4 : 9;
    } else if (isSeedArtist) {
      affinityScore = 6;
    }
  } else if (seedProfile.seed.kind === "track" && isSeedArtist) {
    affinityScore = mode === "adventurous" ? 1 : 4;
  }

  // Deterministic tie-breaker (0..1.5 pts) keeps output reproducible for the same seed
  // while avoiding monotonous alphabetical fallback across different seeds.
  const tieBreaker = deterministicUnitHash(seedProfile.seedKey, candidate.track.id) * 1.5;

  return {
    candidate,
    totalScore:
      genreScore + vibeScore + acousticScore + eraScore + tasteScore + affinityScore + tieBreaker,
    genreScore,
    vibeScore,
    acousticScore,
    eraScore,
  };
}

/**
 * Greedily selects up to `limit` tracks with strict back-to-back artist avoidance
 * and per-artist diversity caps whenever alternative artists are available.
 */
export function selectSpacedRadioCandidates(
  scored: readonly ScoredRadioCandidate[],
  seedProfile: RadioSeedProfile,
  limit: number,
): readonly ScoredRadioCandidate[] {
  if (scored.length === 0 || limit <= 0) {
    return [];
  }

  const remaining = [...scored].sort(
    (a, b) =>
      b.totalScore - a.totalScore || a.candidate.track.id.localeCompare(b.candidate.track.id),
  );

  const selected: ScoredRadioCandidate[] = [];
  const artistCounts = new Map<string, number>();
  const recentArtists: string[] = [];
  const maxPerArtist =
    seedProfile.seed.kind === "artist"
      ? Math.max(3, Math.ceil(limit * 0.25))
      : Math.max(2, Math.ceil(limit * 0.15));

  while (selected.length < limit && remaining.length > 0) {
    const prevArtist = recentArtists[recentArtists.length - 1] ?? null;

    // Look ahead within top 250 window for speed, falling back to full scan before relaxing spacing.
    const fastWindow = Math.min(remaining.length, 250);
    let bestIdx = -1;

    const pickFromWindow = (
      enforceNoBackToBack: boolean,
      enforceArtistCap: boolean,
      windowSize: number,
    ): number => {
      let chosenIdx = -1;
      let chosenScore = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < windowSize; i += 1) {
        const entry = remaining[i];
        if (!entry) {
          continue;
        }
        const artist = entry.candidate.primaryArtistNormalized;
        const count = artist.length > 0 ? (artistCounts.get(artist) ?? 0) : 0;

        if (enforceNoBackToBack && artist.length > 0 && artist === prevArtist) {
          continue;
        }
        if (enforceArtistCap && artist.length > 0 && count >= maxPerArtist) {
          continue;
        }

        let effective = entry.totalScore;
        if (artist.length > 0) {
          const recentPos = recentArtists.lastIndexOf(artist);
          if (recentPos >= 0) {
            const distance = recentArtists.length - recentPos;
            if (distance === 2) {
              effective -= 18;
            } else if (distance === 3) {
              effective -= 10;
            } else if (distance === 4) {
              effective -= 5;
            }
          }
          effective -= count * 3.5;
        }

        if (effective > chosenScore) {
          chosenScore = effective;
          chosenIdx = i;
        }
      }
      return chosenIdx;
    };

    bestIdx = pickFromWindow(true, true, fastWindow);
    if (bestIdx === -1 && remaining.length > fastWindow) {
      bestIdx = pickFromWindow(true, true, remaining.length);
    }
    if (bestIdx === -1) {
      bestIdx = pickFromWindow(true, false, fastWindow);
    }
    if (bestIdx === -1 && remaining.length > fastWindow) {
      bestIdx = pickFromWindow(true, false, remaining.length);
    }
    if (bestIdx === -1) {
      bestIdx = pickFromWindow(false, false, fastWindow);
    }
    if (bestIdx === -1) {
      break;
    }

    const [picked] = remaining.splice(bestIdx, 1);
    if (!picked) {
      break;
    }
    selected.push(picked);
    const artist = picked.candidate.primaryArtistNormalized;
    if (artist.length > 0) {
      artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1);
      recentArtists.push(artist);
      if (recentArtists.length > 6) {
        recentArtists.shift();
      }
    }
  }

  return selected;
}

export function buildRadioReason(
  seedProfile: RadioSeedProfile,
  selected: readonly ScoredRadioCandidate[],
): string {
  const label = seedProfile.seedLabel;
  if (selected.length === 0) {
    return `No additional library tracks found for ${label}`;
  }

  let genreHits = 0;
  let vibeHits = 0;
  let acousticHits = 0;
  let eraHits = 0;

  for (const item of selected) {
    if (item.genreScore >= 8) {
      genreHits += 1;
    }
    if (item.vibeScore >= 8) {
      vibeHits += 1;
    }
    if (item.acousticScore >= 10) {
      acousticHits += 1;
    }
    if (item.eraScore >= 6) {
      eraHits += 1;
    }
  }

  const threshold = Math.max(1, Math.ceil(selected.length * 0.25));
  const phrases: string[] = [];

  if (genreHits >= threshold) {
    if (seedProfile.topGenres.length > 0) {
      phrases.push(seedProfile.topGenres.slice(0, 2).join(", "));
    } else {
      phrases.push("genres");
    }
  }

  if (vibeHits >= threshold && seedProfile.vibes.size > 0) {
    const firstVibe = [...seedProfile.vibes][0];
    if (firstVibe) {
      phrases.push(`${getBuiltInVibeById(firstVibe).label} vibe`);
    }
  }

  if (acousticHits >= threshold && phrases.length < 2) {
    phrases.push("energy");
  }

  if (eraHits >= threshold && phrases.length < 2 && seedProfile.medianYear !== null) {
    const decade = Math.floor(seedProfile.medianYear / 10) * 10;
    phrases.push(`${decade}s era`);
  }

  if (phrases.length === 0) {
    return `Handpicked from your library for ${label}`;
  }
  if (phrases.length === 1) {
    return `Similar ${phrases[0]} to ${label}`;
  }
  return `Similar ${phrases[0]} & ${phrases[1]} to ${label}`;
}
