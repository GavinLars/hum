import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_ADMIN_USERNAME, DEFAULT_PROFILE_ID } from "@hum/domain";

const PROFILE_ACCOUNT_COLUMNS: readonly Readonly<{
  name: string;
  alterSql: string;
}>[] = [
  {
    name: "username",
    alterSql: "ALTER TABLE profiles ADD COLUMN username TEXT;",
  },
  {
    name: "password_hash",
    alterSql: "ALTER TABLE profiles ADD COLUMN password_hash TEXT;",
  },
  {
    name: "role",
    alterSql:
      "ALTER TABLE profiles ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member'));",
  },
  {
    name: "disabled_at",
    alterSql: "ALTER TABLE profiles ADD COLUMN disabled_at TEXT;",
  },
];

const ACCOUNT_AUTH_TABLES_AND_INDEXES_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_unique
  ON profiles(username COLLATE NOCASE)
  WHERE username IS NOT NULL;

CREATE TABLE IF NOT EXISTS account_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'Unknown Device',
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_account_sessions_token_hash
  ON account_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_account_sessions_profile_revoked
  ON account_sessions(profile_id, revoked_at);

CREATE TABLE IF NOT EXISTS invite_codes (
  id TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL,
  code_prefix TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_by_profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  CHECK (used_count <= max_uses)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_codes_code_hash
  ON invite_codes(code_hash);
CREATE INDEX IF NOT EXISTS idx_invite_codes_created_by_profile_id
  ON invite_codes(created_by_profile_id);
`;

/**
 * Migration `0021_account_auth_sessions_and_invites`: upgrades `profiles` in place
 * with account credentials/roles (`username`, `password_hash`, `role`, `disabled_at`),
 * promotes the existing default profile (`Gavin`) to `'admin'` with zero data loss,
 * and creates `account_sessions` and `invite_codes`.
 */
export function applyAccountAuthSessionsAndInvitesMigration(client: DatabaseSync): void {
  const existingColumns = new Set(
    client
      .prepare('PRAGMA table_info("profiles")')
      .all()
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );

  for (const column of PROFILE_ACCOUNT_COLUMNS) {
    if (!existingColumns.has(column.name)) {
      client.exec(column.alterSql);
    }
  }

  // Promote the existing default profile (is_default = 1 / id = 'default') to 'admin'.
  client
    .prepare("UPDATE profiles SET role = 'admin' WHERE is_default = 1 OR id = ?")
    .run(DEFAULT_PROFILE_ID);

  // Assign default admin username ('gavin') when unset, avoiding collisions if already taken.
  client
    .prepare(`
      UPDATE profiles
      SET username = COALESCE(username, ?)
      WHERE is_default = 1
        AND username IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM profiles p2
          WHERE p2.username = ? COLLATE NOCASE
            AND p2.id != profiles.id
        )
    `)
    .run(DEFAULT_ADMIN_USERNAME, DEFAULT_ADMIN_USERNAME);

  client.exec(ACCOUNT_AUTH_TABLES_AND_INDEXES_SQL);
}
