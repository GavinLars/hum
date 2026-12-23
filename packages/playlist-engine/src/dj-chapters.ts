import {
  DEFAULT_DJ_SET_TRACK_COUNT,
  MAX_DJ_SET_TRACK_COUNT,
  MIN_DJ_SET_TRACK_COUNT,
  type VibeId,
  getBuiltInVibeById,
  isGenericGenre,
  resolveDjTimeOfDayProfile,
} from "@hum/domain";
import {
  type DjCandidate,
  type DjChapterSelectionOptions,
  type DjFeedbackWeights,
  type DjProfileContext,
  type ProposedChapter,
  type ScoredCandidate,
  computeMeanEnergy,
  estimateCandidateEnergy,
  meanPickedScore,
  pickDiverseCandidates,
  scoreFeedbackForCandidate,
} from "./dj-scoring.js";

const REDISCOVER_STALE_DAYS = 14;
const MS_PER_DAY = 86_400_000;

export function buildHeavyRotationChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
  profile: DjProfileContext,
): ProposedChapter | null {
  const eligible = candidates.filter(
    (c) => c.track.playCount > 0 || c.track.preference === "liked",
  );
  if (eligible.length === 0 || profile.isColdStart) {
    return null;
  }
  const scored: ScoredCandidate[] = eligible.map((c) => {
    const playSignal = Math.log1p(c.track.playCount) * 2.2;
    const completedBonus = Math.log1p(c.playStats.completedCount) * 0.9;
    const likedBonus = c.track.preference === "liked" ? 2.1 : 0;
    const feedback = scoreFeedbackForCandidate(c, weights);
    return { candidate: c, score: playSignal + completedBonus + likedBonus + feedback };
  });
  const targetCount =
    eligible.length >= 6 ? DEFAULT_DJ_SET_TRACK_COUNT : Math.min(4, eligible.length);
  const picked = pickDiverseCandidates(scored, targetCount, 1);
  if (picked.length === 0) {
    return null;
  }
  const richnessBonus = picked.length >= MIN_DJ_SET_TRACK_COUNT ? 2.2 : -1.5;
  return {
    kind: "heavy_rotation",
    headline: "Heavy Rotation",
    subtitle: "Your most-played tracks, sequenced to flow",
    flowMode: "smooth",
    candidates: picked,
    chapterScore: meanPickedScore(scored, picked) + richnessBonus + 1.4,
    meanEnergy: computeMeanEnergy(picked),
  };
}

export function buildTimeOfDayVibeChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
  options: DjChapterSelectionOptions,
): ProposedChapter | null {
  if (candidates.length === 0) {
    return null;
  }
  const tod = resolveDjTimeOfDayProfile(options.localHour);
  const vibeCandidates = options.pivotRequested
    ? tod.preferredVibes.filter((v) => v !== options.previousVibeSlug)
    : tod.preferredVibes;
  const activePreferredVibes = vibeCandidates.length > 0 ? vibeCandidates : tod.preferredVibes;

  let chosenVibe: VibeId = activePreferredVibes[0] ?? "chill";
  let bestVibeScore = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < activePreferredVibes.length; i += 1) {
    const vibeId = activePreferredVibes[i];
    if (!vibeId) {
      continue;
    }
    const matchingCount = candidates.filter((c) => c.vibes.includes(vibeId)).length;
    const vibeScore =
      Math.min(matchingCount, 12) * 0.35 + (weights.vibe.get(vibeId) ?? 0) * 1.6 - i * 0.35;
    if (vibeScore > bestVibeScore) {
      bestVibeScore = vibeScore;
      chosenVibe = vibeId;
    }
  }

  const scored: ScoredCandidate[] = candidates.map((c) => {
    const directVibe = c.vibes.includes(chosenVibe) ? 4.2 : 0;
    const secondaryVibe =
      directVibe === 0 && activePreferredVibes.some((v) => c.vibes.includes(v)) ? 2.1 : 0;
    const energy = estimateCandidateEnergy(c);
    const energyFit = Math.max(0, 1 - Math.abs(energy - tod.targetEnergy) * 1.6) * 2.4;
    const valence = c.audioFeatures?.valence ?? tod.targetValence;
    const valenceFit = Math.max(0, 1 - Math.abs(valence - tod.targetValence) * 1.5) * 1.0;
    const likedBonus = c.track.preference === "liked" ? 1.2 : 0;
    const playBonus = Math.min(1.2, Math.log1p(c.track.playCount) * 0.45);
    const feedback = scoreFeedbackForCandidate(c, weights);
    return {
      candidate: c,
      score:
        directVibe + secondaryVibe + energyFit + valenceFit + likedBonus + playBonus + feedback,
    };
  });

  const targetCount =
    candidates.length >= 8
      ? MAX_DJ_SET_TRACK_COUNT
      : Math.min(DEFAULT_DJ_SET_TRACK_COUNT, candidates.length);
  const picked = pickDiverseCandidates(scored, targetCount, 1);
  if (picked.length === 0) {
    return null;
  }

  const vibeMeta = getBuiltInVibeById(chosenVibe);
  const subtitleBySlot: Record<typeof tod.slot, string> = {
    morning: `${vibeMeta.label} picks tuned for your morning listening`,
    midday: `${vibeMeta.label} momentum matched to your afternoon`,
    evening: `${vibeMeta.label} cuts matched to your evening listening`,
    "late-night": `${vibeMeta.label} atmosphere for after-hours listening`,
  };
  const firstChapterBoost = options.recentChapterKinds.length === 0 ? 1.8 : 0.6;

  return {
    kind: "time_of_day_vibe",
    headline: tod.label,
    subtitle: subtitleBySlot[tod.slot],
    vibeSlug: chosenVibe,
    flowMode: tod.slot === "late-night" ? "wind_down" : "smooth",
    candidates: picked,
    chapterScore: meanPickedScore(scored, picked) + firstChapterBoost,
    meanEnergy: computeMeanEnergy(picked),
  };
}

