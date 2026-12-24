import {
  type ArtistMediaAssetKind,
  ArtistMediaEnrichRequestSchema,
  type ArtistMediaOverrideInput,
  ArtistMediaOverrideInputSchema,
  hasPathControlCharacters,
  parseByteRangeHeader,
} from "@hum/domain";
import { extractArtistMediaVersionTag } from "@hum/library-indexer";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { requireAdminMiddleware } from "../account-auth.js";
import type { ArtistMediaService, ArtistMediaUploadedAssets } from "../artist-media-service.js";
import { ApiError } from "../errors.js";
import { parseJsonBody, parseOptionalJsonBody, parseValue } from "../schemas.js";
import { nodeReadableToWebStream } from "../static-assets.js";

const IMMUTABLE_CACHE_CONTROL = "private, max-age=31536000, immutable";
const REVALIDATE_CACHE_CONTROL = "private, max-age=3600, must-revalidate";

const ArtistNameParamSchema = z
  .string()
  .trim()
  .min(1, "Artist name must not be empty")
  .max(500, "Artist name is too long")
  .refine((value) => !hasPathControlCharacters(value), {
    message: "Artist name contains invalid control characters",
  });

export interface ArtistMediaRoutesDeps {
  readonly artistMediaService: ArtistMediaService;
}

function ifNoneMatchMatches(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) {
    return false;
  }
  const trimmed = headerValue.trim();
  if (trimmed === "*") {
    return true;
  }
  for (const rawCandidate of trimmed.split(",")) {
    const candidate = rawCandidate.trim();
    if (candidate === etag || candidate === `W/${etag}`) {
      return true;
    }
  }
  return false;
}

