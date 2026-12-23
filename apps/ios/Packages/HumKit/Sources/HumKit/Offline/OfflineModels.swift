import CryptoKit
import Foundation

/// Source collection kind for a locally cached `OfflineBundle`.
public enum OfflineBundleKind: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case playlist
    case smartPlaylist
    case vibe
    case album

    public var displayName: String {
        switch self {
        case .playlist:
            return "Playlist"
        case .smartPlaylist:
            return "Smart Playlist"
        case .vibe:
            return "Vibe"
        case .album:
            return "Album"
        }
    }

    public var contextKind: PlaybackContextKind {
        switch self {
        case .playlist:
            return .playlist
        case .smartPlaylist:
            return .smartPlaylist
        case .vibe:
            return .vibe
        case .album:
            return .album
        }
    }
}

/// Download lifecycle state for a native `OfflineBundle`.
public enum OfflineBundleDownloadState: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case pending
    case downloading
    case paused
    case ready
    case error
}

/// Deterministic canonical bundle identifier helpers so the same `Playlist`, `SmartPlaylist`,
/// `Vibe`, or Album always maps to a single stable `OfflineBundle` ID.
public enum OfflineBundleIdentifier {
    public static func make(kind: OfflineBundleKind, sourceId: String) -> String {
        let trimmed = sourceId.trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(kind.rawValue):\(trimmed)"
    }

    public static func albumSourceId(album: String, artist: String?) -> String {
        let normalizedAlbum = album.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let normalizedArtist = (artist ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return "\(normalizedArtist)::\(normalizedAlbum)"
    }
}

/// Request descriptor for downloading a `Playlist`, `SmartPlaylist`, `Vibe`, or Album for offline listening.
public struct OfflineBundleRequest: Equatable, Sendable {
    public let id: String
    public let kind: OfflineBundleKind
    public let sourceId: String
    public let name: String
    public let subtitle: String?
    public let artworkHash: String?
    public let tracks: [Track]
    public let qualityTier: AudioQualityTier
    public let familyMode: Bool

    public init(
        kind: OfflineBundleKind,
        sourceId: String,
        name: String,
        subtitle: String? = nil,
        artworkHash: String? = nil,
        tracks: [Track],
        qualityTier: AudioQualityTier,
        familyMode: Bool
    ) {
        self.id = OfflineBundleIdentifier.make(kind: kind, sourceId: sourceId)
        self.kind = kind
        self.sourceId = sourceId
        self.name = name
        self.subtitle = subtitle
        self.artworkHash = artworkHash
        self.tracks = tracks
        // Offline bundles support `.high` (256k AAC) and `.compact` (128k AAC); normalize `.direct` to `.high`.
        self.qualityTier = qualityTier == .compact ? .compact : .high
        self.familyMode = familyMode
    }
}

/// Per-track cached audio file metadata persisted in the atomic `OfflineManifest`.
/// Keyed by `(trackId, variant)` so `"original"` and `"clean"` audio files occupy strictly isolated slots.
public struct OfflineTrackAudioRecord: Codable, Equatable, Hashable, Sendable {
    public let slotKey: String
    public let trackId: String
    public let variant: StreamAudioVariant
    public let qualityTier: AudioQualityTier
    public let relativeFilePath: String
    public let byteSize: Int64
    public let sha256Hex: String
    public let contentType: String?
    public let downloadedAt: String

    public init(
        slotKey: String,
        trackId: String,
        variant: StreamAudioVariant,
        qualityTier: AudioQualityTier,
        relativeFilePath: String,
        byteSize: Int64,
        sha256Hex: String,
        contentType: String? = nil,
        downloadedAt: String
    ) {
        self.slotKey = slotKey
        self.trackId = trackId
        self.variant = variant
        self.qualityTier = qualityTier
        self.relativeFilePath = relativeFilePath
        self.byteSize = byteSize
        self.sha256Hex = sha256Hex
        self.contentType = contentType
        self.downloadedAt = downloadedAt
    }
}

/// Content-addressed square `Artwork` metadata stored in the atomic `OfflineManifest`.
public struct OfflineArtworkRecord: Codable, Equatable, Hashable, Sendable {
    public let artworkHash: String
    public let relativeFilePath: String
    public let byteSize: Int64
    public let downloadedAt: String

    public init(
        artworkHash: String,
        relativeFilePath: String,
        byteSize: Int64,
        downloadedAt: String
    ) {
        self.artworkHash = artworkHash
        self.relativeFilePath = relativeFilePath
        self.byteSize = byteSize
        self.downloadedAt = downloadedAt
    }
}

/// Cached `Lyrics` JSON metadata stored in the atomic `OfflineManifest`.
public struct OfflineLyricsRecord: Codable, Equatable, Hashable, Sendable {
    public let trackId: String
    public let relativeFilePath: String
    public let byteSize: Int64
    public let downloadedAt: String

