# Ticket 077: iOS Editorial Artist & Album Pages (Photo/Video Hero, Ambient Wash & Similar Artists)

- **Packages**: `apps/ios` (`HumKit`, `HumApp`)
- **Door Type**: Two-way door (Native SwiftUI Artist & Album detail views consuming Ticket 074's `ArtistMedia` API) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (High)

## Goal

Deliver the signature **Apple Music-inspired Editorial Artist Page** (with `hum`'s own touch) and matching **Editorial Album Page** on iPhone Air: full-bleed edge-to-edge photo or looping muted video hero dissolving seamlessly into an ambient color wash, floating Liquid Glass header controls, **`i` (Bio) / Play / Radio** cluster, **Latest Release** glass card, **Top Tracks**, **Albums** vs. **Singles & EPs** split carousels, and circular real-photo **Similar Artists**.

## Scope

1. **`HumKit` Artist Media Support**:
   - Add `ArtistMedia` & `SimilarArtist` Codable models + `HumAPIClient.getArtistMedia(name:)` + authenticated URL builders for `/portrait`, `/hero-image`, `/wordmark`, and `/hero-video`, plus Swift unit tests with real JSON fixtures.
   - Add pure discography classifier helper (`ArtistDiscographyClassifier`) splitting owned releases cleanly into **Latest Release**, **Albums** (full-length releases), and **Singles & EPs** (1–6 track releases or `- Single` / `EP` titles) with unit tests.

2. **Full-Bleed Editorial `ArtistDetailView` (`HumApp`)**:
   - **Edge-to-Edge Hero** (extends behind status bar / Dynamic Island with stretchy parallax on pull-down):
     - Plays seamless muted looping `AVPlayer` (`AVPlayerLooper` with authenticated `AVURLAsset` headers, `isMuted = true`, never interrupting `HumAudioEngine`'s `AVAudioSession`!) when `heroVideoUrl` is available.
     - Otherwise displays the high-res `heroImage` (or `portrait` fallback) with subtle **cinematic Ken Burns motion** — never a flat static box.
     - Dissolves seamlessly into the page background using a color-extracted ambient gradient (`accentHex` / artwork color).
   - **Floating Liquid Glass Header**: Circular glass `<` back button and `•••` menu pill hovering cleanly over the hero (transitioning smoothly to a frosted navigation bar title as you scroll down).
   - **Hero Identity & Action Cluster**: Centered expressive artist title (or cached transparent `wordmark` when available) + circular glass **`i` (Artist Bio sheet)** · large white **Play** · circular glass **`★` / Start Radio** buttons.
   - **Latest Release Frosted Glass Card**: Cover art, release year, title, `E` badge, track count, and 1-tap Play / Queue action.
   - **Top Tracks (`>`)**: Compact 5-row list (expandable to all tracks) with square rounded artwork, `Album · Year`, `E` badge, `↓` offline indicator, and `•••`.
   - **Albums** & **Singles & EPs**: Crisp horizontal carousels with cover art, title, `E` badge, and year.
   - **Similar Artists (`>`)**: Horizontal circular **real-portrait** carousel navigating straight to each owned similar artist.

3. **Editorial `AlbumDetailView` Polish (`HumApp`)**:
   - Matching full-bleed ambient color wash header, crisp square artwork with soft shadow, prominent **Play** / **Shuffle** / **Smart Flow (`FlowOrder`)** / **Download** glass pills, canonical `(discNumber, trackNumber)` track list with `↓` offline indicator, and clickable Artist link.

## Acceptance Criteria

1. Looping muted artist hero video plays silently without ducking, pausing, or interfering with active music playback in `HumAudioEngine` (even on Bluetooth/CarPlay!).
2. Artists without a hero video display crisp high-res photos with smooth Ken Burns motion and ambient color wash; artists without external media fall back gracefully to album artwork with zero broken UI.
3. Swift unit tests in `HumKit` cover `ArtistMedia` Codable decoding, `ArtistDiscographyClassifier` (Latest Release / Albums / Singles & EPs), and authenticated hero-video URL building.
4. Both Windows `pnpm check` and GitHub Actions `swift test` + iOS Simulator build pass 100%.
