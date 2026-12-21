import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AudioMetadataReader,
  LibraryIndexerError,
  createLibraryIndexer,
  extractDiscNumberFromTags,
  extractTrackNumberFromTags,
  parseDiscNumberValue,
  parseTrackNumberValue,
  readAudioMetadata,
} from "./index.js";

function buildOggPage(options: {
  readonly headerType: number;
  readonly granulePosition: bigint;
  readonly serialNumber: number;
  readonly pageSequenceNumber: number;
  readonly payload: Buffer;
}): Buffer {
  const { headerType, granulePosition, serialNumber, pageSequenceNumber, payload } = options;
  const segments: number[] = [];
  let remaining = payload.length;
  while (remaining >= 255) {
    segments.push(255);
    remaining -= 255;
  }
  segments.push(remaining);

  const header = Buffer.alloc(27 + segments.length);
  header.write("OggS", 0, "ascii");
  header.writeUInt8(0, 4); // version
  header.writeUInt8(headerType, 5);
  header.writeBigInt64LE(granulePosition, 6);
  header.writeUInt32LE(serialNumber, 14);
  header.writeUInt32LE(pageSequenceNumber, 18);
  header.writeUInt32LE(0, 22); // CRC placeholder (not validated by music-metadata)
  header.writeUInt8(segments.length, 26);
  for (let i = 0; i < segments.length; i += 1) {
    header.writeUInt8(segments[i] ?? 0, 27 + i);
  }
  return Buffer.concat([header, payload]);
}

/**
 * Generates a minimal, spec-valid Ogg/Opus file with Vorbis comments (`OpusTags`).
 */
function createOpusFixture(options: {
  readonly comments: readonly string[];
  readonly serialNumber?: number;
}): Buffer {
  const serialNumber = options.serialNumber ?? 0x12345678;

  // Page 0: OpusHead (19 bytes)
  const opusHead = Buffer.alloc(19);
  opusHead.write("OpusHead", 0, "ascii");
  opusHead.writeUInt8(1, 8); // version
  opusHead.writeUInt8(2, 9); // channel count
  opusHead.writeUInt16LE(312, 10); // pre-skip
  opusHead.writeUInt32LE(48000, 12); // input sample rate
  opusHead.writeInt16LE(0, 16); // output gain
  opusHead.writeUInt8(0, 18); // mapping family

  // Page 1: OpusTags (Vorbis comment packet)
  const vendor = Buffer.from("hum-test", "utf8");
  const commentBuffers = options.comments.map((comment) => {
    const encoded = Buffer.from(comment, "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32LE(encoded.length, 0);
    return Buffer.concat([len, encoded]);
  });
  const tagsHeader = Buffer.alloc(8 + 4 + vendor.length + 4);
  tagsHeader.write("OpusTags", 0, "ascii");
  tagsHeader.writeUInt32LE(vendor.length, 8);
  vendor.copy(tagsHeader, 12);
  tagsHeader.writeUInt32LE(commentBuffers.length, 12 + vendor.length);
  const opusTags = Buffer.concat([tagsHeader, ...commentBuffers]);

  // Page 2: EOS silent Opus frame (1 second = 48000 samples)
  const audioPayload = Buffer.from([0xf8, 0xff, 0xfe]);

  return Buffer.concat([
    buildOggPage({
      headerType: 0x02, // BOS
      granulePosition: 0n,
      serialNumber,
      pageSequenceNumber: 0,
      payload: opusHead,
    }),
    buildOggPage({
      headerType: 0x00,
      granulePosition: 0n,
      serialNumber,
      pageSequenceNumber: 1,
      payload: opusTags,
    }),
    buildOggPage({
      headerType: 0x04, // EOS
      granulePosition: 48_312n,
      serialNumber,
      pageSequenceNumber: 2,
      payload: audioPayload,
    }),
  ]);
}

/**
 * Generates a minimal, spec-valid PCM WAV file with optional RIFF INFO tags.
 * `music-metadata` parses RIFF/WAVE duration, sample rate, bitrate, and INFO tags natively.
 */
function createWavFixture(options?: {
  readonly title?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly genre?: string;
  readonly year?: string;
  readonly durationMs?: number;
  readonly seedByte?: number;
}): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const durationMs = options?.durationMs ?? 250;
  const numSamples = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const dataByteLength = numSamples * numChannels * bytesPerSample;

  const fmtChunk = Buffer.alloc(24);
  fmtChunk.write("fmt ", 0, "ascii");
  fmtChunk.writeUInt32LE(16, 4); // PCM fmt chunk size
  fmtChunk.writeUInt16LE(1, 8); // AudioFormat = 1 (PCM)
  fmtChunk.writeUInt16LE(numChannels, 10);
  fmtChunk.writeUInt32LE(sampleRate, 12);
  fmtChunk.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 16); // ByteRate
  fmtChunk.writeUInt16LE(numChannels * bytesPerSample, 20); // BlockAlign
  fmtChunk.writeUInt16LE(bitsPerSample, 22);

  const pcmData = Buffer.alloc(dataByteLength, options?.seedByte ?? 0);
  const dataHeader = Buffer.alloc(8);
  dataHeader.write("data", 0, "ascii");
  dataHeader.writeUInt32LE(dataByteLength, 4);

  const infoSubchunks: Buffer[] = [];
  const pushInfoTag = (tagId: string, value: string | undefined): void => {
    if (!value) {
      return;
    }
    const textBytes = Buffer.from(`${value}\0`, "utf8");
    const paddedLength = textBytes.length + (textBytes.length % 2);
    const subchunk = Buffer.alloc(8 + paddedLength);
    subchunk.write(tagId, 0, "ascii");
    subchunk.writeUInt32LE(textBytes.length, 4);
    textBytes.copy(subchunk, 8);
    infoSubchunks.push(subchunk);
  };

  pushInfoTag("INAM", options?.title);
  pushInfoTag("IART", options?.artist);
  pushInfoTag("IPRD", options?.album);
  pushInfoTag("IGNR", options?.genre);
  pushInfoTag("ICRD", options?.year);

  const chunks: Buffer[] = [fmtChunk, dataHeader, pcmData];

  if (infoSubchunks.length > 0) {
    const infoBody = Buffer.concat([Buffer.from("INFO", "ascii"), ...infoSubchunks]);
    const listHeader = Buffer.alloc(8);
    listHeader.write("LIST", 0, "ascii");
    listHeader.writeUInt32LE(infoBody.length, 4);
    chunks.push(listHeader, infoBody);
  }

  const riffBody = Buffer.concat([Buffer.from("WAVE", "ascii"), ...chunks]);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write("RIFF", 0, "ascii");
  riffHeader.writeUInt32LE(riffBody.length, 4);

  return Buffer.concat([riffHeader, riffBody]);
}

