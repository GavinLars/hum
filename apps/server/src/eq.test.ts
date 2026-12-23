import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type HumDatabase, openHumDatabase } from "@hum/db";
import {
  AudioAnalysisBatchStatusSchema,
  AudioFeaturesStatusSchema,
  EstimateMissingAudioFeaturesResultSchema,
  ListeningProfileSchema,
  TrackAudioAnalysisSchema,
  TrackEqOverrideSchema,
} from "@hum/domain";
import { createMediaStreamer } from "@hum/media-streamer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

const openDbs: HumDatabase[] = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createToneWav(frequencyHz: number, amplitude: number, durationMs = 1000): Buffer {
  const sampleRate = 44100;
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const dataByteLength = numSamples * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataByteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataByteLength, 40);

  const pcm = Buffer.alloc(dataByteLength);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.max(
      -32767,
      Math.min(
        32767,
        Math.round(Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * amplitude * 32767),
      ),
    );
    pcm.writeInt16LE(sample, i * 2);
  }
  return Buffer.concat([header, pcm]);
}

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDbs.push(db);
  return db;
}

const ProfilesListSchema = z.strictObject({
  items: z.array(ListeningProfileSchema),
});

const ProfileEnvelopeSchema = z.strictObject({
  profile: ListeningProfileSchema,
});

const TrackEqEnvelopeSchema = z.strictObject({
  override: TrackEqOverrideSchema.nullable(),
});

const TrackAudioAnalysisEnvelopeSchema = z.strictObject({
  analysis: TrackAudioAnalysisSchema.nullable(),
});

const AudioAnalysisBatchStatusEnvelopeSchema = z.strictObject({
  status: AudioAnalysisBatchStatusSchema,
});

const AudioFeaturesStatusEnvelopeSchema = z.strictObject({
  status: AudioFeaturesStatusSchema,
});

const EstimateMissingAudioFeaturesEnvelopeSchema = z.strictObject({
  result: EstimateMissingAudioFeaturesResultSchema,
});

