/**
 * Deep module entry point for incremental folder scanning, watching, and upload ingestion.
 */

import type { LibraryRoot } from "@hum/domain";

export interface LibraryIndexerConfig {
  readonly roots: readonly LibraryRoot[];
}

export {
  type ArtistMediaFileMimeType,
  type ArtistMediaStore,
  type ArtistMediaStoreOptions,
  type ResolvedArtistMediaFile,
  type StoredArtistMediaFile,
  computeArtistMediaDirSlug,
  createArtistMediaStore,
  detectMp4VideoMagicBytes,
  extractArtistMediaVersionTag,
  validateArtistHeroVideoBytes,
  validateArtistImageBytes,
} from "./artist-media-store.js";
export {
  type ArtworkCache,
  type ArtworkCacheOptions,
  DEFAULT_MAX_ARTWORK_BYTES,
  type ExtractedArtwork,
  type OpenedArtwork,
  type ResolvedArtworkFile,
  type StoredArtwork,
  createArtworkCache,
} from "./artwork-cache.js";
export {
  type ContentRatingTagSource,
  extractContentRatingFromTags,
} from "./content-rating.js";
export { LibraryIndexerError, type LibraryIndexerErrorCode } from "./errors.js";
export {
  createLibraryIndexer,
  type IngestUploadInput,
  type IngestUploadResult,
  type LibraryIndexer,
  type LibraryIndexerOptions,
  type LibraryIndexerStore,
  type ScanFileError,
  type ScanRootOptions,
  type WatchHandle,
  type WatchRootOptions,
} from "./indexer.js";
export {
  type AudioFileMetadata,
  type AudioMetadataReadContext,
  type AudioMetadataReader,
  type NativeTagEntry,
  type TrackNumberTagSource,
  extractDiscNumberFromTags,
  extractTrackNumberFromTags,
  parseDiscNumberValue,
  parseTrackNumberValue,
  readAudioMetadata,
} from "./metadata-reader.js";
export {
  isSupportedAudioExtension,
  SUPPORTED_AUDIO_EXTENSIONS,
  type SupportedAudioExtension,
} from "./path-safety.js";
