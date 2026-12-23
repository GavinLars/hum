import Foundation

/// Narrow sync transport seam for flushing queued offline `PlayEvent` and `Preference` mutations.
/// Conformed to by `HumAPIClient` and mockable in `HumKit` unit tests.
public protocol OfflineMutationSyncing: Sendable {
    func recordPlayEvent(
        trackId: String,
        input: RecordPlayEventInput
    ) async throws -> RecordPlayEventResult

    func setTrackPreference(
        trackId: String,
        preference: Preference
    ) async throws -> Track
}

extension HumAPIClient: OfflineMutationSyncing {}

/// Discriminated mutation payload persisted in the per-`profileId` offline outbox.
public enum OfflineMutationPayload: Codable, Equatable, Sendable {
    case playEvent(trackId: String, input: RecordPlayEventInput, playSessionId: UUID)
    case setPreference(trackId: String, preference: Preference)

    private enum CodingKeys: String, CodingKey {
        case kind
        case trackId
        case input
        case playSessionId
        case preference
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "playEvent":
            let trackId = try container.decode(String.self, forKey: .trackId)
            let input = try container.decode(RecordPlayEventInput.self, forKey: .input)
            let playSessionId = try container.decode(UUID.self, forKey: .playSessionId)
            self = .playEvent(trackId: trackId, input: input, playSessionId: playSessionId)
        case "setPreference":
            let trackId = try container.decode(String.self, forKey: .trackId)
            let preference = try container.decode(Preference.self, forKey: .preference)
            self = .setPreference(trackId: trackId, preference: preference)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "Unknown OfflineMutationPayload kind: \(kind)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .playEvent(trackId, input, playSessionId):
            try container.encode("playEvent", forKey: .kind)
            try container.encode(trackId, forKey: .trackId)
            try container.encode(input, forKey: .input)
            try container.encode(playSessionId, forKey: .playSessionId)
        case let .setPreference(trackId, preference):
            try container.encode("setPreference", forKey: .kind)
            try container.encode(trackId, forKey: .trackId)
            try container.encode(preference, forKey: .preference)
        }
    }
}

/// Durable queued offline mutation tagged with its owning `profileId` and retry backoff metadata.
public struct OfflineMutationRecord: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public let profileId: String
    public let payload: OfflineMutationPayload
    public let createdAt: String
    public var attemptCount: Int
    public var nextAttemptAt: Date?
    public var lastError: String?

    public init(
        id: UUID = UUID(),
        profileId: String,
        payload: OfflineMutationPayload,
        createdAt: String,
        attemptCount: Int = 0,
        nextAttemptAt: Date? = nil,
        lastError: String? = nil
    ) {
        self.id = id
        self.profileId = profileId
        self.payload = payload
        self.createdAt = createdAt
        self.attemptCount = attemptCount
        self.nextAttemptAt = nextAttemptAt
        self.lastError = lastError
    }
}

/// Error classification for offline outbox sync failures.
public enum OfflineSyncErrorDisposition: Equatable, Sendable {
    /// Permanent `4xx` poison pills (`400`, `404`, `422`) — dropped immediately so they never block the queue.
    case dropPermanent
    /// Transient transport, `5xx`, `408`, or `429` failure — retained and retried with bounded backoff.
    case retryWithBackoff(retryAfterSeconds: TimeInterval?)
    /// Session requires re-authentication (`401` / disabled account) — retain mutation and pause flushing.
    case retainAndPauseAuth
}

/// Summary returned after an `OfflineMutationOutbox.flush(...)` pass.
public struct OfflineOutboxFlushResult: Equatable, Sendable {
    public let syncedCount: Int
    public let droppedPermanentCount: Int
    public let deferredRetryCount: Int
    public let skippedOtherProfileCount: Int
    public let pausedForAuth: Bool
    public let syncedTracks: [Track]

