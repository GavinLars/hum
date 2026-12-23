import type { HumDatabase } from "@hum/db";
import { AutoTagVibesRequestSchema } from "@hum/domain";
import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import { parseOptionalJsonBody } from "../schemas.js";

export interface VibesRoutesDeps {
  readonly db: HumDatabase;
}

export function createVibesRoutes({ db }: VibesRoutesDeps): Hono {
  const routes = new Hono();
  routes.use("/vibes/*", requireAdminMiddleware());

  routes.get("/vibes/auto-tag/status", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(db.vibes.getAutoTagStatus());
  });

  routes.post("/vibes/auto-tag", async (c) => {
    const body = await parseOptionalJsonBody(c, AutoTagVibesRequestSchema, {});
    const result = db.vibes.autoTagLibrary(body);
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  return routes;
}
