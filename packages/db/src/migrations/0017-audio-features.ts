import type { DatabaseSync } from "node:sqlite";

const CAMELOT_KEY_SQL_LIST = [
  "'1A'",
  "'2A'",
  "'3A'",
  "'4A'",
  "'5A'",
  "'6A'",
  "'7A'",
  "'8A'",
  "'9A'",
  "'10A'",
  "'11A'",
  "'12A'",
  "'1B'",
  "'2B'",
  "'3B'",
  "'4B'",
  "'5B'",
  "'6B'",
  "'7B'",
  "'8B'",
  "'9B'",
  "'10B'",
  "'11B'",
  "'12B'",
].join(", ");

const AUDIO_FEATURES_COLUMNS: readonly Readonly<{
  name: string;
  alterSql: string;
}>[] = [
  {
    name: "bpm",
    alterSql:
      "ALTER TABLE track_audio_analysis ADD COLUMN bpm REAL CHECK (bpm IS NULL OR bpm > 0);",
  },
  {
    name: "musical_key",
    alterSql: `ALTER TABLE track_audio_analysis ADD COLUMN musical_key TEXT CHECK (musical_key IS NULL OR musical_key IN (${CAMELOT_KEY_SQL_LIST}));`,
  },
  {
    name: "energy",
    alterSql:
      "ALTER TABLE track_audio_analysis ADD COLUMN energy REAL CHECK (energy IS NULL OR (energy >= 0 AND energy <= 1));",
  },
  {
    name: "valence",
    alterSql:
      "ALTER TABLE track_audio_analysis ADD COLUMN valence REAL CHECK (valence IS NULL OR (valence >= 0 AND valence <= 1));",
  },
  {
    name: "intro_silence_ms",
    alterSql:
      "ALTER TABLE track_audio_analysis ADD COLUMN intro_silence_ms INTEGER CHECK (intro_silence_ms IS NULL OR intro_silence_ms >= 0);",
  },
  {
    name: "outro_silence_ms",
    alterSql:
      "ALTER TABLE track_audio_analysis ADD COLUMN outro_silence_ms INTEGER CHECK (outro_silence_ms IS NULL OR outro_silence_ms >= 0);",
  },
  {
    name: "features_source",
    alterSql:
      "ALTER TABLE track_audio_analysis ADD COLUMN features_source TEXT CHECK (features_source IS NULL OR features_source IN ('heuristic', 'python_dsp'));",
  },
];

/**
 * Migration `0017_audio_features`: extends `track_audio_analysis` with nullable
 * `AudioFeatures` columns (`bpm`, `musical_key`, `energy`, `valence`,
 * `intro_silence_ms`, `outro_silence_ms`, `features_source`) and range CHECK constraints.
 */
export function applyAudioFeaturesMigration(client: DatabaseSync): void {
  const existingColumns = new Set(
    client
      .prepare('PRAGMA table_info("track_audio_analysis")')
      .all()
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );

  for (const column of AUDIO_FEATURES_COLUMNS) {
    if (!existingColumns.has(column.name)) {
      client.exec(column.alterSql);
    }
  }

  client.exec(
    "CREATE INDEX IF NOT EXISTS idx_track_audio_analysis_features_source ON track_audio_analysis(features_source);",
  );
}
