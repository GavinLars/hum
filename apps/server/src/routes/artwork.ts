import type { Readable } from "node:stream";
import type { HumDatabase } from "@hum/db";
import { ArtworkHashSchema } from "@hum/domain";
import type { LibraryIndexer } from "@hum/library-indexer";
import type { MediaStreamer } from "@hum/media-streamer";
import { type Context, Hono } from "hono";
import { ApiError } from "../errors.js";
import { parseValue } from "../schemas.js";
import { nodeReadableToWebStream } from "../static-assets.js";

const IMMUTABLE_CACHE_CONTROL = "private, max-age=31536000, immutable";

export interface ArtworkRoutesDeps {
  readonly db: HumDatabase;
  readonly indexer: LibraryIndexer;
  readonly mediaStreamer: MediaStreamer;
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

export function createArtworkRoutes({ db, indexer, mediaStreamer }: ArtworkRoutesDeps): Hono {
  const routes = new Hono();

  const handleArtworkRequest = async (c: Context): Promise<Response> => {
    const hash = parseValue(ArtworkHashSchema, c.req.param("hash"), "Invalid Artwork hash");
    const artwork = db.artwork.getByHash(hash);
    if (!artwork) {
      throw new ApiError(404, "NOT_FOUND", `Artwork "${hash}" not found`);
    }

    const square = c.req.query("square") === "1";
    const etag = square ? `"${artwork.hash}-square"` : `"${artwork.hash}"`;
    const headers = new Headers({
      ETag: etag,
      "Cache-Control": IMMUTABLE_CACHE_CONTROL,
      Vary: "Cookie, Authorization",
      "X-Content-Type-Options": "nosniff",
    });

    if (ifNoneMatchMatches(c.req.header("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }

    let opened: {
      readonly mimeType: string;
      readonly sizeBytes: number;
      readonly stream: Readable;
    };

    if (square) {
      const resolvedFile = await indexer.resolveArtworkFile(artwork);
      if (!resolvedFile) {
        throw new ApiError(404, "NOT_FOUND", `Artwork "${hash}" not found`);
      }
      opened = await mediaStreamer.openSquareArtwork({
        hash: resolvedFile.hash,
        sourceFileRealPath: resolvedFile.fileRealPath,
        cacheDirRealPath: resolvedFile.cacheDirRealPath,
      });
    } else {
      const original = await indexer.openArtwork(artwork);
      if (!original) {
        throw new ApiError(404, "NOT_FOUND", `Artwork "${hash}" not found`);
      }
      opened = original;
    }

    headers.set("Content-Type", opened.mimeType);
    headers.set("Content-Length", String(opened.sizeBytes));

    if (c.req.method === "HEAD") {
      opened.stream.destroy();
      return new Response(null, { status: 200, headers });
    }

    c.req.raw.signal.addEventListener(
      "abort",
      () => {
        opened.stream.destroy();
      },
      { once: true },
    );

    return new Response(nodeReadableToWebStream(opened.stream), {
      status: 200,
      headers,
    });
  };

  routes.on(["GET", "HEAD"], "/artwork/:hash", handleArtworkRequest);

  return routes;
}
