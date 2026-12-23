import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import { ApiError } from "../errors.js";
import { IdParamSchema, TagBodySchema, parseJsonBody, parseValue } from "../schemas.js";

export interface TagRoutesDeps {
  readonly db: HumDatabase;
}

export function createTagRoutes({ db }: TagRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.get("/tags", (c) => {
    return c.json({ items: db.tags.list() });
  });

  routes.post("/tags", requireAdmin, async (c) => {
    const body = await parseJsonBody(c, TagBodySchema);
    const tag = db.tags.ensure(body.name);
    return c.json({ tag }, 201);
  });

  routes.delete("/tags/:id", requireAdmin, (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Tag id");
    const deleted = db.tags.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `Tag "${id}" not found`);
    }
    return c.body(null, 204);
  });

  return routes;
}
