import {
  type GenreSummary,
  type LibraryRoot,
  type LibraryRootKind,
  LibraryRootSchema,
  type LibrarySettingsStatus,
  LibrarySettingsStatusSchema,
  type Lyrics,
  type LyricsCandidate,
  LyricsCandidateSchema,
  LyricsSchema,
  type Preference,
  type SaveTrackLyricsInput,
  type ScanRun,
  ScanRunSchema,
  type SortDirection,
  type StreamProfile,
  type Tag,
  TagSchema,
  type Track,
  type TrackListSortField,
  TrackListSortFieldSchema,
  TrackSchema,
  type TranscodeFormat,
  TranscodeFormatSchema,
  type UpdateLibrarySettingsInput,
} from "@hum/domain";
import { z } from "zod";
import {
  type AlbumPageResponse,
  AlbumPageResponseSchema,
  type ArtistPageResponse,
  ArtistPageResponseSchema,
  GenresListResponseSchema,
  type ListAlbumsParams,
  type ListArtistsParams,
  buildListAlbumsQueryString,
  buildListArtistsQueryString,
} from "./browse-types.js";
import { type EqApiClientMethods, createEqApiMethods } from "./eq-types.js";
import { type MetadataApiClientMethods, createMetadataApiMethods } from "./metadata-types.js";
import { type PlaylistApiClientMethods, createPlaylistApiMethods } from "./playlist-types.js";
import {
  type SmartPlaylistApiClientMethods,
  createSmartPlaylistApiMethods,
} from "./smart-playlist-types.js";
import { type StatsApiClientMethods, createStatsApiMethods } from "./stats-types.js";

export type {
  CreateListeningProfileInput,
  UpdateListeningProfileInput,
  UpsertTrackEqOverrideInput,
} from "./eq-types.js";
export type { StartMetadataEnrichmentRequestOptions } from "./metadata-types.js";
export type {
  AddPlaylistTracksResponse,
  PlaylistDetailResponse,
} from "./playlist-types.js";
export type {
  CreateSmartPlaylistInput,
  PreviewSmartPlaylistInput,
  SmartPlaylistPreviewResponse,
  SmartPlaylistTracksResponse,
  UpdateSmartPlaylistInput,
} from "./smart-playlist-types.js";
export {
  type GetRecapParams,
  type RecordPlayEventOptions,
  type RecordPlayEventResponse,
  buildGetRecapQueryString,
} from "./stats-types.js";
export {
  type AlbumPageResponse,
  type ArtistPageResponse,
  type ListAlbumsParams,
  type ListArtistsParams,
  type TrackListSortField,
  TrackListSortFieldSchema,
  buildListAlbumsQueryString,
  buildListArtistsQueryString,
};

export interface TrackPageResponse {
  readonly items: readonly Track[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

const TrackPageResponseSchema: z.ZodType<TrackPageResponse> = z.strictObject({
  items: z.array(TrackSchema),
  nextCursor: z.string().nullable(),
  totalCount: z.int().nonnegative(),
});

export interface AuthStatusResponse {
  readonly authEnabled: boolean;
  readonly authenticated: boolean;
}

const AuthStatusResponseSchema: z.ZodType<AuthStatusResponse> = z.strictObject({
  authEnabled: z.boolean(),
  authenticated: z.boolean(),
});

const TrackEnvelopeSchema = z.strictObject({
  track: TrackSchema,
});

const LyricsEnvelopeSchema = z.strictObject({
  lyrics: LyricsSchema,
});

const LyricsCandidatesEnvelopeSchema = z.strictObject({
  candidates: z.array(LyricsCandidateSchema),
});

const UploadTrackResponseSchema = z.strictObject({
  track: TrackSchema,
  relativePath: z.string(),
});

const TagsListResponseSchema = z.strictObject({
  items: z.array(TagSchema),
});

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

export interface CreateLibraryRootInput {
  readonly name: string;
  readonly path: string;
  readonly kind: LibraryRootKind;
}

const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export class HumApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HumApiError";
    this.status = status;
    this.code = code;
  }
}

export interface ListTracksParams {
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly sortBy?: TrackListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly preference?: Preference | undefined;
  readonly tag?: string | undefined;
  readonly genre?: string | undefined;
  readonly artist?: string | undefined;
  readonly album?: string | undefined;
  readonly libraryRootId?: string | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly onlyHiddenLive?: boolean | undefined;
}

