import { describe, expect, it } from "vitest";
import { openHumDatabase } from "./database.js";
import { HumDatabaseError } from "./errors.js";

describe("FeedbackNotesRepository", () => {
  it("supports Profile-scoped CRUD, category/status filtering, and cascade delete", () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      const profileB = db.profiles.create({ name: "Guest Listener", avatarColor: "emerald" });

      const bugNote = db.feedbackNotes.createFeedbackNote(
        { category: "bug", body: "  Queue flickers on shuffle  " },
        "default",
      );
      const ideaNote = db.feedbackNotes.createFeedbackNote(
        { category: "idea", body: "Add dark OLED theme" },
        "default",
      );
      const guestNote = db.feedbackNotes.createFeedbackNote(
        { category: "thought", body: "Love the evening DJ set" },
        profileB.id,
      );

      expect(bugNote.body).toBe("Queue flickers on shuffle");
      expect(bugNote.status).toBe("open");
      expect(bugNote.profileId).toBe("default");

      // Cross-profile list isolation
      expect(db.feedbackNotes.listFeedbackNotes({ profileId: "default" }).map((n) => n.id)).toEqual(
        expect.arrayContaining([bugNote.id, ideaNote.id]),
      );
      expect(db.feedbackNotes.listFeedbackNotes({ profileId: "default" })).toHaveLength(2);
      expect(
        db.feedbackNotes.listFeedbackNotes({ profileId: profileB.id }).map((n) => n.id),
      ).toEqual([guestNote.id]);

      // Cross-profile update and delete return null / false without mutating
      expect(
        db.feedbackNotes.updateFeedbackNote(bugNote.id, { status: "done" }, profileB.id),
      ).toBeNull();
      expect(db.feedbackNotes.deleteFeedbackNote(bugNote.id, profileB.id)).toBe(false);

      // Update status + body on owning profile
      const updatedBug = db.feedbackNotes.updateFeedbackNote(
        bugNote.id,
        { status: "done", body: "Queue flickers on shuffle (fixed)" },
        "default",
      );
      expect(updatedBug).not.toBeNull();
      expect(updatedBug?.status).toBe("done");
      expect(updatedBug?.body).toBe("Queue flickers on shuffle (fixed)");

      // Filter by status & category
      expect(
        db.feedbackNotes
          .listFeedbackNotes({ profileId: "default", status: "open" })
          .map((n) => n.id),
      ).toEqual([ideaNote.id]);
      expect(
        db.feedbackNotes
          .listFeedbackNotes({ profileId: "default", status: "done" })
          .map((n) => n.id),
      ).toEqual([bugNote.id]);
      expect(
        db.feedbackNotes
          .listFeedbackNotes({ profileId: "default", category: "bug" })
          .map((n) => n.id),
      ).toEqual([bugNote.id]);

      // Delete own note
      expect(db.feedbackNotes.deleteFeedbackNote(ideaNote.id, "default")).toBe(true);
      expect(db.feedbackNotes.deleteFeedbackNote(ideaNote.id, "default")).toBe(false);

      // Deleting Profile B cascades its feedback_notes
      db.profiles.delete(profileB.id);
      expect(db.feedbackNotes.listFeedbackNotes({ profileId: profileB.id })).toEqual([]);
      expect(db.feedbackNotes.listFeedbackNotes({ profileId: "default" }).map((n) => n.id)).toEqual(
        [bugNote.id],
      );
    } finally {
      db.close();
    }
  });

  it("rejects empty body and unknown profiles", () => {
    const db = openHumDatabase({ path: ":memory:" });
    try {
      expect(() =>
        db.feedbackNotes.createFeedbackNote({ category: "bug", body: "   " }, "default"),
      ).toThrowError(HumDatabaseError);
      expect(() =>
        db.feedbackNotes.createFeedbackNote({ category: "bug", body: "Valid" }, "missing-profile"),
      ).toThrowError(HumDatabaseError);
    } finally {
      db.close();
    }
  });
});
