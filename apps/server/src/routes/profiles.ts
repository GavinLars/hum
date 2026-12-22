import type { HumDatabase } from "@hum/db";
import { Hono } from "hono";
import { ApiError } from "../errors.js";
import {
  type ProfileSessionService,
  getActiveProfileId,
  hashProfilePin,
  verifyProfilePin,
} from "../profile-session.js";
import {
  CreateProfileBodySchema,
  IdParamSchema,
  SelectProfileBodySchema,
  UpdateProfileBodySchema,
  parseJsonBody,
  parseOptionalJsonBody,
  parseValue,
} from "../schemas.js";

export interface ProfileRoutesDeps {
  readonly db: HumDatabase;
  readonly profileSession: ProfileSessionService;
}

export function createProfileRoutes({ db, profileSession }: ProfileRoutesDeps): Hono {
  const routes = new Hono();

  routes.get("/profiles", (c) => {
    const items = db.profiles.list();
    const activeProfileId = getActiveProfileId(c);
    c.header("Cache-Control", "no-store");
    return c.json({ items, activeProfileId });
  });

  routes.post("/profiles", async (c) => {
    const body = await parseJsonBody(c, CreateProfileBodySchema);
    const pinHash = body.pin === undefined || body.pin === null ? null : hashProfilePin(body.pin);
    const profile = db.profiles.create({
      name: body.name,
      avatarColor: body.avatarColor,
      pinHash,
    });
    c.header("Cache-Control", "no-store");
    return c.json({ profile }, 201);
  });

  routes.patch("/profiles/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const body = await parseJsonBody(c, UpdateProfileBodySchema);
    const pinHash =
      body.pin === undefined ? undefined : body.pin === null ? null : hashProfilePin(body.pin);
    const profile = db.profiles.update(id, {
      name: body.name,
      avatarColor: body.avatarColor,
      pinHash,
    });
    if (!profile) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    c.header("Cache-Control", "no-store");
    return c.json({ profile });
  });

  routes.delete("/profiles/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const activeProfileId = getActiveProfileId(c);
    const deleted = db.profiles.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    if (activeProfileId === id) {
      profileSession.clearProfileCookie(c);
    }
    c.header("Cache-Control", "no-store");
    return c.body(null, 204);
  });

  routes.post("/profiles/:id/select", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const body = await parseOptionalJsonBody(c, SelectProfileBodySchema, {});
    const profile = db.profiles.getById(id);
    if (!profile) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    const storedPinHash = db.profiles.getPinHashById(id);
    if (storedPinHash !== null && storedPinHash.length > 0) {
      if (body.pin === undefined) {
        throw new ApiError(401, "INVALID_PIN", "PIN is required for this Profile");
      }
      if (!verifyProfilePin(body.pin, storedPinHash)) {
        throw new ApiError(401, "INVALID_PIN", "Incorrect PIN");
      }
    }

    profileSession.issueProfileCookie(c, profile.id);
    c.header("Cache-Control", "no-store");
    return c.json({ profile, activeProfileId: profile.id });
  });

  return routes;
}