export interface TrackMetadataUpdate {
  readonly title?: string | undefined;
  readonly artist?: string | null | undefined;
  readonly album?: string | null | undefined;
  readonly albumArtist?: string | null | undefined;
  readonly trackNumber?: number | null | undefined;
  readonly year?: number | null | undefined;
  readonly genres?: readonly string[] | undefined;
}

export interface UploadTrackResult {
  readonly track: Track;
  readonly relativePath: string;
}

export interface StreamUrlOptions {
  readonly profile?: StreamProfile | undefined;
  readonly maxBitrateKbps?: number | undefined;
  readonly format?: TranscodeFormat | undefined;
}

export interface ArtworkUrlOptions {
  readonly square?: boolean | undefined;
}

export type PrewarmTrackResponse =
  | {
      readonly status: "not_needed";
      readonly profile: "direct";
      readonly transcodeFormat: null;
      readonly targetBitrateKbps: null;
    }
  | {
      readonly status: "cached" | "warming";
      readonly profile: "transcoded";
      readonly transcodeFormat: TranscodeFormat;
      readonly targetBitrateKbps: number;
    };

const PrewarmTrackResponseSchema: z.ZodType<PrewarmTrackResponse> = z.discriminatedUnion(
  "profile",
  [
    z.strictObject({
      status: z.literal("not_needed"),
      profile: z.literal("direct"),
      transcodeFormat: z.null(),
      targetBitrateKbps: z.null(),
    }),
    z.strictObject({
      status: z.enum(["cached", "warming"]),
      profile: z.literal("transcoded"),
      transcodeFormat: TranscodeFormatSchema,
      targetBitrateKbps: z.int().positive(),
    }),
  ],
);

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HumApiClient
  extends EqApiClientMethods,
    MetadataApiClientMethods,
    PlaylistApiClientMethods,
    SmartPlaylistApiClientMethods,
    StatsApiClientMethods {
  getAuthStatus(signal?: AbortSignal): Promise<AuthStatusResponse>;
  login(passphrase: string): Promise<AuthStatusResponse>;
  logout(): Promise<AuthStatusResponse>;
  listTracks(params?: ListTracksParams, signal?: AbortSignal): Promise<TrackPageResponse>;
  listAlbums(params?: ListAlbumsParams, signal?: AbortSignal): Promise<AlbumPageResponse>;
  listArtists(params?: ListArtistsParams, signal?: AbortSignal): Promise<ArtistPageResponse>;
  listGenres(signal?: AbortSignal): Promise<readonly GenreSummary[]>;
  setTrackPreference(trackId: string, preference: Preference): Promise<Track>;
  updateTrackMetadata(trackId: string, patch: TrackMetadataUpdate): Promise<Track>;
  attachTrackTag(trackId: string, tagName: string): Promise<Track>;
  detachTrackTag(trackId: string, tagName: string): Promise<Track>;
  recordTrackPlay(trackId: string): Promise<Track>;
  getTrackLyrics(
    trackId: string,
    signal?: AbortSignal,
    options?: { readonly refresh?: boolean | undefined },
  ): Promise<Lyrics>;
  getTrackLyricsCandidates(
    trackId: string,
    query?: string,
    signal?: AbortSignal,
  ): Promise<readonly LyricsCandidate[]>;
  saveTrackLyrics(trackId: string, input: SaveTrackLyricsInput): Promise<Lyrics>;
  prewarmTrack(
    trackId: string,
    options?: StreamUrlOptions,
    signal?: AbortSignal,
  ): Promise<PrewarmTrackResponse>;
  listTags(signal?: AbortSignal): Promise<readonly Tag[]>;
  listLibraryRoots(signal?: AbortSignal): Promise<readonly LibraryRoot[]>;
  createLibraryRoot(input: CreateLibraryRootInput): Promise<LibraryRoot>;
  deleteLibraryRoot(id: string): Promise<void>;
  listScanRuns(limit?: number, signal?: AbortSignal): Promise<readonly ScanRun[]>;
  triggerScan(libraryRootId?: string): Promise<readonly ScanRun[]>;
  getLibrarySettings(signal?: AbortSignal): Promise<LibrarySettingsStatus>;
  updateLibrarySettings(patch: UpdateLibrarySettingsInput): Promise<LibrarySettingsStatus>;
  uploadTrackFile(file: File, libraryRootId?: string): Promise<UploadTrackResult>;
  getTrackStreamUrl(trackId: string, options?: StreamUrlOptions): string;
  getArtworkUrl(artworkHash: string, options?: ArtworkUrlOptions): string;
}

