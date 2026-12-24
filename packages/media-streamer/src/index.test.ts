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
import { deflateSync } from "node:zlib";
import type { LibraryRoot } from "@hum/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COMPACT_QUALITY_TRANSCODE_BITRATE_KBPS,
  DEFAULT_MAX_TRANSCODE_CACHE_BYTES,
  FFMPEG_ALLOWED_IMAGE_INPUT_FORMATS,
  FFMPEG_ALLOWED_INPUT_FORMATS,
  HIGH_QUALITY_TRANSCODE_BITRATE_KBPS,
  LOSSY_TRANSCODE_FLOOR_BITRATE_KBPS,
  MediaStreamerError,
  SQUARE_ARTWORK_SIZE_PX,
  type StreamTrackDescriptor,
  TranscodeCache,
  buildFfmpegLiveTranscodeArgs,
  computeTranscodeCacheKey,
  createMediaStreamer,
  resolveStreamProfile,
} from "./index.js";
import { buildFfmpegTranscodeArgs } from "./profile.js";
import { buildFfmpegSquareArtworkArgs } from "./square-artwork.js";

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

    it("caps lossy transcode bitrate cleanly without upscaling 130kbps Opus while preserving lossless targets and explicit lower caps", () => {
      // 130kbps Opus on iOS Safari snaps down to 128kbps AAC instead of upscaling to 192kbps.
      const opus130 = resolveStreamProfile(
        { relativePath: "sets/club.opus", codec: "Opus", bitrateKbps: 130 },
        { userAgent: IOS_SAFARI_UA },
      );
      expect(opus130.profile).toBe("transcoded");
      expect(opus130.transcodeFormat).toBe("aac");
      expect(opus130.targetBitrateKbps).toBe(128);

      // 165kbps Opus snaps cleanly to 160kbps.
      const opus165 = resolveStreamProfile(
        { relativePath: "sets/mid.opus", codec: "Opus", bitrateKbps: 165 },
        { userAgent: IOS_SAFARI_UA },
      );
      expect(opus165.profile).toBe("transcoded");
      expect(opus165.targetBitrateKbps).toBe(160);

      // 112kbps OGG Vorbis uses the 128kbps lossy floor instead of upscaling to 192kbps.
      const vorbis112 = resolveStreamProfile(
        { relativePath: "ambient/night.ogg", codec: "Vorbis I", bitrateKbps: 112 },
        { userAgent: IOS_SAFARI_UA },
      );
      expect(vorbis112.profile).toBe("transcoded");
      expect(vorbis112.targetBitrateKbps).toBe(LOSSY_TRANSCODE_FLOOR_BITRATE_KBPS);

      // Explicit lower maxBitrateKbps cap is strictly respected even below the 128kbps lossy floor.
      const opusCapped96 = resolveStreamProfile(
        { relativePath: "sets/low.opus", codec: "Opus", bitrateKbps: 64 },
        { userAgent: IOS_SAFARI_UA, maxBitrateKbps: 96 },
      );
      expect(opusCapped96.profile).toBe("transcoded");
      expect(opusCapped96.targetBitrateKbps).toBe(96);

      // High-bitrate lossy (320kbps) still caps at default 192kbps.
      const highVorbis = resolveStreamProfile(
        { relativePath: "sets/high.ogg", codec: "Vorbis I", bitrateKbps: 320 },
        { userAgent: IOS_SAFARI_UA },
      );
      expect(highVorbis.profile).toBe("transcoded");
      expect(highVorbis.targetBitrateKbps).toBe(192);

      // Unknown bitrate lossy source keeps default 192kbps.
      const unknownOpus = resolveStreamProfile(
        { relativePath: "sets/unknown.opus", codec: "Opus", bitrateKbps: null },
        { userAgent: IOS_SAFARI_UA },
      );
      expect(unknownOpus.profile).toBe("transcoded");
      expect(unknownOpus.targetBitrateKbps).toBe(192);

      // Lossless sources (FLAC/ALAC/WAV) keep the full default target bitrate.
      const flacForced = resolveStreamProfile(
        { relativePath: "lossless/master.flac", codec: "FLAC", bitrateKbps: 1024 },
        { userAgent: IOS_SAFARI_UA, requestedProfile: "transcoded" },
      );
      expect(flacForced.profile).toBe("transcoded");
      expect(flacForced.targetBitrateKbps).toBe(192);

      // Default transcode cache budget is 25 GiB.
      expect(DEFAULT_MAX_TRANSCODE_CACHE_BYTES).toBe(25 * 1024 * 1024 * 1024);

      // FFmpeg argv includes `-threads 0`, `-movflags +faststart`, and keeps sandbox flags before `-i`.
      const aacArgs = buildFfmpegTranscodeArgs(
        path.resolve("/tmp/input.opus"),
        path.resolve("/tmp/output.m4a"),
        "aac",
        128,
      );
      const inputIdx = aacArgs.indexOf("-i");
      expect(inputIdx).toBeGreaterThan(0);
      expect(aacArgs.indexOf("-protocol_whitelist")).toBeLessThan(inputIdx);
      expect(aacArgs.indexOf("-format_whitelist")).toBeLessThan(inputIdx);
      expect(aacArgs.slice(aacArgs.indexOf("-threads"), aacArgs.indexOf("-threads") + 2)).toEqual([
        "-threads",
        "0",
      ]);
      expect(aacArgs.slice(aacArgs.indexOf("-movflags"), aacArgs.indexOf("-movflags") + 2)).toEqual(
        ["-movflags", "+faststart"],
      );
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
      if (fullResult.status !== 200 || fullResult.liveStream) {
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
      expect(r3.status).toBe(200);
      if (r3.status === 200) {
        await readStreamToBuffer(r3.stream);
      }
      await boundedStreamer.waitForPrewarms();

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

    it("transcodes a real 130kbps Opus track at 128kbps with faststart moov placement, smaller size than 192kbps, and <20ms cached startup", async () => {
      const seedWavPath = path.join(tempRootDir, "opus-seed.wav");
      const opusRelPath = "electronic/fast-start.opus";
      const opusAbsPath = path.join(musicDir, "electronic", "fast-start.opus");
      await mkdir(path.dirname(opusAbsPath), { recursive: true });
      await writeFile(
        seedWavPath,
        createToneWavFixture({ frequencyHz: 440, durationMs: 1500, sampleRate: 48_000 }),
      );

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
          "libopus",
          "-b:a",
          "130k",
          opusAbsPath,
        ],
        { shell: false, windowsHide: true },
      );
      expect(gen.status).toBe(0);

      const opusBytes = await readFile(opusAbsPath);
      expect(opusBytes.subarray(0, 4).toString("ascii")).toBe("OggS");

      const opus130Track = makeTrackDescriptor(musicRoot.id, opusRelPath, opusBytes, {
        id: "opus-130",
        codec: "Opus",
        bitrateKbps: 130,
      });

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });

      // Cold transcode on iOS Safari automatically caps 130kbps Opus -> 128kbps AAC.
      const coldStartMs = performance.now();
      const coldRes = await streamer.openStream({
        track: opus130Track,
        userAgent: IOS_SAFARI_UA,
      });
      const coldElapsedMs = performance.now() - coldStartMs;
      expect(coldRes.status).toBe(200);
      expect(coldRes.resolved.profile).toBe("transcoded");
      expect(coldRes.resolved.targetBitrateKbps).toBe(128);
      expect(coldRes.cacheHit).toBe(false);
      if (coldRes.status !== 200) {
        throw new Error("Expected 200 cold Opus transcode");
      }
      const m4a128Bytes = await readStreamToBuffer(coldRes.stream);
      expect(m4a128Bytes.subarray(4, 8).toString("ascii")).toBe("ftyp");

      // `-movflags +faststart` places `moov` before `mdat` for instant iOS progressive playback.
      const moovIndex = m4a128Bytes.indexOf(Buffer.from("moov", "ascii"));
      const mdatIndex = m4a128Bytes.indexOf(Buffer.from("mdat", "ascii"));
      expect(moovIndex).toBeGreaterThan(0);
      expect(mdatIndex).toBeGreaterThan(moovIndex);

      // Cached playback serves in < 20ms.
      const cachedStartMs = performance.now();
      const cachedRes = await streamer.openStream({
        track: opus130Track,
        userAgent: IOS_SAFARI_UA,
        rangeHeader: "bytes=0-1023",
      });
      const cachedElapsedMs = performance.now() - cachedStartMs;
      expect(cachedRes.status).toBe(206);
      expect(cachedRes.cacheHit).toBe(true);
      expect(cachedElapsedMs).toBeLessThan(20);
      expect(cachedElapsedMs).toBeLessThan(coldElapsedMs);
      if (cachedRes.status === 206) {
        await readStreamToBuffer(cachedRes.stream);
      }

      // Compare against an explicit 192kbps baseline to verify 128kbps output is smaller.
      const baseline192Track = makeTrackDescriptor(musicRoot.id, opusRelPath, opusBytes, {
        id: "opus-192-baseline",
        codec: "Opus",
        bitrateKbps: 192,
      });
      const baselineRes = await streamer.openStream({
        track: baseline192Track,
        userAgent: IOS_SAFARI_UA,
      });
      expect(baselineRes.status).toBe(200);
      expect(baselineRes.resolved.profile).toBe("transcoded");
      expect(baselineRes.resolved.targetBitrateKbps).toBe(192);
      if (baselineRes.status !== 200) {
        throw new Error("Expected 200 baseline transcode");
      }
      const m4a192Bytes = await readStreamToBuffer(baselineRes.stream);
      expect(m4a128Bytes.byteLength).toBeLessThan(m4a192Bytes.byteLength);
    });

    it("prewarms transcoded tracks asynchronously, deduplicates concurrent calls, serves cached streams in <20ms, and enforces path containment", async () => {
      const seedWavPath = path.join(tempRootDir, "prewarm-seed.wav");
      const opusRelPath = "queue/next-up.opus";
      const opusAbsPath = path.join(musicDir, "queue", "next-up.opus");
      await mkdir(path.dirname(opusAbsPath), { recursive: true });
      await writeFile(seedWavPath, createToneWavFixture({ frequencyHz: 660, durationMs: 400 }));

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
          "libopus",
          "-b:a",
          "130k",
          opusAbsPath,
        ],
        { shell: false, windowsHide: true },
      );
      expect(gen.status).toBe(0);

      const opusBytes = await readFile(opusAbsPath);
      const opusTrack = makeTrackDescriptor(musicRoot.id, opusRelPath, opusBytes, {
        id: "prewarm-opus",
        codec: "Opus",
        bitrateKbps: 130,
      });

      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir,
      });

      // Desktop Chrome plays Opus directly -> prewarm is a fast no-op.
      const directPrewarm = await streamer.prewarmTrack({
        track: opusTrack,
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(directPrewarm.status).toBe("not_needed");
      expect(directPrewarm.resolved.profile).toBe("direct");

      // iOS Safari triggers non-blocking background transcode and deduplicates concurrent calls.
      const [firstWarm, secondWarm] = await Promise.all([
        streamer.prewarmTrack({ track: opusTrack, userAgent: IOS_SAFARI_UA }),
        streamer.prewarmTrack({ track: opusTrack, userAgent: IOS_SAFARI_UA }),
      ]);
      expect(firstWarm.status).toBe("warming");
      expect(firstWarm.resolved.targetBitrateKbps).toBe(128);
      expect(secondWarm.status).toBe("warming");

      await streamer.waitForPrewarms();

      // Repeat call after completion immediately reports cached.
      const cachedPrewarm = await streamer.prewarmTrack({
        track: opusTrack,
        userAgent: IOS_SAFARI_UA,
      });
      expect(cachedPrewarm.status).toBe("cached");
      if (cachedPrewarm.status !== "cached") {
        throw new Error("Expected cached prewarm status");
      }
      expect(cachedPrewarm.sizeBytes).toBeGreaterThan(500);

      // Subsequent stream opens directly from cache in < 20ms.
      const streamStartMs = performance.now();
      const warmedStream = await streamer.openStream({
        track: opusTrack,
        userAgent: IOS_SAFARI_UA,
      });
      const streamElapsedMs = performance.now() - streamStartMs;
      expect(warmedStream.status).toBe(200);
      expect(warmedStream.cacheHit).toBe(true);
      expect(streamElapsedMs).toBeLessThan(20);
      if (warmedStream.status === 200) {
        await readStreamToBuffer(warmedStream.stream);
      }

      // Traversal paths are rejected synchronously before any background FFmpeg work.
      await expect(
        streamer.prewarmTrack({
          track: makeTrackDescriptor(musicRoot.id, "../outside-secret/secret.wav", opusBytes, {
            codec: "Opus",
          }),
          userAgent: IOS_SAFARI_UA,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL",
      );
    });
  });

  describe("openSquareArtwork (512x512 1:1 JPEG derivative)", () => {
    function crc32(bytes: Uint8Array): number {
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
          crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
      }
      return (crc ^ 0xffffffff) >>> 0;
    }

    function pngChunk(type: string, data: Buffer): Buffer {
      const lengthBuf = Buffer.alloc(4);
      lengthBuf.writeUInt32BE(data.byteLength, 0);
      const typeBuf = Buffer.from(type, "ascii");
      const crcInput = Buffer.concat([typeBuf, data]);
      const crcBuf = Buffer.alloc(4);
      crcBuf.writeUInt32BE(crc32(crcInput), 0);
      return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
    }

    function createSolidPng(width: number, height: number): Buffer {
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(width, 0);
      ihdr.writeUInt32BE(height, 4);
      ihdr[8] = 8; // bit depth
      ihdr[9] = 2; // RGB
      const rowSize = 1 + width * 3;
      const raw = Buffer.alloc(rowSize * height);
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * rowSize;
        raw[rowOffset] = 0; // filter None
        for (let x = 0; x < width; x += 1) {
          const px = rowOffset + 1 + x * 3;
          raw[px] = 40;
          raw[px + 1] = 120;
          raw[px + 2] = 220;
        }
      }
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", deflateSync(raw)),
        pngChunk("IEND", Buffer.alloc(0)),
      ]);
    }

    function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
      if (buf.byteLength < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
        return null;
      }
      let offset = 2;
      while (offset + 4 <= buf.byteLength) {
        if (buf[offset] !== 0xff) {
          return null;
        }
        while (offset < buf.byteLength && buf[offset] === 0xff) {
          offset += 1;
        }
        if (offset >= buf.byteLength) {
          return null;
        }
        const marker = buf[offset] ?? 0;
        offset += 1;
        if (marker === 0xd9 || marker === 0xda) {
          break;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          continue;
        }
        if (offset + 2 > buf.byteLength) {
          return null;
        }
        const segmentLength = buf.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > buf.byteLength) {
          return null;
        }
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && segmentLength >= 7) {
          return {
            height: buf.readUInt16BE(offset + 3),
            width: buf.readUInt16BE(offset + 5),
          };
        }
        offset += segmentLength;
      }
      return null;
    }

    it("builds sandboxed FFmpeg args with file protocol and image format allowlist", () => {
      const inputPath = path.join(tempRootDir, "source.png");
      const outputPath = path.join(tempRootDir, "out.square.jpg");
      const args = buildFfmpegSquareArtworkArgs(inputPath, outputPath);
      expect(args).toContain("-protocol_whitelist");
      expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("file");
      expect(args).toContain("-format_whitelist");
      expect(args[args.indexOf("-format_whitelist") + 1]).toBe(
        FFMPEG_ALLOWED_IMAGE_INPUT_FORMATS.join(","),
      );
      expect(args.indexOf("-format_whitelist")).toBeLessThan(args.indexOf("-i"));
    });

    it("center-crops a 16:9 image to a 512x512 JPEG, caches <hash>.square.jpg, and rejects ffconcat polyglots", async () => {
      const artDir = path.join(tempRootDir, "art-cache");
      await mkdir(artDir, { recursive: true });

      const widePng = createSolidPng(640, 360);
      const hash = createHash("sha256").update(widePng).digest("hex");
      const sourcePath = path.join(artDir, `${hash}.png`);
      await writeFile(sourcePath, widePng);

      const streamer = createMediaStreamer({ libraryRoots: [musicRoot], cacheDir });

      const first = await streamer.openSquareArtwork({
        hash,
        sourceFileRealPath: sourcePath,
        cacheDirRealPath: artDir,
      });
      expect(first.cacheHit).toBe(false);
      expect(first.mimeType).toBe("image/jpeg");
      const firstBytes = await readStreamToBuffer(first.stream);
      expect(firstBytes.byteLength).toBe(first.sizeBytes);
      expect(parseJpegDimensions(firstBytes)).toEqual({
        width: SQUARE_ARTWORK_SIZE_PX,
        height: SQUARE_ARTWORK_SIZE_PX,
      });

      // Cached file exists on disk as <hash>.square.jpg
      const cachedStat = await stat(path.join(artDir, `${hash}.square.jpg`));
      expect(cachedStat.size).toBe(firstBytes.byteLength);

      // Second call serves directly from disk cache
      const second = await streamer.openSquareArtwork({
        hash,
        sourceFileRealPath: sourcePath,
        cacheDirRealPath: artDir,
      });
      expect(second.cacheHit).toBe(true);
      const secondBytes = await readStreamToBuffer(second.stream);
      expect(secondBytes).toEqual(firstBytes);

      // Adversarial ffconcat file disguised as .jpg must be rejected by -format_whitelist
      const evilPayload = Buffer.from(`ffconcat version 1.0\nfile '${sourcePath}'\n`, "utf8");
      const evilHash = createHash("sha256").update(evilPayload).digest("hex");
      const evilPath = path.join(artDir, `${evilHash}.jpg`);
      await writeFile(evilPath, evilPayload);

      await expect(
        streamer.openSquareArtwork({
          hash: evilHash,
          sourceFileRealPath: evilPath,
          cacheDirRealPath: artDir,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "TRANSCODE_FAILED",
      );

      // Path outside cacheDirRealPath must be blocked with PATH_TRAVERSAL
      const outsidePath = path.join(outsideDir, "outside.png");
      await writeFile(outsidePath, widePng);
      await expect(
        streamer.openSquareArtwork({
          hash,
          sourceFileRealPath: outsidePath,
          cacheDirRealPath: artDir,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL",
      );
    });
  });

  describe("AudioQualityTier resolution & transcoding", () => {
    it("resolves high (256k AAC-LC), compact (128k AAC-LC), and direct (with iOS Opus fallback)", () => {
      const opusTrack = { relativePath: "sets/club.opus", codec: "Opus", bitrateKbps: 128 };
      const flacTrack = { relativePath: "lossless/studio.flac", codec: "FLAC", bitrateKbps: 1024 };
      const alacTrack = { relativePath: "lossless/master.m4a", codec: "ALAC", bitrateKbps: 950 };
      const wavTrack = { relativePath: "lossless/tone.wav", codec: "PCM", bitrateKbps: 1411 };
      const mp3Track = { relativePath: "pop/hit.mp3", codec: "MPEG 1 Layer 3", bitrateKbps: 320 };

      // High tier always produces 256 kbps AAC-LC (even for 128k Opus sources).
      const opusHigh = resolveStreamProfile(opusTrack, { requestedQuality: "high" });
      expect(opusHigh).toEqual({
        profile: "transcoded",
        contentType: "audio/mp4",
        sourceCodec: "opus",
        reason: "explicit_transcode_request",
        transcodeFormat: "aac",
        targetBitrateKbps: HIGH_QUALITY_TRANSCODE_BITRATE_KBPS,
      });

      // Compact tier produces 128 kbps AAC-LC.
      const flacCompact = resolveStreamProfile(flacTrack, { requestedQuality: "compact" });
      expect(flacCompact).toEqual({
        profile: "transcoded",
        contentType: "audio/mp4",
        sourceCodec: "flac",
        reason: "explicit_transcode_request",
        transcodeFormat: "aac",
        targetBitrateKbps: COMPACT_QUALITY_TRANSCODE_BITRATE_KBPS,
      });

      // Direct tier passes through lossless/iOS-native formats even with iosClient: true.
      for (const nativeTrack of [flacTrack, alacTrack, wavTrack, mp3Track]) {
        const directIos = resolveStreamProfile(nativeTrack, {
          requestedQuality: "direct",
          iosClient: true,
        });
        expect(directIos.profile).toBe("direct");
        expect(directIos.transcodeFormat).toBeNull();
        expect(directIos.targetBitrateKbps).toBeNull();
      }

      // Direct tier on Desktop passes Opus through directly.
      const opusDirectDesktop = resolveStreamProfile(opusTrack, {
        requestedQuality: "direct",
        userAgent: DESKTOP_CHROME_UA,
      });
      expect(opusDirectDesktop.profile).toBe("direct");
      expect(opusDirectDesktop.contentType).toBe("audio/opus");

      // Direct tier with iosClient: true (or iOS UA) safely falls back to high (256k AAC-LC) on Opus.
      const opusDirectIosFlag = resolveStreamProfile(opusTrack, {
        requestedQuality: "direct",
        iosClient: true,
      });
      expect(opusDirectIosFlag).toEqual({
        profile: "transcoded",
        contentType: "audio/mp4",
        sourceCodec: "opus",
        reason: "unsupported_client_codec",
        transcodeFormat: "aac",
        targetBitrateKbps: HIGH_QUALITY_TRANSCODE_BITRATE_KBPS,
      });

      const opusDirectIosUa = resolveStreamProfile(opusTrack, {
        requestedQuality: "direct",
        userAgent: IOS_SAFARI_UA,
      });
      expect(opusDirectIosUa.profile).toBe("transcoded");
      expect(opusDirectIosUa.targetBitrateKbps).toBe(HIGH_QUALITY_TRANSCODE_BITRATE_KBPS);
    });

    it("streams real FFmpeg 256k high and 128k compact AAC-LC alongside byte-range direct", async () => {
      const wavBytes = createToneWavFixture({ durationMs: 400 });
      const wavPath = path.join(musicDir, "tier-tone.wav");
      await writeFile(wavPath, wavBytes);
      const track = makeTrackDescriptor(musicRoot.id, "tier-tone.wav", wavBytes, {
        codec: "PCM",
        bitrateKbps: 352,
      });

      const streamer = createMediaStreamer({ libraryRoots: [musicRoot], cacheDir });

      const direct = await streamer.openStream({
        track,
        requestedQuality: "direct",
        iosClient: true,
        rangeHeader: "bytes=0-127",
      });
      expect(direct.status).toBe(206);
      expect(direct.resolved.profile).toBe("direct");
      expect(direct.stream).not.toBeNull();
      if (direct.stream) {
        const chunk = await readStreamToBuffer(direct.stream);
        expect(chunk.byteLength).toBe(128);
        expect(chunk).toEqual(wavBytes.subarray(0, 128));
      }

      const high = await streamer.openStream({
        track,
        requestedQuality: "high",
      });
      expect(high.status).toBe(200);
      expect(high.resolved.profile).toBe("transcoded");
      expect(high.resolved.targetBitrateKbps).toBe(256);
      if (high.status !== 200 || high.liveStream) {
        throw new Error(`Expected 200 for high quality stream, got ${high.status}`);
      }
      expect(high.headers["Content-Type"]).toBe("audio/mp4");
      const highBytes = await readStreamToBuffer(high.stream);
      expect(highBytes.byteLength).toBeGreaterThan(1000);
      expect(highBytes.subarray(4, 8).toString("ascii")).toBe("ftyp");

      const compact = await streamer.openStream({
        track,
        requestedQuality: "compact",
      });
      expect(compact.status).toBe(200);
      expect(compact.resolved.profile).toBe("transcoded");
      expect(compact.resolved.targetBitrateKbps).toBe(128);
      if (compact.status !== 200 || compact.liveStream) {
        throw new Error(`Expected 200 for compact quality stream, got ${compact.status}`);
      }
      expect(compact.headers["Content-Type"]).toBe("audio/mp4");
      const compactBytes = await readStreamToBuffer(compact.stream);
      expect(compactBytes.byteLength).toBeGreaterThan(1000);
      expect(compactBytes.subarray(4, 8).toString("ascii")).toBe("ftyp");
      expect(high.headers.ETag).not.toBe(compact.headers.ETag);
    });
  });

  describe("TranscodeCache key isolation, deduplication, and LRU recency", () => {
    it("isolates (trackId, contentHash, variant, qualityTier) keys fail-closed so original and clean never collide", async () => {
      const baseReq = {
        trackId: "trk-explicit-1",
        sourceFileRealPath: path.join(musicDir, "source.wav"),
        contentHash: "sha256:identical-hash",
        variant: "original" as const,
        qualityTier: "high" as const,
        sourceSizeBytes: 12345,
        sourceMtimeMs: 1_700_000_000_000,
        format: "aac" as const,
        bitrateKbps: 256,
      };

      const originalHighKey = computeTranscodeCacheKey(baseReq);
      const cleanHighKey = computeTranscodeCacheKey({ ...baseReq, variant: "clean" });
      const originalCompactKey = computeTranscodeCacheKey({
        ...baseReq,
        qualityTier: "compact",
        bitrateKbps: 128,
      });
      const differentTrackKey = computeTranscodeCacheKey({
        ...baseReq,
        trackId: "trk-explicit-2",
      });
      const differentContentKey = computeTranscodeCacheKey({
        ...baseReq,
        contentHash: "sha256:other-hash",
      });

      // Deterministic repeatability
      expect(computeTranscodeCacheKey(baseReq)).toBe(originalHighKey);
      // Every dimension isolates cache entries cleanly (even if contentHash/size/mtime were identical)
      expect(cleanHighKey).not.toBe(originalHighKey);
      expect(originalCompactKey).not.toBe(originalHighKey);
      expect(differentTrackKey).not.toBe(originalHighKey);
      expect(differentContentKey).not.toBe(originalHighKey);

      // Fail-closed validation rejects empty trackId/contentHash and invalid variant/qualityTier
      expect(() => computeTranscodeCacheKey({ ...baseReq, trackId: "   " })).toThrowError(
        MediaStreamerError,
      );
      expect(() => computeTranscodeCacheKey({ ...baseReq, contentHash: "" })).toThrowError(
        MediaStreamerError,
      );

      // MediaStreamer fails closed when audioVariant="clean" is requested without a CleanVariant source
      const wavBytes = createToneWavFixture({ durationMs: 200 });
      await writeFile(path.join(musicDir, "explicit-only.wav"), wavBytes);
      const track = makeTrackDescriptor(musicRoot.id, "explicit-only.wav", wavBytes, {
        id: "trk-explicit-only",
      });
      const streamer = createMediaStreamer({ libraryRoots: [musicRoot], cacheDir });

      await expect(
        streamer.openStream({
          track,
          audioVariant: "clean",
          requestedQuality: "high",
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "VALIDATION_ERROR",
      );

      // Verify clean linked_track and original never collide in TranscodeCache even with same bytes
      await writeFile(path.join(musicDir, "clean-copy.wav"), wavBytes);
      const cleanTrack = makeTrackDescriptor(musicRoot.id, "clean-copy.wav", wavBytes, {
        id: "trk-clean-copy",
      });
      const origStream = await streamer.openStream({
        track,
        audioVariant: "original",
        requestedQuality: "high",
      });
      const cleanStream = await streamer.openStream({
        track,
        cleanVariant: { kind: "linked_track", track: cleanTrack },
        audioVariant: "clean",
        requestedQuality: "high",
      });
      expect(origStream.status).toBe(200);
      expect(cleanStream.status).toBe(200);
      if (
        origStream.status !== 200 ||
        origStream.liveStream ||
        cleanStream.status !== 200 ||
        cleanStream.liveStream
      ) {
        throw new Error("Expected cached 200 streams for original and clean");
      }
      expect(origStream.headers.ETag).not.toBe(cleanStream.headers.ETag);
      await readStreamToBuffer(origStream.stream);
      await readStreamToBuffer(cleanStream.stream);
    });

    it("coalesces concurrent getOrTranscode and prewarm requests onto a single FFmpeg spawn and preserves recently touched LRU entries", async () => {
      const wav1 = createToneWavFixture({ frequencyHz: 330, durationMs: 350 });
      const wav2 = createToneWavFixture({ frequencyHz: 440, durationMs: 350 });
      const wav3 = createToneWavFixture({ frequencyHz: 550, durationMs: 350 });

      const p1 = path.join(musicDir, "dedup-1.wav");
      const p2 = path.join(musicDir, "dedup-2.wav");
      const p3 = path.join(musicDir, "dedup-3.wav");
      await writeFile(p1, wav1);
      await writeFile(p2, wav2);
      await writeFile(p3, wav3);

      const dedupCacheDir = path.join(tempRootDir, "dedup-cache");
      const cache = new TranscodeCache({
        cacheDir: dedupCacheDir,
        maxCacheBytes: 50 * 1024 * 1024,
        ffmpegPath: "ffmpeg",
        transcodeTimeoutMs: 60_000,
      });

      const req1 = {
        trackId: "dedup-1",
        sourceFileRealPath: p1,
        contentHash: `sha256:${sha256Buffer(wav1)}`,
        variant: "original" as const,
        qualityTier: "high" as const,
        sourceSizeBytes: wav1.byteLength,
        sourceMtimeMs: 1_700_000_000_000,
        format: "aac" as const,
        bitrateKbps: 256,
      };

      // Concurrent prewarm + 3 getOrTranscode calls must spawn FFmpeg exactly once.
      const prewarmPromise = cache.prewarm(req1);
      const [warmResult, rA, rB, rC] = await Promise.all([
        prewarmPromise,
        cache.getOrTranscode(req1),
        cache.getOrTranscode(req1),
        cache.getOrTranscode(req1),
      ]);
      await cache.waitForPrewarms();

      expect(warmResult.status).toBe("warming");
      expect(cache.getStats().totalTranscodeSpawns).toBe(1);
      expect(rA.cacheKey).toBe(rB.cacheKey);
      expect(rB.cacheKey).toBe(rC.cacheKey);
      expect(rA.sizeBytes).toBeGreaterThan(500);

      // Atomic write invariant: zero .tmp files left in cache directory.
      const filesAfterWrite = await readdir(dedupCacheDir);
      expect(filesAfterWrite).toEqual([`${rA.cacheKey}.m4a`]);

      // LRU recency: budget fits ~2.4 entries; touch entry 1 after writing entry 2 so entry 2 is evicted instead of entry 1.
      const lruCacheDir = path.join(tempRootDir, "lru-recency-cache");
      const lruCache = new TranscodeCache({
        cacheDir: lruCacheDir,
        maxCacheBytes: Math.floor(rA.sizeBytes * 2.4),
        ffmpegPath: "ffmpeg",
        transcodeTimeoutMs: 60_000,
      });

      const lruReq1 = { ...req1, trackId: "lru-1" };
      const lruReq2 = {
        ...req1,
        trackId: "lru-2",
        sourceFileRealPath: p2,
        contentHash: `sha256:${sha256Buffer(wav2)}`,
        sourceSizeBytes: wav2.byteLength,
      };
      const lruReq3 = {
        ...req1,
        trackId: "lru-3",
        sourceFileRealPath: p3,
        contentHash: `sha256:${sha256Buffer(wav3)}`,
        sourceSizeBytes: wav3.byteLength,
      };

      const e1 = await lruCache.getOrTranscode(lruReq1);
      const e2 = await lruCache.getOrTranscode(lruReq2);
      expect(e1.cacheHit).toBe(false);
      expect(e2.cacheHit).toBe(false);

      // Touch lru-1 so lru-2 becomes the least-recently-used entry.
      const e1Hit = await lruCache.getOrTranscode(lruReq1);
      expect(e1Hit.cacheHit).toBe(true);

      // Adding lru-3 exceeds budget and must evict lru-2 while keeping lru-1 and lru-3!
      const e3 = await lruCache.getOrTranscode(lruReq3);
      expect(e3.cacheHit).toBe(false);
      await lruCache.waitForEviction();

      const remainingLruFiles = await readdir(lruCacheDir);
      expect(remainingLruFiles).toContain(`${e1.cacheKey}.m4a`);
      expect(remainingLruFiles).toContain(`${e3.cacheKey}.m4a`);
      expect(remainingLruFiles).not.toContain(`${e2.cacheKey}.m4a`);
    });
  });

  describe("Non-blocking LRU index & live progressive ADTS AAC streaming (Ticket 080)", () => {
    it("serves cache hits with zero readdir eviction scans and rejects symlinks inside TranscodeCache", async () => {
      const wav = createToneWavFixture({ frequencyHz: 440, durationMs: 300 });
      const wavPath = path.join(musicDir, "hot-hit.wav");
      await writeFile(wavPath, wav);

      const hotCacheDir = path.join(tempRootDir, "hot-hit-cache");
      const firstCache = new TranscodeCache({
        cacheDir: hotCacheDir,
        maxCacheBytes: 50 * 1024 * 1024,
        ffmpegPath: "ffmpeg",
        transcodeTimeoutMs: 60_000,
      });

      const req = {
        trackId: "hot-1",
        sourceFileRealPath: wavPath,
        contentHash: `sha256:${sha256Buffer(wav)}`,
        variant: "original" as const,
        qualityTier: "high" as const,
        sourceSizeBytes: wav.byteLength,
        sourceMtimeMs: 1_700_000_000_000,
        format: "aac" as const,
        bitrateKbps: 256,
      };

      const populated = await firstCache.getOrTranscode(req);
      expect(populated.cacheHit).toBe(false);
      await firstCache.waitForEviction();

      // Fresh TranscodeCache instance over the already-populated cache directory:
      // cache hits must NEVER trigger readdir scans!
      const readerCache = new TranscodeCache({
        cacheDir: hotCacheDir,
        maxCacheBytes: 50 * 1024 * 1024,
        ffmpegPath: "ffmpeg",
        transcodeTimeoutMs: 60_000,
      });

      const hit1 = await readerCache.getOrTranscode(req);
      const hit2 = await readerCache.getOrTranscode(req);
      const hit3 = await readerCache.tryGetCached(req);
      expect(hit1.cacheHit).toBe(true);
      expect(hit2.cacheHit).toBe(true);
      expect(hit3).not.toBeNull();
      expect(readerCache.getStats().readdirScanCount).toBe(0);
      expect(readerCache.getStats().totalTranscodeSpawns).toBe(0);

      // Symlink planted at a cache key path must fail closed with PATH_TRAVERSAL.
      const symlinkReq = { ...req, trackId: "symlink-attack" };
      const symlinkKey = computeTranscodeCacheKey(symlinkReq);
      const outsideTarget = path.join(outsideDir, "outside-cache-target.m4a");
      await writeFile(outsideTarget, Buffer.from("outside-secret-bytes"));
      const symlinkPath = path.join(hotCacheDir, `${symlinkKey}.m4a`);
      try {
        await symlink(outsideTarget, symlinkPath, "file");
        await expect(readerCache.tryGetCached(symlinkReq)).rejects.toSatisfy(
          (err: unknown) => err instanceof MediaStreamerError && err.code === "PATH_TRAVERSAL",
        );
      } catch (err) {
        // Unprivileged Windows environments without Developer Mode may return EPERM on file symlinks.
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "EPERM") {
          throw err;
        }
      }
    });

    it("builds sandboxed live FFmpeg args with -protocol_whitelist file and -format_whitelist before -i", () => {
      const inputPath = path.join(musicDir, "progressive.opus");
      const aacArgs = buildFfmpegLiveTranscodeArgs(inputPath, "aac", 256);
      expect(aacArgs).toContain("-protocol_whitelist");
      expect(aacArgs[aacArgs.indexOf("-protocol_whitelist") + 1]).toBe("file");
      expect(aacArgs).toContain("-format_whitelist");
      expect(aacArgs[aacArgs.indexOf("-format_whitelist") + 1]).toBe(
        FFMPEG_ALLOWED_INPUT_FORMATS.join(","),
      );
      expect(aacArgs.indexOf("-format_whitelist")).toBeLessThan(aacArgs.indexOf("-i"));
      expect(aacArgs).toContain("-vn");
      expect(aacArgs).toContain("-sn");
      expect(aacArgs).toContain("-dn");
      expect(aacArgs).toContain("adts");
      expect(aacArgs[aacArgs.length - 1]).toBe("pipe:1");

      const mp3Args = buildFfmpegLiveTranscodeArgs(inputPath, "mp3", 128);
      expect(mp3Args).toContain("libmp3lame");
      expect(mp3Args).toContain("mp3");
      expect(mp3Args[mp3Args.length - 1]).toBe("pipe:1");
    });

    it("streams live progressive ADTS AAC on cold miss, populates +faststart M4A cache in background, kills FFmpeg on abort, and rejects polyglots", async () => {
      const wav = createToneWavFixture({ frequencyHz: 440, durationMs: 600 });
      const opusRel = "live-progressive.opus";
      const opusPath = path.join(musicDir, opusRel);
      await writeFile(opusPath, wav);

      const liveCacheDir = path.join(tempRootDir, "live-progressive-cache");
      const streamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir: liveCacheDir,
      });

      const track = makeTrackDescriptor(musicRoot.id, opusRel, wav, {
        id: "trk-live-1",
        codec: "Opus",
        bitrateKbps: 128,
      });

      // 1. Cold miss with mode="progressive" returns live ADTS AAC immediately.
      const liveRes = await streamer.openStream({
        track,
        requestedQuality: "high",
        mode: "progressive",
      });
      expect(liveRes.status).toBe(200);
      expect(liveRes.liveStream).toBe(true);
      expect(liveRes.cacheHit).toBe(false);
      if (!liveRes.liveStream) {
        throw new Error("Expected liveStream=true on cold progressive miss");
      }
      expect(liveRes.headers["Content-Type"]).toBe("audio/aac");
      expect(liveRes.headers["Accept-Ranges"]).toBe("none");

      const adtsBytes = await readStreamToBuffer(liveRes.stream);
      expect(adtsBytes.byteLength).toBeGreaterThan(500);
      // ADTS frames begin with 12-bit syncword 0xFFF.
      expect(adtsBytes[0]).toBe(0xff);
      expect((adtsBytes[1] ?? 0) & 0xf0).toBe(0xf0);
      expect(streamer.hasActiveInteractiveWork()).toBe(false);

      // 2. Background +faststart M4A cache population completes -> subsequent progressive call gets cached M4A hit!
      await streamer.waitForPrewarms();
      const hitRes = await streamer.openStream({
        track,
        requestedQuality: "high",
        mode: "progressive",
      });
      expect(hitRes.status).toBe(200);
      expect(hitRes.liveStream).toBe(false);
      expect(hitRes.cacheHit).toBe(true);
      if (hitRes.status !== 200 || hitRes.liveStream) {
        throw new Error("Expected cached M4A hit after background prewarm");
      }
      expect(hitRes.headers["Content-Type"]).toBe("audio/mp4");
      expect(hitRes.headers["Accept-Ranges"]).toBe("bytes");
      const m4aBytes = await readStreamToBuffer(hitRes.stream);
      expect(m4aBytes.subarray(4, 8).toString("ascii")).toBe("ftyp");

      // 3. Cold progressive miss with Range header stays on deterministic cached 206 byte range.
      const rangeTrack = makeTrackDescriptor(musicRoot.id, opusRel, wav, {
        id: "trk-live-range",
        codec: "Opus",
        bitrateKbps: 128,
      });
      const rangeRes = await streamer.openStream({
        track: rangeTrack,
        requestedQuality: "high",
        mode: "progressive",
        rangeHeader: "bytes=0-127",
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.liveStream).toBe(false);
      if (rangeRes.status === 206) {
        const chunk = await readStreamToBuffer(rangeRes.stream);
        expect(chunk.byteLength).toBe(128);
      }

      // 4. Aborting a live progressive stream kills FFmpeg promptly and clears active interactive work.
      const longWav = createToneWavFixture({ frequencyHz: 440, durationMs: 4000 });
      const longPath = path.join(musicDir, "abort-target.opus");
      await writeFile(longPath, longWav);
      const abortTrack = makeTrackDescriptor(musicRoot.id, "abort-target.opus", longWav, {
        id: "trk-live-abort",
        codec: "Opus",
        bitrateKbps: 128,
      });
      const controller = new AbortController();
      const abortRes = await streamer.openStream({
        track: abortTrack,
        requestedQuality: "high",
        mode: "progressive",
        signal: controller.signal,
      });
      expect(abortRes.liveStream).toBe(true);
      expect(streamer.hasActiveInteractiveWork()).toBe(true);
      controller.abort();
      await streamer.waitForInteractiveIdle();
      expect(streamer.hasActiveInteractiveWork()).toBe(false);
      await streamer.waitForPrewarms();

      // 5. Polyglot ffconcat / #EXTM3U disguised as .opus must fail closed before returning HTTP 200.
      const ffconcatPayload = Buffer.from(`ffconcat version 1.0\nfile '${opusPath}'\n`, "utf8");
      await writeFile(path.join(musicDir, "polyglot-live.opus"), ffconcatPayload);
      const polyglotTrack = makeTrackDescriptor(
        musicRoot.id,
        "polyglot-live.opus",
        ffconcatPayload,
        {
          id: "trk-live-polyglot",
          codec: "Opus",
          bitrateKbps: 128,
        },
      );
      await expect(
        streamer.openStream({
          track: polyglotTrack,
          requestedQuality: "high",
          mode: "progressive",
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "TRANSCODE_FAILED",
      );
      expect(streamer.hasActiveInteractiveWork()).toBe(false);

      const m3uPayload = Buffer.from(`#EXTM3U\n#EXTINF:1,evil\n${opusPath}\n`, "utf8");
      await writeFile(path.join(musicDir, "playlist-live.opus"), m3uPayload);
      const m3uTrack = makeTrackDescriptor(musicRoot.id, "playlist-live.opus", m3uPayload, {
        id: "trk-live-m3u",
        codec: "Opus",
        bitrateKbps: 128,
      });
      await expect(
        streamer.openStream({
          track: m3uTrack,
          requestedQuality: "high",
          mode: "progressive",
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof MediaStreamerError && err.code === "TRANSCODE_FAILED",
      );
    });

    it("prunes externally-deleted ENOENT ghost entries from TranscodeLruIndex during eviction", async () => {
      const wavA = createToneWavFixture({ frequencyHz: 330, durationMs: 300 });
      const wavB = createToneWavFixture({ frequencyHz: 440, durationMs: 300 });
      await writeFile(path.join(musicDir, "ghost-a.wav"), wavA);
      await writeFile(path.join(musicDir, "ghost-b.wav"), wavB);

      const trackA = makeTrackDescriptor(musicRoot.id, "ghost-a.wav", wavA, { id: "trk-ghost-a" });
      const trackB = makeTrackDescriptor(musicRoot.id, "ghost-b.wav", wavB, { id: "trk-ghost-b" });

      const ghostCacheDir = path.join(tempRootDir, "ghost-lru-cache");
      const probe = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir: ghostCacheDir,
      });
      const resA = await probe.openStream({
        track: trackA,
        requestedProfile: "transcoded",
        maxBitrateKbps: 128,
      });
      expect(resA.status).toBe(200);
      if (resA.status !== 200) {
        throw new Error("Expected 200 for ghost-a");
      }
      const bytesA = await readStreamToBuffer(resA.stream);
      await probe.waitForPrewarms();

      // Configure a second streamer whose cap fits 1 artifact, hydrate with trackA on disk,
      // then externally delete trackA's cache file before writing trackB to trigger ENOENT eviction.
      const tightStreamer = createMediaStreamer({
        libraryRoots: [musicRoot],
        cacheDir: ghostCacheDir,
        maxCacheBytes: Math.floor(bytesA.byteLength * 1.4),
      });
      const initialUsage = await tightStreamer.getTranscodeCacheUsage();
      expect(initialUsage.entryCount).toBe(1);

      const cachedBefore = await readdir(ghostCacheDir);
      expect(cachedBefore).toHaveLength(1);
      await rm(path.join(ghostCacheDir, cachedBefore[0] ?? ""), { force: true });

      const resB = await tightStreamer.openStream({
        track: trackB,
        requestedProfile: "transcoded",
        maxBitrateKbps: 128,
      });
      expect(resB.status).toBe(200);
      if (resB.status === 200) {
        await readStreamToBuffer(resB.stream);
      }
      await tightStreamer.waitForPrewarms();

      const usageAfter = await tightStreamer.getTranscodeCacheUsage();
      expect(usageAfter.entryCount).toBe(1);
      expect(usageAfter.totalBytes).toBeLessThanOrEqual(usageAfter.maxCacheBytes);
    });
  });
});