export function buildRediscoverLikedChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
  profile: DjProfileContext,
): ProposedChapter | null {
  const liked = candidates.filter((c) => c.track.preference === "liked");
  if (liked.length < 2) {
    return null;
  }

  const scored: ScoredCandidate[] = liked.map((c) => {
    const daysSincePlay =
      c.playStats.lastPlayedAtMs !== null
        ? Math.max(0, (profile.nowMs - c.playStats.lastPlayedAtMs) / MS_PER_DAY)
        : 60;
    const rediscoverBoost =
      daysSincePlay >= REDISCOVER_STALE_DAYS
        ? 3.0 + Math.min(2.5, Math.log1p(daysSincePlay - REDISCOVER_STALE_DAYS) * 0.7)
        : daysSincePlay * 0.12;
    const feedback = scoreFeedbackForCandidate(c, weights);
    return { candidate: c, score: 2.2 + rediscoverBoost + feedback };
  });

  const targetCount = Math.min(DEFAULT_DJ_SET_TRACK_COUNT, liked.length);
  const picked = pickDiverseCandidates(scored, targetCount, 1);
  if (picked.length === 0) {
    return null;
  }
  const richnessBonus = picked.length >= MIN_DJ_SET_TRACK_COUNT ? 1.8 : -1.0;

  return {
    kind: "rediscover_liked",
    headline: "Liked Rediscovery",
    subtitle: "Liked tracks from your collection worth another spin",
    flowMode: "smooth",
    candidates: picked,
    chapterScore: meanPickedScore(scored, picked) + richnessBonus,
    meanEnergy: computeMeanEnergy(picked),
  };
}

