import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import type { LibraryRoot } from "@hum/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MediaStreamerError,
  type StreamTrackDescriptor,
  createMediaStreamer,
  resolveStreamProfile,
} from "./index.js";

const IOS_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const IPAD_WEBKIT_UA =
  "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1";
const MACOS_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * Generates a minimal, spec-valid 16-bit PCM WAV buffer with a real sine wave so FFmpeg
 * encodes genuine audio frames quickly.
 */
function createToneWavFixture(options?: {
  readonly frequencyHz?: number;
  readonly durationMs?: number;
  readonly sampleRate?: number;
}): Buffer {
  const sampleRate = options?.sampleRate ?? 22050;
  const durationMs = options?.durationMs ?? 300;
  const frequencyHz = options?.frequencyHz ?? 440;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const dataByteLength = numSamples * numChannels * bytesPerSample;

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataByteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  header.writeUInt16LE(numChannels * bytesPerSample, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataByteLength, 40);

  const pcm = Buffer.alloc(dataByteLength);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * 12000);
    pcm.writeInt16LE(sample, i * 2);
  }

  return Buffer.concat([header, pcm]);
}

async function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function sha256Buffer(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function makeTrackDescriptor(
  rootId: string,
  relativePath: string,
  contentBytes: Uint8Array,
  overrides?: Partial<StreamTrackDescriptor>,
): StreamTrackDescriptor {
  return {
    id: overrides?.id ?? `track-${relativePath}`,
    libraryRootId: overrides?.libraryRootId ?? rootId,
    relativePath,
    contentHash: overrides?.contentHash ?? `sha256:${sha256Buffer(contentBytes)}`,
    codec: overrides?.codec ?? "PCM",
    bitrateKbps: overrides?.bitrateKbps !== undefined ? overrides.bitrateKbps : 352,
    sizeBytes: overrides?.sizeBytes ?? contentBytes.byteLength,
    mtimeMs: overrides?.mtimeMs ?? 1_700_000_000_000,
  };
}

describe("@hum/media-streamer", () => {
  let tempRootDir: string;
  let musicDir: string;
  let siblingPrefixDir: string;
  let outsideDir: string;
  let cacheDir: string;
  let musicRoot: LibraryRoot;

  beforeEach(async () => {
    tempRootDir = await mkdtemp(path.join(os.tmpdir(), "hum-media-streamer-"));
    musicDir = path.join(tempRootDir, "music");
    siblingPrefixDir = path.join(tempRootDir, "music-secret");
    outsideDir = path.join(tempRootDir, "outside-secret");
    cacheDir = path.join(tempRootDir, "transcode-cache");

    await mkdir(musicDir, { recursive: true });
    await mkdir(siblingPrefixDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    musicRoot = {
      id: "root-music",
      name: "Primary Music",
      path: musicDir,
      kind: "watched",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
  });

  afterEach(async () => {
    await rm(tempRootDir, { recursive: true, force: true });
  });

  describe("resolveStreamProfile negotiation", () => {
    it("negotiates direct vs transcoded profiles accurately for iOS Safari vs Desktop Chrome", () => {
      const oggTrack = { relativePath: "ambient/night.ogg", codec: "Vorbis I", bitrateKbps: 192 };
      const opusTrack = { relativePath: "sets/club.opus", codec: "Opus", bitrateKbps: 128 };
      const mp3Track = { relativePath: "pop/hit.mp3", codec: "MPEG 1 Layer 3", bitrateKbps: 192 };
      const m4aTrack = { relativePath: "pop/clean.m4a", codec: "AAC", bitrateKbps: 256 };
      const alacTrack = { relativePath: "lossless/master.m4a", codec: "ALAC", bitrateKbps: 950 };
      const flacTrack = { relativePath: "lossless/studio.flac", codec: "FLAC", bitrateKbps: 1024 };
      const wmaTrack = { relativePath: "legacy/old.wma", codec: "WMA", bitrateKbps: 128 };

      // iOS Safari (and iPad WebKit) must transcode OGG/Vorbis, Opus, and WMA to AAC (audio/mp4).
      const iosOgg = resolveStreamProfile(oggTrack, { userAgent: IOS_SAFARI_UA });
      expect(iosOgg.profile).toBe("transcoded");
      expect(iosOgg.contentType).toBe("audio/mp4");
      expect(iosOgg.transcodeFormat).toBe("aac");
      expect(iosOgg.reason).toBe("unsupported_client_codec");

      const ipadOpus = resolveStreamProfile(opusTrack, { userAgent: IPAD_WEBKIT_UA });
      expect(ipadOpus.profile).toBe("transcoded");
      expect(ipadOpus.contentType).toBe("audio/mp4");
      expect(ipadOpus.reason).toBe("unsupported_client_codec");

      const macSafariOgg = resolveStreamProfile(oggTrack, { userAgent: MACOS_SAFARI_UA });
      expect(macSafariOgg.profile).toBe("transcoded");
      expect(macSafariOgg.reason).toBe("unsupported_client_codec");

      // iOS Safari streams MP3 and AAC/M4A directly when no bitrate cap is requested.
      const iosMp3 = resolveStreamProfile(mp3Track, { userAgent: IOS_SAFARI_UA });
      expect(iosMp3.profile).toBe("direct");
      expect(iosMp3.contentType).toBe("audio/mpeg");
      expect(iosMp3.reason).toBe("client_supports_codec");

      const iosM4a = resolveStreamProfile(m4aTrack, { userAgent: IOS_SAFARI_UA });
      expect(iosM4a.profile).toBe("direct");
      expect(iosM4a.contentType).toBe("audio/mp4");

      const iosAlac = resolveStreamProfile(alacTrack, { userAgent: IOS_SAFARI_UA });
      expect(iosAlac.profile).toBe("direct");
      expect(iosAlac.contentType).toBe("audio/mp4");

      // Desktop Chrome plays OGG, Opus, and FLAC directly, but transcodes ALAC and WMA.
      const chromeOgg = resolveStreamProfile(oggTrack, { userAgent: DESKTOP_CHROME_UA });
      expect(chromeOgg.profile).toBe("direct");
      expect(chromeOgg.contentType).toBe("audio/ogg");

      const chromeOpus = resolveStreamProfile(opusTrack, { userAgent: DESKTOP_CHROME_UA });
      expect(chromeOpus.profile).toBe("direct");
      expect(chromeOpus.contentType).toBe("audio/opus");

      const chromeFlac = resolveStreamProfile(flacTrack, { userAgent: DESKTOP_CHROME_UA });
      expect(chromeFlac.profile).toBe("direct");
      expect(chromeFlac.contentType).toBe("audio/flac");

      const chromeAlac = resolveStreamProfile(alacTrack, { userAgent: DESKTOP_CHROME_UA });
      expect(chromeAlac.profile).toBe("transcoded");
      expect(chromeAlac.reason).toBe("unsupported_client_codec");

      const chromeWma = resolveStreamProfile(wmaTrack, { userAgent: DESKTOP_CHROME_UA });
      expect(chromeWma.profile).toBe("transcoded");
      expect(chromeWma.reason).toBe("unsupported_client_codec");
    });

    it("enforces maxBitrateKbps caps, preferredTranscodeFormat, Accept negotiation, and validation", () => {
      const flacTrack = { relativePath: "lossless/set.flac", codec: "FLAC", bitrateKbps: 1000 };
      const highMp3 = { relativePath: "mix/high.mp3", codec: "mp3", bitrateKbps: 320 };
      const lowMp3 = { relativePath: "mix/low.mp3", codec: "mp3", bitrateKbps: 128 };
      const unknownBitrateMp3 = { relativePath: "mix/vbr.mp3", codec: "mp3", bitrateKbps: null };

      const cappedFlac = resolveStreamProfile(flacTrack, {
        userAgent: IOS_SAFARI_UA,
        maxBitrateKbps: 192,
      });
      expect(cappedFlac.profile).toBe("transcoded");
      expect(cappedFlac.reason).toBe("bitrate_cap_exceeded");
      expect(cappedFlac.targetBitrateKbps).toBe(192);
      expect(cappedFlac.contentType).toBe("audio/mp4");

      const cappedHighMp3 = resolveStreamProfile(highMp3, {
        userAgent: DESKTOP_CHROME_UA,
        maxBitrateKbps: 128,
        preferredTranscodeFormat: "mp3",
      });
      expect(cappedHighMp3.profile).toBe("transcoded");
      expect(cappedHighMp3.transcodeFormat).toBe("mp3");
      expect(cappedHighMp3.contentType).toBe("audio/mpeg");
      expect(cappedHighMp3.targetBitrateKbps).toBe(128);

      const underCapMp3 = resolveStreamProfile(lowMp3, {
        userAgent: DESKTOP_CHROME_UA,
        maxBitrateKbps: 192,
      });
      expect(underCapMp3.profile).toBe("direct");
      expect(underCapMp3.reason).toBe("client_supports_codec");

      const unknownBitrateCapped = resolveStreamProfile(unknownBitrateMp3, {
        userAgent: DESKTOP_CHROME_UA,
        maxBitrateKbps: 160,
      });
      expect(unknownBitrateCapped.profile).toBe("transcoded");
      expect(unknownBitrateCapped.reason).toBe("bitrate_cap_exceeded");

      const acceptMp3Only = resolveStreamProfile(
        { relativePath: "ambient/night.ogg", codec: "vorbis", bitrateKbps: 192 },
        { userAgent: DESKTOP_CHROME_UA, accept: "audio/mpeg" },
      );
      expect(acceptMp3Only.profile).toBe("transcoded");
      expect(acceptMp3Only.transcodeFormat).toBe("mp3");
      expect(acceptMp3Only.contentType).toBe("audio/mpeg");

      const forcedTranscode = resolveStreamProfile(lowMp3, {
        userAgent: DESKTOP_CHROME_UA,
        requestedProfile: "transcoded",
      });
      expect(forcedTranscode.profile).toBe("transcoded");
      expect(forcedTranscode.reason).toBe("explicit_transcode_request");

      const forcedDirect = resolveStreamProfile(
        { relativePath: "ambient/night.ogg", codec: "vorbis", bitrateKbps: 192 },
        { userAgent: IOS_SAFARI_UA, requestedProfile: "direct" },
      );
      expect(forcedDirect.profile).toBe("direct");
      expect(forcedDirect.reason).toBe("explicit_direct_request");

      for (const badBitrate of [0, -128, 16, 1024, 128.5, Number.NaN]) {
        expect(() => resolveStreamProfile(highMp3, { maxBitrateKbps: badBitrate })).toThrowError(
          MediaStreamerError,
        );
      }
    });
  });

  describe("HTTP Range byte-slicing (direct streaming)", () => {
    it("serves 200 full streams, 206 byte ranges (bounded, open-ended, suffix, clamped), and 416 for invalid ranges", async () => {
      const wavBytes = createToneWavFixture({ durationMs: 250 });
      const totalSize = wavBytes.byteLength;
      expect(totalSize).toBeGreaterThan(2048);

      const relPath = "albums/range-demo.wav";
      const filePath = path.join(musicDir, "albums", "range-demo.wav");
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, wavBytes);

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });
      const track = makeTrackDescriptor(musicRoot.id, relPath, wavBytes);

      // Full stream (200)
      const fullResult = await streamer.openStream({
        track,
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(fullResult.status).toBe(200);
      if (fullResult.status !== 200) {
        throw new Error("Expected 200 result");
      }
      expect(fullResult.resolved.profile).toBe("direct");
      expect(fullResult.headers["Content-Type"]).toBe("audio/wav");
      expect(fullResult.headers["Accept-Ranges"]).toBe("bytes");
      expect(fullResult.headers["Content-Length"]).toBe(String(totalSize));
      expect(fullResult.byteRange).toBeNull();
      const fullBody = await readStreamToBuffer(fullResult.stream);
      expect(fullBody.equals(wavBytes)).toBe(true);

      // Explicit bounded range: bytes=0-1023
      const firstChunk = await streamer.openStream({
        track,
        rangeHeader: "bytes=0-1023",
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(firstChunk.status).toBe(206);
      if (firstChunk.status !== 206) {
        throw new Error("Expected 206 result");
      }
      expect(firstChunk.headers["Accept-Ranges"]).toBe("bytes");
      expect(firstChunk.headers["Content-Length"]).toBe("1024");
      expect(firstChunk.headers["Content-Range"]).toBe(`bytes 0-1023/${totalSize}`);
      expect(firstChunk.byteRange).toEqual({ start: 0, end: 1023, totalSize });
      expect((await readStreamToBuffer(firstChunk.stream)).equals(wavBytes.subarray(0, 1024))).toBe(
        true,
      );

      // Open-ended range: bytes=1024-
      const openEnded = await streamer.openStream({
        track,
        rangeHeader: "bytes=1024-",
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(openEnded.status).toBe(206);
      if (openEnded.status !== 206) {
        throw new Error("Expected 206 result");
      }
      expect(openEnded.headers["Content-Range"]).toBe(`bytes 1024-${totalSize - 1}/${totalSize}`);
      expect(openEnded.headers["Content-Length"]).toBe(String(totalSize - 1024));
      expect((await readStreamToBuffer(openEnded.stream)).equals(wavBytes.subarray(1024))).toBe(
        true,
      );

      // Suffix range: bytes=-256
      const suffixRange = await streamer.openStream({
        track,
        rangeHeader: "bytes=-256",
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(suffixRange.status).toBe(206);
      if (suffixRange.status !== 206) {
        throw new Error("Expected 206 result");
      }
      expect(suffixRange.headers["Content-Range"]).toBe(
        `bytes ${totalSize - 256}-${totalSize - 1}/${totalSize}`,
      );
      expect(
        (await readStreamToBuffer(suffixRange.stream)).equals(wavBytes.subarray(totalSize - 256)),
      ).toBe(true);

      // End past EOF clamps to totalSize - 1
      const clampedRange = await streamer.openStream({
        track,
        rangeHeader: `bytes=${totalSize - 100}-99999999`,
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(clampedRange.status).toBe(206);
      if (clampedRange.status !== 206) {
        throw new Error("Expected 206 result");
      }
      expect(clampedRange.headers["Content-Range"]).toBe(
        `bytes ${totalSize - 100}-${totalSize - 1}/${totalSize}`,
      );
      expect(
        (await readStreamToBuffer(clampedRange.stream)).equals(wavBytes.subarray(totalSize - 100)),
      ).toBe(true);

      // Invalid / unsatisfiable ranges -> 416 Range Not Satisfiable
      const invalidRanges = [
        `bytes=${totalSize}-`,
        `bytes=${totalSize + 100}-${totalSize + 200}`,
        "bytes=500-100",
        "bytes=-0",
        "bytes=-",
        "bytes=abc-def",
        "items=0-10",
        "bytes=0-10, 20-30",
      ];
      for (const badRange of invalidRanges) {
        const res = await streamer.openStream({
          track,
          rangeHeader: badRange,
          userAgent: DESKTOP_CHROME_UA,
        });
        expect(res.status, `Expected 416 for "${badRange}"`).toBe(416);
        if (res.status !== 416) {
          throw new Error(`Expected 416 for "${badRange}"`);
        }
        expect(res.stream).toBeNull();
        expect(res.contentLength).toBe(0);
        expect(res.headers["Accept-Ranges"]).toBe("bytes");
        expect(res.headers["Content-Range"]).toBe(`bytes */${totalSize}`);
        expect(res.headers["Content-Length"]).toBe("0");
      }
    });
  });

  describe("canonicalized path containment & symlink-escape rejection", () => {
    it("rejects traversal paths, sibling-prefix escapes, reserved Windows names, and symlink/junction escapes", async () => {
      const secretBytes = createToneWavFixture({ durationMs: 100 });
      await writeFile(path.join(outsideDir, "secret.wav"), secretBytes);
      await writeFile(path.join(siblingPrefixDir, "sibling-secret.wav"), secretBytes);
      await mkdir(path.join(musicDir, "sub-folder"), { recursive: true });

      const linkType = process.platform === "win32" ? "junction" : "dir";
      await symlink(outsideDir, path.join(musicDir, "linked-outside"), linkType);

      const streamer = createMediaStreamer({
        libraryRoots: (id) => (id === musicRoot.id ? musicRoot : null),
        cacheDir,
      });

      const traversalPaths = [
        "../outside-secret/secret.wav",
        "sub-folder/../../outside-secret/secret.wav",
        "..\\outside-secret\\secret.wav",
        "../music-secret/sibling-secret.wav",
        "/etc/passwd",
        "C:\\Windows\\win.ini",
        "\\\\server\\share\\track.wav",
        "clean.wav\0.mp3",
        "CON.wav",
        "NUL.mix.mp3",
        "nested/AUX.flac",
        "COM1.ogg",
        "linked-outside/secret.wav",
        // Non-existent target behind escaping symlink must still fail as PATH_TRAVERSAL (no oracle).
        "linked-outside/does-not-exist.wav",
        ...(process.platform === "win32" ? ["track.wav:Zone.Identifier"] : []),
      ];

      for (const maliciousPath of traversalPaths) {
        const track = makeTrackDescriptor(musicRoot.id, maliciousPath, secretBytes);
        await expect(
          streamer.openStream({ track, userAgent: DESKTOP_CHROME_UA }),
          `Expected PATH_TRAVERSAL for "${maliciousPath}"`,
        ).rejects.toSatisfy(
          (err: unknown) => err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL",
        );
      }

      // Unregistered LibraryRoot -> ROOT_NOT_FOUND
      await expect(
        streamer.openStream({
          track: makeTrackDescriptor("unknown-root", "track.wav", secretBytes),
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "ROOT_NOT_FOUND",
      );

      // Missing file inside registered LibraryRoot -> TRACK_FILE_NOT_FOUND
      await expect(
        streamer.openStream({
          track: makeTrackDescriptor(musicRoot.id, "missing-track.wav", secretBytes),
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "TRACK_FILE_NOT_FOUND",
      );

      // Directory target instead of a regular file -> VALIDATION_ERROR
      await expect(
        streamer.openStream({
          track: makeTrackDescriptor(musicRoot.id, "sub-folder", secretBytes),
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "VALIDATION_ERROR",
      );
    });
  });

  describe("real FFmpeg transcoding and bounded local transcode cache", () => {
    it("transcodes a generated WAV fixture with shell metacharacters safely to AAC and MP3, serves cached Range requests, and never modifies source files", async () => {
      const wavBytes = createToneWavFixture({ frequencyHz: 440, durationMs: 400 });
      const originalHash = sha256Buffer(wavBytes);
      // Shell metacharacters verify `spawn("ffmpeg", [...args], { shell: false })` safety.
      const trickyName = "live; $(echo pwn) & 'cut' (demo).wav";
      const sourcePath = path.join(musicDir, trickyName);
      await writeFile(sourcePath, wavBytes);

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });

      const track = makeTrackDescriptor(musicRoot.id, trickyName, wavBytes);

      // 1. Transcode to AAC (audio/mp4) via iOS Safari bitrate cap.
      const aacFirst = await streamer.openStream({
        track,
        userAgent: IOS_SAFARI_UA,
        maxBitrateKbps: 128,
      });
      expect(aacFirst.status).toBe(200);
      expect(aacFirst.resolved.profile).toBe("transcoded");
      expect(aacFirst.resolved.transcodeFormat).toBe("aac");
      expect(aacFirst.resolved.contentType).toBe("audio/mp4");
      expect(aacFirst.cacheHit).toBe(false);
      expect(aacFirst.headers["Accept-Ranges"]).toBe("bytes");
      if (aacFirst.status !== 200) {
        throw new Error("Expected 200 AAC transcode");
      }
      const aacBytes = await readStreamToBuffer(aacFirst.stream);
      expect(aacBytes.byteLength).toBe(aacFirst.totalSizeBytes);
      expect(aacBytes.byteLength).toBeGreaterThan(500);
      // MP4/M4A container starts with an ISO BMFF `ftyp` box at bytes 4..7.
      expect(aacBytes.subarray(4, 8).toString("ascii")).toBe("ftyp");

      // 2. Second request hits local transcode cache and supports 206 Partial Content byte slicing.
      const aacRange = await streamer.openStream({
        track,
        userAgent: IOS_SAFARI_UA,
        maxBitrateKbps: 128,
        rangeHeader: "bytes=0-255",
      });
      expect(aacRange.status).toBe(206);
      if (aacRange.status !== 206) {
        throw new Error("Expected 206 cached AAC range");
      }
      expect(aacRange.cacheHit).toBe(true);
      expect(aacRange.headers["Content-Range"]).toBe(`bytes 0-255/${aacBytes.byteLength}`);
      expect(aacRange.headers["Content-Length"]).toBe("256");
      const slicedAac = await readStreamToBuffer(aacRange.stream);
      expect(slicedAac.equals(aacBytes.subarray(0, 256))).toBe(true);

      // 3. Transcode to MP3 (audio/mpeg) via preferredTranscodeFormat.
      const mp3Stream = await streamer.openStream({
        track,
        userAgent: DESKTOP_CHROME_UA,
        requestedProfile: "transcoded",
        preferredTranscodeFormat: "mp3",
        maxBitrateKbps: 128,
      });
      expect(mp3Stream.status).toBe(200);
      expect(mp3Stream.resolved.profile).toBe("transcoded");
      expect(mp3Stream.resolved.transcodeFormat).toBe("mp3");
      expect(mp3Stream.resolved.contentType).toBe("audio/mpeg");
      expect(mp3Stream.cacheHit).toBe(false);
      if (mp3Stream.status !== 200) {
        throw new Error("Expected 200 MP3 transcode");
      }
      const mp3Bytes = await readStreamToBuffer(mp3Stream.stream);
      expect(mp3Bytes.byteLength).toBeGreaterThan(500);
      const startsWithId3 = mp3Bytes.subarray(0, 3).toString("ascii") === "ID3";
      const startsWithMpegSync = mp3Bytes[0] === 0xff && ((mp3Bytes[1] ?? 0) & 0xe0) === 0xe0;
      expect(startsWithId3 || startsWithMpegSync).toBe(true);

      // 4. Verify non-destructive invariant: original WAV file on disk is bit-for-bit untouched.
      const afterBytes = await readFile(sourcePath);
      expect(sha256Buffer(afterBytes)).toBe(originalHash);
    });

    it("auto-transcodes a real OGG Vorbis fixture for iOS Safari while serving direct for Desktop Chrome", async () => {
      const seedWavPath = path.join(tempRootDir, "seed.wav");
      const oggRelPath = "ambient/night-drive.ogg";
      const oggAbsPath = path.join(musicDir, "ambient", "night-drive.ogg");
      await mkdir(path.dirname(oggAbsPath), { recursive: true });
      await writeFile(seedWavPath, createToneWavFixture({ frequencyHz: 520, durationMs: 350 }));

      const gen = spawnSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          seedWavPath,
          "-c:a",
          "libvorbis",
          "-q:a",
          "2",
          oggAbsPath,
        ],
        { shell: false, windowsHide: true },
      );
      expect(gen.status).toBe(0);

      const oggBytes = await readFile(oggAbsPath);
      expect(oggBytes.subarray(0, 4).toString("ascii")).toBe("OggS");

      const oggTrack = makeTrackDescriptor(musicRoot.id, oggRelPath, oggBytes, {
        codec: "Vorbis I",
        bitrateKbps: 112,
      });

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });

      // Desktop Chrome gets direct OGG byte stream without transcoding.
      const desktopRes = await streamer.openStream({
        track: oggTrack,
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(desktopRes.status).toBe(200);
      expect(desktopRes.resolved.profile).toBe("direct");
      if (desktopRes.status !== 200) {
        throw new Error("Expected 200 direct OGG stream");
      }
      expect(desktopRes.headers["Content-Type"]).toBe("audio/ogg");
      const desktopBody = await readStreamToBuffer(desktopRes.stream);
      expect(desktopBody.equals(oggBytes)).toBe(true);

      // iOS Safari auto-negotiates transcoded AAC (audio/mp4) with Range support.
      const iosRes = await streamer.openStream({
        track: oggTrack,
        userAgent: IOS_SAFARI_UA,
      });
      expect(iosRes.status).toBe(200);
      expect(iosRes.resolved.profile).toBe("transcoded");
      expect(iosRes.resolved.reason).toBe("unsupported_client_codec");
      if (iosRes.status !== 200) {
        throw new Error("Expected 200 transcoded AAC stream for iOS Safari");
      }
      expect(iosRes.headers["Content-Type"]).toBe("audio/mp4");
      const iosBody = await readStreamToBuffer(iosRes.stream);
      expect(iosBody.subarray(4, 8).toString("ascii")).toBe("ftyp");
      expect(sha256Buffer(await readFile(oggAbsPath))).toBe(sha256Buffer(oggBytes));
    });

    it("deduplicates concurrent transcodes and evicts oldest cache entries to stay within maxCacheBytes", async () => {
      const wav1 = createToneWavFixture({ frequencyHz: 330, durationMs: 350 });
      const wav2 = createToneWavFixture({ frequencyHz: 440, durationMs: 350 });
      const wav3 = createToneWavFixture({ frequencyHz: 550, durationMs: 350 });

      await writeFile(path.join(musicDir, "t1.wav"), wav1);
      await writeFile(path.join(musicDir, "t2.wav"), wav2);
      await writeFile(path.join(musicDir, "t3.wav"), wav3);

      const track1 = makeTrackDescriptor(musicRoot.id, "t1.wav", wav1, { id: "t1" });
      const track2 = makeTrackDescriptor(musicRoot.id, "t2.wav", wav2, { id: "t2" });
      const track3 = makeTrackDescriptor(musicRoot.id, "t3.wav", wav3, { id: "t3" });

      // Measure one transcoded artifact size first so we can configure a tight maxCacheBytes bound.
      const probeStreamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });
      const [concurrentA, concurrentB] = await Promise.all([
        probeStreamer.openStream({
          track: track1,
          requestedProfile: "transcoded",
          maxBitrateKbps: 128,
        }),
        probeStreamer.openStream({
          track: track1,
          requestedProfile: "transcoded",
          maxBitrateKbps: 128,
        }),
      ]);
      expect(concurrentA.status).toBe(200);
      expect(concurrentB.status).toBe(200);
      if (concurrentA.status !== 200 || concurrentB.status !== 200) {
        throw new Error("Expected 200 concurrent transcode results");
      }
      const bytesA = await readStreamToBuffer(concurrentA.stream);
      const bytesB = await readStreamToBuffer(concurrentB.stream);
      expect(bytesA.equals(bytesB)).toBe(true);

      const singleArtifactBytes = bytesA.byteLength;
      // Set budget to fit ~1.5 artifacts so adding track2 and track3 forces LRU eviction.
      const boundedCacheDir = path.join(tempRootDir, "bounded-cache");
      const maxCacheBytes = Math.floor(singleArtifactBytes * 1.5);
      const boundedStreamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir: boundedCacheDir,
        maxCacheBytes,
      });

      const r1 = await boundedStreamer.openStream({
        track: track1,
        requestedProfile: "transcoded",
        maxBitrateKbps: 128,
      });
      if (r1.status === 200) {
        await readStreamToBuffer(r1.stream);
      }

      const r2 = await boundedStreamer.openStream({
        track: track2,
        requestedProfile: "transcoded",
        maxBitrateKbps: 128,
      });
      if (r2.status === 200) {
        await readStreamToBuffer(r2.stream);
      }

      const r3 = await boundedStreamer.openStream({
        track: track3,
        requestedProfile: "transcoded",
        maxBitrateKbps: 128,
      });
      if (r3.status === 200) {
        await readStreamToBuffer(r3.stream);
      }

      const cachedFiles = await readdir(boundedCacheDir);
      let totalCachedBytes = 0;
      for (const name of cachedFiles) {
        const info = await stat(path.join(boundedCacheDir, name));
        totalCachedBytes += info.size;
      }

      // Only the most recent artifact should remain to satisfy maxCacheBytes.
      expect(cachedFiles).toHaveLength(1);
      expect(totalCachedBytes).toBeLessThanOrEqual(maxCacheBytes);

      // track3 should still be a cache hit, while track1 was evicted (cache miss).
      const r3Again = await boundedStreamer.openStream({
        track: track3,
        requestedProfile: "transcoded",
        maxBitrateKbps: 128,
      });
      expect(r3Again.cacheHit).toBe(true);
      if (r3Again.status === 200) {
        await readStreamToBuffer(r3Again.stream);
      }
    });

    it("rejects corrupt audio transcodes cleanly with TRANSCODE_FAILED and cleans up temp files", async () => {
      const corruptBytes = Buffer.from("not-valid-audio-data-at-all");
      await writeFile(path.join(musicDir, "corrupt.ogg"), corruptBytes);

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });

      const corruptTrack = makeTrackDescriptor(musicRoot.id, "corrupt.ogg", corruptBytes, {
        codec: "vorbis",
      });

      await expect(
        streamer.openStream({
          track: corruptTrack,
          userAgent: IOS_SAFARI_UA,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "TRANSCODE_FAILED",
      );

      // Ensure no temp or partial files were left behind in cacheDir.
      const remaining = await readdir(cacheDir);
      expect(remaining).toEqual([]);
    });

    it("blocks spoofed ffconcat and HLS playlist polyglots via FFmpeg protocol/format whitelists", async () => {
      const realWav = createToneWavFixture({ frequencyHz: 440, durationMs: 250 });
      await writeFile(path.join(musicDir, "victim.wav"), realWav);

      const ffconcatPayload = Buffer.from("ffconcat version 1.0\nfile 'victim.wav'\n", "utf8");
      const hlsPayload = Buffer.from(
        "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:1.0,\nvictim.wav\n#EXT-X-ENDLIST\n",
        "utf8",
      );

      await writeFile(path.join(musicDir, "spoofed-concat.ogg"), ffconcatPayload);
      await writeFile(path.join(musicDir, "spoofed-hls.ogg"), hlsPayload);

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });

      for (const [name, payload] of [
        ["spoofed-concat.ogg", ffconcatPayload],
        ["spoofed-hls.ogg", hlsPayload],
      ] as const) {
        const track = makeTrackDescriptor(musicRoot.id, name, payload, { codec: "Vorbis I" });
        await expect(
          streamer.openStream({
            track,
            userAgent: IOS_SAFARI_UA,
          }),
          `Expected FFmpeg demuxer whitelist to reject "${name}"`,
        ).rejects.toSatisfy(
          (err: unknown) => err instanceof MediaStreamerError && err.code === "TRANSCODE_FAILED",
        );
      }

      expect(await readdir(cacheDir)).toEqual([]);
    });

    it("sweeps crash-orphaned stale .tmp cache files while preserving active fresh .tmp files", async () => {
      const wavBytes = createToneWavFixture({ frequencyHz: 440, durationMs: 250 });
      await writeFile(path.join(musicDir, "clean.wav"), wavBytes);
      await mkdir(cacheDir, { recursive: true });

      const staleTmpName = `.${"a".repeat(64)}.${"1".repeat(12)}.tmp.m4a`;
      const freshTmpName = `.${"b".repeat(64)}.${"2".repeat(12)}.tmp.m4a`;
      const staleTmpPath = path.join(cacheDir, staleTmpName);
      const freshTmpPath = path.join(cacheDir, freshTmpName);

      await writeFile(staleTmpPath, Buffer.alloc(1024, 0x11));
      await writeFile(freshTmpPath, Buffer.alloc(1024, 0x22));
      const expiredTime = new Date(Date.now() - 60_000);
      await utimes(staleTmpPath, expiredTime, expiredTime);

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
        transcodeTimeoutMs: 10_000,
      });

      const res = await streamer.openStream({
        track: makeTrackDescriptor(musicRoot.id, "clean.wav", wavBytes),
        requestedProfile: "transcoded",
        maxBitrateKbps: 128,
      });
      expect(res.status).toBe(200);
      if (res.status === 200) {
        await readStreamToBuffer(res.stream);
      }

      const remaining = await readdir(cacheDir);
      expect(remaining).not.toContain(staleTmpName);
      expect(remaining).toContain(freshTmpName);
    });
  });
});
