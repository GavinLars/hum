import type { HumDatabase } from "@hum/db";
import type { MediaStreamer } from "@hum/media-streamer";
import { Hono } from "hono";
import type { CleanReleaseFinder } from "../clean-release-finder.js";
import { ApiError } from "../errors.js";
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

  routes.get("/family-mode/status", (c) => {
    const familyMode = db.settings.getFamilyMode();
    c.header("Cache-Control", "no-store");
    return c.json(db.cleanVariants.getStatus(familyMode));
  });

  routes.get("/family-mode/review", (c) => {
    const query = parseQuery(c, FamilyModeReviewQuerySchema);
    const items = db.cleanVariants.listExplicitTracksForReview({
      filter: query.filter,
      query: query.q,
      limit: query.limit,
    });
    const status = db.cleanVariants.getStatus(db.settings.getFamilyMode());
    c.header("Cache-Control", "no-store");
    return c.json({
      items,
      totalCount: items.length,
      status,
    });
  });

  routes.post("/family-mode/scan-lyrics", (c) => {
    const result = db.cleanVariants.scanCachedLyricsForExplicit();
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  routes.put("/tracks/:id/content-rating", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, SetContentRatingBodySchema);
    const track = db.tracks.setContentRating(id, body.contentRating, "manual");
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ track });
  });

  routes.put("/tracks/:id/clean-variant", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, PutCleanVariantBodySchema);

    if (body.kind === "generated_audio") {
      // Enforce canonical realpath containment inside data/clean-variants/ before persisting.
      await mediaStreamer.validateCleanVariantFile(body.generatedAudioPath);
    }

    const cleanVariant = db.cleanVariants.setVariant(id, body);
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json({ cleanVariant, track });
  });

  routes.delete("/tracks/:id/clean-variant", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const existing = db.tracks.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    db.cleanVariants.deleteByTrackId(id);
    const track = db.tracks.getById(id);
    return c.json({ track: track ?? existing });
  });

  routes.get("/tracks/:id/clean-releases", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const track = db.tracks.getById(id);
    if (!track) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    const result = await cleanReleaseFinder.lookupCleanReleases(track);
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  return routes;
}
