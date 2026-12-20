# Ticket 033: MusicBrainz Retry Pass (Backoff & Title Normalization)

- **Packages**: `packages/library-indexer`, `apps/server`
- **Door Type**: Two-way door | **Blast Radius**: Small
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Improve the MusicBrainz metadata enricher (Ticket 024) so the ~87 albums that were rate-limited or missed during the initial enrichment run can be cleanly retried and enriched:

1. **Exponential Backoff & Rate-Limit Handling**:
   - Respect MusicBrainz's 1 req/sec rate limit strictly and add jittered exponential backoff on `429` / `503` / transient network errors (respecting `Retry-After` when present, bounded max retries).

2. **Cleaner Title & Artist Normalization**:
   - Strip common noise suffixes before querying MusicBrainz (e.g., `(Deluxe Edition)`, `(Remastered 2011)`, `[Explicit]`, `(feat. ...)`, `(Bonus Track Version)`) while preserving the original `TrackMetadata` in SQLite.
   - Fall back from strict `album + artist` query to normalized `title + artist` release lookup when an album query returns zero hits.

3. **Retry-Missed Mode**:
   - Support running enrichment specifically on previously missed/un-enriched albums (without re-querying already enriched albums) and report `{ attempted, enriched, stillMissed }` clearly.

## Acceptance Criteria

1. Unit tests verify title normalization, `429`/`503` backoff retry behavior (with mocked timers/fetch), and retry-missed filtering.
2. Dry-run / live enrichment run against the local library measurably reduces the ~87 missed albums without corrupting existing `TrackMetadata`.
3. `pnpm check` passes cleanly.
