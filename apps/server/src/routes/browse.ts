import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import {
  ListAlbumsQuerySchema,
  ListArtistsQuerySchema,
  ListGenresQuerySchema,
  parseQuery,
} from "../schemas.js";

export interface BrowseRoutesDeps {
  readonly db: HumDatabase;
}

export function createBrowseRoutes({ db }: BrowseRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/albums", (c) => {
    const query = parseQuery(c, ListAlbumsQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const page = db.browse.listAlbums({
      query: query.q,
      artist: query.artist,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
      limit: query.limit,
      cursor: query.cursor,
      includeMissing: query.includeMissing,
      hideLiveRecordings,
    });
    return c.json(page);
  });

  routes.get("/artists", (c) => {
    const query = parseQuery(c, ListArtistsQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const page = db.browse.listArtists({
      query: query.q,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
      limit: query.limit,
      cursor: query.cursor,
      includeMissing: query.includeMissing,
      hideLiveRecordings,
    });
    return c.json(page);
  });

  routes.get("/genres", (c) => {
    const query = parseQuery(c, ListGenresQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const items = db.browse.listGenres({
      includeMissing: query.includeMissing,
      hideLiveRecordings,
    });
    return c.json({ items });
  });

  return routes;
}