async function readErrorResponse(response: Response): Promise<HumApiError> {
  try {
    const raw: unknown = await response.json();
    const parsed = ApiErrorEnvelopeSchema.safeParse(raw);
    if (parsed.success) {
      return new HumApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Ignore non-JSON error payloads and fall back to status text.
  }
  return new HumApiError(
    response.status,
    response.status === 401 ? "UNAUTHORIZED" : "HTTP_ERROR",
    response.statusText || `Request failed with status ${response.status}`,
  );
}

async function parseJsonResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
  endpoint: string,
): Promise<T> {
  if (!response.ok) {
    throw await readErrorResponse(response);
  }
  const raw: unknown = await response.json();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new HumApiError(
      502,
      "INVALID_RESPONSE",
      `Unexpected response from ${endpoint}: ${issueSummary}`,
    );
  }
  return parsed.data;
}

export function buildListTracksQueryString(params: ListTracksParams = {}): string {
  const search = new URLSearchParams();
  if (params.q !== undefined && params.q.trim().length > 0) {
    search.set("q", params.q.trim());
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  if (params.cursor !== undefined && params.cursor.length > 0) {
    search.set("cursor", params.cursor);
  }
  if (params.sortBy !== undefined) {
    search.set("sortBy", params.sortBy);
  }
  if (params.sortDirection !== undefined) {
    search.set("sortDirection", params.sortDirection);
  }
  if (params.preference !== undefined) {
    search.set("preference", params.preference);
  }
  if (params.tag !== undefined && params.tag.trim().length > 0) {
    search.set("tag", params.tag.trim());
  }
  if (params.genre !== undefined && params.genre.trim().length > 0) {
    search.set("genre", params.genre.trim());
  }
  if (params.artist !== undefined && params.artist.trim().length > 0) {
    search.set("artist", params.artist.trim());
  }
  if (params.album !== undefined && params.album.trim().length > 0) {
    search.set("album", params.album.trim());
  }
  if (params.libraryRootId !== undefined && params.libraryRootId.trim().length > 0) {
    search.set("libraryRootId", params.libraryRootId.trim());
  }
  if (params.hideLiveRecordings !== undefined) {
    search.set("hideLiveRecordings", String(params.hideLiveRecordings));
  }
  if (params.onlyHiddenLive !== undefined) {
    search.set("onlyHiddenLive", String(params.onlyHiddenLive));
  }
  const query = search.toString();
  return query.length > 0 ? `?${query}` : "";
}

function buildStreamOptionsQueryString(streamOptions: StreamUrlOptions = {}): string {
  const params = new URLSearchParams();
  if (streamOptions.profile !== undefined) {
    params.set("profile", streamOptions.profile);
  }
  if (streamOptions.maxBitrateKbps !== undefined) {
    params.set("maxBitrateKbps", String(streamOptions.maxBitrateKbps));
  }
  if (streamOptions.format !== undefined) {
    params.set("format", streamOptions.format);
  }
  const qs = params.toString();
  return qs.length > 0 ? `?${qs}` : "";
}

export function createHumApiClient(
  options: {
    readonly baseUrl?: string | undefined;
    readonly fetchImpl?: FetchLike | undefined;
  } = {},
): HumApiClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const fetchFn: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function requestJson<T>(
    path: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
  ): Promise<T> {
    const response = await fetchFn(`${baseUrl}${path}`, {
      credentials: "same-origin",
      ...init,
    });
    return parseJsonResponse(response, schema, path);
  }

  async function requestVoid(path: string, init: RequestInit): Promise<void> {
    const response = await fetchFn(`${baseUrl}${path}`, {
      credentials: "same-origin",
      ...init,
    });
    if (!response.ok) {
      throw await readErrorResponse(response);
    }
  }

  return {
    ...createEqApiMethods(requestJson, requestVoid),
    ...createMetadataApiMethods(requestJson),
    ...createPlaylistApiMethods(requestJson, requestVoid),
    ...createSmartPlaylistApiMethods(requestJson, requestVoid),
    ...createStatsApiMethods(requestJson),
    getAuthStatus(signal?: AbortSignal): Promise<AuthStatusResponse> {
      return requestJson("/api/auth/status", AuthStatusResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    login(passphrase: string): Promise<AuthStatusResponse> {
      return requestJson("/api/auth/login", AuthStatusResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase }),
      });
    },

    logout(): Promise<AuthStatusResponse> {
      return requestJson("/api/auth/logout", AuthStatusResponseSchema, {
        method: "POST",
      });
    },

    listTracks(params: ListTracksParams = {}, signal?: AbortSignal): Promise<TrackPageResponse> {
      const qs = buildListTracksQueryString(params);
      return requestJson(`/api/tracks${qs}`, TrackPageResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    listAlbums(params: ListAlbumsParams = {}, signal?: AbortSignal): Promise<AlbumPageResponse> {
      const qs = buildListAlbumsQueryString(params);
      return requestJson(`/api/albums${qs}`, AlbumPageResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    listArtists(params: ListArtistsParams = {}, signal?: AbortSignal): Promise<ArtistPageResponse> {
      const qs = buildListArtistsQueryString(params);
      return requestJson(`/api/artists${qs}`, ArtistPageResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    async listGenres(signal?: AbortSignal): Promise<readonly GenreSummary[]> {
      const result = await requestJson("/api/genres", GenresListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    async setTrackPreference(trackId: string, preference: Preference): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/preference`,
        TrackEnvelopeSchema,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preference }),
        },
      );
      return result.track;
    },

    async updateTrackMetadata(trackId: string, patch: TrackMetadataUpdate): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/metadata`,
        TrackEnvelopeSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      return result.track;
    },

    async attachTrackTag(trackId: string, tagName: string): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/tags`,
        TrackEnvelopeSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: tagName }),
        },
      );
      return result.track;
    },

    async detachTrackTag(trackId: string, tagName: string): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/tags/${encodeURIComponent(tagName)}`,
        TrackEnvelopeSchema,
        {
          method: "DELETE",
        },
      );
      return result.track;
    },

    async recordTrackPlay(trackId: string): Promise<Track> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/play`,
        TrackEnvelopeSchema,
        {
          method: "POST",
        },
      );
      return result.track;
    },

    async getTrackLyrics(
      trackId: string,
      signal?: AbortSignal,
      options?: { readonly refresh?: boolean | undefined },
    ): Promise<Lyrics> {
      const suffix = options?.refresh === true ? "?refresh=true" : "";
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/lyrics${suffix}`,
        LyricsEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.lyrics;
    },

    async getTrackLyricsCandidates(
      trackId: string,
      query?: string,
      signal?: AbortSignal,
    ): Promise<readonly LyricsCandidate[]> {
      const trimmed = query?.trim() ?? "";
      const suffix = trimmed.length > 0 ? `?q=${encodeURIComponent(trimmed)}` : "";
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/lyrics/candidates${suffix}`,
        LyricsCandidatesEnvelopeSchema,
        {
          method: "GET",
          ...(signal ? { signal } : {}),
        },
      );
      return result.candidates;
    },

    async saveTrackLyrics(trackId: string, input: SaveTrackLyricsInput): Promise<Lyrics> {
      const result = await requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/lyrics`,
        LyricsEnvelopeSchema,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(input),
        },
      );
      return result.lyrics;
    },

    prewarmTrack(
      trackId: string,
      streamOptions: StreamUrlOptions = {},
      signal?: AbortSignal,
    ): Promise<PrewarmTrackResponse> {
      const suffix = buildStreamOptionsQueryString(streamOptions);
      return requestJson(
        `/api/tracks/${encodeURIComponent(trackId)}/prewarm${suffix}`,
        PrewarmTrackResponseSchema,
        {
          method: "POST",
          ...(signal ? { signal } : {}),
        },
      );
    },

    async listTags(signal?: AbortSignal): Promise<readonly Tag[]> {
      const result = await requestJson("/api/tags", TagsListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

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

    getTrackStreamUrl(trackId: string, streamOptions: StreamUrlOptions = {}): string {
      const suffix = buildStreamOptionsQueryString(streamOptions);
      return `${baseUrl}/api/tracks/${encodeURIComponent(trackId)}/stream${suffix}`;
    },

    getArtworkUrl(artworkHash: string, artworkOptions?: ArtworkUrlOptions): string {
      const suffix = artworkOptions?.square ? "?square=1" : "";
      return `${baseUrl}/api/artwork/${encodeURIComponent(artworkHash)}${suffix}`;
    },
  };
}

export const defaultApiClient: HumApiClient = createHumApiClient();
