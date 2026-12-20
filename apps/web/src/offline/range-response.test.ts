import { describe, expect, it } from "vitest";
import { buildRangedAudioResponse, parseSingleByteRange } from "./range-response.js";

describe("OfflineBundle Range response helpers", () => {
  it("parses standard, open-ended, clamped, suffix, and invalid byte ranges", () => {
    expect(parseSingleByteRange("bytes=0-1", 100)).toEqual({
      status: "ok",
      start: 0,
      end: 1,
      contentLength: 2,
    });
    expect(parseSingleByteRange("bytes=50-", 100)).toEqual({
      status: "ok",
      start: 50,
      end: 99,
      contentLength: 50,
    });
    expect(parseSingleByteRange("bytes=80-999", 100)).toEqual({
      status: "ok",
      start: 80,
      end: 99,
      contentLength: 20,
    });
    expect(parseSingleByteRange("bytes=-10", 100)).toEqual({
      status: "ok",
      start: 90,
      end: 99,
      contentLength: 10,
    });
    expect(parseSingleByteRange("bytes=-500", 100)).toEqual({
      status: "ok",
      start: 0,
      end: 99,
      contentLength: 100,
    });

    expect(parseSingleByteRange("bytes=100-120", 100)).toEqual({ status: "unsatisfiable" });
    expect(parseSingleByteRange("bytes=50-20", 100)).toEqual({ status: "unsatisfiable" });
    expect(parseSingleByteRange("bytes=-0", 100)).toEqual({ status: "unsatisfiable" });

    expect(parseSingleByteRange("bytes=-", 100)).toEqual({ status: "invalid" });
    expect(parseSingleByteRange("items=0-5", 100)).toEqual({ status: "invalid" });
    expect(parseSingleByteRange("bytes=0-10", 0)).toEqual({ status: "invalid" });
  });

  it("synthesizes 200, 206 Partial Content, HEAD, and 416 responses from cached audio", async () => {
    const payload = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const makeCached = (): Response =>
      new Response(payload.slice(), {
        status: 200,
        headers: {
          "Content-Type": "audio/mp4",
          "X-Hum-Stream-Profile": "transcoded",
        },
      });

    // Full 200 response
    const full = await buildRangedAudioResponse(
      makeCached(),
      new Request("http://127.0.0.1/api/tracks/trk-1/stream"),
    );
    expect(full.status).toBe(200);
    expect(full.headers.get("Accept-Ranges")).toBe("bytes");
    expect(full.headers.get("Content-Length")).toBe("10");
    expect(full.headers.get("Content-Type")).toBe("audio/mp4");
    expect(full.headers.get("X-Hum-Offline-Cached")).toBe("1");
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(payload);

    // 206 seek slice
    const partial = await buildRangedAudioResponse(
      makeCached(),
      new Request("http://127.0.0.1/api/tracks/trk-1/stream", {
        headers: { Range: "bytes=3-6" },
      }),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("Content-Range")).toBe("bytes 3-6/10");
    expect(partial.headers.get("Content-Length")).toBe("4");
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(new Uint8Array([3, 4, 5, 6]));

    // HEAD probe with Range
    const headPartial = await buildRangedAudioResponse(
      makeCached(),
      new Request("http://127.0.0.1/api/tracks/trk-1/stream", {
        method: "HEAD",
        headers: { Range: "bytes=0-1" },
      }),
    );
    expect(headPartial.status).toBe(206);
    expect(headPartial.headers.get("Content-Range")).toBe("bytes 0-1/10");
    expect(headPartial.headers.get("Content-Length")).toBe("2");
    expect((await headPartial.arrayBuffer()).byteLength).toBe(0);

    // 416 out of bounds
    const oob = await buildRangedAudioResponse(
      makeCached(),
      new Request("http://127.0.0.1/api/tracks/trk-1/stream", {
        headers: { Range: "bytes=50-60" },
      }),
    );
    expect(oob.status).toBe(416);
    expect(oob.headers.get("Content-Range")).toBe("bytes */10");
    expect(oob.headers.get("Accept-Ranges")).toBe("bytes");
    expect(oob.headers.get("Content-Type")).toBe("audio/mp4");
    expect(oob.headers.get("Content-Length")).toBe("0");

    // HEAD without Range
    const headFull = await buildRangedAudioResponse(
      makeCached(),
      new Request("http://127.0.0.1/api/tracks/trk-1/stream", { method: "HEAD" }),
    );
    expect(headFull.status).toBe(200);
    expect(headFull.headers.get("Accept-Ranges")).toBe("bytes");
    expect(headFull.headers.get("Content-Type")).toBe("audio/mp4");
    expect(headFull.headers.get("Content-Length")).toBe("10");
    expect((await headFull.arrayBuffer()).byteLength).toBe(0);
  });

  it("ensures non-empty Content-Type (audio/mp4 for Compact AAC / ftyp) when cached header is missing or generic", async () => {
    // Minimal MP4 ftyp box header (bytes 4..7 = 'f','t','y','p')
    const mp4Bytes = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20,
    ]);
    const makeGenericCached = (contentType: string): Response =>
      new Response(mp4Bytes.slice(), {
        status: 200,
        headers: {
          ...(contentType ? { "Content-Type": contentType } : {}),
          "X-Hum-Stream-Profile": "transcoded",
        },
      });

    for (const rawType of ["", "application/octet-stream", "text/plain"]) {
      const full = await buildRangedAudioResponse(
        makeGenericCached(rawType),
        new Request("http://127.0.0.1/api/tracks/trk-aac/stream"),
      );
      expect(full.status).toBe(200);
      expect(full.headers.get("Content-Type")).toBe("audio/mp4");
      expect(full.headers.get("Accept-Ranges")).toBe("bytes");
      expect(full.headers.get("Content-Length")).toBe("12");

      const partial = await buildRangedAudioResponse(
        makeGenericCached(rawType),
        new Request("http://127.0.0.1/api/tracks/trk-aac/stream", {
          headers: { Range: "bytes=0-1" },
        }),
      );
      expect(partial.status).toBe(206);
      expect(partial.headers.get("Content-Type")).toBe("audio/mp4");
      expect(partial.headers.get("Accept-Ranges")).toBe("bytes");
      expect(partial.headers.get("Content-Range")).toBe("bytes 0-1/12");
      expect(partial.headers.get("Content-Length")).toBe("2");
    }
  });
});
