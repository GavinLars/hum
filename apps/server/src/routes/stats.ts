import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import { ApiError } from "../errors.js";
import { getActiveProfileId } from "../profile-session.js";
import {
  DeleteRecapHistoryBodySchema,
  GetRecapHistoryDaysQuerySchema,
  GetRecapHistoryEventsQuerySchema,
  GetRecapQuerySchema,
  IdParamSchema,
  RecordPlayEventBodySchema,
  parseJsonBody,
  parseQuery,
  parseValue,
} from "../schemas.js";

export interface StatsRoutesDeps {
  readonly db: HumDatabase;
}

export function createStatsRoutes({ db }: StatsRoutesDeps): Hono {
  const routes = new Hono();

  routes.post("/tracks/:id/play-events", async (c) => {
    const profileId = getActiveProfileId(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Track id");
    const body = await parseJsonBody(c, RecordPlayEventBodySchema);
    const result = db.stats.recordPlayEvent(id, body, profileId);
    if (!result) {
      throw new ApiError(404, "NOT_FOUND", `Track "${id}" not found`);
    }
    return c.json(result, 201);
  });

  routes.get("/stats/recap", (c) => {
    const profileId = getActiveProfileId(c);
    const query = parseQuery(c, GetRecapQuerySchema);
    const recap = db.stats.getRecap({
      range: query.range,
      limit: query.limit,
      profileId,
    });
    c.header("Cache-Control", "no-store");
    return c.json(recap);
  });

  routes.get("/recap/history/days", (c) => {
    const profileId = getActiveProfileId(c);
    const query = parseQuery(c, GetRecapHistoryDaysQuerySchema);
    const items = db.stats.listPlayHistoryDays(profileId, query.limit);
    c.header("Cache-Control", "no-store");
    return c.json({ items });
  });

  routes.get("/recap/history/events", (c) => {
    const profileId = getActiveProfileId(c);
    const query = parseQuery(c, GetRecapHistoryEventsQuerySchema);
    const items = db.stats.listPlayHistoryEventsForDay(profileId, query.day);
    c.header("Cache-Control", "no-store");
    return c.json({ day: query.day, items });
  });

  routes.post("/recap/history/delete", async (c) => {
    const profileId = getActiveProfileId(c);
    const body = await parseJsonBody(c, DeleteRecapHistoryBodySchema);
    const result = db.stats.deletePlayHistory(profileId, body);
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  return routes;
}
