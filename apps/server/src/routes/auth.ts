import { Hono } from "hono";
import type { PassphraseAuthService } from "../auth.js";
import { ApiError } from "../errors.js";
import { LoginBodySchema, parseJsonBody } from "../schemas.js";

export interface AuthRoutesDeps {
  readonly auth: PassphraseAuthService;
  readonly serverVersion: string;
}

export function createAuthRoutes({ auth, serverVersion }: AuthRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/health", (c) => {
    return c.json({
      status: "ok",
      version: serverVersion,
      authEnabled: auth.enabled,
    });
  });

  routes.get("/auth/status", (c) => {
    return c.json({
      authEnabled: auth.enabled,
      authenticated: auth.isRequestAuthenticated(c),
    });
  });

  routes.post("/auth/login", async (c) => {
    if (!auth.enabled) {
      return c.json({
        authenticated: true,
        authEnabled: false,
      });
    }

    const body = await parseJsonBody(c, LoginBodySchema);
    if (!auth.verifyPassphrase(body.passphrase)) {
      throw new ApiError(401, "INVALID_PASSPHRASE", "Invalid passphrase");
    }

    auth.issueSessionCookie(c);
    return c.json({
      authenticated: true,
      authEnabled: true,
    });
  });

  routes.post("/auth/logout", (c) => {
    auth.clearSessionCookie(c);
    return c.json({
      authenticated: false,
      authEnabled: auth.enabled,
    });
  });

  return routes;
}
