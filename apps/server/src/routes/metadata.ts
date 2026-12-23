import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import type { MetadataEnricher } from "../metadata-enricher.js";
import { StartMetadataEnrichmentBodySchema, parseOptionalJsonBody } from "../schemas.js";

export interface MetadataRoutesDeps {
  readonly metadataEnricher: MetadataEnricher;
}

export function createMetadataRoutes({ metadataEnricher }: MetadataRoutesDeps): Hono {
  const routes = new Hono();
  routes.use("/metadata/*", requireAdminMiddleware());

  routes.post("/metadata/enrich", async (c) => {
    const body = await parseOptionalJsonBody(c, StartMetadataEnrichmentBodySchema, {});
    const status = metadataEnricher.start({
      overwrite: body.overwrite,
      retryMissed: body.retryMissed,
    });
    return c.json({ status }, status.state === "running" ? 202 : 200);
  });

  routes.get("/metadata/enrich/status", (c) => {
    const status = metadataEnricher.getStatus();
    return c.json({ status });
  });

  return routes;
}
