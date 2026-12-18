export type LibraryIndexerErrorCode =
  | "VALIDATION_ERROR"
  | "PATH_TRAVERSAL"
  | "UNSUPPORTED_FORMAT"
  | "ROOT_NOT_FOUND"
  | "INVALID_ROOT_KIND"
  | "IO_ERROR";

export class LibraryIndexerError extends Error {
  readonly code: LibraryIndexerErrorCode;

  constructor(code: LibraryIndexerErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LibraryIndexerError";
    this.code = code;
  }
}
