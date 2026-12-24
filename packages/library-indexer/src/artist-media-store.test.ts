import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createArtistMediaStore } from "./artist-media-store.js";
import { LibraryIndexerError } from "./errors.js";

const VALID_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);
const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_MP4_BYTES = new Uint8Array([
  0x00,
  0x00,
  0x00,
  0x18, // box size = 24
  0x66,
  0x74,
  0x79,
  0x70, // "ftyp"
  0x69,
  0x73,
  0x6f,
  0x6d, // "isom"
  0x00,
  0x00,
  0x02,
  0x00, // minor version
  0x69,
  0x73,
  0x6f,
  0x6d, // compatible brand "isom"
  0x6d,
  0x70,
  0x34,
  0x31, // compatible brand "mp41"
]);

describe("ArtistMediaStore", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hum-artist-media-test-"));
    tempDirs.push(dir);
    return dir;
  }

  it("stores validated images & MP4 videos under safe hex paths and rejects disguised/oversized payloads", async () => {
    const dir = await makeTempDir();
    const store = createArtistMediaStore({
      mediaDir: dir,
      maxImageBytes: 64,
      maxVideoBytes: 64,
    });

    const storedJpeg = await store.storeImage({
      artistKey: "../../CON/AC/DC",
      kind: "portrait",
      rawMimeType: "image/jpeg; charset=binary",
      data: VALID_JPEG_BYTES,
    });
    expect(storedJpeg).not.toBeNull();
    expect(storedJpeg?.relativePath).toMatch(/^[0-9a-f]{24}\/portrait-[0-9a-f]{16}\.jpg$/);

    const storedPng = await store.storeImage({
      artistKey: "blink-182",
      kind: "wordmark",
      rawMimeType: "image/png",
      data: VALID_PNG_BYTES,
    });
    expect(storedPng?.mimeType).toBe("image/png");

    const storedVideo = await store.storeHeroVideo({
      artistKey: "blink-182",
      rawMimeType: "video/mp4",
      data: VALID_MP4_BYTES,
    });
    expect(storedVideo).not.toBeNull();
    expect(storedVideo?.relativePath).toMatch(/^[0-9a-f]{24}\/hero_video-[0-9a-f]{16}\.mp4$/);

    // Rejects HTML/SVG disguised as image/jpeg.
    const fakeImage = await store.storeImage({
      artistKey: "blink-182",
      kind: "portrait",
      rawMimeType: "image/jpeg",
      data: new TextEncoder().encode("<svg onload=alert(1)></svg>"),
    });
    expect(fakeImage).toBeNull();

    // Rejects oversized image.
    const bigJpeg = new Uint8Array(128);
    bigJpeg.set(VALID_JPEG_BYTES, 0);
    expect(
      await store.storeImage({
        artistKey: "blink-182",
        kind: "portrait",
        rawMimeType: "image/jpeg",
        data: bigJpeg,
      }),
    ).toBeNull();

    // Rejects non-MP4 bytes claiming video/mp4.
    expect(
      await store.storeHeroVideo({
        artistKey: "blink-182",
        rawMimeType: "video/mp4",
        data: new TextEncoder().encode("not an mp4 file at all"),
      }),
    ).toBeNull();

    // Resolves stored file cleanly with ETag and deletes it safely.
    if (!storedVideo) {
      throw new Error("Expected storedVideo");
    }
    const resolved = await store.resolveFile(storedVideo.relativePath);
    expect(resolved?.mimeType).toBe("video/mp4");
    expect(resolved?.sizeBytes).toBe(VALID_MP4_BYTES.byteLength);
    expect(resolved?.etag).toMatch(/^"[0-9a-f]{24}"$/);

    await store.deleteFile(storedVideo.relativePath);
    expect(await store.resolveFile(storedVideo.relativePath)).toBeNull();
  });

  it("blocks path traversal, Windows reserved names, and symlink escapes outside mediaDir", async () => {
    const outerDir = await makeTempDir();
    const mediaDir = path.join(outerDir, "artist-media");
    const store = createArtistMediaStore({ mediaDir });

    await expect(store.resolveFile("../outside.jpg")).rejects.toMatchObject({
      name: "LibraryIndexerError",
      code: "PATH_TRAVERSAL",
    });
    await expect(store.resolveFile("CON.jpg")).rejects.toMatchObject({
      name: "LibraryIndexerError",
      code: "PATH_TRAVERSAL",
    });
    await expect(store.resolveFile("sub/evil\0.jpg")).rejects.toMatchObject({
      name: "LibraryIndexerError",
      code: "PATH_TRAVERSAL",
    });

    // Store one real file to ensure mediaDir exists, then place a symlink escaping to outerDir.
    const stored = await store.storeImage({
      artistKey: "Daft Punk",
      kind: "portrait",
      rawMimeType: "image/jpeg",
      data: VALID_JPEG_BYTES,
    });
    expect(stored).not.toBeNull();

    const outsideSecret = path.join(outerDir, "secret.jpg");
    await writeFile(outsideSecret, VALID_JPEG_BYTES);
    const escapingLink = path.join(mediaDir, "escape.jpg");
    try {
      await symlink(outsideSecret, escapingLink);
    } catch {
      // On Windows without Developer Mode/admin symlink privileges, skip only the symlink assertion.
      return;
    }

    await expect(store.resolveFile("escape.jpg")).rejects.toBeInstanceOf(LibraryIndexerError);
    await expect(store.resolveFile("escape.jpg")).rejects.toMatchObject({
      code: "PATH_TRAVERSAL",
    });
  });
});
