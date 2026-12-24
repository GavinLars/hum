# Ticket 083: Apple Music-Grade Word-by-Word Lyrics Continuity, Horizontal Sweep & Instrumental Beat Dots

- **Packages**: `apps/ios/Packages/HumKit`, `apps/ios/HumApp`
- **Door Type**: Two-way door (Lyrics timing state machine + SwiftUI rendering; implements [ADR 009](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md)) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Fix the jarring word-by-word cut-off and flat opacity fade observed on iPhone Air so synced lyrics feel fluid, musical, and Apple Music-grade across all 677 enhanced word-synced tracks and all line-synced tracks.

## Scope

1. **Continuous Lyrics Timing State Machine (`HumKit/Lyrics/LyricsParser.swift`)**:
   - Keep `findActiveLineIndex(in:atTimeMs:)` backwards-compatible for strict range queries, and add a rich `LyricsPlaybackSnapshot` API:
     ```swift
     public struct LyricsPlaybackSnapshot: Equatable, Sendable {
         public let activeLineIndex: Int?
         public let lastCompletedLineIndex: Int?
         public let upcomingLineIndex: Int?
         public let isHoldingAcrossShortGap: Bool
         public let instrumentalBreak: InstrumentalBreakState? // active when intro or gap >= 3500ms
     }
     ```
   - **Eliminate abrupt cut-offs on short inter-line gaps (`< 3.5s`)**:
     - When `currentTimeMs` passes `line.endTimeMs` (e.g., `today<00:13.17>`) and the next line starts within `< 3500ms` (e.g., `[00:14.76]`), keep `activeLineIndex = index` with `isHoldingAcrossShortGap = true` so all words stay smoothly completed at `1.0` until the next line takes over—never snapping to `nil` or flipping `isPast` to `false`!
   - **Instrumental Break Detection (`>= 3.5s` or Intro before first line)**:
     - When `currentTimeMs` is before the first line (with `>= 1.5s` until line 0) OR inside a true instrumental gap `>= 3500ms` between `line.endTimeMs` and `nextLine.startTimeMs`, set `instrumentalBreak = InstrumentalBreakState(startMs: ..., endMs: ..., progress: 0...1)` and keep `lastCompletedLineIndex` populated so past lines remain softly dimmed (`0.30`) rather than flashing bright!
   - **Smoothed Word Progress Curve**:
     - Add `LyricsParser.smoothedWordProgress(for:atTimeMs:)` applying a gentle ease-out/S-curve over each word's `[startTimeMs, endTimeMs]` window (with a minimum visual sweep floor of `90ms` for ultra-short tagged words like `"I"` or `"a"` so words never blink instantaneously).

2. **Apple Music-Grade Word-by-Word Sweep & Stable Identity (`NowPlayingLyricsView.swift`)**:
   - **Stable View Identity**: Never destroy/recreate views by switching between `if isActive { enhancedWordsText }` and `else { Text(line.text) }`. Render every word-synced line through one consistent `WordSyncedLyricLineView` (active vs past vs upcoming styling animated smoothly via SwiftUI spring/opacity/blur/scale).
   - **Smooth Horizontal Left-to-Right Progressive Fill Sweep**:
     - Build a lightweight custom SwiftUI `LyricWordFlowLayout` (`Layout` protocol, wrapping words cleanly across multiple lines with exact baseline/line-height alignment) so each `SyncedLyricWord` is rendered with:
       - Base dim white text (`white.opacity(0.36)`)
       - Overlaid bright white text (`Color.white`) masked by a **soft-feathered horizontal wipe** (`LinearGradient` mask sweeping smoothly from `0 → 1` across the word's width using `smoothedWordProgress`), giving the unmistakable Apple Music syllable-fill sweep!
       - Subtle vertical float (`y: -1.5pt` while active/sung, easing back smoothly) and soft white glow radius when actively sung.
   - **Clean Line-Synced-Only Emphasis**:
     - For tracks without `<mm:ss.xx>` word tags, preserve crisp whole-line Apple Music highlight (full bright white + subtle scale `1.03` + soft glow, with smooth entry/exit transitions and zero fake word guesses).
   - **Pulsing 3-Dot Instrumental Indicator (`• • •`)**:
     - During `instrumentalBreak`, render a tasteful inline 3-dot animated progress pill positioned right before `upcomingLineIndex` (respecting `accessibilityReduceMotion` and pausing when `!isPlaying || !isVisible || scenePhase != .active`).
   - Preserve existing `arch:check` invariants: eager `VStack` inside `ScrollViewReader`, `TimelineView` paused on `!audioEngine.isPlaying || !isVisible || scenePhase != .active`, tap-a-line-to-seek, and `±0.25s` sync offset popover.

## Acceptance Criteria

1. SwiftPM `LyricsParserTests.swift` verifies:
   - Short inter-line gap (`< 3500ms`, e.g. `13170ms → 14760ms`) holds `activeLineIndex` continuously with `isHoldingAcrossShortGap == true` and `instrumentalBreak == nil`.
   - Long instrumental gap (`>= 3500ms`) sets `instrumentalBreak` with accurate `[0, 1]` progress while keeping `lastCompletedLineIndex` intact (so past lines stay marked past).
   - Intro before line 0 (`>= 1500ms`) emits intro `instrumentalBreak`.
   - `smoothedWordProgress` is monotonic in `[0, 1]`, handles zero-duration / short `< 90ms` words cleanly, and honors `syncOffsetMs`.
2. `NowPlayingLyricsView.swift` keeps `VStack`, `scenePhase != .active` pause, `accessibilityReduceMotion`, and zero `LazyVStack` (passing `pnpm check` `arch:check`).
3. GitHub Actions `swift test` and iOS Simulator build pass 100%.
