# Ticket 084: Editorial Artist Page — On-Device Vision Face-Aware Top-Safe Framing & Seamless Ambient Dissolve

- **Packages**: `apps/ios/Packages/HumKit`, `apps/ios/HumApp`
- **Door Type**: Two-way door (iOS editorial hero framing & visual layout; implements [ADR 009](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md)) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Fix the two visual defects visible in real-device iPhone Air testing of the Editorial Artist Page:
1. Ensure artist portraits **never collide with the Dynamic Island or floating `<` / `•••` pills** via cached on-device Apple Vision face-aware top-safe framing.
2. Eliminate the **hard dark horizontal seam** between the bottom of the hero and *Latest Release* by dissolving the hero continuously into a single shared cohesive ambient canvas color, and refine editorial hero proportions.

## Scope

1. **On-Device Vision Face-Aware Focal Point Detector (`HumKit/Cache/HeroFocalPointDetector.swift`)**:
   - Implement a lightweight, pure-math + Vision (`VNDetectFaceRectanglesRequest`) detector running off-main-thread (`Task.detached(priority: .userInitiated)` / actor-isolated) and caching results in an `NSCache` keyed by image URL/cache key so repeated visits to an Artist page are instant (`0ms`).
   - Compute a pure, unit-testable `HeroFocalFraming` (`verticalAnchor: CGFloat`, `needsTopSafeFeather: Bool`, `safeTopOffsetRatio: CGFloat`) from:
     - Image natural dimensions (`width`, `height`)
     - Container dimensions (`heroWidth`, `heroHeight`, `topSafeInset` — Dynamic Island + floating pill clearance `~104pt`)
     - Detected face bounding boxes in normalized top-down image coordinates (`minY`, `maxY`, taking the union / primary largest face)
   - **Framing Guarantee**:
     - Position the photo so the top of the primary face's head/forehead (with ~18% headroom above the Vision face box, since Vision bounds chin-to-eyebrows) sits **strictly below** `topSafeInset` whenever the image aspect ratio allows vertical shifting.
     - When a tightly cropped source portrait (e.g., 1:1 Deezer `1000×1000` where the artist's head sits at `y = 0.04`) cannot shift down without leaving a top gap, set `needsTopSafeFeather = true` and gently anchor the portrait lower inside the hero while feathering the top edge into a matched upper ambient color wash—so the artist's eyes/face NEVER hide behind the Dynamic Island and never show a harsh edge!
     - When no face is detected (bands, logos, abstract art), fall back to a tasteful upper-third anchor (`y = 0.24`) instead of dead-center (`0.50`).

2. **Seamless Full-Height Ambient Dissolve & Refined Hero Proportions (`ArtistDetailView.swift`, `ArtistHeroBackdropView.swift`, `AlbumDetailView.swift`)**:
   - **Remove the Hard Horizontal Seam**:
     - Compute a single cohesive `ambientCanvasColor` (derived from `ArtworkAmbientColor`, darkened/desaturated into a rich editorial deep tint so text contrast stays `>= 4.5:1` WCAG AA everywhere).
     - Inside `ArtistDetailView`'s `heroHeader`, dissolve the bottom of the hero photo/video smoothly into `ambientCanvasColor` (NOT pure black `HumTheme.background`!), using a multi-stop cubic-feathered gradient (`0.0` clear → `0.42` clear → `0.66` 45% tint → `0.86` 88% tint → `1.0` 100% `ambientCanvasColor`).
     - Below the hero, paint the page body starting at **exact 100% `ambientCanvasColor`** and gradually deepening into `HumTheme.background` over `~480pt` down the scroll view—eliminating the horizontal seam completely!
   - **Refine Editorial Hero Proportions**:
     - Increase resting `heroHeight` on iPhone Air from `430pt` to `~490pt` (clamped gracefully on smaller iPhones via responsive height `min(510, max(440, screenHeight * 0.56))`) while keeping `EditorialHeroPhotoView`'s quantized `baseHeight` stable so pull-to-stretch stays silky 120fps with zero re-decodes (preserving Retro 010's fix!).
     - Refine spacing and proportions of the artist title / wordmark, subtle metadata subtitle (`6 albums · 46 tracks`), and the circular `(i)` · Play · Radio action cluster so it sits cleanly inside the lower ambient feather without obscuring the artist's face.
     - Tighten `Ken Burns` vertical drift range when a face is detected so motion never drifts the face upward into the Dynamic Island.
   - Apply the same seamless ambient dissolve treatment (no black seam between hero and body) to `AlbumDetailView.swift` for visual consistency across both editorial detail pages.

## Acceptance Criteria

1. SwiftPM `HumKitTests` (`HeroFocalFramingTests.swift`) deterministically verify the pure framing math:
   - Tightly-cropped top-of-frame portrait shifts downward and sets `needsTopSafeFeather = true` to keep forehead/eyes below `topSafeInset`.
   - Center-framed tall portrait shifts alignment cleanly so face sits in the sweet spot below the Dynamic Island and above the title cluster without needing top feather.
   - No-face fallback returns upper-third anchor (`0.24`).
   - Vision detector runs strictly off-main-thread and caches results by key.
2. `EditorialHeroPhotoView` preserves stable quantized `baseHeight` (no pull-to-stretch flicker) and pauses Ken Burns on `scenePhase != .active` / `accessibilityReduceMotion` (passing `pnpm check` `arch:check`).
3. GitHub Actions `swift test` and iOS Simulator build pass 100%.
