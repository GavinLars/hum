import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LibraryRoot } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { MediaStreamerError } from "./errors.js";
import { type StreamTrackDescriptor, createMediaStreamer } from "./streamer.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function readAllBytes(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function createLinkOrSkip(
  target: string,
  linkPath: string,
  type: "file" | "junction" | "dir",
): Promise<boolean> {
  try {
    await symlink(target, linkPath, type);
    return true;
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err.code === "EPERM" || err.code === "EACCES")
    ) {
      return false;
    }
    throw err;
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("@hum/media-streamer CleanVariant canonical realpath containment", () => {
  it("streams valid generated_audio and linked_track CleanVariants with distinct ETags", async () => {
    const rootDir = await makeTempDir("hum-clean-root-");
    const cleanVariantsDir = await makeTempDir("hum-clean-variants-");
    const cacheDir = await makeTempDir("hum-clean-cache-");

    const originalBytes = Buffer.from("ORIGINAL-EXPLICIT-AUDIO-PAYLOAD");
    const linkedCleanBytes = Buffer.from("LINKED-CLEAN-TRACK-PAYLOAD");
    const generatedCleanBytes = Buffer.from("GENERATED-STEM-CLEAN-OPUS-PAYLOAD");

    await writeFile(path.join(rootDir, "explicit.mp3"), originalBytes);
    await writeFile(path.join(rootDir, "clean-radio.mp3"), linkedCleanBytes);
    await writeFile(path.join(cleanVariantsDir, "trk-exp.mp3"), generatedCleanBytes);

    const root: LibraryRoot = {
      id: "root-1",
      name: "Music",
      path: rootDir,
      kind: "watched",
      createdAt: "2026-12-21T00:00:00.000Z",
    };

    const streamer = createMediaStreamer({
      libraryRoots: [root],
      cleanVariantsDir,
      cacheDir,
    });

    const explicitTrack: StreamTrackDescriptor = {
      id: "trk-exp",
      libraryRootId: root.id,
      relativePath: "explicit.mp3",
      contentHash: "hash-explicit",
      codec: "mp3",
      bitrateKbps: 320,
      sizeBytes: originalBytes.length,
      mtimeMs: 1_700_000_000_000,
    };

    const linkedTrack: StreamTrackDescriptor = {
      id: "trk-clean",
      libraryRootId: root.id,
      relativePath: "clean-radio.mp3",
      contentHash: "hash-linked-clean",
      codec: "mp3",
      bitrateKbps: 320,
      sizeBytes: linkedCleanBytes.length,
      mtimeMs: 1_700_000_000_000,
    };

    const originalStream = await streamer.openStream({ track: explicitTrack });
    expect(originalStream.status).toBe(200);
    if (originalStream.status !== 200 || originalStream.liveStream) {
      throw new Error("Expected direct 200 original stream");
    }
    expect(await readAllBytes(originalStream.stream)).toEqual(originalBytes);

    const linkedStream = await streamer.openStream({
      track: explicitTrack,
      cleanVariant: { kind: "linked_track", track: linkedTrack },
    });
    expect(linkedStream.status).toBe(200);
    if (linkedStream.status === 200 && !linkedStream.liveStream) {
      expect(await readAllBytes(linkedStream.stream)).toEqual(linkedCleanBytes);
      expect(linkedStream.headers.ETag).not.toBe(originalStream.headers.ETag);
    }

    const generatedStream = await streamer.openStream({
      track: explicitTrack,
      cleanVariant: { kind: "generated_audio", generatedAudioPath: "trk-exp.mp3" },
    });
    expect(generatedStream.status).toBe(200);
    if (generatedStream.status === 200 && !generatedStream.liveStream) {
      expect(await readAllBytes(generatedStream.stream)).toEqual(generatedCleanBytes);
      expect(generatedStream.headers.ETag).not.toBe(originalStream.headers.ETag);
    }
  });

  it("blocks lexical traversal, Windows reserved names, null bytes, and sibling-prefix escapes on data/clean-variants/ and linked_track_id", async () => {
    const parentDir = await makeTempDir("hum-clean-parent-");
    const rootDir = path.join(parentDir, "music");
    const cleanVariantsDir = path.join(parentDir, "clean-variants");
    const siblingDir = path.join(parentDir, "clean-variants-evil");
    const secretFile = path.join(siblingDir, "secret.mp3");

    await mkdir(rootDir, { recursive: true });
    await mkdir(cleanVariantsDir, { recursive: true });
    await mkdir(siblingDir, { recursive: true });
    await writeFile(path.join(rootDir, "explicit.mp3"), Buffer.from("EXPLICIT"));
    await writeFile(secretFile, Buffer.from("TOP-SECRET"));

    const root: LibraryRoot = {
      id: "root-1",
      name: "Music",
      path: rootDir,
      kind: "watched",
      createdAt: "2026-12-21T00:00:00.000Z",
    };

    const streamer = createMediaStreamer({
      libraryRoots: [root],
      cleanVariantsDir,
    });

    const explicitTrack: StreamTrackDescriptor = {
      id: "trk-exp",
      libraryRootId: root.id,
      relativePath: "explicit.mp3",
      contentHash: "hash-explicit",
      codec: "mp3",
      bitrateKbps: 320,
      sizeBytes: 8,
      mtimeMs: 1_700_000_000_000,
    };

    const maliciousPaths = [
      "../clean-variants-evil/secret.mp3",
      "..\\clean-variants-evil\\secret.mp3",
      "sub/../../clean-variants-evil/secret.mp3",
      "/etc/passwd",
      "CON.mp3",
      "NUL .dir/clean.mp3",
      "clean\0.mp3",
    ];

    for (const badPath of maliciousPaths) {
      await expect(
        streamer.openStream({
          track: explicitTrack,
          cleanVariant: { kind: "generated_audio", generatedAudioPath: badPath },
        }),
      ).rejects.toMatchObject({
        name: "MediaStreamerError",
        code: "PATH_TRAVERSAL",
      });

      await expect(
        streamer.openStream({
          track: explicitTrack,
          cleanVariant: {
            kind: "linked_track",
            track: {
              ...explicitTrack,
              id: "trk-malicious-link",
              relativePath: badPath,
            },
          },
        }),
      ).rejects.toMatchObject({
        name: "MediaStreamerError",
        code: "PATH_TRAVERSAL",
      });
    }

    // Unregistered libraryRootId on linked_track is rejected
    await expect(
      streamer.openStream({
        track: explicitTrack,
        cleanVariant: {
          kind: "linked_track",
          track: {
            ...explicitTrack,
            id: "trk-foreign-root",
            libraryRootId: "unregistered-root",
          },
        },
      }),
    ).rejects.toMatchObject({
      name: "MediaStreamerError",
      code: "ROOT_NOT_FOUND",
    });

    // Directory symlink / junction escape out of cleanVariantsDir and LibraryRoot
    const escapedCleanDir = path.join(cleanVariantsDir, "escape-dir");
    const createdCleanJunction = await createLinkOrSkip(
      siblingDir,
      escapedCleanDir,
      process.platform === "win32" ? "junction" : "dir",
    );
    if (createdCleanJunction) {
      await expect(
        streamer.openStream({
          track: explicitTrack,
          cleanVariant: {
            kind: "generated_audio",
            generatedAudioPath: "escape-dir/secret.mp3",
          },
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL",
      );
    }

    const escapedRootDir = path.join(rootDir, "escape-root-dir");
    const createdRootJunction = await createLinkOrSkip(
      siblingDir,
      escapedRootDir,
      process.platform === "win32" ? "junction" : "dir",
    );
    if (createdRootJunction) {
      await expect(
        streamer.openStream({
          track: explicitTrack,
          cleanVariant: {
            kind: "linked_track",
            track: {
              ...explicitTrack,
              id: "trk-junction-link",
              relativePath: "escape-root-dir/secret.mp3",
            },
          },
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL",
      );
    }
  });
});