afterEach(async () => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("@hum/server EQ API routes", () => {
  it("lists seeded ListeningProfiles and supports custom profile CRUD", async () => {
    const db = openTestDb();
    const { app } = await createAuthenticatedServerApp({ db });

    const listRes = await app.request("/api/eq/profiles");
    expect(listRes.status).toBe(200);
    const listed = ProfilesListSchema.parse(await listRes.json());
    expect(listed.items.map((p) => p.name)).toEqual([
      "Flat",
      "Car",
      "Over-Ear Headphones",
      "AirPods / Earbuds",
      "Phone Speaker",
      "Bluetooth Speaker",
      "Desktop",
    ]);

    // Create custom profile
    const createRes = await app.request("/api/eq/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Studio IEMs",
        bands: { hz60: 2.5, hz230: -0.5, hz910: 0, hz3600: 1.5, hz14000: 2 },
        preampDb: -1,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ProfileEnvelopeSchema.parse(await createRes.json()).profile;
    expect(created.name).toBe("Studio IEMs");
    expect(created.isBuiltIn).toBe(false);

    // Duplicate name rejected with 409
    const dupRes = await app.request("/api/eq/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "studio iems",
        bands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
      }),
    });
    expect(dupRes.status).toBe(409);

    // Out-of-range gain rejected with 400
    const invalidRes = await app.request("/api/eq/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Too Loud",
        bands: { hz60: 15, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
      }),
    });
    expect(invalidRes.status).toBe(400);

    // Update custom profile
    const patchRes = await app.request(`/api/eq/profiles/${encodeURIComponent(created.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Studio Reference",
        bands: { hz60: 1, hz230: 0, hz910: 0.5, hz3600: 2, hz14000: 1.5 },
        preampDb: -0.5,
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = ProfileEnvelopeSchema.parse(await patchRes.json()).profile;
    expect(patched.name).toBe("Studio Reference");
    expect(patched.bands.hz3600).toBe(2);

    // Built-in profile bands can be tuned, but deleting or renaming is 409
    const tuneBuiltInRes = await app.request("/api/eq/profiles/builtin-car", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bands: { hz60: 4.5, hz230: -2, hz910: 1, hz3600: 2.5, hz14000: 2 },
        preampDb: -2,
      }),
    });
    expect(tuneBuiltInRes.status).toBe(200);
    expect(ProfileEnvelopeSchema.parse(await tuneBuiltInRes.json()).profile.bands.hz60).toBe(4.5);

    const renameBuiltInRes = await app.request("/api/eq/profiles/builtin-car", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Truck" }),
    });
    expect(renameBuiltInRes.status).toBe(409);

    const deleteBuiltInRes = await app.request("/api/eq/profiles/builtin-car", {
      method: "DELETE",
    });
    expect(deleteBuiltInRes.status).toBe(409);

    // Delete custom profile
    const deleteRes = await app.request(`/api/eq/profiles/${encodeURIComponent(created.id)}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(204);

    // Deleting missing profile returns 404
    const missingDeleteRes = await app.request(
      `/api/eq/profiles/${encodeURIComponent(created.id)}`,
      {
        method: "DELETE",
      },
    );
    expect(missingDeleteRes.status).toBe(404);
  });

  it("saves, reads, updates, and resets per-track EQ overrides", async () => {
    const db = openTestDb();
    const root = db.libraryRoots.create({
      name: "Music",
      path: "/music",
      kind: "watched",
    });
    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "jazz/night.mp3",
      contentHash: "hash-night",
      codec: "mp3",
      bitrateKbps: 320,
      durationSeconds: 240,
      sizeBytes: 5_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Night Train",
        artist: "Blue Note Quartet",
        album: "After Hours",
        albumArtist: "Blue Note Quartet",
        trackNumber: 2,
        year: 2024,
        genres: ["jazz"],
      },
    });
    const { app } = await createAuthenticatedServerApp({ db });

    // Initial GET returns null override
    const initialRes = await app.request(`/api/tracks/${encodeURIComponent(track.id)}/eq`);
    expect(initialRes.status).toBe(200);
    expect(TrackEqEnvelopeSchema.parse(await initialRes.json())).toEqual({ override: null });

    // PUT creates override
    const putRes = await app.request(`/api/tracks/${encodeURIComponent(track.id)}/eq`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bands: { hz60: 3, hz230: -1.5, hz910: 0.5, hz3600: 1, hz14000: 2 },
        preampDb: -1.5,
      }),
    });
    expect(putRes.status).toBe(200);
    const saved = TrackEqEnvelopeSchema.parse(await putRes.json()).override;
    expect(saved?.trackId).toBe(track.id);
    expect(saved?.bands.hz60).toBe(3);
    expect(saved?.preampDb).toBe(-1.5);

    // GET reads persisted override
    const afterPutRes = await app.request(`/api/tracks/${encodeURIComponent(track.id)}/eq`);
    expect(afterPutRes.status).toBe(200);
    expect(TrackEqEnvelopeSchema.parse(await afterPutRes.json()).override).toEqual(saved);

    // Out-of-range PUT rejected with 400
    const badPutRes = await app.request(`/api/tracks/${encodeURIComponent(track.id)}/eq`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bands: { hz60: -15, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
        preampDb: 0,
      }),
    });
    expect(badPutRes.status).toBe(400);

    // DELETE resets override cleanly (204)
    const delRes = await app.request(`/api/tracks/${encodeURIComponent(track.id)}/eq`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(204);

    const afterDelRes = await app.request(`/api/tracks/${encodeURIComponent(track.id)}/eq`);
    expect(afterDelRes.status).toBe(200);
    expect(TrackEqEnvelopeSchema.parse(await afterDelRes.json())).toEqual({ override: null });

    // Unknown track returns 404 across GET/PUT/DELETE
    expect((await app.request("/api/tracks/missing-track/eq")).status).toBe(404);
    expect(
      (
        await app.request("/api/tracks/missing-track/eq", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            bands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
            preampDb: 0,
          }),
        })
      ).status,
    ).toBe(404);
    expect((await app.request("/api/tracks/missing-track/eq", { method: "DELETE" })).status).toBe(
      404,
    );
  });

  it("analyzes a track read-only via FFmpeg, caches the result in SQLite, and serves idempotent GET/POST responses", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-eq-analysis-");
    await mkdir(musicDir, { recursive: true });
    const wavBytes = createToneWav(440, 0.25, 1000);
    await writeFile(path.join(musicDir, "signal.wav"), wavBytes);

    const root = db.libraryRoots.create({
      name: "Music",
      path: musicDir,
      kind: "watched",
    });
    const track = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "signal.wav",
      contentHash: "hash-signal",
      codec: "wav",
      bitrateKbps: 705,
      durationSeconds: 1,
      sizeBytes: wavBytes.byteLength,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Signal",
        artist: "Test Tone",
        album: "Calibration",
        albumArtist: "Test Tone",
        trackNumber: 1,
        year: 2026,
        genres: ["electronic"],
      },
    });

    const realStreamer = createMediaStreamer({
      libraryRoots: (id) => db.libraryRoots.getById(id),
    });
    const analyzeSpy = vi.spyOn(realStreamer, "analyzeTrackAudio");
    const { app } = await createAuthenticatedServerApp({ db, mediaStreamer: realStreamer });

    // Unknown track returns 404 on GET and POST
    expect((await app.request("/api/tracks/no-such-track/audio-analysis")).status).toBe(404);
    expect(
      (await app.request("/api/tracks/no-such-track/audio-analysis", { method: "POST" })).status,
    ).toBe(404);

    // Initial GET returns null before analysis
    const initialGet = await app.request(
      `/api/tracks/${encodeURIComponent(track.id)}/audio-analysis`,
    );
    expect(initialGet.status).toBe(200);
    expect(TrackAudioAnalysisEnvelopeSchema.parse(await initialGet.json())).toEqual({
      analysis: null,
    });

    // First POST runs FFmpeg once and caches in SQLite
    const firstPost = await app.request(
      `/api/tracks/${encodeURIComponent(track.id)}/audio-analysis`,
      { method: "POST" },
    );
    expect(firstPost.status).toBe(200);
    const firstAnalysis = TrackAudioAnalysisEnvelopeSchema.parse(await firstPost.json()).analysis;
    expect(firstAnalysis).not.toBeNull();
    expect(firstAnalysis?.trackId).toBe(track.id);
    expect(Number.isFinite(firstAnalysis?.integratedLufs)).toBe(true);
    expect(analyzeSpy).toHaveBeenCalledTimes(1);

    // Second POST is idempotent and returns cached SQLite row without spawning FFmpeg again
    const secondPost = await app.request(
      `/api/tracks/${encodeURIComponent(track.id)}/audio-analysis`,
      { method: "POST" },
    );
    expect(secondPost.status).toBe(200);
    const secondAnalysis = TrackAudioAnalysisEnvelopeSchema.parse(await secondPost.json()).analysis;
    expect(secondAnalysis).toEqual(firstAnalysis);
    expect(analyzeSpy).toHaveBeenCalledTimes(1);

    // Subsequent GET returns cached analysis
    const cachedGet = await app.request(
      `/api/tracks/${encodeURIComponent(track.id)}/audio-analysis`,
    );
    expect(cachedGet.status).toBe(200);
    expect(TrackAudioAnalysisEnvelopeSchema.parse(await cachedGet.json()).analysis).toEqual(
      firstAnalysis,
    );

    // Explicit force: true recomputes via FFmpeg
    const forcedPost = await app.request(
      `/api/tracks/${encodeURIComponent(track.id)}/audio-analysis`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      },
    );
    expect(forcedPost.status).toBe(200);
    expect(analyzeSpy).toHaveBeenCalledTimes(2);
  });

  it("runs bounded concurrency-2 library batch analysis and reports progress status cleanly", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-eq-batch-");
    await mkdir(musicDir, { recursive: true });
    const root = db.libraryRoots.create({
      name: "Batch Music",
      path: musicDir,
      kind: "watched",
    });

    const trackIds: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const track = db.tracks.upsertTrack({
        libraryRootId: root.id,
        relativePath: `track-${i}.wav`,
        contentHash: `hash-batch-${i}`,
        codec: "wav",
        bitrateKbps: 705,
        durationSeconds: 1,
        sizeBytes: 1000,
        mtimeMs: 1_700_000_000_000,
        metadata: {
          title: `Batch Track ${i}`,
          artist: "Batch Artist",
          album: "Batch Album",
          albumArtist: "Batch Artist",
          trackNumber: i,
          year: 2026,
          genres: ["ambient"],
        },
      });
      trackIds.push(track.id);
    }

    let inFlight = 0;
    let peakConcurrency = 0;
    const baseStreamer = createMediaStreamer({
      libraryRoots: (id) => db.libraryRoots.getById(id),
    });
    const mockedStreamer = {
      ...baseStreamer,
      async analyzeTrackAudio(track: { readonly id: string; readonly relativePath: string }) {
        inFlight += 1;
        peakConcurrency = Math.max(peakConcurrency, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 15));
          if (track.relativePath === "track-4.wav") {
            throw new Error("Simulated corrupt audio file");
          }
          return {
            integratedLufs: -16.5,
            recommendedPreampDb: 2.5,
            autoEqBands: { hz60: 1, hz230: 0.2, hz910: 0, hz3600: -0.3, hz14000: -0.9 },
            bandLevelsDb: { hz60: -22, hz230: -20, hz910: -20, hz3600: -19, hz14000: -18 },
          };
        } finally {
          inFlight -= 1;
        }
      },
    };

    const { app, audioAnalysisRunner } = await createAuthenticatedServerApp({
      db,
      mediaStreamer: mockedStreamer,
    });

    // Initial idle status shows all 4 tracks unanalyzed
    const idleRes = await app.request("/api/eq/analyze-library/status");
    expect(idleRes.status).toBe(200);
    const idleStatus = AudioAnalysisBatchStatusEnvelopeSchema.parse(await idleRes.json()).status;
    expect(idleStatus.state).toBe("idle");
    expect(idleStatus.totalTracks).toBe(4);
    expect(idleStatus.analyzedTracks).toBe(0);
    expect(idleStatus.unanalyzedTracks).toBe(4);

    // Trigger batch analysis (202 running) and confirm second immediate POST is idempotent
    const startRes = await app.request("/api/eq/analyze-library", { method: "POST" });
    expect(startRes.status).toBe(202);
    const runningStatus = AudioAnalysisBatchStatusEnvelopeSchema.parse(
      await startRes.json(),
    ).status;
    expect(runningStatus.state).toBe("running");

    const duplicateStartRes = await app.request("/api/eq/analyze-library", { method: "POST" });
    expect(duplicateStartRes.status).toBe(202);

    await audioAnalysisRunner.waitForIdle();

    expect(peakConcurrency).toBeLessThanOrEqual(2);
    expect(peakConcurrency).toBe(2);

    const doneRes = await app.request("/api/eq/analyze-library/status");
    expect(doneRes.status).toBe(200);
    const doneStatus = AudioAnalysisBatchStatusEnvelopeSchema.parse(await doneRes.json()).status;
    expect(doneStatus.state).toBe("completed");
    expect(doneStatus.totalTracks).toBe(4);
    expect(doneStatus.analyzedTracks).toBe(3);
    expect(doneStatus.unanalyzedTracks).toBe(1);
    expect(doneStatus.processedInBatch).toBe(3);
    expect(doneStatus.failedInBatch).toBe(1);
    expect(doneStatus.activeTracks).toBe(0);
    expect(doneStatus.queuedTracks).toBe(0);
    expect(doneStatus.finishedAt).not.toBeNull();

    // First 3 tracks are cached in SQLite
    for (const id of trackIds.slice(0, 3)) {
      expect(db.eq.getTrackAudioAnalysis(id)).not.toBeNull();
    }
  });

  it("reports AudioFeatures status, estimates missing tracks, and preserves python_dsp rows across forced re-analysis", async () => {
    const db = openTestDb();
    const musicDir = await makeTempDir("hum-audio-features-");
    await mkdir(musicDir, { recursive: true });
    await writeFile(path.join(musicDir, "tone.wav"), createToneWav(440, 0.35, 1000));

    const root = db.libraryRoots.create({
      name: "Features Music",
      path: musicDir,
      kind: "watched",
    });

    const trackWithFile = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "tone.wav",
      contentHash: "hash-tone-af",
      codec: "wav",
      bitrateKbps: 705,
      durationSeconds: 185,
      sizeBytes: 1000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Pulse Tone",
        artist: "Synth Lab",
        album: "Tests",
        albumArtist: "Synth Lab",
        trackNumber: 1,
        year: 2026,
        genres: ["EDM"],
      },
    });

    const trackAmbient = db.tracks.upsertTrack({
      libraryRootId: root.id,
      relativePath: "ambient.opus",
      contentHash: "hash-amb-af",
      codec: "opus",
      bitrateKbps: 160,
      durationSeconds: 450,
      sizeBytes: 5_000_000,
      mtimeMs: 1_700_000_000_000,
      metadata: {
        title: "Night Mist",
        artist: "Drift",
        album: "Horizon",
        albumArtist: "Drift",
        trackNumber: 1,
        year: 2026,
        genres: ["Ambient"],
      },
    });

    const { app } = await createAuthenticatedServerApp({ db });

    const initialStatusRes = await app.request("/api/audio-features/status");
    expect(initialStatusRes.status).toBe(200);
    expect(AudioFeaturesStatusEnvelopeSchema.parse(await initialStatusRes.json()).status).toEqual({
      totalTracks: 2,
      pythonDspCount: 0,
      heuristicCount: 0,
      unanalyzedCount: 2,
    });

    // Analyzing trackWithFile via FFmpeg automatically attaches heuristic AudioFeatures
    const analyzeRes = await app.request(
      `/api/tracks/${encodeURIComponent(trackWithFile.id)}/audio-analysis`,
      { method: "POST" },
    );
    expect(analyzeRes.status).toBe(200);
    const analyzed = TrackAudioAnalysisEnvelopeSchema.parse(await analyzeRes.json()).analysis;
    expect(analyzed?.audioFeatures?.featuresSource).toBe("heuristic");
    expect(analyzed?.audioFeatures?.bpm).toBeGreaterThan(100);

    // Upgrade trackWithFile to python_dsp features
    db.eq.upsertTrackAudioFeatures(trackWithFile.id, {
      bpm: 132.4,
      musicalKey: "11B",
      energy: 0.88,
      valence: 0.71,
      introSilenceMs: 200,
      outroSilenceMs: 1100,
      featuresSource: "python_dsp",
    });

    // Forced FFmpeg loudness re-analysis MUST preserve python_dsp features
    const forcedRes = await app.request(
      `/api/tracks/${encodeURIComponent(trackWithFile.id)}/audio-analysis`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      },
    );
    expect(forcedRes.status).toBe(200);
    const forcedAnalysis = TrackAudioAnalysisEnvelopeSchema.parse(await forcedRes.json()).analysis;
    expect(forcedAnalysis?.audioFeatures).toEqual({
      bpm: 132.4,
      musicalKey: "11B",
      energy: 0.88,
      valence: 0.71,
      introSilenceMs: 200,
      outroSilenceMs: 1100,
      featuresSource: "python_dsp",
    });

    // POST /api/audio-features/estimate-missing estimates only trackAmbient and skips python_dsp
    const estRes = await app.request("/api/audio-features/estimate-missing", { method: "POST" });
    expect(estRes.status).toBe(200);
    const estResult = EstimateMissingAudioFeaturesEnvelopeSchema.parse(await estRes.json()).result;
    expect(estResult).toEqual({
      estimatedCount: 1,
      skippedPythonDspCount: 1,
      skippedExistingHeuristicCount: 0,
      status: {
        totalTracks: 2,
        pythonDspCount: 1,
        heuristicCount: 1,
        unanalyzedCount: 0,
      },
    });
    expect(db.eq.getTrackAudioAnalysis(trackAmbient.id)?.audioFeatures?.featuresSource).toBe(
      "heuristic",
    );

    // Reject unknown body fields with 400
    const badRes = await app.request("/api/audio-features/estimate-missing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ overwritePythonDsp: true }),
    });
    expect(badRes.status).toBe(400);
  });
});
