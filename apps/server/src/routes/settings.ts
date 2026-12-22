import type { HumDatabase } from "@hum/db";
import type { LibrarySettingsStatus } from "@hum/domain";
import { Hono } from "hono";
import { getActiveProfileId } from "../profile-session.js";
import { PatchLibrarySettingsBodySchema, parseJsonBody } from "../schemas.js";

export interface SettingsRoutesDeps {
  readonly db: HumDatabase;
}

function buildLibrarySettingsStatus(db: HumDatabase, profileId: string): LibrarySettingsStatus {
  const counts = db.tracks.getLiveRecordingCounts(profileId);
  const familyMode = db.settings.getFamilyMode(profileId);
  const familyStatus = db.cleanVariants.getStatus(familyMode);
  return {
    hideLiveRecordings: db.settings.getHideLiveRecordings(profileId),
    hiddenLiveTrackCount: counts.hiddenLiveTrackCount,
    likedLiveTrackCount: counts.likedLiveTrackCount,
    familyMode: familyStatus.familyMode,
    explicitTrackCount: familyStatus.explicitTrackCount,
    cleanedTrackCount: familyStatus.cleanedTrackCount,
    uncleanedExplicitTrackCount: familyStatus.uncleanedExplicitTrackCount,
  };
}

export function createSettingsRoutes({ db }: SettingsRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/settings", (c) => {
    const profileId = getActiveProfileId(c);
    c.header("Cache-Control", "no-store");
    return c.json(buildLibrarySettingsStatus(db, profileId));
  });

  routes.patch("/settings", async (c) => {
    const profileId = getActiveProfileId(c);
    const patch = await parseJsonBody(c, PatchLibrarySettingsBodySchema);
    if (patch.hideLiveRecordings !== undefined) {
      db.settings.setHideLiveRecordings(patch.hideLiveRecordings, profileId);
    }
    if (patch.familyMode !== undefined) {
      db.settings.setFamilyMode(patch.familyMode, profileId);
    }
    c.header("Cache-Control", "no-store");
    return c.json(buildLibrarySettingsStatus(db, profileId));
  });

  return routes;
}
