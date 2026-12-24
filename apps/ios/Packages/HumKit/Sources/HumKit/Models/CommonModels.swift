import Foundation

/// 3-state taste signal on a Track. Defaults to `.neutral`.
public enum Preference: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case liked
    case neutral
    case disliked
}

/// How a Track is delivered over HTTP: raw byte-range (`direct`) or FFmpeg (`transcoded`).
public enum StreamProfile: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case direct
    case transcoded
}

/// Output container/codec targets supported for on-the-fly FFmpeg transcoding.
public enum TranscodeFormat: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case aac
    case mp3
}

/// Client playback and offline download stream quality tier:
/// - `direct`: original file passthrough for lossless/iOS-native formats (falls back to `high` for `.opus` on iOS)
/// - `high`: 256 kbps AAC-LC transparent transcode
/// - `compact`: 128 kbps AAC-LC space-saving transcode
public enum AudioQualityTier: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case direct
    case high
    case compact

    public var displayName: String {
        switch self {
        case .direct:
            return "Original (Lossless / Native)"
        case .high:
            return "High (256 kbps AAC)"
        case .compact:
            return "Compact (128 kbps AAC)"
        }
    }
}

/// Canonical sort direction shared across Track, Album, Artist, and SmartPlaylist queries.
public enum SortDirection: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case asc
    case desc
}

/// Canonical sort fields supported by paginated Track list queries (`GET /api/tracks`).
public enum TrackListSortField: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case addedAt
    case title
    case artist
    case playCount
    case trackNumber
}

/// Canonical sort fields supported by paginated Album summary queries (`GET /api/albums`).
public enum AlbumListSortField: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case album
    case artist
    case year
    case recent
}

/// Canonical sort fields supported by paginated Artist summary queries (`GET /api/artists`).
public enum ArtistListSortField: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case artist
    case trackCount
}

/// Advisory classification on a Track (`explicit`, `clean`, `unknown`).
public enum ContentRating: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case explicit
    case clean
    case unknown
}

/// Origin of a Track's ContentRating (`tag`, `lyrics`, `manual`, `unknown`).
public enum ContentRatingSource: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case tag
    case lyrics
    case manual
    case unknown
}

/// Discriminant for how a CleanVariant provides clean audio.
public enum CleanVariantKind: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case linkedTrack = "linked_track"
    case generatedAudio = "generated_audio"
}

/// Active audio variant requested for streaming or offline caching.
public enum StreamAudioVariant: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case original
    case clean
}

/// Delivery mode for `GET /api/tracks/:id/stream`:
/// - `cached`: standard cached M4A / Range-capable response (used by Classic Player / offline downloads)
/// - `progressive`: sub-150ms single-GET progressive streaming (live ADTS AAC on cold cache miss, cached faststart M4A on hit)
public enum StreamDeliveryMode: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case cached
    case progressive
}

/// Selectable native iOS playback backend:
/// - `humEngine`: unified `AVAudioEngine` progressive single-GET streamer with 5-band EQ, `-11 LUFS` loudness normalization, and `-0.3 dBFS` peak limiting
/// - `classicPlayer`: fallback `AVQueuePlayer` backend
public enum AudioPlaybackBackendKind: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case humEngine = "hum_engine"
    case classicPlayer = "classic_player"
}

/// Response returned by `GET /api/health`.
public struct ServerHealthResponse: Codable, Equatable, Sendable {
    public let status: String
    public let version: String
    public let authEnabled: Bool

    public init(status: String, version: String, authEnabled: Bool) {
        self.status = status
        self.version = version
        self.authEnabled = authEnabled
    }
}
