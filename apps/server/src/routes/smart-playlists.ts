import type { HumDatabase } from "@hum/db";
import type { PlaylistEngine } from "@hum/playlist-engine";
import { Hono } from "hono";
import { ApiError } from "../errors.js";
import {
  CreateSmartPlaylistBodySchema,
  EvaluateSmartPlaylistQuerySchema,
  IdParamSchema,
  PreviewSmartPlaylistBodySchema,
  UpdateSmartPlaylistBodySchema,
  parseJsonBody,
  parseQuery,
  parseValue,
} from "../schemas.js";

export interface SmartPlaylistRoutesDeps {
  readonly db: HumDatabase;
  readonly playlistEngine: PlaylistEngine;
}

export function createSmartPlaylistRoutes({ db, playlistEngine }: SmartPlaylistRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/smart-playlists", (c) => {
    return c.json({ items: db.smartPlaylists.list() });
  });

  routes.post("/smart-playlists", async (c) => {
    const body = await parseJsonBody(c, CreateSmartPlaylistBodySchema);
    const smartPlaylist = db.smartPlaylists.create(body);
    return c.json({ smartPlaylist }, 201);
  });

  routes.post("/smart-playlists/preview", async (c) => {
    const body = await parseJsonBody(c, PreviewSmartPlaylistBodySchema);
    const hideLiveRecordings = body.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const familyMode = body.familyMode ?? db.settings.getFamilyMode();
    const items = playlistEngine.evaluate(
      {
        ruleGroup: body.ruleGroup,
        sortOrder: body.sortOrder,
        limit: body.limit,
      },
      { includeMissing: body.includeMissing, hideLiveRecordings, familyMode },
    );
    return c.json({
      items,
      totalCount: items.length,
    });
  });

  routes.get("/smart-playlists/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const smartPlaylist = db.smartPlaylists.getById(id);
    if (!smartPlaylist) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }
    return c.json({ smartPlaylist });
  });

  routes.patch("/smart-playlists/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const patch = await parseJsonBody(c, UpdateSmartPlaylistBodySchema);
    const smartPlaylist = db.smartPlaylists.update(id, patch);
    if (!smartPlaylist) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }
    return c.json({ smartPlaylist });
  });

  routes.delete("/smart-playlists/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const deleted = db.smartPlaylists.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }
    return c.body(null, 204);
  });

  routes.get("/smart-playlists/:id/tracks", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid SmartPlaylist id");
    const query = parseQuery(c, EvaluateSmartPlaylistQuerySchema);
    const smartPlaylist = db.smartPlaylists.getById(id);
    if (!smartPlaylist) {
      throw new ApiError(404, "NOT_FOUND", `SmartPlaylist "${id}" not found`);
    }

    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const familyMode = query.familyMode ?? db.settings.getFamilyMode();
    const items = playlistEngine.evaluate(
      {
        ruleGroup: smartPlaylist.ruleGroup,
        sortOrder: smartPlaylist.sortOrder,
        limit: smartPlaylist.limit,
      },
      { includeMissing: query.includeMissing, hideLiveRecordings, familyMode },
    );
    return c.json({
      smartPlaylist,
      items,
      totalCount: items.length,
    });
  });

  return routes;
}
