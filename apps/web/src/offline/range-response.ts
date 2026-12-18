import { type ParsedByteRange, parseByteRangeHeader } from "@hum/domain";

export type { ParsedByteRange };

/**
 * Canonical single-range RFC 9110 `bytes=` header parser shared with `sw.ts` and `@hum/media-streamer`.
 */
export function parseSingleByteRange(
  rangeHeader: string | null | undefined,
  totalBytes: number,
): ParsedByteRange {
  return parseByteRangeHeader(rangeHeader, totalBytes);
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
