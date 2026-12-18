import type {
  DatabaseSync,
  SQLInputValue,
  StatementResultingChanges,
  StatementSync,
} from "node:sqlite";
import { Column } from "drizzle-orm/column";
import { entityKind, is } from "drizzle-orm/entity";
import { type Logger, NoopLogger } from "drizzle-orm/logger";
import {
  type ExtractTablesWithRelations,
  type RelationalSchemaConfig,
  type TablesRelationalConfig,
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
} from "drizzle-orm/relations";
import { type DriverValueDecoder, type Query, SQL, fillPlaceholders, sql } from "drizzle-orm/sql";
import { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core/db";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core/dialect";
import type { SelectedFieldsOrdered } from "drizzle-orm/sqlite-core/query-builders/select.types";
import {
  type PreparedQueryConfig,
  type SQLiteExecuteMethod,
  SQLitePreparedQuery,
  SQLiteSession,
  SQLiteTransaction,
  type SQLiteTransactionConfig,
} from "drizzle-orm/sqlite-core/session";
import { Subquery } from "drizzle-orm/subquery";
import { getTableName } from "drizzle-orm/table";

function toSqlInputValue(value: unknown): SQLInputValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`Unsupported SQLite parameter type: ${typeof value}`);
}

function bindParams(query: Query, placeholderValues?: Record<string, unknown>): SQLInputValue[] {
  const filled = fillPlaceholders(query.params, placeholderValues ?? {});
  return filled.map(toSqlInputValue);
}

const IDENTITY_DECODER: DriverValueDecoder<unknown, unknown> = {
  mapFromDriverValue(value: unknown): unknown {
    return value;
  },
};

function isDriverValueDecoder(value: unknown): value is DriverValueDecoder<unknown, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "mapFromDriverValue" in value &&
    typeof (value as { mapFromDriverValue?: unknown }).mapFromDriverValue === "function"
  );
}

function readDecoderProperty(obj: unknown): DriverValueDecoder<unknown, unknown> {
  if (typeof obj === "object" && obj !== null && "decoder" in obj) {
    const candidate = (obj as { decoder?: unknown }).decoder;
    if (isDriverValueDecoder(candidate)) {
      return candidate;
    }
  }
  return IDENTITY_DECODER;
}

function getFieldDecoder(
  field: SelectedFieldsOrdered[number]["field"],
): DriverValueDecoder<unknown, unknown> {
  if (is(field, Column)) {
    return field;
  }
  if (is(field, SQL)) {
    return readDecoderProperty(field);
  }
  if (is(field, Subquery)) {
    return readDecoderProperty(field._.sql);
  }
  return readDecoderProperty(field.sql);
}

function mapSelectedRow(
  columns: SelectedFieldsOrdered,
  row: readonly unknown[],
  joinsNotNullableMap: Record<string, boolean> | undefined,
): Record<string, unknown> {
  const nullifyMap: Record<string, string | false> = {};
  const result: Record<string, unknown> = {};

  for (const [columnIndex, column] of columns.entries()) {
    const decoder = getFieldDecoder(column.field);
    let node: Record<string, unknown> = result;
    const { path } = column;

    for (const [chunkIndex, pathChunk] of path.entries()) {
      if (chunkIndex < path.length - 1) {
        const existing = node[pathChunk];
        if (typeof existing === "object" && existing !== null) {
          node = existing as Record<string, unknown>;
        } else {
          const next: Record<string, unknown> = {};
          node[pathChunk] = next;
          node = next;
        }
      } else {
        const rawValue = row[columnIndex];
        const mappedValue =
          rawValue === null || rawValue === undefined ? null : decoder.mapFromDriverValue(rawValue);
        node[pathChunk] = mappedValue;

        if (joinsNotNullableMap && is(column.field, Column) && path.length === 2) {
          const objectName = path[0];
          if (objectName !== undefined) {
            if (!(objectName in nullifyMap)) {
              nullifyMap[objectName] =
                mappedValue === null ? getTableName(column.field.table) : false;
            } else {
              const current = nullifyMap[objectName];
              if (typeof current === "string" && current !== getTableName(column.field.table)) {
                nullifyMap[objectName] = false;
              }
            }
          }
        }
      }
    }
  }

  if (joinsNotNullableMap) {
    for (const [objectName, tableName] of Object.entries(nullifyMap)) {
      if (typeof tableName === "string" && !joinsNotNullableMap[tableName]) {
        result[objectName] = null;
      }
    }
  }

  return result;
}

