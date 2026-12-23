# Ticket 061c: Cross-Device `FeedbackNote`s in Settings (`0020b`)

- **Spec**: [Spec 007.5](../specs/007.5-v7-5-crossfade-recap-and-notes.md)
- **Packages**: `packages/domain`, `packages/db`, `apps/server`, `apps/web`
- **Door Type**: Two-way door (additive SQLite table `feedback_notes`) | **Blast Radius**: Low
- **Recommended Model**: Gemini 4 Neon (Medium)

## Goal

Add a `Profile`-scoped **`FeedbackNote`s** section inside `Settings` synced via SQLite across Desktop and iPhone PWA so users can quickly jot down bugs, feature ideas, and thoughts while listening, manage their status, and copy them as Markdown.

## Scope

1. **Domain Schemas (`packages/domain`)**:
   - Add `FeedbackNoteCategorySchema` (`"bug" | "idea" | "thought"`), `FeedbackNoteStatusSchema` (`"open" | "done"`), `FeedbackNoteSchema` (`id`, `profileId`, `category`, `status`, `body`, `createdAt`, `updatedAt`), `CreateFeedbackNoteInputSchema` (`category`, trimmed non-empty `body` up to 2,000 chars), and `UpdateFeedbackNoteInputSchema` (partial `category`, `status`, `body`).
   - Export cleanly from `packages/domain/src/index.ts`.

2. **SQLite Migration `0020b` & Repository (`packages/db`)**:
   - Add `packages/db/src/migrations/0020b-feedback-notes.ts` (registered in `migrations.ts` right after `0020a`, keeping `migrations.ts` under 700 lines):
     - `feedback_notes` table: `id TEXT PRIMARY KEY NOT NULL`, `profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`, `category TEXT NOT NULL CHECK (category IN ('bug', 'idea', 'thought'))`, `status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done'))`, `body TEXT NOT NULL`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`.
     - Index `idx_feedback_notes_profile_status_created` on `feedback_notes(profile_id, status, created_at DESC)`.
   - Update Drizzle `schema.ts` 1:1 and verify in `schema-parity.test.ts`.
   - Add `packages/db/src/repositories/feedback-notes-repository.ts` with `Profile`-scoped `listFeedbackNotes`, `createFeedbackNote`, `updateFeedbackNote`, and `deleteFeedbackNote` (explicit `SELECT` columns, no `SELECT *`).

3. **HTTP API (`apps/server`)**:
   - Add `apps/server/src/routes/feedback-notes.ts` (`Cache-Control: no-store`, scoped via `getActiveProfileId`):
     - `GET /api/feedback-notes` (optional `?category=` and `?status=` query filters)
     - `POST /api/feedback-notes`
     - `PATCH /api/feedback-notes/:id`
     - `DELETE /api/feedback-notes/:id`
   - Add boundary tests in `apps/server` verifying CRUD, validation errors (`400`), missing ID (`404`), and strict cross-profile isolation (Profile B cannot read, update, or delete Profile A's notes).

4. **Settings UI (`apps/web`)**:
   - Add `apps/web/src/components/SettingsFeedbackNotesCard.tsx` and mount it inside `SettingsView` (respecting the 700-line TS ceiling and 1,500-line CSS ceiling; zero consumer-UI dev-jargon leaks).
   - **Quick-Add**: Category selector pills (`Bug`, `Idea`, `Thought`), multi-line note input (`font-size >= 16px` on mobile to prevent iOS Safari zoom), and **Add Note** button (`>= 44px` touch target).
   - **List & Management**: Filter pills (`All`, `Open`, `Done`, plus category filter), Open/Done checkbox toggle, inline edit + save/cancel, and delete button.
   - **1-Click Export**: **"Copy as Markdown"** button that formats the currently visible (or open) notes grouped by category (`### Bugs`, `### Ideas`, `### Thoughts`) and copies them to the clipboard with a clear confirmation state.
   - Add `HumApiClient` methods and exercise 100% of them in `web-client-contract.test.ts`.

## Acceptance Criteria

1. Notes added on iPhone PWA appear immediately in Desktop Settings (and vice versa) for the active `Profile`.
2. Switching `Profile`s isolates notes completely; Profile B cannot see or mutate Profile A's notes.
3. **"Copy as Markdown"** produces clean, categorized Markdown ready to paste into a planning chat.
4. `schema-parity.test.ts`, server isolation tests, `web-client-contract.test.ts`, and `pnpm check` all pass cleanly.
