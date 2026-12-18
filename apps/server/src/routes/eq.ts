import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import { ApiError } from "../errors.js";
import {
  CreateListeningProfileBodySchema,
  IdParamSchema,
  UpdateListeningProfileBodySchema,
  UpsertTrackEqOverrideBodySchema,
  parseJsonBody,
  parseValue,
} from "../schemas.js";

export interface EqRoutesDeps {
  readonly db: HumDatabase;
}

export function createEqRoutes({ db }: EqRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/eq/profiles", (c) => {
    return c.json({ items: db.eq.listProfiles() });
  });

  routes.post("/eq/profiles", async (c) => {
    const body = await parseJsonBody(c, CreateListeningProfileBodySchema);
    const profile = db.eq.createProfile(body);
    return c.json({ profile }, 201);
  });

  routes.patch("/eq/profiles/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid ListeningProfile id");
    const patch = await parseJsonBody(c, UpdateListeningProfileBodySchema);
    const profile = db.eq.updateProfile(id, patch);
    if (!profile) {
      throw new ApiError(404, "NOT_FOUND", `ListeningProfile "${id}" not found`);
    }
    return c.json({ profile });
  });

  routes.delete("/eq/profiles/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid ListeningProfile id");
    const deleted = db.eq.deleteProfile(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `ListeningProfile "${id}" not found`);
    }
    return c.body(null, 204);
  });

  routes.get("/tracks/:id/eq", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const override = db.eq.getTrackOverride(id);
    return c.json({ override });
  });

  routes.put("/tracks/:id/eq", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const body = await parseJsonBody(c, UpsertTrackEqOverrideBodySchema);
    const override = db.eq.upsertTrackOverride(id, body);
    return c.json({ override });
  });

  routes.delete("/tracks/:id/eq", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    db.eq.deleteTrackOverride(id);
    return c.body(null, 204);
  });

  return routes;
}
