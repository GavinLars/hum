import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openHumDatabase } from "@hum/db";
import { ArtistMediaEnrichResultSchema, ArtistMediaSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE_NAME } from "./account-auth.js";
import { generateSessionToken, hashPassword, hashSecretToken } from "./account-crypto.js";
import { type ArtistMediaFetchLike, isSafeRemoteImageUrl } from "./artist-media-fetcher.js";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

const VALID_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_MP4 = (() => {
  const bytes = new Uint8Array(64);
  bytes.set(
    [
      0x00,
      0x00,
      0x00,
      0x18, // size = 24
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
      0x00,
      0x69,
      0x73,
      0x6f,
      0x6d,
      0x6d,
      0x70,
      0x34,
      0x31,
    ],
    0,
  );
  for (let i = 24; i < bytes.length; i += 1) {
    bytes[i] = i;
  }
  return bytes;
})();

function seedTrack(
  db: ReturnType<typeof openHumDatabase>,
  rootId: string,
  params: {
    readonly id: string;
    readonly artist: string;
    readonly title: string;
    readonly genres: readonly string[];
    readonly bpm?: number;
    readonly energy?: number;
    readonly valence?: number;
    readonly missing?: boolean;
  },
): void {
  db.tracks.upsertTrack({
    id: params.id,
    libraryRootId: rootId,
    relativePath: `${params.id}.opus`,
    contentHash: `hash-${params.id}`,
    codec: "opus",
    bitrateKbps: 160,
    durationSeconds: 190,
    sizeBytes: 4096,
    mtimeMs: 1_700_000_000_000,
    metadata: {
      title: params.title,
      artist: params.artist,
      album: `${params.artist} LP`,
      albumArtist: params.artist,
      trackNumber: 1,
      year: 2023,
      genres: params.genres,
    },
    missing: params.missing ?? false,
  });

  if (params.bpm !== undefined && params.energy !== undefined && params.valence !== undefined) {
    db.eq.upsertTrackAudioAnalysis(params.id, {
      integratedLufs: -11,
      recommendedPreampDb: 0,
      autoEqBands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
      audioFeatures: {
        bpm: params.bpm,
        musicalKey: "8A",
        energy: params.energy,
        valence: params.valence,
        introSilenceMs: 100,
        outroSilenceMs: 200,
        featuresSource: "python_dsp",
      },
    });
  }
}

async function createMemberCookie(db: ReturnType<typeof openHumDatabase>): Promise<string> {
  const passwordHash = await hashPassword("member-pass-123");
  const member = db.accounts.createAccountProfile({
    username: "listener1",
    name: "Listener One",
    passwordHash,
    role: "member",
  });
  const token = generateSessionToken();
  db.accounts.createSession({
    profileId: member.id,
    tokenHash: hashSecretToken(token),
    deviceLabel: "Member Browser",
  });
  return `${SESSION_COOKIE_NAME}=${token}`;
}

