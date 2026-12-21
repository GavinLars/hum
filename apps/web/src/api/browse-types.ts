import {
  type AlbumListSortField,
  type AlbumSummary,
  AlbumSummarySchema,
  type ArtistListSortField,
  type ArtistSummary,
  ArtistSummarySchema,
  type ArtistTopTracksResponse,
  ArtistTopTracksResponseSchema,
  type GenreSummary,
  GenreSummarySchema,
  type SortDirection,
} from "@hum/domain";
import { z } from "zod";

export interface AlbumPageResponse {
  readonly items: readonly AlbumSummary[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

export const AlbumPageResponseSchema: z.ZodType<AlbumPageResponse> = z.strictObject({
  items: z.array(AlbumSummarySchema),
  nextCursor: z.string().nullable(),
  totalCount: z.int().nonnegative(),
});

export interface ArtistPageResponse {
  readonly items: readonly ArtistSummary[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

export const ArtistPageResponseSchema: z.ZodType<ArtistPageResponse> = z.strictObject({
  items: z.array(ArtistSummarySchema),
  nextCursor: z.string().nullable(),
  totalCount: z.int().nonnegative(),
});

export interface GenresListResponse {
  readonly items: readonly GenreSummary[];
}

export const GenresListResponseSchema: z.ZodType<GenresListResponse> = z.strictObject({
  items: z.array(GenreSummarySchema),
});

export interface ListAlbumsParams {
  readonly q?: string | undefined;
  readonly artist?: string | undefined;
  readonly sortBy?: AlbumListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface ListArtistsParams {
  readonly q?: string | undefined;
  readonly sortBy?: ArtistListSortField | undefined;
  readonly sortDirection?: SortDirection | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface GetArtistTopTracksParams {
  readonly artist: string;
  readonly limit?: number | undefined;
  readonly refresh?: boolean | undefined;
}

export { type ArtistTopTracksResponse, ArtistTopTracksResponseSchema };

export function buildArtistTopTracksQueryString(params: GetArtistTopTracksParams): string {
  const search = new URLSearchParams();
  search.set("artist", params.artist.trim());
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  if (params.refresh === true) {
    search.set("refresh", "true");
  }
  return `?${search.toString()}`;
}

export function buildListAlbumsQueryString(params: ListAlbumsParams = {}): string {
  const search = new URLSearchParams();
  if (params.q !== undefined && params.q.trim().length > 0) {
    search.set("q", params.q.trim());
  }
  if (params.artist !== undefined && params.artist.trim().length > 0) {
    search.set("artist", params.artist.trim());
  }
  if (params.sortBy !== undefined) {
    search.set("sortBy", params.sortBy);
  }
  if (params.sortDirection !== undefined) {
    search.set("sortDirection", params.sortDirection);
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  if (params.cursor !== undefined && params.cursor.length > 0) {
    search.set("cursor", params.cursor);
  }
  const query = search.toString();
  return query.length > 0 ? `?${query}` : "";
}

export function buildListArtistsQueryString(params: ListArtistsParams = {}): string {
  const search = new URLSearchParams();
  if (params.q !== undefined && params.q.trim().length > 0) {
    search.set("q", params.q.trim());
  }
  if (params.sortBy !== undefined) {
    search.set("sortBy", params.sortBy);
  }
  if (params.sortDirection !== undefined) {
    search.set("sortDirection", params.sortDirection);
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  if (params.cursor !== undefined && params.cursor.length > 0) {
    search.set("cursor", params.cursor);
  }
  const query = search.toString();
  return query.length > 0 ? `?${query}` : "";
}