function asArrayRows(value: unknown): unknown[][] {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected SQLite statement in array mode to return an array of rows");
  }
  return value as unknown[][];
}

class NodeSQLitePreparedQuery<
  T extends PreparedQueryConfig & { type: "sync" },
> extends SQLitePreparedQuery<T> {
  public static override readonly [entityKind]: string = "NodeSQLitePreparedQuery";

  private readonly stmt: StatementSync;
  private readonly logger: Logger;
  private readonly fields: SelectedFieldsOrdered | undefined;
  private readonly isArrayMode: boolean;
  private readonly customResultMapper:
    | ((rows: unknown[][], mapColumnValue?: (value: unknown) => unknown) => unknown)
    | undefined;
  public joinsNotNullableMap: Record<string, boolean> | undefined;

  public constructor(
    stmt: StatementSync,
    query: Query,
    logger: Logger,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    isResponseInArrayMode: boolean,
    customResultMapper?: (
      rows: unknown[][],
      mapColumnValue?: (value: unknown) => unknown,
    ) => unknown,
  ) {
    super("sync", executeMethod, query);
    this.stmt = stmt;
    this.logger = logger;
    this.fields = fields;
    this.isArrayMode = isResponseInArrayMode;
    this.customResultMapper = customResultMapper;
    this.joinsNotNullableMap = undefined;
  }

  public override run(placeholderValues?: Record<string, unknown>): T["run"] {
    const params = bindParams(this.query, placeholderValues);
    this.logger.logQuery(this.query.sql, params);
    return this.stmt.run(...params);
  }

  public override all(placeholderValues?: Record<string, unknown>): T["all"] {
    const { fields, joinsNotNullableMap, query, logger, stmt, customResultMapper } = this;
    if (!fields && !customResultMapper) {
      const params = bindParams(query, placeholderValues);
      logger.logQuery(query.sql, params);
      stmt.setReturnArrays(false);
      return stmt.all(...params);
    }

    const rows = asArrayRows(this.values(placeholderValues));
    if (customResultMapper) {
      return customResultMapper(rows);
    }
    if (!fields) {
      return rows;
    }
    return rows.map((row) => mapSelectedRow(fields, row, joinsNotNullableMap));
  }

  public override get(placeholderValues?: Record<string, unknown>): T["get"] {
    const params = bindParams(this.query, placeholderValues);
    this.logger.logQuery(this.query.sql, params);
    const { fields, stmt, joinsNotNullableMap, customResultMapper } = this;
    if (!fields && !customResultMapper) {
      stmt.setReturnArrays(false);
      return stmt.get(...params);
    }

    stmt.setReturnArrays(true);
    const row: unknown = stmt.get(...params);
    if (row === undefined) {
      return undefined;
    }
    if (!Array.isArray(row)) {
      throw new TypeError("Expected SQLite statement in array mode to return an array row");
    }
    if (customResultMapper) {
      return customResultMapper([row]);
    }
    if (!fields) {
      return row;
    }
    return mapSelectedRow(fields, row, joinsNotNullableMap);
  }

  public override values(placeholderValues?: Record<string, unknown>): T["values"] {
    const params = bindParams(this.query, placeholderValues);
    this.logger.logQuery(this.query.sql, params);
    this.stmt.setReturnArrays(true);
    return this.stmt.all(...params);
  }

  public isResponseInArrayMode(): boolean {
    return this.isArrayMode;
  }
}

class NodeSQLiteTransaction<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> extends SQLiteTransaction<"sync", StatementResultingChanges, TFullSchema, TSchema> {
  public static override readonly [entityKind]: string = "NodeSQLiteTransaction";

  private readonly txDialect: SQLiteSyncDialect;
  private readonly txSession: SQLiteSession<
    "sync",
    StatementResultingChanges,
    TFullSchema,
    TSchema
  >;
  private readonly txSchema: RelationalSchemaConfig<TSchema> | undefined;

  public constructor(
    dialect: SQLiteSyncDialect,
    session: SQLiteSession<"sync", StatementResultingChanges, TFullSchema, TSchema>,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    nestedIndex = 0,
  ) {
    super("sync", dialect, session, schema, nestedIndex);
    this.txDialect = dialect;
    this.txSession = session;
    this.txSchema = schema;
  }

