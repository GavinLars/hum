# Ticket 081: Unified Native iOS `AVAudioEngine` Progressive Streamer, `AVAudioUnitEQ` & `-11 LUFS` Loudness Normalization (`HumKit`)

- **Packages**: `apps/ios/Packages/HumKit`, `apps/ios/HumApp` (wiring + fallback setting)
- **Door Type**: One-way door (Native iOS playback & DSP engine core; implements [ADR 009](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md)) | **Blast Radius**: High
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Achieve **true Apple Music-speed (~100–250ms) playback start** over Tailscale HTTPS AND unlock **native 5-band parametric EQ + `-11 LUFS` loudness normalization + safety peak limiting** on iPhone Air & CarPlay by introducing a unified `AVAudioEngineBackend` conforming to `QueuePlayerBackend`.

## Scope

1. **Pure Effective EQ & Loudness Math (`HumKit/Audio/EffectiveEqCalculator.swift`)**:
   - Mirror `@hum/domain/src/eq.ts` 1:1 in pure Swift (`Sendable`, `nonisolated`):
     - `EqBands` (`hz60`, `hz230`, `hz910`, `hz3600`, `hz14000`), `EqSettings` (`bands`, `preampDb`), `EQ_MIN_DB = -12`, `EQ_MAX_DB = 12`, `LOUDNESS_TARGET_LUFS = -11.0`, `AUTO_EQ_PREAMP_MIN_DB = -4.0`, `AUTO_EQ_PREAMP_MAX_DB = 6.0`, vocal midrange protection (`230 Hz` & `910 Hz` Auto-EQ cuts floored at `-0.8 dB`), and `14 kHz` Auto-EQ boost capped at `+1.5 dB`.
     - `computeEffectiveEq(profile:trackOverride:analysis:eqEnabled:autoEqEnabled:loudnessNormalizationEnabled:) -> EffectiveEqResult` returning clamped 5-band gains + combined preamp dB (`basePreamp + manualPreamp + loudnessPreamp`).

2. **Native DSP Audio Graph (`HumKit/Audio/HumAudioDSPGraph.swift`)**:
   - Wraps `AVAudioEngine` with:
     - Primary `AVAudioPlayerNode` (and secondary pre-primed `AVAudioPlayerNode` for gapless next-track handoff)
     - `AVAudioUnitEQ(numberOfBands: 5)` configured to exact `@hum/domain` bands:
       - Band 0: `60 Hz`, `.lowShelf`
       - Band 1: `230 Hz`, `.parametric`, bandwidth matched to `Q = 1.1` (`~1.28 octaves`)
       - Band 2: `910 Hz`, `.parametric`, `Q = 1.1`
       - Band 3: `3600 Hz`, `.parametric`, `Q = 1.1`
       - Band 4: `14000 Hz`, `.highShelf`
     - Live `globalGain` applying combined preamp + `-11 LUFS` loudness normalization (smoothly updated with zero pops when switching tracks or adjusting sliders!)
     - Safety peak limiter (`AVAudioUnitDynamicsProcessor` configured as a transparent limiter at `-0.3 dBFS` threshold / fast attack so bass/treble EQ boosts never digitally clip on AirPods or CarPlay).
   - Cleanly handles `AVAudioEngineConfigurationChange` (Bluetooth/CarPlay route switches), `AVAudioSession` interruptions, and `mediaServicesWereReset` without crashing or dropping background playback.

3. **Progressive Single-GET Audio Streamer (`HumKit/Audio/ProgressiveAudioStreamReader.swift`)**:
   - For **remote streams** (`?mode=progressive` on `HumURLBuilder` for remote `AVAudioEngineBackend` streams):
     - Issues **ONE single authenticated `URLSession` `GET` request** (`Authorization: Bearer`, `Accept-Encoding: identity`)—zero sequential `bytes=0-1` / `moov` / `mdat` Range probes and zero `AVPlayer` stall heuristics!
     - Feeds incoming chunks directly into CoreAudio `AudioFileStreamOpen` / `AudioFileStreamParseBytes` (supporting M4A/MP4, ADTS AAC, MP3, FLAC, WAV) → `AVAudioConverter` (to standard float32 interleaved/non-interleaved engine PCM format) → bounded thread-safe PCM buffer queue.
     - Begins scheduling buffers onto `AVAudioPlayerNode` as soon as the first ~150ms of PCM frames are ready (~100–250ms audible start!).
     - Spools downloaded raw bytes into a bounded temporary cache file (excluded from iCloud backup, evicted on track teardown/LRU) so seeking within already-downloaded bytes is instantaneous (0 network RTT!), and seeking ahead of the downloaded frontier cleanly cancels and issues a single `Range` stream (or waits briefly if near frontier) on cached M4A files.
   - For **local offline `file://` assets**:
     - Opens directly via `AVAudioFile` and streams chunks onto `AVAudioPlayerNode` with ~10–20ms start and sample-accurate instant seeking.

4. **`AVAudioEngineBackend` (`QueuePlayerBackend` Conformance) & Engine Wiring**:
   - Conforms cleanly to `QueuePlayerBackend` on `@MainActor`, emitting exact 10Hz `PlaybackTimeAnchor` updates (using `playerNode.lastRenderTime` / `playerTime(forNodeTime:)` for rock-solid monotonic playhead accuracy!), `.loading`, `.buffering`, `.playing`, `.paused`, `.failed`, `.currentItemChanged`, and `.itemDidPlayToEnd`.
   - Pre-buffers the next queued track (starting progressive header/initial-chunk download on the next item when the current track is playing) for seamless gapless transitions on iPhone & CarPlay.
   - Wire into `HumAudioEngine` as the default backend on iOS, exposing a clean `applyEqSettings(_:)` seam and an optional Settings toggle (`Audio Engine: Hum Engine (Fast + EQ)` vs `Classic Player (Fallback)`) so Gavin can A/B compare or fall back safely at any time.
   - Also apply quick-start improvements to `AVQueuePlayerBackend` (`automaticallyWaitsToMinimizeStalling = false` when cached/ready, drop `AVURLAssetPreferPreciseDurationAndTimingKey` on remote streams, `remotePreferredForwardBufferDuration = 1.5`) so even the fallback player starts faster!

## Acceptance Criteria

1. SwiftPM `HumKitTests` (running on macOS/CI via `swift test` under Swift 6 strict concurrency `SWIFT_STRICT_CONCURRENCY = complete`) verify:
   - `EffectiveEqCalculatorTests`: 100% parity with `@hum/domain` (`-11 LUFS` target, `[-4, +6] dB` loudness clamp, `230 Hz`/`910 Hz` `-0.8 dB` floor, `14 kHz` `+1.5 dB` ceiling, manual override precedence, `[-12, +12]` dB clamping, bypass behavior).
   - `AVAudioEngineBackend` / `ProgressiveAudioStreamReader` unit tests (with synthetic local WAV/AAC test fixtures and mock `URLProtocol` progressive streams): playback starts on first chunk, monotonic `PlaybackTimeAnchor` advances accurately and freezes on pause/buffer, seek updates anchor cleanly, gapless next-item handoff fires `itemDidPlayToEnd` + `currentItemChanged` once, and `FamilyMode` fail-closed blocks un-cleaned explicit tracks before any network request.
2. `HumAudioEngineTests` (all existing suites) remain 100% green, and `pnpm check` (Windows `arch:check` Swift static audit) passes with zero violations.
3. iOS Simulator build in GitHub Actions compiles cleanly with zero Swift 6 concurrency warnings/errors.