    public init(
        trackId: String,
        relativeFilePath: String,
        byteSize: Int64,
        downloadedAt: String
    ) {
        self.trackId = trackId
        self.relativeFilePath = relativeFilePath
        self.byteSize = byteSize
        self.downloadedAt = downloadedAt
    }
}

/// Persisted manifest entry for a single downloaded `OfflineBundle`.
public struct StoredOfflineBundle: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let kind: OfflineBundleKind
    public let sourceId: String
    public let name: String
    public let subtitle: String?
    public let artworkHash: String?
    public let qualityTier: AudioQualityTier
    public let familyModeVariant: StreamAudioVariant
    public let trackIds: [String]
    /// Explicit per-track variant slot mapping referenced by this bundle for exact cross-bundle reference counting.
    public let trackVariants: [String: StreamAudioVariant]
    public let cachedTrackIds: [String]
    public let downloadedBytes: Int64
    public let status: OfflineBundleDownloadState
    public let lastError: String?
    public let updatedAt: String

    public init(
        id: String,
        kind: OfflineBundleKind,
        sourceId: String,
        name: String,
        subtitle: String? = nil,
        artworkHash: String? = nil,
        qualityTier: AudioQualityTier,
        familyModeVariant: StreamAudioVariant,
        trackIds: [String],
        trackVariants: [String: StreamAudioVariant],
        cachedTrackIds: [String],
        downloadedBytes: Int64,
        status: OfflineBundleDownloadState,
        lastError: String? = nil,
        updatedAt: String
    ) {
        self.id = id
        self.kind = kind
        self.sourceId = sourceId
        self.name = name
        self.subtitle = subtitle
        self.artworkHash = artworkHash
        self.qualityTier = qualityTier
        self.familyModeVariant = familyModeVariant
        self.trackIds = trackIds
        self.trackVariants = trackVariants
        self.cachedTrackIds = cachedTrackIds
        self.downloadedBytes = downloadedBytes
        self.status = status
        self.lastError = lastError
        self.updatedAt = updatedAt
    }

    public var isReady: Bool {
        status == .ready && !trackIds.isEmpty && cachedTrackIds.count >= trackIds.count
    }

    public var completionFraction: Double {
        guard !trackIds.isEmpty else {
            return status == .ready ? 1.0 : 0.0
        }
        return min(1.0, max(0.0, Double(cachedTrackIds.count) / Double(trackIds.count)))
    }
}

/// Root atomic JSON manifest stored at `Application Support/HumOffline/<profileId>/manifest.json`.
public struct OfflineManifest: Codable, Equatable, Sendable {
    public static let currentSchemaVersion = 1

    public let schemaVersion: Int
    public let profileId: String
    public var bundles: [String: StoredOfflineBundle]
    public var tracks: [String: Track]
    public var audioFiles: [String: OfflineTrackAudioRecord]
    public var artworkFiles: [String: OfflineArtworkRecord]
    public var lyricsFiles: [String: OfflineLyricsRecord]
    public var updatedAt: String

    public init(
        schemaVersion: Int = OfflineManifest.currentSchemaVersion,
        profileId: String,
        bundles: [String: StoredOfflineBundle] = [:],
        tracks: [String: Track] = [:],
        audioFiles: [String: OfflineTrackAudioRecord] = [:],
        artworkFiles: [String: OfflineArtworkRecord] = [:],
        lyricsFiles: [String: OfflineLyricsRecord] = [:],
        updatedAt: String
    ) {
        self.schemaVersion = schemaVersion
        self.profileId = profileId
        self.bundles = bundles
        self.tracks = tracks
        self.audioFiles = audioFiles
        self.artworkFiles = artworkFiles
        self.lyricsFiles = lyricsFiles
        self.updatedAt = updatedAt
    }
}

/// Aggregate disk usage across all deduplicated `OfflineBundle` assets for a `Profile`.
public struct OfflineStorageSummary: Equatable, Sendable {
    public let bundleCount: Int
    public let cachedTrackFileCount: Int
    public let cachedArtworkCount: Int
    public let cachedLyricsCount: Int
    public let audioBytes: Int64
    public let artworkBytes: Int64
    public let lyricsBytes: Int64

    public var totalBytes: Int64 {
        audioBytes + artworkBytes + lyricsBytes
    }

    public init(
        bundleCount: Int = 0,
        cachedTrackFileCount: Int = 0,
        cachedArtworkCount: Int = 0,
        cachedLyricsCount: Int = 0,
        audioBytes: Int64 = 0,
        artworkBytes: Int64 = 0,
        lyricsBytes: Int64 = 0
    ) {
        self.bundleCount = bundleCount
        self.cachedTrackFileCount = cachedTrackFileCount
        self.cachedArtworkCount = cachedArtworkCount
        self.cachedLyricsCount = cachedLyricsCount
        self.audioBytes = audioBytes
        self.artworkBytes = artworkBytes
        self.lyricsBytes = lyricsBytes
    }
}