    public init(
        syncedCount: Int = 0,
        droppedPermanentCount: Int = 0,
        deferredRetryCount: Int = 0,
        skippedOtherProfileCount: Int = 0,
        pausedForAuth: Bool = false,
        syncedTracks: [Track] = []
    ) {
        self.syncedCount = syncedCount
        self.droppedPermanentCount = droppedPermanentCount
        self.deferredRetryCount = deferredRetryCount
        self.skippedOtherProfileCount = skippedOtherProfileCount
        self.pausedForAuth = pausedForAuth
        self.syncedTracks = syncedTracks
    }
}

/// Pure classifier & bounded exponential backoff calculator for offline outbox retries.
public enum OfflineSyncClassifier {
    public static let baseBackoffSeconds: TimeInterval = 2.0
    public static let maxBackoffSeconds: TimeInterval = 300.0 // 5 minutes ceiling

    /// Classifies an API or network error into drop (`400`/`404`/`422`), retry (`5xx`/`429`/`408`/network),
    /// or pause-until-authenticated (`401`).
    public static func classify(_ error: Error) -> OfflineSyncErrorDisposition {
        if let apiError = error as? HumAPIError {
            switch apiError {
            case .validation, .notFound:
                // 400, 404, 422 permanent poison pills -> drop immediately.
                return .dropPermanent

            case let .unexpectedResponse(statusCode, _):
                if statusCode == 400 || statusCode == 404 || statusCode == 422 {
                    return .dropPermanent
                }
                if statusCode == 401 {
                    return .retainAndPauseAuth
                }
                return .retryWithBackoff(retryAfterSeconds: nil)

            case .sessionRevoked, .missingSessionToken, .accountDisabled:
                return .retainAndPauseAuth

            case let .rateLimited(retryAfterSeconds, _):
                return .retryWithBackoff(retryAfterSeconds: retryAfterSeconds.map(TimeInterval.init))

            case .offline, .transientNetwork, .serverError, .conflict, .forbidden,
                 .invalidServerURL, .invalidCredentials, .invalidInviteCode, .decodingError:
                return .retryWithBackoff(retryAfterSeconds: nil)
            }
        }

        if error is URLError {
            return .retryWithBackoff(retryAfterSeconds: nil)
        }

        return .retryWithBackoff(retryAfterSeconds: nil)
    }

    /// Computes bounded exponential backoff (`2s, 4s, 8s, ...` capped at `300s`), honoring server
    /// `Retry-After` headers when larger (still bounded to `maxBackoffSeconds`).
    public static func computeBackoffSeconds(
        attemptCount: Int,
        retryAfterSeconds: TimeInterval? = nil
    ) -> TimeInterval {
        let exponent = max(0, min(attemptCount - 1, 10))
        let exponential = min(maxBackoffSeconds, baseBackoffSeconds * pow(2.0, Double(exponent)))
        if let retryAfterSeconds, retryAfterSeconds.isFinite, retryAfterSeconds > 0 {
            return min(maxBackoffSeconds, max(exponential, retryAfterSeconds))
        }
        return exponential
    }
}

private struct PersistedOutboxEnvelope: Codable {
    let schemaVersion: Int
    let records: [OfflineMutationRecord]
}

