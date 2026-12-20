import { z } from "zod";
import { TagNameSchema } from "./entities.js";
import { type PlaylistCoverPreset, PlaylistCoverPresetSchema } from "./playlist.js";
import {
  MAX_SMART_PLAYLIST_LIMIT,
  type RuleCondition,
  type RuleGroup,
  RuleGroupSchema,
  type SortOrder,
  SortOrderSchema,
} from "./smart-playlist.js";

/**
 * Exact 7 canonical built-in Vibe identifiers (also used as canonical lowercase Tag names).
 */
export const VibeIdSchema = z.enum([
  "car",
  "flight",
  "focus",
  "gym",
  "late-night",
  "chill",
  "hype",
]);
export type VibeId = z.infer<typeof VibeIdSchema>;

export const VibeIconSchema = z.enum([
  "car",
  "plane",
  "brain",
  "dumbbell",
  "moon",
  "coffee",
  "flame",
]);
export type VibeIcon = z.infer<typeof VibeIconSchema>;

/**
 * Curated mood/scenario preset surfaced inside Smart Playlists.
 * A Track can belong to multiple Vibes simultaneously via canonical Tags,
 * combined with smart genre/preference fallback rules excluding disliked Tracks.
 */
export interface Vibe {
  readonly id: VibeId;
  readonly label: string;
  readonly tagName: VibeId;
  readonly subtitle: string;
  readonly coverPreset: PlaylistCoverPreset;
  readonly icon: VibeIcon;
  readonly ruleGroup: RuleGroup;
  readonly sortOrder: SortOrder;
  readonly limit: number | null;
}

export const VibeSchema: z.ZodType<Vibe> = z
  .strictObject({
    id: VibeIdSchema,
    label: z.string().trim().min(1).max(60),
    tagName: VibeIdSchema,
    subtitle: z.string().trim().min(1).max(160),
    coverPreset: PlaylistCoverPresetSchema,
    icon: VibeIconSchema,
    ruleGroup: RuleGroupSchema,
    sortOrder: SortOrderSchema,
    limit: z.int().positive().max(MAX_SMART_PLAYLIST_LIMIT).nullable(),
  })
  .superRefine((vibe, ctx) => {
    if (vibe.tagName !== vibe.id) {
      ctx.addIssue({
        code: "custom",
        path: ["tagName"],
        message: "Vibe tagName must match Vibe id",
      });
    }
    if (!TagNameSchema.safeParse(vibe.tagName).success) {
      ctx.addIssue({
        code: "custom",
        path: ["tagName"],
        message: "Vibe tagName must be a valid Tag name",
      });
    }
  });

function buildVibeRuleGroup(
  tagName: VibeId,
  fallbackGenres: readonly string[],
  fallbackGroups: readonly RuleGroup[] = [],
): RuleGroup {
  const genreConditions: RuleCondition[] = fallbackGenres.map((genre) => ({
    field: "genre",
    operator: "contains",
    value: genre,
  }));

  return {
    combinator: "and",
    conditions: [
      {
        field: "preference",
        operator: "not_equals",
        value: "disliked",
      },
    ],
    groups: [
      {
        combinator: "or",
        conditions: [
          {
            field: "tag",
            operator: "includes",
            value: tagName,
          },
          ...genreConditions,
        ],
        groups: fallbackGroups,
      },
    ],
  };
}

