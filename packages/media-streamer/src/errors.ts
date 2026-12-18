export type MediaStreamerErrorCode =
  | "VALIDATION_ERROR"
  | "PATH_TRAVERSAL"
  | "ROOT_NOT_FOUND"
  | "TRACK_FILE_NOT_FOUND"
  | "TRANSCODE_FAILED"
  | "ANALYSIS_FAILED"
  | "IO_ERROR";

export class MediaStreamerError extends Error {
  readonly code: MediaStreamerErrorCode;

  constructor(code: MediaStreamerErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MediaStreamerError";
    this.code = code;
  }
}
