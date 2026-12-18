import type { HumDatabase } from "@hum/db";
import { ArtworkHashSchema } from "@hum/domain";
import type { LibraryIndexer } from "@hum/library-indexer";
import { type Context, Hono } from "hono";
import { ApiError } from "../errors.js";
import { parseValue } from "../schemas.js";
import { nodeReadableToWebStream } from "../static-assets.js";

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export interface ArtworkRoutesDeps {
  readonly db: HumDatabase;
  readonly indexer: LibraryIndexer;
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

export function createArtworkRoutes({ db, indexer }: ArtworkRoutesDeps): Hono {
  const routes = new Hono();

  const handleArtworkRequest = async (c: Context): Promise<Response> => {
    const hash = parseValue(ArtworkHashSchema, c.req.param("hash"), "Invalid Artwork hash");
    const artwork = db.artwork.getByHash(hash);
    if (!artwork) {
      throw new ApiError(404, "NOT_FOUND", `Artwork "${hash}" not found`);
    }

    const etag = `"${artwork.hash}"`;
    const headers = new Headers({
      ETag: etag,
      "Cache-Control": IMMUTABLE_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
    });

    if (ifNoneMatchMatches(c.req.header("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }

    const opened = await indexer.openArtwork(artwork);
    if (!opened) {
      throw new ApiError(404, "NOT_FOUND", `Artwork "${hash}" not found`);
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