describe("ArtistMedia enricher & HTTP API boundary", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function makeMediaDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hum-server-artist-media-"));
    tempDirs.push(dir);
    return dir;
  }

  it("enriches owned artists via Deezer/Wikipedia/TheAudioDB, filters SimilarArtists strictly to owned tracks, serves images with ETag/304, and protects manual_override = 1", async () => {
    const db = openHumDatabase({ path: ":memory:" });
    const mediaDir = await makeMediaDir();
    try {
      const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
      seedTrack(db, root.id, {
        id: "t-blink",
        artist: "blink-182",
        title: "Dammit",
        genres: ["Pop Punk", "Rock"],
        bpm: 165,
        energy: 0.88,
        valence: 0.72,
      });
      seedTrack(db, root.id, {
        id: "t-sum41",
        artist: "Sum 41",
        title: "In Too Deep",
        genres: ["Pop Punk", "Rock"],
        bpm: 160,
        energy: 0.85,
        valence: 0.68,
      });
      seedTrack(db, root.id, {
        id: "t-greenday",
        artist: "Green Day",
        title: "Basket Case",
        genres: ["Pop Punk"],
        bpm: 170,
        energy: 0.84,
        valence: 0.64,
      });
      seedTrack(db, root.id, {
        id: "t-missing",
        artist: "Missing Band",
        title: "Lost",
        genres: ["Pop Punk"],
        missing: true,
      });

      const mockFetch: ArtistMediaFetchLike = async (url) => {
        if (url.includes("api.deezer.com/search/artist")) {
          if (url.includes("blink")) {
            return Response.json({
              data: [
                {
                  id: 182,
                  name: "blink-182",
                  nb_fan: 5_000_000,
                  picture_xl: "https://cdn-images.dzcdn.net/images/artist/blink-1000.jpg",
                },
              ],
            });
          }
          if (url.includes("Sum")) {
            return Response.json({
              data: [
                {
                  id: 41,
                  name: "Sum 41",
                  nb_fan: 3_000_000,
                  picture_xl: "https://cdn-images.dzcdn.net/images/artist/sum41-1000.jpg",
                },
              ],
            });
          }
          return Response.json({ data: [] });
        }

        if (url.includes("api.deezer.com/artist/182/related")) {
          return Response.json({
            data: [
              { id: 999, name: "Unowned Band" },
              { id: 41, name: "Sum 41" },
              { id: 888, name: "Missing Band" },
            ],
          });
        }

        if (url.includes("api.deezer.com/artist/41/related")) {
          return Response.json({ data: [{ id: 182, name: "blink-182" }] });
        }

        if (url.includes("en.wikipedia.org/api/rest_v1/page/summary/")) {
          if (url.includes("blink-182")) {
            return Response.json({
              type: "standard",
              description: "American rock band",
              extract: "blink-182 is an American rock band formed in Poway, California in 1992.",
              originalimage: { source: "https://upload.wikimedia.org/blink-wiki.jpg" },
            });
          }
          return new Response(null, { status: 404 });
        }

        if (url.includes("theaudiodb.com/api/v1/json/2/search.php")) {
          if (url.includes("blink")) {
            return Response.json({
              artists: [
                {
                  strArtist: "blink-182",
                  strArtistFanart: "https://r2.theaudiodb.com/images/media/artist/fanart/blink.jpg",
                  strArtistLogo: "https://r2.theaudiodb.com/images/media/artist/logo/blink.png",
                },
              ],
            });
          }
          return Response.json({ artists: null });
        }

        if (url.endsWith(".jpg")) {
          return new Response(VALID_JPEG, {
            status: 200,
            headers: { "Content-Type": "image/jpeg" },
          });
        }
        if (url.endsWith(".png")) {
          return new Response(VALID_PNG, {
            status: 200,
            headers: { "Content-Type": "image/png" },
          });
        }
        return new Response(null, { status: 404 });
      };

      const { app } = await createAuthenticatedServerApp({
        db,
        artistMediaDir: mediaDir,
        artistMediaFetch: mockFetch,
        artistMediaMinIntervalMs: 0,
        artistMediaSleep: async () => undefined,
      });

      const enrichRes = await app.request("/api/admin/artist-media/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(enrichRes.status).toBe(200);
      expect(enrichRes.headers.get("cache-control")).toBe("no-store");
      const enrichBody = ArtistMediaEnrichResultSchema.parse(await enrichRes.json());
      expect(enrichBody.totalArtists).toBe(3); // Missing Band excluded from owned artists
      expect(enrichBody.enrichedCount).toBe(3);
      expect(enrichBody.skippedManualCount).toBe(0);

      // Verify GET /api/artists/:name/media payload & owned-only SimilarArtist filtering.
      const mediaRes = await app.request("/api/artists/blink-182/media");
      expect(mediaRes.status).toBe(200);
      const mediaJson = ArtistMediaSchema.parse(await mediaRes.json());
      expect(mediaJson.bio).toContain("American rock band formed in Poway");
      expect(mediaJson.source).toBe("mixed");
      expect(mediaJson.hasPortrait).toBe(true);
      expect(mediaJson.hasHeroImage).toBe(true);
      expect(mediaJson.hasWordmark).toBe(true);
      expect(mediaJson.hasHeroVideo).toBe(false);
      expect(mediaJson.portraitUrl).toMatch(/^\/api\/artists\/blink-182\/portrait\?v=[0-9a-f]+$/);
      expect(mediaJson.heroImageUrl).toMatch(
        /^\/api\/artists\/blink-182\/hero-image\?v=[0-9a-f]+$/,
      );
      expect(mediaJson.wordmarkUrl).toMatch(/^\/api\/artists\/blink-182\/wordmark\?v=[0-9a-f]+$/);
      // Never leaks filesystem paths in JSON response.
      expect(JSON.stringify(mediaJson)).not.toContain(mediaDir);

      // SimilarArtists includes owned Sum 41 (hybrid, with portraitUrl) + Green Day (local_features),
      // and strictly excludes Unowned Band & Missing Band.
      const similarKeys = mediaJson.similarArtists.map((a) => a.artistKey);
      expect(similarKeys).toContain("sum 41");
      expect(similarKeys).toContain("green day");
      expect(similarKeys).not.toContain("unowned band");
      expect(similarKeys).not.toContain("missing band");
      const sum41 = mediaJson.similarArtists.find((a) => a.artistKey === "sum 41");
      expect(sum41?.source).toBe("hybrid");
      expect(sum41?.hasPortrait).toBe(true);
      expect(sum41?.portraitUrl).toMatch(/^\/api\/artists\/Sum%2041\/portrait\?v=[0-9a-f]+$/);

      // Portrait / hero-image / wordmark serve validated bytes with ETag + 304 Not Modified.
      const portraitRes = await app.request(
        mediaJson.portraitUrl ?? "/api/artists/blink-182/portrait",
      );
      expect(portraitRes.status).toBe(200);
      expect(portraitRes.headers.get("content-type")).toBe("image/jpeg");
      expect(portraitRes.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(portraitRes.headers.get("x-content-type-options")).toBe("nosniff");
      const etag = portraitRes.headers.get("etag");
      expect(etag).toBeTruthy();
      expect(new Uint8Array(await portraitRes.arrayBuffer())).toEqual(VALID_JPEG);

      const notModified = await app.request("/api/artists/blink-182/portrait", {
        headers: { "If-None-Match": etag ?? "" },
      });
      expect(notModified.status).toBe(304);

      const wordmarkRes = await app.request("/api/artists/blink-182/wordmark");
      expect(wordmarkRes.status).toBe(200);
      expect(wordmarkRes.headers.get("content-type")).toBe("image/png");

      // Manual bio override sets manual_override = 1, and forced re-enrich does NOT overwrite it.
      const patchRes = await app.request("/api/admin/artists/blink-182/media", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bio: "Hand-edited editorial bio", accentHex: "#10b981" }),
      });
      expect(patchRes.status).toBe(200);
      const patched = ArtistMediaSchema.parse(await patchRes.json());
      expect(patched.manualOverride).toBe(true);
      expect(patched.bio).toBe("Hand-edited editorial bio");
      expect(patched.accentHex).toBe("#10b981");

      const reEnrichRes = await app.request("/api/admin/artist-media/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artist: "blink-182", force: true }),
      });
      expect(reEnrichRes.status).toBe(200);
      const reEnrich = ArtistMediaEnrichResultSchema.parse(await reEnrichRes.json());
      expect(reEnrich.skippedManualCount).toBe(1);
      expect(reEnrich.enrichedCount).toBe(0);

      const afterRes = await app.request("/api/artists/blink-182/media");
      const after = ArtistMediaSchema.parse(await afterRes.json());
      expect(after.bio).toBe("Hand-edited editorial bio");
      expect(after.accentHex).toBe("#10b981");
    } finally {
      db.close();
    }
  });

  it("blocks remote image redirects to loopback/private addresses and non-image Content-Type responses", async () => {
    const db = openHumDatabase({ path: ":memory:" });
    const mediaDir = await makeMediaDir();
    try {
      const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
      seedTrack(db, root.id, {
        id: "t-ssrf",
        artist: "SSRF Artist",
        title: "Redirect Test",
        genres: ["Electronic"],
      });

      let loopbackCalled = false;
      const mockFetch: ArtistMediaFetchLike = async (url) => {
        if (url.includes("127.0.0.1")) {
          loopbackCalled = true;
          return new Response(VALID_JPEG, {
            status: 200,
            headers: { "Content-Type": "image/jpeg" },
          });
        }
        if (url.includes("api.deezer.com/search/artist")) {
          return Response.json({
            data: [
              {
                id: 777,
                name: "SSRF Artist",
                picture_xl: "https://cdn-images.dzcdn.net/images/artist/redirect-evil.jpg",
              },
            ],
          });
        }
        if (url.includes("api.deezer.com/artist/777/related")) {
          return Response.json({ data: [] });
        }
        if (url.includes("redirect-evil.jpg")) {
          return new Response(null, {
            status: 302,
            headers: { Location: "http://127.0.0.1:4173/internal.jpg" },
          });
        }
        if (url.includes("en.wikipedia.org")) {
          return new Response(null, { status: 404 });
        }
        if (url.includes("theaudiodb.com")) {
          return Response.json({
            artists: [
              {
                strArtist: "SSRF Artist",
                strArtistFanart: "https://r2.theaudiodb.com/images/not-an-image.jpg",
              },
            ],
          });
        }
        if (url.includes("not-an-image.jpg")) {
          return new Response("<html>error</html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        return new Response(null, { status: 404 });
      };

      const { app } = await createAuthenticatedServerApp({
        db,
        artistMediaDir: mediaDir,
        artistMediaFetch: mockFetch,
        artistMediaMinIntervalMs: 0,
        artistMediaSleep: async () => undefined,
      });

      const enrichRes = await app.request("/api/admin/artist-media/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artist: "SSRF Artist" }),
      });
      expect(enrichRes.status).toBe(200);
      expect(loopbackCalled).toBe(false);

      const media = ArtistMediaSchema.parse(
        await (await app.request("/api/artists/SSRF%20Artist/media")).json(),
      );
      expect(media.hasPortrait).toBe(false);
      expect(media.hasHeroImage).toBe(false);
    } finally {
      db.close();
    }
  });

  it("handles HTTP 429 Retry-After backoff and AbortSignal timeouts cleanly", async () => {
    const db = openHumDatabase({ path: ":memory:" });
    const mediaDir = await makeMediaDir();
    try {
      const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
      seedTrack(db, root.id, {
        id: "t-daft",
        artist: "Daft Punk",
        title: "Around The World",
        genres: ["Electronic"],
      });

      let deezerAttempts = 0;
      const recordedSleeps: number[] = [];

      const mockFetch: ArtistMediaFetchLike = async (url, init) => {
        if (url.includes("api.deezer.com/search/artist")) {
          deezerAttempts += 1;
          if (deezerAttempts === 1) {
            return new Response(null, {
              status: 429,
              headers: { "Retry-After": "1" },
            });
          }
          return Response.json({
            data: [
              {
                id: 27,
                name: "Daft Punk",
                nb_fan: 4_000_000,
                picture_xl: "https://cdn-images.dzcdn.net/images/artist/daft.jpg",
              },
            ],
          });
        }
        if (url.includes("api.deezer.com/artist/27/related")) {
          return Response.json({ data: [] });
        }
        // Simulate hanging Wikipedia request aborted by timeout AbortSignal.
        if (url.includes("en.wikipedia.org")) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        }
        if (url.includes("theaudiodb.com")) {
          return Response.json({ artists: null });
        }
        if (url.endsWith("daft.jpg")) {
          return new Response(VALID_JPEG, {
            status: 200,
            headers: { "Content-Type": "image/jpeg" },
          });
        }
        return new Response(null, { status: 404 });
      };

      const { app } = await createAuthenticatedServerApp({
        db,
        artistMediaDir: mediaDir,
        artistMediaFetch: mockFetch,
        artistMediaTimeoutMs: 60,
        artistMediaMinIntervalMs: 0,
        artistMediaMaxRetries: 1,
        artistMediaSleep: async (ms) => {
          recordedSleeps.push(ms);
        },
      });

      const enrichRes = await app.request("/api/admin/artist-media/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artist: "Daft Punk" }),
      });
      expect(enrichRes.status).toBe(200);
      expect(deezerAttempts).toBe(2);
      expect(recordedSleeps.some((ms) => ms >= 1000)).toBe(true);

      // Even though Wikipedia timed out, Deezer succeeded and saved the portrait!
      const media = ArtistMediaSchema.parse(
        await (await app.request("/api/artists/Daft%20Punk/media")).json(),
      );
      expect(media.hasPortrait).toBe(true);
      expect(media.source).toBe("deezer");
    } finally {
      db.close();
    }
  });

  it("streams uploaded MP4 hero videos with RFC 7233 206 byte ranges, enforces admin RBAC, rejects invalid MIME/oversized uploads, and blocks path traversal", async () => {
    const db = openHumDatabase({ path: ":memory:" });
    const mediaDir = await makeMediaDir();
    try {
      const root = db.libraryRoots.create({ name: "Music", path: "/music", kind: "watched" });
      seedTrack(db, root.id, {
        id: "t-muse",
        artist: "Muse",
        title: "Starlight",
        genres: ["Alternative Rock"],
      });

      const { app, rawApp } = await createAuthenticatedServerApp({
        db,
        artistMediaDir: mediaDir,
        maxArtistImageBytes: 128,
        maxArtistVideoBytes: 128,
      });

      // 1. Unauthenticated requests rejected with 401.
      const unauthMedia = await rawApp.request("/api/artists/Muse/media");
      expect(unauthMedia.status).toBe(401);
      const unauthEnrich = await rawApp.request("/api/admin/artist-media/enrich", {
        method: "POST",
      });
      expect(unauthEnrich.status).toBe(401);

      // 2. Authenticated member rejected with 403 on admin mutations, allowed on reads.
      const memberCookie = await createMemberCookie(db);
      const memberRead = await rawApp.request("/api/artists/Muse/media", {
        headers: { Cookie: memberCookie },
      });
      expect(memberRead.status).toBe(200);

      const memberEnrich = await rawApp.request("/api/admin/artist-media/enrich", {
        method: "POST",
        headers: { Cookie: memberCookie },
      });
      expect(memberEnrich.status).toBe(403);

      const memberPatch = await rawApp.request("/api/admin/artists/Muse/media", {
        method: "PATCH",
        headers: { Cookie: memberCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ bio: "Unauthorized edit" }),
      });
      expect(memberPatch.status).toBe(403);

      // 3. Reject invalid MIME, disguised magic bytes, and oversized uploads with 400.
      const badMimeForm = new FormData();
      badMimeForm.set(
        "portrait",
        new File([new TextEncoder().encode("<svg></svg>")], "evil.svg", {
          type: "image/svg+xml",
        }),
      );
      expect(
        (
          await app.request("/api/admin/artists/Muse/media", {
            method: "PATCH",
            body: badMimeForm,
          })
        ).status,
      ).toBe(400);

      const fakeMagicForm = new FormData();
      fakeMagicForm.set(
        "heroVideo",
        new File([new TextEncoder().encode("not really mp4 bytes")], "fake.mp4", {
          type: "video/mp4",
        }),
      );
      expect(
        (
          await app.request("/api/admin/artists/Muse/media", {
            method: "PATCH",
            body: fakeMagicForm,
          })
        ).status,
      ).toBe(400);

      const oversizedForm = new FormData();
      const oversizedVideo = new Uint8Array(256);
      oversizedVideo.set(VALID_MP4, 0);
      oversizedForm.set(
        "heroVideo",
        new File([oversizedVideo], "too-big.mp4", { type: "video/mp4" }),
      );
      expect(
        (
          await app.request("/api/admin/artists/Muse/media", {
            method: "PATCH",
            body: oversizedForm,
          })
        ).status,
      ).toBe(400);

      // 4. Upload valid MP4 hero video + portrait via multipart PATCH.
      const validForm = new FormData();
      validForm.set("bio", "English rock band from Teignmouth.");
      validForm.set("portrait", new File([VALID_JPEG], "portrait.jpg", { type: "image/jpeg" }));
      validForm.set("heroVideo", new File([VALID_MP4], "loop.mp4", { type: "video/mp4" }));

      const uploadRes = await app.request("/api/admin/artists/Muse/media", {
        method: "PATCH",
        body: validForm,
      });
      expect(uploadRes.status).toBe(200);
      const uploadedMedia = ArtistMediaSchema.parse(await uploadRes.json());
      expect(uploadedMedia.hasHeroVideo).toBe(true);
      expect(uploadedMedia.hasPortrait).toBe(true);
      expect(uploadedMedia.heroVideoUrl).toMatch(/^\/api\/artists\/Muse\/hero-video\?v=[0-9a-f]+$/);

      // 5. Full 200, HEAD, 206 Partial Content byte-range, suffix range, and 416 handling on hero-video.
      const fullVideo = await app.request("/api/artists/Muse/hero-video");
      expect(fullVideo.status).toBe(200);
      expect(fullVideo.headers.get("content-type")).toBe("video/mp4");
      expect(fullVideo.headers.get("accept-ranges")).toBe("bytes");
      expect(fullVideo.headers.get("content-length")).toBe(String(VALID_MP4.byteLength));
      expect(new Uint8Array(await fullVideo.arrayBuffer())).toEqual(VALID_MP4);

      const rangeRes = await app.request("/api/artists/Muse/hero-video", {
        headers: { Range: "bytes=4-15" },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get("content-range")).toBe(`bytes 4-15/${VALID_MP4.byteLength}`);
      expect(rangeRes.headers.get("content-length")).toBe("12");
      expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(VALID_MP4.slice(4, 16));

      const headRangeRes = await app.request("/api/artists/Muse/hero-video", {
        method: "HEAD",
        headers: { Range: "bytes=-8" },
      });
      expect(headRangeRes.status).toBe(206);
      expect(headRangeRes.headers.get("content-range")).toBe(
        `bytes ${VALID_MP4.byteLength - 8}-${VALID_MP4.byteLength - 1}/${VALID_MP4.byteLength}`,
      );
      expect(headRangeRes.headers.get("content-length")).toBe("8");

      const unsatisfiable = await app.request("/api/artists/Muse/hero-video", {
        headers: { Range: "bytes=500-600" },
      });
      expect(unsatisfiable.status).toBe(416);
      expect(unsatisfiable.headers.get("content-length")).toBe("0");
      expect(unsatisfiable.headers.get("content-range")).toBe(`bytes */${VALID_MP4.byteLength}`);

      // Oversized multipart Content-Length is rejected upfront before buffering formData.
      const hugeMultipartRes = await app.request("/api/admin/artists/Muse/media", {
        method: "PATCH",
        headers: {
          "Content-Type": "multipart/form-data; boundary=----hum-test",
          "Content-Length": String(100 * 1024 * 1024),
        },
        body: "------hum-test--",
      });
      expect(hugeMultipartRes.status).toBe(400);

      // 6. Tampered DB path traversal or symlink escape is blocked with 403 FORBIDDEN.
      db.artistMedia.upsert({
        artistKey: "Evil Artist",
        displayName: "Evil Artist",
        portraitPath: "../escape.jpg",
        source: "manual",
      });
      const traversalRes = await app.request("/api/artists/Evil%20Artist/portrait");
      expect(traversalRes.status).toBe(403);

      const outsideSecret = path.join(path.dirname(mediaDir), "outside-secret.jpg");
      await writeFile(outsideSecret, VALID_JPEG);
      const linkPath = path.join(mediaDir, "symlink-escape.jpg");
      try {
        await symlink(outsideSecret, linkPath);
        db.artistMedia.upsert({
          artistKey: "Symlink Artist",
          displayName: "Symlink Artist",
          portraitPath: "symlink-escape.jpg",
          source: "manual",
        });
        const symlinkRes = await app.request("/api/artists/Symlink%20Artist/portrait");
        expect(symlinkRes.status).toBe(403);
      } catch {
        // Windows without Developer Mode symlink privilege skips only the symlink assertion.
      } finally {
        await rm(outsideSecret, { force: true });
      }
    } finally {
      db.close();
    }
  });

  it("blocks IPv4-mapped IPv6, IPv6 ULA/unspecified, Tailscale CGNAT, and private suffixes while allowing public fc*/fd* CDN hosts", () => {
    for (const blocked of [
      "https://[::]/img.jpg",
      "https://[::1]/img.jpg",
      "https://[::ffff:127.0.0.1]/img.jpg",
      "https://[::ffff:10.0.0.1]/img.jpg",
      "https://[fd12:3456:789a::1]/img.jpg",
      "https://[fc00::1]/img.jpg",
      "https://[fe80::1]/img.jpg",
      "https://100.64.0.1/img.jpg",
      "https://100.127.255.254/img.jpg",
      "https://gavins-pc.tail892ada.ts.net:4173/img.jpg",
      "https://printer.local/img.jpg",
      "https://metadata.internal/img.jpg",
    ]) {
      expect(isSafeRemoteImageUrl(blocked), `Expected SSRF block for ${blocked}`).toBeNull();
    }

    for (const allowed of [
      "https://fcdn.wikimedia.org/artist.jpg",
      "https://fdcdn.example.com/artist.jpg",
      "https://cdn-images.dzcdn.net/images/artist/ok.jpg",
    ]) {
      expect(isSafeRemoteImageUrl(allowed), `Expected public CDN host allowed: ${allowed}`).toBe(
        allowed,
      );
    }
  });
});
