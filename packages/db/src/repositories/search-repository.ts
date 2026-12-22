import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type AlbumSummary,
  type ArtistSummary,
  ArtworkHashSchema,
  BUILT_IN_VIBES,
  DEFAULT_UNIVERSAL_SEARCH_LIMIT,
  MAX_UNIVERSAL_SEARCH_LIMIT,
  MAX_UNIVERSAL_SEARCH_QUERY_LENGTH,
  type PlaylistSummary,
  type SmartPlaylist,
  type Track,
  type UniversalSearchResult,
  type Vibe,
  normalizeSearchText,
  scoreSearchField,
  selectTopSearchResult,
  tokenizeSearchQuery,
} from "@hum/domain";
import { z } from "zod";
import { HumDatabaseError } from "../errors.js";
import type { NodeSQLiteDatabase } from "../node-sqlite-driver.js";
import type { HumSchema } from "../schema.js";
import type { SmartPlaylistRepository } from "./other-repositories.js";
import type { PlaylistRepository } from "./playlist-repository.js";
import { resolveProfileId } from "./profile-repository.js";
import {
  EXCLUDE_UNCLEANED_EXPLICIT_SQL,
  EXCLUDE_UNLIKED_LIVE_SQL,
  RawTrackRowSchema,
  buildProfilePreferenceJoinSql,
  buildProfileTrackQueryParts,
  hydrateTrackRows,
  rawRowToTrackRow,
} from "./track-query-helpers.js";

const UniversalSearchInputSchema: z.ZodType<UniversalSearchInput> = z.strictObject({
  query: z.string().max(MAX_UNIVERSAL_SEARCH_QUERY_LENGTH),
  limit: z
    .int()
    .min(1, "limit must be at least 1")
    .max(MAX_UNIVERSAL_SEARCH_LIMIT, `limit must not exceed ${MAX_UNIVERSAL_SEARCH_LIMIT}`)
    .optional(),
  includeMissing: z.boolean().optional(),
  hideLiveRecordings: z.boolean().optional(),
  familyMode: z.boolean().optional(),
  profileId: z.string().trim().min(1).max(200).optional(),
});

export interface UniversalSearchInput {
  readonly query: string;
  readonly limit?: number | undefined;
  readonly includeMissing?: boolean | undefined;
  readonly hideLiveRecordings?: boolean | undefined;
  readonly familyMode?: boolean | undefined;
  readonly profileId?: string | undefined;
}

export interface SearchRepository {
  search(input: UniversalSearchInput): UniversalSearchResult;
}

const RawAlbumSearchRowSchema = z.strictObject({
  album: z.string().trim().min(1),
  artist: z.string().trim().min(1).nullable(),
  artwork_hash: ArtworkHashSchema.nullable(),
  year: z.int().min(1000).max(9999).nullable(),
  track_count: z.int().positive(),
  total_duration_seconds: z.number().finite().nonnegative(),
});

const RawArtistSearchRowSchema = z.strictObject({
  artist: z.string().trim().min(1),
  artwork_hash: ArtworkHashSchema.nullable(),
  album_count: z.int().nonnegative(),
  track_count: z.int().positive(),
  total_duration_seconds: z.number().finite().nonnegative(),
});

const RawIdRowSchema = z.strictObject({
  id: z.string().min(1),
});

const ALBUM_SEARCH_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawAlbumSearchRowSchema.shape, string>
> = {
  album: "t.album AS album",
  artist:
    "COALESCE(MAX(NULLIF(TRIM(t.album_artist), '')), MIN(NULLIF(TRIM(t.artist), ''))) AS artist",
  artwork_hash: "MAX(t.artwork_hash) AS artwork_hash",
  year: "MAX(t.year) AS year",
  track_count: "COUNT(*) AS track_count",
  total_duration_seconds: "COALESCE(SUM(t.duration_seconds), 0) AS total_duration_seconds",
};

const ARTIST_SEARCH_SELECT_EXPRESSIONS: Readonly<
  Record<keyof typeof RawArtistSearchRowSchema.shape, string>
> = {
  artist: "MIN(hum_primary_artist(t.artist, t.album_artist)) AS artist",
  artwork_hash: "MAX(t.artwork_hash) AS artwork_hash",
  album_count:
    "COUNT(DISTINCT CASE WHEN t.album IS NOT NULL AND TRIM(t.album) != '' THEN t.album END) AS album_count",
  track_count: "COUNT(*) AS track_count",
  total_duration_seconds: "COALESCE(SUM(t.duration_seconds), 0) AS total_duration_seconds",
};

