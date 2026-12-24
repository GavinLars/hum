import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import {
  GetTranscodePrewarmStatusQuerySchema,
  StartTranscodePrewarmBodySchema,
  parseOptionalJsonBody,
  parseQuery,
} from "../schemas.js";
import type { TranscodePrewarmRunner } from "../transcode-prewarm-runner.js";

export interface AdminTranscodeCacheRoutesDeps {
  readonly transcodePrewarmRunner: TranscodePrewarmRunner;
}

export function createAdminTranscodeCacheRoutes({
  transcodePrewarmRunner,
}: AdminTranscodeCacheRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.get("/admin/transcode-cache/status", requireAdmin, async (c) => {
    const query = parseQuery(c, GetTranscodePrewarmStatusQuerySchema);
    const status = await transcodePrewarmRunner.getStatus(query.quality);
    c.header("Cache-Control", "no-store");
    return c.json({ status }, 200);
  });

  routes.post("/admin/transcode-cache/prewarm", requireAdmin, async (c) => {
    const body = await parseOptionalJsonBody(c, StartTranscodePrewarmBodySchema, {});
    const status = await transcodePrewarmRunner.start({ quality: body.quality });
    c.header("Cache-Control", "no-store");
    return c.json({ status }, status.state === "running" ? 202 : 200);
  });

  routes.post("/admin/transcode-cache/cancel", requireAdmin, async (c) => {
    const status = await transcodePrewarmRunner.cancel();
    c.header("Cache-Control", "no-store");
    return c.json({ status }, 200);
  });

  return routes;
}
