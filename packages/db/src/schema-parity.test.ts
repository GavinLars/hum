import { createRequire } from "node:module";
import type { DatabaseSync, DatabaseSyncOptions } from "node:sqlite";
import { SQLiteSyncDialect, getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { runMigrations } from "./migrations.js";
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

describe("@hum/db Drizzle schema vs SQL migration parity", () => {
  it("matches every table, column, nullability, primary key, and index 1:1 after runMigrations", () => {
    const client = openInMemorySqlite();
    try {
      runMigrations(client);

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

      expect(sqliteTables).toEqual(expectedTableNames);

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

        expect(pragmaCols, `columns mismatch for table "${tableConfig.name}"`).toEqual(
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

        expect(actualIndexes, `indexes mismatch for table "${tableConfig.name}"`).toEqual(
          expectedIndexes,
        );
      }
    } finally {
      client.close();
    }
  });
});
