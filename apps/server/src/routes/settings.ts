import type { HumDatabase } from "@hum/db";
import type { LibrarySettingsStatus, UpdateProfileSettingsInput } from "@hum/domain";
import { Hono } from "hono";
import { getActiveProfileId } from "../profile-session.js";
import { PatchLibrarySettingsBodySchema, parseJsonBody } from "../schemas.js";

export interface SettingsRoutesDeps {
  readonly db: HumDatabase;
}

function buildLibrarySettingsStatus(db: HumDatabase, profileId: string): LibrarySettingsStatus {
  const counts = db.tracks.getLiveRecordingCounts(profileId);
  const profileSettings = db.profileSettings.get(profileId);
  const familyStatus = db.cleanVariants.getStatus(profileSettings.familyMode);
  return {
    hideLiveRecordings: profileSettings.hideLiveRecordings,
    hiddenLiveTrackCount: counts.hiddenLiveTrackCount,
    likedLiveTrackCount: counts.likedLiveTrackCount,
    familyMode: familyStatus.familyMode,
    explicitTrackCount: familyStatus.explicitTrackCount,
    cleanedTrackCount: familyStatus.cleanedTrackCount,
    uncleanedExplicitTrackCount: familyStatus.uncleanedExplicitTrackCount,
    crossfadeSeconds: profileSettings.crossfadeSeconds,
    smartCrossfade: profileSettings.smartCrossfade,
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
    const profilePatch: {
      hideLiveRecordings?: boolean;
      familyMode?: boolean;
      crossfadeSeconds?: number;
      smartCrossfade?: boolean;
    } = {};
    if (patch.hideLiveRecordings !== undefined) {
      profilePatch.hideLiveRecordings = patch.hideLiveRecordings;
    }
    if (patch.familyMode !== undefined) {
      profilePatch.familyMode = patch.familyMode;
    }
    if (patch.crossfadeSeconds !== undefined) {
      profilePatch.crossfadeSeconds = patch.crossfadeSeconds;
    }
    if (patch.smartCrossfade !== undefined) {
      profilePatch.smartCrossfade = patch.smartCrossfade;
    }
    const updateInput: UpdateProfileSettingsInput = profilePatch;
    db.profileSettings.update(updateInput, profileId);
    c.header("Cache-Control", "no-store");
    return c.json(buildLibrarySettingsStatus(db, profileId));
  });

  return routes;
}
