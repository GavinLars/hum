import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_PROFILE_ID, type EqBands } from "@hum/domain";

export interface PersonalDeviceEqProfileSeed {
  readonly id: string;
  readonly name: string;
  readonly bands: EqBands;
  readonly preampDb: number;
}

/**
 * Gavin's three personal device-tuned `ListeningProfile` curves (Ticket 082 / ADR 009).
 * Seeded strictly as non-built-in custom profiles (`is_built_in = 0`) onto Gavin's
 * configured `default` `Profile` only.
 */
export const GAVIN_PERSONAL_DEVICE_EQ_PROFILES: readonly PersonalDeviceEqProfileSeed[] = [
  {
    id: "personal-airpods-pro-3",
    name: "AirPods Pro 3",
    bands: { hz60: 1.0, hz230: -0.5, hz910: 0.5, hz3600: 1.2, hz14000: 1.8 },
    preampDb: -1.5,
  },
  {
    id: "personal-logitech-g-pro-x",
    name: "Logitech G Pro X Headset",
    bands: { hz60: 1.5, hz230: -2.0, hz910: 0.8, hz3600: 2.2, hz14000: 2.5 },
    preampDb: -2.0,
  },
  {
    id: "personal-2009-mercedes-slk300",
    name: "2009 Mercedes SLK300",
    bands: { hz60: 2.5, hz230: -2.2, hz910: 1.5, hz3600: 2.4, hz14000: 1.5 },
    preampDb: -2.0,
  },
] as const;

/**
 * Migration `0024_personal_device_eq_profiles`:
 * Idempotently inserts Gavin's 3 personal device-tuned `ListeningProfile`s (`is_built_in = 0`)
 * onto Gavin's configured `default` `Profile` only.
 *
 * Isolation & safety guarantees:
 * - Requires `id = 'default'` with `password_hash IS NOT NULL` (never seeds unclaimed generic
 *   fresh installs still awaiting `setup-admin`) AND `(lower(coalesce(username, '')) = 'gavin' OR lower(name) = 'gavin')`.
 * - Uses `INSERT OR IGNORE` only — never mutates any existing `ListeningProfile` row and never
 *   inserts onto any `'member'` account.
 */
export function applyPersonalDeviceEqProfilesMigration(client: DatabaseSync): void {
  const matchedProfile = client
    .prepare(
      `SELECT id
       FROM profiles
       WHERE id = ?
         AND role = 'admin'
         AND password_hash IS NOT NULL
         AND (lower(coalesce(username, '')) = 'gavin' OR lower(name) = 'gavin')`,
    )
    .get(DEFAULT_PROFILE_ID);

  if (!matchedProfile || matchedProfile.id !== DEFAULT_PROFILE_ID) {
    return;
  }

  const now = new Date().toISOString();
  const insertProfile = client.prepare(`
    INSERT OR IGNORE INTO listening_profiles (
      id, name, is_built_in, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, created_at, updated_at, profile_id
    ) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const seed of GAVIN_PERSONAL_DEVICE_EQ_PROFILES) {
    insertProfile.run(
      seed.id,
      seed.name,
      seed.bands.hz60,
      seed.bands.hz230,
      seed.bands.hz910,
      seed.bands.hz3600,
      seed.bands.hz14000,
      seed.preampDb,
      now,
      now,
      DEFAULT_PROFILE_ID,
    );
  }
}