export function buildEnergyLiftChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
  options: DjChapterSelectionOptions,
): ProposedChapter | null {
  if (candidates.length === 0) {
    return null;
  }
  const scored: ScoredCandidate[] = candidates.map((c) => {
    const energy = estimateCandidateEnergy(c);
    const bpmBonus =
      c.audioFeatures?.bpm !== null &&
      c.audioFeatures?.bpm !== undefined &&
      c.audioFeatures.bpm >= 112
        ? 1.4
        : 0;
    const vibeBonus =
      c.vibes.includes("hype") || c.vibes.includes("gym") ? 2.8 : c.vibes.includes("car") ? 1.5 : 0;
    const likedBonus = c.track.preference === "liked" ? 1.0 : 0;
    const playBonus = Math.min(1.0, Math.log1p(c.track.playCount) * 0.4);
    const feedback = scoreFeedbackForCandidate(c, weights);
    return {
      candidate: c,
      score: energy * 4.2 + bpmBonus + vibeBonus + likedBonus + playBonus + feedback,
    };
  });

  const highEnergyPool = scored.filter((item) => estimateCandidateEnergy(item.candidate) >= 0.52);
  const workingPool = highEnergyPool.length >= MIN_DJ_SET_TRACK_COUNT ? highEnergyPool : scored;
  const targetCount =
    workingPool.length >= 8
      ? MAX_DJ_SET_TRACK_COUNT
      : Math.min(DEFAULT_DJ_SET_TRACK_COUNT, workingPool.length);
  const picked = pickDiverseCandidates(workingPool, targetCount, 1);
  if (picked.length === 0) {
    return null;
  }

  const gymCount = picked.filter((c) => c.vibes.includes("gym")).length;
  const hypeCount = picked.filter((c) => c.vibes.includes("hype")).length;
  let vibeSlug: VibeId = hypeCount >= gymCount ? "hype" : "gym";
  if (options.pivotRequested && options.previousVibeSlug === vibeSlug) {
    vibeSlug = vibeSlug === "hype" ? "gym" : "hype";
  }

  const tod = resolveDjTimeOfDayProfile(options.localHour);
  const lateNightAdjustment = tod.slot === "late-night" && !options.pivotRequested ? -2.4 : 0.2;

  return {
    kind: "energy_lift",
    headline: "Energy Lift",
    subtitle: "Stepping up tempo and punch track by track",
    vibeSlug,
    flowMode: "build",
    candidates: picked,
    chapterScore: meanPickedScore(workingPool, picked) + lateNightAdjustment,
    meanEnergy: computeMeanEnergy(picked),
  };
}

export function buildArtistSpotlightChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
): ProposedChapter | null {
  const byArtist = new Map<string, { displayName: string; items: DjCandidate[] }>();
  for (const c of candidates) {
    if (c.primaryArtistNormalized.length === 0 || c.primaryArtist === "Unknown Artist") {
      continue;
    }
    const existing = byArtist.get(c.primaryArtistNormalized);
    if (existing) {
      existing.items.push(c);
    } else {
      byArtist.set(c.primaryArtistNormalized, { displayName: c.primaryArtist, items: [c] });
    }
  }

  let bestGroup: { displayName: string; items: DjCandidate[]; artistScore: number } | null = null;
  for (const [normKey, group] of byArtist.entries()) {
    if (group.items.length < 2) {
      continue;
    }
    const totalPlays = group.items.reduce((sum, item) => sum + item.track.playCount, 0);
    const likedCount = group.items.filter((item) => item.track.preference === "liked").length;
    const feedbackWeight = weights.artist.get(normKey) ?? 0;
    const depthBonus = group.items.length >= MIN_DJ_SET_TRACK_COUNT ? 2.0 : 0.2;
    const artistScore =
      Math.log1p(totalPlays) * 2.1 +
      likedCount * 1.9 +
      Math.log1p(group.items.length) * 1.1 +
      depthBonus +
      feedbackWeight * 2.4;

    if (
      bestGroup === null ||
      artistScore > bestGroup.artistScore ||
      (artistScore === bestGroup.artistScore &&
        group.displayName.localeCompare(bestGroup.displayName) < 0)
    ) {
      bestGroup = { displayName: group.displayName, items: group.items, artistScore };
    }
  }

  if (!bestGroup) {
    return null;
  }

  const scored: ScoredCandidate[] = bestGroup.items.map((c) => ({
    candidate: c,
    score:
      Math.log1p(c.track.playCount) * 1.6 +
      (c.track.preference === "liked" ? 2.0 : 0) +
      scoreFeedbackForCandidate(c, weights),
  }));
  const targetCount = Math.min(DEFAULT_DJ_SET_TRACK_COUNT, bestGroup.items.length);
  const picked = pickDiverseCandidates(scored, targetCount, targetCount);
  if (picked.length === 0) {
    return null;
  }

  return {
    kind: "artist_spotlight",
    headline: `Artist Spotlight: ${bestGroup.displayName}`,
    subtitle: `A focused run from ${bestGroup.displayName}, sequenced smoothly`,
    flowMode: "smooth",
    candidates: picked,
    chapterScore: Math.min(
      8.5,
      bestGroup.artistScore * 0.72 + meanPickedScore(scored, picked) * 0.45,
    ),
    meanEnergy: computeMeanEnergy(picked),
  };
}

