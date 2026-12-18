const APP_SHELL_CACHE = "hum-app-shell-v1";
const OFFLINE_AUDIO_CACHE = "hum-offline-audio-v1";

const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

const TRACK_STREAM_PATH_PATTERN = /^\/api\/tracks\/[^/]+\/stream$/;

/**
 * Parses a single RFC 7233 `bytes=` Range header against a known total byte size.
 * Returns `{ status: "ok", start, end }`, `{ status: "unsatisfiable" }`, or `{ status: "invalid" }`.
 */
function parseSingleByteRange(rangeHeader, totalBytes) {
  if (!rangeHeader || !Number.isInteger(totalBytes) || totalBytes <= 0) {
    return { status: "invalid" };
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return { status: "invalid" };
  }
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") {
    return { status: "invalid" };
  }

  let start;
  let end;
  if (rawStart === "") {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { status: "unsatisfiable" };
    }
    start = Math.max(0, totalBytes - suffixLength);
    end = totalBytes - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd === "" ? totalBytes - 1 : Math.min(Number.parseInt(rawEnd, 10), totalBytes - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= totalBytes || start > end) {
      return { status: "unsatisfiable" };
    }
  }

  return { status: "ok", start, end };
}

async function buildCachedAudioResponse(cachedResponse, request) {
  const buffer = await cachedResponse.arrayBuffer();
  const totalBytes = buffer.byteLength;
  const contentType = cachedResponse.headers.get("Content-Type") || "audio/mpeg";
  const streamProfile = cachedResponse.headers.get("X-Hum-Stream-Profile") || "direct";
  const rangeHeader = request.headers.get("Range");

  const baseHeaders = new Headers({
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "X-Hum-Stream-Profile": streamProfile,
    "X-Hum-Offline-Cached": "1",
    "Cache-Control": "private, max-age=0, must-revalidate",
  });

  if (rangeHeader) {
    const parsed = parseSingleByteRange(rangeHeader, totalBytes);
    if (parsed.status === "unsatisfiable") {
      baseHeaders.set("Content-Range", `bytes */${totalBytes}`);
      baseHeaders.set("Content-Length", "0");
      return new Response(null, { status: 416, headers: baseHeaders });
    }
    if (parsed.status === "ok") {
      const sliced = buffer.slice(parsed.start, parsed.end + 1);
      baseHeaders.set("Content-Range", `bytes ${parsed.start}-${parsed.end}/${totalBytes}`);
      baseHeaders.set("Content-Length", String(sliced.byteLength));
      return new Response(request.method === "HEAD" ? null : sliced, {
        status: 206,
        headers: baseHeaders,
      });
    }
  }

  baseHeaders.set("Content-Length", String(totalBytes));
  return new Response(request.method === "HEAD" ? null : buffer, {
    status: 200,
    headers: baseHeaders,
  });
}

async function handleTrackStreamRequest(request, url) {
  const cache = await caches.open(OFFLINE_AUDIO_CACHE);
  const canonicalUrl = `${url.origin}${url.pathname}`;
  const cached =
    (await cache.match(canonicalUrl)) || (await cache.match(request, { ignoreSearch: true }));

  if (cached) {
    return buildCachedAudioResponse(cached, request);
  }

  return fetch(request);
}

async function handleAppShellRequest(request) {
  const cache = await caches.open(APP_SHELL_CACHE);
  try {
    const networkResponse = await fetch(request);
    if (networkResponse.ok && networkResponse.type === "basic") {
      await cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    if (request.mode === "navigate") {
      const indexFallback = await cache.match("/");
      if (indexFallback) {
        return indexFallback;
      }
    }
    throw err;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(APP_SHELL_CACHE)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((assetUrl) => cache.add(assetUrl))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith("hum-app-shell-") &&
                key !== APP_SHELL_CACHE &&
                key !== OFFLINE_AUDIO_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (TRACK_STREAM_PATH_PATTERN.test(url.pathname)) {
    event.respondWith(handleTrackStreamRequest(request, url));
    return;
  }

  // Never cache dynamic API JSON or auth endpoints in the Service Worker.
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return;
  }

  if (request.method === "GET") {
    event.respondWith(handleAppShellRequest(request));
  }
});
