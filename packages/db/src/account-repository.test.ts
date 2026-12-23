import {
  BUILT_IN_LISTENING_PROFILES,
  BUILT_IN_STARTER_SMART_PLAYLISTS,
  DEFAULT_ADMIN_USERNAME,
  DEFAULT_PROFILE_ID,
  DEFAULT_SESSION_DEVICE_LABEL,
} from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { type HumDatabase, HumDatabaseError, openHumDatabase } from "./index.js";

const openDbs: HumDatabase[] = [];

function createTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("@hum/db AccountRepository (Accounts, Persistent AccountSessions, and InviteCodes)", () => {
  it("migrates default Gavin to admin with no password, supports credential setup, and enforces case-insensitive unique usernames", () => {
    const db = createTestDb();

    expect(db.accounts.hasAnyAdminWithPassword()).toBe(false);

    const initialAdmin = db.accounts.getProfileAuthByUsername("  GAVIN ");
    expect(initialAdmin).not.toBeNull();
    expect(initialAdmin?.passwordHash).toBeNull();
    expect(initialAdmin?.profile).toMatchObject({
      id: DEFAULT_PROFILE_ID,
      username: DEFAULT_ADMIN_USERNAME,
      name: "Gavin",
      role: "admin",
      hasPassword: false,
      disabledAt: null,
      isDefault: true,
    });
    expect("passwordHash" in (initialAdmin?.profile ?? {})).toBe(false);
    expect("pinHash" in (initialAdmin?.profile ?? {})).toBe(false);

    // Invalid username syntax returns null cleanly on lookup.
    expect(db.accounts.getProfileAuthByUsername("x")).toBeNull();
    expect(db.accounts.getProfileAuthByUsername("bad user!")).toBeNull();

    // Set initial admin password via setProfileCredentials.
    const updatedAdmin = db.accounts.setProfileCredentials(DEFAULT_PROFILE_ID, {
      username: "Gavin_Admin",
      passwordHash: "scrypt$admin-salt$admin-hash",
    });
    expect(updatedAdmin).toMatchObject({
      id: DEFAULT_PROFILE_ID,
      username: "gavin_admin",
      role: "admin",
      hasPassword: true,
    });
    expect(db.accounts.hasAnyAdminWithPassword()).toBe(true);
    expect(db.accounts.getProfileAuthById(DEFAULT_PROFILE_ID)?.passwordHash).toBe(
      "scrypt$admin-salt$admin-hash",
    );
    expect(db.accounts.getProfileAuthByUsername("GAVIN_ADMIN")?.profile.id).toBe(
      DEFAULT_PROFILE_ID,
    );

    // Create a member account profile and verify automatic starter SmartPlaylists + built-in ListeningProfiles.
    const alex = db.accounts.createAccountProfile({
      username: "  Alex_Music ",
      name: "Alex",
      passwordHash: "scrypt$alex-salt$alex-hash",
      avatarColor: "emerald",
    });
    expect(alex).toMatchObject({
      username: "alex_music",
      name: "Alex",
      avatarColor: "emerald",
      role: "member",
      hasPassword: true,
      hasPin: false,
      isDefault: false,
      disabledAt: null,
    });
    expect("passwordHash" in alex).toBe(false);
    expect("pinHash" in alex).toBe(false);

    expect(db.eq.listProfiles(alex.id).map((p) => p.name)).toEqual(
      BUILT_IN_LISTENING_PROFILES.map((seed) => seed.name),
    );
    expect(
      db.smartPlaylists
        .list(alex.id)
        .map((sp) => sp.name)
        .sort(),
    ).toEqual(BUILT_IN_STARTER_SMART_PLAYLISTS.map((seed) => seed.name).sort());

    // Case-insensitive duplicate usernames are rejected with CONFLICT.
    expect(() =>
      db.accounts.createAccountProfile({
        username: "ALEX_MUSIC",
        name: "Alex Two",
        passwordHash: "scrypt$other$hash",
      }),
    ).toThrow(HumDatabaseError);
    try {
      db.accounts.createAccountProfile({
        username: "ALEX_MUSIC",
        name: "Alex Two",
        passwordHash: "scrypt$other$hash",
      });
    } catch (err) {
      expect(err).toBeInstanceOf(HumDatabaseError);
      expect((err as HumDatabaseError).code).toBe("CONFLICT");
    }

    // Renaming another profile to collide with an existing username is also rejected.
    expect(() =>
      db.accounts.setProfileCredentials(alex.id, {
        username: "GAVIN_ADMIN",
      }),
    ).toThrow(HumDatabaseError);
  });

  it("manages persistent AccountSession lookup, touch, revocation, credential rotation revocation, and disabled-profile invalidation", () => {
    const db = createTestDb();
    const t0 = new Date("2026-12-23T10:00:00.000Z");
    const t1 = new Date("2026-12-23T11:00:00.000Z");
    const t2 = new Date("2026-12-23T12:00:00.000Z");

    const member = db.accounts.createAccountProfile({
      username: "sam_listener",
      name: "Sam",
      passwordHash: "scrypt$sam$1",
      now: t0,
    });

    const iphoneSession = db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-iphone-token",
      deviceLabel: "Sam's iPhone Air",
      now: t0,
    });
    const fallbackDeviceSession = db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-desktop-token",
      deviceLabel: "   ",
      now: t0,
    });

    expect(iphoneSession).toMatchObject({
      profileId: member.id,
      deviceLabel: "Sam's iPhone Air",
      createdAt: t0.toISOString(),
      lastUsedAt: t0.toISOString(),
      revokedAt: null,
    });
    expect(fallbackDeviceSession.deviceLabel).toBe(DEFAULT_SESSION_DEVICE_LABEL);
    expect("tokenHash" in iphoneSession).toBe(false);

    // Duplicate tokenHash is rejected.
    expect(() =>
      db.accounts.createSession({
        profileId: member.id,
        tokenHash: "sha256-iphone-token",
      }),
    ).toThrow(HumDatabaseError);

    // Active lookup returns both safe session and safe profile without secret hashes.
    const lookup = db.accounts.findActiveSessionByTokenHash("sha256-iphone-token");
    expect(lookup?.session.id).toBe(iphoneSession.id);
    expect(lookup?.profile.id).toBe(member.id);
    expect("tokenHash" in (lookup?.session ?? {})).toBe(false);
    expect("passwordHash" in (lookup?.profile ?? {})).toBe(false);

    // Padded or blank token hashes fail closed cleanly.
    expect(db.accounts.findActiveSessionByTokenHash(" sha256-iphone-token ")).toBeNull();
    expect(db.accounts.findActiveSessionByTokenHash("")).toBeNull();

    // Touching updates lastUsedAt and moves the session to the top of active list.
    expect(db.accounts.touchSessionLastUsed(iphoneSession.id, t1)).toBe(true);
    const activeList = db.accounts.listActiveSessionsForProfile(member.id);
    expect(activeList.map((s) => s.id)).toEqual([iphoneSession.id, fallbackDeviceSession.id]);
    expect(activeList[0]?.lastUsedAt).toBe(t1.toISOString());

    // Profile-scoped revocation refuses to revoke another profile's session.
    expect(
      db.accounts.revokeSessionById(iphoneSession.id, { profileId: DEFAULT_PROFILE_ID, now: t2 }),
    ).toBe(false);
    expect(db.accounts.findActiveSessionByTokenHash("sha256-iphone-token")).not.toBeNull();

    // Password change with revokeAllSessions + keepSessionId preserves current session while revoking others.
    const thirdSession = db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-ipad-token",
      deviceLabel: "iPad",
      now: t1,
    });
    db.accounts.setProfileCredentials(member.id, {
      passwordHash: "scrypt$sam$2",
      revokeAllSessions: true,
      keepSessionId: iphoneSession.id,
      now: t2,
    });
    expect(db.accounts.findActiveSessionByTokenHash("sha256-iphone-token")).not.toBeNull();
    expect(db.accounts.findActiveSessionByTokenHash("sha256-desktop-token")).toBeNull();
    expect(db.accounts.findActiveSessionByTokenHash("sha256-ipad-token")).toBeNull();
    expect(db.accounts.touchSessionLastUsed(thirdSession.id, t2)).toBe(false);

    // Revoking single session invalidates it immediately.
    expect(db.accounts.revokeSessionById(iphoneSession.id, { profileId: member.id, now: t2 })).toBe(
      true,
    );
    expect(db.accounts.revokeSessionById(iphoneSession.id, { profileId: member.id, now: t2 })).toBe(
      false,
    );
    expect(db.accounts.findActiveSessionByTokenHash("sha256-iphone-token")).toBeNull();

    // Create two fresh sessions, then disable the profile -> all active sessions immediately invalidated!
    const s4 = db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-s4",
      deviceLabel: "CarPlay",
      now: t2,
    });
    const s5 = db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-s5",
      deviceLabel: "Web",
      now: t2,
    });
    expect(db.accounts.listActiveSessionsForProfile(member.id)).toHaveLength(2);

    const disabledProfile = db.accounts.setProfileDisabled(member.id, true, t2);
    expect(disabledProfile?.disabledAt).toBe(t2.toISOString());
    expect(db.accounts.findActiveSessionByTokenHash("sha256-s4")).toBeNull();
    expect(db.accounts.findActiveSessionByTokenHash("sha256-s5")).toBeNull();
    expect(db.accounts.listActiveSessionsForProfile(member.id)).toHaveLength(0);
    expect(db.accounts.touchSessionLastUsed(s4.id, t2)).toBe(false);
    expect(db.accounts.touchSessionLastUsed(s5.id, t2)).toBe(false);

    // Disabled profiles cannot mint new sessions.
    expect(() =>
      db.accounts.createSession({
        profileId: member.id,
        tokenHash: "sha256-blocked",
      }),
    ).toThrow(HumDatabaseError);

    // Re-enabling clears disabledAt without resurrecting previously revoked sessions.
    const reenabled = db.accounts.setProfileDisabled(member.id, false, t2);
    expect(reenabled?.disabledAt).toBeNull();
    expect(db.accounts.findActiveSessionByTokenHash("sha256-s4")).toBeNull();

    // revokeAllSessionsForProfile supports excludeSessionId and returns exact revoked count.
    const keep = db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-keep",
      now: t2,
    });
    db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-drop-1",
      now: t2,
    });
    db.accounts.createSession({
      profileId: member.id,
      tokenHash: "sha256-drop-2",
      now: t2,
    });
    expect(db.accounts.revokeAllSessionsForProfile(member.id, { excludeSessionId: keep.id })).toBe(
      2,
    );
    expect(db.accounts.listActiveSessionsForProfile(member.id).map((s) => s.id)).toEqual([keep.id]);
  });

  it("atomically consumes InviteCodes up to maxUses, rejects expired/revoked/exhausted codes, and rolls back on registration conflicts", () => {
    const db = createTestDb();
    const t0 = new Date("2026-12-23T10:00:00.000Z");
    const tExpired = new Date("2026-12-24T10:00:00.000Z");

    const multiUseInvite = db.accounts.createInviteCode({
      codeHash: "sha256-multi-invite",
      codePrefix: "HUM-MULTI",
      label: "Family Pass",
      createdByProfileId: DEFAULT_PROFILE_ID,
      maxUses: 2,
      expiresAt: "2026-12-31T23:59:59.000Z",
      now: t0,
    });
    const expiringInvite = db.accounts.createInviteCode({
      codeHash: "sha256-expiring-invite",
      codePrefix: "HUM-EXPIR",
      label: "Short Lived",
      createdByProfileId: DEFAULT_PROFILE_ID,
      maxUses: 5,
      expiresAt: tExpired.toISOString(),
      now: t0,
    });
    const revocableInvite = db.accounts.createInviteCode({
      codeHash: "sha256-revocable-invite",
      codePrefix: "HUM-REVOK",
      label: "Revoke Me",
      createdByProfileId: DEFAULT_PROFILE_ID,
      maxUses: 5,
      now: t0,
    });

    // Public summaries never expose codeHash.
    const listed = db.accounts.listInviteCodes();
    expect(listed).toHaveLength(3);
    for (const inv of listed) {
      expect("codeHash" in inv).toBe(false);
    }

    // 1. Unknown invite code fails with NOT_FOUND.
    expect(() =>
      db.accounts.consumeInviteCodeAndCreateAccount({
        codeHash: "sha256-does-not-exist",
        username: "nobody",
        name: "Nobody",
        passwordHash: "scrypt$n$1",
        now: t0,
      }),
    ).toThrow(HumDatabaseError);

    // 2. Expired invite code (including exact boundary expiresAt === now) fails cleanly.
    expect(() =>
      db.accounts.consumeInviteCodeAndCreateAccount({
        codeHash: "sha256-expiring-invite",
        username: "late_user",
        name: "Late User",
        passwordHash: "scrypt$l$1",
        now: tExpired,
      }),
    ).toThrow(HumDatabaseError);
    expect(db.accounts.listInviteCodes().find((i) => i.id === expiringInvite.id)?.usedCount).toBe(
      0,
    );

    // 3. Revoked invite code fails cleanly (and revokeInviteCode is idempotent).
    const revokedOnce = db.accounts.revokeInviteCode(revocableInvite.id, t0);
    const revokedTwice = db.accounts.revokeInviteCode(revocableInvite.id, tExpired);
    expect(revokedOnce?.revokedAt).toBe(t0.toISOString());
    expect(revokedTwice?.revokedAt).toBe(t0.toISOString());
    expect(() =>
      db.accounts.consumeInviteCodeAndCreateAccount({
        codeHash: "sha256-revocable-invite",
        username: "blocked_user",
        name: "Blocked User",
        passwordHash: "scrypt$b$1",
        now: t0,
      }),
    ).toThrow(HumDatabaseError);

    // 4. First valid consumption creates member profile + seeds starter playlists/EQ + increments usedCount to 1.
    const first = db.accounts.consumeInviteCodeAndCreateAccount({
      codeHash: "sha256-multi-invite",
      username: "Friend_One",
      name: "Friend One",
      passwordHash: "scrypt$f1$hash",
      avatarColor: "sky",
      now: t0,
    });
    expect(first.profile).toMatchObject({
      username: "friend_one",
      name: "Friend One",
      avatarColor: "sky",
      role: "member",
      hasPassword: true,
    });
    expect("passwordHash" in first.profile).toBe(false);
    expect("codeHash" in first.inviteCode).toBe(false);
    expect(first.inviteCode.usedCount).toBe(1);
    expect(db.smartPlaylists.list(first.profile.id)).toHaveLength(
      BUILT_IN_STARTER_SMART_PLAYLISTS.length,
    );
    expect(db.eq.listProfiles(first.profile.id)).toHaveLength(BUILT_IN_LISTENING_PROFILES.length);

    // 5. Failed registration (duplicate username) rolls back transaction so usedCount stays 1!
    expect(() =>
      db.accounts.consumeInviteCodeAndCreateAccount({
        codeHash: "sha256-multi-invite",
        username: "FRIEND_ONE",
        name: "Another Name",
        passwordHash: "scrypt$f2$hash",
        now: t0,
      }),
    ).toThrow(HumDatabaseError);
    expect(db.accounts.listInviteCodes().find((i) => i.id === multiUseInvite.id)?.usedCount).toBe(
      1,
    );

    // 6. Second valid consumption reaches maxUses = 2.
    const second = db.accounts.consumeInviteCodeAndCreateAccount({
      codeHash: "sha256-multi-invite",
      username: "friend_two",
      name: "Friend Two",
      passwordHash: "scrypt$f2$hash",
      now: t0,
    });
    expect(second.inviteCode.usedCount).toBe(2);

    // 7. Third consumption exceeds maxUses -> rejected cleanly without creating a 3rd profile.
    expect(() =>
      db.accounts.consumeInviteCodeAndCreateAccount({
        codeHash: "sha256-multi-invite",
        username: "friend_three",
        name: "Friend Three",
        passwordHash: "scrypt$f3$hash",
        now: t0,
      }),
    ).toThrow(HumDatabaseError);
    expect(db.accounts.getProfileAuthByUsername("friend_three")).toBeNull();
    expect(db.accounts.listInviteCodes().find((i) => i.id === multiUseInvite.id)?.usedCount).toBe(
      2,
    );
  });
});