function parseOptionalFormBoolean(formData: FormData, key: string): boolean | undefined {
  const value = formData.get(key);
  if (value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new ApiError(400, "VALIDATION_ERROR", `Field "${key}" must be a boolean string`);
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  throw new ApiError(400, "VALIDATION_ERROR", `Field "${key}" must be "true" or "false"`);
}

function parseOptionalFormNullableString(
  formData: FormData,
  key: string,
): string | null | undefined {
  const value = formData.get(key);
  if (value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new ApiError(400, "VALIDATION_ERROR", `Field "${key}" must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function readUploadedFileChecked(
  formData: FormData,
  fieldName: string,
  maxBytes: number,
  allowedMimeTypes: readonly string[],
): Promise<{ readonly mimeType: string; readonly data: Uint8Array } | undefined> {
  const entry = formData.get(fieldName);
  if (entry === null) {
    return undefined;
  }
  if (!(entry instanceof File)) {
    throw new ApiError(400, "VALIDATION_ERROR", `Field "${fieldName}" must be a file upload`);
  }

  const rawMime = entry.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (rawMime.length === 0 || !allowedMimeTypes.includes(rawMime)) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      `Unsupported MIME type "${entry.type || "unknown"}" for "${fieldName}". Allowed: ${allowedMimeTypes.join(", ")}`,
    );
  }
  if (entry.size <= 0) {
    throw new ApiError(400, "VALIDATION_ERROR", `Uploaded "${fieldName}" file must not be empty`);
  }
  if (entry.size > maxBytes) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      `Uploaded "${fieldName}" exceeds maximum allowed size (${maxBytes} bytes)`,
    );
  }

  const data = new Uint8Array(await entry.arrayBuffer());
  if (data.byteLength <= 0 || data.byteLength > maxBytes) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      `Uploaded "${fieldName}" exceeds maximum allowed size (${maxBytes} bytes)`,
    );
  }

  return { mimeType: rawMime, data };
}

const ALLOWED_IMAGE_UPLOAD_MIMES = ["image/jpeg", "image/jpg", "image/png", "image/webp"] as const;
const ALLOWED_VIDEO_UPLOAD_MIMES = ["video/mp4"] as const;

export function createArtistMediaRoutes({ artistMediaService }: ArtistMediaRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.get("/artists/:name/media", (c) => {
    const artistName = parseValue(
      ArtistNameParamSchema,
      c.req.param("name"),
      "Invalid Artist name",
    );
    const media = artistMediaService.getArtistMedia(artistName);
    c.header("Cache-Control", "private, max-age=60");
    c.header("Vary", "Cookie, Authorization");
    return c.json(media);
  });

  const handleImageAsset =
    (kind: Exclude<ArtistMediaAssetKind, "hero_video">) =>
    async (c: Context): Promise<Response> => {
      const artistName = parseValue(
        ArtistNameParamSchema,
        c.req.param("name"),
        "Invalid Artist name",
      );
      const resolved = await artistMediaService.resolveAssetFile(artistName, kind);
      if (resolved === null) {
        throw new ApiError(404, "NOT_FOUND", `Artist ${kind} not found for "${artistName}"`);
      }

      const expectedVersion = extractArtistMediaVersionTag(resolved.relativePath);
      const queryVersion = (c.req.query("v") ?? "").trim();
      const hasMatchingVersionTag = expectedVersion !== null && queryVersion === expectedVersion;
      const headers = new Headers({
        ETag: resolved.etag,
        "Cache-Control": hasMatchingVersionTag ? IMMUTABLE_CACHE_CONTROL : REVALIDATE_CACHE_CONTROL,
        Vary: "Cookie, Authorization",
        "X-Content-Type-Options": "nosniff",
      });

      if (ifNoneMatchMatches(c.req.header("if-none-match"), resolved.etag)) {
        return new Response(null, { status: 304, headers });
      }

      headers.set("Content-Type", resolved.mimeType);
      headers.set("Content-Length", String(resolved.sizeBytes));

      if (c.req.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }

      const stream = artistMediaService.store.openStream(resolved);
      c.req.raw.signal.addEventListener(
        "abort",
        () => {
          stream.destroy();
        },
        { once: true },
      );

      return new Response(nodeReadableToWebStream(stream), {
        status: 200,
        headers,
      });
    };

  routes.on(["GET", "HEAD"], "/artists/:name/portrait", handleImageAsset("portrait"));
  routes.on(["GET", "HEAD"], "/artists/:name/hero-image", handleImageAsset("hero_image"));
  routes.on(["GET", "HEAD"], "/artists/:name/wordmark", handleImageAsset("wordmark"));

  const handleHeroVideo = async (c: Context): Promise<Response> => {
    const artistName = parseValue(
      ArtistNameParamSchema,
      c.req.param("name"),
      "Invalid Artist name",
    );
    const resolved = await artistMediaService.resolveAssetFile(artistName, "hero_video");
    if (resolved === null) {
      throw new ApiError(404, "NOT_FOUND", `Artist hero video not found for "${artistName}"`);
    }

    const expectedVersion = extractArtistMediaVersionTag(resolved.relativePath);
    const queryVersion = (c.req.query("v") ?? "").trim();
    const hasMatchingVersionTag = expectedVersion !== null && queryVersion === expectedVersion;
    const headers = new Headers({
      ETag: resolved.etag,
      "Accept-Ranges": "bytes",
      "Cache-Control": hasMatchingVersionTag ? IMMUTABLE_CACHE_CONTROL : REVALIDATE_CACHE_CONTROL,
      Vary: "Cookie, Authorization",
      "X-Content-Type-Options": "nosniff",
    });

    const rangeHeader = c.req.header("range");
    if (!rangeHeader && ifNoneMatchMatches(c.req.header("if-none-match"), resolved.etag)) {
      return new Response(null, { status: 304, headers });
    }

    if (rangeHeader) {
      const parsedRange = parseByteRangeHeader(rangeHeader, resolved.sizeBytes);
      if (parsedRange.status !== "ok") {
        headers.set("Content-Length", "0");
        headers.set("Content-Range", `bytes */${resolved.sizeBytes}`);
        return new Response(null, { status: 416, headers });
      }

      headers.set("Content-Type", resolved.mimeType);
      headers.set(
        "Content-Range",
        `bytes ${parsedRange.start}-${parsedRange.end}/${resolved.sizeBytes}`,
      );
      headers.set("Content-Length", String(parsedRange.contentLength));

      if (c.req.method === "HEAD") {
        return new Response(null, { status: 206, headers });
      }

      const stream = artistMediaService.store.openStream(resolved, {
        start: parsedRange.start,
        end: parsedRange.end,
      });
      c.req.raw.signal.addEventListener(
        "abort",
        () => {
          stream.destroy();
        },
        { once: true },
      );

      return new Response(nodeReadableToWebStream(stream), {
        status: 206,
        headers,
      });
    }

    headers.set("Content-Type", resolved.mimeType);
    headers.set("Content-Length", String(resolved.sizeBytes));

    if (c.req.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }

    const stream = artistMediaService.store.openStream(resolved);
    c.req.raw.signal.addEventListener(
      "abort",
      () => {
        stream.destroy();
      },
      { once: true },
    );

    return new Response(nodeReadableToWebStream(stream), {
      status: 200,
      headers,
    });
  };

  routes.on(["GET", "HEAD"], "/artists/:name/hero-video", handleHeroVideo);

  routes.post("/admin/artist-media/enrich", requireAdmin, async (c) => {
    const body = await parseOptionalJsonBody(c, ArtistMediaEnrichRequestSchema, {});
    const result = await artistMediaService.enrichArtists({
      artist: body.artist,
      force: body.force,
      limit: body.limit,
      signal: c.req.raw.signal,
    });
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie, Authorization");
    return c.json(result);
  });

  routes.patch("/admin/artists/:name/media", requireAdmin, async (c) => {
    const artistName = parseValue(
      ArtistNameParamSchema,
      c.req.param("name"),
      "Invalid Artist name",
    );
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();

    let overrideInput: ArtistMediaOverrideInput;
    let uploads: ArtistMediaUploadedAssets = {};

    if (contentType.includes("multipart/form-data")) {
      const maxMultipartBytes =
        artistMediaService.store.maxImageBytes * 3 +
        artistMediaService.store.maxVideoBytes +
        256 * 1024;
      const rawContentLength = c.req.header("content-length");
      if (rawContentLength !== undefined) {
        const parsedContentLength = Number.parseInt(rawContentLength.trim(), 10);
        if (Number.isFinite(parsedContentLength) && parsedContentLength > maxMultipartBytes) {
          throw new ApiError(
            400,
            "VALIDATION_ERROR",
            `Multipart upload exceeds maximum allowed size (${maxMultipartBytes} bytes)`,
          );
        }
      }

      let formData: FormData;
      try {
        formData = await c.req.formData();
      } catch (err) {
        throw new ApiError(400, "VALIDATION_ERROR", "Invalid multipart/form-data payload", {
          cause: err,
        });
      }

      const rawDisplayName = formData.get("displayName");
      const displayName =
        rawDisplayName === null
          ? undefined
          : typeof rawDisplayName === "string"
            ? rawDisplayName.trim()
            : (() => {
                throw new ApiError(400, "VALIDATION_ERROR", 'Field "displayName" must be a string');
              })();

      const candidateFields: Record<string, unknown> = {};
      if (displayName !== undefined) {
        candidateFields.displayName = displayName;
      }
      const bio = parseOptionalFormNullableString(formData, "bio");
      if (bio !== undefined) {
        candidateFields.bio = bio;
      }
      const accentHex = parseOptionalFormNullableString(formData, "accentHex");
      if (accentHex !== undefined) {
        candidateFields.accentHex = accentHex;
      }
      const manualOverride = parseOptionalFormBoolean(formData, "manualOverride");
      if (manualOverride !== undefined) {
        candidateFields.manualOverride = manualOverride;
      }
      const clearPortrait = parseOptionalFormBoolean(formData, "clearPortrait");
      if (clearPortrait !== undefined) {
        candidateFields.clearPortrait = clearPortrait;
      }
      const clearHeroImage = parseOptionalFormBoolean(formData, "clearHeroImage");
      if (clearHeroImage !== undefined) {
        candidateFields.clearHeroImage = clearHeroImage;
      }
      const clearWordmark = parseOptionalFormBoolean(formData, "clearWordmark");
      if (clearWordmark !== undefined) {
        candidateFields.clearWordmark = clearWordmark;
      }
      const clearHeroVideo = parseOptionalFormBoolean(formData, "clearHeroVideo");
      if (clearHeroVideo !== undefined) {
        candidateFields.clearHeroVideo = clearHeroVideo;
      }

      overrideInput = parseValue(
        ArtistMediaOverrideInputSchema,
        candidateFields,
        "Invalid ArtistMedia override fields",
      );

      const portrait = await readUploadedFileChecked(
        formData,
        "portrait",
        artistMediaService.store.maxImageBytes,
        ALLOWED_IMAGE_UPLOAD_MIMES,
      );
      const heroImage = await readUploadedFileChecked(
        formData,
        "heroImage",
        artistMediaService.store.maxImageBytes,
        ALLOWED_IMAGE_UPLOAD_MIMES,
      );
      const wordmark = await readUploadedFileChecked(
        formData,
        "wordmark",
        artistMediaService.store.maxImageBytes,
        ALLOWED_IMAGE_UPLOAD_MIMES,
      );
      const heroVideo = await readUploadedFileChecked(
        formData,
        "heroVideo",
        artistMediaService.store.maxVideoBytes,
        ALLOWED_VIDEO_UPLOAD_MIMES,
      );
      uploads = { portrait, heroImage, wordmark, heroVideo };
    } else {
      overrideInput = await parseJsonBody(c, ArtistMediaOverrideInputSchema);
    }

    const hasAnyField = Object.values(overrideInput).some((value) => value !== undefined);
    const hasAnyUpload = Object.values(uploads).some((value) => value !== undefined);
    if (!hasAnyField && !hasAnyUpload) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "At least one ArtistMedia field or uploaded asset must be provided",
      );
    }

    const media = await artistMediaService.applyManualOverride(artistName, overrideInput, uploads);
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie, Authorization");
    return c.json(media);
  });

  return routes;
}