const BUILT_IN_VIBE_MAP: Readonly<Record<VibeId, Vibe>> = {
  car: {
    id: "car",
    label: "Car",
    tagName: "car",
    subtitle: "Windows-down drives, road-trip anthems & favorites",
    coverPreset: "amber",
    icon: "car",
    ruleGroup: buildVibeRuleGroup(
      "car",
      ["pop", "rock", "indie", "hip-hop", "r&b", "electronic", "funk", "soul", "alternative"],
      [
        {
          combinator: "and",
          conditions: [
            { field: "preference", operator: "equals", value: "liked" },
            { field: "durationSeconds", operator: "gte", value: 150 },
          ],
          groups: [],
        },
      ],
    ),
    sortOrder: { field: "playCount", direction: "desc" },
    limit: 150,
  },
  flight: {
    id: "flight",
    label: "Flight",
    tagName: "flight",
    subtitle: "Long-haul cruising, immersive albums & offline-ready picks",
    coverPreset: "ocean",
    icon: "plane",
    ruleGroup: buildVibeRuleGroup(
      "flight",
      ["ambient", "electronic", "indie", "soundtrack", "classical", "folk", "chill", "jazz"],
      [
        {
          combinator: "and",
          conditions: [
            { field: "preference", operator: "equals", value: "liked" },
            { field: "durationSeconds", operator: "gte", value: 240 },
          ],
          groups: [],
        },
      ],
    ),
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: 200,
  },
  focus: {
    id: "focus",
    label: "Focus",
    tagName: "focus",
    subtitle: "Deep work, instrumental grooves & distraction-free flow",
    coverPreset: "emerald",
    icon: "brain",
    ruleGroup: buildVibeRuleGroup("focus", [
      "ambient",
      "classical",
      "instrumental",
      "lo-fi",
      "lofi",
      "soundtrack",
      "electronic",
      "jazz",
      "minimal",
    ]),
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: 150,
  },
  gym: {
    id: "gym",
    label: "Gym",
    tagName: "gym",
    subtitle: "High-tempo sets, heavy bass & PR energy",
    coverPreset: "sunset",
    icon: "dumbbell",
    ruleGroup: buildVibeRuleGroup(
      "gym",
      [
        "hip-hop",
        "rap",
        "electronic",
        "dance",
        "house",
        "techno",
        "edm",
        "rock",
        "metal",
        "punk",
        "trap",
      ],
      [
        {
          combinator: "and",
          conditions: [
            { field: "playCount", operator: "gte", value: 5 },
            { field: "durationSeconds", operator: "lte", value: 270 },
          ],
          groups: [],
        },
      ],
    ),
    sortOrder: { field: "playCount", direction: "desc" },
    limit: 150,
  },
  "late-night": {
    id: "late-night",
    label: "Late Night",
    tagName: "late-night",
    subtitle: "After-hours mood, velvet grooves & midnight drives",
    coverPreset: "midnight",
    icon: "moon",
    ruleGroup: buildVibeRuleGroup(
      "late-night",
      [
        "r&b",
        "soul",
        "ambient",
        "lo-fi",
        "lofi",
        "jazz",
        "downtempo",
        "trip-hop",
        "synthwave",
        "chill",
        "indie",
      ],
      [
        {
          combinator: "and",
          conditions: [
            { field: "preference", operator: "equals", value: "liked" },
            { field: "durationSeconds", operator: "gte", value: 210 },
          ],
          groups: [],
        },
      ],
    ),
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: 150,
  },
  chill: {
    id: "chill",
    label: "Chill",
    tagName: "chill",
    subtitle: "Laid-back afternoons, warm acoustics & easy listening",
    coverPreset: "violet",
    icon: "coffee",
    ruleGroup: buildVibeRuleGroup("chill", [
      "chill",
      "ambient",
      "lo-fi",
      "lofi",
      "indie",
      "folk",
      "acoustic",
      "soul",
      "jazz",
      "r&b",
      "bossa",
    ]),
    sortOrder: { field: "addedAt", direction: "desc" },
    limit: 150,
  },
  hype: {
    id: "hype",
    label: "Hype",
    tagName: "hype",
    subtitle: "Peak-energy bangers, party starters & heavy hitters",
    coverPreset: "rose",
    icon: "flame",
    ruleGroup: buildVibeRuleGroup(
      "hype",
      [
        "hip-hop",
        "rap",
        "trap",
        "edm",
        "dance",
        "house",
        "pop",
        "rock",
        "metal",
        "punk",
        "electronic",
      ],
      [
        {
          combinator: "and",
          conditions: [
            { field: "preference", operator: "equals", value: "liked" },
            { field: "playCount", operator: "gte", value: 3 },
          ],
          groups: [],
        },
      ],
    ),
    sortOrder: { field: "playCount", direction: "desc" },
    limit: 150,
  },
};

/**
 * The exact 7 built-in Vibes in canonical display order.
 */
export const BUILT_IN_VIBES: readonly Vibe[] = VibeIdSchema.options.map(
  (id) => BUILT_IN_VIBE_MAP[id],
);

export function getBuiltInVibeById(id: VibeId): Vibe {
  return BUILT_IN_VIBE_MAP[id];
}

export function isVibeTagName(tagName: string): tagName is VibeId {
  return VibeIdSchema.safeParse(tagName).success;
}

/**
 * Returns the canonical VibeIds attached to a Track via its Tag list,
 * ordered according to BUILT_IN_VIBES.
 */
export function getTrackVibeIds(tags: readonly string[]): readonly VibeId[] {
  const tagSet = new Set(tags);
  const matched: VibeId[] = [];
  for (const vibe of BUILT_IN_VIBES) {
    if (tagSet.has(vibe.tagName)) {
      matched.push(vibe.id);
    }
  }
  return matched;
}
