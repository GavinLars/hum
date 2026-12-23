import type { HumDatabase } from "@hum/db";
import { DjFeedbackInputSchema, DjNextSetRequestSchema } from "@hum/domain";
import type { PlaylistEngine } from "@hum/playlist-engine";
import { Hono } from "hono";
import { getActiveProfileId } from "../profile-session.js";
import { parseJsonBody, parseOptionalJsonBody } from "../schemas.js";

export interface DjRoutesDeps {
  readonly db: HumDatabase;
  readonly playlistEngine: PlaylistEngine;
}

export function createDjRoutes({ db, playlistEngine }: DjRoutesDeps): Hono {
  const routes = new Hono();

  routes.post("/dj/next-set", async (c) => {
    const profileId = getActiveProfileId(c);
    const body = await parseOptionalJsonBody(c, DjNextSetRequestSchema, {});
    const hideLiveRecordings = db.settings.getHideLiveRecordings(profileId);
    const familyMode = db.settings.getFamilyMode(profileId);
    const response = playlistEngine.generateNextDjSet(body, {
      profileId,
      hideLiveRecordings,
      familyMode,
    });
    c.header("Cache-Control", "no-store");
    return c.json(response);
  });

  routes.post("/dj/feedback", async (c) => {
    const profileId = getActiveProfileId(c);
    const body = await parseJsonBody(c, DjFeedbackInputSchema);
    const feedback = db.djFeedback.record({
      ...body,
      profileId,
    });
    c.header("Cache-Control", "no-store");
    return c.json({ feedback }, 201);
  });

  return routes;
}
