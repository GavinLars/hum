import { createRequire } from "node:module";
import type { DatabaseSync, DatabaseSyncOptions } from "node:sqlite";
import { BUILT_IN_LISTENING_PROFILES } from "@hum/domain";
import { SQLiteSyncDialect, getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { HUM_MIGRATIONS, runMigrations } from "./migrations.js";
import { humSchema } from "./schema.js";

type NodeSqliteModule = {
  readonly DatabaseSync: new (path: string, options?: DatabaseSyncOptions) => DatabaseSync;
};

const nodeRequire = createRequire(import.meta.url);

function openInMemorySqlite(): DatabaseSync {
  const sqliteMod = nodeRequire("node:sqlite") as NodeSqliteModule;
  return new sqliteMod.DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
}

function readStringField(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new TypeError(`Expected string column "${key}" in SQLite introspection row`);
  }
  return value;
}

function readNumberField(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value !== "number") {
    throw new TypeError(`Expected number column "${key}" in SQLite introspection row`);
  }
  return value;
}

function assertSchemaMatchesDrizzle(client: DatabaseSync, label: string): void {
  const dialect = new SQLiteSyncDialect();
  const drizzleTables = Object.values(humSchema).map((table) => getTableConfig(table));
  const expectedTableNames = drizzleTables.map((t) => t.name).sort();

  // Verify exact set of managed base tables (excluding migrations metadata, sqlite internals, and FTS5 shadow tables).
  const sqliteTables = client
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name != '__hum_migrations'
         AND name != 'tracks_fts'
         AND name NOT LIKE 'tracks_fts_%'
       ORDER BY name ASC`,
    )
    .all()
    .map((row) => readStringField(row, "name"));

  expect(sqliteTables, `${label}: managed tables mismatch`).toEqual(expectedTableNames);

  for (const tableConfig of drizzleTables) {
    const pragmaCols = client
      .prepare(`PRAGMA table_info("${tableConfig.name}")`)
      .all()
      .map((row) => ({
        name: readStringField(row, "name"),
        notNull: readNumberField(row, "notnull") === 1,
        pk: readNumberField(row, "pk") > 0,
      }));

    const expectedPrimaryKeys = new Set<string>();
    for (const col of tableConfig.columns) {
      if (col.primary) {
        expectedPrimaryKeys.add(col.name);
      }
    }
    for (const pk of tableConfig.primaryKeys) {
      for (const col of pk.columns) {
        expectedPrimaryKeys.add(col.name);
      }
    }

    const expectedCols = tableConfig.columns.map((col) => ({
      name: col.name,
      notNull: col.notNull,
      pk: expectedPrimaryKeys.has(col.name),
    }));

    expect(pragmaCols, `${label}: columns mismatch for table "${tableConfig.name}"`).toEqual(
      expectedCols,
    );

    // Compare declared indexes (names, uniqueness, and COLLATE NOCASE expressions).
    const sqliteIndexRows = client
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'index'
           AND tbl_name = ?
           AND sql IS NOT NULL
         ORDER BY name ASC`,
      )
      .all(tableConfig.name)
      .map((row) => ({
        name: readStringField(row, "name"),
        sql: readStringField(row, "sql"),
      }));

    const indexListRows = client
      .prepare(`PRAGMA index_list("${tableConfig.name}")`)
      .all()
      .map((row) => ({
        name: readStringField(row, "name"),
        unique: readNumberField(row, "unique") === 1,
      }));
    const uniqueByIndexName = new Map(indexListRows.map((row) => [row.name, row.unique]));

    const actualIndexes = sqliteIndexRows.map((row) => ({
      name: row.name,
      unique: uniqueByIndexName.get(row.name) ?? false,
      usesNocase: /COLLATE\s+NOCASE/i.test(row.sql),
    }));

    const expectedIndexes = tableConfig.indexes
      .map((idx) => {
        const usesNocase = idx.config.columns.some((col) => {
          if ("queryChunks" in col) {
            return /COLLATE\s+NOCASE/i.test(dialect.sqlToQuery(col).sql);
          }
          return false;
        });
        return {
          name: idx.config.name,
          unique: idx.config.unique,
          usesNocase,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    expect(actualIndexes, `${label}: indexes mismatch for table "${tableConfig.name}"`).toEqual(
      expectedIndexes,
    );
  }
}

describe("@hum/db Drizzle schema vs SQL migration parity", () => {
  it("matches every table, column, nullability, primary key, and index 1:1 after runMigrations", () => {
    const client = openInMemorySqlite();
    try {
      runMigrations(client);
      assertSchemaMatchesDrizzle(client, "fresh DB");
    } finally {
      client.close();
    }
  });

  it("keeps migration IDs unique, ordered, idempotent, and seeds identical built-in ListeningProfiles on both fresh and upgraded legacy DBs", () => {
    const ids = HUM_MIGRATIONS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);

    const expectedBuiltIns = BUILT_IN_LISTENING_PROFILES.map((seed) => ({
      id: seed.id,
      name: seed.name,
    })).sort((a, b) => a.id.localeCompare(b.id));

    // 1. Fresh DB migration + idempotency
    const freshClient = openInMemorySqlite();
    try {
      const firstRun = runMigrations(freshClient);
      expect(firstRun.appliedIds).toEqual(ids);
      const secondRun = runMigrations(freshClient);
      expect(secondRun.appliedIds).toEqual([]);
      expect(secondRun.totalApplied).toBe(ids.length);

      const freshProfiles = freshClient
        .prepare("SELECT id, name FROM listening_profiles WHERE is_built_in = 1 ORDER BY id ASC")
        .all()
        .map((row) => ({
          id: readStringField(row, "id"),
          name: readStringField(row, "name"),
        }));
      expect(freshProfiles).toEqual(expectedBuiltIns);
    } finally {
      freshClient.close();
    }

    // 2. Upgraded legacy DB (simulating an existing DB that stopped at 0005 with the original 5 profiles)
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id > "0005_equalizer") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-01-01T00:00:00.000Z");
      }

      // Revert built-in profiles to the pre-Ticket-020 5-profile state ("Headphones", no AirPods / Phone Speaker).
      legacyClient.exec(`
        DELETE FROM listening_profiles WHERE id IN ('builtin-airpods', 'builtin-phone-speaker');
        UPDATE listening_profiles SET name = 'Headphones' WHERE id = 'builtin-headphones';
      `);

      // Seed a legacy library root, track, and pre-0010 lrclib lyrics row to verify
      // table-rebuild migration 0010_manual_lyrics_source preserves data and enables source = 'manual'.
      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('legacy-root', 'Legacy Music', '/music', 'watched', '2026-01-01T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES (
          'legacy-track', 'legacy-root', 'demo.opus', 'hash-legacy', 'opus', 180,
          1024, 1700000000000, 'Legacy Track', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
        );
        INSERT INTO track_lyrics (track_id, source, plain_lyrics, synced_lrc, status, fetched_at)
        VALUES (
          'legacy-track', 'lrclib', 'Legacy line', '[00:01.00]Legacy line', 'found', '2026-01-01T00:00:00.000Z'
        );
        INSERT INTO smart_playlists (
          id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at
        ) VALUES (
          'sp-unheard-canonical', 'Unheard Gems', '{"combinator":"and","conditions":[{"field":"playCount","operator":"equals","value":0}],"groups":[]}',
          'random', 'desc', 50, '2026-12-18T19:13:14.763Z', '2026-12-18T19:13:14.763Z'
        );
        INSERT INTO smart_playlists (
          id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at
        ) VALUES (
          'sp-unheard-duplicate', ' unheard gems ', '{"combinator":"and","conditions":[{"field":"playCount","operator":"equals","value":0}],"groups":[]}',
          'random', 'desc', NULL, '2026-12-20T02:45:30.870Z', '2026-12-20T02:45:30.870Z'
        );
      `);

      const upgradeRun = runMigrations(legacyClient);
      expect(upgradeRun.appliedIds.length).toBeGreaterThan(0);

      // Verify upgraded legacy DB matches Drizzle schema 1:1 (columns, nullability, PKs, and indexes).
      assertSchemaMatchesDrizzle(legacyClient, "upgraded legacy DB");

      // Confirm 0012_deduplicate_smart_playlists keeps only the single canonical earliest Unheard Gems
      // and enforces per-profile case-insensitive uniqueness on upgraded DBs.
      const unheardRows = legacyClient
        .prepare(
          "SELECT id, name, track_limit, profile_id FROM smart_playlists WHERE LOWER(TRIM(name)) = 'unheard gems'",
        )
        .all();
      expect(unheardRows).toEqual([
        {
          id: "sp-unheard-canonical",
          name: "Unheard Gems",
          track_limit: 50,
          profile_id: "default",
        },
      ]);
      expect(() =>
        legacyClient.exec(`
          INSERT INTO smart_playlists (
            id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at, profile_id
          ) VALUES (
            'sp-unheard-dup-2', 'unheard gems', '{"combinator":"and","conditions":[],"groups":[]}',
            'random', 'desc', NULL, '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z', 'default'
          );
        `),
      ).toThrow();

      // Confirm 0011_track_disc_number added disc_number column on upgraded DBs.
      legacyClient.exec("UPDATE tracks SET disc_number = 2 WHERE id = 'legacy-track';");
      const discRow = legacyClient
        .prepare("SELECT disc_number FROM tracks WHERE id = 'legacy-track'")
        .get();
      expect(discRow).toEqual({ disc_number: 2 });

      const upgradedProfiles = legacyClient
        .prepare("SELECT id, name FROM listening_profiles WHERE is_built_in = 1 ORDER BY id ASC")
        .all()
        .map((row) => ({
          id: readStringField(row, "id"),
          name: readStringField(row, "name"),
        }));
      expect(upgradedProfiles).toEqual(expectedBuiltIns);

      const upgradedPlaylistTables = legacyClient
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name IN ('playlists', 'playlist_tracks')
           ORDER BY name ASC`,
        )
        .all()
        .map((row) => readStringField(row, "name"));
      expect(upgradedPlaylistTables).toEqual(["playlist_tracks", "playlists"]);

      const preservedLyrics = legacyClient
        .prepare("SELECT source, plain_lyrics FROM track_lyrics WHERE track_id = 'legacy-track'")
        .get();
      expect(preservedLyrics).toEqual({ source: "lrclib", plain_lyrics: "Legacy line" });

      // Confirm 0010_manual_lyrics_source updated the CHECK constraint to accept 'manual'.
      legacyClient.exec(`
        UPDATE track_lyrics
        SET source = 'manual', plain_lyrics = 'Edited line'
        WHERE track_id = 'legacy-track';
      `);
      const updatedLyrics = legacyClient
        .prepare("SELECT source, plain_lyrics FROM track_lyrics WHERE track_id = 'legacy-track'")
        .get();
      expect(updatedLyrics).toEqual({ source: "manual", plain_lyrics: "Edited line" });

      // Confirm 0013_artist_top_tracks created artist_top_tracks with PK and state CHECK constraints on upgraded DBs.
      legacyClient.exec(`
        INSERT INTO artist_top_tracks (artist_key, rank, track_title_normalized, raw_title, source, fetched_at)
        VALUES ('taylor swift', 1, 'cruel summer', 'Cruel Summer', 'deezer', '2026-12-21T00:00:00.000Z');
        INSERT INTO artist_top_tracks (artist_key, rank, track_title_normalized, raw_title, source, fetched_at)
        VALUES ('unknown local band', 0, '', '', 'not_found', '2026-12-21T00:00:00.000Z');
      `);
      const cachedTopRows = legacyClient
        .prepare(
          "SELECT artist_key, rank, track_title_normalized, source FROM artist_top_tracks ORDER BY artist_key ASC, rank ASC",
        )
        .all();
      expect(cachedTopRows).toEqual([
        {
          artist_key: "taylor swift",
          rank: 1,
          track_title_normalized: "cruel summer",
          source: "deezer",
        },
        {
          artist_key: "unknown local band",
          rank: 0,
          track_title_normalized: "",
          source: "not_found",
        },
      ]);
      expect(() =>
        legacyClient.exec(`
          INSERT INTO artist_top_tracks (artist_key, rank, track_title_normalized, raw_title, source, fetched_at)
          VALUES ('bad', 1, 'bad', 'Bad', 'not_found', '2026-12-21T00:00:00.000Z');
        `),
      ).toThrow();

      // Confirm 0014_family_mode_and_clean_variants added content_rating/source columns with defaults
      // and created clean_variants with strict CHECK constraints on upgraded DBs.
      const legacyRatingRow = legacyClient
        .prepare(
          "SELECT content_rating, content_rating_source FROM tracks WHERE id = 'legacy-track'",
        )
        .get();
      expect(legacyRatingRow).toEqual({
        content_rating: "unknown",
        content_rating_source: "unknown",
      });

      legacyClient.exec(`
        UPDATE tracks
        SET content_rating = 'explicit', content_rating_source = 'tag'
        WHERE id = 'legacy-track';
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at, content_rating, content_rating_source
        ) VALUES (
          'legacy-clean-track', 'legacy-root', 'demo-clean.opus', 'hash-clean', 'opus', 180,
          1024, 1700000000000, 'Legacy Track (Clean)', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
          'clean', 'manual'
        );
        INSERT INTO clean_variants (track_id, kind, linked_track_id, generated_audio_path, created_at, updated_at)
        VALUES ('legacy-track', 'linked_track', 'legacy-clean-track', NULL, '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
      `);

      const variantRow = legacyClient
        .prepare(
          "SELECT track_id, kind, linked_track_id, generated_audio_path FROM clean_variants WHERE track_id = 'legacy-track'",
        )
        .get();
      expect(variantRow).toEqual({
        track_id: "legacy-track",
        kind: "linked_track",
        linked_track_id: "legacy-clean-track",
        generated_audio_path: null,
      });

      // Reject invalid content_rating & content_rating_source enum values
      expect(() =>
        legacyClient.exec("UPDATE tracks SET content_rating = 'pg13' WHERE id = 'legacy-track';"),
      ).toThrow();
      expect(() =>
        legacyClient.exec(
          "UPDATE tracks SET content_rating_source = 'ai' WHERE id = 'legacy-track';",
        ),
      ).toThrow();
      // Reject self-referencing linked_track_id, mixed payloads, or blank generated_audio_path
      expect(() =>
        legacyClient.exec(`
          INSERT INTO clean_variants (track_id, kind, linked_track_id, generated_audio_path, created_at, updated_at)
          VALUES ('legacy-clean-track', 'linked_track', 'legacy-clean-track', NULL, '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO clean_variants (track_id, kind, linked_track_id, generated_audio_path, created_at, updated_at)
          VALUES ('legacy-clean-track', 'generated_audio', 'legacy-track', 'clean.opus', '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO clean_variants (track_id, kind, linked_track_id, generated_audio_path, created_at, updated_at)
          VALUES ('legacy-clean-track', 'generated_audio', NULL, '   ', '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
        `),
      ).toThrow();

      // Confirm ON DELETE CASCADE removes clean_variants row when its linked_track_id is deleted,
      // and confirm valid generated_audio insertion succeeds cleanly on upgraded DBs.
      legacyClient.exec("DELETE FROM tracks WHERE id = 'legacy-clean-track';");
      const cascadedRow = legacyClient
        .prepare("SELECT track_id FROM clean_variants WHERE track_id = 'legacy-track'")
        .get();
      expect(cascadedRow).toBeUndefined();

      legacyClient.exec(`
        INSERT INTO clean_variants (track_id, kind, linked_track_id, generated_audio_path, created_at, updated_at)
        VALUES ('legacy-track', 'generated_audio', NULL, 'legacy-track.opus', '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
      `);
      const generatedVariantRow = legacyClient
        .prepare(
          "SELECT track_id, kind, linked_track_id, generated_audio_path FROM clean_variants WHERE track_id = 'legacy-track'",
        )
        .get();
      expect(generatedVariantRow).toEqual({
        track_id: "legacy-track",
        kind: "generated_audio",
        linked_track_id: null,
        generated_audio_path: "legacy-track.opus",
      });
    } finally {
      legacyClient.close();
    }
  });

  it("migrates pre-0015 personal data to the default Gavin profile with zero data loss and enforces multi-profile constraints", () => {
    const client = openInMemorySqlite();
    try {
      client.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = client.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0015_multi_user_profiles") {
          break;
        }
        if (migration.apply) {
          migration.apply(client);
        } else {
          client.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-21T00:00:00.000Z");
      }

      // Seed comprehensive pre-0015 personal data across all personal tables.
      client.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-1', 'Music', '/music', 'watched', '2026-01-01T00:00:00.000Z');

        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, artist, album, preference, play_count, added_at, updated_at
        ) VALUES
          ('trk-liked', 'root-1', 'a.opus', 'h1', 'opus', 200, 1000, 1000, 'Liked Anthem', 'Artist A', 'Album A', 'liked', 5, '2026-01-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z'),
          ('trk-disliked', 'root-1', 'b.opus', 'h2', 'opus', 180, 1000, 1001, 'Disliked Skip', 'Artist B', 'Album B', 'disliked', 1, '2026-01-01T00:00:00.000Z', '2026-06-02T00:00:00.000Z'),
          ('trk-neutral', 'root-1', 'c.opus', 'h3', 'opus', 220, 1000, 1002, 'Neutral Cut', 'Artist C', 'Album C', 'neutral', 0, '2026-01-01T00:00:00.000Z', '2026-06-03T00:00:00.000Z');

        INSERT INTO playlists (id, name, description, cover_style, created_at, updated_at)
        VALUES ('pl-1', 'Gavin Road Trip', 'Highway jams', 'mosaic', '2026-05-01T00:00:00.000Z', '2026-05-02T00:00:00.000Z');

        INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
        VALUES ('pl-1', 'trk-liked', 0, '2026-05-01T00:00:00.000Z');

        INSERT INTO smart_playlists (
          id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at
        ) VALUES (
          'sp-1', 'Liked Gems', '{"combinator":"and","conditions":[{"field":"preference","operator":"equals","value":"liked"}],"groups":[]}',
          'addedAt', 'desc', 50, '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z'
        );

        INSERT INTO play_events (id, track_id, played_at, listened_seconds, completed)
        VALUES ('pe-1', 'trk-liked', '2026-06-10T12:00:00.000Z', 195, 1);

        INSERT INTO listening_profiles (
          id, name, is_built_in, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, created_at, updated_at
        ) VALUES (
          'lp-custom', 'Studio Desk', 0, 2, -1, 0, 1.5, 2, -1, '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z'
        );

        INSERT INTO track_eq_overrides (
          track_id, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, updated_at
        ) VALUES (
          'trk-liked', 3, 0, -0.5, 1, 2, -1.5, '2026-06-05T00:00:00.000Z'
        );

        INSERT INTO settings (key, value, updated_at) VALUES
          ('library.familyMode', 'true', '2026-06-01T00:00:00.000Z'),
          ('library.hideLiveRecordings', 'true', '2026-06-01T00:00:00.000Z');
      `);

      const result = runMigrations(client);
      expect(result.appliedIds).toContain("0015_multi_user_profiles");
      // Foreign key enforcement must remain ON after table-rebuild migration 0015.
      expect(client.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      assertSchemaMatchesDrizzle(client, "upgraded 0014 -> 0015 DB");

      // Default Gavin profile created
      const defaultProfile = client
        .prepare(
          "SELECT id, name, avatar_color, pin_hash, is_default FROM profiles WHERE id = 'default'",
        )
        .get();
      expect(defaultProfile).toEqual({
        id: "default",
        name: "Gavin",
        avatar_color: "indigo",
        pin_hash: null,
        is_default: 1,
      });

      // Preferences migrated with zero loss (non-neutral rows)
      const migratedPrefs = client
        .prepare(
          "SELECT profile_id, track_id, preference FROM profile_track_preferences ORDER BY track_id ASC",
        )
        .all();
      expect(migratedPrefs).toEqual([
        { profile_id: "default", track_id: "trk-disliked", preference: "disliked" },
        { profile_id: "default", track_id: "trk-liked", preference: "liked" },
      ]);

      // Settings migrated from global settings table into profile_settings
      const migratedSettings = client
        .prepare(
          "SELECT profile_id, family_mode, hide_live_recordings, crossfade_seconds, smart_crossfade FROM profile_settings WHERE profile_id = 'default'",
        )
        .get();
      expect(migratedSettings).toEqual({
        profile_id: "default",
        family_mode: 1,
        hide_live_recordings: 1,
        crossfade_seconds: 0,
        smart_crossfade: 1,
      });

      // Playlists, SmartPlaylists, PlayEvents, ListeningProfiles, TrackEqOverrides all preserved under 'default'
      expect(
        client.prepare("SELECT id, profile_id FROM playlists WHERE id = 'pl-1'").get(),
      ).toEqual({ id: "pl-1", profile_id: "default" });
      expect(
        client
          .prepare(
            "SELECT playlist_id, track_id, position FROM playlist_tracks WHERE playlist_id = 'pl-1'",
          )
          .all(),
      ).toEqual([{ playlist_id: "pl-1", track_id: "trk-liked", position: 0 }]);
      expect(
        client.prepare("SELECT id, profile_id FROM smart_playlists WHERE id = 'sp-1'").get(),
      ).toEqual({ id: "sp-1", profile_id: "default" });
      expect(
        client.prepare("SELECT id, profile_id FROM play_events WHERE id = 'pe-1'").get(),
      ).toEqual({ id: "pe-1", profile_id: "default" });
      expect(
        client
          .prepare("SELECT id, profile_id FROM listening_profiles WHERE id = 'lp-custom'")
          .get(),
      ).toEqual({ id: "lp-custom", profile_id: "default" });
      expect(
        client
          .prepare(
            "SELECT profile_id, track_id, hz_60, preamp_db FROM track_eq_overrides WHERE track_id = 'trk-liked'",
          )
          .get(),
      ).toEqual({
        profile_id: "default",
        track_id: "trk-liked",
        hz_60: 3,
        preamp_db: -1.5,
      });

      // Second profile can hold independent TrackEqOverride, SmartPlaylist name, and ListeningProfile name,
      // and deleting it cascades cleanly without touching shared tracks.
      client.exec(`
        INSERT INTO profiles (id, name, avatar_color, pin_hash, is_default, created_at, updated_at)
        VALUES ('brother', 'Brother', 'emerald', NULL, 0, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

        INSERT INTO track_eq_overrides (profile_id, track_id, hz_60, preamp_db, updated_at)
        VALUES ('brother', 'trk-liked', -2, 1, '2026-12-22T00:00:00.000Z');

        INSERT INTO smart_playlists (
          id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at, profile_id
        ) VALUES (
          'sp-brother', 'Liked Gems', '{"combinator":"and","conditions":[],"groups":[]}',
          'addedAt', 'desc', 50, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', 'brother'
        );

        INSERT INTO listening_profiles (
          id, name, is_built_in, hz_60, created_at, updated_at, profile_id
        ) VALUES (
          'lp-brother', 'Studio Desk', 0, -1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', 'brother'
        );

        INSERT INTO playlists (id, name, description, cover_style, created_at, updated_at, profile_id)
        VALUES ('pl-brother', 'Brother Mix', '', 'mosaic', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', 'brother');

        INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
        VALUES ('pl-brother', 'trk-liked', 0, '2026-12-22T00:00:00.000Z');
      `);

      client.exec("DELETE FROM profiles WHERE id = 'brother';");

      // Brother's personal rows (including chained playlist -> playlist_tracks) cascaded away,
      // while Gavin's rows and shared tracks remain intact.
      expect(
        client
          .prepare("SELECT COUNT(*) AS c FROM playlist_tracks WHERE playlist_id = 'pl-brother'")
          .get(),
      ).toEqual({ c: 0 });
      expect(
        client
          .prepare("SELECT COUNT(*) AS c FROM playlist_tracks WHERE playlist_id = 'pl-1'")
          .get(),
      ).toEqual({ c: 1 });
      expect(
        client
          .prepare("SELECT COUNT(*) AS c FROM track_eq_overrides WHERE profile_id = 'brother'")
          .get(),
      ).toEqual({ c: 0 });
      expect(
        client
          .prepare("SELECT COUNT(*) AS c FROM smart_playlists WHERE profile_id = 'brother'")
          .get(),
      ).toEqual({ c: 0 });
      expect(
        client
          .prepare("SELECT COUNT(*) AS c FROM listening_profiles WHERE profile_id = 'brother'")
          .get(),
      ).toEqual({ c: 0 });
      expect(client.prepare("SELECT COUNT(*) AS c FROM tracks").get()).toEqual({ c: 3 });
      expect(
        client
          .prepare("SELECT COUNT(*) AS c FROM track_eq_overrides WHERE profile_id = 'default'")
          .get(),
      ).toEqual({ c: 1 });
    } finally {
      client.close();
    }
  });

  it("extends track_audio_analysis with AudioFeatures columns and CHECK constraints on both fresh and upgraded DBs", () => {
    function assertAudioFeaturesCheckConstraints(client: DatabaseSync, trackId: string): void {
      // Valid full python_dsp feature payload succeeds
      client.exec(`
        UPDATE track_audio_analysis
        SET bpm = 128.5,
            musical_key = '8A',
            energy = 0.82,
            valence = 0.64,
            intro_silence_ms = 250,
            outro_silence_ms = 1400,
            features_source = 'python_dsp'
        WHERE track_id = '${trackId}';
      `);

      const saved = client
        .prepare(
          "SELECT bpm, musical_key, energy, valence, intro_silence_ms, outro_silence_ms, features_source FROM track_audio_analysis WHERE track_id = ?",
        )
        .get(trackId);
      expect(saved).toEqual({
        bpm: 128.5,
        musical_key: "8A",
        energy: 0.82,
        valence: 0.64,
        intro_silence_ms: 250,
        outro_silence_ms: 1400,
        features_source: "python_dsp",
      });

      // Boundary values 0 and 1 for energy/valence and 0 for silence ms succeed
      client.exec(`
        UPDATE track_audio_analysis
        SET bpm = 60,
            musical_key = '12B',
            energy = 0,
            valence = 1,
            intro_silence_ms = 0,
            outro_silence_ms = 0,
            features_source = 'heuristic'
        WHERE track_id = '${trackId}';
      `);

      // Invalid bpm (<= 0) rejected
      expect(() =>
        client.exec(`UPDATE track_audio_analysis SET bpm = 0 WHERE track_id = '${trackId}';`),
      ).toThrow();
      expect(() =>
        client.exec(`UPDATE track_audio_analysis SET bpm = -95 WHERE track_id = '${trackId}';`),
      ).toThrow();

      // Invalid Camelot musical_key rejected
      expect(() =>
        client.exec(
          `UPDATE track_audio_analysis SET musical_key = '13A' WHERE track_id = '${trackId}';`,
        ),
      ).toThrow();
      expect(() =>
        client.exec(
          `UPDATE track_audio_analysis SET musical_key = 'C major' WHERE track_id = '${trackId}';`,
        ),
      ).toThrow();

      // Out-of-range energy / valence (< 0 or > 1) rejected
      expect(() =>
        client.exec(
          `UPDATE track_audio_analysis SET energy = -0.01 WHERE track_id = '${trackId}';`,
        ),
      ).toThrow();
      expect(() =>
        client.exec(`UPDATE track_audio_analysis SET energy = 1.01 WHERE track_id = '${trackId}';`),
      ).toThrow();
      expect(() =>
        client.exec(
          `UPDATE track_audio_analysis SET valence = -0.1 WHERE track_id = '${trackId}';`,
        ),
      ).toThrow();
      expect(() =>
        client.exec(`UPDATE track_audio_analysis SET valence = 1.2 WHERE track_id = '${trackId}';`),
      ).toThrow();

      // Negative intro/outro silence ms rejected
      expect(() =>
        client.exec(
          `UPDATE track_audio_analysis SET intro_silence_ms = -1 WHERE track_id = '${trackId}';`,
        ),
      ).toThrow();
      expect(() =>
        client.exec(
          `UPDATE track_audio_analysis SET outro_silence_ms = -50 WHERE track_id = '${trackId}';`,
        ),
      ).toThrow();

      // Invalid features_source rejected
      expect(() =>
        client.exec(
          `UPDATE track_audio_analysis SET features_source = 'manual' WHERE track_id = '${trackId}';`,
        ),
      ).toThrow();
    }

    // 1. Fresh DB
    const freshClient = openInMemorySqlite();
    try {
      runMigrations(freshClient);
      assertSchemaMatchesDrizzle(freshClient, "fresh 0017 DB");
      freshClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-fresh', 'Music', '/music', 'watched', '2026-12-22T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES (
          'trk-fresh', 'root-fresh', 'track.opus', 'h-fresh', 'opus', 210,
          1000, 1000, 'Fresh Track', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
        );
        INSERT INTO track_audio_analysis (
          track_id, integrated_lufs, recommended_preamp_db, hz60, hz230, hz910, hz3600, hz14000, analyzed_at
        ) VALUES (
          'trk-fresh', -12.4, 1.4, 0.5, 0, 0, -0.5, -0.8, '2026-12-22T00:00:00.000Z'
        );
      `);
      assertAudioFeaturesCheckConstraints(freshClient, "trk-fresh");
    } finally {
      freshClient.close();
    }

    // 2. Upgraded pre-0017 DB preserving existing track_audio_analysis rows
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0017_audio_features") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-22T00:00:00.000Z");
      }

      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-pre17', 'Music', '/music', 'watched', '2026-12-22T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES (
          'trk-pre17', 'root-pre17', 'legacy.opus', 'h-pre17', 'opus', 195,
          1000, 1000, 'Pre-0017 Track', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
        );
        INSERT INTO track_audio_analysis (
          track_id, integrated_lufs, recommended_preamp_db, hz60, hz230, hz910, hz3600, hz14000, analyzed_at
        ) VALUES (
          'trk-pre17', -15.2, 4.2, 1.2, 0.3, 0, -0.4, -0.9, '2026-12-20T00:00:00.000Z'
        );
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toContain("0017_audio_features");
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0016 -> latest DB");

      // Pre-existing loudness/Auto-EQ values survived with NULL AudioFeatures columns
      const preserved = legacyClient
        .prepare(
          "SELECT integrated_lufs, recommended_preamp_db, hz60, bpm, musical_key, energy, valence, intro_silence_ms, outro_silence_ms, features_source FROM track_audio_analysis WHERE track_id = 'trk-pre17'",
        )
        .get();
      expect(preserved).toEqual({
        integrated_lufs: -15.2,
        recommended_preamp_db: 4.2,
        hz60: 1.2,
        bpm: null,
        musical_key: null,
        energy: null,
        valence: null,
        intro_silence_ms: null,
        outro_silence_ms: null,
        features_source: null,
      });

      assertAudioFeaturesCheckConstraints(legacyClient, "trk-pre17");
    } finally {
      legacyClient.close();
    }
  });

  it("adds track_tags.source and track_vibe_overrides with CHECK constraints and cascades on both fresh and upgraded DBs", () => {
    function assertAutoVibeConstraints(client: DatabaseSync, trackId: string): void {
      // Valid 'auto' and 'manual' track_tags source values succeed
      client.exec(`
        INSERT OR IGNORE INTO tags (id, name, created_at)
        VALUES ('tag-gym', 'gym', '2026-12-22T00:00:00.000Z');
        INSERT INTO track_tags (track_id, tag_id, created_at, source)
        VALUES ('${trackId}', 'tag-gym', '2026-12-22T00:00:00.000Z', 'auto');
      `);
      expect(
        client
          .prepare("SELECT source FROM track_tags WHERE track_id = ? AND tag_id = 'tag-gym'")
          .get(trackId),
      ).toEqual({ source: "auto" });

      // Invalid track_tags source rejected
      expect(() =>
        client.exec(
          `UPDATE track_tags SET source = 'ai' WHERE track_id = '${trackId}' AND tag_id = 'tag-gym';`,
        ),
      ).toThrow();

      // Valid pinned & suppressed overrides succeed
      client.exec(`
        INSERT INTO track_vibe_overrides (track_id, vibe_slug, state, updated_at)
        VALUES
          ('${trackId}', 'gym', 'suppressed', '2026-12-22T00:00:00.000Z'),
          ('${trackId}', 'car', 'pinned', '2026-12-22T00:00:00.000Z');
      `);
      const overrides = client
        .prepare(
          "SELECT vibe_slug, state FROM track_vibe_overrides WHERE track_id = ? ORDER BY vibe_slug ASC",
        )
        .all(trackId);
      expect(overrides).toEqual([
        { vibe_slug: "car", state: "pinned" },
        { vibe_slug: "gym", state: "suppressed" },
      ]);

      // Invalid vibe_slug and state rejected
      expect(() =>
        client.exec(`
          INSERT INTO track_vibe_overrides (track_id, vibe_slug, state, updated_at)
          VALUES ('${trackId}', 'party', 'pinned', '2026-12-22T00:00:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        client.exec(`
          INSERT INTO track_vibe_overrides (track_id, vibe_slug, state, updated_at)
          VALUES ('${trackId}', 'chill', 'ignored', '2026-12-22T00:00:00.000Z');
        `),
      ).toThrow();

      // Deleting the track cascades track_vibe_overrides rows cleanly
      client.exec(`DELETE FROM tracks WHERE id = '${trackId}';`);
      expect(
        client
          .prepare("SELECT COUNT(*) AS c FROM track_vibe_overrides WHERE track_id = ?")
          .get(trackId),
      ).toEqual({ c: 0 });
    }

    // 1. Fresh DB
    const freshClient = openInMemorySqlite();
    try {
      runMigrations(freshClient);
      assertSchemaMatchesDrizzle(freshClient, "fresh 0018 DB");
      freshClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-fresh-18', 'Music', '/music', 'watched', '2026-12-22T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES (
          'trk-fresh-18', 'root-fresh-18', 'fresh.opus', 'h-fresh-18', 'opus', 200,
          1000, 1000, 'Fresh 0018 Track', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
        );
      `);
      assertAutoVibeConstraints(freshClient, "trk-fresh-18");
    } finally {
      freshClient.close();
    }

    // 2. Upgraded pre-0018 DB preserving pre-existing track_tags rows with default source = 'manual'
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0018_auto_vibe_tags") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-22T00:00:00.000Z");
      }

      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-pre18', 'Music', '/music', 'watched', '2026-12-22T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES (
          'trk-pre18', 'root-pre18', 'legacy.opus', 'h-pre18', 'opus', 205,
          1000, 1000, 'Pre-0018 Track', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
        );
        INSERT INTO tags (id, name, created_at)
        VALUES ('tag-chill', 'chill', '2026-12-20T00:00:00.000Z');
        INSERT INTO track_tags (track_id, tag_id, created_at)
        VALUES ('trk-pre18', 'tag-chill', '2026-12-20T00:00:00.000Z');
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toEqual([
        "0018_auto_vibe_tags",
        "0019_audio_analysis_loudness_flag",
        "0020_dj_feedback",
        "0020a_play_event_dedup",
        "0020b_feedback_notes",
        "0021_account_auth_sessions_and_invites",
        "0022_artist_media",
        "0023_lyrics_sync_offset",
        "0024_personal_device_eq_profiles",
      ]);
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0017 -> latest DB");

      // Pre-existing track_tags row defaults to 'manual'
      expect(
        legacyClient
          .prepare(
            "SELECT source FROM track_tags WHERE track_id = 'trk-pre18' AND tag_id = 'tag-chill'",
          )
          .get(),
      ).toEqual({ source: "manual" });

      assertAutoVibeConstraints(legacyClient, "trk-pre18");
    } finally {
      legacyClient.close();
    }
  });

  it("backfills loudness_analyzed = 0 for heuristic placeholder rows on 0019 upgrade while preserving real FFmpeg rows and metadata_cleanup_batches", () => {
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0019_audio_analysis_loudness_flag") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-22T00:00:00.000Z");
      }

      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-pre19', 'Music', '/music', 'watched', '2026-12-22T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES
          ('trk-placeholder', 'root-pre19', 'a.opus', 'ha', 'opus', 200, 1000, 1000, 'Placeholder', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
          ('trk-real-lufs', 'root-pre19', 'b.opus', 'hb', 'opus', 200, 1000, 1001, 'Real LUFS', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

        INSERT INTO track_audio_analysis (
          track_id, integrated_lufs, recommended_preamp_db, hz60, hz230, hz910, hz3600, hz14000,
          analyzed_at, bpm, energy, valence, features_source
        ) VALUES
          ('trk-placeholder', -11, 0, 0, 0, 0, 0, 0, '2026-12-22T00:00:00.000Z', 120, 0.7, 0.6, 'heuristic'),
          ('trk-real-lufs', -15.4, 4.4, 1.1, 0.2, 0, -0.3, -0.6, '2026-12-22T00:00:00.000Z', 120, 0.7, 0.6, 'heuristic');

        INSERT INTO metadata_cleanup_batches (
          id, summary, before_json, applied_at
        ) VALUES (
          'batch-1', 'Artist Cleanup', '[]', '2026-12-22T00:00:00.000Z'
        );
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toEqual([
        "0019_audio_analysis_loudness_flag",
        "0020_dj_feedback",
        "0020a_play_event_dedup",
        "0020b_feedback_notes",
        "0021_account_auth_sessions_and_invites",
        "0022_artist_media",
        "0023_lyrics_sync_offset",
        "0024_personal_device_eq_profiles",
      ]);
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0018 -> latest DB");

      expect(
        legacyClient
          .prepare("SELECT loudness_analyzed FROM track_audio_analysis WHERE track_id = ?")
          .get("trk-placeholder"),
      ).toEqual({ loudness_analyzed: 0 });
      expect(
        legacyClient
          .prepare("SELECT loudness_analyzed FROM track_audio_analysis WHERE track_id = ?")
          .get("trk-real-lufs"),
      ).toEqual({ loudness_analyzed: 1 });
      expect(
        legacyClient
          .prepare("SELECT id, summary FROM metadata_cleanup_batches WHERE id = ?")
          .get("batch-1"),
      ).toEqual({ id: "batch-1", summary: "Artist Cleanup" });

      // CHECK constraint rejects non-boolean loudness_analyzed values
      expect(() =>
        legacyClient.exec(
          "UPDATE track_audio_analysis SET loudness_analyzed = 2 WHERE track_id = 'trk-real-lufs';",
        ),
      ).toThrow();
    } finally {
      legacyClient.close();
    }
  });

  it("upgrades pre-0020 DB to 0020_dj_feedback with full Drizzle parity, CHECK constraints, Profile CASCADE, and Track SET NULL", () => {
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0020_dj_feedback") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-22T00:00:00.000Z");
      }

      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-pre20', 'Music', '/music', 'watched', '2026-12-22T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES (
          'trk-pre20', 'root-pre20', 'dj.opus', 'h-dj', 'opus', 210,
          1000, 1000, 'DJ Track', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
        );
        INSERT INTO profiles (id, name, avatar_color, is_default, created_at, updated_at)
        VALUES ('prof-guest', 'Guest', 'emerald', 0, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toEqual([
        "0020_dj_feedback",
        "0020a_play_event_dedup",
        "0020b_feedback_notes",
        "0021_account_auth_sessions_and_invites",
        "0022_artist_media",
        "0023_lyrics_sync_offset",
        "0024_personal_device_eq_profiles",
      ]);
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0019 -> 0021 DB");

      // Valid feedback rows insert cleanly
      legacyClient.exec(`
        INSERT INTO dj_feedback (id, profile_id, chapter_kind, vibe_slug, artist, genre, track_id, event, created_at)
        VALUES
          ('fb-default', 'default', 'time_of_day_vibe', 'late-night', 'Artist A', 'ambient', 'trk-pre20', 'completed', '2026-12-22T20:00:00.000Z'),
          ('fb-guest', 'prof-guest', 'energy_lift', 'hype', 'Artist B', 'electronic', 'trk-pre20', 'early_skip', '2026-12-22T20:01:00.000Z');
      `);

      // CHECK constraints reject invalid chapter_kind, vibe_slug, and event
      expect(() =>
        legacyClient.exec(`
          INSERT INTO dj_feedback (id, profile_id, chapter_kind, event, created_at)
          VALUES ('fb-bad-kind', 'default', 'unknown_chapter', 'completed', '2026-12-22T20:02:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO dj_feedback (id, profile_id, chapter_kind, vibe_slug, event, created_at)
          VALUES ('fb-bad-vibe', 'default', 'time_of_day_vibe', 'party', 'completed', '2026-12-22T20:02:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO dj_feedback (id, profile_id, chapter_kind, event, created_at)
          VALUES ('fb-bad-event', 'default', 'heavy_rotation', 'thumbs_down', '2026-12-22T20:02:00.000Z');
        `),
      ).toThrow();

      // Deleting a Track sets dj_feedback.track_id = NULL without losing taste feedback
      legacyClient.exec("DELETE FROM tracks WHERE id = 'trk-pre20';");
      expect(
        legacyClient
          .prepare("SELECT track_id, event FROM dj_feedback WHERE id = 'fb-default'")
          .get(),
      ).toEqual({ track_id: null, event: "completed" });

      // Deleting a Profile cascades to delete its dj_feedback rows while keeping other profiles intact
      legacyClient.exec("DELETE FROM profiles WHERE id = 'prof-guest';");
      expect(legacyClient.prepare("SELECT id FROM dj_feedback ORDER BY id ASC").all()).toEqual([
        { id: "fb-default" },
      ]);
    } finally {
      legacyClient.close();
    }
  });

  it("upgrades pre-0020a DB by collapsing exact play_events duplicates (keeping lowest rowid), syncing default play_count, and matching Drizzle parity", () => {
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0020a_play_event_dedup") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-22T00:00:00.000Z");
      }

      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-pre20a', 'Music', '/music', 'watched', '2026-12-22T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, play_count, added_at, updated_at
        ) VALUES (
          'trk-dup', 'root-pre20a', 'dup.opus', 'h-dup', 'opus', 200,
          1000, 1000, 'Dup Track', 4, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
        );
        INSERT INTO profiles (id, name, avatar_color, is_default, created_at, updated_at)
        VALUES ('prof-other', 'Other', 'emerald', 0, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

        -- Insert 3 exact duplicate rows for 'default' (should collapse to pe-def-1, play_count 4 -> 2),
        -- 1 distinct timestamp row for 'default' (preserved),
        -- and 2 exact duplicate rows for 'prof-other' (should collapse to pe-other-1 without affecting 'default').
        INSERT INTO play_events (id, profile_id, track_id, played_at, listened_seconds, completed) VALUES
          ('pe-def-1', 'default', 'trk-dup', '2026-12-20T14:00:00.000Z', 180, 1),
          ('pe-def-2', 'default', 'trk-dup', '2026-12-20T14:00:00.000Z', 180, 1),
          ('pe-def-3', 'default', 'trk-dup', '2026-12-20T14:00:00.000Z', 180, 1),
          ('pe-def-distinct', 'default', 'trk-dup', '2026-12-20T15:00:00.000Z', 180, 1),
          ('pe-other-1', 'prof-other', 'trk-dup', '2026-12-20T14:00:00.000Z', 180, 1),
          ('pe-other-2', 'prof-other', 'trk-dup', '2026-12-20T14:00:00.000Z', 180, 1);
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toEqual([
        "0020a_play_event_dedup",
        "0020b_feedback_notes",
        "0021_account_auth_sessions_and_invites",
        "0022_artist_media",
        "0023_lyrics_sync_offset",
        "0024_personal_device_eq_profiles",
      ]);
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0020 -> 0021 DB");

      const remainingIds = legacyClient
        .prepare("SELECT id, profile_id FROM play_events ORDER BY rowid ASC")
        .all();
      expect(remainingIds).toEqual([
        { id: "pe-def-1", profile_id: "default" },
        { id: "pe-def-distinct", profile_id: "default" },
        { id: "pe-other-1", profile_id: "prof-other" },
      ]);

      // 2 duplicate qualified rows were removed from 'default', syncing tracks.play_count 4 -> 2
      expect(
        legacyClient.prepare("SELECT play_count FROM tracks WHERE id = 'trk-dup'").get(),
      ).toEqual({ play_count: 2 });
    } finally {
      legacyClient.close();
    }
  });

  it("upgrades pre-0020b DB to 0020b_feedback_notes with Drizzle parity, CHECK constraints, and Profile CASCADE", () => {
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0020b_feedback_notes") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-23T00:00:00.000Z");
      }

      legacyClient.exec(`
        INSERT INTO profiles (id, name, avatar_color, is_default, created_at, updated_at)
        VALUES ('prof-notes', 'Notes Guest', 'sky', 0, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z');
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toEqual([
        "0020b_feedback_notes",
        "0021_account_auth_sessions_and_invites",
        "0022_artist_media",
        "0023_lyrics_sync_offset",
        "0024_personal_device_eq_profiles",
      ]);
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0020a -> 0021 DB");

      // Valid notes insert cleanly with default status = 'open'
      legacyClient.exec(`
        INSERT INTO feedback_notes (id, profile_id, category, body, created_at, updated_at)
        VALUES
          ('note-default', 'default', 'bug', 'Default profile bug', '2026-12-23T01:00:00.000Z', '2026-12-23T01:00:00.000Z'),
          ('note-guest', 'prof-notes', 'idea', 'Guest idea', '2026-12-23T01:01:00.000Z', '2026-12-23T01:01:00.000Z');
      `);
      expect(
        legacyClient.prepare("SELECT status FROM feedback_notes WHERE id = 'note-default'").get(),
      ).toEqual({ status: "open" });

      // CHECK constraints reject invalid category and status
      expect(() =>
        legacyClient.exec(`
          INSERT INTO feedback_notes (id, profile_id, category, status, body, created_at, updated_at)
          VALUES ('note-bad-cat', 'default', 'feature', 'open', 'Bad', '2026-12-23T01:02:00.000Z', '2026-12-23T01:02:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO feedback_notes (id, profile_id, category, status, body, created_at, updated_at)
          VALUES ('note-bad-status', 'default', 'bug', 'archived', 'Bad', '2026-12-23T01:02:00.000Z', '2026-12-23T01:02:00.000Z');
        `),
      ).toThrow();

      // Deleting a Profile cascades to delete its feedback_notes while keeping other profiles intact
      legacyClient.exec("DELETE FROM profiles WHERE id = 'prof-notes';");
      expect(legacyClient.prepare("SELECT id FROM feedback_notes ORDER BY id ASC").all()).toEqual([
        { id: "note-default" },
      ]);
    } finally {
      legacyClient.close();
    }
  });

  it("upgrades pre-0021 DB to 0021_account_auth_sessions_and_invites with Drizzle parity, admin promotion for Gavin, zero data loss, CHECK constraints, and CASCADE", () => {
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0021_account_auth_sessions_and_invites") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-23T00:00:00.000Z");
      }

      // Seed rich pre-0021 personal data across preferences, playlists, smart playlists,
      // play events, EQ overrides, DJ feedback, and feedback notes, plus a secondary legacy profile.
      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-pre21', 'Music', '/music', 'watched', '2026-12-23T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, play_count, added_at, updated_at
        ) VALUES (
          'trk-pre21', 'root-pre21', 'keep.opus', 'h-keep', 'opus', 210,
          2048, 1000, 'Keep Me', 3, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z'
        );
        INSERT INTO profiles (id, name, avatar_color, is_default, created_at, updated_at)
        VALUES
          ('prof-legacy-a', 'Brother', 'emerald', 0, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z'),
          ('prof-legacy-b', 'Guest', 'sky', 0, '2026-12-23T00:01:00.000Z', '2026-12-23T00:01:00.000Z');
        INSERT INTO profile_track_preferences (profile_id, track_id, preference, updated_at)
        VALUES ('default', 'trk-pre21', 'liked', '2026-12-23T01:00:00.000Z');
        INSERT INTO playlists (id, name, description, cover_style, created_at, updated_at, profile_id)
        VALUES ('pl-gavin', 'Road Trip', 'Highway', 'mosaic', '2026-12-23T01:00:00.000Z', '2026-12-23T01:00:00.000Z', 'default');
        INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
        VALUES ('pl-gavin', 'trk-pre21', 0, '2026-12-23T01:00:00.000Z');
        INSERT INTO smart_playlists (id, name, rule_group_json, sort_field, sort_direction, track_limit, created_at, updated_at, profile_id)
        VALUES ('sp-gavin', 'Liked Tracks', '{"combinator":"and","conditions":[{"field":"preference","operator":"equals","value":"liked"}],"groups":[]}', 'addedAt', 'desc', NULL, '2026-12-23T01:00:00.000Z', '2026-12-23T01:00:00.000Z', 'default');
        INSERT INTO play_events (id, track_id, played_at, listened_seconds, completed, profile_id)
        VALUES ('pe-gavin', 'trk-pre21', '2026-12-23T02:00:00.000Z', 200, 1, 'default');
        INSERT INTO dj_feedback (id, profile_id, chapter_kind, vibe_slug, artist, genre, track_id, event, created_at)
        VALUES ('dj-gavin', 'default', 'time_of_day_vibe', 'car', 'Artist', 'rock', 'trk-pre21', 'completed', '2026-12-23T02:05:00.000Z');
        INSERT INTO feedback_notes (id, profile_id, category, status, body, created_at, updated_at)
        VALUES ('fn-gavin', 'default', 'idea', 'open', 'CarPlay next', '2026-12-23T02:10:00.000Z', '2026-12-23T02:10:00.000Z');
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toContain("0021_account_auth_sessions_and_invites");
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0020b -> latest DB");

      // Default Gavin profile is promoted to 'admin' with username = 'gavin'; legacy non-default profiles stay 'member' with NULL username.
      const migratedProfiles = legacyClient
        .prepare(
          "SELECT id, name, username, password_hash, role, disabled_at FROM profiles ORDER BY is_default DESC, id ASC",
        )
        .all();
      expect(migratedProfiles).toEqual([
        {
          id: "default",
          name: "Gavin",
          username: "gavin",
          password_hash: null,
          role: "admin",
          disabled_at: null,
        },
        {
          id: "prof-legacy-a",
          name: "Brother",
          username: null,
          password_hash: null,
          role: "member",
          disabled_at: null,
        },
        {
          id: "prof-legacy-b",
          name: "Guest",
          username: null,
          password_hash: null,
          role: "member",
          disabled_at: null,
        },
      ]);

      // Zero data loss across all personal tables for Gavin.
      expect(
        legacyClient
          .prepare(
            "SELECT preference FROM profile_track_preferences WHERE profile_id = 'default' AND track_id = 'trk-pre21'",
          )
          .get(),
      ).toEqual({ preference: "liked" });
      expect(
        legacyClient.prepare("SELECT id, name FROM playlists WHERE profile_id = 'default'").all(),
      ).toEqual([{ id: "pl-gavin", name: "Road Trip" }]);
      expect(
        legacyClient.prepare("SELECT id FROM smart_playlists WHERE profile_id = 'default'").all(),
      ).toEqual([{ id: "sp-gavin" }]);
      expect(
        legacyClient.prepare("SELECT id FROM play_events WHERE profile_id = 'default'").all(),
      ).toEqual([{ id: "pe-gavin" }]);
      expect(
        legacyClient.prepare("SELECT id FROM dj_feedback WHERE profile_id = 'default'").all(),
      ).toEqual([{ id: "dj-gavin" }]);
      expect(
        legacyClient.prepare("SELECT id FROM feedback_notes WHERE profile_id = 'default'").all(),
      ).toEqual([{ id: "fn-gavin" }]);

      // Case-insensitive partial unique index rejects duplicate usernames regardless of case, while allowing multiple NULLs.
      expect(() =>
        legacyClient.exec("UPDATE profiles SET username = 'GAVIN' WHERE id = 'prof-legacy-a';"),
      ).toThrow();

      // CHECK constraints reject invalid role and invalid invite_codes counts.
      expect(() =>
        legacyClient.exec("UPDATE profiles SET role = 'superadmin' WHERE id = 'prof-legacy-a';"),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO invite_codes (id, code_hash, code_prefix, label, created_by_profile_id, max_uses, used_count, created_at)
          VALUES ('inv-bad-max', 'h1', 'HUM', '', 'default', 0, 0, '2026-12-23T03:00:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO invite_codes (id, code_hash, code_prefix, label, created_by_profile_id, max_uses, used_count, created_at)
          VALUES ('inv-bad-used', 'h2', 'HUM', '', 'default', 1, 2, '2026-12-23T03:00:00.000Z');
        `),
      ).toThrow();

      // Deleting a Profile cascades cleanly to its account_sessions and invite_codes.
      legacyClient.exec(`
        INSERT INTO account_sessions (id, profile_id, token_hash, device_label, created_at, last_used_at)
        VALUES
          ('sess-def', 'default', 'tok-def', 'Desktop', '2026-12-23T03:00:00.000Z', '2026-12-23T03:00:00.000Z'),
          ('sess-a', 'prof-legacy-a', 'tok-a', 'iPhone', '2026-12-23T03:00:00.000Z', '2026-12-23T03:00:00.000Z');
        INSERT INTO invite_codes (id, code_hash, code_prefix, label, created_by_profile_id, max_uses, used_count, created_at)
        VALUES
          ('inv-def', 'code-def', 'HUM-1', 'Gavin', 'default', 2, 0, '2026-12-23T03:00:00.000Z'),
          ('inv-a', 'code-a', 'HUM-2', 'Legacy', 'prof-legacy-a', 1, 0, '2026-12-23T03:00:00.000Z');
      `);
      legacyClient.exec("DELETE FROM profiles WHERE id = 'prof-legacy-a';");
      expect(legacyClient.prepare("SELECT id FROM account_sessions ORDER BY id ASC").all()).toEqual(
        [{ id: "sess-def" }],
      );
      expect(legacyClient.prepare("SELECT id FROM invite_codes ORDER BY id ASC").all()).toEqual([
        { id: "inv-def" },
      ]);
    } finally {
      legacyClient.close();
    }
  });

  it("upgrades pre-0022 DB to 0022_artist_media with 1:1 Drizzle parity and strict CHECK constraints", () => {
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMig = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0022_artist_media") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMig.run(migration.id, "2026-12-23T00:00:00.000Z");
      }

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toEqual([
        "0022_artist_media",
        "0023_lyrics_sync_offset",
        "0024_personal_device_eq_profiles",
      ]);
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0021 -> latest DB");

      // Valid artist_media insertion uses defaults source = 'none', manual_override = 0.
      legacyClient.exec(`
        INSERT INTO artist_media (artist_key, display_name, updated_at)
        VALUES ('blink 182', 'blink-182', '2026-12-23T12:00:00.000Z');
      `);
      expect(
        legacyClient
          .prepare(
            "SELECT source, manual_override FROM artist_media WHERE artist_key = 'blink 182'",
          )
          .get(),
      ).toEqual({ source: "none", manual_override: 0 });

      // Invalid source or manual_override values are rejected by CHECK constraints.
      expect(() =>
        legacyClient.exec(`
          INSERT INTO artist_media (artist_key, display_name, source, updated_at)
          VALUES ('bad-src', 'Bad', 'spotify', '2026-12-23T12:00:00.000Z');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO artist_media (artist_key, display_name, manual_override, updated_at)
          VALUES ('bad-override', 'Bad', 2, '2026-12-23T12:00:00.000Z');
        `),
      ).toThrow();

      // Valid artist_similar_artists insertion succeeds; invalid score/source/self-link fail.
      legacyClient.exec(`
        INSERT INTO artist_similar_artists (artist_key, similar_artist_key, score, source)
        VALUES ('blink 182', 'sum 41', 0.87, 'hybrid');
      `);
      expect(() =>
        legacyClient.exec(`
          INSERT INTO artist_similar_artists (artist_key, similar_artist_key, score, source)
          VALUES ('blink 182', 'blink 182', 0.9, 'deezer');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO artist_similar_artists (artist_key, similar_artist_key, score, source)
          VALUES ('blink 182', 'green day', 1.2, 'deezer');
        `),
      ).toThrow();
      expect(() =>
        legacyClient.exec(`
          INSERT INTO artist_similar_artists (artist_key, similar_artist_key, score, source)
          VALUES ('blink 182', 'green day', 0.5, 'lastfm');
        `),
      ).toThrow();
    } finally {
      legacyClient.close();
    }
  });

  it("upgrades pre-0023 DB to 0023_lyrics_sync_offset preserving existing track_lyrics rows and enforcing bounds", () => {
    const legacyClient = openInMemorySqlite();
    try {
      legacyClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMigration = legacyClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0023_lyrics_sync_offset") {
          break;
        }
        if (migration.apply) {
          migration.apply(legacyClient);
        } else {
          legacyClient.exec(migration.sql);
        }
        insertMigration.run(migration.id, "2026-12-23T00:00:00.000Z");
      }

      legacyClient.exec(`
        INSERT INTO library_roots (id, name, path, kind, created_at)
        VALUES ('root-0023', 'Music', '/music', 'watched', '2026-12-23T00:00:00.000Z');
        INSERT INTO tracks (
          id, library_root_id, relative_path, content_hash, codec, duration_seconds,
          size_bytes, mtime_ms, title, added_at, updated_at
        ) VALUES (
          'trk-0023', 'root-0023', 'song.opus', 'hash-0023', 'opus', 200,
          1000, 1700000000000, 'Synced Track', '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z'
        );
        INSERT INTO track_lyrics (track_id, source, plain_lyrics, synced_lrc, status, fetched_at)
        VALUES ('trk-0023', 'lrclib', 'Hello', '[00:01.00]Hello', 'found', '2026-12-23T00:00:00.000Z');
      `);

      const upgraded = runMigrations(legacyClient);
      expect(upgraded.appliedIds).toEqual([
        "0023_lyrics_sync_offset",
        "0024_personal_device_eq_profiles",
      ]);
      assertSchemaMatchesDrizzle(legacyClient, "upgraded 0022 -> 0023 DB");

      expect(
        legacyClient
          .prepare("SELECT sync_offset_ms FROM track_lyrics WHERE track_id = 'trk-0023'")
          .get(),
      ).toEqual({ sync_offset_ms: 0 });

      legacyClient.exec(
        "UPDATE track_lyrics SET sync_offset_ms = -500 WHERE track_id = 'trk-0023';",
      );
      expect(
        legacyClient
          .prepare("SELECT sync_offset_ms FROM track_lyrics WHERE track_id = 'trk-0023'")
          .get(),
      ).toEqual({ sync_offset_ms: -500 });

      expect(() =>
        legacyClient.exec(
          "UPDATE track_lyrics SET sync_offset_ms = 5001 WHERE track_id = 'trk-0023';",
        ),
      ).toThrow();
      expect(() =>
        legacyClient.exec(
          "UPDATE track_lyrics SET sync_offset_ms = -5001 WHERE track_id = 'trk-0023';",
        ),
      ).toThrow();
    } finally {
      legacyClient.close();
    }
  });

  it("upgrades pre-0024 DBs to seed Gavin's 3 personal ListeningProfiles only on Gavin's configured default Profile without mutating existing curves or leaking", () => {
    // 1. Fresh DB (unclaimed default profile with password_hash = NULL): must NOT seed Gavin's personal profiles.
    const freshClient = openInMemorySqlite();
    try {
      runMigrations(freshClient);
      assertSchemaMatchesDrizzle(freshClient, "fresh 0024 DB");
      const freshPersonal = freshClient
        .prepare("SELECT id FROM listening_profiles WHERE id LIKE 'personal-%' ORDER BY id ASC")
        .all();
      expect(freshPersonal).toEqual([]);
    } finally {
      freshClient.close();
    }

    // 2. Upgraded pre-0024 DB where default Profile is configured Gavin + secondary member account.
    const gavinClient = openInMemorySqlite();
    try {
      gavinClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMigration = gavinClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0024_personal_device_eq_profiles") {
          break;
        }
        if (migration.apply) {
          migration.apply(gavinClient);
        } else {
          gavinClient.exec(migration.sql);
        }
        insertMigration.run(migration.id, "2026-12-23T00:00:00.000Z");
      }

      // Simulate Gavin's configured admin account, customized Over-Ear Headphones (+3 dB 60 Hz), and a member account.
      gavinClient.exec(`
        UPDATE profiles
        SET username = 'gavin', name = 'Gavin', password_hash = 'scrypt$salt$hash', role = 'admin'
        WHERE id = 'default';

        UPDATE listening_profiles
        SET hz_60 = 3.0
        WHERE id = 'builtin-headphones' AND profile_id = 'default';

        INSERT INTO profiles (
          id, name, avatar_color, pin_hash, is_default, username, password_hash, role, disabled_at, created_at, updated_at
        ) VALUES (
          'member-alex', 'Alex', 'emerald', NULL, 0, 'alex', 'scrypt$salt2$hash2', 'member', NULL,
          '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z'
        );
      `);

      const upgraded = runMigrations(gavinClient);
      expect(upgraded.appliedIds).toEqual(["0024_personal_device_eq_profiles"]);
      assertSchemaMatchesDrizzle(gavinClient, "upgraded 0023 -> 0024 Gavin DB");

      const seededPersonal = gavinClient
        .prepare(
          `SELECT id, name, is_built_in, hz_60, hz_230, hz_910, hz_3600, hz_14000, preamp_db, profile_id
           FROM listening_profiles
           WHERE id LIKE 'personal-%'
           ORDER BY id ASC`,
        )
        .all();
      expect(seededPersonal).toEqual([
        {
          id: "personal-2009-mercedes-slk300",
          name: "2009 Mercedes SLK300",
          is_built_in: 0,
          hz_60: 2.5,
          hz_230: -2.2,
          hz_910: 1.5,
          hz_3600: 2.4,
          hz_14000: 1.5,
          preamp_db: -2.0,
          profile_id: "default",
        },
        {
          id: "personal-airpods-pro-3",
          name: "AirPods Pro 3",
          is_built_in: 0,
          hz_60: 1.0,
          hz_230: -0.5,
          hz_910: 0.5,
          hz_3600: 1.2,
          hz_14000: 1.8,
          preamp_db: -1.5,
          profile_id: "default",
        },
        {
          id: "personal-logitech-g-pro-x",
          name: "Logitech G Pro X Headset",
          is_built_in: 0,
          hz_60: 1.5,
          hz_230: -2.0,
          hz_910: 0.8,
          hz_3600: 2.2,
          hz_14000: 2.5,
          preamp_db: -2.0,
          profile_id: "default",
        },
      ]);

      // Existing customized curve on Over-Ear Headphones must remain untouched.
      expect(
        gavinClient
          .prepare("SELECT hz_60 FROM listening_profiles WHERE id = 'builtin-headphones'")
          .get(),
      ).toEqual({ hz_60: 3.0 });

      // Secondary member account must NEVER receive Gavin's personal curves.
      expect(
        gavinClient
          .prepare("SELECT id FROM listening_profiles WHERE profile_id = 'member-alex'")
          .all(),
      ).toEqual([]);

      // Re-running migration 0024 after customizing a personal profile is idempotent and preserves edits.
      gavinClient.exec(
        "UPDATE listening_profiles SET hz_60 = 2.0 WHERE id = 'personal-airpods-pro-3';",
      );
      gavinClient
        .prepare("DELETE FROM __hum_migrations WHERE id = ?")
        .run("0024_personal_device_eq_profiles");
      const reRun = runMigrations(gavinClient);
      expect(reRun.appliedIds).toEqual(["0024_personal_device_eq_profiles"]);
      expect(
        gavinClient
          .prepare("SELECT hz_60 FROM listening_profiles WHERE id = 'personal-airpods-pro-3'")
          .get(),
      ).toEqual({ hz_60: 2.0 });
    } finally {
      gavinClient.close();
    }

    // 3. Configured DB where default Profile belongs to another admin (not Gavin): must NOT seed personal profiles.
    const otherAdminClient = openInMemorySqlite();
    try {
      otherAdminClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMigration = otherAdminClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0024_personal_device_eq_profiles") {
          break;
        }
        if (migration.apply) {
          migration.apply(otherAdminClient);
        } else {
          otherAdminClient.exec(migration.sql);
        }
        insertMigration.run(migration.id, "2026-12-23T00:00:00.000Z");
      }

      otherAdminClient.exec(`
        UPDATE profiles
        SET username = 'jordan', name = 'Jordan', password_hash = 'scrypt$salt3$hash3', role = 'admin'
        WHERE id = 'default';
      `);

      const upgraded = runMigrations(otherAdminClient);
      expect(upgraded.appliedIds).toEqual(["0024_personal_device_eq_profiles"]);
      assertSchemaMatchesDrizzle(otherAdminClient, "upgraded 0023 -> 0024 non-Gavin DB");
      expect(
        otherAdminClient
          .prepare("SELECT id FROM listening_profiles WHERE id LIKE 'personal-%'")
          .all(),
      ).toEqual([]);
    } finally {
      otherAdminClient.close();
    }

    // 4. Configured DB where default Profile matches name 'gavin' but role is 'member' (not 'admin'): must NOT seed.
    const memberGavinClient = openInMemorySqlite();
    try {
      memberGavinClient.exec(`
        CREATE TABLE IF NOT EXISTS __hum_migrations (
          id TEXT PRIMARY KEY NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const insertMigration = memberGavinClient.prepare(
        "INSERT INTO __hum_migrations (id, applied_at) VALUES (?, ?)",
      );
      for (const migration of HUM_MIGRATIONS) {
        if (migration.id >= "0024_personal_device_eq_profiles") {
          break;
        }
        if (migration.apply) {
          migration.apply(memberGavinClient);
        } else {
          memberGavinClient.exec(migration.sql);
        }
        insertMigration.run(migration.id, "2026-12-23T00:00:00.000Z");
      }

      memberGavinClient.exec(`
        UPDATE profiles
        SET username = 'gavin', name = 'Gavin', password_hash = 'scrypt$salt4$hash4', role = 'member'
        WHERE id = 'default';
      `);

      runMigrations(memberGavinClient);
      expect(
        memberGavinClient
          .prepare("SELECT id FROM listening_profiles WHERE id LIKE 'personal-%'")
          .all(),
      ).toEqual([]);
    } finally {
      memberGavinClient.close();
    }
  });
});
