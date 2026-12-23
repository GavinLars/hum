/**
 * Deep module entry point for compiling and evaluating SmartPlaylist RuleGroups
 * into strictly parameterized SQLite queries.
 */

export {
  type CompileSmartPlaylistOptions,
  type CompiledPlaylistQuery,
  type PlaylistQueryParam,
  type SmartPlaylistQuerySpec,
  compileSmartPlaylistQuery,
} from "./compiler.js";
export {
  type PlaylistEngine,
  type PlaylistEngineOptions,
  type PlaylistEvaluationResult,
  type SqlitePreparedStatement,
  type SqliteQueryClient,
  createPlaylistEngine,
} from "./engine.js";
export { type GenerateDjSetOptions, generateNextDjSet } from "./dj.js";
export { PlaylistEngineError, type PlaylistEngineErrorCode } from "./errors.js";
export { computeQueueFlowOrder } from "./flow-order.js";
export { type GenerateRadioOptions, generateOwnedLibraryRadio } from "./radio.js";
