import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { parseSafeRelativePathSegments } from "@hum/domain";
import type { Context, MiddlewareHandler } from "hono";

export function nodeReadableToWebStream(stream: Readable): ReadableStream<Uint8Array> {
  const iterator = stream[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const nextChunk = await iterator.next();
        if (nextChunk.done) {
          controller.close();
          return;
        }
        const chunk: unknown = nextChunk.value;
        if (chunk instanceof Uint8Array) {
          controller.enqueue(chunk);
        } else if (typeof chunk === "string") {
          controller.enqueue(Buffer.from(chunk, "utf8"));
        } else {
          controller.error(new TypeError("Unexpected non-binary stream chunk"));
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      stream.destroy();
      await iterator.return?.();
    },
  });
}

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? "application/octet-stream";
}

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const relative = path.relative(rootRealPath, candidateRealPath);
  if (relative === "") {
    return true;
  }
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function tryServeContainedFile(
  rootRealPath: string,
  candidatePath: string,
  method: string,
  c: Context,
): Promise<Response | null> {
  let resolvedPath: string;
  try {
    resolvedPath = await realpath(candidatePath);
  } catch {
    return null;
  }

  if (!isInsideRoot(rootRealPath, resolvedPath)) {
    return null;
  }

  let fileStats: Awaited<ReturnType<typeof stat>>;
  try {
    fileStats = await stat(resolvedPath);
  } catch {
    return null;
  }

  if (!fileStats.isFile()) {
    return null;
  }

  const headers = new Headers({
    "Content-Type": getMimeType(resolvedPath),
    "Content-Length": String(fileStats.size),
    "X-Content-Type-Options": "nosniff",
  });

  const basename = path.basename(resolvedPath);
  if (basename === "sw.js" || basename === "index.html" || basename === "manifest.webmanifest") {
    headers.set("Cache-Control", "no-cache");
  } else {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  }

  if (method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const nodeStream = createReadStream(resolvedPath);
  c.req.raw.signal.addEventListener(
    "abort",
    () => {
      nodeStream.destroy();
    },
    { once: true },
  );

  return new Response(nodeReadableToWebStream(nodeStream), {
    status: 200,
    headers,
  });
}

export function createStaticAssetsMiddleware(staticDir: string): MiddlewareHandler {
  let rootRealPathPromise: Promise<string | null> | null = null;

  function getRootRealPath(): Promise<string | null> {
    if (!rootRealPathPromise) {
      rootRealPathPromise = realpath(staticDir).catch(() => null);
    }
    return rootRealPathPromise;
  }

  return async (c, next) => {
    const reqPath = c.req.path;
    if (reqPath === "/api" || reqPath.startsWith("/api/")) {
      await next();
      return;
    }

    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      await next();
      return;
    }

    const rootRealPath = await getRootRealPath();
    if (!rootRealPath) {
      await next();
      return;
    }

    const rawPathname = new URL(c.req.url).pathname;
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPathname);
    } catch {
      return c.text("Bad Request", 400);
    }

    const trimmed = decodedPath.replace(/^\/+/, "");
    if (trimmed.length > 0) {
      const segments = parseSafeRelativePathSegments(trimmed);
      if (!segments) {
        return c.text("Forbidden", 403);
      }

      const candidatePath = path.join(rootRealPath, ...segments);
      const fileResponse = await tryServeContainedFile(
        rootRealPath,
        candidatePath,
        c.req.method,
        c,
      );
      if (fileResponse) {
        return fileResponse;
      }

      // If the path looks like an asset file with an extension, return 404 rather than index.html.
      const lastSegment = segments[segments.length - 1] ?? "";
      if (lastSegment.includes(".")) {
        await next();
        return;
      }
    }

    // SPA fallback to index.html for client-side PWA routes.
    const indexPath = path.join(rootRealPath, "index.html");
    const indexResponse = await tryServeContainedFile(rootRealPath, indexPath, c.req.method, c);
    if (indexResponse) {
      return indexResponse;
    }

    await next();
  };
}