/// Live download progress snapshot for an `OfflineBundle`.
public struct OfflineBundleProgress: Equatable, Sendable {
    public let bundleId: String
    public let completedTracks: Int
    public let totalTracks: Int
    public let downloadedBytes: Int64
    public let activeTrackFraction: Double
    public let state: OfflineBundleDownloadState
    public let errorMessage: String?

    public init(
        bundleId: String,
        completedTracks: Int,
        totalTracks: Int,
        downloadedBytes: Int64,
        activeTrackFraction: Double = 0,
        state: OfflineBundleDownloadState,
        errorMessage: String? = nil
    ) {
        self.bundleId = bundleId
        self.completedTracks = completedTracks
        self.totalTracks = totalTracks
        self.downloadedBytes = downloadedBytes
        self.activeTrackFraction = min(1.0, max(0.0, activeTrackFraction))
        self.state = state
        self.errorMessage = errorMessage
    }

    public var fractionCompleted: Double {
        guard totalTracks > 0 else {
            return state == .ready ? 1.0 : 0.0
        }
        let numerator = Double(completedTracks) + (state == .downloading ? activeTrackFraction : 0.0)
        return min(1.0, max(0.0, numerator / Double(totalTracks)))
    }
}

/// Errors thrown by `OfflineStore` and `OfflineVariantGuard`.
public enum OfflineStoreError: Error, Equatable, Sendable, LocalizedError {
    case invalidProfileId(String)
    case invalidIdentifier(String)
    case invalidRelativePath(String)
    case emptyPayload
    case blockedExplicitInFamilyMode(trackId: String)
    case familyModeVariantMismatch(requested: StreamAudioVariant, actual: StreamAudioVariant?)
    case storageUnavailable

    public var errorDescription: String? {
        switch self {
        case .invalidProfileId:
            return "Invalid profile identifier for offline storage."
        case .invalidIdentifier:
            return "Invalid offline item identifier."
        case .invalidRelativePath:
            return "Offline file path failed containment validation."
        case .emptyPayload:
            return "Downloaded audio file was empty."
        case .blockedExplicitInFamilyMode:
            return "This explicit track cannot be downloaded or played while Family Mode is enabled."
        case let .familyModeVariantMismatch(requested, actual):
            let actualText = actual?.rawValue ?? "missing"
            return "Refused offline audio because the server returned '\(actualText)' instead of '\(requested.rawValue)'."
        case .storageUnavailable:
            return "Offline storage is currently unavailable on this device."
        }
    }
}

/// Fail-closed `FamilyMode` variant validator enforced at BOTH download commit and playback time.
/// Verifies `X-Hum-Audio-Variant` so `"original"` explicit audio is NEVER stored in a `"clean"` slot.
public enum OfflineVariantGuard {
    public static let audioVariantHeaderName = "X-Hum-Audio-Variant"

    /// Resolves the required `StreamAudioVariant` for a Track given `familyMode`, throwing
    /// `.blockedExplicitInFamilyMode` if the Track is explicit without a `CleanVariant`.
    public static func requiredVariant(
        for track: Track,
        familyMode: Bool
    ) throws -> StreamAudioVariant {
        if track.isHiddenInFamilyMode(familyMode) {
            throw OfflineStoreError.blockedExplicitInFamilyMode(trackId: track.id)
        }
        if familyMode && track.isExplicit && track.hasCleanVariant {
            return .clean
        }
        return .original
    }

    /// Parses the `X-Hum-Audio-Variant` HTTP response header case-insensitively.
    public static func parseAudioVariantHeader(from headers: [AnyHashable: Any]) -> StreamAudioVariant? {
        for (rawKey, rawValue) in headers {
            if String(describing: rawKey).lowercased() == audioVariantHeaderName.lowercased() {
                let normalized = String(describing: rawValue)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .lowercased()
                return StreamAudioVariant(rawValue: normalized)
            }
        }
        return nil
    }

    /// Validates an HTTP download response header against the requested `StreamAudioVariant` slot.
    /// - When `requestedVariant == .clean`: FAILS CLOSED unless `X-Hum-Audio-Variant` is explicitly `"clean"`.
    ///   Neither `"original"` nor a missing/malformed header may ever be stored in a `"clean"` slot.
    /// - When `requestedVariant == .original`: fails closed if the server explicitly returned `"clean"`,
    ///   preventing clean bytes from polluting an `"original"` slot.
    @discardableResult
    public static func validateDownloadHeader(
        requestedVariant: StreamAudioVariant,
        headerVariant: StreamAudioVariant?
    ) throws -> StreamAudioVariant {
        switch requestedVariant {
        case .clean:
            guard headerVariant == .clean else {
                throw OfflineStoreError.familyModeVariantMismatch(
                    requested: .clean,
                    actual: headerVariant
                )
            }
            return .clean

        case .original:
            if let headerVariant, headerVariant != .original {
                throw OfflineStoreError.familyModeVariantMismatch(
                    requested: .original,
                    actual: headerVariant
                )
            }
            return .original
        }
    }

    /// Computes lowercase SHA-256 hex digest for integrity tracking and safe filename derivation.
    public static func sha256Hex(of data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}
