import type { HumDatabase } from "@hum/db";
import type { LibrarySettingsStatus } from "@hum/domain";
import { Hono } from "hono";
import { PatchLibrarySettingsBodySchema, parseJsonBody } from "../schemas.js";

export interface SettingsRoutesDeps {
  readonly db: HumDatabase;
}

function buildLibrarySettingsStatus(db: HumDatabase): LibrarySettingsStatus {
  const counts = db.tracks.getLiveRecordingCounts();
  return {
    hideLiveRecordings: db.settings.getHideLiveRecordings(),
    hiddenLiveTrackCount: counts.hiddenLiveTrackCount,
    likedLiveTrackCount: counts.likedLiveTrackCount,
  };
}

export function createSettingsRoutes({ db }: SettingsRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/settings", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(buildLibrarySettingsStatus(db));
  });

  routes.patch("/settings", async (c) => {
    const patch = await parseJsonBody(c, PatchLibrarySettingsBodySchema);
    if (patch.hideLiveRecordings !== undefined) {
      db.settings.setHideLiveRecordings(patch.hideLiveRecordings);
    }
    c.header("Cache-Control", "no-store");
    return c.json(buildLibrarySettingsStatus(db));
  });

  return routes;
}
