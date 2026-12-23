import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { DEFAULT_PROFILE_ID } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { PROFILE_COOKIE_NAME, createServerApp, hashProfilePin, verifyProfilePin } from "./index.js";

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

function extractCookiePair(response: Response, cookieName: string): string | null {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  const rawList =
    typeof getSetCookie === "function"
      ? getSetCookie.call(response.headers)
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie") ?? ""]
        : [];
  for (const entry of rawList) {
    const pair = entry.split(";")[0]?.trim() ?? "";
    if (pair.startsWith(`${cookieName}=`)) {
      return pair;
    }
  }
  return null;
}

function getAllSetCookieHeaders(response: Response): string[] {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  if (typeof getSetCookie === "function") {
    return getSetCookie.call(response.headers);
  }
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

function assertNoPinHashLeaked(payload: unknown): void {
  const serialized = JSON.stringify(payload);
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

describe("Profile PIN crypto helpers", () => {
  it("hashes 4-digit PINs with unique random salts and verifies in constant time", () => {
    const hashA = hashProfilePin("1234");
    const hashB = hashProfilePin("1234");
    expect(hashA).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashB);

    expect(verifyProfilePin("1234", hashA)).toBe(true);
    expect(verifyProfilePin("1234", hashB)).toBe(true);
    expect(verifyProfilePin("0000", hashA)).toBe(false);
    expect(verifyProfilePin("123", hashA)).toBe(false);
    expect(verifyProfilePin("1234", "plaintext")).toBe(false);
    expect(verifyProfilePin("1234", "scrypt$16$8$1$abcd$ef01")).toBe(false);
  });
});

describe("Profile session API, PIN security & HTTP route isolation", () => {
  it("enforces PIN validation, constant-time verification, cookie flags, forged/stale fallback, and zero pin_hash exposure", async () => {
    const db = openTestDb();
    const { app } = createServerApp({ db });

    // 1. Default listing starts with Gavin and never exposes pin_hash
    const listInitialRes = await app.request("/api/profiles");
    expect(listInitialRes.status).toBe(200);
    const listInitial = (await listInitialRes.json()) as {
      items: Array<{ id: string; name: string; hasPin: boolean; isDefault: boolean }>;
      activeProfileId: string;
    };
    assertNoPinHashLeaked(listInitial);
    expect(listInitial.activeProfileId).toBe(DEFAULT_PROFILE_ID);
    expect(listInitial.items).toHaveLength(1);
    expect(listInitial.items[0]?.hasPin).toBe(false);

    // 2. Malformed PIN on create is rejected with 400
    const badCreateRes = await app.request("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Brother", avatarColor: "emerald", pin: "12a" }),
    });
    expect(badCreateRes.status).toBe(400);

    // 3. Create PIN-protected profile
    const createRes = await app.request("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Brother", avatarColor: "emerald", pin: "4829" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      profile: { id: string; name: string; avatarColor: string; hasPin: boolean };
    };
    assertNoPinHashLeaked(created);
    expect(created.profile.hasPin).toBe(true);
    expect(created.profile.avatarColor).toBe("emerald");

    const brotherId = created.profile.id;

    // 4. Selecting PIN-protected profile with malformed PIN -> 400
    const malformedSelectRes = await app.request(`/api/profiles/${brotherId}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "48" }),
    });
    expect(malformedSelectRes.status).toBe(400);
    expect(extractCookiePair(malformedSelectRes, PROFILE_COOKIE_NAME)).toBeNull();

    // 5. Selecting PIN-protected profile with missing or wrong PIN -> 401 and no cookie issued
    const missingPinRes = await app.request(`/api/profiles/${brotherId}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(missingPinRes.status).toBe(401);
    expect(extractCookiePair(missingPinRes, PROFILE_COOKIE_NAME)).toBeNull();

    const wrongPinRes = await app.request(`/api/profiles/${brotherId}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "0000" }),
    });
    expect(wrongPinRes.status).toBe(401);
    expect(extractCookiePair(wrongPinRes, PROFILE_COOKIE_NAME)).toBeNull();

    // 6. Forged unsigned cookie attempting to bypass PIN falls back safely to default profile
    const forgedRes = await app.request("/api/profiles", {
      headers: { Cookie: `${PROFILE_COOKIE_NAME}=${brotherId}` },
    });
    expect(forgedRes.status).toBe(200);
    const forgedBody = (await forgedRes.json()) as { activeProfileId: string };
    expect(forgedBody.activeProfileId).toBe(DEFAULT_PROFILE_ID);

    // 7. Correct PIN issues HttpOnly, SameSite=Lax, Secure (on HTTPS) cookie
    const selectHttpsRes = await app.request(`/api/profiles/${brotherId}/select`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ pin: "4829" }),
    });
    expect(selectHttpsRes.status).toBe(200);
    const selectBody = (await selectHttpsRes.json()) as {
      profile: { id: string; hasPin: boolean };
      activeProfileId: string;
    };
    assertNoPinHashLeaked(selectBody);
    expect(selectBody.activeProfileId).toBe(brotherId);

    const setCookies = getAllSetCookieHeaders(selectHttpsRes);
    const profileSetCookie = setCookies.find((header) =>
      header.startsWith(`${PROFILE_COOKIE_NAME}=`),
    );
    expect(profileSetCookie).toBeDefined();
    expect(profileSetCookie).toMatch(/HttpOnly/i);
    expect(profileSetCookie).toMatch(/SameSite=Lax/i);
    expect(profileSetCookie).toMatch(/Secure/i);
    expect(profileSetCookie).toMatch(/Path=\//i);

    const brotherCookie = extractCookiePair(selectHttpsRes, PROFILE_COOKIE_NAME);
    expect(brotherCookie).not.toBeNull();

    // 8. Signed cookie persists across simulated server restart against the same DB
    const restarted = createServerApp({ db });
    const afterRestartRes = await restarted.app.request("/api/profiles", {
      headers: { Cookie: brotherCookie ?? "" },
    });
    expect(afterRestartRes.status).toBe(200);
    const afterRestartBody = (await afterRestartRes.json()) as { activeProfileId: string };
    expect(afterRestartBody.activeProfileId).toBe(brotherId);

    // 9. PIN authorization on PATCH / DELETE + cookie revocation on PIN rotation
    // 9a. Unauthenticated cross-profile PATCH and DELETE on PIN-protected Brother are rejected (401)
    const unauthPatchRes = await app.request(`/api/profiles/${brotherId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hijacked", pin: null }),
    });
    expect(unauthPatchRes.status).toBe(401);

    const unauthDeleteRes = await app.request(`/api/profiles/${brotherId}`, {
      method: "DELETE",
    });
    expect(unauthDeleteRes.status).toBe(401);

    // 9b. Authorized PATCH by active Brother session rotates PIN, refreshes active cookie, and revokes old cookies
    const patchPinRes = await app.request(`/api/profiles/${brotherId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: brotherCookie ?? "",
      },
      body: JSON.stringify({ name: "Alex", pin: "7391" }),
    });
    expect(patchPinRes.status).toBe(200);
    const patchedBody = (await patchPinRes.json()) as {
      profile: { name: string; hasPin: boolean };
    };
    assertNoPinHashLeaked(patchedBody);
    expect(patchedBody.profile.name).toBe("Alex");
    expect(patchedBody.profile.hasPin).toBe(true);

    // Pre-rotation cookie from another device is immediately revoked and falls back to default
    const revokedCookieRes = await app.request("/api/profiles", {
      headers: { Cookie: brotherCookie ?? "" },
    });
    expect(((await revokedCookieRes.json()) as { activeProfileId: string }).activeProfileId).toBe(
      DEFAULT_PROFILE_ID,
    );

    const rotatedBrotherCookie = extractCookiePair(patchPinRes, PROFILE_COOKIE_NAME);
    expect(rotatedBrotherCookie).not.toBeNull();
    const activeRotatedRes = await app.request("/api/profiles", {
      headers: { Cookie: rotatedBrotherCookie ?? "" },
    });
    expect(((await activeRotatedRes.json()) as { activeProfileId: string }).activeProfileId).toBe(
      brotherId,
    );

    const oldPinRes = await app.request(`/api/profiles/${brotherId}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "4829" }),
    });
    expect(oldPinRes.status).toBe(401);

    const newPinRes = await app.request(`/api/profiles/${brotherId}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "7391" }),
    });
    expect(newPinRes.status).toBe(200);

    // 9c. Cross-profile PATCH succeeds when currentPin is supplied
    const clearPinRes = await app.request(`/api/profiles/${brotherId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: null, currentPin: "7391" }),
    });
    expect(clearPinRes.status).toBe(200);
    const clearedBody = (await clearPinRes.json()) as { profile: { hasPin: boolean } };
    expect(clearedBody.profile.hasPin).toBe(false);

    const noPinSelectRes = await app.request(`/api/profiles/${brotherId}/select`, {
      method: "POST",
    });
    expect(noPinSelectRes.status).toBe(200);
    const unlockedBrotherCookie = extractCookiePair(noPinSelectRes, PROFILE_COOKIE_NAME);
    expect(unlockedBrotherCookie).not.toBeNull();

    // 10. Deleting active profile clears hum_profile_id cookie; stale cookie falls back safely
    const deleteActiveRes = await app.request(`/api/profiles/${brotherId}`, {
      method: "DELETE",
      headers: { Cookie: unlockedBrotherCookie ?? "" },
    });
    expect(deleteActiveRes.status).toBe(204);
    const clearedSetCookie = getAllSetCookieHeaders(deleteActiveRes).find((header) =>
      header.startsWith(`${PROFILE_COOKIE_NAME}=`),
    );
    expect(clearedSetCookie).toBeDefined();
    expect(clearedSetCookie).toMatch(/Max-Age=0/i);

    const staleCookieRes = await app.request("/api/profiles", {
      headers: { Cookie: unlockedBrotherCookie ?? "" },
    });
    expect(staleCookieRes.status).toBe(200);
    const staleBody = (await staleCookieRes.json()) as { activeProfileId: string };
    expect(staleBody.activeProfileId).toBe(DEFAULT_PROFILE_ID);

    // 11. Deleting the last remaining profile returns 409 CONFLICT
    const deleteLastRes = await app.request(`/api/profiles/${DEFAULT_PROFILE_ID}`, {
      method: "DELETE",
    });
    expect(deleteLastRes.status).toBe(409);
  });

  it("rate-limits repeated failed PIN attempts with 429 + Retry-After and resets after cooldown", async () => {
    const db = openTestDb();
    let nowMs = 1_700_000_000_000;
    const { app } = createServerApp({ db, profileSessionNow: () => nowMs });

    const createRes = await app.request("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Locked", avatarColor: "rose", pin: "2468" }),
    });
    const { profile } = (await createRes.json()) as { profile: { id: string } };

    // 5 failed attempts return 401
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failRes = await app.request(`/api/profiles/${profile.id}/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "0000" }),
      });
      expect(failRes.status).toBe(401);
    }

    // 6th attempt within the 60s window returns 429 RATE_LIMITED with Retry-After even with correct PIN
    const throttledRes = await app.request(`/api/profiles/${profile.id}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "2468" }),
    });
    expect(throttledRes.status).toBe(429);
    expect(Number(throttledRes.headers.get("retry-after"))).toBeGreaterThan(0);

    // After 61s cooldown, correct PIN succeeds cleanly
    nowMs += 61_000;
    const unlockedRes = await app.request(`/api/profiles/${profile.id}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "2468" }),
    });
    expect(unlockedRes.status).toBe(200);
  });

  it("isolates preferences, playlists, smart playlists, recap, home, settings, EQ, radio, and FamilyMode streaming across profiles", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-profile-iso-");
    const root = db.libraryRoots.create({
      name: "Music",
      path: musicDir,
      kind: "watched",
    });

    await writeFile(path.join(musicDir, "clean.mp3"), Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00]));
    await writeFile(
      path.join(musicDir, "explicit.mp3"),
      Buffer.from([0x49, 0x44, 0x33, 0x03, 0x01]),
    );

    const cleanTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "clean.mp3",
      contentHash: "hash-clean-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 180,
      sizeBytes: 5,
      mtimeMs: 1000,
      contentRating: "clean",
      metadata: {
        title: "Morning Sun",
        artist: "Aurora",
        album: "Daybreak",
        albumArtist: "Aurora",
        trackNumber: 1,
        year: 2024,
        genres: ["pop"],
      },
    });
    const explicitTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "explicit.mp3",
      contentHash: "hash-explicit-1",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 200,
      sizeBytes: 5,
      mtimeMs: 1000,
      contentRating: "explicit",
      metadata: {
        title: "Midnight Fire",
        artist: "Aurora",
        album: "Daybreak",
        albumArtist: "Aurora",
        trackNumber: 2,
        year: 2024,
        genres: ["pop"],
      },
    });

    const { app } = createServerApp({ db });

    // Create second profile ("Brother") and obtain its cookie
    const brotherCreateRes = await app.request("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Brother", avatarColor: "sky" }),
    });
    expect(brotherCreateRes.status).toBe(201);
    const { profile: brother } = (await brotherCreateRes.json()) as { profile: { id: string } };

    const brotherSelectRes = await app.request(`/api/profiles/${brother.id}/select`, {
      method: "POST",
    });
    expect(brotherSelectRes.status).toBe(200);
    const brotherCookie = extractCookiePair(brotherSelectRes, PROFILE_COOKIE_NAME);
    expect(brotherCookie).not.toBeNull();
    const brotherHeaders = { Cookie: brotherCookie ?? "" };

    // 1. Preferences isolation
    const gavinLikeRes = await app.request(`/api/tracks/${cleanTrack.id}/preference`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preference: "liked" }),
    });
    expect(gavinLikeRes.status).toBe(200);

    const brotherTrackRes = await app.request(`/api/tracks/${cleanTrack.id}`, {
      headers: brotherHeaders,
    });
    const brotherTrackBody = (await brotherTrackRes.json()) as {
      track: { preference: string };
    };
    expect(brotherTrackBody.track.preference).toBe("neutral");

    // 2. Playlists isolation
    const gavinPlaylistRes = await app.request("/api/playlists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Gavin Roadtrip" }),
    });
    expect(gavinPlaylistRes.status).toBe(201);
    const { playlist: gavinPlaylist } = (await gavinPlaylistRes.json()) as {
      playlist: { id: string };
    };

    const brotherPlaylistsRes = await app.request("/api/playlists", { headers: brotherHeaders });
    const brotherPlaylistsBody = (await brotherPlaylistsRes.json()) as { items: unknown[] };
    expect(brotherPlaylistsBody.items).toEqual([]);

    const crossPlaylistRes = await app.request(`/api/playlists/${gavinPlaylist.id}`, {
      headers: brotherHeaders,
    });
    expect(crossPlaylistRes.status).toBe(404);

    // 3. SmartPlaylist isolation (Brother has his own fresh starter SmartPlaylists)
    const brotherSpRes = await app.request("/api/smart-playlists", { headers: brotherHeaders });
    const brotherSpBody = (await brotherSpRes.json()) as {
      items: Array<{ id: string; name: string }>;
    };
    expect(brotherSpBody.items.some((sp) => sp.name === "Liked Tracks")).toBe(true);
    const brotherLikedSp = brotherSpBody.items.find((sp) => sp.name === "Liked Tracks");
    expect(brotherLikedSp).toBeDefined();
    const brotherLikedTracksRes = await app.request(
      `/api/smart-playlists/${brotherLikedSp?.id}/tracks`,
      { headers: brotherHeaders },
    );
    const brotherLikedTracksBody = (await brotherLikedTracksRes.json()) as { items: unknown[] };
    expect(brotherLikedTracksBody.items).toEqual([]);

    // 4. PlayEvent / Recap / Home isolation
    const gavinPlayEventRes = await app.request(`/api/tracks/${cleanTrack.id}/play-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listenedSeconds: 120, completed: true }),
    });
    expect(gavinPlayEventRes.status).toBe(201);

    const gavinRecap = (await (await app.request("/api/stats/recap?range=all")).json()) as {
      totalPlays: number;
    };
    const brotherRecap = (await (
      await app.request("/api/stats/recap?range=all", { headers: brotherHeaders })
    ).json()) as { totalPlays: number };
    expect(gavinRecap.totalPlays).toBe(1);
    expect(brotherRecap.totalPlays).toBe(0);

    const brotherHome = (await (
      await app.request("/api/home", { headers: brotherHeaders })
    ).json()) as {
      recentlyPlayed: unknown[];
    };
    expect(brotherHome.recentlyPlayed).toEqual([]);

    // 5. Settings & FamilyMode stream isolation
    const brotherFmPatch = await app.request("/api/settings", {
      method: "PATCH",
      headers: { ...brotherHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ familyMode: true }),
    });
    expect(brotherFmPatch.status).toBe(200);

    const gavinSettings = (await (await app.request("/api/settings")).json()) as {
      familyMode: boolean;
    };
    expect(gavinSettings.familyMode).toBe(false);

    // Brother (FamilyMode ON) is blocked (403) from streaming un-cleaned explicit track
    const brotherStreamRes = await app.request(`/api/tracks/${explicitTrack.id}/stream`, {
      headers: brotherHeaders,
    });
    expect(brotherStreamRes.status).toBe(403);

    // Gavin (FamilyMode OFF) streams original explicit track (200)
    const gavinStreamRes = await app.request(`/api/tracks/${explicitTrack.id}/stream`);
    expect(gavinStreamRes.status).toBe(200);
    expect(gavinStreamRes.headers.get("vary")).toContain("Cookie");

    // 6. Radio & Search honor Brother's FamilyMode ON (exclude un-cleaned explicit track)
    const brotherRadioRes = await app.request("/api/radio", {
      method: "POST",
      headers: { ...brotherHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ seed: { kind: "track", trackId: cleanTrack.id }, limit: 10 }),
    });
    const brotherRadioBody = (await brotherRadioRes.json()) as {
      tracks: Array<{ id: string }>;
    };
    expect(brotherRadioBody.tracks.some((t) => t.id === explicitTrack.id)).toBe(false);

    const brotherSearchRes = await app.request("/api/search?q=Midnight", {
      headers: brotherHeaders,
    });
    const brotherSearchBody = (await brotherSearchRes.json()) as { tracks: unknown[] };
    expect(brotherSearchBody.tracks).toEqual([]);

    // 7. EQ ListeningProfiles & TrackEqOverride isolation
    const brotherCustomEqRes = await app.request("/api/eq/profiles", {
      method: "POST",
      headers: { ...brotherHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Brother Bass",
        bands: { hz60: 4, hz230: 1, hz910: 0, hz3600: 0, hz14000: 1 },
        preampDb: -1,
      }),
    });
    expect(brotherCustomEqRes.status).toBe(201);

    const gavinEqList = (await (await app.request("/api/eq/profiles")).json()) as {
      items: Array<{ name: string }>;
    };
    expect(gavinEqList.items.some((p) => p.name === "Brother Bass")).toBe(false);

    await app.request(`/api/tracks/${cleanTrack.id}/eq`, {
      method: "PUT",
      headers: { ...brotherHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        bands: { hz60: 2, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
      }),
    });
    const gavinOverride = (await (await app.request(`/api/tracks/${cleanTrack.id}/eq`)).json()) as {
      override: unknown;
    };
    expect(gavinOverride.override).toBeNull();
  });
});
