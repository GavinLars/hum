# Ticket 032: Lyrics Accuracy, Fix-Lyrics Picker & Word-by-Word Sync

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Scope

Improve lyrics accuracy (fewer wrong-version / weird parenthetical matches) and bring smooth **word-by-word** highlighting to all synced tracks while keeping tap-to-seek anchored to the beginning of each line:

1. **Smarter LRCLIB Matching (`apps/server` / lyrics fetcher)**:
   - When querying LRCLIB (`/api/search` fallback or candidate list), rank candidates using:
     - Exact/normalized `title` + `artist` + `album` match bonus
     - Tight `durationSeconds` proximity penalty (reject or heavily penalize candidates > ±6s off when closer matches exist, avoiding radio edits / live / remix / cover mismatches)
     - Prefer synced lyrics over plain lyrics when score is close.

2. **"Fix Lyrics" Picker & Editor (`apps/server`, `apps/web`)**:
   - Add API endpoints:
     - `GET /api/tracks/:id/lyrics/candidates` — returns ranked LRCLIB search candidates (title, artist, album, duration, synced badge, preview snippet) so the user can pick the exact right version.
     - `PUT /api/tracks/:id/lyrics` — save a user-selected candidate or custom edited/pasted `.lrc` / plain lyrics into SQLite (marking `source: "manual"` or preserving edited `.lrc` so auto-fetch won't overwrite it).
   - Add a subtle **"Fix Lyrics"** button in the Lyrics footer (desktop & mobile) to switch candidates, edit/paste `.lrc` text, or re-fetch.

3. **Word-by-Word Highlighting with Line-Start Seek (`packages/domain`, `apps/web/src/components/SyncedLyricsView.tsx`)**:
   - Keep native enhanced `.lrc` word timings (`<mm:ss.xx>`) as first priority whenever present.
   - When a synced lyric line has line-level timestamps (`startTimeMs` → next line's `startTimeMs`, capped for long instrumental gaps) but no native word timestamps, synthesize proportional per-word timings in `@hum/domain` (weighted by character/syllable length + punctuation pauses) so **every synced track** renders smooth 60fps Apple-Music-style word-by-word fill.
   - **Seek invariant**: Tapping/clicking anywhere on a lyric line (even on a specific word in the middle of the line) MUST always seek playback to the **beginning of that line** (`line.startTimeMs / 1000`).

## Acceptance Criteria

1. Unit tests in `packages/domain` verify:
   - Synthesized word timings preserve exact line text, cover `[line.startTimeMs, lineEndMs]` monotonically, and handle long instrumental gaps without stretching the last word across 30 seconds of silence.
   - LRCLIB candidate ranking prefers matching duration/album/artist over mismatched edits.
2. Server-backed contract tests cover `GET /api/tracks/:id/lyrics/candidates` and `PUT /api/tracks/:id/lyrics`.
3. UI verification confirms smooth word-by-word progression on standard line-synced tracks, clicking any word/line seeks to `line.startTimeMs`, and the "Fix Lyrics" picker swaps/saves lyrics cleanly.
4. `pnpm check` passes cleanly.
