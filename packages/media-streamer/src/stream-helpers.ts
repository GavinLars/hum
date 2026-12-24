import { createHash } from "node:crypto";
import path from "node:path";
import type { LibraryRoot, StreamAudioVariant, Track } from "@hum/domain";
import { MediaStreamerError } from "./errors.js";
import {
  type ContainedTrackFile,
  resolveContainedCleanVariantFile,
  resolveContainedTrackFile,
} from "./path-containment.js";
import type { ResolvedTranscodedStream, StreamableTrack } from "./profile.js";
import { resolveAudioQualityTier } from "./profile.js";
import type { TranscodeArtifactRequest } from "./transcode-cache.js";

export type LibraryRootLookup =
  | readonly LibraryRoot[]
  | ((libraryRootId: string) => LibraryRoot | null | Promise<LibraryRoot | null>);

export type StreamTrackDescriptor = Pick<
  Track,
  | "id"
  | "libraryRootId"
  | "relativePath"
  | "contentHash"
  | "codec"
  | "bitrateKbps"
  | "sizeBytes"
  | "mtimeMs"
>;

export type CleanVariantStreamSource =
  | {
      readonly kind: "linked_track";
      readonly track: StreamTrackDescriptor;
    }
  | {
      readonly kind: "generated_audio";
      readonly generatedAudioPath: string;
    };

export interface ResolvedStreamTarget {
  readonly containedFile: ContainedTrackFile;
  readonly streamableTrack: StreamableTrack;
  readonly contentHash: string;
  readonly variant: StreamAudioVariant;
}

export function buildDirectEtag(contentHash: string, sizeBytes: number, mtimeMs: number): string {
  const digest = createHash("sha256")
    .update(`${contentHash}:${sizeBytes}:${Math.trunc(mtimeMs)}`)
    .digest("hex")
    .slice(0, 24);
  return `"direct-${digest}"`;
}

export function buildTranscodedEtag(cacheKey: string): string {
  return `"transcoded-${cacheKey.slice(0, 24)}"`;
}

export function createRootResolver(
  lookup: LibraryRootLookup,
): (libraryRootId: string) => Promise<LibraryRoot | null> {
  if (typeof lookup === "function") {
    return async (libraryRootId: string): Promise<LibraryRoot | null> => {
      return await lookup(libraryRootId);
    };
  }
  const byId = new Map<string, LibraryRoot>();
  for (const root of lookup) {
    byId.set(root.id, root);
  }
  return async (libraryRootId: string): Promise<LibraryRoot | null> => {
    return byId.get(libraryRootId) ?? null;
  };
}

function inferCodecFromRelativePath(relativePath: string): string {
  const ext = path.posix.extname(relativePath.replaceAll("\\", "/")).toLowerCase();
  switch (ext) {
    case ".opus":
      return "opus";
    case ".mp3":
      return "mp3";
    case ".m4a":
    case ".aac":
      return "aac";
    case ".flac":
      return "flac";
    case ".ogg":
      return "ogg";
    case ".wav":
      return "wav";
    default:
      return "opus";
  }
}

function buildGeneratedVariantHash(
  generatedAudioPath: string,
  sizeBytes: number,
  mtimeMs: number,
): string {
  return `clean-gen-${createHash("sha256")
    .update(`${generatedAudioPath}:${sizeBytes}:${Math.trunc(mtimeMs)}`)
    .digest("hex")
    .slice(0, 32)}`;
}

export async function resolveStreamTargetFile(
  resolveRoot: (libraryRootId: string) => Promise<LibraryRoot | null>,
  cleanVariantsDir: string | undefined,
  track: StreamTrackDescriptor,
  cleanVariant?: CleanVariantStreamSource | null,
  explicitAudioVariant?: StreamAudioVariant,
): Promise<ResolvedStreamTarget> {
  if (explicitAudioVariant === "clean" && !cleanVariant) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Clean variant requested for Track "${track.id}" without a CleanVariant stream source`,
    );
  }
  if (explicitAudioVariant === "original" && cleanVariant) {
    throw new MediaStreamerError(
      "VALIDATION_ERROR",
      `Conflicting audioVariant "original" with CleanVariant source for Track "${track.id}"`,
    );
  }

  if (cleanVariant?.kind === "generated_audio") {
    if (!cleanVariantsDir) {
      throw new MediaStreamerError(
        "ROOT_NOT_FOUND",
        "CleanVariants directory is not configured on MediaStreamer",
      );
    }
    const containedFile = await resolveContainedCleanVariantFile(
      cleanVariantsDir,
      cleanVariant.generatedAudioPath,
    );
    const codec = inferCodecFromRelativePath(cleanVariant.generatedAudioPath);
    return {
      containedFile,
      streamableTrack: {
        codec,
        bitrateKbps: track.bitrateKbps,
        relativePath: cleanVariant.generatedAudioPath,
      },
      contentHash: buildGeneratedVariantHash(
        cleanVariant.generatedAudioPath,
        containedFile.sizeBytes,
        containedFile.mtimeMs,
      ),
      variant: "clean",
    };
  }

  const effectiveTrack = cleanVariant?.kind === "linked_track" ? cleanVariant.track : track;
  const root = await resolveRoot(effectiveTrack.libraryRootId);
  if (root === null) {
    throw new MediaStreamerError(
      "ROOT_NOT_FOUND",
      `LibraryRoot "${effectiveTrack.libraryRootId}" is not registered with MediaStreamer`,
    );
  }
  const containedFile = await resolveContainedTrackFile(root, effectiveTrack.relativePath);
  return {
    containedFile,
    streamableTrack: effectiveTrack,
    contentHash:
      cleanVariant?.kind === "linked_track"
        ? `clean-linked-${effectiveTrack.contentHash}`
        : effectiveTrack.contentHash,
    variant: cleanVariant?.kind === "linked_track" ? "clean" : "original",
  };
}

export function buildTranscodeArtifactRequest(
  trackId: string,
  containedFile: ContainedTrackFile,
  contentHash: string,
  variant: StreamAudioVariant,
  resolved: ResolvedTranscodedStream,
): TranscodeArtifactRequest {
  return {
    trackId,
    sourceFileRealPath: containedFile.fileRealPath,
    contentHash,
    variant,
    qualityTier: resolveAudioQualityTier(resolved),
    sourceSizeBytes: containedFile.sizeBytes,
    sourceMtimeMs: containedFile.mtimeMs,
    format: resolved.transcodeFormat,
    bitrateKbps: resolved.targetBitrateKbps,
  };
}
