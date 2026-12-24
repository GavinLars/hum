import Foundation

/// Editable, non-destructive descriptive metadata stored in SQLite for a Track.
public struct TrackMetadata: Codable, Equatable, Hashable, Sendable {
    public let title: String
    public let artist: String?
    public let album: String?
    public let albumArtist: String?
    public let discNumber: Int?
    public let trackNumber: Int?
    public let year: Int?
    public let genres: [String]

    public init(
        title: String,
        artist: String?,
        album: String?,
        albumArtist: String?,
        discNumber: Int? = nil,
        trackNumber: Int?,
        year: Int?,
        genres: [String]
    ) {
        self.title = title
        self.artist = artist
        self.album = album
        self.albumArtist = albumArtist
        self.discNumber = discNumber
        self.trackNumber = trackNumber
        self.year = year
        self.genres = genres
    }
}

/// Single indexed audio file in SQLite combining immutable file info and TrackMetadata.
public struct Track: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let libraryRootId: String
    public let relativePath: String
    public let contentHash: String
    public let artworkHash: String?
    public let codec: String
    public let bitrateKbps: Double?
    public let durationSeconds: Double
    public let sizeBytes: Int
    public let mtimeMs: Double
    public let metadata: TrackMetadata
    public let preference: Preference
    public let tags: [String]
    public let autoVibeIds: [VibeId]?
    public let playCount: Int
    public let addedAt: String
    public let updatedAt: String
    public let missing: Bool
    public let contentRating: ContentRating?
    public let contentRatingSource: ContentRatingSource?
    public let cleanVariantKind: CleanVariantKind?

    public init(
        id: String,
        libraryRootId: String,
        relativePath: String,
        contentHash: String,
        artworkHash: String?,
        codec: String,
        bitrateKbps: Double?,
        durationSeconds: Double,
        sizeBytes: Int,
        mtimeMs: Double,
        metadata: TrackMetadata,
        preference: Preference,
        tags: [String],
        autoVibeIds: [VibeId]? = nil,
        playCount: Int,
        addedAt: String,
        updatedAt: String,
        missing: Bool,
        contentRating: ContentRating? = nil,
        contentRatingSource: ContentRatingSource? = nil,
        cleanVariantKind: CleanVariantKind? = nil
    ) {
        self.id = id
        self.libraryRootId = libraryRootId
        self.relativePath = relativePath
        self.contentHash = contentHash
        self.artworkHash = artworkHash
        self.codec = codec
        self.bitrateKbps = bitrateKbps
        self.durationSeconds = durationSeconds
        self.sizeBytes = sizeBytes
        self.mtimeMs = mtimeMs
        self.metadata = metadata
        self.preference = preference
        self.tags = tags
        self.autoVibeIds = autoVibeIds
        self.playCount = playCount
        self.addedAt = addedAt
        self.updatedAt = updatedAt
        self.missing = missing
        self.contentRating = contentRating
        self.contentRatingSource = contentRatingSource
        self.cleanVariantKind = cleanVariantKind
    }

    /// True when the Track carries an explicit advisory ContentRating.
    public var isExplicit: Bool {
        contentRating == .explicit
    }

    /// True when a linked or generated CleanVariant is available for FamilyMode swapping.
    public var hasCleanVariant: Bool {
        cleanVariantKind != nil
    }

    /// Fail-closed check matching `isTrackHiddenInFamilyMode` in `@hum/domain`.
    public func isHiddenInFamilyMode(_ familyMode: Bool) -> Bool {
        familyMode && isExplicit && !hasCleanVariant
    }
}

/// Aggregated Album summary computed across indexed Tracks.
public struct AlbumSummary: Codable, Equatable, Hashable, Sendable {
    public let album: String
    public let artist: String?
    public let artworkHash: String?
    public let year: Int?
    public let trackCount: Int
    public let totalDurationSeconds: Double

    public init(
        album: String,
        artist: String?,
        artworkHash: String?,
        year: Int?,
        trackCount: Int,
        totalDurationSeconds: Double
    ) {
        self.album = album
        self.artist = artist
        self.artworkHash = artworkHash
        self.year = year
        self.trackCount = trackCount
        self.totalDurationSeconds = totalDurationSeconds
    }
}

