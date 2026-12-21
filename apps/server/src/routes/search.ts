import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import { UniversalSearchQuerySchema, parseQuery } from "../schemas.js";

export interface SearchRoutesDeps {
  readonly db: HumDatabase;
}

export function createSearchRoutes({ db }: SearchRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/search", (c) => {
    const query = parseQuery(c, UniversalSearchQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const familyMode = query.familyMode ?? db.settings.getFamilyMode();
    const result = db.search.search({
      query: query.q,
      limit: query.limit,
      includeMissing: query.includeMissing,
      hideLiveRecordings,
      familyMode,
    });
    return c.json(result);
  });

  return routes;
}
