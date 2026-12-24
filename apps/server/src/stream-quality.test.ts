import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import { AudioQualityTierSchema, TranscodePrewarmStatusSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

const tempDirs: string[] = [];
const openDatabases: HumDatabase[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

function createToneWavBuffer(frequencyHz = 440, durationMs = 300): Buffer {
  const sampleRate = 22050;
  const numSamples = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const dataByteLength = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataByteLength);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataByteLength, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataByteLength, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * 12000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return buffer;
}

afterEach(async () => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("GET /api/tracks/:id/stream AudioQualityTier & FamilyMode enforcement", () => {
  it("streams quality=direct, quality=high (256k AAC-LC), quality=compact (128k AAC-LC), and iOS Opus fallback", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-quality-music-");
    const cacheDir = await makeTempDir("hum-quality-cache-");

    const wavBytes = createToneWavBuffer(440, 300);
    await writeFile(path.join(musicDir, "lossless.wav"), wavBytes);
    // Real RIFF/WAVE bytes indexed with Opus metadata so FFmpeg demuxes via -format_whitelist.
    await writeFile(path.join(musicDir, "club.opus"), wavBytes);

    const root = db.libraryRoots.create({
      name: "Quality Music",
      path: musicDir,
      kind: "watched",
    });

    const wavTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "lossless.wav",
      contentHash: "sha256:quality-wav-1",
      codec: "PCM",
      bitrateKbps: 352,
      durationSeconds: 0.3,
      sizeBytes: wavBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Lossless Tone",
        artist: "Tier Artist",
        album: "Tier Album",
        albumArtist: "Tier Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const opusTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "club.opus",
      contentHash: "sha256:quality-opus-1",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 0.3,
      sizeBytes: wavBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Club Opus",
        artist: "Tier Artist",
        album: "Tier Album",
        albumArtist: "Tier Artist",
        trackNumber: 2,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const { app } = await createAuthenticatedServerApp({
      db,
      transcodeCacheDir: cacheDir,
    });

    // 1. Direct byte-range passthrough for lossless WAV even with ios=1.
    const directWav = await app.request(`/api/tracks/${wavTrack.id}/stream?quality=direct&ios=1`, {
      headers: { Range: "bytes=0-63" },
    });
    expect(directWav.status).toBe(206);
    expect(directWav.headers.get("X-Hum-Stream-Profile")).toBe("direct");
    expect(directWav.headers.get("X-Hum-Audio-Quality")).toBe("direct");
    expect(directWav.headers.get("Content-Type")).toBe("audio/wav");
    expect(Buffer.from(await directWav.arrayBuffer())).toEqual(wavBytes.subarray(0, 64));

    // 2. High quality (256 kbps AAC-LC) for Opus track (miss -> cached 206 byte-range hit).
    const highOpus = await app.request(`/api/tracks/${opusTrack.id}/stream?quality=high`);
    expect(highOpus.status).toBe(200);
    expect(highOpus.headers.get("X-Hum-Stream-Profile")).toBe("transcoded");
    expect(highOpus.headers.get("X-Hum-Audio-Quality")).toBe("high");
    expect(highOpus.headers.get("X-Hum-Transcode-Cache")).toBe("miss");
    expect(highOpus.headers.get("Accept-Ranges")).toBe("bytes");
    expect(highOpus.headers.get("Content-Type")).toBe("audio/mp4");
    const highBytes = Buffer.from(await highOpus.arrayBuffer());
    expect(highOpus.headers.get("Content-Length")).toBe(String(highBytes.byteLength));
    expect(highBytes.subarray(4, 8).toString("ascii")).toBe("ftyp");

    const highOpusRange = await app.request(`/api/tracks/${opusTrack.id}/stream?quality=high`, {
      headers: { Range: "bytes=0-255" },
    });
    expect(highOpusRange.status).toBe(206);
    expect(highOpusRange.headers.get("X-Hum-Transcode-Cache")).toBe("hit");
    expect(highOpusRange.headers.get("Accept-Ranges")).toBe("bytes");
    expect(highOpusRange.headers.get("Content-Length")).toBe("256");
    expect(highOpusRange.headers.get("Content-Range")).toBe(`bytes 0-255/${highBytes.byteLength}`);
    expect(highOpusRange.headers.get("ETag")).toBe(highOpus.headers.get("ETag"));
    expect(Buffer.from(await highOpusRange.arrayBuffer())).toEqual(highBytes.subarray(0, 256));

    // 3. Compact quality (128 kbps AAC-LC) for Opus track.
    const compactOpus = await app.request(`/api/tracks/${opusTrack.id}/stream?quality=compact`);
    expect(compactOpus.status).toBe(200);
    expect(compactOpus.headers.get("X-Hum-Stream-Profile")).toBe("transcoded");
    expect(compactOpus.headers.get("X-Hum-Audio-Quality")).toBe("compact");
    expect(compactOpus.headers.get("Content-Type")).toBe("audio/mp4");
    expect(compactOpus.headers.get("ETag")).not.toBe(highOpus.headers.get("ETag"));

    // 4. Safe fallback to 'high' (256k AAC-LC) when direct + ios=1 is requested on an .opus track.
    const iosDirectOpus = await app.request(
      `/api/tracks/${opusTrack.id}/stream?quality=direct&ios=1`,
    );
    expect(iosDirectOpus.status).toBe(200);
    expect(iosDirectOpus.headers.get("X-Hum-Stream-Profile")).toBe("transcoded");
    expect(iosDirectOpus.headers.get("X-Hum-Audio-Quality")).toBe("high");
    expect(iosDirectOpus.headers.get("Content-Type")).toBe("audio/mp4");

    // 5. Invalid quality parameter is rejected with 400.
    const invalidQuality = await app.request(`/api/tracks/${wavTrack.id}/stream?quality=ultra`);
    expect(invalidQuality.status).toBe(400);
  });

  it("enforces fail-closed FamilyMode variant rules across every AudioQualityTier", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-quality-family-music-");
    const cacheDir = await makeTempDir("hum-quality-family-cache-");
    const cleanVariantsDir = await makeTempDir("hum-quality-family-clean-");
    await mkdir(cleanVariantsDir, { recursive: true });

    const explicitBytes = createToneWavBuffer(440, 250);
    const cleanBytes = createToneWavBuffer(880, 250);
    await writeFile(path.join(musicDir, "explicit.wav"), explicitBytes);
    await writeFile(path.join(musicDir, "clean.wav"), cleanBytes);

    const root = db.libraryRoots.create({
      name: "Family Quality Music",
      path: musicDir,
      kind: "watched",
    });

    const explicitTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "explicit.wav",
      contentHash: "sha256:explicit-tier-1",
      codec: "PCM",
      bitrateKbps: 352,
      durationSeconds: 0.25,
      sizeBytes: explicitBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Explicit Track",
        artist: "Tier Artist",
        album: "Tier Album",
        albumArtist: "Tier Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["hip-hop"],
      },
    });
    db.tracks.setContentRating(explicitTrack.id, "explicit", "manual");

    const cleanTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "clean.wav",
      contentHash: "sha256:clean-tier-1",
      codec: "PCM",
      bitrateKbps: 352,
      durationSeconds: 0.25,
      sizeBytes: cleanBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Explicit Track (Clean)",
        artist: "Tier Artist",
        album: "Tier Album",
        albumArtist: "Tier Artist",
        trackNumber: 2,
        year: 2026,
        genres: ["hip-hop"],
      },
    });
    db.tracks.setContentRating(cleanTrack.id, "clean", "manual");

    const { app } = await createAuthenticatedServerApp({
      db,
      transcodeCacheDir: cacheDir,
      cleanVariantsDir,
    });

    // Enable FamilyMode for the active profile.
    const patchRes = await app.request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ familyMode: true }),
    });
    expect(patchRes.status).toBe(200);

    // Without a CleanVariant, every AudioQualityTier must fail closed (403 in FamilyMode, 404 for ?variant=clean).
    for (const quality of AudioQualityTierSchema.options) {
      const blocked = await app.request(
        `/api/tracks/${explicitTrack.id}/stream?quality=${quality}`,
      );
      expect(blocked.status).toBe(403);

      const missingClean = await app.request(
        `/api/tracks/${explicitTrack.id}/stream?quality=${quality}&variant=clean`,
      );
      expect(missingClean.status).toBe(404);

      const blockedPrewarm = await app.request(
        `/api/tracks/${explicitTrack.id}/prewarm?quality=${quality}`,
        { method: "POST" },
      );
      expect(blockedPrewarm.status).toBe(403);

      const missingCleanPrewarm = await app.request(
        `/api/tracks/${explicitTrack.id}/prewarm?quality=${quality}&variant=clean`,
        { method: "POST" },
      );
      expect(missingCleanPrewarm.status).toBe(404);
    }

    // Link CleanVariant: every AudioQualityTier now streams and prewarms the clean counterpart with X-Hum-Audio-Variant: clean.
    db.cleanVariants.setVariant(explicitTrack.id, {
      kind: "linked_track",
      linkedTrackId: cleanTrack.id,
    });

    for (const quality of AudioQualityTierSchema.options) {
      const prewarmRes = await app.request(
        `/api/tracks/${explicitTrack.id}/prewarm?quality=${quality}`,
        { method: "POST" },
      );
      expect([200, 202]).toContain(prewarmRes.status);
      expect(prewarmRes.headers.get("X-Hum-Audio-Variant")).toBe("clean");
      expect(prewarmRes.headers.get("X-Hum-Audio-Quality")).toBe(quality);
      expect(prewarmRes.headers.get("Cache-Control")).toBe("no-store");

      const swapped = await app.request(
        `/api/tracks/${explicitTrack.id}/stream?quality=${quality}`,
      );
      expect(swapped.status).toBe(200);
      expect(swapped.headers.get("X-Hum-Audio-Variant")).toBe("clean");
      expect(swapped.headers.get("X-Hum-Audio-Quality")).toBe(quality);
      if (quality === "direct") {
        expect(Buffer.from(await swapped.arrayBuffer())).toEqual(cleanBytes);
      } else {
        // Verify original vs clean variants never collide in TranscodeCache (distinct ETags & bytes).
        const originalRes = await app.request(
          `/api/tracks/${explicitTrack.id}/stream?quality=${quality}&variant=original`,
        );
        expect(originalRes.status).toBe(200);
        expect(originalRes.headers.get("X-Hum-Audio-Variant")).toBe("original");
        expect(originalRes.headers.get("ETag")).not.toBe(swapped.headers.get("ETag"));
        const swappedBuf = Buffer.from(await swapped.arrayBuffer());
        const originalBuf = Buffer.from(await originalRes.arrayBuffer());
        expect(swappedBuf.equals(originalBuf)).toBe(false);
      }
    }
  });

  it("enforces authentication and sliding-window rate limiting on POST /api/tracks/:id/prewarm", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-prewarm-rl-music-");
    const cacheDir = await makeTempDir("hum-prewarm-rl-cache-");

    const wavBytes = createToneWavBuffer(440, 200);
    await writeFile(path.join(musicDir, "rate.opus"), wavBytes);

    const root = db.libraryRoots.create({
      name: "Rate Music",
      path: musicDir,
      kind: "watched",
    });

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "rate.opus",
      contentHash: "sha256:rate-opus-1",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 0.2,
      sizeBytes: wavBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Rate Track",
        artist: "Rate Artist",
        album: "Rate Album",
        albumArtist: "Rate Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    let nowMs = 1_700_000_000_000;
    const { app, rawApp, mediaStreamer } = await createAuthenticatedServerApp({
      db,
      transcodeCacheDir: cacheDir,
      prewarmRateLimit: {
        maxAttempts: 2,
        windowMs: 60_000,
        now: () => nowMs,
      },
    });

    // Unauthenticated requests are rejected with 401 before touching the rate limiter or FFmpeg.
    const unauth = await rawApp.request(`/api/tracks/${track.id}/prewarm?quality=high`, {
      method: "POST",
    });
    expect(unauth.status).toBe(401);

    const first = await app.request(`/api/tracks/${track.id}/prewarm?quality=high`, {
      method: "POST",
    });
    expect([200, 202]).toContain(first.status);

    await mediaStreamer.waitForPrewarms();

    const second = await app.request(`/api/tracks/${track.id}/prewarm?quality=high`, {
      method: "POST",
    });
    expect(second.status).toBe(200);

    // Third request inside window fails with 429 + Retry-After even if X-Forwarded-For is spoofed.
    const limited = await app.request(`/api/tracks/${track.id}/prewarm?quality=high`, {
      method: "POST",
      headers: { "X-Forwarded-For": "203.0.113.99" },
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(limited.headers.get("Cache-Control")).toBe("no-store");

    // Once the window advances, prewarm succeeds again.
    nowMs += 61_000;
    const recovered = await app.request(`/api/tracks/${track.id}/prewarm?quality=high`, {
      method: "POST",
    });
    expect(recovered.status).toBe(200);
  });

  it("streams live progressive ADTS AAC on cold miss (?mode=progressive), populates cache asynchronously, and enforces FamilyMode fail-closed", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-prog-music-");
    const cacheDir = await makeTempDir("hum-prog-cache-");

    const opusBytes = createToneWavBuffer(440, 400);
    const cleanBytes = createToneWavBuffer(880, 400);
    await writeFile(path.join(musicDir, "progressive.opus"), opusBytes);
    await writeFile(path.join(musicDir, "explicit.opus"), opusBytes);
    await writeFile(path.join(musicDir, "clean.opus"), cleanBytes);

    const root = db.libraryRoots.create({
      name: "Progressive Music",
      path: musicDir,
      kind: "watched",
    });

    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "progressive.opus",
      contentHash: "sha256:prog-opus-1",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 0.4,
      sizeBytes: opusBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Progressive Track",
        artist: "Stream Artist",
        album: "Stream Album",
        albumArtist: "Stream Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const explicitTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "explicit.opus",
      contentHash: "sha256:prog-explicit-1",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 0.4,
      sizeBytes: opusBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Explicit Progressive",
        artist: "Stream Artist",
        album: "Stream Album",
        albumArtist: "Stream Artist",
        trackNumber: 2,
        year: 2026,
        genres: ["hip-hop"],
      },
    });
    db.tracks.setContentRating(explicitTrack.id, "explicit", "manual");

    const cleanTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "clean.opus",
      contentHash: "sha256:prog-clean-1",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 0.4,
      sizeBytes: cleanBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Explicit Progressive (Clean)",
        artist: "Stream Artist",
        album: "Stream Album",
        albumArtist: "Stream Artist",
        trackNumber: 3,
        year: 2026,
        genres: ["hip-hop"],
      },
    });
    db.tracks.setContentRating(cleanTrack.id, "clean", "manual");

    const { app, mediaStreamer } = await createAuthenticatedServerApp({
      db,
      transcodeCacheDir: cacheDir,
    });

    // 1. Cold miss with ?mode=progressive returns live ADTS AAC immediately.
    const liveRes = await app.request(
      `/api/tracks/${track.id}/stream?quality=high&mode=progressive`,
    );
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("Content-Type")).toBe("audio/aac");
    expect(liveRes.headers.get("X-Hum-Stream-Profile")).toBe("transcoded");
    expect(liveRes.headers.get("X-Hum-Audio-Quality")).toBe("high");
    expect(liveRes.headers.get("X-Hum-Audio-Variant")).toBe("original");
    expect(liveRes.headers.get("X-Hum-Transcode-Cache")).toBe("live-stream");
    expect(liveRes.headers.get("Accept-Ranges")).toBe("none");
    const liveBuf = Buffer.from(await liveRes.arrayBuffer());
    expect(liveBuf.byteLength).toBeGreaterThan(500);
    expect(liveBuf[0]).toBe(0xff);
    expect((liveBuf[1] ?? 0) & 0xf0).toBe(0xf0);

    // 2. Background +faststart M4A cache populates; next ?mode=progressive request is an instant cached hit!
    await mediaStreamer.waitForPrewarms();
    const hitRes = await app.request(
      `/api/tracks/${track.id}/stream?quality=high&mode=progressive`,
    );
    expect(hitRes.status).toBe(200);
    expect(hitRes.headers.get("Content-Type")).toBe("audio/mp4");
    expect(hitRes.headers.get("X-Hum-Transcode-Cache")).toBe("hit");
    expect(hitRes.headers.get("Accept-Ranges")).toBe("bytes");
    const hitBuf = Buffer.from(await hitRes.arrayBuffer());
    expect(hitBuf.subarray(4, 8).toString("ascii")).toBe("ftyp");

    // 3. Invalid mode parameter fails closed with 400.
    const badMode = await app.request(`/api/tracks/${track.id}/stream?mode=invalid`);
    expect(badMode.status).toBe(400);

    // 4. FamilyMode fails closed on ?mode=progressive for un-cleaned explicit tracks.
    await app.request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ familyMode: true }),
    });

    const blockedFamily = await app.request(
      `/api/tracks/${explicitTrack.id}/stream?quality=high&mode=progressive`,
    );
    expect(blockedFamily.status).toBe(403);

    const missingClean = await app.request(
      `/api/tracks/${explicitTrack.id}/stream?quality=high&variant=clean&mode=progressive`,
    );
    expect(missingClean.status).toBe(404);

    // Link clean variant -> progressive stream serves clean variant with strict variant isolation.
    db.cleanVariants.setVariant(explicitTrack.id, {
      kind: "linked_track",
      linkedTrackId: cleanTrack.id,
    });
    const cleanLive = await app.request(
      `/api/tracks/${explicitTrack.id}/stream?quality=high&mode=progressive`,
    );
    expect(cleanLive.status).toBe(200);
    expect(cleanLive.headers.get("X-Hum-Audio-Variant")).toBe("clean");
    expect(cleanLive.headers.get("X-Hum-Transcode-Cache")).toBe("live-stream");
    expect(cleanLive.headers.get("Content-Type")).toBe("audio/aac");
    await cleanLive.arrayBuffer();
    await mediaStreamer.waitForPrewarms();

    // Original explicit stream must still miss its own variant cache (zero clean/original collision).
    const origLive = await app.request(
      `/api/tracks/${explicitTrack.id}/stream?quality=high&variant=original&mode=progressive`,
    );
    expect(origLive.status).toBe(200);
    expect(origLive.headers.get("X-Hum-Audio-Variant")).toBe("original");
    expect(origLive.headers.get("X-Hum-Transcode-Cache")).toBe("live-stream");
    await origLive.arrayBuffer();
    await mediaStreamer.waitForPrewarms();
  });

  it("pre-warms transcode-eligible library tracks via TranscodePrewarmRunner admin endpoints, reports accurate progress, and cancels cleanly", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-batch-prewarm-music-");
    const cacheDir = await makeTempDir("hum-batch-prewarm-cache-");

    const wavBytes = createToneWavBuffer(440, 250);
    await writeFile(path.join(musicDir, "native.wav"), wavBytes);
    await writeFile(path.join(musicDir, "one.opus"), wavBytes);
    await writeFile(path.join(musicDir, "two.opus"), wavBytes);
    await writeFile(path.join(musicDir, "three.opus"), wavBytes);

    const root = db.libraryRoots.create({
      name: "Batch Prewarm Music",
      path: musicDir,
      kind: "watched",
    });

    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "native.wav",
      contentHash: "sha256:batch-native-wav",
      codec: "PCM",
      bitrateKbps: 352,
      durationSeconds: 0.25,
      sizeBytes: wavBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Native WAV",
        artist: "Prewarm Artist",
        album: "Prewarm Album",
        albumArtist: "Prewarm Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["ambient"],
      },
    });

    for (const [idx, name] of ["one.opus", "two.opus", "three.opus"].entries()) {
      db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: name,
        contentHash: `sha256:batch-opus-${idx + 1}`,
        codec: "Opus",
        bitrateKbps: 128,
        durationSeconds: 0.25,
        sizeBytes: wavBytes.byteLength,
        mtimeMs: 1_700_000_000_000,
        metadata: {
          title: `Opus ${idx + 1}`,
          artist: "Prewarm Artist",
          album: "Prewarm Album",
          albumArtist: "Prewarm Artist",
          trackNumber: idx + 2,
          year: 2026,
          genres: ["electronic"],
        },
      });
    }

    const { app, transcodePrewarmRunner } = await createAuthenticatedServerApp({
      db,
      transcodeCacheDir: cacheDir,
      transcodePrewarmConcurrency: 1,
    });

    // 1. Initial idle status reports only the 3 .opus tracks (skipping iOS-native WAV).
    const initialRes = await app.request("/api/admin/transcode-cache/status");
    expect(initialRes.status).toBe(200);
    expect(initialRes.headers.get("Cache-Control")).toBe("no-store");
    const initialJson = (await initialRes.json()) as { status: unknown };
    const initialStatus = TranscodePrewarmStatusSchema.parse(initialJson.status);
    expect(initialStatus.state).toBe("idle");
    expect(initialStatus.qualityTier).toBe("high");
    expect(initialStatus.totalTracks).toBe(3);
    expect(initialStatus.cachedTracks).toBe(0);
    expect(initialStatus.remainingTracks).toBe(3);
    expect(initialStatus.cacheSizeBytes).toBe(0);

    // 2. Start batch pre-warm -> 202 running, then cancel cleanly.
    const startRes = await app.request("/api/admin/transcode-cache/prewarm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quality: "high" }),
    });
    expect([200, 202]).toContain(startRes.status);
    expect(startRes.headers.get("Cache-Control")).toBe("no-store");

    const cancelRes = await app.request("/api/admin/transcode-cache/cancel", {
      method: "POST",
    });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.headers.get("Cache-Control")).toBe("no-store");
    const cancelJson = (await cancelRes.json()) as { status: unknown };
    const cancelStatus = TranscodePrewarmStatusSchema.parse(cancelJson.status);
    expect(["cancelled", "completed"]).toContain(cancelStatus.state);
    await transcodePrewarmRunner.waitForIdle();

    // 3. Resume pre-warm to completion -> all 3 .opus tracks cached with non-zero bytes.
    const resumeRes = await app.request("/api/admin/transcode-cache/prewarm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quality: "high" }),
    });
    expect([200, 202]).toContain(resumeRes.status);
    await transcodePrewarmRunner.waitForIdle();

    const finalRes = await app.request("/api/admin/transcode-cache/status");
    expect(finalRes.status).toBe(200);
    const finalJson = (await finalRes.json()) as { status: unknown };
    const finalStatus = TranscodePrewarmStatusSchema.parse(finalJson.status);
    expect(finalStatus.state).toBe("completed");
    expect(finalStatus.totalTracks).toBe(3);
    expect(finalStatus.cachedTracks).toBe(3);
    expect(finalStatus.remainingTracks).toBe(0);
    expect(finalStatus.failedInBatch).toBe(0);
    expect(finalStatus.cacheSizeBytes).toBeGreaterThan(1500);
    expect(finalStatus.maxCacheBytes).toBeGreaterThan(finalStatus.cacheSizeBytes);
  });

  it("yields background TranscodePrewarmRunner workers while an interactive live stream is active and resumes once idle", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-yield-music-");
    const cacheDir = await makeTempDir("hum-yield-cache-");

    const longWav = createToneWavBuffer(440, 3000);
    const shortWav = createToneWavBuffer(660, 250);
    await writeFile(path.join(musicDir, "interactive.opus"), longWav);
    await writeFile(path.join(musicDir, "queued.opus"), shortWav);

    const root = db.libraryRoots.create({
      name: "Yield Music",
      path: musicDir,
      kind: "watched",
    });

    const interactiveTrack = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "interactive.opus",
      contentHash: "sha256:yield-interactive",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 3.0,
      sizeBytes: longWav.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Interactive Live",
        artist: "Yield Artist",
        album: "Yield Album",
        albumArtist: "Yield Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "queued.opus",
      contentHash: "sha256:yield-queued",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 0.25,
      sizeBytes: shortWav.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Queued Prewarm",
        artist: "Yield Artist",
        album: "Yield Album",
        albumArtist: "Yield Artist",
        trackNumber: 2,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const { mediaStreamer, transcodePrewarmRunner } = await createAuthenticatedServerApp({
      db,
      transcodeCacheDir: cacheDir,
      transcodePrewarmConcurrency: 1,
    });

    // Open an interactive live stream and hold it open so hasActiveInteractiveWork() is true.
    const abortController = new AbortController();
    const liveStream = await mediaStreamer.openStream({
      track: interactiveTrack,
      requestedQuality: "high",
      mode: "progressive",
      signal: abortController.signal,
    });
    expect(liveStream.liveStream).toBe(true);
    expect(mediaStreamer.hasActiveInteractiveWork()).toBe(true);

    // Start background pre-warmer: workers must yield while interactive stream is active.
    const started = await transcodePrewarmRunner.start({ quality: "high" });
    expect(started.state).toBe("running");

    // Briefly pause and confirm the batch is still waiting (not starving interactive playback).
    await new Promise((resolve) => setTimeout(resolve, 60));
    const whileActive = await transcodePrewarmRunner.getStatus("high");
    expect(whileActive.state).toBe("running");

    // End the interactive live stream -> pre-warmer resumes and finishes all remaining tracks.
    abortController.abort();
    await mediaStreamer.waitForInteractiveIdle();
    await transcodePrewarmRunner.waitForIdle();

    const completed = await transcodePrewarmRunner.getStatus("high");
    expect(completed.state).toBe("completed");
    expect(completed.totalTracks).toBe(2);
    expect(completed.cachedTracks).toBe(2);
    expect(completed.remainingTracks).toBe(0);
  });

  it("cancels TranscodePrewarmRunner cleanly even when cancel() arrives while start() is scanning targets", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-cancel-race-music-");
    const cacheDir = await makeTempDir("hum-cancel-race-cache-");
    const wav = createToneWavBuffer(440, 250);
    await writeFile(path.join(musicDir, "race.opus"), wav);

    const root = db.libraryRoots.create({
      name: "Race Music",
      path: musicDir,
      kind: "watched",
    });
    db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "race.opus",
      contentHash: "sha256:cancel-race",
      codec: "Opus",
      bitrateKbps: 128,
      durationSeconds: 0.25,
      sizeBytes: wav.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Cancel Race",
        artist: "Race Artist",
        album: "Race Album",
        albumArtist: "Race Artist",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const { transcodePrewarmRunner } = await createAuthenticatedServerApp({
      db,
      transcodeCacheDir: cacheDir,
      transcodePrewarmConcurrency: 1,
    });

    // Fire start() and cancel() concurrently without awaiting start() first so cancel() hits during inspectTargets().
    const startPromise = transcodePrewarmRunner.start({ quality: "high" });
    const cancelStatus = await transcodePrewarmRunner.cancel();
    const startStatus = await startPromise;
    await transcodePrewarmRunner.waitForIdle();

    expect(cancelStatus.state).toBe("cancelled");
    expect(startStatus.state).toBe("cancelled");

    const afterStatus = await transcodePrewarmRunner.getStatus("high");
    expect(afterStatus.state).toBe("cancelled");
    expect(afterStatus.cachedTracks).toBe(0);
    expect(afterStatus.remainingTracks).toBe(1);
  });
});
