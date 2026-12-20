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

/**
 * Infers a concrete audio MIME type from container magic bytes (MP4/AAC `ftyp`, FLAC, Ogg, WAV,
 * MP3/ID3) or falls back to `audio/mp4` for transcoded Compact AAC streams and `audio/mpeg`
 * otherwise so iOS WebKit never receives an empty or generic `application/octet-stream` type.
 */
export function resolveAudioContentType(
  buffer: ArrayBuffer,
  rawContentType: string | null | undefined,
  streamProfile: string,
): string {
  const trimmed = rawContentType?.trim() ?? "";
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("audio/") || lower === "video/mp4") {
    return trimmed;
  }

  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 12));
  // ISO BMFF / M4A / MP4 container ("ftyp" at offset 4..7)
  if (
    bytes.length >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return "audio/mp4";
  }
  // FLAC ("fLaC")
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x66 &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x61 &&
    bytes[3] === 0x43
  ) {
    return "audio/flac";
  }
  // Ogg ("OggS")
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return "audio/ogg";
  }
  // WAV ("RIFF....WAVE")
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return "audio/wav";
  }
  // ID3v2 header or MPEG audio frame sync
  if (
    (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
  ) {
    return "audio/mpeg";
  }

  return streamProfile === "transcoded" ? "audio/mp4" : "audio/mpeg";
}

export async function buildRangedAudioResponse(
  cachedResponse: Response,
  request: Request,
): Promise<Response> {
  const buffer = await cachedResponse.arrayBuffer();
  const totalBytes = buffer.byteLength;
  const rawStreamProfile = cachedResponse.headers.get("X-Hum-Stream-Profile")?.trim() ?? "";
  const streamProfile = rawStreamProfile.length > 0 ? rawStreamProfile : "direct";
  const contentType = resolveAudioContentType(
    buffer,
    cachedResponse.headers.get("Content-Type"),
    streamProfile,
  );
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
      return new Response(null, {
        status: 416,
        statusText: "Range Not Satisfiable",
        headers: baseHeaders,
      });
    }
    if (parsed.status === "ok") {
      const sliced = buffer.slice(parsed.start, parsed.end + 1);
      baseHeaders.set("Content-Range", `bytes ${parsed.start}-${parsed.end}/${totalBytes}`);
      baseHeaders.set("Content-Length", String(sliced.byteLength));
      return new Response(request.method === "HEAD" ? null : sliced, {
        status: 206,
        statusText: "Partial Content",
        headers: baseHeaders,
      });
    }
  }

  baseHeaders.set("Content-Length", String(totalBytes));
  return new Response(request.method === "HEAD" ? null : buffer, {
    status: 200,
    statusText: "OK",
    headers: baseHeaders,
  });
}
