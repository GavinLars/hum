import { type PlaylistCoverPreset, PlaylistCoverPresetSchema } from "@hum/domain";

export interface PlaylistCoverPresetMeta {
  readonly id: PlaylistCoverPreset;
  readonly label: string;
  readonly background: string;
  readonly accent: string;
}

export const PLAYLIST_COVER_PRESETS: Readonly<
  Record<PlaylistCoverPreset, PlaylistCoverPresetMeta>
> = {
  sunset: {
    id: "sunset",
    label: "Sunset",
    background:
      "radial-gradient(circle at 22% 18%, rgba(255, 224, 158, 0.42), transparent 54%), linear-gradient(135deg, #f97316 0%, #e11d48 56%, #581c87 100%)",
    accent: "#fed7aa",
  },
  ocean: {
    id: "ocean",
    label: "Ocean",
    background:
      "radial-gradient(circle at 24% 20%, rgba(165, 243, 252, 0.36), transparent 55%), linear-gradient(135deg, #06b6d4 0%, #2563eb 54%, #1e1b4b 100%)",
    accent: "#bae6fd",
  },
  midnight: {
    id: "midnight",
    label: "Midnight",
    background:
      "radial-gradient(circle at 28% 22%, rgba(167, 139, 250, 0.34), transparent 56%), linear-gradient(135deg, #312e81 0%, #111827 56%, #030712 100%)",
    accent: "#c4b5fd",
  },
  emerald: {
    id: "emerald",
    label: "Emerald",
    background:
      "radial-gradient(circle at 22% 18%, rgba(167, 243, 208, 0.35), transparent 54%), linear-gradient(135deg, #10b981 0%, #0f766e 56%, #064e3b 100%)",
    accent: "#a7f3d0",
  },
  rose: {
    id: "rose",
    label: "Rose",
    background:
      "radial-gradient(circle at 22% 18%, rgba(254, 205, 211, 0.38), transparent 54%), linear-gradient(135deg, #fb7185 0%, #db2777 56%, #4c0519 100%)",
    accent: "#fecdd3",
  },
  amber: {
    id: "amber",
    label: "Amber",
    background:
      "radial-gradient(circle at 24% 18%, rgba(254, 240, 138, 0.38), transparent 54%), linear-gradient(135deg, #f59e0b 0%, #b45309 56%, #451a03 100%)",
    accent: "#fde68a",
  },
  violet: {
    id: "violet",
    label: "Violet",
    background:
      "radial-gradient(circle at 24% 18%, rgba(233, 213, 255, 0.36), transparent 54%), linear-gradient(135deg, #a855f7 0%, #6d28d9 56%, #2e1065 100%)",
    accent: "#e9d5ff",
  },
  slate: {
    id: "slate",
    label: "Slate",
    background:
      "radial-gradient(circle at 24% 18%, rgba(226, 232, 240, 0.24), transparent 54%), linear-gradient(135deg, #475569 0%, #1e293b 56%, #09090b 100%)",
    accent: "#e2e8f0",
  },
};

export const PLAYLIST_COVER_PRESET_LIST: readonly PlaylistCoverPresetMeta[] =
  PlaylistCoverPresetSchema.options.map((preset) => PLAYLIST_COVER_PRESETS[preset]);

export function getPlaylistMonogram(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    return "PL";
  }
  const firstWord = words[0] ?? "";
  const secondWord = words[1];
  if (secondWord) {
    return `${firstWord[0] ?? ""}${secondWord[0] ?? ""}`.toUpperCase();
  }
  return firstWord.slice(0, 2).toUpperCase();
}