  public override transaction<T>(
    transaction: (tx: NodeSQLiteTransaction<TFullSchema, TSchema>) => T,
  ): T {
    const savepointName = `sp${this.nestedIndex}`;
    const tx = new NodeSQLiteTransaction<TFullSchema, TSchema>(
      this.txDialect,
      this.txSession,
      this.txSchema,
      this.nestedIndex + 1,
    );
    this.txSession.run(sql.raw(`SAVEPOINT ${savepointName}`));
    try {
      const result = transaction(tx);
      this.txSession.run(sql.raw(`RELEASE SAVEPOINT ${savepointName}`));
      return result;
    } catch (err) {
      this.txSession.run(sql.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`));
      this.txSession.run(sql.raw(`RELEASE SAVEPOINT ${savepointName}`));
      throw err;
    }
  }
}

class NodeSQLiteSession<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> extends SQLiteSession<"sync", StatementResultingChanges, TFullSchema, TSchema> {
  public static override readonly [entityKind]: string = "NodeSQLiteSession";

  private readonly client: DatabaseSync;
  private readonly schema: RelationalSchemaConfig<TSchema> | undefined;
  private readonly logger: Logger;
  private readonly syncDialect: SQLiteSyncDialect;

  public constructor(
    client: DatabaseSync,
    dialect: SQLiteSyncDialect,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    logger: Logger,
  ) {
    super(dialect);
    this.client = client;
    this.syncDialect = dialect;
    this.schema = schema;
    this.logger = logger;
  }

  public override prepareQuery(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    isResponseInArrayMode: boolean,
    customResultMapper?: (
      rows: unknown[][],
      mapColumnValue?: (value: unknown) => unknown,
    ) => unknown,
  ): NodeSQLitePreparedQuery<PreparedQueryConfig & { type: "sync" }> {
    const stmt = this.client.prepare(query.sql);
    return new NodeSQLitePreparedQuery(
      stmt,
      query,
      this.logger,
      fields,
      executeMethod,
      isResponseInArrayMode,
      customResultMapper,
    );
  }

  public override transaction<T>(
    transaction: (
      tx: SQLiteTransaction<"sync", StatementResultingChanges, TFullSchema, TSchema>,
    ) => T,
    config?: SQLiteTransactionConfig,
  ): T {
    const tx = new NodeSQLiteTransaction<TFullSchema, TSchema>(this.syncDialect, this, this.schema);
    const behavior = config?.behavior ?? "deferred";
    const beginKeyword =
      behavior === "immediate"
        ? "BEGIN IMMEDIATE"
        : behavior === "exclusive"
          ? "BEGIN EXCLUSIVE"
          : "BEGIN DEFERRED";

    this.client.exec(beginKeyword);
    try {
      const result = transaction(tx);
      this.client.exec("COMMIT");
      return result;
    } catch (err) {
      if (this.client.isTransaction) {
        this.client.exec("ROLLBACK");
      }
      throw err;
    }
  }
}

export class NodeSQLiteDatabase<
  TSchema extends Record<string, unknown> = Record<string, never>,
> extends BaseSQLiteDatabase<
  "sync",
  StatementResultingChanges,
  TSchema,
  ExtractTablesWithRelations<TSchema>
> {
  public static override readonly [entityKind]: string = "NodeSQLiteDatabase";
}

export function createNodeSQLiteDrizzle<TSchema extends Record<string, unknown>>(
  client: DatabaseSync,
  schema: TSchema,
): NodeSQLiteDatabase<TSchema> {
  const dialect = new SQLiteSyncDialect();
  const tablesConfig = extractTablesRelationalConfig(schema, createTableRelationsHelpers);
  const relationalSchema: RelationalSchemaConfig<ExtractTablesWithRelations<TSchema>> = {
    fullSchema: schema,
    schema: tablesConfig.tables as ExtractTablesWithRelations<TSchema>,
    tableNamesMap: tablesConfig.tableNamesMap,
  };
  const session = new NodeSQLiteSession<TSchema, ExtractTablesWithRelations<TSchema>>(
    client,
    dialect,
    relationalSchema,
    new NoopLogger(),
  );
  return new NodeSQLiteDatabase<TSchema>("sync", dialect, session, relationalSchema);
}
