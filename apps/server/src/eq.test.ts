import { type HumDatabase, openHumDatabase } from "@hum/db";
import { ListeningProfileSchema, TrackEqOverrideSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createServerApp } from "./index.js";

const openDbs: HumDatabase[] = [];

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

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe("@hum/server EQ API routes", () => {
  it("lists seeded ListeningProfiles and supports custom profile CRUD", async () => {
    const db = openTestDb();
    const { app } = createServerApp({ db });

    const listRes = await app.request("/api/eq/profiles");
    expect(listRes.status).toBe(200);
    const listed = ProfilesListSchema.parse(await listRes.json());
    expect(listed.items.map((p) => p.name)).toEqual([
      "Flat",
      "Car",
      "Headphones",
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
    const { app } = createServerApp({ db });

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
});
