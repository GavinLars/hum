import type { HumDatabase } from "@hum/db";
import { type ScanRun, TagNameSchema } from "@hum/domain";
import {
  type AudioMetadataReader,
  type LibraryIndexer,
  createLibraryIndexer,
} from "@hum/library-indexer";
import { type MediaStreamer, createMediaStreamer } from "@hum/media-streamer";
import { type PlaylistEngine, createPlaylistEngine } from "@hum/playlist-engine";
import { type Context, Hono } from "hono";
import {
  type PassphraseAuthConfig,
  type PassphraseAuthService,
  createPassphraseAuth,
} from "./auth.js";
import { ApiError, handleApiError } from "./errors.js";
import {
  CreateLibraryRootBodySchema,
  CreateSmartPlaylistBodySchema,
  EvaluateSmartPlaylistQuerySchema,
  IdParamSchema,
  ListScansQuerySchema,
  ListTracksQuerySchema,
  LoginBodySchema,
  PatchTrackMetadataBodySchema,
  PreviewSmartPlaylistBodySchema,
  SearchTracksQuerySchema,
  SetPreferenceBodySchema,
  StreamTrackQuerySchema,
  TagBodySchema,
  TriggerScanBodySchema,
  UpdateSmartPlaylistBodySchema,
  parseJsonBody,
  parseOptionalJsonBody,
  parseQuery,
  parseValue,
} from "./schemas.js";
import { createStaticAssetsMiddleware, nodeReadableToWebStream } from "./static-assets.js";
import { type WatcherManager, createWatcherManager } from "./watcher-manager.js";

export const SERVER_VERSION = "0.1.0";

export interface CreateServerAppOptions {
  readonly db: HumDatabase;
  readonly auth?: PassphraseAuthConfig | undefined;
  readonly indexer?: LibraryIndexer | undefined;
  readonly playlistEngine?: PlaylistEngine | undefined;
  readonly mediaStreamer?: MediaStreamer | undefined;
  /** Optional metadata reader override passed to default LibraryIndexer. */
  readonly readMetadata?: AudioMetadataReader | undefined;
  /** Optional max upload size in bytes passed to default LibraryIndexer. */
  readonly maxUploadBytes?: number | undefined;
  /** Optional transcode cache directory passed to default MediaStreamer. */
  readonly transcodeCacheDir?: string | undefined;
  /** Optional FFmpeg path passed to default MediaStreamer. */
  readonly ffmpegPath?: string | undefined;
  /** Optional directory containing built `apps/web` static PWA assets. */
  readonly staticAssetsDir?: string | undefined;
  /** Automatically watch & scan `watched` LibraryRoots when created. Defaults to false in unit app instances, true in `startServer`. */
  readonly autoWatch?: boolean | undefined;
}

export interface HumServerApp {
  readonly app: Hono;
  readonly db: HumDatabase;
  readonly auth: PassphraseAuthService;
  readonly indexer: LibraryIndexer;
  readonly playlistEngine: PlaylistEngine;
  readonly mediaStreamer: MediaStreamer;
  readonly watcherManager: WatcherManager;
}

