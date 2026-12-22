import type { HumDatabase } from "@hum/db";
import { type ArtworkMimeType, ArtworkMimeTypeSchema } from "@hum/domain";
import type { ArtworkCache } from "@hum/library-indexer";
import { Hono } from "hono";
import { ApiError } from "../errors.js";
import { getActiveProfileId } from "../profile-session.js";
import {
  AddPlaylistTracksBodySchema,
  CreatePlaylistBodySchema,
  IdParamSchema,
  ReorderPlaylistTracksBodySchema,
  UpdatePlaylistBodySchema,
  parseJsonBody,
  parseValue,
} from "../schemas.js";

export interface PlaylistRoutesDeps {
  readonly db: HumDatabase;
  readonly artworkCache: ArtworkCache;
}

function parseCoverUploadMimeType(rawMimeType: string): ArtworkMimeType | null {
  const normalized = rawMimeType.trim().toLowerCase();
  if (normalized === "image/jpg") {
    return "image/jpeg";
  }
  const parsed = ArtworkMimeTypeSchema.safeParse(normalized);
  return parsed.success ? parsed.data : null;
}

export function createPlaylistRoutes({ db, artworkCache }: PlaylistRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/playlists", (c) => {
    const profileId = getActiveProfileId(c);
    return c.json({ items: db.playlists.list(profileId) });
  });

  routes.post("/playlists", async (c) => {
    const profileId = getActiveProfileId(c);
    const body = await parseJsonBody(c, CreatePlaylistBodySchema);
    const playlist = db.playlists.create(body, profileId);
    return c.json({ playlist }, 201);
  });

  routes.get("/playlists/:id", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Playlist id");
    const detail = db.playlists.getById(id, profileId);
    if (!detail) {
      throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
    }
    return c.json({
      playlist: detail.playlist,
      items: detail.items,
      totalCount: detail.items.length,
    });
  });

  routes.patch("/playlists/:id", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Playlist id");
    const patch = await parseJsonBody(c, UpdatePlaylistBodySchema);
    const playlist = db.playlists.update(id, patch, profileId);
    if (!playlist) {
      throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
    }
    return c.json({ playlist });
  });

  routes.delete("/playlists/:id", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Playlist id");
    const deleted = db.playlists.delete(id, profileId);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
    }
    return c.body(null, 204);
  });

  routes.post("/playlists/:id/tracks", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Playlist id");
    const body = await parseJsonBody(c, AddPlaylistTracksBodySchema);
    const outcome = db.playlists.addTracks(id, body.trackIds, profileId);
    if (!outcome) {
      throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
    }
    return c.json({
      addedCount: outcome.addedCount,
      skippedDuplicateIds: outcome.skippedDuplicateIds,
      playlist: outcome.playlist,
    });
  });

  routes.delete("/playlists/:id/tracks/:trackId", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Playlist id");
    const trackId = parseValue(IdParamSchema, c.req.param("trackId"), "Invalid Track id");
    const result = db.playlists.removeTrack(id, trackId, profileId);
    switch (result.status) {
      case "playlist_not_found":
        throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
      case "track_not_found":
        throw new ApiError(404, "NOT_FOUND", `Track "${trackId}" not found in Playlist "${id}"`);
      case "removed":
        return c.json({ playlist: result.playlist });
    }
  });

  routes.put("/playlists/:id/tracks/order", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Playlist id");
    const body = await parseJsonBody(c, ReorderPlaylistTracksBodySchema);
    const detail = db.playlists.reorderTracks(id, body.trackIds, profileId);
    if (!detail) {
      throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
    }
    return c.json({
      playlist: detail.playlist,
      items: detail.items,
      totalCount: detail.items.length,
    });
  });

  routes.post("/playlists/:id/cover", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Playlist id");
    const existing = db.playlists.getSummaryById(id, profileId);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch (err) {
      throw new ApiError(400, "VALIDATION_ERROR", "Cover upload must be multipart/form-data", {
        cause: err,
      });
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      throw new ApiError(400, "VALIDATION_ERROR", 'Cover upload form must include a "file" field');
    }

    const mimeType = parseCoverUploadMimeType(fileEntry.type);
    if (mimeType === null) {
      throw new ApiError(400, "VALIDATION_ERROR", "Cover image must be a JPEG, PNG, or WebP file");
    }

    if (fileEntry.size === 0) {
      throw new ApiError(400, "VALIDATION_ERROR", "Cover image file must not be empty");
    }
    if (fileEntry.size > artworkCache.maxArtworkBytes) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `Cover image exceeds maximum allowed size (${artworkCache.maxArtworkBytes} bytes)`,
      );
    }

    const data = new Uint8Array(await fileEntry.arrayBuffer());
    if (data.byteLength === 0 || data.byteLength > artworkCache.maxArtworkBytes) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `Cover image exceeds maximum allowed size (${artworkCache.maxArtworkBytes} bytes)`,
      );
    }

    const stored = await artworkCache.store({ mimeType, data });
    if (stored === null) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Uploaded file is not a valid JPEG, PNG, or WebP image",
      );
    }

    db.artwork.upsert({
      hash: stored.hash,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
    });

    const playlist = db.playlists.setCoverImageHash(id, stored.hash, profileId);
    if (!playlist) {
      throw new ApiError(404, "NOT_FOUND", `Playlist "${id}" not found`);
    }

    return c.json({ playlist });
  });

  return routes;
}
