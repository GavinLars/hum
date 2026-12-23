# Glossary (Ubiquitous Language)

> Inspired by Eric Evans' *Domain-Driven Design*. Every database table, TypeScript type, API route, React component, spec, and prompt MUST use these exact terms.
> When a new domain concept emerges during grilling, mint it here before writing code.

| Term | Canonical Code Name | Definition |
| :--- | :--- | :--- |
| **Library Root** | `LibraryRoot` | A directory on the host PC registered with `hum`. Either a `watched` root (user's existing music folders, read-only) or the `uploads` root (app-managed directory for files uploaded via the web UI). |
| **Track** | `Track` | A single indexed audio file in SQLite. Combines immutable **File Info** (relative path, `LibraryRoot` ID, content hash, codec, bitrate, duration, size) with editable, non-destructive **Track Metadata**. |
| **Track Metadata** | `TrackMetadata` | Editable descriptive fields stored in SQLite (`title`, `artist`, `album`, `albumArtist`, `trackNumber`, `year`, `genres`). Seeded from audio tags on import; edits never touch the audio file on disk. |
| **Preference** | `Preference` | A 3-state taste signal on a `Track`: `'liked' \| 'neutral' \| 'disliked'`. Defaults to `'neutral'`. |
| **Tag** | `Tag` | A user-defined lowercase label attached to one or more `Track`s (e.g., `gym`, `late-night`, `instrumental`), used for filtering and `SmartPlaylist` rules. |
| **Smart Playlist** | `SmartPlaylist` | A saved dynamic playlist defined by a `RuleGroup`, a `SortOrder`, and an optional `limit`. Evaluated on the server against SQLite. By default, `disliked` tracks are excluded unless a rule explicitly targets `preference = 'disliked'`. |
| **Playlist** | `Playlist` | A user-curated manual playlist storing an ordered, duplicate-free list of `Track` IDs (`position`), optional `description`, and cover configuration (`mosaic` \| `gradient` preset \| custom image) in SQLite. Distinct from `SmartPlaylist`, displayed alongside it in the Playlists view. |
| **Vibe** | `Vibe` | One of 7 curated mood/scenario presets (`car`, `flight`, `focus`, `gym`, `late-night`, `chill`, `hype`) surfaced inside the Smart Playlists section. A `Track` can belong to multiple `Vibe`s via canonical `Tag`s, combined with smart genre/preference fallback rules so Vibes work out of the box. |
| **Rule Group** | `RuleGroup` | A recursive boolean filter node (`combinator: 'and' \| 'or'`) containing `RuleCondition` leaves and/or nested `RuleGroup` children. |
| **Rule Condition** | `RuleCondition` | A single predicate on a `Track` field (e.g., `genre contains 'ambient'`, `preference equals 'liked'`, `tag includes 'night'`, `durationSeconds >= 180`). |
| **Playback Queue** | `PlaybackQueue` | The client-side ordered list of `Track` IDs currently queued for playback, along with current index, shuffle state, and repeat mode (`'off' \| 'all' \| 'one'`). |
| **Stream Profile** | `StreamProfile` | How a `Track` is delivered over HTTP: `'direct'` (raw byte-range stream of original file) or `'transcoded'` (on-the-fly FFmpeg stream to AAC/MP3 for iOS-incompatible codecs or mobile bandwidth limits). |
| **Offline Bundle** | `OfflineBundle` | A `SmartPlaylist` (or explicit set of `Track`s) cached locally on a client device (PWA Cache Storage + IndexedDB manifest) for offline playback, particularly on iPhone. |
| **Artwork** | `Artwork` | Content-addressed cover image extracted read-only from embedded audio tags (or folder cover art), deduplicated by hash on disk so all tracks on an album share one cached image, referenced by `Track.artworkHash`. |
| **Lyrics** | `Lyrics` | Plain or time-synced (`.lrc` / enhanced word-by-word) lyrics cached in SQLite for a `Track`, sourced read-only from embedded tags, sidecar `.lrc` files, or LRCLIB, and optionally cached inside `OfflineBundle`s. |
| **Listening Profile** | `ListeningProfile` | A named output-device equalizer profile (e.g., `Flat`, `Car`, `Headphones`, `Bluetooth Speaker`, `Desktop`) storing 5-band EQ gains and preamp dB in SQLite. |
| **Track EQ Override** | `TrackEqOverride` | Per-track fine-tuning EQ offsets (5-band gains + preamp dB) stored in SQLite and combined with the active `ListeningProfile` during playback. |
| **Track Audio Analysis** | `TrackAudioAnalysis` | Read-only FFmpeg acoustic analysis cached in SQLite for a `Track` (`integratedLufs`, `recommendedPreampDb`, and 5-band `autoEqBands`), powering automatic loudness normalization and per-song Auto-EQ. |
| **Play Event** | `PlayEvent` | A timestamped listening record (`trackId`, `playedAt`, `listenedSeconds`, `completed`) stored in SQLite to power artist play-time totals and Recap stats. |
| **Scan Run** | `ScanRun` | A recorded execution of the `LibraryIndexer` against one or more `LibraryRoot`s, tracking added, updated, missing, and errored files. |
| **Content Rating** | `ContentRating` | Advisory classification on a `Track`: `'explicit' \| 'clean' \| 'unknown'`, derived from embedded tags, lyrics scanning, or manual override, and displayed as an `E` badge when `'explicit'`. |
| **Clean Variant** | `CleanVariant` | A non-destructive clean audio counterpart linked to an explicit `Track` in SQLite—either another owned `Track` (`linkedTrackId`) or an app-managed cached instrumental-stem-spliced audio file (`generatedAudioPath`). Original audio files on disk are never modified. |
| **Family Mode** | `FamilyMode` | Persisted global listening mode (`familyMode: boolean`) that transparently streams and caches each explicit `Track`'s `CleanVariant` when available, and hides/skips un-cleaned explicit `Track`s (never bleeping or muting to silence). |
| **Artist Top Track** | `ArtistTopTrack` | Cached real-world popularity ranking for an artist's tracks (fetched from zero-key public APIs such as Deezer/ListenBrainz and matched to owned `Track`s in SQLite) surfaced on Artist pages. |
| **Radio Seed** | `RadioSeed` | A `Track`, artist, or album used to generate an owned-library Radio or Autoplay continuation queue from genres, `Vibe`s, `TrackAudioAnalysis`, and `Preference` signals. |
| **Profile** | `Profile` | A household listener profile (name, avatar color/initials, optional 4-digit PIN hash) stored in SQLite. Scopes personal `Preference`s, `Playlist`s, `SmartPlaylist`s, `PlayEvent`s, `ListeningProfile`s, `TrackEqOverride`s, `FamilyMode`/`Hide Live Recordings` settings, and `DjSession` taste while sharing the underlying music library. |
| **Audio Features** | `AudioFeatures` | Extended acoustic descriptors stored alongside `TrackAudioAnalysis` in SQLite (`bpm`, Camelot `musicalKey`, `energy`, `valence`, `introSilenceMs`, `outroSilenceMs`), powering automatic `Vibe` tagging, `FlowOrder` sequencing, Desktop Crossfade cueing, and `DjSet` curation. |
| **Flow Order** | `FlowOrder` | A transition-aware track sequencing algorithm that orders a `PlaybackQueue`, `Playlist`, or `DjSet` by compatible BPM, Camelot harmonic key, and smooth energy progression so consecutive tracks blend naturally on all devices. |
| **Sleep Timer** | `SleepTimer` | A cross-platform playback countdown timer (`15m`, `30m`, `45m`, `60m`, or `'end_of_track'`) that cleanly pauses playback when expired (with a gentle volume fade-out on Desktop and clean stop on iOS WebKit). |
| **DJ Session / DJ Set** | `DjSession` / `DjSet` | A `Profile`-scoped personalized continuous listening mode (`hum` DJ) organized into themed 3–5 track chapters (`DjSet`) sequenced via `FlowOrder`, with live reason banners, 1-tap "Switch Vibe / Next Set" pivoting, and adaptive learning from completions and skips. |
| **Metadata Cleanup Plan** | `MetadataCleanupPlan` | A previewable, non-destructive batch of SQLite `TrackMetadata` fixes (artist alias merges, `"Artist - "` / junk-tag title stripping, and release-year normalization) with explicit user approval and reversible batch snapshots. |

## Naming Rules

- **Do NOT use**: `Song`, `AudioItem`, `MusicFile`, `Favorite`, `ThumbUp`, `Mix` (unless explicitly minted in this glossary).
- **Always use**: `Track`, `Preference` (`liked` / `neutral` / `disliked`), `Tag`, `SmartPlaylist`, `OfflineBundle`.