function encodeSyncSafeInt(value: number): Buffer {
  return Buffer.from([
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function createId3v23TextFrame(frameId: string, text: string): Buffer {
  const payload = Buffer.concat([Buffer.from([0x03]), Buffer.from(text, "utf8")]); // UTF-8 encoding
  const header = Buffer.alloc(10);
  header.write(frameId, 0, "ascii");
  header.writeUInt32BE(payload.length, 4);
  header.writeUInt16BE(0, 8);
  return Buffer.concat([header, payload]);
}

function createId3v23ApicFrame(mimeType: string, imageData: Uint8Array): Buffer {
  const payload = Buffer.concat([
    Buffer.from([0x00]), // ISO-8859-1
    Buffer.from(`${mimeType}\0`, "ascii"),
    Buffer.from([0x03]), // Cover (front)
    Buffer.from("\0", "ascii"), // Empty description
    Buffer.from(imageData),
  ]);
  const header = Buffer.alloc(10);
  header.write("APIC", 0, "ascii");
  header.writeUInt32BE(payload.length, 4);
  header.writeUInt16BE(0, 8);
  return Buffer.concat([header, payload]);
}

/**
 * Generates a minimal, spec-valid MP3 file with ID3v2.3 tags and MPEG1 Layer III frames.
 */
function createMp3Fixture(options?: {
  readonly title?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly genre?: string;
  readonly year?: string;
  readonly trackNumber?: string;
  readonly frameCount?: number;
  readonly seedByte?: number;
  readonly picture?: { readonly mimeType: string; readonly data: Uint8Array } | undefined;
}): Buffer {
  const frames: Buffer[] = [];
  if (options?.title) frames.push(createId3v23TextFrame("TIT2", options.title));
  if (options?.artist) frames.push(createId3v23TextFrame("TPE1", options.artist));
  if (options?.album) frames.push(createId3v23TextFrame("TALB", options.album));
  if (options?.genre) frames.push(createId3v23TextFrame("TCON", options.genre));
  if (options?.year) frames.push(createId3v23TextFrame("TYER", options.year));
  if (options?.trackNumber) frames.push(createId3v23TextFrame("TRCK", options.trackNumber));
  if (options?.picture) {
    frames.push(createId3v23ApicFrame(options.picture.mimeType, options.picture.data));
  }

  const id3Body = Buffer.concat(frames);
  const id3Header = Buffer.concat([
    Buffer.from("ID3", "ascii"),
    Buffer.from([0x03, 0x00, 0x00]), // ID3v2.3.0, flags=0
    encodeSyncSafeInt(id3Body.length),
  ]);

  // MPEG1 Layer III, 128 kbps, 44.1 kHz, Joint Stereo, no padding -> 417 bytes per frame
  const mpegFrameSize = 417;
  const singleFrame = Buffer.alloc(mpegFrameSize, options?.seedByte ?? 0);
  singleFrame[0] = 0xff;
  singleFrame[1] = 0xfb;
  singleFrame[2] = 0x90;
  singleFrame[3] = 0x64;

  const frameCount = options?.frameCount ?? 6;
  const audioFrames = Buffer.concat(Array.from({ length: frameCount }, () => singleFrame));

  return Buffer.concat([id3Header, id3Body, audioFrames]);
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

describe("@hum/library-indexer", () => {
  let tempRootDir: string;
  let watchedDir: string;
  let uploadsDir: string;
  let db: HumDatabase;

  beforeEach(async () => {
    tempRootDir = await mkdtemp(path.join(os.tmpdir(), "hum-indexer-test-"));
    watchedDir = path.join(tempRootDir, "watched");
    uploadsDir = path.join(tempRootDir, "uploads");
    await mkdir(watchedDir, { recursive: true });
    await mkdir(uploadsDir, { recursive: true });
    db = openHumDatabase({ path: ":memory:" });
  });

  afterEach(async () => {
    db.close();
    await rm(tempRootDir, { recursive: true, force: true });
  });

  it("performs initial scan, idempotent re-scan with 0 re-reads, and never modifies watched files", async () => {
    const root = db.libraryRoots.create({
      name: "Main Music",
      path: watchedDir,
      kind: "watched",
    });

    const mp3Path = path.join(watchedDir, "ambient", "night-drive.mp3");
    const wavPath = path.join(watchedDir, "session-01.wav");
    const ignoredTxtPath = path.join(watchedDir, "notes.txt");

    await mkdir(path.dirname(mp3Path), { recursive: true });
    await writeFile(
      mp3Path,
      createMp3Fixture({
        title: "Night Drive",
        artist: "Autechre",
        album: "Amber",
        genre: "Ambient",
        year: "1994",
        trackNumber: "3",
        seedByte: 11,
      }),
    );
    await writeFile(
      wavPath,
      createWavFixture({
        title: "Session 01",
        artist: "Boards of Canada",
        album: "Campfire",
        genre: "Electronic",
        year: "2005",
        durationMs: 500,
        seedByte: 22,
      }),
    );
    await writeFile(ignoredTxtPath, "not an audio file", "utf8");

    const mp3HashBefore = await sha256File(mp3Path);
    const wavHashBefore = await sha256File(wavPath);
    const mp3MtimeBefore = (await stat(mp3Path)).mtimeMs;
    const wavMtimeBefore = (await stat(wavPath)).mtimeMs;

    let metadataReads = 0;
    const countingReader: AudioMetadataReader = async (filePath, context) => {
      metadataReads += 1;
      return readAudioMetadata(filePath, context);
    };

    const indexer = createLibraryIndexer({
      store: db,
      readMetadata: countingReader,
    });

    const firstRun = await indexer.scanRoot(root.id);
    expect(firstRun.status).toBe("completed");
    expect(firstRun.addedCount).toBe(2);
    expect(firstRun.updatedCount).toBe(0);
    expect(firstRun.missingCount).toBe(0);
    expect(firstRun.errorCount).toBe(0);
    expect(firstRun.finishedAt).not.toBeNull();
    expect(metadataReads).toBe(2);

    const mp3Track = db.tracks.getByLibraryRootAndPath(root.id, "ambient/night-drive.mp3");
    expect(mp3Track).not.toBeNull();
    expect(mp3Track?.metadata.title).toBe("Night Drive");
    expect(mp3Track?.metadata.artist).toBe("Autechre");
    expect(mp3Track?.metadata.album).toBe("Amber");
    expect(mp3Track?.metadata.genres).toEqual(["Ambient"]);
    expect(mp3Track?.metadata.year).toBe(1994);
    expect(mp3Track?.metadata.trackNumber).toBe(3);
    expect(mp3Track?.durationSeconds).toBeGreaterThan(0);

    const wavTrack = db.tracks.getByLibraryRootAndPath(root.id, "session-01.wav");
    expect(wavTrack).not.toBeNull();
    expect(wavTrack?.metadata.title).toBe("Session 01");
    expect(wavTrack?.metadata.artist).toBe("Boards of Canada");
    expect(wavTrack?.durationSeconds).toBeGreaterThan(0.4);

    // Edit TrackMetadata, Preference, and Tag in SQLite; watched files must remain untouched.
    if (mp3Track) {
      db.tracks.updateMetadata(mp3Track.id, { title: "Night Drive (Edited)" });
      db.tracks.setPreference(mp3Track.id, "liked");
      db.tracks.attachTag(mp3Track.id, "late-night");
    }

    // Idempotent re-scan: unchanged files must be skipped with 0 metadata re-reads.
    metadataReads = 0;
    const secondRun = await indexer.scanRoot(root.id);
    expect(secondRun.status).toBe("completed");
    expect(secondRun.addedCount).toBe(0);
    expect(secondRun.updatedCount).toBe(0);
    expect(secondRun.missingCount).toBe(0);
    expect(secondRun.errorCount).toBe(0);
    expect(metadataReads).toBe(0);

    // Verify original watched files are byte-for-byte untouched.
    expect(await sha256File(mp3Path)).toBe(mp3HashBefore);
    expect(await sha256File(wavPath)).toBe(wavHashBefore);
    expect((await stat(mp3Path)).mtimeMs).toBe(mp3MtimeBefore);
    expect((await stat(wavPath)).mtimeMs).toBe(wavMtimeBefore);

    // Verify ScanRuns were persisted in SQLite.
    expect(db.scanRuns.listRecent(10).length).toBe(2);
  });

  it("marks deleted files as missing and restores them without losing Preference or Tags", async () => {
    const root = db.libraryRoots.create({
      name: "Watched",
      path: watchedDir,
      kind: "watched",
    });

    const trackPath = path.join(watchedDir, "vanish.wav");
    const wavBytes = createWavFixture({ title: "Vanish", artist: "Burial", seedByte: 33 });
    await writeFile(trackPath, wavBytes);

    const indexer = createLibraryIndexer({ store: db });
    await indexer.scanRoot(root.id);

    const initial = db.tracks.getByLibraryRootAndPath(root.id, "vanish.wav");
    expect(initial).not.toBeNull();
    if (!initial) {
      throw new Error("Expected track to be indexed");
    }
    db.tracks.setPreference(initial.id, "liked");
    db.tracks.attachTag(initial.id, "gym");

    // Delete from disk and re-scan -> marked missing.
    await unlink(trackPath);
    const missingRun = await indexer.scanRoot(root.id);
    expect(missingRun.missingCount).toBe(1);
    expect(missingRun.addedCount).toBe(0);
    expect(missingRun.updatedCount).toBe(0);

    const missingTrack = db.tracks.getById(initial.id);
    expect(missingTrack?.missing).toBe(true);
    expect(db.tracks.list({ libraryRootId: root.id }).items).toHaveLength(0);

    // Second scan while still missing is idempotent.
    const stillMissingRun = await indexer.scanRoot(root.id);
    expect(stillMissingRun.missingCount).toBe(0);

    // Restore file on disk and re-scan -> un-marked missing, Preference and Tags preserved.
    await writeFile(trackPath, wavBytes);
    const restoredRun = await indexer.scanRoot(root.id);
    expect(restoredRun.updatedCount).toBe(1);
    expect(restoredRun.missingCount).toBe(0);

    const restored = db.tracks.getById(initial.id);
    expect(restored?.missing).toBe(false);
    expect(restored?.preference).toBe("liked");
    expect(restored?.tags).toEqual(["gym"]);
  });

  it("detects moved/renamed files by contentHash and preserves Preference, Tags, and edited TrackMetadata", async () => {
    const root = db.libraryRoots.create({
      name: "Watched",
      path: watchedDir,
      kind: "watched",
    });

    const originalPath = path.join(watchedDir, "unsorted", "demo.mp3");
    const movedPath = path.join(watchedDir, "archive", "2026", "renamed-demo.mp3");
    await mkdir(path.dirname(originalPath), { recursive: true });
    await writeFile(
      originalPath,
      createMp3Fixture({
        title: "Original Tag Title",
        artist: "Four Tet",
        seedByte: 77,
      }),
    );

    const largeOriginalPath = path.join(watchedDir, "large-set.wav");
    const largeMovedPath = path.join(watchedDir, "archive", "large-set-renamed.wav");
    await writeFile(
      largeOriginalPath,
      createWavFixture({ title: "Large Set", durationMs: 13_000, seedByte: 42 }),
    );

    const indexer = createLibraryIndexer({ store: db });
    await indexer.scanRoot(root.id);

    const indexed = db.tracks.getByLibraryRootAndPath(root.id, "unsorted/demo.mp3");
    const largeIndexed = db.tracks.getByLibraryRootAndPath(root.id, "large-set.wav");
    expect(indexed).not.toBeNull();
    expect(largeIndexed?.contentHash.startsWith("sha256-partial:")).toBe(true);
    if (!indexed || !largeIndexed) {
      throw new Error("Expected tracks to be indexed");
    }

    db.tracks.updateMetadata(indexed.id, {
      title: "Custom SQLite Title",
      genres: ["IDM", "House"],
    });
    db.tracks.setPreference(indexed.id, "liked");
    db.tracks.attachTag(indexed.id, "focus");
    db.tracks.attachTag(indexed.id, "night");
    db.tracks.incrementPlayCount(indexed.id);
    db.tracks.setPreference(largeIndexed.id, "liked");

    // Move both files outside hum (small full-hash MP3 and large partial-hash WAV).
    await mkdir(path.dirname(movedPath), { recursive: true });
    await rename(originalPath, movedPath);
    await rename(largeOriginalPath, largeMovedPath);

    const moveRun = await indexer.scanRoot(root.id);
    expect(moveRun.status).toBe("completed");
    expect(moveRun.updatedCount).toBe(2);
    expect(moveRun.addedCount).toBe(0);
    expect(moveRun.missingCount).toBe(0);

    // Active library list should contain only the moved tracks with preserved state.
    const activeTracks = db.tracks.list({ libraryRootId: root.id }).items;
    expect(activeTracks).toHaveLength(2);
    const movedTrack = db.tracks.getByLibraryRootAndPath(root.id, "archive/2026/renamed-demo.mp3");
    expect(movedTrack?.preference).toBe("liked");
    expect(movedTrack?.tags).toEqual(["focus", "night"]);
    expect(movedTrack?.metadata.title).toBe("Custom SQLite Title");
    expect(movedTrack?.metadata.genres).toEqual(["IDM", "House"]);
    expect(movedTrack?.playCount).toBe(1);

    const movedLargeTrack = db.tracks.getByLibraryRootAndPath(
      root.id,
      "archive/large-set-renamed.wav",
    );
    expect(movedLargeTrack?.preference).toBe("liked");
    expect(movedLargeTrack?.contentHash).toBe(largeIndexed.contentHash);

    // Old path row is marked missing so it does not appear as a duplicate.
    const oldTrack = db.tracks.getById(indexed.id);
    expect(oldTrack?.missing).toBe(true);
  });

  it("isolates per-file metadata errors without aborting the ScanRun", async () => {
    const root = db.libraryRoots.create({
      name: "Mixed Quality",
      path: watchedDir,
      kind: "watched",
    });

    await writeFile(path.join(watchedDir, "good.wav"), createWavFixture({ title: "Good Track" }));
    await writeFile(path.join(watchedDir, "corrupt.flac"), Buffer.from("not-a-valid-flac-file"));

    const fileErrors: string[] = [];
    const indexer = createLibraryIndexer({ store: db });
    const run = await indexer.scanRoot(root.id, {
      onFileError: ({ relativePath }) => fileErrors.push(relativePath),
    });

    expect(run.status).toBe("completed");
    expect(run.addedCount).toBe(1);
    expect(run.errorCount).toBe(1);
    expect(run.errorMessage).toContain("corrupt.flac");
    expect(fileErrors).toEqual(["corrupt.flac"]);
    expect(db.tracks.getByLibraryRootAndPath(root.id, "good.wav")).not.toBeNull();
  });

  it("ingests uploads safely with filename sanitization, collision handling, and path-traversal rejection", async () => {
    const watchedRoot = db.libraryRoots.create({
      name: "Watched",
      path: watchedDir,
      kind: "watched",
    });
    const uploadsRoot = db.libraryRoots.create({
      name: "Uploads",
      path: uploadsDir,
      kind: "uploads",
    });

    const indexer = createLibraryIndexer({ store: db });
    const wavBytes = createWavFixture({ title: "Uploaded Cut", artist: "Bicep", seedByte: 55 });

    // Reject upload into watched LibraryRoot.
    await expect(
      indexer.ingestUpload({
        libraryRootId: watchedRoot.id,
        originalFilename: "song.wav",
        data: wavBytes,
      }),
    ).rejects.toMatchObject({ code: "INVALID_ROOT_KIND" });

    // Reject path-traversal filenames and subdirectories.
    const traversalFilenames = [
      "../escape.mp3",
      "..\\escape.mp3",
      "sub/dir.mp3",
      "sub\\dir.mp3",
      "C:\\evil.mp3",
      "evil\0.mp3",
      "..",
      "a..b.mp3",
    ];
    for (const badName of traversalFilenames) {
      await expect(
        indexer.ingestUpload({
          libraryRootId: uploadsRoot.id,
          originalFilename: badName,
          data: wavBytes,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof LibraryIndexerError && err.code === "PATH_TRAVERSAL",
      );
    }

    const traversalSubdirs = ["../outside", "..\\outside", "/etc", "C:\\Windows", "ok/../../bad"];
    for (const badSubdir of traversalSubdirs) {
      await expect(
        indexer.ingestUpload({
          libraryRootId: uploadsRoot.id,
          originalFilename: "safe.wav",
          targetSubdirectory: badSubdir,
          data: wavBytes,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof LibraryIndexerError && err.code === "PATH_TRAVERSAL",
      );
    }

    const reservedSubdirs = ["CON", "CON.dir", "NUL.mix.sub", "AUX .dir", "nested/LPT1.bak"];
    for (const reservedSubdir of reservedSubdirs) {
      await expect(
        indexer.ingestUpload({
          libraryRootId: uploadsRoot.id,
          originalFilename: "safe.wav",
          targetSubdirectory: reservedSubdir,
          data: wavBytes,
        }),
        `Expected VALIDATION_ERROR for reserved subdirectory "${reservedSubdir}"`,
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof LibraryIndexerError && err.code === "VALIDATION_ERROR",
      );
    }

    // Reject unsupported formats and empty payloads.
    await expect(
      indexer.ingestUpload({
        libraryRootId: uploadsRoot.id,
        originalFilename: "payload.exe",
        data: wavBytes,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });

    await expect(
      indexer.ingestUpload({
        libraryRootId: uploadsRoot.id,
        originalFilename: "empty.wav",
        data: new Uint8Array(0),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Sanitize unsafe filename characters & Windows reserved names, and avoid overwriting on collision.
    const firstUpload = await indexer.ingestUpload({
      libraryRootId: uploadsRoot.id,
      originalFilename: 'My: "Great"? Track*.wav',
      targetSubdirectory: "2026/live",
      data: wavBytes,
    });
    expect(firstUpload.relativePath).toBe("2026/live/My_ _Great_ Track_.wav");
    expect(firstUpload.track.metadata.title).toBe("Uploaded Cut");
    expect(firstUpload.track.libraryRootId).toBe(uploadsRoot.id);

    const secondUpload = await indexer.ingestUpload({
      libraryRootId: uploadsRoot.id,
      originalFilename: 'My: "Great"? Track*.wav',
      targetSubdirectory: "2026/live",
      data: wavBytes,
    });
    expect(secondUpload.relativePath).not.toBe(firstUpload.relativePath);
    expect(secondUpload.relativePath.startsWith("2026/live/My_ _Great_ Track_-")).toBe(true);
    expect(secondUpload.relativePath.endsWith(".wav")).toBe(true);

    const reservedNameUpload = await indexer.ingestUpload({
      libraryRootId: uploadsRoot.id,
      originalFilename: "CON.wav",
      data: wavBytes,
    });
    expect(reservedNameUpload.relativePath).toBe("_CON.wav");

    const reservedSubExtUpload = await indexer.ingestUpload({
      libraryRootId: uploadsRoot.id,
      originalFilename: "NUL.mix.wav",
      data: wavBytes,
    });
    expect(reservedSubExtUpload.relativePath).toBe("_NUL.mix.wav");

    // Corrupt upload should fail and leave no orphaned file in uploadsDir.
    await expect(
      indexer.ingestUpload({
        libraryRootId: uploadsRoot.id,
        originalFilename: "broken.flac",
        data: Buffer.from("corrupt-data"),
      }),
    ).rejects.toThrow();

    await expect(stat(path.join(uploadsDir, "broken.flac"))).rejects.toThrow();
  });

  it("blocks symlink escapes during both scanRoot and ingestUpload", async () => {
    const outsideDir = path.join(tempRootDir, "outside-secret");
    await mkdir(outsideDir, { recursive: true });
    await writeFile(
      path.join(outsideDir, "external.wav"),
      createWavFixture({ title: "External Secret", seedByte: 88 }),
    );

    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(outsideDir, path.join(watchedDir, "linked-outside"), linkType);
    await symlink(outsideDir, path.join(uploadsDir, "linked-outside"), linkType);

    const watchedRoot = db.libraryRoots.create({
      name: "Watched With Symlink",
      path: watchedDir,
      kind: "watched",
    });
    const uploadsRoot = db.libraryRoots.create({
      name: "Uploads With Symlink",
      path: uploadsDir,
      kind: "uploads",
    });

    const indexer = createLibraryIndexer({ store: db });

    // scanRoot must ignore directories behind symlinks escaping the LibraryRoot.
    const run = await indexer.scanRoot(watchedRoot.id);
    expect(run.addedCount).toBe(0);
    expect(db.tracks.list({ libraryRootId: watchedRoot.id }).items).toHaveLength(0);

    // ingestUpload must reject writing through a symlinked subdirectory and create nothing outside.
    await expect(
      indexer.ingestUpload({
        libraryRootId: uploadsRoot.id,
        originalFilename: "escape.wav",
        targetSubdirectory: "linked-outside/nested",
        data: createWavFixture({ title: "Escape Attempt" }),
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof LibraryIndexerError && err.code === "PATH_TRAVERSAL",
    );

    await expect(stat(path.join(outsideDir, "nested"))).rejects.toThrow();
    await expect(stat(path.join(outsideDir, "escape.wav"))).rejects.toThrow();
  });

  it("watches a LibraryRoot and triggers an incremental scan on new files", async () => {
    const root = db.libraryRoots.create({
      name: "Live Watch",
      path: watchedDir,
      kind: "watched",
    });

    const indexer = createLibraryIndexer({ store: db, watchDebounceMs: 40 });

    let resolveScan!: (addedCount: number) => void;
    const scanCompleted = new Promise<number>((resolve) => {
      resolveScan = resolve;
    });

    const handle = await indexer.watchRoot(root.id, {
      debounceMs: 40,
      onScanComplete: (run) => {
        if (run.addedCount > 0) {
          resolveScan(run.addedCount);
        }
      },
    });

    try {
      await writeFile(
        path.join(watchedDir, "dropped-in.wav"),
        createWavFixture({ title: "Dropped In", seedByte: 99 }),
      );

      const added = await Promise.race([
        scanCompleted,
        new Promise<number>((_, reject) => {
          setTimeout(() => reject(new Error("Timed out waiting for watchRoot scan")), 4000);
        }),
      ]);

      expect(added).toBe(1);
      expect(db.tracks.getByLibraryRootAndPath(root.id, "dropped-in.wav")?.metadata.title).toBe(
        "Dropped In",
      );
    } finally {
      await handle.close();
    }
  });

  it("extracts and SHA-256 deduplicates embedded artwork read-only across scans and uploads without mutating audio files", async () => {
    const artworkCacheDir = path.join(tempRootDir, "artwork-cache");
    const watchedRoot = db.libraryRoots.create({
      name: "Album Watch",
      path: watchedDir,
      kind: "watched",
    });
    const uploadsRoot = db.libraryRoots.create({
      name: "Uploads",
      path: uploadsDir,
      kind: "uploads",
    });

    const sharedJpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
      0x01, 0xff, 0xd9,
    ]);
    const uniquePng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const expectedJpegHash = createHash("sha256").update(sharedJpeg).digest("hex");
    const expectedPngHash = createHash("sha256").update(uniquePng).digest("hex");

    const track1Path = path.join(watchedDir, "album", "01-opening.mp3");
    const track2Path = path.join(watchedDir, "album", "02-closing.mp3");
    const track3Path = path.join(watchedDir, "single-png.mp3");
    await mkdir(path.dirname(track1Path), { recursive: true });

    await writeFile(
      track1Path,
      createMp3Fixture({
        title: "Opening",
        artist: "Boards of Canada",
        album: "Shared Cover Album",
        seedByte: 1,
        picture: { mimeType: "image/jpeg", data: sharedJpeg },
      }),
    );
    await writeFile(
      track2Path,
      createMp3Fixture({
        title: "Closing",
        artist: "Boards of Canada",
        album: "Shared Cover Album",
        seedByte: 2,
        picture: { mimeType: "image/jpg", data: sharedJpeg },
      }),
    );
    await writeFile(
      track3Path,
      createMp3Fixture({
        title: "PNG Single",
        artist: "Aphex Twin",
        seedByte: 3,
        picture: { mimeType: "image/png", data: uniquePng },
      }),
    );

    const track1HashBefore = await sha256File(track1Path);
    const track2HashBefore = await sha256File(track2Path);
    const track3HashBefore = await sha256File(track3Path);
    const track1MtimeBefore = (await stat(track1Path)).mtimeMs;
    const track2MtimeBefore = (await stat(track2Path)).mtimeMs;

    const indexer = createLibraryIndexer({
      store: db,
      artworkCacheDir,
    });

    const scanRun = await indexer.scanRoot(watchedRoot.id);
    expect(scanRun.status).toBe("completed");
    expect(scanRun.addedCount).toBe(3);
    expect(scanRun.errorCount).toBe(0);

    const t1 = db.tracks.getByLibraryRootAndPath(watchedRoot.id, "album/01-opening.mp3");
    const t2 = db.tracks.getByLibraryRootAndPath(watchedRoot.id, "album/02-closing.mp3");
    const t3 = db.tracks.getByLibraryRootAndPath(watchedRoot.id, "single-png.mp3");

    expect(t1?.artworkHash).toBe(expectedJpegHash);
    expect(t2?.artworkHash).toBe(expectedJpegHash);
    expect(t3?.artworkHash).toBe(expectedPngHash);

    const cachedFilesAfterScan = (await readdir(artworkCacheDir)).sort();
    expect(cachedFilesAfterScan).toEqual(
      [`${expectedJpegHash}.jpg`, `${expectedPngHash}.png`].sort(),
    );

    const jpegFilePath = path.join(artworkCacheDir, `${expectedJpegHash}.jpg`);
    const jpegStatBeforeUpload = await stat(jpegFilePath);
    expect(await readFile(jpegFilePath)).toEqual(sharedJpeg);

    // Upload a new track containing the exact same cover art: must deduplicate and never overwrite.
    const uploadResult = await indexer.ingestUpload({
      libraryRootId: uploadsRoot.id,
      originalFilename: "bonus-track.mp3",
      data: createMp3Fixture({
        title: "Bonus Track",
        artist: "Boards of Canada",
        seedByte: 9,
        picture: { mimeType: "image/jpeg", data: sharedJpeg },
      }),
    });
    expect(uploadResult.track.artworkHash).toBe(expectedJpegHash);

    const cachedFilesAfterUpload = (await readdir(artworkCacheDir)).sort();
    expect(cachedFilesAfterUpload).toEqual(cachedFilesAfterScan);
    const jpegStatAfterUpload = await stat(jpegFilePath);
    expect(jpegStatAfterUpload.ino).toBe(jpegStatBeforeUpload.ino);
    expect(jpegStatAfterUpload.mtimeMs).toBe(jpegStatBeforeUpload.mtimeMs);

    // Original watched audio files remain byte-for-byte untouched.
    expect(await sha256File(track1Path)).toBe(track1HashBefore);
    expect(await sha256File(track2Path)).toBe(track2HashBefore);
    expect(await sha256File(track3Path)).toBe(track3HashBefore);
    expect((await stat(track1Path)).mtimeMs).toBe(track1MtimeBefore);
    expect((await stat(track2Path)).mtimeMs).toBe(track2MtimeBefore);

    // Artwork metadata rows match disk contents.
    expect(db.artwork.getByHash(expectedJpegHash)).toMatchObject({
      hash: expectedJpegHash,
      mimeType: "image/jpeg",
      sizeBytes: sharedJpeg.byteLength,
    });
    expect(db.artwork.getByHash(expectedPngHash)).toMatchObject({
      hash: expectedPngHash,
      mimeType: "image/png",
      sizeBytes: uniquePng.byteLength,
    });
  });

  it("ignores unsafe MIME types, spoofed non-image bytes, and oversized artwork while still indexing tracks", async () => {
    const artworkCacheDir = path.join(tempRootDir, "artwork-validation-cache");
    const root = db.libraryRoots.create({
      name: "Validation Root",
      path: watchedDir,
      kind: "watched",
    });

    const svgBytes = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>", "utf8");
    const spoofedHtml = Buffer.from("<html><script>alert(1)</script></html>", "utf8");
    const oversizedWebp = Buffer.concat([
      Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x04, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]),
      Buffer.alloc(2048, 0x42),
    ]);

    await writeFile(
      path.join(watchedDir, "svg-cover.mp3"),
      createMp3Fixture({
        title: "SVG Track",
        seedByte: 1,
        picture: { mimeType: "image/svg+xml", data: svgBytes },
      }),
    );
    await writeFile(
      path.join(watchedDir, "spoofed-cover.mp3"),
      createMp3Fixture({
        title: "Spoofed Track",
        seedByte: 2,
        picture: { mimeType: "image/jpeg", data: spoofedHtml },
      }),
    );
    await writeFile(
      path.join(watchedDir, "oversized-cover.mp3"),
      createMp3Fixture({
        title: "Oversized Track",
        seedByte: 3,
        picture: { mimeType: "image/webp", data: oversizedWebp },
      }),
    );

    const indexer = createLibraryIndexer({
      store: db,
      artworkCacheDir,
      maxArtworkBytes: 512,
    });

    const run = await indexer.scanRoot(root.id);
    expect(run.status).toBe("completed");
    expect(run.addedCount).toBe(3);
    expect(run.errorCount).toBe(0);

    expect(db.tracks.getByLibraryRootAndPath(root.id, "svg-cover.mp3")?.artworkHash).toBeNull();
    expect(db.tracks.getByLibraryRootAndPath(root.id, "spoofed-cover.mp3")?.artworkHash).toBeNull();
    expect(
      db.tracks.getByLibraryRootAndPath(root.id, "oversized-cover.mp3")?.artworkHash,
    ).toBeNull();
    await expect(stat(artworkCacheDir)).rejects.toThrow();
  });

  it("backfills artworkHash for existing unchanged tracks missing artwork_hash without clobbering edits or losing incremental skip", async () => {
    const artworkCacheDir = path.join(tempRootDir, "artwork-backfill-cache");
    const root = db.libraryRoots.create({
      name: "Legacy Watched",
      path: watchedDir,
      kind: "watched",
    });

    const coverJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x11, 0x22, 0xff, 0xd9]);
    const expectedHash = createHash("sha256").update(coverJpeg).digest("hex");

    const coveredPath = path.join(watchedDir, "legacy-covered.mp3");
    const plainPath = path.join(watchedDir, "legacy-plain.mp3");
    await writeFile(
      coveredPath,
      createMp3Fixture({
        title: "Original Tag Title",
        artist: "Original Tag Artist",
        seedByte: 5,
        picture: { mimeType: "image/jpeg", data: coverJpeg },
      }),
    );
    await writeFile(
      plainPath,
      createMp3Fixture({
        title: "Plain Track",
        artist: "Plain Artist",
        seedByte: 6,
      }),
    );

    const coveredStats = await stat(coveredPath);
    const plainStats = await stat(plainPath);
    const coveredFileHashBefore = await sha256File(coveredPath);

    // Seed pre-v2 tracks with matching sizeBytes & mtimeMs and artworkHash: null.
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "legacy-covered.mp3",
      contentHash: "sha256:pre-v2-covered",
      artworkHash: null,
      codec: "mp3",
      bitrateKbps: 128,
      durationSeconds: 1,
      sizeBytes: Math.trunc(coveredStats.size),
      mtimeMs: coveredStats.mtimeMs,
      metadata: {
        title: "User Edited Title",
        artist: "User Edited Artist",
        album: "Custom Album",
        albumArtist: null,
        trackNumber: 1,
        year: 2024,
        genres: ["Ambient"],
      },
      preference: "liked",
      tags: ["late-night"],
      playCount: 7,
    });
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "legacy-plain.mp3",
      contentHash: "sha256:pre-v2-plain",
      artworkHash: null,
      codec: "mp3",
      bitrateKbps: 128,
      durationSeconds: 1,
      sizeBytes: Math.trunc(plainStats.size),
      mtimeMs: plainStats.mtimeMs,
      metadata: {
        title: "Plain Track",
        artist: "Plain Artist",
        album: null,
        albumArtist: null,
        trackNumber: null,
        year: null,
        genres: [],
      },
    });

    let metadataReads = 0;
    const indexer = createLibraryIndexer({
      store: db,
      artworkCacheDir,
      readMetadata: async (filePath, context) => {
        metadataReads += 1;
        return readAudioMetadata(filePath, context);
      },
    });

    // First scan backfills the covered track and preserves user metadata/preference/tags.
    const backfillRun = await indexer.scanRoot(root.id);
    expect(backfillRun.status).toBe("completed");
    expect(backfillRun.addedCount).toBe(0);
    expect(backfillRun.updatedCount).toBe(1);
    expect(backfillRun.errorCount).toBe(0);
    expect(metadataReads).toBe(2);

    const backfilledTrack = db.tracks.getByLibraryRootAndPath(root.id, "legacy-covered.mp3");
    expect(backfilledTrack?.artworkHash).toBe(expectedHash);
    expect(backfilledTrack?.metadata.title).toBe("User Edited Title");
    expect(backfilledTrack?.metadata.artist).toBe("User Edited Artist");
    expect(backfilledTrack?.preference).toBe("liked");
    expect(backfilledTrack?.tags).toEqual(["late-night"]);
    expect(backfilledTrack?.playCount).toBe(7);

    const plainTrack = db.tracks.getByLibraryRootAndPath(root.id, "legacy-plain.mp3");
    expect(plainTrack?.artworkHash).toBeNull();
    expect(await sha256File(coveredPath)).toBe(coveredFileHashBefore);

    // Subsequent scan must skip both unchanged tracks with 0 metadata reads.
    metadataReads = 0;
    const subsequentRun = await indexer.scanRoot(root.id);
    expect(subsequentRun.status).toBe("completed");
    expect(subsequentRun.addedCount).toBe(0);
    expect(subsequentRun.updatedCount).toBe(0);
    expect(metadataReads).toBe(0);
  });

  it("rejects traversal hashes and symlink escapes in openArtwork", async () => {
    const artworkCacheDir = path.join(tempRootDir, "artwork-sec-cache");
    const outsideDir = path.join(tempRootDir, "outside-secrets");
    await mkdir(artworkCacheDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const secretFile = path.join(outsideDir, "secret.jpg");
    await writeFile(secretFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const indexer = createLibraryIndexer({
      store: db,
      artworkCacheDir,
    });

    await expect(
      indexer.openArtwork({ hash: "../outside-secrets/secret", mimeType: "image/jpeg" }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof LibraryIndexerError && err.code === "VALIDATION_ERROR",
    );

    const validHash = "c".repeat(64);
    let symlinkCreated = false;
    try {
      await symlink(secretFile, path.join(artworkCacheDir, `${validHash}.jpg`));
      symlinkCreated = true;
    } catch {
      // Skip symlink assertion if OS lacks symlink privilege.
    }

    if (symlinkCreated) {
      await expect(
        indexer.openArtwork({ hash: validHash, mimeType: "image/jpeg" }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof LibraryIndexerError && err.code === "PATH_TRAVERSAL",
      );
    }
  });

  it("extracts TRACKNUMBER and DISCNUMBER (including '03/12' and '2/2') from .opus / Vorbis comments and backfills unchanged tracks", async () => {
    expect(parseTrackNumberValue(3)).toBe(3);
    expect(parseTrackNumberValue("3")).toBe(3);
    expect(parseTrackNumberValue("03/12")).toBe(3);
    expect(parseTrackNumberValue(" 07 / 14 ")).toBe(7);
    expect(parseTrackNumberValue("4 of 10")).toBe(4);
    expect(parseTrackNumberValue({ no: 5 })).toBe(5);
    expect(parseTrackNumberValue("0")).toBeNull();
    expect(parseTrackNumberValue("0/12")).toBeNull();
    expect(parseTrackNumberValue("abc")).toBeNull();
    expect(parseTrackNumberValue(10000)).toBeNull();

    expect(parseDiscNumberValue(2)).toBe(2);
    expect(parseDiscNumberValue("2/2")).toBe(2);
    expect(parseDiscNumberValue({ no: 3 })).toBe(3);
    expect(parseDiscNumberValue("0")).toBeNull();
    expect(parseDiscNumberValue(1000)).toBeNull();

    expect(
      extractTrackNumberFromTags({
        common: {},
        native: {
          vorbis: [
            { id: "TITLE", value: "Track Three" },
            { id: "TRACKNUMBER", value: "03/12" },
          ],
        },
      }),
    ).toBe(3);

    expect(
      extractDiscNumberFromTags({
        common: {},
        native: {
          vorbis: [
            { id: "TITLE", value: "Disc Two Track" },
            { id: "DISCNUMBER", value: "2/2" },
          ],
        },
      }),
    ).toBe(2);

    const root = db.libraryRoots.create({
      name: "Opus Root",
      path: watchedDir,
      kind: "watched",
    });

    const opusTrack3Path = path.join(watchedDir, "track-03.opus");
    const opusTrack10Path = path.join(watchedDir, "track-10.opus");
    await writeFile(
      opusTrack3Path,
      createOpusFixture({
        serialNumber: 0x11111111,
        comments: [
          "TITLE=Hells Bells",
          "ARTIST=AC/DC",
          "ALBUM=Back In Black",
          "DISCNUMBER=2/2",
          "TRACKNUMBER=03/12",
          "DATE=1980",
          "GENRE=Hard Rock",
        ],
      }),
    );
    await writeFile(
      opusTrack10Path,
      createOpusFixture({
        serialNumber: 0x22222222,
        comments: [
          "TITLE=Rock and Roll Ain't Noise Pollution",
          "ARTIST=AC/DC",
          "ALBUM=Back In Black",
          "TRACKNUMBER=10",
        ],
      }),
    );

    const indexer = createLibraryIndexer({ store: db });
    const firstScan = await indexer.scanRoot(root.id);
    expect(firstScan.status).toBe("completed");
    expect(firstScan.addedCount).toBe(2);
    expect(firstScan.errorCount).toBe(0);

    const track3 = db.tracks.getByLibraryRootAndPath(root.id, "track-03.opus");
    const track10 = db.tracks.getByLibraryRootAndPath(root.id, "track-10.opus");
    expect(track3?.metadata.trackNumber).toBe(3);
    expect(track3?.metadata.discNumber).toBe(2);
    expect(track10?.metadata.trackNumber).toBe(10);
    expect(track10?.metadata.discNumber).toBeNull();

    // Simulate a legacy row where trackNumber and discNumber were previously null and verify
    // one-time backfill restores both without mutating the file or clobbering existing values.
    expect(track3).not.toBeNull();
    if (track3) {
      db.tracks.updateMetadata(track3.id, { trackNumber: null, discNumber: null });
    }
    db.settings.set(`track_disc_number_backfill_v2:${root.id}`, "0");

    const backfillScan = await indexer.scanRoot(root.id);
    expect(backfillScan.status).toBe("completed");
    expect(backfillScan.updatedCount).toBe(1);
    const backfilledTrack3 = db.tracks.getByLibraryRootAndPath(root.id, "track-03.opus");
    expect(backfilledTrack3?.metadata.trackNumber).toBe(3);
    expect(backfilledTrack3?.metadata.discNumber).toBe(2);
    expect(db.tracks.getByLibraryRootAndPath(root.id, "track-10.opus")?.metadata.trackNumber).toBe(
      10,
    );
  });
});
