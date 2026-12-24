# Ticket 085: Server `EditorialCollection` Engine (`Heavy Rotation`, `Your Essentials`, `Unheard Gems`) & Enriched Vibe Artist Rosters

- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web` (client types/contract), `apps/ios/Packages/HumKit`
- **Door Type**: Two-way door (Additive domain schemas, DB queries & Home API response fields; implements [ADR 009](../adr/009-avaudioengine-progressive-streaming-and-editorial-v10.md)) | **Blast Radius**: Medium
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Power Apple Music-inspired editorial poster cards (**Heavy Rotation**, **Your Essentials**, **Unheard Gems**, and **Quick Vibes**) across both iOS and Desktop Web with genuine, `Profile`-scoped personalized track curation and dynamic owned-artist rosters (`"Olivia Rodrigo, Zach Bryan, Harry Styles, ..."`).

## Scope

1. **Domain Schemas (`packages/domain/src/home.ts`, `packages/domain/src/index.ts`)**:
   - Define `EditorialCollectionIdSchema = z.enum(["heavy-rotation", "your-essentials", "unheard-gems"])` and `EditorialCollection`:
     - `id`: `"heavy-rotation" | "your-essentials" | "unheard-gems"`
     - `title`: `"Heavy Rotation" | "Your Essentials" | "Unheard Gems"`
     - `subtitle`: concise consumer copy (e.g., `"Your most-played tracks lately"`, `"All-time favorites and defining artists"`, `"Fresh picks waiting in your library"`)
     - `paletteKey`: `"amber-gold" | "violet-rose" | "emerald-cyan"`
     - `artistNames`: `readonly string[]` (up to 8 distinct owned primary artist display names in ranked order)
     - `trackCount`: non-negative integer
     - `previewTracks`: `readonly Track[]` (lightweight preview list for instant 1-tap play from Home)
   - Extend `HomeVibeCard` with `artistNames: readonly string[]` (up to 8 distinct owned artist names drawn from the Vibe's matched tracks, ranked by frequency & preference/play activity).
   - Add `editorialCollections: readonly EditorialCollection[]` to `HomeFeedResponse` (keeping existing `rediscover` and `unheardGems` arrays intact for backwards compatibility with older clients during TestFlight rollout!).
   - Define `EditorialCollectionDetailResponse` (`collection: EditorialCollection`, `tracks: readonly Track[]`, `hideLiveRecordings: boolean`, `familyMode: boolean`, `generatedAt: string`).

2. **Personalized Curation Queries (`packages/db/src/home-repository.ts` or dedicated `editorial-collections.ts`)**:
   - Every query MUST be strictly `Profile`-scoped via `buildProfileTrackQueryParts(profileId)`, exclude `disliked` and `missing = 1` tracks, and honor `familyMode` (fail-closed) and `hideLiveRecordings` (preserving `liked` override).
   - **`Heavy Rotation` (`heavy-rotation`, up to 40 tracks)**:
     - Ranks tracks by recent play velocity (weighted `PlayEvent` count & completed plays over the last 30–60 days, with graceful fallback to all-time `play_count` when recent history is sparse), applying a soft per-artist cap (e.g., max 4 tracks per artist in the top 25) so the roster stays lively and varied.
   - **`Your Essentials` (`your-essentials`, up to 50 tracks)**:
     - Computes an all-time signature mix blending `preference = 'liked'`, lifetime `play_count` / completed `PlayEvent`s, and top tracks from the user's highest-affinity artists, enforcing artist diversity (max 2–3 tracks per artist) so the card showcases a rich, authentic roster of Gavin's defining artists.
   - **`Unheard Gems` (`unheard-gems`, up to 40 tracks)**:
     - Surfaces high-potential `play_count = 0` (or rarely played) tracks from liked/frequent artists and genres with artist diversity capping.
   - Pure helper `extractFeaturedArtistNames(tracks, limit = 8)` normalizing primary artist display names (stripping duplicate case variants, skipping `"Unknown Artist"` unless nothing else exists) for both `EditorialCollection`s and `HomeVibeCard`s.

3. **HTTP Endpoints, Web Client & `HumKit` Mirror**:
   - Update `GET /api/home` in `apps/server/src/routes/home.ts` to populate `editorialCollections` and `vibes[].artistNames` (`Cache-Control: no-store`).
   - Add `GET /api/home/collections/:id` (validating `:id` via `EditorialCollectionIdSchema`, honoring `?familyMode`, `?hideLiveRecordings`, `?limit`) returning `EditorialCollectionDetailResponse` (`Cache-Control: no-store`).
   - Add `getEditorialCollection(id, options)` to `apps/web/src/api/client.ts` and cover it in `web-client-contract.test.ts`.
   - Update `apps/ios/Packages/HumKit/Sources/HumKit/Models/HomeAndSearchModels.swift`, `HumAPIClient.swift`, `HumBrowseAPIServicing.swift`, `ContractFixtures.swift`, and `CodableContractTests.swift` so iOS decodes `editorialCollections` (defaulting safely to `[]` if an older server responds) and `vibes[].artistNames` (defaulting to `[]`) and can fetch full collection details cleanly.

## Acceptance Criteria

1. Vitest tests in `packages/db` and `apps/server` verify:
   - `Heavy Rotation`, `Your Essentials`, and `Unheard Gems` respect `Profile` isolation (Profile B never sees Profile A's `PlayEvent`s or `Preference`s), `FamilyMode` (un-cleaned explicit tracks excluded fail-closed), and `Hide Live Recordings` (`liked` override preserved).
   - `Your Essentials` enforces per-artist diversity so a single 40-track album never crowds out other defining artists.
   - `GET /api/home` returns non-empty `artistNames` on populated `vibes` and `editorialCollections`, and `GET /api/home/collections/:id` rejects unknown IDs with `400`.
   - `web-client-contract.test.ts` passes with 100% `HumApiClient` coverage.
2. SwiftPM `CodableContractTests` verify decoding of `HomeFeedResponse` (both with and without new optional fields) and `EditorialCollectionDetailResponse`.
3. `pnpm check` and GitHub Actions `swift test` pass 100%.
