import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import type { ArtistTopTracksService } from "../artist-top-tracks-service.js";
import {
  GetArtistTopTracksQuerySchema,
  ListAlbumsQuerySchema,
  ListArtistsQuerySchema,
  ListGenresQuerySchema,
  parseQuery,
} from "../schemas.js";

export interface BrowseRoutesDeps {
  readonly db: HumDatabase;
  readonly artistTopTracksService: ArtistTopTracksService;
}

export function createBrowseRoutes({ db, artistTopTracksService }: BrowseRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/albums", (c) => {
    const query = parseQuery(c, ListAlbumsQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const familyMode = query.familyMode ?? db.settings.getFamilyMode();
    const page = db.browse.listAlbums({
      query: query.q,
      artist: query.artist,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
      limit: query.limit,
      cursor: query.cursor,
      includeMissing: query.includeMissing,
      hideLiveRecordings,
      familyMode,
    });
    return c.json(page);
  });

  routes.get("/artists", (c) => {
    const query = parseQuery(c, ListArtistsQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const familyMode = query.familyMode ?? db.settings.getFamilyMode();
    const page = db.browse.listArtists({
      query: query.q,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
      limit: query.limit,
      cursor: query.cursor,
      includeMissing: query.includeMissing,
      hideLiveRecordings,
      familyMode,
    });
    return c.json(page);
  });

  routes.get("/artists/top-tracks", async (c) => {
    const query = parseQuery(c, GetArtistTopTracksQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const familyMode = query.familyMode ?? db.settings.getFamilyMode();
    const response = await artistTopTracksService.getTopTracksForArtist({
      artist: query.artist,
      limit: query.limit,
      refresh: query.refresh,
      hideLiveRecordings,
      familyMode,
    });
    return c.json(response);
  });

  routes.get("/genres", (c) => {
    const query = parseQuery(c, ListGenresQuerySchema);
    const hideLiveRecordings = query.hideLiveRecordings ?? db.settings.getHideLiveRecordings();
    const familyMode = query.familyMode ?? db.settings.getFamilyMode();
    const items = db.browse.listGenres({
      includeMissing: query.includeMissing,
      hideLiveRecordings,
      familyMode,
    });
    return c.json({ items });
  });

  return routes;
}