export function createServerApp(options: CreateServerAppOptions): HumServerApp {
  const db = options.db;
  const auth = createPassphraseAuth(options.auth);
  const indexer =
    options.indexer ??
    createLibraryIndexer({
      store: {
        tracks: db.tracks,
        libraryRoots: db.libraryRoots,
        scanRuns: db.scanRuns,
      },
      readMetadata: options.readMetadata,
      maxUploadBytes: options.maxUploadBytes,
    });
  const playlistEngine =
    options.playlistEngine ??
    createPlaylistEngine({
      sqlite: db.queryClient,
    });
  const mediaStreamer =
    options.mediaStreamer ??
    createMediaStreamer({
      libraryRoots: (id) => db.libraryRoots.getById(id),
      cacheDir: options.transcodeCacheDir,
      ffmpegPath: options.ffmpegPath,
    });
  const autoWatch = options.autoWatch ?? false;
  const watcherManager = createWatcherManager({
    db,
    indexer,
  });

  const app = new Hono();

  app.onError((err, c) => handleApiError(err, c));

  // --- Public health & auth endpoints ---

  app.get("/api/health", (c) => {
    return c.json({
      status: "ok",
      version: SERVER_VERSION,
      authEnabled: auth.enabled,
    });
  });

  app.get("/api/auth/status", (c) => {
    return c.json({
      authEnabled: auth.enabled,
      authenticated: auth.isRequestAuthenticated(c),
    });
  });

  app.post("/api/auth/login", async (c) => {
    if (!auth.enabled) {
      return c.json({
        authenticated: true,
        authEnabled: false,
      });
    }

    const body = await parseJsonBody(c, LoginBodySchema);
    if (!auth.verifyPassphrase(body.passphrase)) {
      throw new ApiError(401, "INVALID_PASSPHRASE", "Invalid passphrase");
    }

    auth.issueSessionCookie(c);
    return c.json({
      authenticated: true,
      authEnabled: true,
    });
  });

  app.post("/api/auth/logout", (c) => {
    auth.clearSessionCookie(c);
    return c.json({
      authenticated: false,
      authEnabled: auth.enabled,
    });
  });

  // --- Protected API router ---

  const protectedApi = new Hono();
  protectedApi.use("*", auth.requireAuthMiddleware());

  // Library Roots
  protectedApi.get("/library-roots", (c) => {
    return c.json({ items: db.libraryRoots.list() });
  });

  protectedApi.post("/library-roots", async (c) => {
    const body = await parseJsonBody(c, CreateLibraryRootBodySchema);
    const libraryRoot = db.libraryRoots.create(body);
    if (autoWatch && libraryRoot.kind === "watched") {
      void watcherManager.watchAndScanRoot(libraryRoot);
    }
    return c.json({ libraryRoot }, 201);
  });

  protectedApi.get("/library-roots/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid LibraryRoot id");
    const libraryRoot = db.libraryRoots.getById(id);
    if (!libraryRoot) {
      throw new ApiError(404, "NOT_FOUND", `LibraryRoot "${id}" not found`);
    }
    return c.json({ libraryRoot });
  });

  protectedApi.delete("/library-roots/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid LibraryRoot id");
    await watcherManager.unwatchRoot(id);
    const deleted = db.libraryRoots.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `LibraryRoot "${id}" not found`);
    }
    return c.body(null, 204);
  });

  // Scans
  protectedApi.get("/scans", (c) => {
    const query = parseQuery(c, ListScansQuerySchema);
    const items = db.scanRuns.listRecent(query.limit);
    return c.json({ items });
  });

  protectedApi.get("/scans/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid ScanRun id");
    const scanRun = db.scanRuns.getById(id);
    if (!scanRun) {
      throw new ApiError(404, "NOT_FOUND", `ScanRun "${id}" not found`);
    }
    return c.json({ scanRun });
  });

  protectedApi.post("/scans", async (c) => {
    const body = await parseOptionalJsonBody(c, TriggerScanBodySchema, {});
    if (body.libraryRootId !== undefined) {
      const scanRun = await indexer.scanRoot(body.libraryRootId);
      return c.json({ scanRuns: [scanRun] });
    }

    const roots = db.libraryRoots.list();
    const scanRuns: ScanRun[] = [];
    for (const root of roots) {
      const scanRun = await indexer.scanRoot(root.id);
      scanRuns.push(scanRun);
    }
    return c.json({ scanRuns });
  });

  // Uploads
  protectedApi.post("/uploads", async (c) => {
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch (err) {
      throw new ApiError(400, "VALIDATION_ERROR", "Upload request must be multipart/form-data", {
        cause: err,
      });
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      throw new ApiError(400, "VALIDATION_ERROR", 'Upload form must include a "file" field');
    }

    const rawRootId = formData.get("libraryRootId");
    let libraryRootId: string;
    if (typeof rawRootId === "string" && rawRootId.trim().length > 0) {
      libraryRootId = parseValue(IdParamSchema, rawRootId, "Invalid libraryRootId");
    } else if (rawRootId === null || (typeof rawRootId === "string" && rawRootId.trim() === "")) {
      const uploadsRoot = db.libraryRoots.list().find((root) => root.kind === "uploads");
      if (!uploadsRoot) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "No uploads LibraryRoot is configured; create an uploads root or specify libraryRootId",
        );
      }
      libraryRootId = uploadsRoot.id;
    } else {
      throw new ApiError(400, "VALIDATION_ERROR", "libraryRootId must be a string");
    }

    const rawSubdirectory = formData.get("targetSubdirectory");
    let targetSubdirectory: string | undefined;
    if (typeof rawSubdirectory === "string" && rawSubdirectory.trim().length > 0) {
      targetSubdirectory = rawSubdirectory.trim();
    } else if (rawSubdirectory !== null && typeof rawSubdirectory !== "string") {
      throw new ApiError(400, "VALIDATION_ERROR", "targetSubdirectory must be a string");
    }

    const maxUploadBytes = options.maxUploadBytes ?? 250 * 1024 * 1024;
    if (fileEntry.size > maxUploadBytes) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `Uploaded file exceeds maximum allowed size (${maxUploadBytes} bytes)`,
      );
    }

    const data = new Uint8Array(await fileEntry.arrayBuffer());
    const result = await indexer.ingestUpload({
      libraryRootId,
      originalFilename: fileEntry.name,
      targetSubdirectory,
      data,
    });

    return c.json(
      {
        track: result.track,
        relativePath: result.relativePath,
      },
      201,
    );
  });

  // Tracks: listing, search, metadata, preference, tags, play count, streaming
  protectedApi.get("/tracks", (c) => {
    const query = parseQuery(c, ListTracksQuerySchema);
    if (query.q !== undefined && query.q.trim().length > 0) {
      const page = db.tracks.search({
        query: query.q,
        limit: query.limit,
        cursor: query.cursor,
        preference: query.preference,
        libraryRootId: query.libraryRootId,
        includeMissing: query.includeMissing,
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
      libraryRootId: query.libraryRootId,
      includeMissing: query.includeMissing,
    });
    return c.json(page);
  });

  protectedApi.get("/tracks/search", (c) => {
    const query = parseQuery(c, SearchTracksQuerySchema);
    const page = db.tracks.search({
      query: query.q,
      limit: query.limit,
      cursor: query.cursor,
      preference: query.preference,
      libraryRootId: query.libraryRootId,
      includeMissing: query.includeMissing,
    });
    return c.json(page);
  });

  protectedApi.get("/tracks/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  protectedApi.patch("/tracks/:id/metadata", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const patch = await parseJsonBody(c, PatchTrackMetadataBodySchema);
    const track = db.tracks.updateMetadata(id, patch);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  protectedApi.put("/tracks/:id/preference", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, SetPreferenceBodySchema);
    const track = db.tracks.setPreference(id, body.preference);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  protectedApi.post("/tracks/:id/play", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.incrementPlayCount(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  protectedApi.post("/tracks/:id/tags", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, TagBodySchema);
    const track = db.tracks.attachTag(id, body.name);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  protectedApi.delete("/tracks/:id/tags/:tagName", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const tagName = parseValue(TagNameSchema, c.req.param("tagName"), "Invalid Tag name");
    const track = db.tracks.detachTag(id, tagName);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  const handleTrackStream = async (c: Context): Promise<Response> => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const query = parseQuery(c, StreamTrackQuerySchema);
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }

    const result = await mediaStreamer.openStream({
      track,
      rangeHeader: c.req.header("range"),
      userAgent: c.req.header("user-agent"),
      accept: c.req.header("accept"),
      requestedProfile: query.profile,
      maxBitrateKbps: query.maxBitrateKbps,
      preferredTranscodeFormat: query.format,
    });

    const headers = new Headers(Object.entries(result.headers));
    headers.set("X-Hum-Stream-Profile", result.resolved.profile);
    headers.set("Cache-Control", "private, max-age=0, must-revalidate");

    if (result.status === 416) {
      return new Response(null, { status: 416, headers });
    }

    if (c.req.method === "HEAD") {
      result.stream.destroy();
      return new Response(null, { status: result.status, headers });
    }

    c.req.raw.signal.addEventListener(
      "abort",
      () => {
        result.stream.destroy();
      },
      { once: true },
    );

    return new Response(nodeReadableToWebStream(result.stream), {
      status: result.status,
      headers,
    });
  };

  protectedApi.on(["GET", "HEAD"], "/tracks/:id/stream", handleTrackStream);

  // Tags
  protectedApi.get("/tags", (c) => {
    return c.json({ items: db.tags.list() });
  });

  protectedApi.post("/tags", async (c) => {
    const body = await parseJsonBody(c, TagBodySchema);
    const tag = db.tags.ensure(body.name);
    return c.json({ tag }, 201);
  });

  protectedApi.delete("/tags/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Tag id");
    const deleted = db.tags.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `Tag "${id}" not found`);
    }
    return c.body(null, 204);
  });

  // Smart Playlists
  protectedApi.get("/smart-playlists", (c) => {
    return c.json({ items: db.smartPlaylists.list() });
  });

  protectedApi.post("/smart-playlists", async (c) => {
    const body = await parseJsonBody(c, CreateSmartPlaylistBodySchema);
    const smartPlaylist = db.smartPlaylists.create(body);
    return c.json({ smartPlaylist }, 201);
  });

  protectedApi.post("/smart-playlists/preview", async (c) => {
    const body = await parseJsonBody(c, PreviewSmartPlaylistBodySchema);
    const items = playlistEngine.evaluate(
      {
        ruleGroup: body.ruleGroup,
        sortOrder: body.sortOrder,
        limit: body.limit,
      },
      { includeMissing: body.includeMissing },
    );
    return c.json({
      items,
      totalCount: items.length,
    });
  });

  protectedApi.get("/smart-playlists/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const smartPlaylist = db.smartPlaylists.getById(id);
    if (!smartPlaylist) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }
    return c.json({ smartPlaylist });
  });

  protectedApi.patch("/smart-playlists/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const patch = await parseJsonBody(c, UpdateSmartPlaylistBodySchema);
    const smartPlaylist = db.smartPlaylists.update(id, patch);
    if (!smartPlaylist) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }
    return c.json({ smartPlaylist });
  });

  protectedApi.delete("/smart-playlists/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const deleted = db.smartPlaylists.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }
    return c.body(null, 204);
  });

  protectedApi.get("/smart-playlists/:id/tracks", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const query = parseQuery(c, EvaluateSmartPlaylistQuerySchema);
    const smartPlaylist = db.smartPlaylists.getById(id);
    if (!smartPlaylist) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }

    const items = playlistEngine.evaluate(
      {
        ruleGroup: smartPlaylist.ruleGroup,
        sortOrder: smartPlaylist.sortOrder,
        limit: smartPlaylist.limit,
      },
      { includeMissing: query.includeMissing },
    );
    return c.json({
      smartPlaylist,
      items,
      totalCount: items.length,
    });
  });

  app.route("/api", protectedApi);

  // Unknown /api/* routes always return JSON 404 (never SPA HTML fallback).
  app.all("/api/*", (c) => {
    return c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: `API route not found: ${c.req.method} ${c.req.path}`,
        },
      },
      404,
    );
  });

  // Production static PWA asset serving
  if (options.staticAssetsDir) {
    app.use("*", createStaticAssetsMiddleware(options.staticAssetsDir));
  }

  return {
    app,
    db,
    auth,
    indexer,
    playlistEngine,
    mediaStreamer,
    watcherManager,
  };
}
