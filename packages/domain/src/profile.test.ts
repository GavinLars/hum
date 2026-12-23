import { describe, expect, it } from "vitest";
import {
  BUILT_IN_STARTER_SMART_PLAYLISTS,
  CreateProfileInputSchema,
  CrossfadeSecondsSchema,
  DEFAULT_PROFILE_AVATAR_COLOR,
  DEFAULT_PROFILE_ID,
  DEFAULT_PROFILE_NAME,
  PROFILE_AVATAR_COLORS,
  ProfileAvatarColorSchema,
  ProfilePinSchema,
  ProfileSchema,
  ProfileSettingsSchema,
  RuleGroupSchema,
  SortOrderSchema,
  UpdateProfileInputSchema,
  UpdateProfileSettingsInputSchema,
  getProfileInitials,
} from "./index.js";

describe("@hum/domain Profile schemas and helpers", () => {
  it("exports canonical default constants and valid starter SmartPlaylist seeds", () => {
    expect(DEFAULT_PROFILE_ID).toBe("default");
    expect(DEFAULT_PROFILE_NAME).toBe("Gavin");
    expect(DEFAULT_PROFILE_AVATAR_COLOR).toBe("indigo");
    expect(PROFILE_AVATAR_COLORS.length).toBeGreaterThanOrEqual(6);

    expect(BUILT_IN_STARTER_SMART_PLAYLISTS.length).toBeGreaterThanOrEqual(3);
    for (const seed of BUILT_IN_STARTER_SMART_PLAYLISTS) {
      expect(seed.name.trim().length).toBeGreaterThan(0);
      expect(RuleGroupSchema.safeParse(seed.ruleGroup).success).toBe(true);
      expect(SortOrderSchema.safeParse(seed.sortOrder).success).toBe(true);
    }
  });

  it("validates 4-digit numeric ProfilePin strictly", () => {
    expect(ProfilePinSchema.safeParse("0000").success).toBe(true);
    expect(ProfilePinSchema.safeParse("1234").success).toBe(true);
    expect(ProfilePinSchema.safeParse("9876").success).toBe(true);

    expect(ProfilePinSchema.safeParse("").success).toBe(false);
    expect(ProfilePinSchema.safeParse("123").success).toBe(false);
    expect(ProfilePinSchema.safeParse("12345").success).toBe(false);
    expect(ProfilePinSchema.safeParse("12ab").success).toBe(false);
    expect(ProfilePinSchema.safeParse("12 4").success).toBe(false);
    expect(ProfilePinSchema.safeParse("1234\n").success).toBe(false);
  });

  it("validates ProfileSchema and rejects unknown fields such as passwordHash, pinHash, and tokenHash", () => {
    const valid = {
      id: "default",
      username: "gavin",
      name: "Gavin",
      avatarColor: "indigo",
      role: "admin",
      hasPassword: true,
      hasPin: false,
      isDefault: true,
      disabledAt: null,
      createdAt: "2026-12-22T12:00:00.000Z",
      updatedAt: "2026-12-22T12:00:00.000Z",
    };
    expect(ProfileSchema.parse(valid)).toEqual(valid);
    expect(ProfileSchema.parse({ ...valid, username: null, role: "member" })).toEqual({
      ...valid,
      username: null,
      role: "member",
    });

    // Strict schema must never allow leaking secret hashes onto Profile objects.
    expect(
      ProfileSchema.safeParse({
        ...valid,
        pinHash: "scrypt$salt$hash",
      }).success,
    ).toBe(false);
    expect(
      ProfileSchema.safeParse({
        ...valid,
        passwordHash: "scrypt$salt$hash",
      }).success,
    ).toBe(false);
    expect(
      ProfileSchema.safeParse({
        ...valid,
        tokenHash: "sha256-token-hash",
      }).success,
    ).toBe(false);

    for (const color of ProfileAvatarColorSchema.options) {
      expect(ProfileSchema.safeParse({ ...valid, avatarColor: color }).success).toBe(true);
    }
    expect(ProfileAvatarColorSchema.safeParse("neon-pink").success).toBe(false);
  });

  it("validates CreateProfileInputSchema and UpdateProfileInputSchema", () => {
    expect(
      CreateProfileInputSchema.parse({
        name: "  Brother  ",
        avatarColor: "emerald",
        pin: "4321",
      }),
    ).toEqual({
      name: "Brother",
      avatarColor: "emerald",
      pin: "4321",
    });

    expect(CreateProfileInputSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(CreateProfileInputSchema.safeParse({ name: "Brother", pin: "99" }).success).toBe(false);

    expect(UpdateProfileInputSchema.safeParse({}).success).toBe(false);
    expect(UpdateProfileInputSchema.parse({ pin: null })).toEqual({ pin: null });
    expect(UpdateProfileInputSchema.parse({ name: "Alex", avatarColor: "amber" })).toEqual({
      name: "Alex",
      avatarColor: "amber",
    });
  });

  it("validates ProfileSettingsSchema and CrossfadeSeconds bounds", () => {
    const settings = {
      profileId: "default",
      familyMode: true,
      hideLiveRecordings: false,
      crossfadeSeconds: 5,
      smartCrossfade: true,
      updatedAt: "2026-12-22T12:00:00.000Z",
    };
    expect(ProfileSettingsSchema.parse(settings)).toEqual(settings);

    expect(CrossfadeSecondsSchema.safeParse(0).success).toBe(true);
    expect(CrossfadeSecondsSchema.safeParse(10).success).toBe(true);
    expect(CrossfadeSecondsSchema.safeParse(-1).success).toBe(false);
    expect(CrossfadeSecondsSchema.safeParse(11).success).toBe(false);
    expect(CrossfadeSecondsSchema.safeParse(3.5).success).toBe(false);

    expect(UpdateProfileSettingsInputSchema.safeParse({}).success).toBe(false);
    expect(
      UpdateProfileSettingsInputSchema.parse({
        familyMode: true,
        crossfadeSeconds: 4,
      }),
    ).toEqual({
      familyMode: true,
      crossfadeSeconds: 4,
    });
  });

  it("computes uppercase initials cleanly for single and multi-word names", () => {
    expect(getProfileInitials("Gavin")).toBe("GA");
    expect(getProfileInitials("Brother One")).toBe("BO");
    expect(getProfileInitials("  alex   smith  jr ")).toBe("AS");
    expect(getProfileInitials("J")).toBe("J");
    expect(getProfileInitials("   ")).toBe("?");
  });
});
