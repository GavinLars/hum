import type { HumDatabase } from "@hum/db";
import type { MediaStreamer } from "@hum/media-streamer";
import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import type { CleanReleaseFinder } from "../clean-release-finder.js";
import { ApiError } from "../errors.js";
import { getActiveProfileId } from "../profile-session.js";
import {
  FamilyModeReviewQuerySchema,
  IdParamSchema,
  PutCleanVariantBodySchema,
  SetContentRatingBodySchema,
  parseJsonBody,
  parseQuery,
  parseValue,
} from "../schemas.js";

export interface FamilyModeRoutesDeps {
  readonly db: HumDatabase;
  readonly mediaStreamer: MediaStreamer;
  readonly cleanReleaseFinder: CleanReleaseFinder;
}

export function createFamilyModeRoutes({
  db,
  mediaStreamer,
  cleanReleaseFinder,
}: FamilyModeRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.get("/family-mode/status", (c) => {
    const profileId = getActiveProfileId(c);
    const familyMode = db.settings.getFamilyMode(profileId);
    c.header("Cache-Control", "no-store");
    return c.json(db.cleanVariants.getStatus(familyMode));
  });

  routes.get("/family-mode/review", requireAdmin, (c) => {
    const profileId = getActiveProfileId(c);
    const query = parseQuery(c, FamilyModeReviewQuerySchema);
    const items = db.cleanVariants.listExplicitTracksForReview({
      filter: query.filter,
      query: query.q,
      limit: query.limit,
      profileId,
    });
    const status = db.cleanVariants.getStatus(db.settings.getFamilyMode(profileId));
    c.header("Cache-Control", "no-store");
    return c.json({
      items,
      totalCount: items.length,
      status,
    });
  });

  routes.post("/family-mode/scan-lyrics", requireAdmin, (c) => {
    const result = db.cleanVariants.scanCachedLyricsForExplicit();
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  routes.put("/tracks/:id/content-rating", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, SetContentRatingBodySchema);
    const track = db.tracks.setContentRating(id, body.contentRating, "manual");
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track: db.tracks.getById(id, profileId) ?? track });
  });

  routes.put("/tracks/:id/clean-variant", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, PutCleanVariantBodySchema);

    if (body.kind === "generated_audio") {
      // Enforce canonical realpath containment inside data/clean-variants/ before persisting.
      await mediaStreamer.validateCleanVariantFile(body.generatedAudioPath);
    }

    const cleanVariant = db.cleanVariants.setVariant(id, body);
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ cleanVariant, track });
  });

  routes.delete("/tracks/:id/clean-variant", requireAdmin, (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const existing = db.tracks.getById(id, profileId);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    db.cleanVariants.deleteByTrackId(id);
    const track = db.tracks.getById(id, profileId);
    return c.json({ track: track ?? existing });
  });

  routes.get("/tracks/:id/clean-releases", requireAdmin, async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id, profileId);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const result = await cleanReleaseFinder.lookupCleanReleases(track);
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  return routes;
}
