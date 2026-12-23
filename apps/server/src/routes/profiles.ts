import type { HumDatabase } from "@hum/db";
import { type Context, Hono } from "hono";
import {
  type AccountAuthService,
  getAuthContext,
  getEffectiveProfileId,
  requireAdminMiddleware,
} from "../account-auth.js";
import { ApiError } from "../errors.js";
import {
  type ProfileSessionService,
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
  readonly auth: AccountAuthService;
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

/**
 * Legacy household Profile management endpoints locked strictly behind `requireAdmin`
 * so `'member'` accounts can never enumerate, modify, or switch into other Profiles.
 */
export function createProfileRoutes({ db, auth, profileSession }: ProfileRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.use("/profiles", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
    c.header("Cache-Control", "no-store");
  });
  routes.use("/profiles/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
    c.header("Cache-Control", "no-store");
  });
  routes.use("/profiles", requireAdmin);
  routes.use("/profiles/*", requireAdmin);

  routes.get("/profiles", (c) => {
    const items = db.profiles.list();
    const activeProfileId = getEffectiveProfileId(c);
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
    return c.json({ profile }, 201);
  });

  routes.patch("/profiles/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const body = await parseJsonBody(c, UpdateProfileBodySchema);
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }

    const activeProfileId = getEffectiveProfileId(c);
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
    return c.json({ profile });
  });

  routes.delete("/profiles/:id", async (c) => {
    const { actor, effectiveProfile } = getAuthContext(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const body = await parseOptionalJsonBody(c, DeleteProfileBodySchema, {});
    const existing = db.profiles.getById(id);
    if (!existing) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    if (existing.id === actor.id) {
      throw new ApiError(409, "CONFLICT", "Cannot delete your own account");
    }
    if (
      existing.role === "admin" &&
      db.profiles
        .list()
        .filter((p) => p.id !== existing.id && p.role === "admin" && p.disabledAt === null)
        .length === 0
    ) {
      throw new ApiError(409, "CONFLICT", "Cannot delete the last active admin account");
    }

    const activeProfileId = effectiveProfile.id;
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
      auth.clearImpersonationCookie(c);
      profileSession.clearLegacyProfileCookie(c);
    }
    return c.body(null, 204);
  });

  routes.post("/profiles/:id/select", async (c) => {
    const { actor, session } = getAuthContext(c);
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid Profile id");
    const body = await parseOptionalJsonBody(c, SelectProfileBodySchema, {});
    const profile = db.profiles.getById(id);
    if (!profile) {
      throw new ApiError(404, "NOT_FOUND", `Profile "${id}" not found`);
    }
    if (profile.disabledAt !== null) {
      throw new ApiError(409, "ACCOUNT_DISABLED", `Cannot select disabled Profile "${profile.id}"`);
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

    if (profile.id === actor.id) {
      auth.clearImpersonationCookie(c);
    } else {
      auth.issueImpersonationCookie(c, actor.id, session.id, profile.id);
    }
    return c.json({ profile, activeProfileId: profile.id });
  });

  return routes;
}
