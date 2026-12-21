export type PlaylistEngineErrorCode = "VALIDATION_ERROR" | "NOT_FOUND" | "EXECUTION_ERROR";

export class PlaylistEngineError extends Error {
  public readonly code: PlaylistEngineErrorCode;

  public constructor(
    code: PlaylistEngineErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "PlaylistEngineError";
    this.code = code;
  }
}
