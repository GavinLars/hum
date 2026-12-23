import {
  type StreamAudioVariant,
  type TrackAudioAnalysis,
  isTrackHiddenInFamilyMode,
} from "@hum/domain";
import { detectOfflineWithoutSwController } from "./audio-events";
import {
  type CrossfadeAudioElement,
  type CrossfadeConfigSnapshot,
  type CrossfadeNextCandidate,
  type CrossfadePhase,
  type CrossfadePlan,
  type DesktopCrossfadeEngine,
  type DesktopCrossfadeEngineOptions,
  MIN_EFFECTIVE_CROSSFADE_SECONDS,
  computeCrossfadePlan,
  computeIncomingLoudnessScale,
  resolveCrossfadeNextCandidate,
} from "./crossfade-planning";
import { resolveStreamVariantForPlayer } from "./family-mode-queue";
import type { PlaybackAudioSource } from "./playback-log";
import { advancePlaybackQueue, getCurrentTrackId } from "./playback-queue";
import { isIosWebKit } from "./web-audio-eq";

export {
  type CrossfadeAudioElement,
  type CrossfadeConfigSnapshot,
  type CrossfadeDeckPromotion,
  type CrossfadeNextCandidate,
  type CrossfadePhase,
  type CrossfadePlan,
  type CrossfadePlanInput,
  type CrossfadeWebAudioBridge,
  type DesktopCrossfadeEngine,
  type DesktopCrossfadeEngineOptions,
  MAX_CROSSFADE_TRACK_RATIO,
  MAX_SMART_SILENCE_TRIM_SECONDS,
  MIN_EFFECTIVE_CROSSFADE_SECONDS,
  PRE_STAGE_LEAD_SECONDS,
  type SwappableAudioAdapter,
  computeCrossfadePlan,
  computeIncomingLoudnessScale,
  createSwappableAudioAdapter,
  resolveCrossfadeNextCandidate,
} from "./crossfade-planning";

function clearAudioElement(audio: CrossfadeAudioElement): void {
  audio.pause();
  audio.removeAttribute?.("src");
  audio.src = "";
  audio.load();
}

/**
 * Headless Desktop-only (`!isIosWebKit()`) dual-deck equal-power crossfade engine.
 * - 100% bypassed when `isIosWebKit()` returns true (never creates a staging deck or touches Web Audio).
 * - Resolves Deck B fail-closed via `resolveStreamVariantForPlayer` + `OfflineBundle` fallback.
 * - Cancels immediately and cleanly tears down Deck B on manual skip, seek, pause, Repeat One,
 *   FamilyMode restriction, or SleepTimer fade/expiry.
 */
export function createDesktopCrossfadeEngine<
  TAudio extends CrossfadeAudioElement = CrossfadeAudioElement,