export function buildGenreDeepDiveChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
): ProposedChapter | null {
  const byGenre = new Map<string, { displayName: string; items: DjCandidate[] }>();
  for (const c of candidates) {
    for (let i = 0; i < c.normalizedGenres.length; i += 1) {
      const norm = c.normalizedGenres[i];
      const display = c.displayGenres[i];
      if (!norm || !display) {
        continue;
      }
      const existing = byGenre.get(norm);
      if (existing) {
        existing.items.push(c);
      } else {
        byGenre.set(norm, { displayName: display, items: [c] });
      }
    }
  }

  let bestGenre: { displayName: string; items: DjCandidate[]; genreScore: number } | null = null;
  for (const [normKey, group] of byGenre.entries()) {
    if (group.items.length < MIN_DJ_SET_TRACK_COUNT) {
      continue;
    }
    const totalPlays = group.items.reduce((sum, item) => sum + item.track.playCount, 0);
    const likedCount = group.items.filter((item) => item.track.preference === "liked").length;
    const feedbackWeight = weights.genre.get(normKey) ?? 0;
    const genericPenalty = isGenericGenre(group.displayName) ? -1.8 : 0;
    const genreScore =
      Math.log1p(totalPlays) * 1.5 +
      likedCount * 1.5 +
      Math.log1p(group.items.length) * 1.4 +
      feedbackWeight * 2.2 +
      genericPenalty;

    if (
      bestGenre === null ||
      genreScore > bestGenre.genreScore ||
      (genreScore === bestGenre.genreScore &&
        group.displayName.localeCompare(bestGenre.displayName) < 0)
    ) {
      bestGenre = { displayName: group.displayName, items: group.items, genreScore };
    }
  }

  if (!bestGenre) {
    return null;
  }

  const scored: ScoredCandidate[] = bestGenre.items.map((c) => ({
    candidate: c,
    score:
      Math.log1p(c.track.playCount) * 1.2 +
      (c.track.preference === "liked" ? 1.8 : 0) +
      scoreFeedbackForCandidate(c, weights),
  }));
  const targetCount =
    bestGenre.items.length >= 8
      ? MAX_DJ_SET_TRACK_COUNT
      : Math.min(DEFAULT_DJ_SET_TRACK_COUNT, bestGenre.items.length);
  const picked = pickDiverseCandidates(scored, targetCount, 2);
  if (picked.length === 0) {
    return null;
  }

  return {
    kind: "genre_deep_dive",
    headline: `${bestGenre.displayName} Deep Dive`,
    subtitle: `Cohesive cuts from your ${bestGenre.displayName} collection`,
    flowMode: "smooth",
    candidates: picked,
    chapterScore: Math.min(
      8.2,
      bestGenre.genreScore * 0.68 + meanPickedScore(scored, picked) * 0.5,
    ),
    meanEnergy: computeMeanEnergy(picked),
  };
}

export function buildFreshAdditionsChapter(
  candidates: readonly DjCandidate[],
  weights: DjFeedbackWeights,
  profile: DjProfileContext,
): ProposedChapter | null {
  if (candidates.length === 0) {
    return null;
  }
  const byNewest = [...candidates].sort((a, b) => {
    if (b.addedAtMs !== a.addedAtMs) {
      return b.addedAtMs - a.addedAtMs;
    }
    return a.track.id.localeCompare(b.track.id);
  });
  const topFreshPool = byNewest.slice(0, Math.min(24, byNewest.length));
  const scored: ScoredCandidate[] = topFreshPool.map((c, idx) => {
    const recencyScore = Math.max(0.5, 4.5 - idx * 0.22);
    const likedBonus = c.track.preference === "liked" ? 1.0 : 0;
    const feedback = scoreFeedbackForCandidate(c, weights);
    return { candidate: c, score: recencyScore + likedBonus + feedback };
  });
  const targetCount = Math.min(DEFAULT_DJ_SET_TRACK_COUNT, topFreshPool.length);
  const picked = pickDiverseCandidates(scored, targetCount, 1);
  if (picked.length === 0) {
    return null;
  }
  const coldStartBoost = profile.isColdStart ? 1.2 : 0;

  return {
    kind: "fresh_additions",
    headline: "Fresh Additions",
    subtitle: "Recent arrivals in your library, ready to spin",
    flowMode: "smooth",
    candidates: picked,
    chapterScore: meanPickedScore(scored, picked) + coldStartBoost,
    meanEnergy: computeMeanEnergy(picked),
  };
}