const ALBUM_SEARCH_SELECT_SQL = Object.values(ALBUM_SEARCH_SELECT_EXPRESSIONS).join(", ");
const ARTIST_SEARCH_SELECT_SQL = Object.values(ARTIST_SEARCH_SELECT_EXPRESSIONS).join(", ");

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown, context: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HumDatabaseError(
      "VALIDATION_ERROR",
      `${context}: ${result.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  return result.data;
}

function escapeLikePattern(token: string): string {
  const escaped = token.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
  return `%${escaped}%`;
}

function buildTokenLikeClauses(
  expressionSql: string,
  tokens: readonly string[],
): { readonly clauseSql: string; readonly params: readonly SQLInputValue[] } {
  const predicates: string[] = [];
  const params: SQLInputValue[] = [];
  for (const token of tokens) {
    predicates.push(`${expressionSql} LIKE ? ESCAPE '\\'`);
    params.push(escapeLikePattern(token));
  }
  return {
    clauseSql: predicates.join(" AND "),
    params,
  };
}

function scoreTrack(track: Track, rawQuery: string): number {
  const titleScore = scoreSearchField(track.metadata.title, rawQuery);
  const artistScore = scoreSearchField(track.metadata.artist, rawQuery) * 0.78;
  const albumScore = scoreSearchField(track.metadata.album, rawQuery) * 0.72;
  const combinedScore =
    scoreSearchField(
      `${track.metadata.title} ${track.metadata.artist ?? ""} ${track.metadata.album ?? ""}`,
      rawQuery,
    ) * 0.75;
  return Math.max(titleScore, artistScore, albumScore, combinedScore);
}

function scoreAlbum(album: AlbumSummary, rawQuery: string): number {
  return Math.max(
    scoreSearchField(album.album, rawQuery),
    scoreSearchField(album.artist, rawQuery) * 0.76,
    scoreSearchField(`${album.album} ${album.artist ?? ""}`, rawQuery) * 0.72,
  );
}

export interface SearchRepositoryDeps {
  readonly db: NodeSQLiteDatabase<HumSchema>;
  readonly rawClient: DatabaseSync;
  readonly playlists: PlaylistRepository;
  readonly smartPlaylists: SmartPlaylistRepository;
}

export function createSearchRepository({
  db,
  rawClient,
  playlists,
  smartPlaylists,
}: SearchRepositoryDeps): SearchRepository {
  return {
    search(input: UniversalSearchInput): UniversalSearchResult {
      const parsed = parseOrThrow(UniversalSearchInputSchema, input, "Invalid search query");
      const trimmedQuery = parsed.query.trim();
      const limit = parsed.limit ?? DEFAULT_UNIVERSAL_SEARCH_LIMIT;
      const includeMissing = parsed.includeMissing ?? false;
      const hideLiveRecordings = parsed.hideLiveRecordings ?? false;
      const familyMode = parsed.familyMode ?? false;
      const profileId = resolveProfileId(parsed.profileId);
      const tokens = tokenizeSearchQuery(trimmedQuery);

      if (tokens.length === 0) {
        return {
          query: trimmedQuery,
          topResult: null,
          tracks: [],
          albums: [],
          artists: [],
          playlists: [],
          smartPlaylists: [],
          vibes: [],
        };
      }

      const candidateLimit = Math.min(limit * 4, 80);
      const parts = buildProfileTrackQueryParts(profileId);
      const prefJoinSql = buildProfilePreferenceJoinSql();

      // 1. Tracks
      const trackWhere: string[] = [];
      const trackParams: SQLInputValue[] = [...parts.joinParams];
      if (!includeMissing) {
        trackWhere.push("t.missing = 0");
      }
      if (hideLiveRecordings) {
        trackWhere.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (familyMode) {
        trackWhere.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }
      const trackTokenMatch = buildTokenLikeClauses(
        "hum_normalize_search(COALESCE(t.title, '') || ' ' || COALESCE(t.artist, '') || ' ' || COALESCE(t.album, '') || ' ' || COALESCE(t.album_artist, ''))",
        tokens,
      );
      trackWhere.push(trackTokenMatch.clauseSql);
      trackParams.push(...trackTokenMatch.params);

      const rawTrackRows = rawClient
        .prepare(
          `SELECT ${parts.selectColumnsSql}
           FROM tracks t
           ${parts.joinsSql}
           WHERE ${trackWhere.join(" AND ")}
           ORDER BY (${parts.preferenceExpr} = 'liked') DESC, ${parts.playCountExpr} DESC, t.title COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(...trackParams, candidateLimit);

      const hydratedTracks = hydrateTrackRows(
        db,
        rawTrackRows.map((raw) =>
          rawRowToTrackRow(parseOrThrow(RawTrackRowSchema, raw, "Corrupt search Track row")),
        ),
      );
      const tracks: Track[] = [...hydratedTracks]
        .sort((a, b) => {
          const scoreDiff = scoreTrack(b, trimmedQuery) - scoreTrack(a, trimmedQuery);
          if (scoreDiff !== 0) {
            return scoreDiff;
          }
          if (a.preference === "liked" && b.preference !== "liked") {
            return -1;
          }
          if (b.preference === "liked" && a.preference !== "liked") {
            return 1;
          }
          if (b.playCount !== a.playCount) {
            return b.playCount - a.playCount;
          }
          return a.metadata.title.localeCompare(b.metadata.title);
        })
        .slice(0, limit);

      // 2. Albums
      const albumWhere: string[] = ["t.album IS NOT NULL", "TRIM(t.album) != ''"];
      if (!includeMissing) {
        albumWhere.push("t.missing = 0");
      }
      if (hideLiveRecordings) {
        albumWhere.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (familyMode) {
        albumWhere.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }
      const albumTokenMatch = buildTokenLikeClauses(
        "hum_normalize_search(t.album || ' ' || COALESCE(MAX(NULLIF(TRIM(t.album_artist), '')), MIN(NULLIF(TRIM(t.artist), '')), ''))",
        tokens,
      );
      const rawAlbumRows = rawClient
        .prepare(
          `SELECT ${ALBUM_SEARCH_SELECT_SQL}
           FROM tracks t
           ${prefJoinSql}
           WHERE ${albumWhere.join(" AND ")}
           GROUP BY t.album
           HAVING ${albumTokenMatch.clauseSql}
           ORDER BY track_count DESC, album COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(profileId, ...albumTokenMatch.params, candidateLimit);

      const albums: AlbumSummary[] = rawAlbumRows
        .map((raw) => {
          const row = parseOrThrow(RawAlbumSearchRowSchema, raw, "Corrupt search Album row");
          return {
            album: row.album,
            artist: row.artist,
            artworkHash: row.artwork_hash,
            year: row.year,
            trackCount: row.track_count,
            totalDurationSeconds: row.total_duration_seconds,
          };
        })
        .sort((a, b) => {
          const scoreDiff = scoreAlbum(b, trimmedQuery) - scoreAlbum(a, trimmedQuery);
          if (scoreDiff !== 0) {
            return scoreDiff;
          }
          if (b.trackCount !== a.trackCount) {
            return b.trackCount - a.trackCount;
          }
          return a.album.localeCompare(b.album);
        })
        .slice(0, limit);

      // 3. Artists
      const artistWhere: string[] = ["hum_primary_artist(t.artist, t.album_artist) != ''"];
      if (!includeMissing) {
        artistWhere.push("t.missing = 0");
      }
      if (hideLiveRecordings) {
        artistWhere.push(EXCLUDE_UNLIKED_LIVE_SQL);
      }
      if (familyMode) {
        artistWhere.push(EXCLUDE_UNCLEANED_EXPLICIT_SQL);
      }
      const artistTokenMatch = buildTokenLikeClauses(
        "hum_normalize_search(hum_primary_artist(t.artist, t.album_artist))",
        tokens,
      );
      artistWhere.push(artistTokenMatch.clauseSql);

      const rawArtistRows = rawClient
        .prepare(
          `SELECT ${ARTIST_SEARCH_SELECT_SQL}
           FROM tracks t
           ${prefJoinSql}
           WHERE ${artistWhere.join(" AND ")}
           GROUP BY hum_primary_artist(t.artist, t.album_artist) COLLATE NOCASE
           ORDER BY track_count DESC, artist COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(profileId, ...artistTokenMatch.params, candidateLimit);

      const artists: ArtistSummary[] = rawArtistRows
        .map((raw) => {
          const row = parseOrThrow(RawArtistSearchRowSchema, raw, "Corrupt search Artist row");
          return {
            artist: row.artist,
            artworkHash: row.artwork_hash,
            albumCount: row.album_count,
            trackCount: row.track_count,
            totalDurationSeconds: row.total_duration_seconds,
          };
        })
        .sort((a, b) => {
          const scoreDiff =
            scoreSearchField(b.artist, trimmedQuery) - scoreSearchField(a.artist, trimmedQuery);
          if (scoreDiff !== 0) {
            return scoreDiff;
          }
          if (b.trackCount !== a.trackCount) {
            return b.trackCount - a.trackCount;
          }
          return a.artist.localeCompare(b.artist);
        })
        .slice(0, limit);

      // 4. Manual Playlists
      const playlistTokenMatch = buildTokenLikeClauses(
        "hum_normalize_search(p.name || ' ' || COALESCE(p.description, ''))",
        tokens,
      );
      const rawPlaylistIdRows = rawClient
        .prepare(
          `SELECT p.id AS id
           FROM playlists p
           WHERE p.profile_id = ? AND ${playlistTokenMatch.clauseSql}
           ORDER BY p.updated_at DESC, p.name COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(profileId, ...playlistTokenMatch.params, candidateLimit);

      const matchedPlaylistIds = new Set(
        rawPlaylistIdRows.map(
          (raw) => parseOrThrow(RawIdRowSchema, raw, "Corrupt search Playlist id row").id,
        ),
      );
      const matchedPlaylists: PlaylistSummary[] =
        matchedPlaylistIds.size === 0
          ? []
          : playlists
              .list(profileId)
              .filter((p) => matchedPlaylistIds.has(p.id))
              .sort((a, b) => {
                const scoreDiff =
                  Math.max(
                    scoreSearchField(b.name, trimmedQuery),
                    scoreSearchField(b.description, trimmedQuery) * 0.65,
                  ) -
                  Math.max(
                    scoreSearchField(a.name, trimmedQuery),
                    scoreSearchField(a.description, trimmedQuery) * 0.65,
                  );
                if (scoreDiff !== 0) {
                  return scoreDiff;
                }
                return a.name.localeCompare(b.name);
              })
              .slice(0, limit);

      // 5. Smart Playlists
      const smartPlaylistTokenMatch = buildTokenLikeClauses(
        "hum_normalize_search(sp.name)",
        tokens,
      );
      const rawSmartIdRows = rawClient
        .prepare(
          `SELECT sp.id AS id
           FROM smart_playlists sp
           WHERE sp.profile_id = ? AND ${smartPlaylistTokenMatch.clauseSql}
           ORDER BY sp.name COLLATE NOCASE ASC
           LIMIT ?`,
        )
        .all(profileId, ...smartPlaylistTokenMatch.params, candidateLimit);

      const matchedSmartIds = new Set(
        rawSmartIdRows.map(
          (raw) => parseOrThrow(RawIdRowSchema, raw, "Corrupt search SmartPlaylist id row").id,
        ),
      );
      const matchedSmartPlaylists: SmartPlaylist[] =
        matchedSmartIds.size === 0
          ? []
          : smartPlaylists
              .list(profileId)
              .filter((sp) => matchedSmartIds.has(sp.id))
              .sort((a, b) => {
                const scoreDiff =
                  scoreSearchField(b.name, trimmedQuery) - scoreSearchField(a.name, trimmedQuery);
                if (scoreDiff !== 0) {
                  return scoreDiff;
                }
                return a.name.localeCompare(b.name);
              })
              .slice(0, limit);

      // 6. Built-in Vibes
      const matchedVibes: Vibe[] = BUILT_IN_VIBES.filter((vibe) => {
        const haystack = normalizeSearchText(
          `${vibe.label} ${vibe.id} ${vibe.subtitle} ${vibe.tagName}`,
        );
        return tokens.every((token) => haystack.includes(token));
      })
        .sort((a, b) => {
          const scoreA = Math.max(
            scoreSearchField(a.label, trimmedQuery),
            scoreSearchField(a.id, trimmedQuery),
            scoreSearchField(a.subtitle, trimmedQuery) * 0.6,
          );
          const scoreB = Math.max(
            scoreSearchField(b.label, trimmedQuery),
            scoreSearchField(b.id, trimmedQuery),
            scoreSearchField(b.subtitle, trimmedQuery) * 0.6,
          );
          if (scoreB !== scoreA) {
            return scoreB - scoreA;
          }
          return a.label.localeCompare(b.label);
        })
        .slice(0, limit);

      const groups = {
        tracks,
        albums,
        artists,
        playlists: matchedPlaylists,
        smartPlaylists: matchedSmartPlaylists,
        vibes: matchedVibes,
      };

      return {
        query: trimmedQuery,
        topResult: selectTopSearchResult(trimmedQuery, groups),
        ...groups,
      };
    },
  };
}
