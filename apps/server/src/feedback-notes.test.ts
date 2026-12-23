import { type HumDatabase, openHumDatabase } from "@hum/db";
import { FeedbackNoteSchema } from "@hum/domain";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createAuthenticatedServerApp } from "./test-auth-helpers.js";

const openDatabases: HumDatabase[] = [];

function openTestDb(): HumDatabase {
  const db = openHumDatabase({ path: ":memory:" });
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

const FeedbackNotesListSchema = z.strictObject({
  items: z.array(FeedbackNoteSchema),
});

const FeedbackNoteEnvelopeSchema = z.strictObject({
  note: FeedbackNoteSchema,
});

function extractCookieHeader(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Expected Set-Cookie header");
  }
  const firstSegment = setCookie.split(";")[0];
  if (!firstSegment) {
    throw new Error("Empty Set-Cookie header");
  }
  return firstSegment;
}

describe("FeedbackNotes HTTP API", () => {
  it("supports CRUD, query filtering, validation errors, 404s, and Cache-Control: no-store", async () => {
    const db = openTestDb();
    const { app } = await createAuthenticatedServerApp({ db });

    const initialRes = await app.request("/api/feedback-notes");
    expect(initialRes.status).toBe(200);
    expect(initialRes.headers.get("cache-control")).toBe("no-store");
    expect(FeedbackNotesListSchema.parse(await initialRes.json()).items).toEqual([]);

    // Create two notes
    const createBugRes = await app.request("/api/feedback-notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: "bug", body: "  Shuffle resets on tab switch  " }),
    });
    expect(createBugRes.status).toBe(201);
    expect(createBugRes.headers.get("cache-control")).toBe("no-store");
    const createdBug = FeedbackNoteEnvelopeSchema.parse(await createBugRes.json()).note;
    expect(createdBug.body).toBe("Shuffle resets on tab switch");
    expect(createdBug.status).toBe("open");
    expect(createdBug.category).toBe("bug");

    const createIdeaRes = await app.request("/api/feedback-notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: "idea", body: "Add CarPlay widget" }),
    });
    expect(createIdeaRes.status).toBe(201);
    const createdIdea = FeedbackNoteEnvelopeSchema.parse(await createIdeaRes.json()).note;

    // Filter by category
    const onlyBugsRes = await app.request("/api/feedback-notes?category=bug");
    expect(onlyBugsRes.status).toBe(200);
    expect(FeedbackNotesListSchema.parse(await onlyBugsRes.json()).items.map((n) => n.id)).toEqual([
      createdBug.id,
    ]);

    // Update status and body
    const patchRes = await app.request(`/api/feedback-notes/${encodeURIComponent(createdBug.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done", body: "Shuffle resets fixed" }),
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get("cache-control")).toBe("no-store");
    const patched = FeedbackNoteEnvelopeSchema.parse(await patchRes.json()).note;
    expect(patched.status).toBe("done");
    expect(patched.body).toBe("Shuffle resets fixed");

    // Filter by status
    const doneRes = await app.request("/api/feedback-notes?status=done");
    expect(doneRes.status).toBe(200);
    expect(FeedbackNotesListSchema.parse(await doneRes.json()).items.map((n) => n.id)).toEqual([
      createdBug.id,
    ]);

    const openRes = await app.request("/api/feedback-notes?status=open");
    expect(openRes.status).toBe(200);
    expect(FeedbackNotesListSchema.parse(await openRes.json()).items.map((n) => n.id)).toEqual([
      createdIdea.id,
    ]);

    // Validation errors -> 400
    expect((await app.request("/api/feedback-notes?category=unknown")).status).toBe(400);
    expect((await app.request("/api/feedback-notes?status=archived")).status).toBe(400);
    expect(
      (
        await app.request("/api/feedback-notes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ category: "bug", body: "   " }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/api/feedback-notes/${encodeURIComponent(createdBug.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);

    // Missing IDs -> 404
    expect(
      (
        await app.request("/api/feedback-notes/missing-note-id", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "done" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.request("/api/feedback-notes/missing-note-id", { method: "DELETE" })).status,
    ).toBe(404);

    // Delete
    const deleteRes = await app.request(
      `/api/feedback-notes/${encodeURIComponent(createdIdea.id)}`,
      { method: "DELETE" },
    );
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.headers.get("cache-control")).toBe("no-store");
    expect(await deleteRes.json()).toEqual({ deleted: true, id: createdIdea.id });

    const remainingRes = await app.request("/api/feedback-notes");
    expect(FeedbackNotesListSchema.parse(await remainingRes.json()).items.map((n) => n.id)).toEqual(
      [createdBug.id],
    );
  });

  it("strictly isolates FeedbackNotes across Profiles", async () => {
    const db = openTestDb();
    const { app } = await createAuthenticatedServerApp({ db });
    const profileB = db.profiles.create({ name: "Profile B", avatarColor: "violet" });

    // Create a note under default profile (Profile A)
    const createARes = await app.request("/api/feedback-notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: "thought", body: "Profile A private note" }),
    });
    expect(createARes.status).toBe(201);
    const noteA = FeedbackNoteEnvelopeSchema.parse(await createARes.json()).note;

    // Select Profile B and capture its signed profile cookie
    const selectBRes = await app.request(
      `/api/profiles/${encodeURIComponent(profileB.id)}/select`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(selectBRes.status).toBe(200);
    const cookieB = extractCookieHeader(selectBRes);

    // Profile B sees zero notes
    const listBRes = await app.request("/api/feedback-notes", {
      headers: { Cookie: cookieB },
    });
    expect(listBRes.status).toBe(200);
    expect(FeedbackNotesListSchema.parse(await listBRes.json()).items).toEqual([]);

    // Profile B cannot update or delete Profile A's note
    const patchARes = await app.request(`/api/feedback-notes/${encodeURIComponent(noteA.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ status: "done" }),
    });
    expect(patchARes.status).toBe(404);

    const deleteARes = await app.request(`/api/feedback-notes/${encodeURIComponent(noteA.id)}`, {
      method: "DELETE",
      headers: { Cookie: cookieB },
    });
    expect(deleteARes.status).toBe(404);

    // Profile B can create and read its own note
    const createBRes = await app.request("/api/feedback-notes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ category: "idea", body: "Profile B note" }),
    });
    expect(createBRes.status).toBe(201);
    const noteB = FeedbackNoteEnvelopeSchema.parse(await createBRes.json()).note;
    expect(noteB.profileId).toBe(profileB.id);

    // Profile A still sees only its own untouched note
    const listARes = await app.request("/api/feedback-notes");
    const listA = FeedbackNotesListSchema.parse(await listARes.json()).items;
    expect(listA.map((n) => n.id)).toEqual([noteA.id]);
    expect(listA[0]?.status).toBe("open");
  });
});
