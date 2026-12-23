import type { DatabaseSync } from "node:sqlite";

/**
 * Migration `0019_audio_analysis_loudness_flag`: adds `loudness_analyzed` (`0 | 1`) to
 * `track_audio_analysis` so heuristic or `python_dsp`-only `AudioFeatures` rows do not
 * masquerade as completed FFmpeg EBU R128 loudness / Auto-EQ analysis.
 */
export function applyAudioAnalysisLoudnessFlagMigration(client: DatabaseSync): void {
  const existingColumns = new Set(
    client
      .prepare('PRAGMA table_info("track_audio_analysis")')
      .all()
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );

  if (!existingColumns.has("loudness_analyzed")) {
    client.exec(
      "ALTER TABLE track_audio_analysis ADD COLUMN loudness_analyzed INTEGER NOT NULL DEFAULT 1 CHECK (loudness_analyzed IN (0, 1));",
    );
    // Retroactively mark heuristic-only placeholder rows created before 0019 as needing real FFmpeg analysis.
    client.exec(`
      UPDATE track_audio_analysis
      SET loudness_analyzed = 0
      WHERE features_source = 'heuristic'
        AND integrated_lufs = -11
        AND recommended_preamp_db = 0
        AND hz60 = 0
        AND hz230 = 0
        AND hz910 = 0
        AND hz3600 = 0
        AND hz14000 = 0;
    `);
  }
}
