import type { ArtistMediaRecord, HumDatabase, OwnedArtistMediaProfile } from "@hum/db";
import {
  type ArtistMedia,
  type ArtistMediaAssetKind,
  type ArtistMediaEnrichRequest,
  type ArtistMediaEnrichResult,
  type ArtistMediaOverrideInput,
  type SimilarArtist,
  buildArtistMediaAssetUrl,
  computeOwnedSimilarArtists,
  deriveEditorialAccentHex,
  extractPrimaryArtist,
  normalizeArtistKey,
} from "@hum/domain";
import {
  type ArtistMediaStore,
  type ResolvedArtistMediaFile,
  extractArtistMediaVersionTag,
} from "@hum/library-indexer";
import {
  type ArtistMediaFetchLike,
  type ArtistMediaFetcher,
  type ArtistMediaSleepFn,
  createArtistMediaFetcher,
} from "./artist-media-fetcher.js";
import { ApiError } from "./errors.js";

export interface ArtistMediaUploadedAssets {
  readonly portrait?: { readonly mimeType: string; readonly data: Uint8Array } | undefined;
  readonly heroImage?: { readonly mimeType: string; readonly data: Uint8Array } | undefined;
  readonly wordmark?: { readonly mimeType: string; readonly data: Uint8Array } | undefined;
  readonly heroVideo?: { readonly mimeType: string; readonly data: Uint8Array } | undefined;
}