/// Aggregated Artist summary computed across indexed Tracks.
public struct ArtistSummary: Codable, Equatable, Hashable, Sendable {
    public let artist: String
    public let artworkHash: String?
    public let albumCount: Int
    public let trackCount: Int
    public let totalDurationSeconds: Double

    public init(
        artist: String,
        artworkHash: String?,
        albumCount: Int,
        trackCount: Int,
        totalDurationSeconds: Double
    ) {
        self.artist = artist
        self.artworkHash = artworkHash
        self.albumCount = albumCount
        self.trackCount = trackCount
        self.totalDurationSeconds = totalDurationSeconds
    }
}

/// Aggregated Genre summary computed across indexed Tracks.
public struct GenreSummary: Codable, Equatable, Hashable, Sendable {
    public let genre: String
    public let trackCount: Int

    public init(genre: String, trackCount: Int) {
        self.genre = genre
        self.trackCount = trackCount
    }
}

/// User-defined lowercase Tag attached to Tracks.
public struct Tag: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let createdAt: String

    public init(id: String, name: String, createdAt: String) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
    }
}

/// Origin of the ranked Artist Top Tracks list returned by `GET /api/artists/top-tracks`.
public enum ArtistTopTracksOrigin: String, Codable, Equatable, Hashable, Sendable {
    case deezer
    case listenbrainz
    case libraryFallback = "library_fallback"
}

/// Owned library Track paired with its 1-based popularity rank on an Artist page.
public struct ArtistTopTrackItem: Codable, Equatable, Hashable, Sendable {
    public let rank: Int
    public let track: Track

    public init(rank: Int, track: Track) {
        self.rank = rank
        self.track = track
    }
}

/// Response returned by `GET /api/artists/top-tracks`.
public struct ArtistTopTracksResponse: Codable, Equatable, Sendable {
    public let artist: String
    public let origin: ArtistTopTracksOrigin
    public let cached: Bool
    public let fetchedAt: String?
    public let items: [ArtistTopTrackItem]
    public let totalMatched: Int
    public let appearsOn: [AlbumSummary]

    public init(
        artist: String,
        origin: ArtistTopTracksOrigin,
        cached: Bool,
        fetchedAt: String?,
        items: [ArtistTopTrackItem],
        totalMatched: Int,
        appearsOn: [AlbumSummary]
    ) {
        self.artist = artist
        self.origin = origin
        self.cached = cached
        self.fetchedAt = fetchedAt
        self.items = items
        self.totalMatched = totalMatched
        self.appearsOn = appearsOn
    }
}

/// Generic cursor-paginated list response (`TrackPage`, `AlbumPage`, `ArtistPage`).
public struct CursorPage<Item: Codable & Equatable & Sendable>: Codable, Equatable, Sendable {
    public let items: [Item]
    public let nextCursor: String?
    public let totalCount: Int

    public init(items: [Item], nextCursor: String?, totalCount: Int) {
        self.items = items
        self.nextCursor = nextCursor
        self.totalCount = totalCount
    }
}

public typealias TrackPage = CursorPage<Track>
public typealias AlbumPage = CursorPage<AlbumSummary>
public typealias ArtistPage = CursorPage<ArtistSummary>

/// Query parameters for `GET /api/tracks`.
public struct ListTracksParams: Equatable, Sendable {
    public var q: String?
    public var limit: Int?
    public var cursor: String?
    public var sortBy: TrackListSortField?
    public var sortDirection: SortDirection?
    public var preference: Preference?
    public var tag: String?
    public var genre: String?
    public var artist: String?
    public var album: String?
    public var libraryRootId: String?
    public var includeMissing: Bool?
    public var hideLiveRecordings: Bool?
    public var onlyHiddenLive: Bool?
    public var familyMode: Bool?
    public var contentRating: ContentRating?

    public init(
        q: String? = nil,
        limit: Int? = nil,
        cursor: String? = nil,
        sortBy: TrackListSortField? = nil,
        sortDirection: SortDirection? = nil,
        preference: Preference? = nil,
        tag: String? = nil,
        genre: String? = nil,
        artist: String? = nil,
        album: String? = nil,
        libraryRootId: String? = nil,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        onlyHiddenLive: Bool? = nil,
        familyMode: Bool? = nil,
        contentRating: ContentRating? = nil
    ) {
        self.q = q
        self.limit = limit
        self.cursor = cursor
        self.sortBy = sortBy
        self.sortDirection = sortDirection
        self.preference = preference
        self.tag = tag
        self.genre = genre
        self.artist = artist
        self.album = album
        self.libraryRootId = libraryRootId
        self.includeMissing = includeMissing
        self.hideLiveRecordings = hideLiveRecordings
        self.onlyHiddenLive = onlyHiddenLive
        self.familyMode = familyMode
        self.contentRating = contentRating
    }
}

