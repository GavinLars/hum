export type ParsedByteRange =
  | { readonly status: "ok"; readonly start: number; readonly end: number }
  | { readonly status: "unsatisfiable" }
  | { readonly status: "invalid" };

/**
 * Parses a single RFC 7233 `bytes=` Range header against a known total byte size.
 * Mirrors the exact Range slicing contract used by `public/sw.js` for cached OfflineBundle streams.
 */
export function parseSingleByteRange(
  rangeHeader: string | null | undefined,
  totalBytes: number,
): ParsedByteRange {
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

  if (rawStart === "") {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { status: "unsatisfiable" };
    }
    return {
      status: "ok",
      start: Math.max(0, totalBytes - suffixLength),
      end: totalBytes - 1,
    };
  }

  const start = Number.parseInt(rawStart, 10);
  const end =
    rawEnd === "" ? totalBytes - 1 : Math.min(Number.parseInt(rawEnd, 10), totalBytes - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= totalBytes || start > end) {
    return { status: "unsatisfiable" };
  }
  return { status: "ok", start, end };
}

export async function buildRangedAudioResponse(
  cachedResponse: Response,
  request: Request,
): Promise<Response> {
  const buffer = await cachedResponse.arrayBuffer();
  const totalBytes = buffer.byteLength;
  const contentType = cachedResponse.headers.get("Content-Type") ?? "audio/mpeg";
  const streamProfile = cachedResponse.headers.get("X-Hum-Stream-Profile") ?? "direct";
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
