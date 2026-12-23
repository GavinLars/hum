import type { HumDatabase } from "@hum/db";
import type { ScanRun } from "@hum/domain";
import type { LibraryIndexer } from "@hum/library-indexer";
import { Hono } from "hono";
import { requireAdminMiddleware } from "../account-auth.js";
import { ApiError } from "../errors.js";
import { getActiveProfileId } from "../profile-session.js";
import {
  CreateLibraryRootBodySchema,
  IdParamSchema,
  ListScansQuerySchema,
  TriggerScanBodySchema,
  parseJsonBody,
  parseOptionalJsonBody,
  parseQuery,
  parseValue,
} from "../schemas.js";
import type { WatcherManager } from "../watcher-manager.js";

const DEFAULT_MAX_UPLOAD_BYTES = 250 * 1024 * 1024;

export interface LibraryRoutesDeps {
  readonly db: HumDatabase;
  readonly indexer: LibraryIndexer;
  readonly watcherManager: WatcherManager;
  readonly autoWatch: boolean;
  readonly maxUploadBytes?: number | undefined;
}

export function createLibraryRoutes({
  db,
  indexer,
  watcherManager,
  autoWatch,
  maxUploadBytes,
}: LibraryRoutesDeps): Hono {
  const routes = new Hono();
  const requireAdmin = requireAdminMiddleware();

  routes.use("/library-roots", requireAdmin);
  routes.use("/library-roots/*", requireAdmin);
  routes.use("/scans", requireAdmin);
  routes.use("/scans/*", requireAdmin);
  routes.use("/uploads", requireAdmin);

  // Library Roots
  routes.get("/library-roots", (c) => {
    return c.json({ items: db.libraryRoots.list() });
  });

  routes.post("/library-roots", async (c) => {
    const body = await parseJsonBody(c, CreateLibraryRootBodySchema);
    const libraryRoot = db.libraryRoots.create(body);
    if (autoWatch && libraryRoot.kind === "watched") {
      void watcherManager.watchAndScanRoot(libraryRoot);
    }
    return c.json({ libraryRoot }, 201);
  });

  routes.get("/library-roots/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid LibraryRoot id");
    const libraryRoot = db.libraryRoots.getById(id);
    if (!libraryRoot) {
      throw new ApiError(404, "NOT_FOUND", `LibraryRoot "${id}" not found`);
    }
    return c.json({ libraryRoot });
  });

  routes.delete("/library-roots/:id", async (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid LibraryRoot id");
    await watcherManager.unwatchRoot(id);
    const deleted = db.libraryRoots.delete(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", `LibraryRoot "${id}" not found`);
    }
    return c.body(null, 204);
  });

  // Scans
  routes.get("/scans", (c) => {
    const query = parseQuery(c, ListScansQuerySchema);
    const items = db.scanRuns.listRecent(query.limit);
    return c.json({ items });
  });

  routes.get("/scans/:id", (c) => {
    const id = parseValue(IdParamSchema, c.req.param("id"), "Invalid ScanRun id");
    const scanRun = db.scanRuns.getById(id);
    if (!scanRun) {
      throw new ApiError(404, "NOT_FOUND", `ScanRun "${id}" not found`);
    }
    return c.json({ scanRun });
  });

  routes.post("/scans", async (c) => {
    const body = await parseOptionalJsonBody(c, TriggerScanBodySchema, {});
    if (body.libraryRootId !== undefined) {
      const scanRun = await indexer.scanRoot(body.libraryRootId);
      if (scanRun.addedCount > 0) {
        db.eq.estimateMissingAudioFeatures();
        db.vibes.autoTagLibrary({ onlyUntagged: true });
      }
      return c.json({ scanRuns: [scanRun] });
    }

    const roots = db.libraryRoots.list();
    const scanRuns: ScanRun[] = [];
    let totalAdded = 0;
    for (const root of roots) {
      const scanRun = await indexer.scanRoot(root.id);
      scanRuns.push(scanRun);
      totalAdded += scanRun.addedCount;
    }
    if (totalAdded > 0) {
      db.eq.estimateMissingAudioFeatures();
      db.vibes.autoTagLibrary({ onlyUntagged: true });
    }
    return c.json({ scanRuns });
  });

  // Uploads
  routes.post("/uploads", async (c) => {
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch (err) {
      throw new ApiError(400, "VALIDATION_ERROR", "Upload request must be multipart/form-data", {
        cause: err,
      });
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      throw new ApiError(400, "VALIDATION_ERROR", 'Upload form must include a "file" field');
    }

    const rawRootId = formData.get("libraryRootId");
    let libraryRootId: string;
    if (typeof rawRootId === "string" && rawRootId.trim().length > 0) {
      libraryRootId = parseValue(IdParamSchema, rawRootId, "Invalid libraryRootId");
    } else if (rawRootId === null || (typeof rawRootId === "string" && rawRootId.trim() === "")) {
      const uploadsRoot = db.libraryRoots.list().find((root) => root.kind === "uploads");
      if (!uploadsRoot) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "No uploads LibraryRoot is configured; create an uploads root or specify libraryRootId",
        );
      }
      libraryRootId = uploadsRoot.id;
    } else {
      throw new ApiError(400, "VALIDATION_ERROR", "libraryRootId must be a string");
    }

    const rawSubdirectory = formData.get("targetSubdirectory");
    let targetSubdirectory: string | undefined;
    if (typeof rawSubdirectory === "string" && rawSubdirectory.trim().length > 0) {
      targetSubdirectory = rawSubdirectory.trim();
    } else if (rawSubdirectory !== null && typeof rawSubdirectory !== "string") {
      throw new ApiError(400, "VALIDATION_ERROR", "targetSubdirectory must be a string");
    }

    const uploadLimit = maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    if (fileEntry.size > uploadLimit) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `Uploaded file exceeds maximum allowed size (${uploadLimit} bytes)`,
      );
    }

    const data = new Uint8Array(await fileEntry.arrayBuffer());
    const result = await indexer.ingestUpload({
      libraryRootId,
      originalFilename: fileEntry.name,
      targetSubdirectory,
      data,
    });

    const profileId = getActiveProfileId(c);
    db.vibes.autoTagTrackIds([result.track.id], { onlyUntagged: true });
    const taggedTrack = db.tracks.getById(result.track.id, profileId) ?? result.track;

    return c.json(
      {
        track: taggedTrack,
        relativePath: result.relativePath,
      },
      201,
    );
  });

  return routes;
}
