import type { HumDatabase } from "@hum/db";
import {
  MAX_LYRICS_TEXT_BYTES,
  type StreamAudioVariant,
  TagNameSchema,
  type Track,
  detectExplicitLyrics,
  parseLrc,
} from "@hum/domain";
import {
  type CleanVariantStreamSource,
  type MediaStreamer,
  resolveAudioQualityTier,
} from "@hum/media-streamer";
import { type Context, Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import { ApiError } from "../errors.js";
import type { LyricsResolver } from "../lyrics-resolver.js";
import { getActiveProfileId } from "../profile-session.js";
import {
  type SlidingWindowRateLimiterOptions,
  createSlidingWindowRateLimiter,
} from "../rate-limit.js";
import {
  GetTrackLyricsCandidatesQuerySchema,
  GetTrackLyricsQuerySchema,
  IdParamSchema,
  ListTracksQuerySchema,
  PatchTrackLyricsOffsetBodySchema,
  PatchTrackMetadataBodySchema,
  PutTrackLyricsBodySchema,
  SearchTracksQuerySchema,
  SetPreferenceBodySchema,
  StreamTrackQuerySchema,
  TagBodySchema,
  parseJsonBody,
  parseQuery,
  parseValue,
} from "../schemas.js";
import { nodeReadableToWebStream } from "../static-assets.js";

const DEFAULT_PREWARM_RATE_LIMIT_MAX_ATTEMPTS = 60;
const DEFAULT_PREWARM_RATE_LIMIT_WINDOW_MS = 60_000;

export interface TrackRoutesDeps {
  readonly db: HumDatabase;
  readonly mediaStreamer: MediaStreamer;
  readonly lyricsResolver: LyricsResolver;
  readonly prewarmRateLimit?: SlidingWindowRateLimiterOptions | undefined;
}

function resolveCleanVariantSourceForStream(
  db: HumDatabase,
  track: Track,
  requestedVariant: StreamAudioVariant | undefined,
  profileId: string,
): {
  readonly cleanVariant: CleanVariantStreamSource | null;
  readonly audioVariant: StreamAudioVariant;
} {
  if (requestedVariant === "original") {
    return { cleanVariant: null, audioVariant: "original" };
  }
  const familyModeActive = db.settings.getFamilyMode(profileId);
  const shouldUseClean = requestedVariant === "clean" || familyModeActive;
  if (!shouldUseClean) {
    return { cleanVariant: null, audioVariant: "original" };
  }

  const variant = db.cleanVariants.getByTrackId(track.id);
  if (variant?.kind === "generated_audio") {
    return {
      cleanVariant: {
        kind: "generated_audio",
        generatedAudioPath: variant.generatedAudioPath,
      },
      audioVariant: "clean",
    };
  }

  if (variant?.kind === "linked_track") {
    const linkedTrack = db.tracks.getById(variant.linkedTrackId);
    if (linkedTrack && !linkedTrack.missing && linkedTrack.contentRating !== "explicit") {
      return {
        cleanVariant: {
          kind: "linked_track",
          track: linkedTrack,
        },
        audioVariant: "clean",
      };
    }
  }

  // Fail closed: never silently stream explicit original audio when a clean variant was explicitly
  // requested or FamilyMode is active without an explicit `?variant=original` override.
  if (track.contentRating === "explicit") {
    if (requestedVariant === "clean") {
      throw new ApiError(
        404,
        "NOT_FOUND",
        `No active CleanVariant is available for explicit Track "${track.id}"`,
      );
    }
    throw new ApiError(
      403,
      "FORBIDDEN",
      `Explicit Track "${track.id}" has no active CleanVariant while Family Mode is enabled`,
    );
  }

  return { cleanVariant: null, audioVariant: "original" };
}

function maybeClassifyTrackFromLyrics(
  db: HumDatabase,
  track: Track,
  plainLyrics: string | null,
  syncedLrc: string | null,
): void {
  if ((track.contentRatingSource ?? "unknown") === "manual") {
    return;
  }
  const text = syncedLrc ?? plainLyrics;
  if (!text) {
    return;
  }
  const detection = detectExplicitLyrics(text);
  if (detection.isExplicit && track.contentRating !== "explicit") {
    db.tracks.setContentRating(track.id, "explicit", "lyrics");
  }
}

export function createTrackRoutes({
  db,
  mediaStreamer,
  lyricsResolver,
  prewarmRateLimit,
}: TrackRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();
  const prewarmLimiter = createSlidingWindowRateLimiter({
    maxAttempts: prewarmRateLimit?.maxAttempts ?? DEFAULT_PREWARM_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: prewarmRateLimit?.windowMs ?? DEFAULT_PREWARM_RATE_LIMIT_WINDOW_MS,
    now: prewarmRateLimit?.now,
    maxKeys: prewarmRateLimit?.maxKeys,
  });

  routes.get("/tracks", (c) => {
    const profileId = getActiveProfileId(c);
    const query = parseQuery(c, ListTracksQuerySchema);
    const onlyHiddenLive = query.onlyHiddenLive === true;
    const hideLiveRecordings = onlyHiddenLive
      ? false
      : (query.hideLiveRecordings ?? db.settings.getHideLiveRecordings(profileId));
    const familyMode = query.familyMode ?? db.settings.getFamilyMode(profileId);
    if (query.q !== undefined && query.q.trim().length > 0) {
      const page = db.tracks.search({
        query: query.q,
        limit: query.limit,
        cursor: query.cursor,
        preference: query.preference,
        libraryRootId: query.libraryRootId,
        includeMissing: query.includeMissing,
        hideLiveRecordings,
        onlyHiddenLive,
        familyMode,
        profileId,
      });
      return c.json(page);
    }

    const page = db.tracks.list({
      limit: query.limit,
      cursor: query.cursor,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
      preference: query.preference,
      tag: query.tag,
      genre: query.genre,
      artist: query.artist,
      album: query.album,
      libraryRootId: query.libraryRootId,
      includeMissing: query.includeMissing,
      hideLiveRecordings,
      onlyHiddenLive,
      familyMode,
      contentRating: query.contentRating,
      profileId,
    });
    return c.json(page);
  });

  routes.get("/tracks/search", (c) => {
    const profileId = getActiveProfileId(c);
    const query = parseQuery(c, SearchTracksQuerySchema);
    const onlyHiddenLive = query.onlyHiddenLive === true;
    const hideLiveRecordings = onlyHiddenLive
      ? false
      : (query.hideLiveRecordings ?? db.settings.getHideLiveRecordings(profileId));
    const familyMode = query.familyMode ?? db.settings.getFamilyMode(profileId);
    const page = db.tracks.search({
      query: query.q,
      limit: query.limit,
      cursor: query.cursor,
      preference: query.preference,
      libraryRootId: query.libraryRootId,
      includeMissing: query.includeMissing,
      hideLiveRecordings,
      onlyHiddenLive,
      familyMode,
      profileId,
    });
    return c.json(page);
  });

  routes.get("/tracks/:id", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  routes.get("/tracks/:id/lyrics", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const query = parseQuery(c, GetTrackLyricsQuerySchema);
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const lyrics = await lyricsResolver.getLyricsForTrack(track, {
      forceRefresh: query.refresh === true,
    });
    if (lyrics.status === "found") {
      maybeClassifyTrackFromLyrics(db, track, lyrics.plainLyrics, lyrics.syncedLrc);
    }
    c.header("Cache-Control", "private, max-age=0, must-revalidate");
    return c.json({ lyrics });
  });

  routes.get("/tracks/:id/lyrics/candidates", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const query = parseQuery(c, GetTrackLyricsCandidatesQuerySchema);
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const candidates = await lyricsResolver.searchCandidatesForTrack(track, query.q);
    c.header("Cache-Control", "no-store");
    return c.json({ candidates });
  });

  routes.put("/tracks/:id/lyrics", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const body = await parseJsonBody(c, PutTrackLyricsBodySchema);

    const rawSynced =
      typeof body.syncedLrc === "string" && body.syncedLrc.trim().length > 0
        ? body.syncedLrc
        : null;
    const rawPlain =
      typeof body.plainLyrics === "string" && body.plainLyrics.trim().length > 0
        ? body.plainLyrics
        : null;

    if (rawSynced !== null && Buffer.byteLength(rawSynced, "utf8") > MAX_LYRICS_TEXT_BYTES) {
      throw new ApiError(400, "VALIDATION_ERROR", "Synced LRC payload exceeds maximum size");
    }
    if (rawPlain !== null && Buffer.byteLength(rawPlain, "utf8") > MAX_LYRICS_TEXT_BYTES) {
      throw new ApiError(400, "VALIDATION_ERROR", "Plain lyrics payload exceeds maximum size");
    }

    let syncedLrc: string | null = null;
    let plainLyrics: string | null = rawPlain;

    if (rawSynced !== null) {
      const parsed = parseLrc(rawSynced);
      if (parsed.lines.length > 0) {
        syncedLrc = rawSynced;
        if (plainLyrics === null && parsed.plainText.length > 0) {
          plainLyrics = parsed.plainText;
        }
      } else if (plainLyrics === null) {
        plainLyrics = rawSynced.trim();
      }
    }

    const lyrics = db.lyrics.upsert({
      trackId: track.id,
      status: "found",
      source: body.source ?? "manual",
      plainLyrics,
      syncedLrc,
    });
    maybeClassifyTrackFromLyrics(db, track, lyrics.plainLyrics, lyrics.syncedLrc);
    c.header("Cache-Control", "no-store");
    return c.json({ lyrics });
  });

  routes.patch("/tracks/:id/lyrics/offset", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const body = await parseJsonBody(c, PatchTrackLyricsOffsetBodySchema);
    const lyrics = db.lyrics.setSyncOffsetMs(track.id, body.syncOffsetMs);
    if (!lyrics) {
      throw new ApiError(404, "NOT_FOUND", `No Lyrics found for Track "${id}"`);
    }
    c.header("Cache-Control", "no-store");
    return c.json({ lyrics });
  });

  routes.patch("/tracks/:id/metadata", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const patch = await parseJsonBody(c, PatchTrackMetadataBodySchema);
    const track = db.tracks.updateMetadata(id, patch);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track: db.tracks.getById(id, profileId) ?? track });
  });

  routes.put("/tracks/:id/preference", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, SetPreferenceBodySchema);
    const track = db.tracks.setPreference(id, body.preference, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  routes.post("/tracks/:id/play", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.incrementPlayCount(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  routes.post("/tracks/:id/tags", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, TagBodySchema);
    const track = db.tracks.attachTag(id, body.name);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track: db.tracks.getById(id, profileId) ?? track });
  });

  routes.delete("/tracks/:id/tags/:tagName", requireAdmin, (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const tagName = parseValue(TagNameSchema, c.req.param("tagName"), "Invalid Tag name");
    const track = db.tracks.detachTag(id, tagName);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track: db.tracks.getById(id, profileId) ?? track });
  });

  const handleTrackStream = async (c: Context): Promise<Response> => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const query = parseQuery(c, StreamTrackQuerySchema);
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }

    const { cleanVariant, audioVariant } = resolveCleanVariantSourceForStream(
      db,
      track,
      query.variant,
      profileId,
    );

    const isHeadRequest = c.req.method === "HEAD";
    const result = await mediaStreamer.openStream({
      track,
      cleanVariant,
      audioVariant,
      rangeHeader: c.req.header("range"),
      userAgent: c.req.header("user-agent"),
      accept: c.req.header("accept"),
      requestedProfile: query.profile,
      requestedQuality: query.quality,
      iosClient: query.ios,
      maxBitrateKbps: query.maxBitrateKbps,
      preferredTranscodeFormat: query.format,
      mode: isHeadRequest ? "cached" : query.mode,
      signal: isHeadRequest ? undefined : c.req.raw.signal,
    });

    const resolvedQuality = resolveAudioQualityTier(result.resolved);
    const cacheStatus = result.liveStream
      ? "live-stream"
      : result.resolved.profile === "direct"
        ? "bypass"
        : result.cacheHit
          ? "hit"
          : "miss";

    const headers = new Headers(Object.entries(result.headers));
    headers.set("X-Hum-Stream-Profile", result.resolved.profile);
    headers.set("X-Hum-Audio-Quality", resolvedQuality);
    headers.set("X-Hum-Audio-Variant", audioVariant);
    headers.set("X-Hum-Transcode-Cache", cacheStatus);
    headers.set("Cache-Control", "private, max-age=0, must-revalidate");
    headers.set("Vary", "Cookie, Authorization");

    if (result.status === 416) {
      return new Response(null, { status: 416, headers });
    }

    if (isHeadRequest) {
      if (result.liveStream) {
        result.abort();
      } else {
        result.stream.destroy();
      }
      return new Response(null, { status: result.status, headers });
    }

    if (c.req.raw.signal.aborted) {
      if (result.liveStream) {
        result.abort();
      } else {
        result.stream.destroy();
      }
      return new Response(null, { status: 499, headers });
    }

    c.req.raw.signal.addEventListener(
      "abort",
      () => {
        if (result.liveStream) {
          result.abort();
        } else {
          result.stream.destroy();
        }
      },
      { once: true },
    );

    return new Response(nodeReadableToWebStream(result.stream), {
      status: result.status,
      headers,
    });
  };

  routes.post("/tracks/:id/prewarm", async (c) => {
    const profileId = getActiveProfileId(c);
    const rateStatus = prewarmLimiter.check(profileId);
    if (!rateStatus.allowed) {
      c.header("Retry-After", String(rateStatus.retryAfterSeconds));
      c.header("Cache-Control", "no-store");
      throw new ApiError(
        429,
        "RATE_LIMITED",
        `Too many prewarm requests. Try again in ${rateStatus.retryAfterSeconds}s.`,
      );
    }
    prewarmLimiter.record(profileId);

    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const query = parseQuery(c, StreamTrackQuerySchema);
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }

    const { cleanVariant, audioVariant } = resolveCleanVariantSourceForStream(
      db,
      track,
      query.variant,
      profileId,
    );

    const result = await mediaStreamer.prewarmTrack({
      track,
      cleanVariant,
      audioVariant,
      userAgent: c.req.header("user-agent"),
      accept: c.req.header("accept"),
      requestedProfile: query.profile,
      requestedQuality: query.quality,
      iosClient: query.ios,
      maxBitrateKbps: query.maxBitrateKbps,
      preferredTranscodeFormat: query.format,
    });

    const resolvedQuality = resolveAudioQualityTier(result.resolved);

    c.header("X-Hum-Stream-Profile", result.resolved.profile);
    c.header("X-Hum-Audio-Quality", resolvedQuality);
    c.header("X-Hum-Audio-Variant", audioVariant);
    c.header("Cache-Control", "no-store");

    if (result.status === "warming") {
      return c.json(
        {
          status: "warming" as const,
          profile: result.resolved.profile,
          transcodeFormat: result.resolved.transcodeFormat,
          targetBitrateKbps: result.resolved.targetBitrateKbps,
        },
        202,
      );
    }

    if (result.status === "cached") {
      return c.json(
        {
          status: "cached" as const,
          profile: result.resolved.profile,
          transcodeFormat: result.resolved.transcodeFormat,
          targetBitrateKbps: result.resolved.targetBitrateKbps,
        },
        200,
      );
    }

    return c.json(
      {
        status: "not_needed" as const,
        profile: result.resolved.profile,
        transcodeFormat: result.resolved.transcodeFormat,
        targetBitrateKbps: result.resolved.targetBitrateKbps,
      },
      200,
    );
  });

  routes.on(["GET", "HEAD"], "/tracks/:id/stream", handleTrackStream);

  return routes;
}
