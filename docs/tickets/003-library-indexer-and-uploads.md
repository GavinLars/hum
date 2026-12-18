# Ticket 003: Library Indexer, Watcher & Upload Ingestion

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `packages/library-indexer`
- **Door Type**: Two-way door | **Blast Radius**: Medium

## Scope

Build the `LibraryIndexer` deep module behind a narrow interface (`scanRoot`, `watchRoot`, `ingestUpload`):
- Incremental recursive scan of `watched` `LibraryRoot`s (skip unchanged files by checking `mtimeMs` + `size`)
- Read audio metadata (`music-metadata`) for MP3, M4A, FLAC, OGG, WAV, Opus without ever writing to the source files
- Compute partial/content hash to detect moved files and preserve `Preference` / `Tag` records
- Safe upload ingestion into the `uploads` `LibraryRoot` with filename sanitization and path-containment checks
- Emit a `ScanRun` summary (added, updated, missing, errored)

## Acceptance Criteria

1. Boundary tests run against temporary directories with fixture audio files: verify initial scan, idempotent re-scan (0 re-reads on unchanged files), missing file marking, and upload path-traversal rejection.
2. Original files in watched roots remain byte-for-byte untouched.
3. `pnpm check` passes cleanly.
