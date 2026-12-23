import { HumDatabaseError } from "@hum/db";
import { LibraryIndexerError } from "@hum/library-indexer";
import { MediaStreamerError } from "@hum/media-streamer";
import { PlaylistEngineError } from "@hum/playlist-engine";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "INVALID_CREDENTIALS"
  | "INVALID_PASSPHRASE"
  | "INVALID_PIN"
  | "INVALID_INVITE_CODE"
  | "ACCOUNT_DISABLED"
  | "RATE_LIMITED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNSUPPORTED_FORMAT"
  | "TRANSCODE_FAILED"
  | "ANALYSIS_FAILED"
  | "INTERNAL_ERROR";

export interface ApiErrorBody {
  readonly error: {
    readonly code: ApiErrorCode;
    readonly message: string;
  };
}

export class ApiError extends Error {
  public readonly status: ContentfulStatusCode;
  public readonly code: ApiErrorCode;

  public constructor(
    status: ContentfulStatusCode,
    code: ApiErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function mapErrorToApiError(err: unknown): ApiError {
  if (err instanceof ApiError) {
    return err;
  }

  if (err instanceof HumDatabaseError) {
    switch (err.code) {
      case "VALIDATION_ERROR":
      case "INVALID_CURSOR":
        return new ApiError(400, "VALIDATION_ERROR", err.message, { cause: err });
      case "NOT_FOUND":
        return new ApiError(404, "NOT_FOUND", err.message, { cause: err });
      case "CONFLICT":
        return new ApiError(409, "CONFLICT", err.message, { cause: err });
      case "MIGRATION_ERROR":
        return new ApiError(500, "INTERNAL_ERROR", "Database migration error", { cause: err });
    }
  }

  if (err instanceof LibraryIndexerError) {
    switch (err.code) {
      case "VALIDATION_ERROR":
      case "INVALID_ROOT_KIND":
        return new ApiError(400, "VALIDATION_ERROR", err.message, { cause: err });
      case "UNSUPPORTED_FORMAT":
        return new ApiError(400, "UNSUPPORTED_FORMAT", err.message, { cause: err });
      case "PATH_TRAVERSAL":
        return new ApiError(403, "FORBIDDEN", "Path is outside the allowed LibraryRoot", {
          cause: err,
        });
      case "ROOT_NOT_FOUND":
        return new ApiError(404, "NOT_FOUND", err.message, { cause: err });
      case "IO_ERROR":
        return new ApiError(
          500,
          "INTERNAL_ERROR",
          "Filesystem I/O error during library operation",
          {
            cause: err,
          },
        );
    }
  }

  if (err instanceof PlaylistEngineError) {
    switch (err.code) {
      case "VALIDATION_ERROR":
        return new ApiError(400, "VALIDATION_ERROR", err.message, { cause: err });
      case "NOT_FOUND":
        return new ApiError(404, "NOT_FOUND", err.message, { cause: err });
      case "EXECUTION_ERROR":
        return new ApiError(500, "INTERNAL_ERROR", "Failed to evaluate SmartPlaylist", {
          cause: err,
        });
    }
  }

  if (err instanceof MediaStreamerError) {
    switch (err.code) {
      case "VALIDATION_ERROR":
        return new ApiError(400, "VALIDATION_ERROR", err.message, { cause: err });
      case "PATH_TRAVERSAL":
        return new ApiError(403, "FORBIDDEN", "Track path is outside the allowed LibraryRoot", {
          cause: err,
        });
      case "ROOT_NOT_FOUND":
      case "TRACK_FILE_NOT_FOUND":
        return new ApiError(404, "NOT_FOUND", "Track audio file not found", { cause: err });
      case "TRANSCODE_FAILED":
        return new ApiError(500, "TRANSCODE_FAILED", "Audio transcoding failed", { cause: err });
      case "ANALYSIS_FAILED":
        return new ApiError(500, "ANALYSIS_FAILED", "Audio analysis failed", { cause: err });
      case "IO_ERROR":
        return new ApiError(500, "INTERNAL_ERROR", "Failed to read audio stream", { cause: err });
    }
  }

  return new ApiError(500, "INTERNAL_ERROR", "Internal server error", {
    cause: err instanceof Error ? err : undefined,
  });
}

export function handleApiError(err: unknown, c: Context): Response {
  const apiError = mapErrorToApiError(err);
  if (
    c.req.path.startsWith("/api/auth") ||
    c.req.path.startsWith("/api/admin") ||
    c.req.path.startsWith("/api/profiles")
  ) {
    c.header("Cache-Control", "no-store");
  }
  const body: ApiErrorBody = {
    error: {
      code: apiError.code,
      message: apiError.message,
    },
  };
  return c.json(body, apiError.status);
}
