# ADR 005: Family Mode, Clean Variants, and Non-Destructive Instrumental-Stem Splicing

- **Status**: Accepted
- **Date**: 2026-12-21
- **Related**: [ADR 002](002-sqlite-wal-and-non-destructive-metadata.md), [Spec 006](../specs/006-v6-daily-polish-family-mode-and-discovery.md)

## Context

`hum` needs an Explicit / Clean **`FamilyMode`** that feels seamless—on par with Apple Music and Spotify—while respecting [ADR 002](002-sqlite-wal-and-non-destructive-metadata.md) (never modifying original audio files on disk) and working identically across Desktop, iPhone PWA, and Airplane Mode `OfflineBundle`s.

Naive approaches fall short:
- Muting or ducking the entire mix over explicit words creates jarring "black holes" of dead silence that ruin musical momentum.
- Real-time browser Web Audio vocal cancellation cannot run on iOS WebKit (where `AudioContext` is forbidden for background playback continuity) and would not carry over into offline cached audio.

## Decision

1. **Track-Level `ContentRating` (`'explicit' | 'clean' | 'unknown'`)**:
   - Stored in SQLite on `tracks` (`content_rating` + `content_rating_source`: `'tag' | 'lyrics' | 'manual' | 'unknown'`).
   - Explicit `Track`s display an `E` badge across track rows, album views, and Now Playing.
2. **Unified `CleanVariant` Table (`clean_variants`)**:
   - Maps an explicit `Track` (`track_id`, `UNIQUE`) to either:
     - `kind = 'linked_track'` (`linked_track_id` pointing to another owned clean `Track` in the library), OR
     - `kind = 'generated_audio'` (`generated_audio_path` pointing to an app-managed cached audio derivative under `data/clean-variants/`, outside user `LibraryRoot`s).
3. **Non-Destructive Local AI Instrumental-Stem Splicing (`scripts/clean-audio/`)**:
   - For explicit tracks with no owned clean counterpart, an isolated local Python CLI (mirroring Ticket 040's `scripts/lyrics/` architecture) separates vocals/instrumental with Demucs, reads the track's word-level timestamps from enhanced `.lrc` in SQLite, and splices the **instrumental stem** strictly across explicit word windows (`[startMs - 30ms, endMs + 30ms]` with ~30ms crossfade)—dropping only the explicit word while keeping the beat and instrumentation 100% continuous.
   - Outputs an app-managed `.opus` file in `data/clean-variants/<trackId>.opus` and registers it in `clean_variants`. Original files in `C:\Users\gavin\Music` are read-only and never touched.
4. **Transparent Playback & Offline Swapping**:
   - When `FamilyMode` is enabled:
     - `GET /api/tracks/:id/stream` resolves the `CleanVariant` audio source (either the linked clean track's file or the generated clean `.opus`) and streams/transcodes it transparently under the same `Track` ID—preserving `Preference`, `Playlist` membership, `Lyrics`, and `PlayEvent` history.
     - Explicit tracks **without** a `CleanVariant` are hidden from Library/Browse/SmartPlaylists/Vibes/Autoplay (and skipped in existing queues/manual playlists) rather than bleeped or silenced.
     - Offline downloads (`OfflineBundle`) key their cached audio by `(trackId, quality, variant)` so Family Mode offline playback serves the cached clean audio cleanly.

## Consequences

- **Pros**: Studio-quality radio edits with continuous beat/music; 100% non-destructive; identical behavior on Desktop, iPhone Lock Screen, and Airplane Mode Offline; unified likes/playlists/Recap stats without duplicate tracks.
- **Cons**: Generating stem-spliced variants requires running the local Python CLI on the host PC (one-time per explicit track, resumable and incremental) and consumes modest extra disk space in `data/clean-variants/`.
