import type { HumDatabase } from "@hum/db";
import { BUILT_IN_VIBES, type HomeFeedResponse, type HomeVibeCard } from "@hum/domain";
import type { PlaylistEngine } from "@hum/playlist-engine";
import { Hono } from "hono";
import { getActiveProfileId } from "../profile-session.js";
import { GetHomeFeedQuerySchema, parseQuery } from "../schemas.js";

export interface HomeRoutesDeps {
  readonly db: HumDatabase;
  readonly playlistEngine: PlaylistEngine;
}

export function createHomeRoutes({ db, playlistEngine }: HomeRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/home", (c) => {
    const profileId = getActiveProfileId(c);
    const query = parseQuery(c, GetHomeFeedQuerySchema);
    const hideLiveRecordings =
      query.hideLiveRecordings ?? db.settings.getHideLiveRecordings(profileId);
    const familyMode = query.familyMode ?? db.settings.getFamilyMode(profileId);

    const shelves = db.home.getHomeShelves({
      limit: query.limit,
      hideLiveRecordings,
      familyMode,
      profileId,
    });

    const vibes: HomeVibeCard[] = BUILT_IN_VIBES.map((vibe) => {
      const matched = playlistEngine.evaluate(
        {
          ruleGroup: vibe.ruleGroup,
          sortOrder: vibe.sortOrder,
          limit: vibe.limit,
        },
        { hideLiveRecordings, familyMode, profileId, vibeId: vibe.id },
      );
      return {
        vibe,
        trackCount: matched.length,
      };
    });

    const payload: HomeFeedResponse = {
      recentlyPlayed: shelves.recentlyPlayed,
      rediscover: shelves.rediscover,
      recentlyAdded: shelves.recentlyAdded,
      unheardGems: shelves.unheardGems,
      vibes,
      hideLiveRecordings,
      familyMode,
      generatedAt: new Date().toISOString(),
    };

    c.header("Cache-Control", "no-store");
    return c.json(payload);
  });

  return routes;
}
