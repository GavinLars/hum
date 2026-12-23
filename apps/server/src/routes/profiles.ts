import type { HumDatabase } from "@hum/db";
import { type Context, Hono } from "hono";
import { ApiError } from "../errors.js";
import {
  type ProfileSessionService,
  getActiveProfileId,
  hashProfilePin,
  verifyProfilePin,
} from "../profile-session.js";
import {
  CreateProfileBodySchema,
  DeleteProfileBodySchema,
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

function assertPinVerifiedWithRateLimit(
  c: Context,
  profileSession: ProfileSessionService,
  profileId: string,
  candidatePin: string | undefined,
  storedPinHash: string,
  missingMessage: string,
): void {
  const rateLimit = profileSession.checkPinRateLimit(profileId);
  if (!rateLimit.allowed) {
    c.header("Retry-After", String(rateLimit.retryAfterSeconds));
    throw new ApiError(
      429,
      "RATE_LIMITED",
      `Too many incorrect PIN attempts. Try again in ${rateLimit.retryAfterSeconds}s.`,
    );
  }
  if (candidatePin === undefined) {
    throw new ApiError(401, "INVALID_PIN", missingMessage);
  }
  if (!verifyProfilePin(candidatePin, storedPinHash)) {
    profileSession.recordFailedPinAttempt(profileId);
    throw new ApiError(401, "INVALID_PIN", "Incorrect PIN");
  }
  profileSession.clearPinAttempts(profileId);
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
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    const activeProfileId = getActiveProfileId(c);
    const storedPinHash = db.profiles.getPinHashById(id);
    if (storedPinHash !== null && storedPinHash.length > 0 && activeProfileId !== id) {
      assertPinVerifiedWithRateLimit(
        c,
        profileSession,
        id,
        body.currentPin,
        storedPinHash,
        "Current PIN is required to modify this PIN-protected Profile",
      );
    }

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
    if (activeProfileId === id && body.pin !== undefined) {
      // Refresh the active session's signed cookie so its HMAC matches the updated PIN binding,
      // while invalidating stale cookies on other devices.
      profileSession.issueProfileCookie(c, profile.id);
    }
    c.header("Cache-Control", "no-store");
    return c.json({ profile });
  });

  routes.delete("/profiles/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const body = await parseOptionalJsonBody(c, DeleteProfileBodySchema, {});
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    const activeProfileId = getActiveProfileId(c);
    const storedPinHash = db.profiles.getPinHashById(id);
    if (storedPinHash !== null && storedPinHash.length > 0 && activeProfileId !== id) {
      assertPinVerifiedWithRateLimit(
        c,
        profileSession,
        id,
        body.currentPin,
        storedPinHash,
        "Current PIN is required to delete this PIN-protected Profile",
      );
    }

    const deleted = db.profiles.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    profileSession.clearPinAttempts(id);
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
      assertPinVerifiedWithRateLimit(
        c,
        profileSession,
        id,
        body.pin,
        storedPinHash,
        "PIN is required for this Profile",
      );
    }

    profileSession.issueProfileCookie(c, profile.id);
    c.header("Cache-Control", "no-store");
    return c.json({ profile, activeProfileId: profile.id });
  });

  return routes;
}