>(options: DesktopCrossfadeEngineOptions<TAudio>): DesktopCrossfadeEngine<TAudio> {
  const checkIos = options.isIosWebKit ?? (() => isIosWebKit());
  const isOfflineNoSw = options.isOfflineWithoutSwController ?? detectOfflineWithoutSwController;

  let phase: CrossfadePhase = "idle";
  let stagingAudio: TAudio | null = null;
  let stagedForOutgoingTrackId: string | null = null;
  let stagedCandidate: CrossfadeNextCandidate | null = null;
  let stagedSource: PlaybackAudioSource = "sw-or-network";
  let stagedBlobUrl: string | null = null;
  let stagedCueSeconds = 0;
  let stagedCueApplied = false;
  let stagedReady = false;
  let stagedOfflineFallbackTried = false;
  let failedStageKey: string | null = null;
  let stageNonce = 0;
  let analysisAbortController: AbortController | null = null;
  let completionTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFadeFromAudio: TAudio | null = null;
  let activeFadeToAudio: TAudio | null = null;
  let activeFadeOutgoingDuration = 0;
  let detachStagingListeners: (() => void) | null = null;

  const MAX_ANALYSIS_CACHE_ENTRIES = 200;
  const analysisCache = new Map<string, TrackAudioAnalysis>();

  function stageKey(outgoingId: string, incomingId: string, variant: StreamAudioVariant): string {
    return `${outgoingId}::${incomingId}::${variant}`;
  }

  function clearCompletionTimer(): void {
    if (completionTimer !== null) {
      clearTimeout(completionTimer);
      completionTimer = null;
    }
  }

  function revokeStagedBlobUrl(): void {
    if (stagedBlobUrl) {
      URL.revokeObjectURL(stagedBlobUrl);
      stagedBlobUrl = null;
    }
  }

  function abortAnalysisFetch(): void {
    if (analysisAbortController) {
      analysisAbortController.abort();
      analysisAbortController = null;
    }
  }

  function detachDeckListeners(): void {
    if (detachStagingListeners) {
      detachStagingListeners();
      detachStagingListeners = null;
    }
  }

  function resetStageState(clearAudio: boolean): void {
    stageNonce += 1;
    clearCompletionTimer();
    abortAnalysisFetch();
    detachDeckListeners();
    if (clearAudio && stagingAudio) {
      clearAudioElement(stagingAudio);
    }
    revokeStagedBlobUrl();
    phase = "idle";
    stagedForOutgoingTrackId = null;
    stagedCandidate = null;
    stagedSource = "sw-or-network";
    stagedCueSeconds = 0;
    stagedCueApplied = false;
    stagedReady = false;
    stagedOfflineFallbackTried = false;
    activeFadeFromAudio = null;
    activeFadeToAudio = null;
    activeFadeOutgoingDuration = 0;
  }

  function cancelInternal(clearFailedKey: boolean): void {
    if (checkIos()) {
      return;
    }
    if (clearFailedKey) {
      failedStageKey = null;
    }
    const activeAudio = activeFadeFromAudio ?? options.getActiveAudio();
    const inactiveAudio = activeFadeToAudio ?? stagingAudio;
    if (activeAudio && inactiveAudio) {
      options.webAudioEngine.cancelCrossfade(activeAudio, inactiveAudio);
    }
    resetStageState(true);
  }

  function cancel(): void {
    cancelInternal(true);
  }

  function fetchAnalysisIfNeeded(trackId: string, signal: AbortSignal): void {
    if (!options.getTrackAudioAnalysis || analysisCache.has(trackId)) {
      return;
    }
    void options
      .getTrackAudioAnalysis(trackId, signal)
      .then((result) => {
        if (!signal.aborted && result !== null) {
          if (analysisCache.size >= MAX_ANALYSIS_CACHE_ENTRIES) {
            const oldestKey = analysisCache.keys().next().value;
            if (oldestKey !== undefined) {
              analysisCache.delete(oldestKey);
            }
          }
          analysisCache.set(trackId, result);
        }
      })
      .catch(() => {
        // Ignore transient/offline analysis lookup failures; crossfade falls back gracefully.
      });
  }

  function applyCueToStaging(audio: CrossfadeAudioElement, cueSeconds: number): void {
    if (cueSeconds <= 0 || stagedCueApplied) {
      return;
    }
    try {
      audio.currentTime = cueSeconds;
      stagedCueApplied = true;
    } catch {
      // Metadata may not be ready yet; loadedmetadata listener will apply the cue.
    }
  }

  function loadStagingSource(
    audio: CrossfadeAudioElement,
    candidate: CrossfadeNextCandidate,
    expectedNonce: number,
  ): void {
    const loadNetwork = (): void => {
      stagedSource = "sw-or-network";
      audio.src = options.getTrackStreamUrl(candidate.nextTrack.id, candidate.streamOptions);
      audio.load();
    };

    if (isOfflineNoSw() && options.resolveOfflineAudioUrl) {
      stagedOfflineFallbackTried = true;
      stagedSource = "blob";
      void options
        .resolveOfflineAudioUrl(candidate.nextTrack.id, candidate.variant)
        .catch(() => null)
        .then((blobUrl) => {
          if (stageNonce !== expectedNonce || phase !== "staging") {
            if (blobUrl) {
              URL.revokeObjectURL(blobUrl);
            }
            return;
          }
          if (blobUrl) {
            revokeStagedBlobUrl();
            stagedBlobUrl = blobUrl;
            audio.src = blobUrl;
            audio.load();
            return;
          }
          failedStageKey = stageKey(
            stagedForOutgoingTrackId ?? "",
            candidate.nextTrack.id,
            candidate.variant,
          );
          resetStageState(true);
        });
      return;
    }

    loadNetwork();
  }

  function beginStaging(
    activeAudio: TAudio,
    outgoingTrackId: string,
    candidate: CrossfadeNextCandidate,
    plan: Extract<CrossfadePlan, { readonly enabled: true }>,
    config: CrossfadeConfigSnapshot,
  ): void {
    if (!stagingAudio) {
      stagingAudio = options.createStagingAudio();
    }
    const deckB = stagingAudio;
    const { volume, muted } = options.getVolumeAndMuted();
    deckB.volume = volume;
    deckB.muted = muted;

    const attached = options.webAudioEngine.attachDualDecks(activeAudio, deckB);
    if (!attached) {
      failedStageKey = stageKey(outgoingTrackId, candidate.nextTrack.id, candidate.variant);
      return;
    }

    stageNonce += 1;
    const expectedNonce = stageNonce;
    phase = "staging";
    stagedForOutgoingTrackId = outgoingTrackId;
    stagedCandidate = candidate;
    stagedCueSeconds = plan.incomingCueSeconds;
    stagedCueApplied = false;
    stagedReady = false;
    stagedOfflineFallbackTried = false;

    abortAnalysisFetch();
    if (config.smartCrossfade || config.loudnessNormalizationEnabled) {
      analysisAbortController = new AbortController();
      fetchAnalysisIfNeeded(outgoingTrackId, analysisAbortController.signal);
      fetchAnalysisIfNeeded(candidate.nextTrack.id, analysisAbortController.signal);
    }

    const handleLoadedMetadata = (): void => {
      if (stageNonce !== expectedNonce || phase !== "staging") {
        return;
      }
      applyCueToStaging(deckB, stagedCueSeconds);
    };
    const handleCanPlay = (): void => {
      if (stageNonce !== expectedNonce) {
        return;
      }
      stagedReady = true;
      applyCueToStaging(deckB, stagedCueSeconds);
    };
    const handleError = (): void => {
      if (stageNonce !== expectedNonce) {
        return;
      }
      if (phase === "staging" && !stagedOfflineFallbackTried && options.resolveOfflineAudioUrl) {
        stagedOfflineFallbackTried = true;
        void options
          .resolveOfflineAudioUrl(candidate.nextTrack.id, candidate.variant)
          .catch(() => null)
          .then((blobUrl) => {
            if (stageNonce !== expectedNonce || phase !== "staging") {
              if (blobUrl) {
                URL.revokeObjectURL(blobUrl);
              }
              return;
            }
            if (blobUrl) {
              revokeStagedBlobUrl();
              stagedBlobUrl = blobUrl;
              stagedSource = "blob";
              deckB.src = blobUrl;
              deckB.load();
              return;
            }
            failedStageKey = stageKey(outgoingTrackId, candidate.nextTrack.id, candidate.variant);
            resetStageState(true);
          });
        return;
      }
      failedStageKey = stageKey(outgoingTrackId, candidate.nextTrack.id, candidate.variant);
      cancelInternal(false);
    };

    deckB.addEventListener("loadedmetadata", handleLoadedMetadata);
    deckB.addEventListener("canplay", handleCanPlay);
    deckB.addEventListener("error", handleError);
    detachStagingListeners = (): void => {
      deckB.removeEventListener("loadedmetadata", handleLoadedMetadata);
      deckB.removeEventListener("canplay", handleCanPlay);
      deckB.removeEventListener("error", handleError);
    };

    loadStagingSource(deckB, candidate, expectedNonce);
  }

  function finalizeCrossfade(): boolean {
    if (phase !== "crossfading" || !activeFadeFromAudio || !activeFadeToAudio || !stagedCandidate) {
      return false;
    }

    const oldAudio = activeFadeFromAudio;
    const newAudio = activeFadeToAudio;
    const candidate = stagedCandidate;
    const promotedBlobUrl = stagedBlobUrl;
    const promotedSource = stagedSource;
    const outgoingEndedTimeSeconds = Math.max(oldAudio.currentTime, activeFadeOutgoingDuration);

    // Recompute queue advance and fail-closed FamilyMode/SleepTimer guards against the latest
    // live state so edits/toggles during overlap can never promote an unsafe or unwanted deck.
    const sleepTimer = options.getSleepTimerState();
    if (sleepTimer.mode === "end_of_track" || sleepTimer.isFadingOut) {
      cancel();
      return false;
    }
    const latestQueue = options.getQueueState();
    if (latestQueue.queue.repeatMode === "one") {
      cancel();
      return false;
    }
    const freshNextQueue = advancePlaybackQueue(latestQueue, "ended");
    const freshNextId = getCurrentTrackId(freshNextQueue.queue);
    if (freshNextId !== candidate.nextTrack.id) {
      cancel();
      return false;
    }
    const familyMode = options.getFamilyMode();
    const latestNextTrack = options.getTrackById(candidate.nextTrack.id);
    if (
      !latestNextTrack ||
      isTrackHiddenInFamilyMode(latestNextTrack, familyMode) ||
      resolveStreamVariantForPlayer(latestNextTrack, familyMode).variant !== candidate.variant
    ) {
      cancel();
      return false;
    }

    stageNonce += 1;
    clearCompletionTimer();
    abortAnalysisFetch();
    detachDeckListeners();

    options.webAudioEngine.completeCrossfade(newAudio, oldAudio);

    // Swap Deck B -> active Deck A; old Deck A becomes the clean idle staging deck.
    stagedBlobUrl = null;
    phase = "idle";
    stagedForOutgoingTrackId = null;
    stagedCandidate = null;
    stagedSource = "sw-or-network";
    stagedCueSeconds = 0;
    stagedCueApplied = false;
    stagedReady = false;
    stagedOfflineFallbackTried = false;
    activeFadeFromAudio = null;
    activeFadeToAudio = null;
    activeFadeOutgoingDuration = 0;
    failedStageKey = null;
    stagingAudio = oldAudio;

    options.onPromoteDeck({
      oldAudio,
      newAudio,
      nextQueueState: freshNextQueue,
      nextTrack: latestNextTrack,
      nextVariant: candidate.variant,
      nextSource: promotedSource,
      nextBlobUrl: promotedBlobUrl,
      outgoingEndedTimeSeconds,
    });

    clearAudioElement(oldAudio);
    return true;
  }

  function startFade(
    activeAudio: TAudio,
    deckB: TAudio,
    outgoingTrackId: string,
    candidate: CrossfadeNextCandidate,
    outgoingDuration: number,
    fadeDurationSeconds: number,
    cueSeconds: number,
    config: CrossfadeConfigSnapshot,
  ): void {
    const expectedNonce = stageNonce;
    const { volume, muted } = options.getVolumeAndMuted();
    deckB.volume = volume;
    deckB.muted = muted;

    if (cueSeconds > 0 && !stagedCueApplied) {
      applyCueToStaging(deckB, cueSeconds);
    }

    const fromAnalysis = analysisCache.get(outgoingTrackId) ?? null;
    const toAnalysis = analysisCache.get(candidate.nextTrack.id) ?? null;
    const toGainScale = computeIncomingLoudnessScale(
      fromAnalysis,
      toAnalysis,
      config.loudnessNormalizationEnabled,
      config.eqEnabled,
    );

    const scheduled = options.webAudioEngine.scheduleCrossfade(
      activeAudio,
      deckB,
      fadeDurationSeconds,
      { toGainScale },
    );
    if (!scheduled) {
      failedStageKey = stageKey(outgoingTrackId, candidate.nextTrack.id, candidate.variant);
      cancelInternal(false);
      return;
    }

    phase = "crossfading";
    activeFadeFromAudio = activeAudio;
    activeFadeToAudio = deckB;
    activeFadeOutgoingDuration = outgoingDuration;

    const playPromise = deckB.play();
    if (playPromise !== undefined) {
      void playPromise.catch(() => {
        if (stageNonce !== expectedNonce || phase !== "crossfading") {
          return;
        }
        failedStageKey = stageKey(outgoingTrackId, candidate.nextTrack.id, candidate.variant);
        cancelInternal(false);
      });
    }

    clearCompletionTimer();
    completionTimer = setTimeout(
      () => {
        if (stageNonce !== expectedNonce) {
          return;
        }
        finalizeCrossfade();
      },
      Math.max(50, Math.round(fadeDurationSeconds * 1000)),
    );
  }

  return {
    getPhase(): CrossfadePhase {
      return phase;
    },

    getStagingAudio(): TAudio | null {
      return stagingAudio;
    },

    onTimeUpdate(currentTimeSeconds: number, durationSeconds: number): void {
      if (checkIos()) {
        return;
      }

      const config = options.getConfig();
      if (config.crossfadeSeconds <= 0) {
        if (phase !== "idle") {
          cancel();
        }
        return;
      }

      const sleepTimer = options.getSleepTimerState();
      if (sleepTimer.mode === "end_of_track" || sleepTimer.isFadingOut) {
        if (phase !== "idle") {
          cancel();
        }
        return;
      }

      const activeAudio = options.getActiveAudio();
      const loadedTrackId = options.getLoadedTrackId();
      if (!activeAudio || !loadedTrackId) {
        if (phase === "crossfading") {
          cancel();
        }
        return;
      }
      if (activeAudio.ended) {
        if (phase === "crossfading") {
          finalizeCrossfade();
        }
        return;
      }
      if (activeAudio.paused) {
        if (phase === "crossfading") {
          cancel();
        }
        return;
      }

      const queueState = options.getQueueState();
      const familyMode = options.getFamilyMode();

      if (phase === "crossfading") {
        const latestNextTrack = stagedCandidate
          ? options.getTrackById(stagedCandidate.nextTrack.id)
          : null;
        if (
          queueState.queue.repeatMode === "one" ||
          !stagedCandidate ||
          !latestNextTrack ||
          isTrackHiddenInFamilyMode(latestNextTrack, familyMode) ||
          resolveStreamVariantForPlayer(latestNextTrack, familyMode).variant !==
            stagedCandidate.variant
        ) {
          cancel();
        }
        return;
      }

      const candidate = resolveCrossfadeNextCandidate(queueState, options.getTrackById, familyMode);
      if (!candidate) {
        if (phase !== "idle") {
          cancel();
        }
        return;
      }

      if (
        phase === "staging" &&
        (stagedForOutgoingTrackId !== loadedTrackId ||
          stagedCandidate?.nextTrack.id !== candidate.nextTrack.id ||
          stagedCandidate.variant !== candidate.variant)
      ) {
        resetStageState(true);
      }

      const key = stageKey(loadedTrackId, candidate.nextTrack.id, candidate.variant);
      if (failedStageKey === key) {
        return;
      }

      const outgoingTrack = options.getTrackById(loadedTrackId);
      const outgoingDuration =
        Number.isFinite(durationSeconds) && durationSeconds > 0
          ? durationSeconds
          : (outgoingTrack?.durationSeconds ?? 0);

      const fromAnalysis = analysisCache.get(loadedTrackId) ?? null;
      const toAnalysis = analysisCache.get(candidate.nextTrack.id) ?? null;
      const plan = computeCrossfadePlan({
        requestedCrossfadeSeconds: config.crossfadeSeconds,
        smartCrossfade: config.smartCrossfade,
        outgoingDurationSeconds: outgoingDuration,
        incomingDurationSeconds: candidate.nextTrack.durationSeconds,
        outgoingOutroSilenceMs: fromAnalysis?.audioFeatures?.outroSilenceMs,
        incomingIntroSilenceMs: toAnalysis?.audioFeatures?.introSilenceMs,
      });

      if (!plan.enabled) {
        if (phase !== "idle") {
          resetStageState(true);
        }
        return;
      }

      if (phase === "idle") {
        if (currentTimeSeconds >= plan.preStageTimeSeconds) {
          beginStaging(activeAudio, loadedTrackId, candidate, plan, config);
        }
        return;
      }

      // phase === "staging"
      stagedCueSeconds = plan.incomingCueSeconds;
      if (currentTimeSeconds < plan.fadeStartTimeSeconds) {
        return;
      }

      const remainingAudible = Math.max(
        0,
        outgoingDuration - plan.outroTrimSeconds - currentTimeSeconds,
      );
      const fadeDuration = Math.min(plan.effectiveCrossfadeSeconds, remainingAudible);
      if (fadeDuration < MIN_EFFECTIVE_CROSSFADE_SECONDS) {
        failedStageKey = key;
        resetStageState(true);
        return;
      }

      if (!stagingAudio || (!stagedReady && stagingAudio.readyState < 2)) {
        return;
      }

      startFade(
        activeAudio,
        stagingAudio,
        loadedTrackId,
        candidate,
        outgoingDuration,
        fadeDuration,
        plan.incomingCueSeconds,
        config,
      );
    },

    syncVolumeAndMuted(volume: number, muted: boolean): void {
      if (checkIos() || !stagingAudio) {
        return;
      }
      stagingAudio.volume = volume;
      stagingAudio.muted = muted;
    },

    completeIfInFlight(): boolean {
      if (checkIos() || phase !== "crossfading") {
        return false;
      }
      return finalizeCrossfade();
    },

    cancel,

    dispose(): void {
      cancel();
      analysisCache.clear();
      stagingAudio = null;
    },
  };
}