/// Query parameters for `GET /api/albums`.
public struct ListAlbumsParams: Equatable, Sendable {
    public var q: String?
    public var artist: String?
    public var sortBy: AlbumListSortField?
    public var sortDirection: SortDirection?
    public var limit: Int?
    public var cursor: String?
    public var includeMissing: Bool?
    public var hideLiveRecordings: Bool?
    public var familyMode: Bool?

    public init(
        q: String? = nil,
        artist: String? = nil,
        sortBy: AlbumListSortField? = nil,
        sortDirection: SortDirection? = nil,
        limit: Int? = nil,
        cursor: String? = nil,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) {
        self.q = q
        self.artist = artist
        self.sortBy = sortBy
        self.sortDirection = sortDirection
        self.limit = limit
        self.cursor = cursor
        self.includeMissing = includeMissing
        self.hideLiveRecordings = hideLiveRecordings
        self.familyMode = familyMode
    }
}

/// Query parameters for `GET /api/artists`.
public struct ListArtistsParams: Equatable, Sendable {
    public var q: String?
    public var sortBy: ArtistListSortField?
    public var sortDirection: SortDirection?
    public var limit: Int?
    public var cursor: String?
    public var includeMissing: Bool?
    public var hideLiveRecordings: Bool?
    public var familyMode: Bool?

    public init(
        q: String? = nil,
        sortBy: ArtistListSortField? = nil,
        sortDirection: SortDirection? = nil,
        limit: Int? = nil,
        cursor: String? = nil,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) {
        self.q = q
        self.sortBy = sortBy
        self.sortDirection = sortDirection
        self.limit = limit
        self.cursor = cursor
        self.includeMissing = includeMissing
        self.hideLiveRecordings = hideLiveRecordings
        self.familyMode = familyMode
    }
}

/// Query options for `GET /api/tracks/:id/stream` and `POST /api/tracks/:id/prewarm`.
/// Defaults `ios` to `true` so NativeClient requests using `.direct` safely fall back to
/// `high` (256 kbps AAC-LC) when encountering `.opus` or other non-iOS-native codecs.
public struct StreamURLOptions: Equatable, Sendable {
    public var quality: AudioQualityTier?
    public var profile: StreamProfile?
    public var ios: Bool
    public var maxBitrateKbps: Int?
    public var format: TranscodeFormat?
    public var variant: StreamAudioVariant?
    public var mode: StreamDeliveryMode?

    public init(
        quality: AudioQualityTier? = .high,
        profile: StreamProfile? = nil,
        ios: Bool = true,
        maxBitrateKbps: Int? = nil,
        format: TranscodeFormat? = nil,
        variant: StreamAudioVariant? = nil,
        mode: StreamDeliveryMode? = nil
    ) {
        self.quality = quality
        self.profile = profile
        self.ios = ios
        self.maxBitrateKbps = maxBitrateKbps
        self.format = format
        self.variant = variant
        self.mode = mode
    }
}

/// Status returned by `POST /api/tracks/:id/prewarm`.
public enum PrewarmStatus: String, Codable, Equatable, Hashable, Sendable {
    case notNeeded = "not_needed"
    case cached
    case warming
}

/// Response returned by `POST /api/tracks/:id/prewarm`.
public struct PrewarmTrackResponse: Codable, Equatable, Sendable {
    public let status: PrewarmStatus
    public let profile: StreamProfile
    public let transcodeFormat: TranscodeFormat?
    public let targetBitrateKbps: Int?

    public init(
        status: PrewarmStatus,
        profile: StreamProfile,
        transcodeFormat: TranscodeFormat?,
        targetBitrateKbps: Int?
    ) {
        self.status = status
        self.profile = profile
        self.transcodeFormat = transcodeFormat
        self.targetBitrateKbps = targetBitrateKbps
    }
}