/// Durable, disk-backed per-`profileId` outbox for offline `PlayEvent` and `Preference` mutations.
/// Stored at `Application Support/HumOffline/<profileId>/outbox.json` with `isExcludedFromBackup = true`.
/// Enforces strict `profileId` isolation on flush, coalesces repeated `Preference` edits for the same
/// Track, deduplicates `PlayEvent`s by `playSessionId`, drops permanent `4xx` (`400`/`404`/`422`)
/// poison pills, and retries transient/`5xx`/`429` errors with bounded backoff.
public actor OfflineMutationOutbox {
    public static let fileName = "outbox.json"
    public static let schemaVersion = 1

    public let fileURL: URL

    private let fileManager: FileManager
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder
    private let nowProvider: @Sendable () -> Date
    private var records: [OfflineMutationRecord] = []
    private var isFlushing = false

    /// Creates an outbox persisted at `fileURL` (typically `<OfflineStore.rootDirectoryURL>/outbox.json`).
    public init(
        fileURL: URL,
        fileManager: FileManager = .default,
        nowProvider: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.fileURL = fileURL
        self.fileManager = fileManager
        self.nowProvider = nowProvider

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        self.encoder = encoder

        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        self.decoder = decoder

        self.records = Self.loadRecords(from: fileURL, fileManager: fileManager, decoder: decoder)
    }

    /// Convenience initializer storing the outbox directly inside an `OfflineStore`'s profile directory.
    public init(
        store: OfflineStore,
        fileManager: FileManager = .default,
        nowProvider: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.init(
            fileURL: store.rootDirectoryURL.appendingPathComponent(Self.fileName, isDirectory: false),
            fileManager: fileManager,
            nowProvider: nowProvider
        )
    }

    // MARK: - Inspection

    public func pendingRecords(forProfileId profileId: String) -> [OfflineMutationRecord] {
        records.filter { $0.profileId == profileId }
    }

    public func allRecords() -> [OfflineMutationRecord] {
        records
    }

    public func pendingCount(forProfileId profileId: String) -> Int {
        records.reduce(0) { $0 + ($1.profileId == profileId ? 1 : 0) }
    }

    // MARK: - Enqueue

    /// Queues a `PlayEvent` mutation for `profileId`, deduplicating by `playSessionId`.
    @discardableResult
    public func enqueuePlayEvent(
        _ event: PendingPlayEvent,
        profileId: String
    ) throws -> OfflineMutationRecord {
        if let existing = records.first(where: { record in
            guard record.profileId == profileId,
                  case let .playEvent(_, _, existingSessionId) = record.payload
            else {
                return false
            }
            return existingSessionId == event.playSessionId
        }) {
            return existing
        }

        let record = OfflineMutationRecord(
            profileId: profileId,
            payload: .playEvent(
                trackId: event.trackId,
                input: event.requestInput,
                playSessionId: event.playSessionId
            ),
            createdAt: Self.iso8601Timestamp(nowProvider())
        )
        records.append(record)
        try persist()
        return record
    }

    /// Queues a `Preference` mutation (`liked`/`neutral`/`disliked`) for `profileId`,
    /// coalescing any older un-flushed preference mutation for the same `(profileId, trackId)`.
    @discardableResult
    public func enqueuePreference(
        trackId: String,
        preference: Preference,
        profileId: String
    ) throws -> OfflineMutationRecord {
        records.removeAll { existing in
            guard existing.profileId == profileId,
                  case let .setPreference(existingTrackId, _) = existing.payload
            else {
                return false
            }
            return existingTrackId == trackId
        }

        let record = OfflineMutationRecord(
            profileId: profileId,
            payload: .setPreference(trackId: trackId, preference: preference),
            createdAt: Self.iso8601Timestamp(nowProvider())
        )
        records.append(record)
        try persist()
        return record
    }

    /// Clears all pending mutations for `profileId` (e.g. on Sign Out).
    public func clear(forProfileId profileId: String) throws {
        let before = records.count
        records.removeAll { $0.profileId == profileId }
        if records.count != before {
            try persist()
        }
    }

    // MARK: - Flush

    /// Flushes queued mutations strictly matching `activeProfileId`:
    /// - Skips mutations belonging to any other `profileId` without modifying them.
    /// - Respects `nextAttemptAt` backoff unless `ignoreBackoff == true` (e.g. connectivity restored
    ///   or foreground resume).
    /// - Drops permanent `4xx` poison pills (`400`, `404`, `422`).
    /// - Retains transient network/`5xx`/`429` failures with bounded exponential backoff.
    /// - Stops the current pass on `401`/auth revocation while retaining the mutation.
    public func flush(
        forProfileId activeProfileId: String,
        using syncClient: OfflineMutationSyncing,
        ignoreBackoff: Bool = false
    ) async -> OfflineOutboxFlushResult {
        guard !isFlushing else {
            return OfflineOutboxFlushResult()
        }
        isFlushing = true
        defer { isFlushing = false }

        let currentNow = nowProvider()
        let snapshot = records
        var syncedCount = 0
        var droppedPermanentCount = 0
        var deferredRetryCount = 0
        var skippedOtherProfileCount = 0
        var pausedForAuth = false
        var syncedTracks: [Track] = []

        for candidate in snapshot {
            // Re-resolve against live `records` on every step because actor reentrancy across
            // `await` may have cleared the profile on Sign Out or superseded a Preference record.
            guard let liveIndex = records.firstIndex(where: { $0.id == candidate.id }) else {
                continue
            }
            let liveRecord = records[liveIndex]

            guard liveRecord.profileId == activeProfileId else {
                skippedOtherProfileCount += 1
                continue
            }

            if pausedForAuth {
                continue
            }

            if !ignoreBackoff, let nextAttempt = liveRecord.nextAttemptAt, nextAttempt > currentNow {
                deferredRetryCount += 1
                continue
            }

            do {
                switch liveRecord.payload {
                case let .playEvent(trackId, input, _):
                    let result = try await syncClient.recordPlayEvent(trackId: trackId, input: input)
                    syncedTracks.append(result.track)
                case let .setPreference(trackId, preference):
                    let updatedTrack = try await syncClient.setTrackPreference(
                        trackId: trackId,
                        preference: preference
                    )
                    syncedTracks.append(updatedTrack)
                }
                syncedCount += 1
                if let stillPresentIndex = records.firstIndex(where: { $0.id == liveRecord.id }) {
                    records.remove(at: stillPresentIndex)
                    try? persist()
                }
            } catch {
                switch OfflineSyncClassifier.classify(error) {
                case .dropPermanent:
                    droppedPermanentCount += 1
                    if let stillPresentIndex = records.firstIndex(where: { $0.id == liveRecord.id }) {
                        records.remove(at: stillPresentIndex)
                        try? persist()
                    }

                case .retainAndPauseAuth:
                    pausedForAuth = true
                    if let stillPresentIndex = records.firstIndex(where: { $0.id == liveRecord.id }) {
                        records[stillPresentIndex].lastError = error.localizedDescription
                        try? persist()
                    }

                case let .retryWithBackoff(retryAfterSeconds):
                    deferredRetryCount += 1
                    if let stillPresentIndex = records.firstIndex(where: { $0.id == liveRecord.id }) {
                        records[stillPresentIndex].attemptCount += 1
                        let delay = OfflineSyncClassifier.computeBackoffSeconds(
                            attemptCount: records[stillPresentIndex].attemptCount,
                            retryAfterSeconds: retryAfterSeconds
                        )
                        records[stillPresentIndex].nextAttemptAt = nowProvider().addingTimeInterval(delay)
                        records[stillPresentIndex].lastError = error.localizedDescription
                        try? persist()
                    }
                }
            }
        }

        return OfflineOutboxFlushResult(
            syncedCount: syncedCount,
            droppedPermanentCount: droppedPermanentCount,
            deferredRetryCount: deferredRetryCount,
            skippedOtherProfileCount: skippedOtherProfileCount,
            pausedForAuth: pausedForAuth,
            syncedTracks: syncedTracks
        )
    }

    // MARK: - Persistence

    private func persist() throws {
        let dir = fileURL.deletingLastPathComponent()
        if !fileManager.fileExists(atPath: dir.path) {
            try fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
            var mutableDir = dir
            var dirValues = URLResourceValues()
            dirValues.isExcludedFromBackup = true
            try? mutableDir.setResourceValues(dirValues)
        }

        let envelope = PersistedOutboxEnvelope(
            schemaVersion: Self.schemaVersion,
            records: records
        )
        let data = try encoder.encode(envelope)
        try data.write(to: fileURL, options: [.atomic])

        var mutableFile = fileURL
        var fileValues = URLResourceValues()
        fileValues.isExcludedFromBackup = true
        try mutableFile.setResourceValues(fileValues)
    }

    private static func loadRecords(
        from fileURL: URL,
        fileManager: FileManager,
        decoder: JSONDecoder
    ) -> [OfflineMutationRecord] {
        guard fileManager.fileExists(atPath: fileURL.path),
              let data = try? Data(contentsOf: fileURL),
              let envelope = try? decoder.decode(PersistedOutboxEnvelope.self, from: data)
        else {
            return []
        }
        return envelope.records
    }

    private static func iso8601Timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: date)
    }
}
