import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import type { AudioAnalysisRunner } from "../audio-analysis-runner.js";
import { ApiError } from "../errors.js";
import { getActiveProfileId } from "../profile-session.js";
import {
  AnalyzeTrackAudioBodySchema,
  CreateListeningProfileBodySchema,
  EstimateMissingAudioFeaturesBodySchema,
  IdParamSchema,
  UpdateListeningProfileBodySchema,
  UpsertTrackEqOverrideBodySchema,
  parseJsonBody,
  parseOptionalJsonBody,
  parseValue,
} from "../schemas.js";

export interface EqRoutesDeps {
  readonly db: HumDatabase;
  readonly audioAnalysisRunner: AudioAnalysisRunner;
}

export function createEqRoutes({ db, audioAnalysisRunner }: EqRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.get("/eq/profiles", (c) => {
    const profileId = getActiveProfileId(c);
    return c.json({ items: db.eq.listProfiles(profileId) });
  });

  routes.post("/eq/profiles", async (c) => {
    const profileId = getActiveProfileId(c);
    const body = await parseJsonBody(c, CreateListeningProfileBodySchema);
    const profile = db.eq.createProfile(body, profileId);
    return c.json({ profile }, 201);
  });

  routes.patch("/eq/profiles/:id", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid ListeningProfile id");
    const patch = await parseJsonBody(c, UpdateListeningProfileBodySchema);
    const profile = db.eq.updateProfile(id, patch, profileId);
    if (!profile) {
      throw new ApiError(404, "NOT_FOUND", `ListeningProfile "${id}" not found`);
    }
    return c.json({ profile });
  });

  routes.delete("/eq/profiles/:id", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid ListeningProfile id");
    const deleted = db.eq.deleteProfile(id, profileId);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `ListeningProfile "${id}" not found`);
    }
    return c.body(null, 204);
  });

  routes.get("/tracks/:id/eq", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const override = db.eq.getTrackOverride(id, profileId);
    return c.json({ override });
  });

  routes.put("/tracks/:id/eq", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const body = await parseJsonBody(c, UpsertTrackEqOverrideBodySchema);
    const override = db.eq.upsertTrackOverride(id, body, profileId);
    return c.json({ override });
  });

  routes.delete("/tracks/:id/eq", (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    db.eq.deleteTrackOverride(id, profileId);
    return c.body(null, 204);
  });

  routes.get("/tracks/:id/audio-analysis", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const analysis = db.eq.getTrackAudioAnalysis(id);
    return c.json({ analysis });
  });

  routes.post("/tracks/:id/audio-analysis", requireAdmin, async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseOptionalJsonBody(c, AnalyzeTrackAudioBodySchema, {});
    const analysis = await audioAnalysisRunner.analyzeTrack(id, {
      force: body.force,
    });
    return c.json({ analysis });
  });

  routes.post("/eq/analyze-library", requireAdmin, (c) => {
    const status = audioAnalysisRunner.startLibraryBatch();
    return c.json({ status }, status.state === "running" ? 202 : 200);
  });

  routes.get("/eq/analyze-library/status", requireAdmin, (c) => {
    const status = audioAnalysisRunner.getLibraryBatchStatus();
    return c.json({ status });
  });

  routes.get("/audio-features/status", requireAdmin, (c) => {
    const status = db.eq.getAudioFeaturesStatus();
    c.header("Cache-Control", "no-store");
    return c.json({ status });
  });

  routes.post("/audio-features/estimate-missing", requireAdmin, async (c) => {
    const body = await parseOptionalJsonBody(c, EstimateMissingAudioFeaturesBodySchema, {});
    const result = db.eq.estimateMissingAudioFeatures({
      reestimateHeuristic: body.reestimateHeuristic,
    });
    c.header("Cache-Control", "no-store");
    return c.json({ result });
  });

  return routes;
}
