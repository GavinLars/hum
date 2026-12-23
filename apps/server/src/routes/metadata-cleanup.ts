import type { HumDatabase } from "@hum/db";
import { ApplyMetadataCleanupInputSchema } from "@hum/domain";
import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import {
  IdParamSchema,
  MetadataCleanupHistoryQuerySchema,
  parseJsonBody,
  parseQuery,
  parseValue,
} from "../schemas.js";

export interface MetadataCleanupRoutesDeps {
  readonly db: HumDatabase;
}

export function createMetadataCleanupRoutes({ db }: MetadataCleanupRoutesDeps): Hono {
  const routes = new Hono();
  routes.use("/metadata-cleanup/*", requireAdminMiddleware());

  routes.get("/metadata-cleanup/plan", (c) => {
    const plan = db.metadataCleanup.getPlan();
    c.header("Cache-Control", "no-store");
    return c.json({ plan });
  });

  routes.post("/metadata-cleanup/apply", async (c) => {
    const body = await parseJsonBody(c, ApplyMetadataCleanupInputSchema);
    const result = db.metadataCleanup.applyCleanup(body);
    c.header("Cache-Control", "no-store");
    return c.json({ result });
  });

  routes.get("/metadata-cleanup/history", (c) => {
    const query = parseQuery(c, MetadataCleanupHistoryQuerySchema);
    const batches = db.metadataCleanup.listHistory(query.limit);
    c.header("Cache-Control", "no-store");
    return c.json({ batches });
  });

  routes.post("/metadata-cleanup/undo/:batchId", (c) => {
    const batchId = parseValue(IdParamSchema, c.req.param("batchId"), "Invalid batchId");
    const result = db.metadataCleanup.undoBatch(batchId);
    c.header("Cache-Control", "no-store");
    return c.json({ result });
  });

  return routes;
}
