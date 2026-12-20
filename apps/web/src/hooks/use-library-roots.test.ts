import type { MetadataEnrichmentStatus, ScanRun } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  getLatestScanRunForRoot,
  mergeScanRuns,
  validateLibraryRootDraft,
} from "./use-library-roots.js";
import { computeEnrichmentProgressPercent } from "./use-metadata-enrichment.js";

function makeScanRun(overrides: Partial<ScanRun> & { id: string }): ScanRun {
  return {
    id: overrides.id,
    libraryRootIds: overrides.libraryRootIds ?? ["root-1"],
    status: overrides.status ?? "completed",
    startedAt: overrides.startedAt ?? "2026-01-01T10:00:00.000Z",
    finishedAt:
      overrides.finishedAt === undefined ? "2026-01-01T10:00:05.000Z" : overrides.finishedAt,
    addedCount: overrides.addedCount ?? 0,
    updatedCount: overrides.updatedCount ?? 0,
    missingCount: overrides.missingCount ?? 0,
    errorCount: overrides.errorCount ?? 0,
    errorMessage: overrides.errorMessage ?? null,
  };
}

describe("use-library-roots helpers", () => {
  it("validates and trims LibraryRoot form drafts", () => {
    expect(
      validateLibraryRootDraft({
        name: "  Desktop Music ",
        path: "  C:\\Users\\gavin\\Music  ",
        kind: "watched",
      }),
    ).toEqual({
      ok: true,
      value: {
        name: "Desktop Music",
        path: "C:\\Users\\gavin\\Music",
        kind: "watched",
      },
    });

    expect(
      validateLibraryRootDraft({ name: "   ", path: "C:\\Music", kind: "watched" }),
    ).toMatchObject({ ok: false });

    expect(validateLibraryRootDraft({ name: "Music", path: "   ", kind: "uploads" })).toMatchObject(
      { ok: false },
    );

    expect(
      validateLibraryRootDraft({ name: "Music", path: "C:\\Music", kind: "invalid-kind" }),
    ).toMatchObject({ ok: false });
  });

  it("merges, deduplicates, and sorts ScanRuns newest-first", () => {
    const older = makeScanRun({
      id: "run-1",
      startedAt: "2026-01-01T08:00:00.000Z",
      finishedAt: "2026-01-01T08:00:02.000Z",
      addedCount: 2,
    });
    const newer = makeScanRun({
      id: "run-2",
      startedAt: "2026-01-01T09:00:00.000Z",
      finishedAt: "2026-01-01T09:00:03.000Z",
      addedCount: 5,
    });
    const updatedRun2 = makeScanRun({
      id: "run-2",
      startedAt: "2026-01-01T09:00:00.000Z",
      finishedAt: "2026-01-01T09:00:04.000Z",
      addedCount: 7,
    });

    const merged = mergeScanRuns([older, newer], [updatedRun2], 10);
    expect(merged.map((r) => r.id)).toEqual(["run-2", "run-1"]);
    expect(merged[0]?.addedCount).toBe(7);
  });

  it("finds the most recent ScanRun covering a specific LibraryRoot", () => {
    const runs = [
      makeScanRun({
        id: "run-new",
        libraryRootIds: ["root-2"],
        startedAt: "2026-01-02T12:00:00.000Z",
      }),
      makeScanRun({
        id: "run-root1",
        libraryRootIds: ["root-1", "root-2"],
        startedAt: "2026-01-01T12:00:00.000Z",
      }),
    ];

    expect(getLatestScanRunForRoot(runs, "root-1")?.id).toBe("run-root1");
    expect(getLatestScanRunForRoot(runs, "root-2")?.id).toBe("run-new");
    expect(getLatestScanRunForRoot(runs, "root-missing")).toBeNull();
  });

  it("computes bounded enrichment progress percentages across idle, running, and completed states", () => {
    const base: MetadataEnrichmentStatus = {
      state: "idle",
      totalAlbums: 0,
      processedAlbums: 0,
      updatedTracks: 0,
      skippedAlbums: 0,
      failedAlbums: 0,
      attempted: 0,
      enriched: 0,
      stillMissed: 0,
      overwrite: false,
      retryMissed: false,
      startedAt: null,
      finishedAt: null,
    };
    expect(computeEnrichmentProgressPercent(null)).toBe(0);
    expect(computeEnrichmentProgressPercent(base)).toBe(0);
    expect(
      computeEnrichmentProgressPercent({
        ...base,
        state: "completed",
        totalAlbums: 0,
        processedAlbums: 0,
      }),
    ).toBe(100);
    expect(
      computeEnrichmentProgressPercent({
        ...base,
        state: "running",
        totalAlbums: 200,
        processedAlbums: 50,
      }),
    ).toBe(25);
    expect(
      computeEnrichmentProgressPercent({
        ...base,
        state: "completed",
        totalAlbums: 197,
        processedAlbums: 197,
      }),
    ).toBe(100);
  });
});
