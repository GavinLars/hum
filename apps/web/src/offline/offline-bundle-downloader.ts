import {
  type OfflineBundle,
  type StreamAudioVariant,
  StreamAudioVariantSchema,
  type StreamProfile,
  StreamProfileSchema,
  type Track,
  type TranscodeFormat,
  hasTrackCleanVariant,
  isTrackHiddenInFamilyMode,
  resolveTrackAudioVariant,
} from "@hum/domain";
import { type FetchLike, type HumApiClient, HumApiError } from "../api/client";
import {
  type OfflineAudioCacheAdapter,
  type StoragePersistenceAdapter,
  cacheArtworkVariantsIfMissing,
} from "./offline-cache";
import type { OfflineMetadataStore } from "./offline-store";
import { isQuotaExceededError } from "./offline-sync-helpers";
import {
  type OfflineDownloadQuality,
  selectOfflineTrackDownloadProfile,
} from "./profile-selection";
import { resolveAudioContentType } from "./range-response";
import {
  getCanonicalArtworkCacheKey,
  getCanonicalSquareArtworkCacheKey,
  getCanonicalTrackCacheKey,
} from "./sw-constants";

export interface OfflineBundleDownloadProgress {
  readonly bundleId: string;
  readonly bundleName: string;
  readonly completedTracks: number;
  readonly totalTracks: number;
  readonly downloadedBytes: number;
  readonly currentTrackTitle: string | null;
}

export interface DownloadOfflineBundleOptions {
  readonly quality?: OfflineDownloadQuality | undefined;
  readonly transcodeFormat?: TranscodeFormat | undefined;
  readonly familyMode?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((progress: OfflineBundleDownloadProgress) => void) | undefined;
}

export interface OfflineBundleDownloaderDeps {
  readonly apiClient: HumApiClient;
  readonly store: OfflineMetadataStore;
  readonly audioCache: OfflineAudioCacheAdapter;
  readonly artworkCache: OfflineAudioCacheAdapter;
  readonly storagePersistence: StoragePersistenceAdapter;
  readonly fetchFn: FetchLike;
  readonly now: () => string;
  readonly ensureAppShellReady?: ((signal?: AbortSignal) => Promise<void>) | undefined;
}

export async function recomputeBundleBytes(
  store: OfflineMetadataStore,
  trackIds: readonly string[],
): Promise<number> {
  let total = 0;
  for (const trackId of trackIds) {
    const record = await store.getCachedTrack(trackId);
    if (record) {
      total += record.cachedBytes;
    }
  }
  return total;
}

export async function pruneUnreferencedTracks(
  deps: Pick<OfflineBundleDownloaderDeps, "store" | "audioCache" | "artworkCache">,
  candidateTrackIds: readonly string[],
): Promise<void> {
  if (candidateTrackIds.length === 0) {
    return;
  }
  const { store, audioCache, artworkCache } = deps;
  const remainingBundles = await store.listBundles();
  const referenced = new Set<string>();
  for (const bundle of remainingBundles) {
    for (const id of bundle.trackIds) {
      referenced.add(id);
    }
    for (const id of bundle.cachedTrackIds) {
      referenced.add(id);
    }
  }

  const candidateArtworkHashes = new Set<string>();
  for (const trackId of candidateTrackIds) {
    if (!referenced.has(trackId)) {
      const record = await store.getCachedTrack(trackId);
      if (record?.track.artworkHash) {
        candidateArtworkHashes.add(record.track.artworkHash);
      }
      await audioCache.delete(getCanonicalTrackCacheKey(trackId, "original"));
      await audioCache.delete(getCanonicalTrackCacheKey(trackId, "clean"));
      await store.deleteCachedTrack(trackId);
      await store.deleteCachedLyrics(trackId);
    }
  }

  if (candidateArtworkHashes.size > 0) {
    const remainingTracks = await store.listCachedTracks();
    const referencedArtworkHashes = new Set<string>();
    for (const record of remainingTracks) {
      if (record.track.artworkHash) {
        referencedArtworkHashes.add(record.track.artworkHash);
      }
    }
    for (const hash of candidateArtworkHashes) {
      if (!referencedArtworkHashes.has(hash)) {
        await artworkCache.delete(getCanonicalArtworkCacheKey(hash));
        await artworkCache.delete(getCanonicalSquareArtworkCacheKey(hash));
      }
    }
  }
}

