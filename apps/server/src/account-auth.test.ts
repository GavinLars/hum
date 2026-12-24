import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import {
  AccountAuthStatusSchema,
  AdminAccountSummarySchema,
  AuthSessionResponseSchema,
  CreateInviteCodeResponseSchema,
  DEFAULT_PROFILE_ID,
  InviteCodeSummarySchema,
} from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  IMPERSONATE_COOKIE_NAME,
  IMPERSONATE_HEADER_NAME,
  SESSION_COOKIE_MAX_AGE_SECONDS,
  SESSION_COOKIE_NAME,
  createServerApp,
  generateInviteCode,
  generateSessionToken,
  hashPassword,
  hashSecretToken,
  normalizeInviteCode,
  verifyPassword,
} from "./index.js";
import { createSlidingWindowRateLimiter } from "./rate-limit.js";

const openDatabases: HumDatabase[] = [];
const tempDirs: string[] = [];

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getAllSetCookies(response: Response): string[] {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  if (typeof getSetCookie === "function") {
    return getSetCookie.call(response.headers);
  }
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

function extractCookiePair(response: Response, cookieName: string): string | null {
  for (const header of getAllSetCookies(response)) {
    const pair = header.split(";")[0]?.trim() ?? "";
    if (pair.startsWith(`${cookieName}=`)) {
      return pair;
    }
  }
  return null;
}

function assertNoSecretLeakage(payload: unknown): void {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain("passwordHash");
  expect(serialized).not.toContain("password_hash");
  expect(serialized).not.toContain("tokenHash");
  expect(serialized).not.toContain("token_hash");
  expect(serialized).not.toContain("codeHash");
  expect(serialized).not.toContain("code_hash");
  expect(serialized).not.toContain("pinHash");
  expect(serialized).not.toContain("pin_hash");
  expect(serialized).not.toContain("scrypt$");
}

afterEach(async () => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("Account auth crypto primitives", () => {
  it("hashes passwords with unique random salts and verifies via scrypt + timingSafeEqual", async () => {
    const hashA = await hashPassword("correct horse battery staple");
    const hashB = await hashPassword("correct horse battery staple");
    expect(hashA).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashB);

    expect(await verifyPassword("correct horse battery staple", hashA)).toBe(true);
    expect(await verifyPassword("correct horse battery staple", hashB)).toBe(true);
    expect(await verifyPassword("wrong password", hashA)).toBe(false);
    expect(await verifyPassword("", hashA)).toBe(false);
    expect(await verifyPassword("correct horse battery staple", "plaintext")).toBe(false);
    expect(await verifyPassword("correct horse battery staple", "scrypt$16$8$1$aa$bb")).toBe(false);
  });

  it("generates high-entropy opaque session tokens and human-friendly InviteCodes hashed via sha256", () => {
    const tokenA = generateSessionToken();
    const tokenB = generateSessionToken();
    expect(tokenA).not.toBe(tokenB);
    expect(tokenA.length).toBeGreaterThanOrEqual(40);
    expect(hashSecretToken(tokenA)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecretToken(tokenA)).not.toBe(tokenA);

    const invite = generateInviteCode();
    expect(invite.code).toMatch(/^HUM-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(invite.codePrefix).toBe(invite.code.slice(0, 8));
    expect(invite.codeHash).toBe(
      hashSecretToken(normalizeInviteCode(`  ${invite.code.toLowerCase()}  `)),
    );
  });
});

describe("Account Auth API, Invite Registration, Dual-Transport Sessions, RBAC & Impersonation", () => {
  it("supports one-time admin setup (409 thereafter), invite lifecycle, and fail-closed invite boundaries", async () => {
    const db = openTestDb();
    let nowMs = Date.parse("2026-12-23T12:00:00.000Z");
    const { app } = createServerApp({ db, auth: { now: () => nowMs } });

    // 1. Before setup, /status and /me report needs_admin_setup with Cache-Control: no-store
    for (const endpoint of ["/api/auth/status", "/api/auth/me"]) {
      const res = await app.request(endpoint);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = AccountAuthStatusSchema.parse(await res.json());
      expect(body).toEqual({
        state: "needs_admin_setup",
        actor: null,
        effectiveProfile: null,
        isImpersonating: false,
      });
    }

    // 2. First-run admin setup configures default admin profile once and issues persistent session
    const setupRes = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-Proto": "https",
      },
      body: JSON.stringify({
        username: "Gavin",
        password: "gavin-master-password",
        deviceLabel: "Gavin Desktop",
        includeToken: true,
      }),
    });
    expect(setupRes.status).toBe(201);
    expect(setupRes.headers.get("cache-control")).toBe("no-store");
    const setupBody = AuthSessionResponseSchema.parse(await setupRes.json());
    assertNoSecretLeakage(setupBody);
    expect(setupBody.actor.id).toBe(DEFAULT_PROFILE_ID);
    expect(setupBody.actor.username).toBe("gavin");
    expect(setupBody.actor.role).toBe("admin");
    expect(setupBody.token).toBeDefined();

    const adminSetCookie = getAllSetCookies(setupRes).find((h) =>
      h.startsWith(`${SESSION_COOKIE_NAME}=`),
    );
    expect(adminSetCookie).toContain("HttpOnly");
    expect(adminSetCookie).toContain("SameSite=Lax");
    expect(adminSetCookie).toContain("Secure");
    expect(adminSetCookie).toContain(`Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`);

    // Confirm SQLite stores scrypt password hash and sha256 session token hash (never plaintext)
    const storedAdminAuth = db.accounts.getProfileAuthById(DEFAULT_PROFILE_ID);
    expect(storedAdminAuth?.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(storedAdminAuth?.passwordHash).not.toContain("gavin-master-password");
    expect(
      db.accounts.findActiveSessionByTokenHash(hashSecretToken(setupBody.token ?? "")),
    ).not.toBeNull();
    expect(db.accounts.findActiveSessionByTokenHash(setupBody.token ?? "")).toBeNull();

    // 3. Subsequent setup-admin calls fail closed with 409 Conflict
    const secondSetupRes = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "attacker", password: "attacker-password" }),
    });
    expect(secondSetupRes.status).toBe(409);
    expect(secondSetupRes.headers.get("cache-control")).toBe("no-store");

    const adminBearer = { Authorization: `Bearer ${setupBody.token}` };

    // 4. Create single-use, expiring, and revocable invites
    const singleInviteRes = await app.request("/api/admin/invites", {
      method: "POST",
      headers: { ...adminBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Alex iPhone", maxUses: 1 }),
    });
    expect(singleInviteRes.status).toBe(201);
    expect(singleInviteRes.headers.get("cache-control")).toBe("no-store");
    const singleInvite = CreateInviteCodeResponseSchema.parse(await singleInviteRes.json());
    assertNoSecretLeakage(singleInvite);

    const expiringInviteRes = await app.request("/api/admin/invites", {
      method: "POST",
      headers: { ...adminBearer, "Content-Type": "application/json" },
      body: JSON.stringify({
        label: "Short Window",
        maxUses: 2,
        expiresAt: new Date(nowMs + 5 * 60 * 1000).toISOString(),
      }),
    });
    expect(expiringInviteRes.status).toBe(201);
    const expiringInvite = CreateInviteCodeResponseSchema.parse(await expiringInviteRes.json());

    const revocableInviteRes = await app.request("/api/admin/invites", {
      method: "POST",
      headers: { ...adminBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Will Revoke", maxUses: 1 }),
    });
    const revocableInvite = CreateInviteCodeResponseSchema.parse(await revocableInviteRes.json());

    // Listing invites never leaks plaintext code or codeHash
    const listInvitesRes = await app.request("/api/admin/invites", { headers: adminBearer });
    expect(listInvitesRes.status).toBe(200);
    expect(listInvitesRes.headers.get("cache-control")).toBe("no-store");
    const listedInvites = (await listInvitesRes.json()) as { items: unknown[] };
    assertNoSecretLeakage(listedInvites);
    expect(JSON.stringify(listedInvites)).not.toContain(singleInvite.code);
    for (const item of listedInvites.items) {
      InviteCodeSummarySchema.parse(item);
    }

    // 5. Duplicate username/displayName fails with 409 without consuming the invite
    const dupUsernameRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: singleInvite.code,
        username: "gavin",
        displayName: "Duplicate Gavin",
        password: "valid-member-password",
      }),
    });
    expect(dupUsernameRes.status).toBe(409);

    // 6. Invite registration succeeds (case-insensitive code) and creates isolated member account
    const registerRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: `  ${singleInvite.code.toLowerCase()}  `,
        username: "Alex_Music",
        displayName: "Alex",
        password: "alex-member-password",
        avatarColor: "emerald",
        deviceLabel: "Alex iPhone Air",
        includeToken: true,
      }),
    });
    expect(registerRes.status).toBe(201);
    expect(registerRes.headers.get("cache-control")).toBe("no-store");
    const registerBody = AuthSessionResponseSchema.parse(await registerRes.json());
    assertNoSecretLeakage(registerBody);
    expect(registerBody.actor.role).toBe("member");
    expect(registerBody.actor.username).toBe("alex_music");
    expect(registerBody.token).toBeDefined();
    expect(db.smartPlaylists.list(registerBody.actor.id).length).toBeGreaterThanOrEqual(4);
    expect(db.eq.listProfiles(registerBody.actor.id).length).toBeGreaterThanOrEqual(7);

    // 7. Used-up invite fails closed with 403
    const usedUpRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: singleInvite.code,
        username: "second_user",
        displayName: "Second",
        password: "second-password-123",
      }),
    });
    expect(usedUpRes.status).toBe(403);

    // 8. Revoked invite fails closed with 403
    const revokeRes = await app.request(`/api/admin/invites/${revocableInvite.inviteCode.id}`, {
      method: "DELETE",
      headers: adminBearer,
    });
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.headers.get("cache-control")).toBe("no-store");

    const revokedRegRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: revocableInvite.code,
        username: "revoked_user",
        displayName: "Revoked",
        password: "revoked-password-123",
      }),
    });
    expect(revokedRegRes.status).toBe(403);

    // 9. Expired invite fails closed with 403 after clock advances
    nowMs += 10 * 60 * 1000;
    const expiredRegRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: expiringInvite.code,
        username: "expired_user",
        displayName: "Expired",
        password: "expired-password-123",
      }),
    });
    expect(expiredRegRes.status).toBe(403);

    // 10. Unknown invite fails closed with 403
    const bogusRegRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: "HUM-ZZZZ-ZZZZ-ZZZZ",
        username: "bogus_user",
        displayName: "Bogus",
        password: "bogus-password-123",
      }),
    });
    expect(bogusRegRes.status).toBe(403);
  });

  it("authenticates API and streaming routes via both rolling HttpOnly cookie and Bearer token", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-auth-stream-");
    const audioBytes = Buffer.from("ID3-account-auth-streaming-payload-0123456789");
    await writeFile(path.join(musicDir, "track.mp3"), audioBytes);

    const root = db.libraryRoots.create({ name: "Music", path: musicDir, kind: "watched" });
    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "track.mp3",
      contentHash: "hash-auth-stream-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: audioBytes.length,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Stream Test",
        artist: "Auth Artist",
        album: "Auth Album",
        albumArtist: "Auth Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    let nowMs = Date.parse("2026-12-23T12:00:00.000Z");
    const { app } = createServerApp({ db, auth: { now: () => nowMs } });

    const setupRes = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gavin",
        password: "gavin-stream-password",
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupBody = AuthSessionResponseSchema.parse(await setupRes.json());
    // Default login/setup without includeToken must NOT return raw token in JSON
    expect(setupBody.token).toBeUndefined();
    const cookiePair = extractCookiePair(setupRes, SESSION_COOKIE_NAME);
    expect(cookiePair).not.toBeNull();

    // Bearer login (NativeClient)
    const bearerLoginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gavin",
        password: "gavin-stream-password",
        deviceLabel: "iPhone Air",
        includeToken: true,
      }),
    });
    expect(bearerLoginRes.status).toBe(200);
    const bearerBody = AuthSessionResponseSchema.parse(await bearerLoginRes.json());
    expect(bearerBody.token).toBeDefined();
    const bearerHeader = `Bearer ${bearerBody.token}`;

    // Unauthenticated stream request rejected with 401
    expect((await app.request(`/api/tracks/${track.id}/stream`)).status).toBe(401);

    // Cookie-authenticated API + byte-range streaming
    const cookieTrackRes = await app.request(`/api/tracks/${track.id}`, {
      headers: { Cookie: cookiePair ?? "" },
    });
    expect(cookieTrackRes.status).toBe(200);

    const cookieStreamRes = await app.request(`/api/tracks/${track.id}/stream`, {
      headers: { Cookie: cookiePair ?? "", Range: "bytes=0-9" },
    });
    expect(cookieStreamRes.status).toBe(206);
    expect(cookieStreamRes.headers.get("vary")).toContain("Cookie");
    expect(cookieStreamRes.headers.get("vary")).toContain("Authorization");
    expect(Buffer.from(await cookieStreamRes.arrayBuffer())).toEqual(audioBytes.subarray(0, 10));

    // Bearer-authenticated API + full + HEAD streaming
    const bearerMeRes = await app.request("/api/auth/me", {
      headers: { Authorization: bearerHeader },
    });
    expect(bearerMeRes.status).toBe(200);
    expect(AccountAuthStatusSchema.parse(await bearerMeRes.json()).state).toBe("authenticated");

    const bearerStreamRes = await app.request(`/api/tracks/${track.id}/stream`, {
      headers: { Authorization: bearerHeader },
    });
    expect(bearerStreamRes.status).toBe(200);
    expect(Buffer.from(await bearerStreamRes.arrayBuffer())).toEqual(audioBytes);

    const bearerHeadRes = await app.request(`/api/tracks/${track.id}/stream`, {
      method: "HEAD",
      headers: { Authorization: bearerHeader },
    });
    expect(bearerHeadRes.status).toBe(200);

    // Invalid explicit Authorization header fails closed even when valid cookie is present
    const badBearerWithCookieRes = await app.request(`/api/tracks/${track.id}`, {
      headers: { Authorization: "Bearer invalid-token", Cookie: cookiePair ?? "" },
    });
    expect(badBearerWithCookieRes.status).toBe(401);

    // Rolling cookie + throttled last_used_at: within 1h -> no Set-Cookie spam, no DB update
    const beforeLastUsed = db.accounts
      .listActiveSessionsForProfile(DEFAULT_PROFILE_ID)
      .find((s) => s.id === setupBody.session.id)?.lastUsedAt;
    nowMs += 15 * 60 * 1000;
    const withinThrottleRes = await app.request("/api/tracks", {
      headers: { Cookie: cookiePair ?? "" },
    });
    expect(withinThrottleRes.status).toBe(200);
    expect(extractCookiePair(withinThrottleRes, SESSION_COOKIE_NAME)).toBeNull();
    const midLastUsed = db.accounts
      .listActiveSessionsForProfile(DEFAULT_PROFILE_ID)
      .find((s) => s.id === setupBody.session.id)?.lastUsedAt;
    expect(midLastUsed).toBe(beforeLastUsed);

    // After >= 1 hour: rolling cookie is refreshed and last_used_at advances
    nowMs += 50 * 60 * 1000;
    const rolledRes = await app.request("/api/tracks", {
      headers: { Cookie: cookiePair ?? "" },
    });
    expect(rolledRes.status).toBe(200);
    const rolledSetCookie = getAllSetCookies(rolledRes).find((h) =>
      h.startsWith(`${SESSION_COOKIE_NAME}=`),
    );
    expect(rolledSetCookie).toContain(`Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`);
    expect(rolledSetCookie).toContain("HttpOnly");
    const afterLastUsed = db.accounts
      .listActiveSessionsForProfile(DEFAULT_PROFILE_ID)
      .find((s) => s.id === setupBody.session.id)?.lastUsedAt;
    expect(afterLastUsed).toBe(new Date(nowMs).toISOString());
  });

  it("enforces fail-closed RBAC (403) across all admin routes and blocks member impersonation spoofing", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-rbac-");
    await writeFile(path.join(musicDir, "song.mp3"), Buffer.from("ID3-rbac-audio-data"));
    const root = db.libraryRoots.create({ name: "Music", path: musicDir, kind: "watched" });
    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "song.mp3",
      contentHash: "hash-rbac-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 19,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "RBAC Track",
        artist: "RBAC Artist",
        album: "RBAC Album",
        albumArtist: "RBAC Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["pop"],
      },
    });

    const { app } = createServerApp({ db });
    const setupRes = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gavin",
        password: "admin-rbac-password",
        includeToken: true,
      }),
    });
    const adminSession = AuthSessionResponseSchema.parse(await setupRes.json());
    const adminBearer = { Authorization: `Bearer ${adminSession.token}` };

    const inviteRes = await app.request("/api/admin/invites", {
      method: "POST",
      headers: { ...adminBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Member Invite", maxUses: 1 }),
    });
    const { code } = CreateInviteCodeResponseSchema.parse(await inviteRes.json());

    const regRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: code,
        username: "member_one",
        displayName: "Member One",
        password: "member-rbac-password",
        includeToken: true,
      }),
    });
    const memberSession = AuthSessionResponseSchema.parse(await regRes.json());
    const memberBearer = { Authorization: `Bearer ${memberSession.token}` };
    const memberCookie = extractCookiePair(regRes, SESSION_COOKIE_NAME) ?? "";

    // Every admin/system route must return 403 FORBIDDEN for a member
    const forbiddenChecks: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: "/api/admin/accounts" },
      { method: "POST", path: "/api/admin/invites", body: {} },
      { method: "GET", path: "/api/admin/invites" },
      { method: "DELETE", path: "/api/admin/invites/any-id" },
      {
        method: "POST",
        path: `/api/admin/accounts/${DEFAULT_PROFILE_ID}/reset-password`,
        body: { newPassword: "new-password-123" },
      },
      { method: "POST", path: `/api/admin/accounts/${DEFAULT_PROFILE_ID}/disable` },
      { method: "POST", path: `/api/admin/accounts/${DEFAULT_PROFILE_ID}/enable` },
      { method: "POST", path: `/api/admin/accounts/${DEFAULT_PROFILE_ID}/revoke-sessions` },
      { method: "DELETE", path: `/api/admin/accounts/${DEFAULT_PROFILE_ID}` },
      { method: "POST", path: "/api/admin/impersonate", body: { profileId: DEFAULT_PROFILE_ID } },
      { method: "POST", path: "/api/admin/impersonate/stop" },
      { method: "GET", path: "/api/profiles" },
      { method: "POST", path: "/api/profiles", body: { name: "Sneaky" } },
      { method: "PATCH", path: `/api/profiles/${DEFAULT_PROFILE_ID}`, body: { name: "Hijacked" } },
      { method: "DELETE", path: `/api/profiles/${DEFAULT_PROFILE_ID}` },
      { method: "POST", path: `/api/profiles/${DEFAULT_PROFILE_ID}/select`, body: {} },
      { method: "GET", path: "/api/library-roots" },
      {
        method: "POST",
        path: "/api/library-roots",
        body: { name: "Bad", path: "/tmp", kind: "watched" },
      },
      { method: "DELETE", path: `/api/library-roots/${root.id}` },
      { method: "GET", path: "/api/scans" },
      { method: "POST", path: "/api/scans", body: {} },
      { method: "POST", path: "/api/uploads" },
      { method: "GET", path: "/api/metadata-cleanup/plan" },
      { method: "POST", path: "/api/metadata-cleanup/apply", body: {} },
      { method: "GET", path: "/api/metadata-cleanup/history" },
      { method: "POST", path: "/api/metadata-cleanup/undo/batch-1" },
      { method: "POST", path: "/api/metadata/enrich", body: {} },
      { method: "GET", path: "/api/metadata/enrich/status" },
      { method: "GET", path: "/api/family-mode/review" },
      { method: "POST", path: "/api/family-mode/scan-lyrics" },
      {
        method: "PUT",
        path: `/api/tracks/${track.id}/content-rating`,
        body: { contentRating: "clean" },
      },
      {
        method: "PUT",
        path: `/api/tracks/${track.id}/clean-variant`,
        body: { kind: "linked_track", linkedTrackId: track.id },
      },
      { method: "DELETE", path: `/api/tracks/${track.id}/clean-variant` },
      { method: "GET", path: `/api/tracks/${track.id}/clean-releases` },
      { method: "PATCH", path: `/api/tracks/${track.id}/metadata`, body: { title: "Tampered" } },
      { method: "GET", path: `/api/tracks/${track.id}/lyrics/candidates` },
      { method: "PUT", path: `/api/tracks/${track.id}/lyrics`, body: { plainLyrics: "Tampered" } },
      {
        method: "PATCH",
        path: `/api/tracks/${track.id}/lyrics/offset`,
        body: { syncOffsetMs: 250 },
      },
      { method: "POST", path: "/api/admin/artist-media/enrich", body: {} },
      {
        method: "PATCH",
        path: "/api/admin/artists/RBAC%20Artist/media",
        body: { bio: "Tampered" },
      },
      { method: "GET", path: "/api/admin/transcode-cache/status" },
      { method: "POST", path: "/api/admin/transcode-cache/prewarm", body: {} },
      { method: "POST", path: "/api/admin/transcode-cache/cancel" },
      { method: "POST", path: `/api/tracks/${track.id}/tags`, body: { name: "gym" } },
      { method: "DELETE", path: `/api/tracks/${track.id}/tags/gym` },
      { method: "POST", path: "/api/tags", body: { name: "custom" } },
      { method: "DELETE", path: "/api/tags/tag-1" },
      { method: "GET", path: "/api/vibes/auto-tag/status" },
      { method: "POST", path: "/api/vibes/auto-tag", body: {} },
      { method: "POST", path: `/api/tracks/${track.id}/audio-analysis`, body: {} },
      { method: "POST", path: "/api/eq/analyze-library" },
      { method: "GET", path: "/api/eq/analyze-library/status" },
      { method: "GET", path: "/api/audio-features/status" },
      { method: "POST", path: "/api/audio-features/estimate-missing", body: {} },
    ];

    for (const check of forbiddenChecks) {
      const res = await app.request(check.path, {
        method: check.method,
        headers: {
          ...memberBearer,
          ...(check.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(check.body !== undefined ? { body: JSON.stringify(check.body) } : {}),
      });
      expect(res.status, `Expected 403 for member on ${check.method} ${check.path}`).toBe(403);
      if (check.path.startsWith("/api/admin") || check.path.startsWith("/api/profiles")) {
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
    }

    // Member cannot spoof X-Hum-Impersonate-Profile header on any route
    for (const targetPath of [
      "/api/auth/me",
      "/api/playlists",
      "/api/settings",
      `/api/tracks/${track.id}/stream`,
    ]) {
      const spoofRes = await app.request(targetPath, {
        headers: {
          ...memberBearer,
          [IMPERSONATE_HEADER_NAME]: DEFAULT_PROFILE_ID,
        },
      });
      expect(spoofRes.status, `Expected 403 for spoofed header on ${targetPath}`).toBe(403);
    }

    // Member with forged/stale impersonation cookie has it cleared and stays isolated
    const memberWithForgedCookie = await app.request("/api/auth/me", {
      headers: {
        Cookie: `${memberCookie}; ${IMPERSONATE_COOKIE_NAME}=v1.ZGVmYXVsdA.ZGVmYXVsdA.forged`,
      },
    });
    expect(memberWithForgedCookie.status).toBe(200);
    const meAfterForged = AccountAuthStatusSchema.parse(await memberWithForgedCookie.json());
    expect(meAfterForged.state).toBe("authenticated");
    if (meAfterForged.state === "authenticated") {
      expect(meAfterForged.actor.id).toBe(memberSession.actor.id);
      expect(meAfterForged.effectiveProfile.id).toBe(memberSession.actor.id);
      expect(meAfterForged.isImpersonating).toBe(false);
    }

    // Member can still use all personal playback & taste endpoints
    expect((await app.request("/api/tracks", { headers: memberBearer })).status).toBe(200);
    expect(
      (await app.request(`/api/tracks/${track.id}/stream`, { headers: memberBearer })).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/tracks/${track.id}/preference`, {
          method: "PUT",
          headers: { ...memberBearer, "Content-Type": "application/json" },
          body: JSON.stringify({ preference: "liked" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/playlists", {
          method: "POST",
          headers: { ...memberBearer, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Member Personal Mix" }),
        })
      ).status,
    ).toBe(201);
    expect((await app.request("/api/settings", { headers: memberBearer })).status).toBe(200);
    expect((await app.request("/api/family-mode/status", { headers: memberBearer })).status).toBe(
      200,
    );
    expect((await app.request("/api/tags", { headers: memberBearer })).status).toBe(200);
  });

  it("supports admin impersonation via cookie and X-Hum-Impersonate-Profile header without losing admin privileges", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-impersonate-");
    await writeFile(path.join(musicDir, "explicit.mp3"), Buffer.from("ID3-explicit-bytes"));
    const root = db.libraryRoots.create({ name: "Music", path: musicDir, kind: "watched" });
    const explicitTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "explicit.mp3",
      contentHash: "hash-imp-explicit",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 18,
      mtimeMs: 1_700_000_000_000,
      contentRating: "explicit",
      metadata: {
        title: "Explicit Cut",
        artist: "Artist X",
        album: "Album X",
        albumArtist: "Artist X",
        trackNumber: 1,
        year: 2026,
        genres: ["hip-hop"],
      },
    });

    const { app } = createServerApp({ db });
    const setupRes = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gavin",
        password: "admin-imp-password",
        includeToken: true,
      }),
    });
    const adminSession = AuthSessionResponseSchema.parse(await setupRes.json());
    const adminCookie = extractCookiePair(setupRes, SESSION_COOKIE_NAME) ?? "";
    const adminBearer = { Authorization: `Bearer ${adminSession.token}` };

    const inviteRes = await app.request("/api/admin/invites", {
      method: "POST",
      headers: { ...adminBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Member", maxUses: 1 }),
    });
    const { code } = CreateInviteCodeResponseSchema.parse(await inviteRes.json());

    const regRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: code,
        username: "jordan",
        displayName: "Jordan",
        password: "jordan-password-123",
        includeToken: true,
      }),
    });
    const memberSession = AuthSessionResponseSchema.parse(await regRes.json());
    const memberId = memberSession.actor.id;
    const memberBearer = { Authorization: `Bearer ${memberSession.token}` };

    // Member creates a playlist and enables FamilyMode
    await app.request("/api/playlists", {
      method: "POST",
      headers: { ...memberBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Jordan Favorites" }),
    });
    await app.request("/api/settings", {
      method: "PATCH",
      headers: { ...memberBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ familyMode: true }),
    });

    // 1. Admin starts cookie-based impersonation
    const impStartRes = await app.request("/api/admin/impersonate", {
      method: "POST",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ profileId: memberId }),
    });
    expect(impStartRes.status).toBe(200);
    expect(impStartRes.headers.get("cache-control")).toBe("no-store");
    const impStartBody = AccountAuthStatusSchema.parse(await impStartRes.json());
    expect(impStartBody.state).toBe("authenticated");
    if (impStartBody.state === "authenticated") {
      expect(impStartBody.actor.id).toBe(DEFAULT_PROFILE_ID);
      expect(impStartBody.effectiveProfile.id).toBe(memberId);
      expect(impStartBody.isImpersonating).toBe(true);
    }
    const impCookie = extractCookiePair(impStartRes, IMPERSONATE_COOKIE_NAME);
    expect(impCookie).not.toBeNull();
    const combinedCookie = `${adminCookie}; ${impCookie}`;

    // 2. While impersonating Jordan, admin sees Jordan's playlists, edits Jordan's likes, and gets Jordan's FamilyMode
    const meImpRes = await app.request("/api/auth/me", { headers: { Cookie: combinedCookie } });
    const meImp = AccountAuthStatusSchema.parse(await meImpRes.json());
    expect(meImp.state === "authenticated" && meImp.isImpersonating).toBe(true);

    const impPlaylists = (await (
      await app.request("/api/playlists", { headers: { Cookie: combinedCookie } })
    ).json()) as { items: Array<{ name: string }> };
    expect(impPlaylists.items.map((p) => p.name)).toEqual(["Jordan Favorites"]);

    // Admin adds a liked track while impersonating Jordan -> stored on Jordan, not Gavin
    await app.request(`/api/tracks/${explicitTrack.id}/preference`, {
      method: "PUT",
      headers: { Cookie: combinedCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ preference: "liked" }),
    });
    expect(db.tracks.getById(explicitTrack.id, memberId)?.preference).toBe("liked");
    expect(db.tracks.getById(explicitTrack.id, DEFAULT_PROFILE_ID)?.preference).toBe("neutral");

    // Stream obeys Jordan's FamilyMode ON (403 on un-cleaned explicit track)
    expect(
      (
        await app.request(`/api/tracks/${explicitTrack.id}/stream`, {
          headers: { Cookie: combinedCookie },
        })
      ).status,
    ).toBe(403);

    // 3. While impersonating a member, admin STILL passes requireAdmin (actor.role === 'admin')
    const accountsWhileImp = await app.request("/api/admin/accounts", {
      headers: { Cookie: combinedCookie },
    });
    expect(accountsWhileImp.status).toBe(200);

    // 4. Stop impersonation cleanly returns to admin
    const stopRes = await app.request("/api/admin/impersonate/stop", {
      method: "POST",
      headers: { Cookie: combinedCookie },
    });
    expect(stopRes.status).toBe(200);
    expect(stopRes.headers.get("cache-control")).toBe("no-store");
    const stopBody = AccountAuthStatusSchema.parse(await stopRes.json());
    expect(stopBody.state === "authenticated" && !stopBody.isImpersonating).toBe(true);
    const clearedImp = getAllSetCookies(stopRes).find((h) =>
      h.startsWith(`${IMPERSONATE_COOKIE_NAME}=`),
    );
    expect(clearedImp).toContain("Max-Age=0");

    // Admin's own FamilyMode is still OFF (explicit track streams 200)
    expect(
      (
        await app.request(`/api/tracks/${explicitTrack.id}/stream`, {
          headers: { Cookie: adminCookie },
        })
      ).status,
    ).toBe(200);

    // 5. Header-based impersonation (X-Hum-Impersonate-Profile) works for admin Bearer sessions and fails closed on missing target
    const headerImpPlaylists = (await (
      await app.request("/api/playlists", {
        headers: { ...adminBearer, [IMPERSONATE_HEADER_NAME]: memberId },
      })
    ).json()) as { items: Array<{ name: string }> };
    expect(headerImpPlaylists.items.map((p) => p.name)).toEqual(["Jordan Favorites"]);

    const missingHeaderImp = await app.request("/api/playlists", {
      headers: { ...adminBearer, [IMPERSONATE_HEADER_NAME]: "nonexistent-profile" },
    });
    expect(missingHeaderImp.status).toBe(404);
  });

  it("revokes tokens immediately on logout, change-password, admin reset-password, revoke-sessions, disable, and delete", async () => {
    const db = openTestDb();
    const { app } = createServerApp({ db });

    const setupRes = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gavin",
        password: "admin-initial-password",
        includeToken: true,
      }),
    });
    const adminSession = AuthSessionResponseSchema.parse(await setupRes.json());
    const adminBearer = { Authorization: `Bearer ${adminSession.token}` };

    const inviteRes = await app.request("/api/admin/invites", {
      method: "POST",
      headers: { ...adminBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Sam", maxUses: 1 }),
    });
    const { code } = CreateInviteCodeResponseSchema.parse(await inviteRes.json());

    const regRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: code,
        username: "sam",
        displayName: "Sam",
        password: "sam-password-1",
        deviceLabel: "Sam Phone",
        includeToken: true,
      }),
    });
    const samSession1 = AuthSessionResponseSchema.parse(await regRes.json());
    const samId = samSession1.actor.id;

    // Second login for Sam (different device)
    const samLogin2Res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "sam",
        password: "sam-password-1",
        deviceLabel: "Sam Laptop",
        includeToken: true,
      }),
    });
    const samSession2 = AuthSessionResponseSchema.parse(await samLogin2Res.json());

    // Admin account list shows activeSessionCount === 2 and zero hashes
    const accountsRes = await app.request("/api/admin/accounts", { headers: adminBearer });
    expect(accountsRes.status).toBe(200);
    expect(accountsRes.headers.get("cache-control")).toBe("no-store");
    const accountsJson = (await accountsRes.json()) as { items: unknown[] };
    assertNoSecretLeakage(accountsJson);
    const parsedAccounts = accountsJson.items.map((item) => AdminAccountSummarySchema.parse(item));
    expect(parsedAccounts.find((a) => a.id === samId)?.activeSessionCount).toBe(2);

    // 1. Wrong currentPassword on change-password fails with 401
    expect(
      (
        await app.request("/api/auth/change-password", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${samSession1.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            currentPassword: "wrong-current-password",
            newPassword: "sam-password-2",
          }),
        })
      ).status,
    ).toBe(401);

    // 2. Valid change-password keeps current session alive and immediately revokes other sessions
    const changePwRes = await app.request("/api/auth/change-password", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${samSession1.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        currentPassword: "sam-password-1",
        newPassword: "sam-password-2",
      }),
    });
    expect(changePwRes.status).toBe(200);
    expect(changePwRes.headers.get("cache-control")).toBe("no-store");

    expect(
      (
        await app.request("/api/tracks", {
          headers: { Authorization: `Bearer ${samSession1.token}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/tracks", {
          headers: { Authorization: `Bearer ${samSession2.token}` },
        })
      ).status,
    ).toBe(401);

    // 3. Logout immediately invalidates current Bearer token
    const logoutRes = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${samSession1.token}` },
    });
    expect(logoutRes.status).toBe(200);
    expect(
      (
        await app.request("/api/tracks", {
          headers: { Authorization: `Bearer ${samSession1.token}` },
        })
      ).status,
    ).toBe(401);

    // 4. Sign back in with new password, then admin revokes sessions -> 401
    const samLogin3 = AuthSessionResponseSchema.parse(
      await (
        await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: "sam",
            password: "sam-password-2",
            includeToken: true,
          }),
        })
      ).json(),
    );
    const revokeSessionsRes = await app.request(`/api/admin/accounts/${samId}/revoke-sessions`, {
      method: "POST",
      headers: adminBearer,
    });
    expect(revokeSessionsRes.status).toBe(200);
    expect(((await revokeSessionsRes.json()) as { revokedCount: number }).revokedCount).toBe(1);
    expect(
      (
        await app.request("/api/tracks", {
          headers: { Authorization: `Bearer ${samLogin3.token}` },
        })
      ).status,
    ).toBe(401);

    // 5. Admin reset-password invalidates sessions and updates password
    const samLogin4 = AuthSessionResponseSchema.parse(
      await (
        await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: "sam",
            password: "sam-password-2",
            includeToken: true,
          }),
        })
      ).json(),
    );
    const resetPwRes = await app.request(`/api/admin/accounts/${samId}/reset-password`, {
      method: "POST",
      headers: { ...adminBearer, "Content-Type": "application/json" },
      body: JSON.stringify({ newPassword: "sam-password-3" }),
    });
    expect(resetPwRes.status).toBe(200);
    expect(
      (
        await app.request("/api/tracks", {
          headers: { Authorization: `Bearer ${samLogin4.token}` },
        })
      ).status,
    ).toBe(401);

    // 6. Disable blocks active sessions AND new logins; enable restores login
    const samLogin5 = AuthSessionResponseSchema.parse(
      await (
        await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: "sam",
            password: "sam-password-3",
            includeToken: true,
          }),
        })
      ).json(),
    );
    const disableRes = await app.request(`/api/admin/accounts/${samId}/disable`, {
      method: "POST",
      headers: adminBearer,
    });
    expect(disableRes.status).toBe(200);
    expect(
      (
        await app.request("/api/tracks", {
          headers: { Authorization: `Bearer ${samLogin5.token}` },
        })
      ).status,
    ).toBe(401);

    const disabledLoginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "sam", password: "sam-password-3" }),
    });
    expect(disabledLoginRes.status).toBe(403);

    const enableRes = await app.request(`/api/admin/accounts/${samId}/enable`, {
      method: "POST",
      headers: adminBearer,
    });
    expect(enableRes.status).toBe(200);
    expect(
      (
        await app.request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "sam", password: "sam-password-3" }),
        })
      ).status,
    ).toBe(200);

    // 7. Admin cannot disable or delete self (409), can delete member (204)
    expect(
      (
        await app.request(`/api/admin/accounts/${DEFAULT_PROFILE_ID}/disable`, {
          method: "POST",
          headers: adminBearer,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await app.request(`/api/admin/accounts/${DEFAULT_PROFILE_ID}`, {
          method: "DELETE",
          headers: adminBearer,
        })
      ).status,
    ).toBe(409);

    const deleteMemberRes = await app.request(`/api/admin/accounts/${samId}`, {
      method: "DELETE",
      headers: adminBearer,
    });
    expect(deleteMemberRes.status).toBe(204);
    expect(deleteMemberRes.headers.get("cache-control")).toBe("no-store");
    expect(db.profiles.getById(samId)).toBeNull();
  });

  it("applies sliding-window rate limits (429 + Retry-After + no-store) to login, register, and setup-admin", async () => {
    const db = openTestDb();
    let nowMs = Date.parse("2026-12-23T12:00:00.000Z");
    const { app } = createServerApp({
      db,
      auth: {
        now: () => nowMs,
        loginMaxAttempts: 3,
        registerMaxAttempts: 3,
        setupAdminMaxAttempts: 3,
        rateLimitWindowMs: 60_000,
      },
    });

    // 1. Setup-admin rate limit (3 invalid attempts -> 4th returns 429 + Retry-After)
    for (let i = 0; i < 3; i += 1) {
      const badSetup = await app.request("/api/auth/setup-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "gavin", password: "short" }),
      });
      expect(badSetup.status).toBe(400);
    }
    const throttledSetup = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "gavin", password: "valid-admin-password" }),
    });
    expect(throttledSetup.status).toBe(429);
    expect(Number(throttledSetup.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(throttledSetup.headers.get("cache-control")).toBe("no-store");

    // Advance past window -> setup-admin succeeds
    nowMs += 61_000;
    const okSetup = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "gavin", password: "valid-admin-password" }),
    });
    expect(okSetup.status).toBe(201);

    // 2. Login rate limit (3 failed attempts -> 4th returns 429 even with correct password)
    for (let i = 0; i < 3; i += 1) {
      const badLogin = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "gavin", password: "wrong-password" }),
      });
      expect(badLogin.status).toBe(401);
    }
    const throttledLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "gavin", password: "valid-admin-password" }),
    });
    expect(throttledLogin.status).toBe(429);
    expect(Number(throttledLogin.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(throttledLogin.headers.get("cache-control")).toBe("no-store");

    nowMs += 61_000;
    const okLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "gavin", password: "valid-admin-password" }),
    });
    expect(okLogin.status).toBe(200);

    // 3. Register rate limit (3 failed invite attempts -> 4th returns 429 + Retry-After)
    for (let i = 0; i < 3; i += 1) {
      const badReg = await app.request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inviteCode: "HUM-XXXX-XXXX-XXXX",
          username: `user_${i}`,
          displayName: `User ${i}`,
          password: "member-password-123",
        }),
      });
      expect(badReg.status).toBe(403);
    }
    const throttledReg = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: "HUM-YYYY-YYYY-YYYY",
        username: "user_4",
        displayName: "User 4",
        password: "member-password-123",
      }),
    });
    expect(throttledReg.status).toBe(429);
    expect(Number(throttledReg.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(throttledReg.headers.get("cache-control")).toBe("no-store");
  });

  it("binds impersonation cookies to AccountSession.id, clears impersonation on disable/revocation, revokes dual-transport logout, and blocks spoofed X-Forwarded-For login spraying", async () => {
    const db = openTestDb();
    const nowMs = Date.parse("2026-12-23T12:00:00.000Z");
    const { app } = createServerApp({
      db,
      auth: {
        now: () => nowMs,
        loginMaxAttempts: 2,
        loginGlobalMaxAttempts: 5,
        rateLimitWindowMs: 60_000,
      },
    });

    // 1. Setup admin (session A via cookie) and create second admin session (session B via cookie)
    const setupRes = await app.request("/api/auth/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gavin",
        password: "admin-hardening-password",
        includeToken: true,
      }),
    });
    expect(setupRes.status).toBe(201);
    const adminSessionA = AuthSessionResponseSchema.parse(await setupRes.json());
    const adminCookieA = extractCookiePair(setupRes, SESSION_COOKIE_NAME) ?? "";

    const loginBRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "gavin",
        password: "admin-hardening-password",
        deviceLabel: "Second Browser",
        includeToken: true,
      }),
    });
    expect(loginBRes.status).toBe(200);
    const adminSessionB = AuthSessionResponseSchema.parse(await loginBRes.json());
    const adminCookieB = extractCookiePair(loginBRes, SESSION_COOKIE_NAME) ?? "";

    // Create member Alice
    const inviteRes = await app.request("/api/admin/invites", {
      method: "POST",
      headers: { Cookie: adminCookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "Alice", maxUses: 1 }),
    });
    const { code } = CreateInviteCodeResponseSchema.parse(await inviteRes.json());
    const regRes = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inviteCode: code,
        username: "alice",
        displayName: "Alice",
        password: "alice-password-123",
      }),
    });
    const aliceSession = AuthSessionResponseSchema.parse(await regRes.json());
    const aliceId = aliceSession.actor.id;

    // 2. Mint impersonation cookie under Session A
    const impStartRes = await app.request("/api/admin/impersonate", {
      method: "POST",
      headers: { Cookie: adminCookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ profileId: aliceId }),
    });
    expect(impStartRes.status).toBe(200);
    const impCookieFromA = extractCookiePair(impStartRes, IMPERSONATE_COOKIE_NAME);
    expect(impCookieFromA).not.toBeNull();

    // Replaying Session A's impersonation cookie on Session B MUST fail closed and clear cookie
    const replayOnBRes = await app.request("/api/auth/me", {
      headers: { Cookie: `${adminCookieB}; ${impCookieFromA}` },
    });
    expect(replayOnBRes.status).toBe(200);
    const replayBody = AccountAuthStatusSchema.parse(await replayOnBRes.json());
    expect(replayBody.state).toBe("authenticated");
    if (replayBody.state === "authenticated") {
      expect(replayBody.isImpersonating).toBe(false);
      expect(replayBody.effectiveProfile.id).toBe(DEFAULT_PROFILE_ID);
    }
    const clearedOnReplay = getAllSetCookies(replayOnBRes).find((h) =>
      h.startsWith(`${IMPERSONATE_COOKIE_NAME}=`),
    );
    expect(clearedOnReplay).toContain("Max-Age=0");

    // 3. Disabling currently impersonated account clears impersonation cookie and blocks re-impersonation (409)
    const disableWhileImpRes = await app.request(`/api/admin/accounts/${aliceId}/disable`, {
      method: "POST",
      headers: { Cookie: `${adminCookieA}; ${impCookieFromA}` },
    });
    expect(disableWhileImpRes.status).toBe(200);
    const clearedOnDisable = getAllSetCookies(disableWhileImpRes).find((h) =>
      h.startsWith(`${IMPERSONATE_COOKIE_NAME}=`),
    );
    expect(clearedOnDisable).toContain("Max-Age=0");

    // Stale impersonation cookie targeting now-disabled Alice fails closed
    const staleAfterDisableRes = await app.request("/api/auth/me", {
      headers: { Cookie: `${adminCookieA}; ${impCookieFromA}` },
    });
    const staleAfterDisable = AccountAuthStatusSchema.parse(await staleAfterDisableRes.json());
    expect(staleAfterDisable.state === "authenticated" && staleAfterDisable.isImpersonating).toBe(
      false,
    );

    // Explicit POST /api/admin/impersonate and X-Hum-Impersonate-Profile targeting disabled account return 409
    expect(
      (
        await app.request("/api/admin/impersonate", {
          method: "POST",
          headers: { Cookie: adminCookieA, "Content-Type": "application/json" },
          body: JSON.stringify({ profileId: aliceId }),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await app.request("/api/playlists", {
          headers: {
            Authorization: `Bearer ${adminSessionA.token}`,
            [IMPERSONATE_HEADER_NAME]: aliceId,
          },
        })
      ).status,
    ).toBe(409);

    // 4. Dual-transport logout (Bearer B + Cookie A) revokes BOTH sessions in SQLite
    const dualLogoutRes = await app.request("/api/auth/logout", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminSessionB.token}`,
        Cookie: adminCookieA,
      },
    });
    expect(dualLogoutRes.status).toBe(200);
    expect(
      (
        await app.request("/api/tracks", {
          headers: { Authorization: `Bearer ${adminSessionB.token}` },
        })
      ).status,
    ).toBe(401);
    expect((await app.request("/api/tracks", { headers: { Cookie: adminCookieA } })).status).toBe(
      401,
    );

    // 5. Rotating X-Forwarded-For + random unknown usernames still hits global login limiter (429)
    for (let i = 0; i < 5; i += 1) {
      const sprayRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ username: `unknown_user_${i}`, password: "wrong-password-123" }),
      });
      expect(sprayRes.status).toBe(401);
    }
    const globalThrottled = await app.request("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.99",
      },
      body: JSON.stringify({ username: "gavin", password: "admin-hardening-password" }),
    });
    expect(globalThrottled.status).toBe(429);
    expect(Number(globalThrottled.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(globalThrottled.headers.get("cache-control")).toBe("no-store");

    // 6. Verify all non-public /api/* surfaces reject unauthenticated callers with 401
    for (const protectedPath of [
      "/api/tracks",
      "/api/albums",
      "/api/artists",
      "/api/genres",
      "/api/search?q=test",
      "/api/home",
      "/api/playlists",
      "/api/smart-playlists",
      "/api/settings",
      "/api/tags",
      "/api/eq/profiles",
      "/api/stats/recap",
      "/api/feedback-notes",
      "/api/family-mode/status",
      "/api/admin/accounts",
      "/api/profiles",
    ]) {
      expect(
        (await app.request(protectedPath)).status,
        `Expected 401 unauthenticated for ${protectedPath}`,
      ).toBe(401);
    }

    // 7. Sliding-window rate limiter bounds tracked keys so spoofed key floods cannot grow memory unboundedly
    let limiterNowMs = 1_000_000;
    const boundedLimiter = createSlidingWindowRateLimiter({
      maxAttempts: 2,
      windowMs: 10_000,
      now: () => limiterNowMs,
      maxKeys: 3,
    });
    boundedLimiter.record("key-1");
    boundedLimiter.record("key-1");
    expect(boundedLimiter.check("key-1").allowed).toBe(false);
    boundedLimiter.record("key-2");
    boundedLimiter.record("key-3");
    // Adding key-4 evicts oldest key ("key-1") once maxKeys is reached
    boundedLimiter.record("key-4");
    expect(boundedLimiter.check("key-1").allowed).toBe(true);
    // Advancing past window sweeps expired keys cleanly
    limiterNowMs += 20_000;
    expect(boundedLimiter.check("key-4").allowed).toBe(true);
  });
});
