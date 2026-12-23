import { z } from "zod";

/**
 * Exact 7 canonical built-in Vibe identifiers (also used as canonical lowercase Tag names).
 */
export const VIBE_IDS = ["car", "flight", "focus", "gym", "late-night", "chill", "hype"] as const;

export const VibeIdSchema = z.enum(VIBE_IDS);
export type VibeId = z.infer<typeof VibeIdSchema>;
