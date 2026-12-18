import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AUTO_EQ_BAND_MAX_DB,
  AUTO_EQ_BAND_MIN_DB,
  AUTO_EQ_PREAMP_MAX_DB,
  AUTO_EQ_PREAMP_MIN_DB,
  EQ_BAND_DEFINITIONS,
  type LibraryRoot,
} from "@hum/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FFMPEG_ALLOWED_INPUT_FORMATS,
  MediaStreamerError,
  analyzeTrackAudio,
  buildFfmpegAudioAnalysisArgs,
  createMediaStreamer,
} from "./index.js";

function createCompositeToneWav(options: {
  readonly components: readonly { readonly frequencyHz: number; readonly amplitude: number }[];
  readonly durationMs?: number;
  readonly sampleRate?: number;
}): Buffer {
  const sampleRate = options.sampleRate ?? 44100;
  const durationMs = options.durationMs ?? 1000;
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
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  header.writeUInt16LE(numChannels * bytesPerSample, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataByteLength, 40);

  const pcm = Buffer.alloc(dataByteLength);
  for (let i = 0; i < numSamples; i += 1) {
    let sum = 0;
    for (const component of options.components) {
      sum += Math.sin((2 * Math.PI * component.frequencyHz * i) / sampleRate) * component.amplitude;
    }
    const clamped = Math.max(-32767, Math.min(32767, Math.round(sum * 32767)));
    pcm.writeInt16LE(clamped, i * 2);
  }

  return Buffer.concat([header, pcm]);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("@hum/media-streamer read-only FFmpeg audio analysis", () => {
  let tempRootDir: string;
  let musicDir: string;
  let outsideDir: string;
  let musicRoot: LibraryRoot;

  beforeEach(async () => {
    tempRootDir = await mkdtemp(path.join(os.tmpdir(), "hum-audio-analysis-"));
    musicDir = path.join(tempRootDir, "music");
    outsideDir = path.join(tempRootDir, "outside");
    await mkdir(musicDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    musicRoot = {
      id: "root-music",
      name: "Music",
      path: musicDir,
      kind: "watched",
      createdAt: "2026-12-18T00:00:00.000Z",
    };
  });

  afterEach(async () => {
    await rm(tempRootDir, { recursive: true, force: true });
  });

  it("constructs strict shell-free FFmpeg args with protocol and audio format whitelists before -i", () => {
    const samplePath = path.join(musicDir, "track.wav");
    const args = buildFfmpegAudioAnalysisArgs(samplePath);

    const protocolIdx = args.indexOf("-protocol_whitelist");
    const formatIdx = args.indexOf("-format_whitelist");
    const inputIdx = args.indexOf("-i");

    expect(protocolIdx).toBeGreaterThan(-1);
    expect(args[protocolIdx + 1]).toBe("file");
    expect(formatIdx).toBeGreaterThan(-1);
    expect(args[formatIdx + 1]).toBe(FFMPEG_ALLOWED_INPUT_FORMATS.join(","));
    expect(inputIdx).toBeGreaterThan(protocolIdx);
    expect(inputIdx).toBeGreaterThan(formatIdx);
    expect(args[inputIdx + 1]).toBe(samplePath);
    expect(args.slice(-3)).toEqual(["-f", "null", "-"]);

    expect(() => buildFfmpegAudioAnalysisArgs("relative/path.wav")).toThrow(MediaStreamerError);
    expect(() => buildFfmpegAudioAnalysisArgs(`${samplePath}\0.mp3`)).toThrow(MediaStreamerError);
  });

  it("analyzes real WAV audio read-only without modifying file bytes or mtime and returns finite LUFS and 5-band measurements", async () => {
    const quietPath = path.join(musicDir, "quiet-bass.wav");
    const loudPath = path.join(musicDir, "loud-bright.wav");

    const quietWav = createCompositeToneWav({
      components: [
        { frequencyHz: 60, amplitude: 0.08 },
        { frequencyHz: 230, amplitude: 0.04 },
        { frequencyHz: 910, amplitude: 0.02 },
        { frequencyHz: 3600, amplitude: 0.01 },
        { frequencyHz: 14000, amplitude: 0.005 },
      ],
      durationMs: 1000,
    });
    const loudWav = createCompositeToneWav({
      components: [
        { frequencyHz: 60, amplitude: 0.05 },
        { frequencyHz: 230, amplitude: 0.1 },
        { frequencyHz: 910, amplitude: 0.2 },
        { frequencyHz: 3600, amplitude: 0.35 },
        { frequencyHz: 14000, amplitude: 0.25 },
      ],
      durationMs: 1000,
    });

    await writeFile(quietPath, quietWav);
    await writeFile(loudPath, loudWav);

    const beforeHash = sha256(await readFile(quietPath));
    const beforeStat = await stat(quietPath);

    const quietResult = await analyzeTrackAudio(quietPath);
    const loudResult = await analyzeTrackAudio(loudPath);

    // Non-destructive invariant: file bytes, size, and mtime are untouched
    const afterHash = sha256(await readFile(quietPath));
    const afterStat = await stat(quietPath);
    expect(afterHash).toBe(beforeHash);
    expect(afterStat.size).toBe(beforeStat.size);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);

    // Finite LUFS and clamped preamp / 5-band Auto-EQ ranges
    expect(Number.isFinite(quietResult.integratedLufs)).toBe(true);
    expect(Number.isFinite(loudResult.integratedLufs)).toBe(true);
    expect(loudResult.integratedLufs).toBeGreaterThan(quietResult.integratedLufs);
    expect(quietResult.recommendedPreampDb).toBeGreaterThan(loudResult.recommendedPreampDb);

    for (const res of [quietResult, loudResult]) {
      expect(res.recommendedPreampDb).toBeGreaterThanOrEqual(AUTO_EQ_PREAMP_MIN_DB);
      expect(res.recommendedPreampDb).toBeLessThanOrEqual(AUTO_EQ_PREAMP_MAX_DB);
      for (const def of EQ_BAND_DEFINITIONS) {
        expect(Number.isFinite(res.bandLevelsDb[def.key])).toBe(true);
        expect(res.autoEqBands[def.key]).toBeGreaterThanOrEqual(AUTO_EQ_BAND_MIN_DB);
        expect(res.autoEqBands[def.key]).toBeLessThanOrEqual(AUTO_EQ_BAND_MAX_DB);
      }
    }

    // Bass-heavy track gets less bass boost (more bass cut) than bright track
    expect(quietResult.autoEqBands.hz60).toBeLessThan(loudResult.autoEqBands.hz60);
    // Bright track gets treble taming relative to bass-heavy track
    expect(loudResult.autoEqBands.hz3600).toBeLessThan(quietResult.autoEqBands.hz3600);
  });

  it("rejects ffconcat and #EXTM3U polyglot playlists masquerading as audio files", async () => {
    const secretFile = path.join(outsideDir, "secret.wav");
    await writeFile(
      secretFile,
      createCompositeToneWav({
        components: [{ frequencyHz: 440, amplitude: 0.3 }],
        durationMs: 1000,
      }),
    );

    const ffconcatPath = path.join(musicDir, "fake-concat.mp3");
    await writeFile(
      ffconcatPath,
      `ffconcat version 1.0\nfile '${secretFile.replaceAll("\\", "/")}'\n`,
      "utf8",
    );

    const hlsPath = path.join(musicDir, "fake-hls.wav");
    await writeFile(
      hlsPath,
      `#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:1.0,\n${secretFile.replaceAll("\\", "/")}\n#EXT-X-ENDLIST\n`,
      "utf8",
    );

    await expect(analyzeTrackAudio(ffconcatPath)).rejects.toMatchObject({
      code: "ANALYSIS_FAILED",
    });
    await expect(analyzeTrackAudio(hlsPath)).rejects.toMatchObject({
      code: "ANALYSIS_FAILED",
    });
  });

  it("enforces LibraryRoot path containment and blocks traversal and symlink escapes in MediaStreamer.analyzeTrackAudio", async () => {
    const streamer = createMediaStreamer({ libraryRoots: [musicRoot] });
    const outsideWav = path.join(outsideDir, "secret.wav");
    await writeFile(
      outsideWav,
      createCompositeToneWav({
        components: [{ frequencyHz: 440, amplitude: 0.3 }],
        durationMs: 1000,
      }),
    );

    // Lexical traversal rejected
    await expect(
      streamer.analyzeTrackAudio({
        id: "track-traversal",
        libraryRootId: musicRoot.id,
        relativePath: "../outside/secret.wav",
      }),
    ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });

    // Symlink escape rejected (when platform permits symlinks)
    const symlinkPath = path.join(musicDir, "escape.wav");
    let symlinkCreated = false;
    try {
      await symlink(outsideWav, symlinkPath);
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows environments may disallow file symlinks.
    }

    if (symlinkCreated) {
      await expect(
        streamer.analyzeTrackAudio({
          id: "track-symlink",
          libraryRootId: musicRoot.id,
          relativePath: "escape.wav",
        }),
      ).rejects.toMatchObject({ code: "PATH_TRAVERSAL" });
    }
  });
});
