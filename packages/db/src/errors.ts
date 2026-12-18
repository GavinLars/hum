export type HumDatabaseErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_CURSOR"
  | "CONFLICT"
  | "NOT_FOUND"
  | "MIGRATION_ERROR";

export class HumDatabaseError extends Error {
  public readonly code: HumDatabaseErrorCode;

  public constructor(code: HumDatabaseErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "HumDatabaseError";
    this.code = code;
  }
}
