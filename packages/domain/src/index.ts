/**
 * Canonical Ubiquitous Language types for `hum`.
 * See docs/glossary.md before adding or renaming any domain term.
 * Full schemas and SmartPlaylist AST validation are implemented in Ticket 001.
 */

export type Preference = "liked" | "neutral" | "disliked";

export type StreamProfile = "direct" | "transcoded";

export type LibraryRootKind = "watched" | "uploads";

export interface LibraryRoot {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: LibraryRootKind;
}

export function isDisliked(preference: Preference): boolean {
  return preference === "disliked";
}
