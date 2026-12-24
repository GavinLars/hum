# Ticket 086: Editorial Fluid-Mesh Poster Cards on iOS & Desktop Web (`Made for You`, `Quick Vibes` & Collection Detail Views)

- **Packages**: `apps/ios/HumApp`, `apps/ios/Packages/HumKit`, `apps/web`
- **Door Type**: Two-way door (Home poster cards & Editorial Collection detail UI across iOS + Desktop Web; implements [ADR 009](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md)) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Replace the small flat Quick Vibes rectangles and plain Heavy Rotation track list with rich, signature **fluid-mesh editorial poster cards** inspired by Apple Music's *Your Essentials* and *Heavy Rotation*—featuring `hum`'s own tasteful brand mark, bold centered display typography, dynamic owned-artist rosters, 1-tap glass Play buttons, and full collection detail views on **both iOS and Desktop Web**.

## Scope

1. **Signature Fluid-Mesh Poster Card Component — iOS (`apps/ios/HumApp/Views/Components/EditorialPosterCardView.swift`)**:
   - Generous vertical poster proportions (`~216×272pt` for `Made for You`, `~176×224pt` for `Quick Vibes` so two cards + peek fit cleanly on iPhone Air!).
   - **Layered Fluid-Mesh Silk Art**:
     - Uses iOS 18 `MeshGradient` (3×3 control points with custom silk-wave bezier luminance ridges + soft radial specular highlight + subtle vignette for guaranteed WCAG AA text contrast) with bespoke multi-stop palettes for:
       - `Heavy Rotation` (luminous amber-gold / tangerine / burnt-sienna silk folds)
       - `Your Essentials` (electric royal-violet / magenta-rose / deep-indigo silk wave)
       - `Unheard Gems` (deep teal / emerald-cyan / midnight-cobalt luminescence)
       - Each of the 7 `Vibe`s (`Car`, `Flight`, `Focus`, `Gym`, `Late Night`, `Chill`, `Hype`) mapped to its own distinct rich fluid-mesh palette (never flat 2-stop linear gradients!).
     - Static/GPU-lightweight rendering (zero continuous frame-burn in scroll carousels; respects `accessibilityReduceMotion` and stays locked at 120fps).
   - **Editorial Typography & Signature `hum` Mark**:
     - Top-right tasteful **`hum`** mark (subtle waveform glyph + lowercase `hum` wordmark in crisp white—signature `hum` identity!).
     - Centered bold editorial display title (e.g., `Heavy\nRotation`, `Your\nEssentials`, `Late\nNight`, `Car`, `Gym`).
     - Bottom dynamic owned-artist roster formatted cleanly (`"Olivia Rodrigo, Zach Bryan, Harry Styles, Halsey, and more"`, `lineLimit(3)` with graceful fallback subtitle if `<2` artists).
     - Floating Liquid Glass **1-tap Play button** (bottom-right or top-left with `44×44pt` hit target + loading spinner while starting) so tapping the Play badge starts playback immediately while tapping anywhere else on the card opens the full Collection / Vibe view!

2. **iOS Home Layout Upgrade & Collection Detail View (`HomeTabView.swift`, `EditorialCollectionDetailView.swift`, `HumNavigationRoute.swift`)**:
   - Add a dedicated **"Made for You"** horizontal poster carousel near the top of `HomeTabView` (right below `hum` DJ / Continue Listening) showcasing **Heavy Rotation**, **Your Essentials**, and **Unheard Gems** poster cards.
   - Upgrade **Quick Vibes** to use the new fluid-mesh poster cards with dynamic owned-artist rosters, filtering out tiny `< 3`-track Vibes (such as 1-track `Focus`) from the Home carousel while keeping all 7 Vibes accessible in the Playlists & Vibes tab (`onOpenVibes`).
   - Add `.editorialCollection(EditorialCollection)` route to `HumNavigationRoute` and build `EditorialCollectionDetailView.swift`:
     - Full-bleed fluid-mesh header matching the tapped poster card (dissolving seamlessly into the dark ambient body, reusing `EditorialFloatingHeaderBar`).
     - Prominent **Play**, **Shuffle**, and **Flow Order** actions + complete playable track list with artwork, `ContentRatingBadgeView`, and `TrackRowView` actions.

3. **Desktop Web Parity (`apps/web/src/components/EditorialPosterCard.tsx`, `HomeView.tsx`, `EditorialCollectionView.tsx`, `apps/web/src/styles/`)**:
   - Build matching `EditorialPosterCard.tsx` using layered organic CSS radial/conic mesh gradients, silk sheen overlay, `hum` corner mark, bold centered display title, bottom owned-artist roster, and 1-tap Play button.
   - Upgrade Desktop Web `HomeView.tsx` with the **"Made for You"** poster carousel (`Heavy Rotation`, `Your Essentials`, `Unheard Gems`) and redesigned **Quick Vibes** poster cards (filtering `< 3`-track Vibes on Home while keeping all 7 in Playlists).
   - Add `EditorialCollectionView.tsx` routed cleanly through `use-url-routing.ts` (`/collections/:id`) with Play, Shuffle, Flow Order, and full track list (lazy-loaded or compact to keep `index-*.js` well under `500 kB`).
   - Preserve 1:1 CSS `@import` manifest parity across `app.css` and `main.tsx` and keep every stylesheet `< 1,500` lines and every TS file `< 700` lines.

## Acceptance Criteria

1. On iOS (`apps/ios/HumApp`), `HomeTabView` renders the **Made for You** poster carousel (`Heavy Rotation`, `Your Essentials`, `Unheard Gems`) and upgraded **Quick Vibes** fluid-mesh poster cards (hiding `< 3`-track Vibes on Home), tapping the glass Play button starts playback immediately, and tapping a card navigates to `EditorialCollectionDetailView` / `VibeDetailView`.
2. On Desktop Web (`apps/web`), `HomeView` renders matching fluid-mesh poster cards and `/collections/:id` opens `EditorialCollectionView` cleanly via `use-url-routing.ts` (including refresh and browser Back/Forward).
3. Zero engineering jargon in UI copy (`arch:check`), `bundle:check` (`<= 500 kB` per chunk), `pnpm check` (Windows), and GitHub Actions `swift test` + Simulator build all pass 100%.