export async function downloadTracksIntoBundle(
  deps: OfflineBundleDownloaderDeps,
  params: {
    readonly bundleId: string;
    readonly bundleName: string;
    readonly smartPlaylistId: string | null;
    readonly tracks: readonly Track[];
    readonly downloadOptions: DownloadOfflineBundleOptions;
  },
): Promise<OfflineBundle> {
  const { apiClient, store, audioCache, artworkCache, storagePersistence, fetchFn, now } = deps;
  const { bundleId, bundleName, smartPlaylistId, tracks, downloadOptions } = params;
  const quality = downloadOptions.quality ?? "mobile-compact";
  const transcodeFormat: TranscodeFormat = downloadOptions.transcodeFormat ?? "aac";
  const familyMode = downloadOptions.familyMode ?? false;
  const bundleAudioVariant: StreamAudioVariant = familyMode ? "clean" : "original";

  // Request persistent storage (best effort; reduces iOS PWA cache eviction risk).
  await storagePersistence.requestPersist().catch(() => undefined);

  const eligibleTracks = familyMode
    ? tracks.filter((track) => !isTrackHiddenInFamilyMode(track, true))
    : tracks;
  const trackIds = eligibleTracks.map((track) => track.id);
  const previousBundle = await store.getBundle(bundleId);

  let resolvedBundleProfile: StreamProfile = "direct";
  const cachedTrackIds: string[] = [];
  let downloadedBytes = 0;

  const syncingBundle: OfflineBundle = {
    id: bundleId,
    name: bundleName,
    smartPlaylistId,
    trackIds,
    streamProfile: resolvedBundleProfile,
    status: "syncing",
    totalBytes: 0,
    cachedTrackIds: [],
    updatedAt: now(),
    audioVariant: bundleAudioVariant,
  };
  await store.putBundle(syncingBundle);

  downloadOptions.onProgress?.({
    bundleId,
    bundleName,
    completedTracks: 0,
    totalTracks: eligibleTracks.length,
    downloadedBytes: 0,
    currentTrackTitle: eligibleTracks[0]?.metadata.title ?? null,
  });

  let hadError = false;
  let fatalError: Error | null = null;
  const handledArtworkHashes = new Set<string>();

  for (let index = 0; index < eligibleTracks.length; index += 1) {
    if (downloadOptions.signal?.aborted) {
      hadError = true;
      break;
    }
    const track = eligibleTracks[index];
    if (!track) {
      continue;
    }

    downloadOptions.onProgress?.({
      bundleId,
      bundleName,
      completedTracks: cachedTrackIds.length,
      totalTracks: eligibleTracks.length,
      downloadedBytes,
      currentTrackTitle: track.metadata.title,
    });

    const selected = selectOfflineTrackDownloadProfile(track, quality, transcodeFormat);
    const requestedVariant = resolveTrackAudioVariant(track, familyMode);
    const explicitVariantParam =
      requestedVariant === "clean"
        ? ({ variant: "clean" as const } as const)
        : hasTrackCleanVariant(track)
          ? ({ variant: "original" as const } as const)
          : {};
    const streamUrl = apiClient.getTrackStreamUrl(track.id, {
      ...selected.streamOptions,
      ...explicitVariantParam,
    });
    const cacheKey = getCanonicalTrackCacheKey(track.id, requestedVariant);

    try {
      const response = await fetchFn(streamUrl, {
        method: "GET",
        credentials: "same-origin",
        ...(downloadOptions.signal ? { signal: downloadOptions.signal } : {}),
      });
      if (response.status === 401) {
        hadError = true;
        fatalError = new HumApiError(
          401,
          "UNAUTHORIZED",
          "Session expired while downloading Offline Bundle. Sign in again to resume.",
        );
        break;
      }
      if (!response.ok) {
        hadError = true;
        continue;
      }

      const audioBytes = await response.arrayBuffer();
      if (audioBytes.byteLength === 0) {
        hadError = true;
        continue;
      }
      const headerProfile = StreamProfileSchema.safeParse(
        response.headers.get("X-Hum-Stream-Profile"),
      );
      const actualProfile: StreamProfile = headerProfile.success
        ? headerProfile.data
        : selected.profile;
      const headerVariant = StreamAudioVariantSchema.safeParse(
        response.headers.get("X-Hum-Audio-Variant"),
      );
      const actualVariant: StreamAudioVariant = headerVariant.success
        ? headerVariant.data
        : requestedVariant;
      // Fail closed: never store non-clean audio bytes under the `?variant=clean` offline cache key.
      if (requestedVariant === "clean" && actualVariant !== "clean") {
        hadError = true;
        continue;
      }
      const contentType = resolveAudioContentType(
        audioBytes,
        response.headers.get("Content-Type"),
        actualProfile,
      );

      if (actualProfile === "transcoded") {
        resolvedBundleProfile = "transcoded";
      }

      const cacheResponse = new Response(audioBytes, {
        status: 200,
        headers: new Headers({
          "Content-Type": contentType,
          "Content-Length": String(audioBytes.byteLength),
          "Accept-Ranges": "bytes",
          "X-Hum-Stream-Profile": actualProfile,
          "X-Hum-Audio-Variant": actualVariant,
          "X-Hum-Offline-Cached": "1",
        }),
      });

      await audioCache.put(cacheKey, cacheResponse);
      await store.putCachedTrack({
        id: track.id,
        track,
        cachedBytes: audioBytes.byteLength,
        streamProfile: actualProfile,
        audioVariant: actualVariant,
        cachedAt: now(),
      });

      if (track.artworkHash && !handledArtworkHashes.has(track.artworkHash)) {
        handledArtworkHashes.add(track.artworkHash);
        try {
          await cacheArtworkVariantsIfMissing(
            artworkCache,
            apiClient,
            fetchFn,
            track.artworkHash,
            downloadOptions.signal,
          );
        } catch (artErr: unknown) {
          if (isQuotaExceededError(artErr)) {
            throw artErr;
          }
          // Non-fatal artwork fetch failure should not block audio caching.
        }
      }

      try {
        const lyrics = await apiClient.getTrackLyrics(track.id, downloadOptions.signal);
        await store.putCachedLyrics(lyrics);
      } catch (lyricsErr: unknown) {
        if (isQuotaExceededError(lyricsErr)) {
          throw lyricsErr;
        }
        // Non-fatal lyrics fetch failure should not block audio caching.
      }

      cachedTrackIds.push(track.id);
      downloadedBytes += audioBytes.byteLength;

      await store.putBundle({
        id: bundleId,
        name: bundleName,
        smartPlaylistId,
        trackIds,
        streamProfile: resolvedBundleProfile,
        status: "syncing",
        totalBytes: downloadedBytes,
        cachedTrackIds: [...cachedTrackIds],
        updatedAt: now(),
        audioVariant: bundleAudioVariant,
      });
    } catch (err: unknown) {
      hadError = true;
      if (isQuotaExceededError(err)) {
        fatalError = new Error(
          "Device storage quota exceeded while caching Offline Bundle. Evict an existing bundle or free device space.",
        );
        break;
      }
    }
  }

  if (!hadError && !downloadOptions.signal?.aborted && deps.ensureAppShellReady) {
    await deps.ensureAppShellReady(downloadOptions.signal).catch(() => undefined);
  }

  const finalTotalBytes = await recomputeBundleBytes(store, cachedTrackIds);
  const finalBundle: OfflineBundle = {
    id: bundleId,
    name: bundleName,
    smartPlaylistId,
    trackIds,
    streamProfile: resolvedBundleProfile,
    status: hadError ? "error" : "ready",
    totalBytes: finalTotalBytes,
    cachedTrackIds,
    updatedAt: now(),
    audioVariant: bundleAudioVariant,
  };
  await store.putBundle(finalBundle);

  // Evict tracks that used to belong to this bundle if no other bundle references them.
  if (previousBundle) {
    const removedFromBundle = previousBundle.trackIds.filter((id) => !trackIds.includes(id));
    await pruneUnreferencedTracks(deps, removedFromBundle);
  }

  downloadOptions.onProgress?.({
    bundleId,
    bundleName,
    completedTracks: cachedTrackIds.length,
    totalTracks: eligibleTracks.length,
    downloadedBytes: finalTotalBytes,
    currentTrackTitle: null,
  });

  if (fatalError) {
    throw fatalError;
  }

  return finalBundle;
}
