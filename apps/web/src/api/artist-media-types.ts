import {
  type ArtistMedia,
  type ArtistMediaEnrichRequest,
  type ArtistMediaEnrichResult,
  ArtistMediaEnrichResultSchema,
  type ArtistMediaOverrideInput,
  ArtistMediaSchema,
} from "@hum/domain";
import type { z } from "zod";

export interface ArtistMediaOverrideFiles {
  readonly portrait?: File | undefined;
  readonly heroImage?: File | undefined;
  readonly wordmark?: File | undefined;
  readonly heroVideo?: File | undefined;
}

export interface UpdateArtistMediaOverrideInput extends ArtistMediaOverrideInput {
  readonly files?: ArtistMediaOverrideFiles | undefined;
}

export interface ArtistMediaApiClientMethods {
  getArtistMedia(artistName: string, signal?: AbortSignal): Promise<ArtistMedia>;
  enrichArtistMedia(
    input?: ArtistMediaEnrichRequest,
    signal?: AbortSignal,
  ): Promise<ArtistMediaEnrichResult>;
  updateArtistMediaOverride(
    artistName: string,
    input: UpdateArtistMediaOverrideInput,
  ): Promise<ArtistMedia>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;

function hasUploadedFiles(files: ArtistMediaOverrideFiles | undefined): boolean {
  if (!files) {
    return false;
  }
  return (
    files.portrait !== undefined ||
    files.heroImage !== undefined ||
    files.wordmark !== undefined ||
    files.heroVideo !== undefined
  );
}

function buildArtistMediaOverrideFormData(input: UpdateArtistMediaOverrideInput): FormData {
  const formData = new FormData();
  if (input.displayName !== undefined) {
    formData.set("displayName", input.displayName);
  }
  if (input.bio !== undefined) {
    formData.set("bio", input.bio ?? "");
  }
  if (input.accentHex !== undefined) {
    formData.set("accentHex", input.accentHex ?? "");
  }
  if (input.manualOverride !== undefined) {
    formData.set("manualOverride", input.manualOverride ? "true" : "false");
  }
  if (input.clearPortrait !== undefined) {
    formData.set("clearPortrait", input.clearPortrait ? "true" : "false");
  }
  if (input.clearHeroImage !== undefined) {
    formData.set("clearHeroImage", input.clearHeroImage ? "true" : "false");
  }
  if (input.clearWordmark !== undefined) {
    formData.set("clearWordmark", input.clearWordmark ? "true" : "false");
  }
  if (input.clearHeroVideo !== undefined) {
    formData.set("clearHeroVideo", input.clearHeroVideo ? "true" : "false");
  }
  if (input.files?.portrait) {
    formData.set("portrait", input.files.portrait, input.files.portrait.name);
  }
  if (input.files?.heroImage) {
    formData.set("heroImage", input.files.heroImage, input.files.heroImage.name);
  }
  if (input.files?.wordmark) {
    formData.set("wordmark", input.files.wordmark, input.files.wordmark.name);
  }
  if (input.files?.heroVideo) {
    formData.set("heroVideo", input.files.heroVideo, input.files.heroVideo.name);
  }
  return formData;
}

export function createArtistMediaApiMethods(
  requestJson: RequestJsonFn,
): ArtistMediaApiClientMethods {
  return {
    getArtistMedia(artistName: string, signal?: AbortSignal): Promise<ArtistMedia> {
      return requestJson(
        `/api/artists/${encodeURIComponent(artistName)}/media`,
        ArtistMediaSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
    },

    enrichArtistMedia(
      input: ArtistMediaEnrichRequest = {},
      signal?: AbortSignal,
    ): Promise<ArtistMediaEnrichResult> {
      return requestJson("/api/admin/artist-media/enrich", ArtistMediaEnrichResultSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      });
    },

    updateArtistMediaOverride(
      artistName: string,
      input: UpdateArtistMediaOverrideInput,
    ): Promise<ArtistMedia> {
      const path = `/api/admin/artists/${encodeURIComponent(artistName)}/media`;
      if (hasUploadedFiles(input.files)) {
        return requestJson(path, ArtistMediaSchema, {
          method: "PATCH",
          body: buildArtistMediaOverrideFormData(input),
        });
      }

      const { files: _unusedFiles, ...jsonPayload } = input;
      return requestJson(path, ArtistMediaSchema, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(jsonPayload),
      });
    },
  };
}