export interface ArtistMediaServiceOptions {
  readonly db: HumDatabase;
  readonly store: ArtistMediaStore;
  readonly serverVersion: string;
  readonly fetcher?: ArtistMediaFetcher | undefined;
  readonly fetchImpl?: ArtistMediaFetchLike | undefined;
  readonly timeoutMs?: number | undefined;
  readonly imageTimeoutMs?: number | undefined;
  readonly minIntervalMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly sleep?: ArtistMediaSleepFn | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface ArtistMediaService {
  readonly store: ArtistMediaStore;
  getArtistMedia(artistName: string): ArtistMedia;
  resolveAssetFile(
    artistName: string,
    kind: ArtistMediaAssetKind,
  ): Promise<ResolvedArtistMediaFile | null>;
  enrichArtists(
    request?: ArtistMediaEnrichRequest & { readonly signal?: AbortSignal | undefined },
  ): Promise<ArtistMediaEnrichResult>;
  applyManualOverride(
    artistName: string,
    input: ArtistMediaOverrideInput,
    uploads?: ArtistMediaUploadedAssets,
  ): Promise<ArtistMedia>;
}

function canonicalArtistInfo(artistName: string): {
  readonly primaryName: string;
  readonly artistKey: string;
} {
  const trimmed = artistName.trim();
  const primaryName = extractPrimaryArtist(trimmed) || trimmed;
  const artistKey = normalizeArtistKey(primaryName);
  return { primaryName, artistKey };
}

function assetPathForKind(record: ArtistMediaRecord, kind: ArtistMediaAssetKind): string | null {
  switch (kind) {
    case "portrait":
      return record.portraitPath;
    case "hero_image":
      return record.heroImagePath;
    case "wordmark":
      return record.wordmarkPath;
    case "hero_video":
      return record.heroVideoPath;
  }
}

export function createArtistMediaService(options: ArtistMediaServiceOptions): ArtistMediaService {
  const { db, store } = options;
  const nowFn = options.now ?? (() => new Date());
  const fetcher: ArtistMediaFetcher =
    options.fetcher ??
    createArtistMediaFetcher({
      serverVersion: options.serverVersion,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      imageTimeoutMs: options.imageTimeoutMs,
      minIntervalMs: options.minIntervalMs,
      maxRetries: options.maxRetries,
      maxImageBytes: store.maxImageBytes,
      sleep: options.sleep,
      nowMs: () => nowFn().getTime(),
    });

  function buildArtistMediaResponse(
    artistKey: string,
    fallbackDisplayName: string,
    record: ArtistMediaRecord | null,
  ): ArtistMedia {
    const ownedDisplayName = db.artistMedia.getOwnedArtistDisplayName(artistKey);
    const displayName = record?.displayName ?? ownedDisplayName ?? fallbackDisplayName;

    const ownedSimilarRows = db.artistMedia.listOwnedSimilarArtists(artistKey);
    const similarArtists: SimilarArtist[] = ownedSimilarRows.map((row) => {
      const hasPortrait = row.portraitPath !== null && row.portraitPath.trim().length > 0;
      const versionTag = extractArtistMediaVersionTag(row.portraitPath);
      return {
        artistKey: row.artistKey,
        displayName: row.displayName,
        score: row.score,
        source: row.source,
        hasPortrait,
        portraitUrl: hasPortrait
          ? buildArtistMediaAssetUrl(row.displayName, "portrait", versionTag)
          : null,
        fallbackArtworkHash: row.fallbackArtworkHash,
      };
    });

    const hasPortrait = record?.portraitPath !== null && record?.portraitPath !== undefined;
    const hasHeroImage = record?.heroImagePath !== null && record?.heroImagePath !== undefined;
    const hasWordmark = record?.wordmarkPath !== null && record?.wordmarkPath !== undefined;
    const hasHeroVideo = record?.heroVideoPath !== null && record?.heroVideoPath !== undefined;

    return {
      artistKey,
      displayName,
      bio: record?.bio ?? null,
      accentHex: record?.accentHex ?? null,
      source: record?.source ?? "none",
      manualOverride: record?.manualOverride ?? false,
      hasPortrait,
      portraitUrl: hasPortrait
        ? buildArtistMediaAssetUrl(
            displayName,
            "portrait",
            extractArtistMediaVersionTag(record.portraitPath),
          )
        : null,
      hasHeroImage,
      heroImageUrl: hasHeroImage
        ? buildArtistMediaAssetUrl(
            displayName,
            "hero_image",
            extractArtistMediaVersionTag(record.heroImagePath),
          )
        : null,
      hasWordmark,
      wordmarkUrl: hasWordmark
        ? buildArtistMediaAssetUrl(
            displayName,
            "wordmark",
            extractArtistMediaVersionTag(record.wordmarkPath),
          )
        : null,
      hasHeroVideo,
      heroVideoUrl: hasHeroVideo
        ? buildArtistMediaAssetUrl(
            displayName,
            "hero_video",
            extractArtistMediaVersionTag(record.heroVideoPath),
          )
        : null,
      enrichedAt: record?.enrichedAt ?? null,
      updatedAt: record?.updatedAt ?? nowFn().toISOString(),
      similarArtists,
    };
  }

  async function enrichSingleArtistProfile(
    profile: OwnedArtistMediaProfile,
    allOwnedProfiles: readonly OwnedArtistMediaProfile[],
    existing: ArtistMediaRecord | null,
    force: boolean,
    signal?: AbortSignal,
  ): Promise<{
    readonly status: "enriched" | "skipped_manual" | "skipped_existing" | "failed";
    readonly similarLinksUpdated: number;
  }> {
    if (existing?.manualOverride) {
      return { status: "skipped_manual", similarLinksUpdated: 0 };
    }
    if (!force && existing?.enrichedAt !== null && existing !== null) {
      return { status: "skipped_existing", similarLinksUpdated: 0 };
    }

    try {
      const fetched = await fetcher.fetchArtistMedia(profile.displayName, signal);

      let portraitPath: string | null = null;
      if (fetched.portraitUrl !== null) {
        const downloaded = await fetcher.downloadImage(fetched.portraitUrl, signal);
        if (downloaded !== null) {
          const stored = await store.storeImage({
            artistKey: profile.artistKey,
            kind: "portrait",
            rawMimeType: downloaded.mimeType,
            data: downloaded.data,
          });
          portraitPath = stored?.relativePath ?? null;
        }
      }

      let heroImagePath: string | null = null;
      if (fetched.heroImageUrl !== null) {
        if (fetched.heroImageUrl === fetched.portraitUrl && portraitPath !== null) {
          heroImagePath = portraitPath;
        } else {
          const downloaded = await fetcher.downloadImage(fetched.heroImageUrl, signal);
          if (downloaded !== null) {
            const stored = await store.storeImage({
              artistKey: profile.artistKey,
              kind: "hero_image",
              rawMimeType: downloaded.mimeType,
              data: downloaded.data,
            });
            heroImagePath = stored?.relativePath ?? null;
          }
        }
      }

      let wordmarkPath: string | null = null;
      if (fetched.wordmarkUrl !== null) {
        const downloaded = await fetcher.downloadImage(fetched.wordmarkUrl, signal);
        if (downloaded !== null) {
          const stored = await store.storeImage({
            artistKey: profile.artistKey,
            kind: "wordmark",
            rawMimeType: downloaded.mimeType,
            data: downloaded.data,
          });
          wordmarkPath = stored?.relativePath ?? null;
        }
      }

      const nowIso = nowFn().toISOString();
      const upsertResult = db.artistMedia.upsertEnriched({
        artistKey: profile.artistKey,
        displayName: profile.displayName,
        bio: fetched.bio,
        portraitPath,
        heroImagePath,
        wordmarkPath,
        heroVideoPath: existing?.heroVideoPath ?? null,
        accentHex: existing?.accentHex ?? deriveEditorialAccentHex(profile.artistKey),
        source: fetched.source,
        enrichedAt: nowIso,
        updatedAt: nowIso,
      });

      if (upsertResult.skippedManual) {
        // Clean up any newly written files if a concurrent manual override won the race.
        for (const p of [portraitPath, heroImagePath, wordmarkPath]) {
          if (
            p !== null &&
            p !== upsertResult.record.portraitPath &&
            p !== upsertResult.record.heroImagePath &&
            p !== upsertResult.record.wordmarkPath
          ) {
            await store.deleteFile(p);
          }
        }
        return { status: "skipped_manual", similarLinksUpdated: 0 };
      }

      // Clean up replaced old disk assets when paths changed.
      const newPaths = new Set([
        upsertResult.record.portraitPath,
        upsertResult.record.heroImagePath,
        upsertResult.record.wordmarkPath,
        upsertResult.record.heroVideoPath,
      ]);
      for (const oldPath of [
        existing?.portraitPath ?? null,
        existing?.heroImagePath ?? null,
        existing?.wordmarkPath ?? null,
      ]) {
        if (oldPath !== null && !newPaths.has(oldPath)) {
          await store.deleteFile(oldPath);
        }
      }

      const similarLinks = computeOwnedSimilarArtists({
        targetArtistKey: profile.artistKey,
        ownedArtists: allOwnedProfiles,
        externalRelatedNames: fetched.relatedArtistNames,
      });
      const similarLinksUpdated = db.artistMedia.replaceSimilarArtists({
        artistKey: profile.artistKey,
        items: similarLinks,
      });

      return { status: "enriched", similarLinksUpdated };
    } catch {
      return { status: "failed", similarLinksUpdated: 0 };
    }
  }

  return {
    store,

    getArtistMedia(artistName: string): ArtistMedia {
      const { primaryName, artistKey } = canonicalArtistInfo(artistName);
      if (artistKey.length === 0) {
        throw new ApiError(400, "VALIDATION_ERROR", "Artist name must not be empty");
      }
      const record = db.artistMedia.getByArtistKey(artistKey);
      return buildArtistMediaResponse(artistKey, primaryName, record);
    },

    async resolveAssetFile(
      artistName: string,
      kind: ArtistMediaAssetKind,
    ): Promise<ResolvedArtistMediaFile | null> {
      const { artistKey } = canonicalArtistInfo(artistName);
      if (artistKey.length === 0) {
        throw new ApiError(400, "VALIDATION_ERROR", "Artist name must not be empty");
      }
      const record = db.artistMedia.getByArtistKey(artistKey);
      if (!record) {
        return null;
      }
      const relativePath = assetPathForKind(record, kind);
      if (!relativePath) {
        return null;
      }
      return store.resolveFile(relativePath);
    },

    async enrichArtists(request = {}): Promise<ArtistMediaEnrichResult> {
      const allOwnedProfiles = db.artistMedia.listOwnedArtistProfiles();
      const existingByKey = new Map(
        db.artistMedia.listAll().map((record) => [record.artistKey, record]),
      );

      let targets: readonly OwnedArtistMediaProfile[] = allOwnedProfiles;
      if (request.artist !== undefined) {
        const targetKey = normalizeArtistKey(request.artist);
        if (targetKey.length === 0) {
          throw new ApiError(400, "VALIDATION_ERROR", "Artist name must not be empty");
        }
        const matched = allOwnedProfiles.find((item) => item.artistKey === targetKey);
        targets = matched
          ? [matched]
          : [
              {
                artistKey: targetKey,
                displayName: request.artist.trim(),
                trackCount: 0,
                genreCounts: {},
                avgBpm: null,
                avgEnergy: null,
                avgValence: null,
                fallbackArtworkHash: null,
              },
            ];
      }

      const force = request.force === true;
      const limit = request.limit ?? targets.length;

      let processedCount = 0;
      let enrichedCount = 0;
      let skippedManualCount = 0;
      let skippedExistingCount = 0;
      let failedCount = 0;
      let similarLinksUpdated = 0;

      for (const profile of targets) {
        if (request.signal?.aborted || processedCount >= limit) {
          break;
        }
        const existing = existingByKey.get(profile.artistKey) ?? null;
        const outcome = await enrichSingleArtistProfile(
          profile,
          allOwnedProfiles,
          existing,
          force,
          request.signal,
        );
        if (outcome.status === "skipped_manual") {
          skippedManualCount += 1;
        } else if (outcome.status === "skipped_existing") {
          skippedExistingCount += 1;
        } else {
          processedCount += 1;
          if (outcome.status === "enriched") {
            enrichedCount += 1;
            similarLinksUpdated += outcome.similarLinksUpdated;
          } else {
            failedCount += 1;
          }
        }
      }

      return {
        totalArtists: targets.length,
        processedCount,
        enrichedCount,
        skippedManualCount,
        skippedExistingCount,
        failedCount,
        similarLinksUpdated,
      };
    },

    async applyManualOverride(
      artistName: string,
      input: ArtistMediaOverrideInput,
      uploads: ArtistMediaUploadedAssets = {},
    ): Promise<ArtistMedia> {
      const { primaryName, artistKey } = canonicalArtistInfo(artistName);
      if (artistKey.length === 0) {
        throw new ApiError(400, "VALIDATION_ERROR", "Artist name must not be empty");
      }

      const existing = db.artistMedia.getByArtistKey(artistKey);
      const ownedDisplayName = db.artistMedia.getOwnedArtistDisplayName(artistKey);
      const displayName =
        input.displayName ?? existing?.displayName ?? ownedDisplayName ?? primaryName;

      let portraitPath: string | null | undefined = input.clearPortrait ? null : undefined;
      let heroImagePath: string | null | undefined = input.clearHeroImage ? null : undefined;
      let wordmarkPath: string | null | undefined = input.clearWordmark ? null : undefined;
      let heroVideoPath: string | null | undefined = input.clearHeroVideo ? null : undefined;

      const newlyStoredPaths: string[] = [];

      try {
        if (uploads.portrait) {
          const stored = await store.storeImage({
            artistKey,
            kind: "portrait",
            rawMimeType: uploads.portrait.mimeType,
            data: uploads.portrait.data,
          });
          if (stored === null) {
            throw new ApiError(
              400,
              "VALIDATION_ERROR",
              "Portrait upload must be a valid JPEG, PNG, or WebP image within size limits",
            );
          }
          portraitPath = stored.relativePath;
          newlyStoredPaths.push(stored.relativePath);
        }

        if (uploads.heroImage) {
          const stored = await store.storeImage({
            artistKey,
            kind: "hero_image",
            rawMimeType: uploads.heroImage.mimeType,
            data: uploads.heroImage.data,
          });
          if (stored === null) {
            throw new ApiError(
              400,
              "VALIDATION_ERROR",
              "Hero image upload must be a valid JPEG, PNG, or WebP image within size limits",
            );
          }
          heroImagePath = stored.relativePath;
          newlyStoredPaths.push(stored.relativePath);
        }

        if (uploads.wordmark) {
          const stored = await store.storeImage({
            artistKey,
            kind: "wordmark",
            rawMimeType: uploads.wordmark.mimeType,
            data: uploads.wordmark.data,
          });
          if (stored === null) {
            throw new ApiError(
              400,
              "VALIDATION_ERROR",
              "Wordmark upload must be a valid JPEG, PNG, or WebP image within size limits",
            );
          }
          wordmarkPath = stored.relativePath;
          newlyStoredPaths.push(stored.relativePath);
        }

        if (uploads.heroVideo) {
          const stored = await store.storeHeroVideo({
            artistKey,
            rawMimeType: uploads.heroVideo.mimeType,
            data: uploads.heroVideo.data,
          });
          if (stored === null) {
            throw new ApiError(
              400,
              "VALIDATION_ERROR",
              "Hero video upload must be a valid MP4 video within size limits",
            );
          }
          heroVideoPath = stored.relativePath;
          newlyStoredPaths.push(stored.relativePath);
        }

        const updated = db.artistMedia.applyManualOverride({
          artistKey,
          displayName,
          bio: input.bio,
          accentHex: input.accentHex,
          portraitPath,
          heroImagePath,
          wordmarkPath,
          heroVideoPath,
          manualOverride: input.manualOverride ?? true,
          updatedAt: nowFn().toISOString(),
        });

        // Delete superseded asset files that are no longer referenced by the updated record.
        const retainedPaths = new Set([
          updated.portraitPath,
          updated.heroImagePath,
          updated.wordmarkPath,
          updated.heroVideoPath,
        ]);
        for (const oldPath of [
          existing?.portraitPath ?? null,
          existing?.heroImagePath ?? null,
          existing?.wordmarkPath ?? null,
          existing?.heroVideoPath ?? null,
        ]) {
          if (oldPath !== null && !retainedPaths.has(oldPath)) {
            await store.deleteFile(oldPath);
          }
        }

        return buildArtistMediaResponse(artistKey, displayName, updated);
      } catch (err) {
        // Roll back newly stored files if validation or DB persistence failed.
        for (const p of newlyStoredPaths) {
          if (
            p !== existing?.portraitPath &&
            p !== existing?.heroImagePath &&
            p !== existing?.wordmarkPath &&
            p !== existing?.heroVideoPath
          ) {
            await store.deleteFile(p);
          }
        }
        throw err;
      }
    },
  };
}
