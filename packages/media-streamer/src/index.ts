import type { StreamProfile } from "@hum/domain";

/**
 * Deep module entry point for path-safe HTTP Range streaming and FFmpeg transcoding.
 * Implemented in Ticket 005.
 */
export interface ResolvedStream {
  readonly profile: StreamProfile;
  readonly contentType: string;
}
