import {
  type LibraryRoot,
  type LibraryRootKind,
  LibraryRootSchema,
  type LibrarySettingsStatus,
  LibrarySettingsStatusSchema,
  type ScanRun,
  ScanRunSchema,
  type Track,
  TrackSchema,
  type UpdateLibrarySettingsInput,
} from "@hum/domain";
import { z } from "zod";

const LibraryRootsResponseSchema = z.strictObject({
  items: z.array(LibraryRootSchema),
});

const LibraryRootEnvelopeSchema = z.strictObject({
  libraryRoot: LibraryRootSchema,
});

const ScanRunsListResponseSchema = z.strictObject({
  items: z.array(ScanRunSchema),
});

const TriggerScanResponseSchema = z.strictObject({
  scanRuns: z.array(ScanRunSchema),
});

const UploadTrackResponseSchema = z.strictObject({
  track: TrackSchema,
  relativePath: z.string(),
});

export interface CreateLibraryRootInput {
  readonly name: string;
  readonly path: string;
  readonly kind: LibraryRootKind;
}

export interface UploadTrackResult {
  readonly track: Track;
  readonly relativePath: string;
}

export interface LibraryAdminApiClientMethods {
  listLibraryRoots(signal?: AbortSignal): Promise<readonly LibraryRoot[]>;
  createLibraryRoot(input: CreateLibraryRootInput): Promise<LibraryRoot>;
  deleteLibraryRoot(id: string): Promise<void>;
  listScanRuns(limit?: number, signal?: AbortSignal): Promise<readonly ScanRun[]>;
  triggerScan(libraryRootId?: string): Promise<readonly ScanRun[]>;
  getLibrarySettings(signal?: AbortSignal): Promise<LibrarySettingsStatus>;
  updateLibrarySettings(patch: UpdateLibrarySettingsInput): Promise<LibrarySettingsStatus>;
  uploadTrackFile(file: File, libraryRootId?: string): Promise<UploadTrackResult>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;
type RequestVoidFn = (path: string, init: RequestInit) => Promise<void>;

export function createLibraryAdminApiMethods(
  requestJson: RequestJsonFn,
  requestVoid: RequestVoidFn,
): LibraryAdminApiClientMethods {
  return {
    async listLibraryRoots(signal?: AbortSignal): Promise<readonly LibraryRoot[]> {
      const result = await requestJson("/api/library-roots", LibraryRootsResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    async createLibraryRoot(input: CreateLibraryRootInput): Promise<LibraryRoot> {
      const result = await requestJson("/api/library-roots", LibraryRootEnvelopeSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return result.libraryRoot;
    },

    deleteLibraryRoot(id: string): Promise<void> {
      return requestVoid(`/api/library-roots/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    async listScanRuns(limit?: number, signal?: AbortSignal): Promise<readonly ScanRun[]> {
      const query = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : "";
      const result = await requestJson(`/api/scans${query}`, ScanRunsListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    async triggerScan(libraryRootId?: string): Promise<readonly ScanRun[]> {
      const body =
        libraryRootId !== undefined && libraryRootId.trim().length > 0
          ? { libraryRootId: libraryRootId.trim() }
          : {};
      const result = await requestJson("/api/scans", TriggerScanResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return result.scanRuns;
    },

    getLibrarySettings(signal?: AbortSignal): Promise<LibrarySettingsStatus> {
      return requestJson("/api/settings", LibrarySettingsStatusSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    updateLibrarySettings(patch: UpdateLibrarySettingsInput): Promise<LibrarySettingsStatus> {
      return requestJson("/api/settings", LibrarySettingsStatusSchema, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
    },

    uploadTrackFile(file: File, libraryRootId?: string): Promise<UploadTrackResult> {
      const formData = new FormData();
      formData.append("file", file);
      if (libraryRootId !== undefined && libraryRootId.trim().length > 0) {
        formData.append("libraryRootId", libraryRootId.trim());
      }
      return requestJson("/api/uploads", UploadTrackResponseSchema, {
        method: "POST",
        body: formData,
      });
    },
  };
}
