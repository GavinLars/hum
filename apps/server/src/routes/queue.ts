import { FlowOrderRequestSchema } from "@hum/domain";
import type { PlaylistEngine } from "@hum/playlist-engine";
import { Hono } from "hono";
import { parseJsonBody } from "../schemas.js";

export interface QueueRoutesDeps {
  readonly playlistEngine: PlaylistEngine;
}

export function createQueueRoutes({ playlistEngine }: QueueRoutesDeps): Hono {
  const routes = new Hono();

  routes.post("/queue/flow-order", async (c) => {
    const body = await parseJsonBody(c, FlowOrderRequestSchema);
    const response = playlistEngine.computeFlowOrder(body);
    return c.json(response);
  });

  return routes;
}
