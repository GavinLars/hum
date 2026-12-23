import { z } from "zod";
import type { RuleGroup, SortOrder } from "./smart-playlist.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export const DEFAULT_PROFILE_ID = "default" as const;
export const DEFAULT_PROFILE_NAME = "Gavin" as const;
export const DEFAULT_PROFILE_AVATAR_COLOR = "indigo" as const;
export const MAX_PROFILE_NAME_LENGTH = 50;
export const MIN_CROSSFADE_SECONDS = 0;
export const MAX_CROSSFADE_SECONDS = 10;

export const PROFILE_AVATAR_COLORS = [
  "indigo",
  "emerald",
  "rose",
  "amber",
  "sky",
  "violet",
  "teal",
  "coral",
] as const;

export const ProfileAvatarColorSchema = z.enum(PROFILE_AVATAR_COLORS);
export type ProfileAvatarColor = z.infer<typeof ProfileAvatarColorSchema>;

export const ProfileNameSchema: z.ZodType<string> =
  NonEmptyStringSchema.max(MAX_PROFILE_NAME_LENGTH);

/**
 * Optional 4-digit numeric PIN protecting a household Profile.
 */
export const ProfilePinSchema: z.ZodType<string> = z
  .string()
  .regex(/^\d{4}$/, "Profile PIN must be a 4-digit numeric string");
export type ProfilePin = z.infer<typeof ProfilePinSchema>;

/**
 * Household listener Profile stored in SQLite (never exposes `pin_hash`).
 */
export interface Profile {
  readonly id: string;
  readonly name: string;
  readonly avatarColor: ProfileAvatarColor;
  readonly hasPin: boolean;
  readonly isDefault: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const ProfileSchema: z.ZodType<Profile> = z.strictObject({
  id: NonEmptyStringSchema.max(200),
  name: ProfileNameSchema,
  avatarColor: ProfileAvatarColorSchema,
  hasPin: z.boolean(),
  isDefault: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

export interface CreateProfileInput {
  readonly name: string;
  readonly avatarColor?: ProfileAvatarColor | undefined;
  readonly pin?: ProfilePin | null | undefined;
}

export const CreateProfileInputSchema: z.ZodType<CreateProfileInput> = z.strictObject({
  name: ProfileNameSchema,
  avatarColor: ProfileAvatarColorSchema.optional(),
  pin: ProfilePinSchema.nullable().optional(),
});

export interface UpdateProfileInput {
  readonly name?: string | undefined;
  readonly avatarColor?: ProfileAvatarColor | undefined;
  readonly pin?: ProfilePin | null | undefined;
  readonly currentPin?: ProfilePin | undefined;
}

export const UpdateProfileInputSchema: z.ZodType<UpdateProfileInput> = z
  .strictObject({
    name: ProfileNameSchema.optional(),
    avatarColor: ProfileAvatarColorSchema.optional(),
    pin: ProfilePinSchema.nullable().optional(),
    currentPin: ProfilePinSchema.optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined || value.avatarColor !== undefined || value.pin !== undefined,
    {
      message: "At least one Profile field must be provided",
    },
  );

export interface DeleteProfileInput {
  readonly currentPin?: ProfilePin | undefined;
}

export const DeleteProfileInputSchema: z.ZodType<DeleteProfileInput> = z.strictObject({
  currentPin: ProfilePinSchema.optional(),
});

export const CrossfadeSecondsSchema: z.ZodType<number> = z
  .int()
  .min(MIN_CROSSFADE_SECONDS, `Crossfade duration must be at least ${MIN_CROSSFADE_SECONDS}s`)
  .max(MAX_CROSSFADE_SECONDS, `Crossfade duration must not exceed ${MAX_CROSSFADE_SECONDS}s`);

/**
 * Per-Profile playback and library visibility settings persisted in SQLite.
 */
export interface ProfileSettings {
  readonly profileId: string;
  readonly familyMode: boolean;
  readonly hideLiveRecordings: boolean;
  readonly crossfadeSeconds: number;
  readonly smartCrossfade: boolean;
  readonly updatedAt: string;
}

export const ProfileSettingsSchema: z.ZodType<ProfileSettings> = z.strictObject({
  profileId: NonEmptyStringSchema.max(200),
  familyMode: z.boolean(),
  hideLiveRecordings: z.boolean(),
  crossfadeSeconds: CrossfadeSecondsSchema,
  smartCrossfade: z.boolean(),
  updatedAt: IsoDateTimeSchema,
});

export interface UpdateProfileSettingsInput {
  readonly familyMode?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly crossfadeSeconds?: number | undefined;
  readonly smartCrossfade?: boolean | undefined;
}

export const UpdateProfileSettingsInputSchema: z.ZodType<UpdateProfileSettingsInput> = z
  .strictObject({
    familyMode: z.boolean().optional(),
    hideLiveRecordings: z.boolean().optional(),
    crossfadeSeconds: CrossfadeSecondsSchema.optional(),
    smartCrossfade: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one ProfileSettings field must be provided",
  });

export interface StarterSmartPlaylistSeed {
  readonly name: string;
  readonly ruleGroup: RuleGroup;
  readonly sortOrder: SortOrder;
  readonly limit: number | null;
}

/**
 * Canonical starter SmartPlaylists seeded automatically whenever a new household Profile is created.
 */
export const BUILT_IN_STARTER_SMART_PLAYLISTS: readonly StarterSmartPlaylistSeed[] = [
  {
    name: "Liked Tracks",
    ruleGroup: {
      combinator: "and",
      conditions: [{ field: "preference", operator: "equals", value: "liked" }],
      groups: [],
    },
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: null,
  },
  {
    name: "Most Played",
    ruleGroup: {
      combinator: "and",
      conditions: [{ field: "playCount", operator: "gte", value: 1 }],
      groups: [],
    },
    sortOrder: { field: "playCount", direction: "desc" },
    limit: 50,
  },
  {
    name: "Recently Added",
    ruleGroup: {
      combinator: "and",
      conditions: [],
      groups: [],
    },
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: 50,
  },
  {
    name: "Unheard Gems",
    ruleGroup: {
      combinator: "and",
      conditions: [{ field: "playCount", operator: "equals", value: 0 }],
      groups: [],
    },
    sortOrder: { field: "random", direction: "desc" },
    limit: 50,
  },
] as const;

/**
 * Derives 1–2 uppercase initials from a Profile display name for avatar badges.
 */
export function getProfileInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  const first = words[0];
  if (!first) {
    return "?";
  }
  const second = words[1];
  if (second) {
    return `${first.slice(0, 1)}${second.slice(0, 1)}`.toUpperCase();
  }
  return first.slice(0, 2).toUpperCase();
}
