import type { HumDatabase } from "@hum/db";
import { RadioRequestSchema } from "@hum/domain";
import type { PlaylistEngine } from "@hum/playlist-engine";
import { Hono } from "hono";
import { getActiveProfileId } from "../profile-session.js";
import { parseJsonBody } from "../schemas.js";

export interface RadioRoutesDeps {
  readonly db: HumDatabase;
  readonly playlistEngine: PlaylistEngine;
}

export function createRadioRoutes({ db, playlistEngine }: RadioRoutesDeps): Hono {
  const routes = new Hono();

  routes.post("/radio", async (c) => {
    const profileId = getActiveProfileId(c);
    const body = await parseJsonBody(c, RadioRequestSchema);
    const hideLiveRecordings = db.settings.getHideLiveRecordings(profileId);
    const familyMode = db.settings.getFamilyMode(profileId);
    const response = playlistEngine.generateRadio(body, {
      hideLiveRecordings,
      familyMode,
      profileId,
    });
    return c.json(response);
  });

  return routes;
}
