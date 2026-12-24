import Foundation

// MARK: - PlaybackQueue & OfflineBundle

public enum RepeatMode: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case off
    case all
    case one
}

/// Client-side ordered list of Track IDs queued for playback.
public struct PlaybackQueue: Codable, Equatable, Sendable {
    public var trackIds: [String]
    public var currentIndex: Int
    public var shuffled: Bool
    public var repeatMode: RepeatMode

    public init(
        trackIds: [String] = [],
        currentIndex: Int = -1,
        shuffled: Bool = false,
        repeatMode: RepeatMode = .off
    ) {
        self.trackIds = trackIds
        self.currentIndex = currentIndex
        self.shuffled = shuffled
        self.repeatMode = repeatMode
    }

    public var currentTrackId: String? {
        guard currentIndex >= 0, currentIndex < trackIds.count else {
            return nil
        }
        return trackIds[currentIndex]
    }
}

public enum OfflineBundleStatus: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case pending
    case syncing
    case ready
    case error
}

/// A SmartPlaylist, Playlist, Vibe, or explicit set of Tracks cached locally on the device.
public struct OfflineBundle: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let smartPlaylistId: String?
    public let trackIds: [String]
    public let streamProfile: StreamProfile
    public let status: OfflineBundleStatus
    public let totalBytes: Int
    public let cachedTrackIds: [String]
    public let updatedAt: String
    public let audioVariant: StreamAudioVariant?
    public let audioQualityTier: AudioQualityTier?

    public init(
        id: String,
        name: String,
        smartPlaylistId: String?,
        trackIds: [String],
        streamProfile: StreamProfile,
        status: OfflineBundleStatus,
        totalBytes: Int,
        cachedTrackIds: [String],
        updatedAt: String,
        audioVariant: StreamAudioVariant? = nil,
        audioQualityTier: AudioQualityTier? = nil
    ) {
        self.id = id
        self.name = name
        self.smartPlaylistId = smartPlaylistId
        self.trackIds = trackIds
        self.streamProfile = streamProfile
        self.status = status
        self.totalBytes = totalBytes
        self.cachedTrackIds = cachedTrackIds
        self.updatedAt = updatedAt
        self.audioVariant = audioVariant
        self.audioQualityTier = audioQualityTier
    }
}

// MARK: - Lyrics

public enum LyricsSource: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case embedded
    case sidecar
    case lrclib
    case manual
}

/// Single word or syllable segment within an enhanced word-by-word LRC line.
public struct SyncedLyricWord: Codable, Equatable, Hashable, Sendable {
    public let startTimeMs: Int
    public let endTimeMs: Int?
    public let text: String

    public init(startTimeMs: Int, endTimeMs: Int?, text: String) {
        self.startTimeMs = startTimeMs
        self.endTimeMs = endTimeMs
        self.text = text
    }
}

/// Single time-synced lyric line parsed from standard or enhanced LRC.
public struct SyncedLyricLine: Codable, Equatable, Hashable, Sendable {
    public let startTimeMs: Int
    public let endTimeMs: Int?
    public let text: String
    public let words: [SyncedLyricWord]?

    public init(startTimeMs: Int, endTimeMs: Int?, text: String, words: [SyncedLyricWord]?) {
        self.startTimeMs = startTimeMs
        self.endTimeMs = endTimeMs
        self.text = text
        self.words = words
    }
}

/// Plain or time-synced Lyrics cached for a Track, discriminated on `status` (`found` | `not_found`).
public enum Lyrics: Equatable, Sendable {
    case found(
        trackId: String,
        source: LyricsSource,
        plainLyrics: String?,
        syncedLrc: String?,
        syncedLines: [SyncedLyricLine],
        hasWordTimings: Bool,
        fetchedAt: String,
        syncOffsetMs: Int = 0
    )
    case notFound(trackId: String, fetchedAt: String)

    public var trackId: String {
        switch self {
        case let .found(trackId, _, _, _, _, _, _, _),
             let .notFound(trackId, _):
            return trackId
        }
    }

    public var syncOffsetMs: Int {
        switch self {
        case let .found(_, _, _, _, _, _, _, syncOffsetMs):
            return syncOffsetMs
        case .notFound:
            return 0
        }
    }

    public func withSyncOffsetMs(_ offsetMs: Int) -> Lyrics {
        switch self {
        case let .found(trackId, source, plainLyrics, syncedLrc, syncedLines, hasWordTimings, fetchedAt, _):
            return .found(
                trackId: trackId,
                source: source,
                plainLyrics: plainLyrics,
                syncedLrc: syncedLrc,
                syncedLines: syncedLines,
                hasWordTimings: hasWordTimings,
                fetchedAt: fetchedAt,
                syncOffsetMs: min(max(offsetMs, -5000), 5000)
            )
        case .notFound:
            return self
        }
    }
}

extension Lyrics: Codable {
    private enum CodingKeys: String, CodingKey {
        case trackId
        case status
        case source
        case plainLyrics
        case syncedLrc
        case syncedLines
        case hasWordTimings
        case syncOffsetMs
        case fetchedAt
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let trackId = try container.decode(String.self, forKey: .trackId)
        let status = try container.decode(String.self, forKey: .status)
        let fetchedAt = try container.decode(String.self, forKey: .fetchedAt)
        switch status {
        case "found":
            let source = try container.decode(LyricsSource.self, forKey: .source)
            let plainLyrics = try container.decodeIfPresent(String.self, forKey: .plainLyrics)
            let syncedLrc = try container.decodeIfPresent(String.self, forKey: .syncedLrc)
            let syncedLines = try container.decode([SyncedLyricLine].self, forKey: .syncedLines)
            let hasWordTimings = try container.decode(Bool.self, forKey: .hasWordTimings)
            let rawSyncOffsetMs = try container.decodeIfPresent(Int.self, forKey: .syncOffsetMs) ?? 0
            let syncOffsetMs = min(max(rawSyncOffsetMs, -5000), 5000)
            self = .found(
                trackId: trackId,
                source: source,
                plainLyrics: plainLyrics,
                syncedLrc: syncedLrc,
                syncedLines: syncedLines,
                hasWordTimings: hasWordTimings,
                fetchedAt: fetchedAt,
                syncOffsetMs: syncOffsetMs
            )
        case "not_found":
            self = .notFound(trackId: trackId, fetchedAt: fetchedAt)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .status,
                in: container,
                debugDescription: "Unknown Lyrics status: \(status)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .found(trackId, source, plainLyrics, syncedLrc, syncedLines, hasWordTimings, fetchedAt, syncOffsetMs):
            try container.encode(trackId, forKey: .trackId)
            try container.encode("found", forKey: .status)
            try container.encode(source, forKey: .source)
            try container.encode(plainLyrics, forKey: .plainLyrics)
            try container.encode(syncedLrc, forKey: .syncedLrc)
            try container.encode(syncedLines, forKey: .syncedLines)
            try container.encode(hasWordTimings, forKey: .hasWordTimings)
            try container.encode(syncOffsetMs, forKey: .syncOffsetMs)
            try container.encode(fetchedAt, forKey: .fetchedAt)
        case let .notFound(trackId, fetchedAt):
            try container.encode(trackId, forKey: .trackId)
            try container.encode("not_found", forKey: .status)
            try container.encodeNil(forKey: .source)
            try container.encodeNil(forKey: .plainLyrics)
            try container.encodeNil(forKey: .syncedLrc)
            try container.encode([SyncedLyricLine](), forKey: .syncedLines)
            try container.encode(false, forKey: .hasWordTimings)
            try container.encode(fetchedAt, forKey: .fetchedAt)
        }
    }
}

// MARK: - hum DJ (`DjSet` / `DjSession`)

public enum DjChapterKind: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case heavyRotation = "heavy_rotation"
    case timeOfDayVibe = "time_of_day_vibe"
    case rediscoverLiked = "rediscover_liked"
    case energyLift = "energy_lift"
    case artistSpotlight = "artist_spotlight"
    case genreDeepDive = "genre_deep_dive"
    case freshAdditions = "fresh_additions"
}

public enum DjFeedbackEvent: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case completed
    case earlySkip = "early_skip"
    case pivotSet = "pivot_set"
}

/// Themed 3-5 track chapter produced by `POST /api/dj/next-set`.
public struct DjSet: Codable, Equatable, Hashable, Sendable {
    public let setId: String
    public let kind: DjChapterKind
    public let headline: String
    public let subtitle: String
    public let vibeSlug: VibeId?
    public let trackIds: [String]

    public init(
        setId: String,
        kind: DjChapterKind,
        headline: String,
        subtitle: String,
        vibeSlug: VibeId? = nil,
        trackIds: [String]
    ) {
        self.setId = setId
        self.kind = kind
        self.headline = headline
        self.subtitle = subtitle
        self.vibeSlug = vibeSlug
        self.trackIds = trackIds
    }
}

/// Request body for `POST /api/dj/next-set`.
public struct DjNextSetRequest: Codable, Equatable, Sendable {
    public let localHour: Int?
    public let recentTrackIds: [String]?
    public let recentChapterKinds: [DjChapterKind]?
    public let pivotRequested: Bool?
    public let previousChapterKind: DjChapterKind?
    public let previousVibeSlug: VibeId?
    public let anchorTrackId: String?

    public init(
        localHour: Int? = nil,
        recentTrackIds: [String]? = nil,
        recentChapterKinds: [DjChapterKind]? = nil,
        pivotRequested: Bool? = nil,
        previousChapterKind: DjChapterKind? = nil,
        previousVibeSlug: VibeId? = nil,
        anchorTrackId: String? = nil
    ) {
        self.localHour = localHour
        self.recentTrackIds = recentTrackIds
        self.recentChapterKinds = recentChapterKinds
        self.pivotRequested = pivotRequested
        self.previousChapterKind = previousChapterKind
        self.previousVibeSlug = previousVibeSlug
        self.anchorTrackId = anchorTrackId
    }
}

/// Response body returned by `POST /api/dj/next-set`.
public struct DjNextSetResponse: Codable, Equatable, Sendable {
    public let set: DjSet
    public let tracks: [Track]

    public init(set: DjSet, tracks: [Track]) {
        self.set = set
        self.tracks = tracks
    }
}

/// Request body for `POST /api/dj/feedback`.
public struct DjFeedbackInput: Codable, Equatable, Sendable {
    public let chapterKind: DjChapterKind
    public let event: DjFeedbackEvent
    public let vibeSlug: VibeId?
    public let artist: String?
    public let genre: String?
    public let trackId: String?

    public init(
        chapterKind: DjChapterKind,
        event: DjFeedbackEvent,
        vibeSlug: VibeId? = nil,
        artist: String? = nil,
        genre: String? = nil,
        trackId: String? = nil
    ) {
        self.chapterKind = chapterKind
        self.event = event
        self.vibeSlug = vibeSlug
        self.artist = artist
        self.genre = genre
        self.trackId = trackId
    }
}

/// Persisted DJ feedback record returned inside `{ feedback }` from `POST /api/dj/feedback`.
public struct DjFeedbackRecord: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let profileId: String
    public let chapterKind: DjChapterKind
    public let vibeSlug: VibeId?
    public let artist: String?
    public let genre: String?
    public let trackId: String?
    public let event: DjFeedbackEvent
    public let createdAt: String

    public init(
        id: String,
        profileId: String,
        chapterKind: DjChapterKind,
        vibeSlug: VibeId?,
        artist: String?,
        genre: String?,
        trackId: String?,
        event: DjFeedbackEvent,
        createdAt: String
    ) {
        self.id = id
        self.profileId = profileId
        self.chapterKind = chapterKind
        self.vibeSlug = vibeSlug
        self.artist = artist
        self.genre = genre
        self.trackId = trackId
        self.event = event
        self.createdAt = createdAt
    }
}

// MARK: - Radio (`RadioSeed`)

public enum RadioMode: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case familiar
    case balanced
    case adventurous
}

/// Discriminated union seeding owned-library Radio (`POST /api/radio`).
public enum RadioSeed: Equatable, Hashable, Sendable {
    case track(trackId: String)
    case artist(artist: String)
    case album(album: String, albumArtist: String?)
}

extension RadioSeed: Codable {
    private enum CodingKeys: String, CodingKey {
        case kind
        case trackId
        case artist
        case album
        case albumArtist
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "track":
            self = .track(trackId: try container.decode(String.self, forKey: .trackId))
        case "artist":
            self = .artist(artist: try container.decode(String.self, forKey: .artist))
        case "album":
            let album = try container.decode(String.self, forKey: .album)
            let albumArtist = try container.decodeIfPresent(String.self, forKey: .albumArtist)
            self = .album(album: album, albumArtist: albumArtist)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "Unknown RadioSeed kind: \(kind)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .track(trackId):
            try container.encode("track", forKey: .kind)
            try container.encode(trackId, forKey: .trackId)
        case let .artist(artist):
            try container.encode("artist", forKey: .kind)
            try container.encode(artist, forKey: .artist)
        case let .album(album, albumArtist):
            try container.encode("album", forKey: .kind)
            try container.encode(album, forKey: .album)
            try container.encodeIfPresent(albumArtist, forKey: .albumArtist)
        }
    }
}

/// Request body for `POST /api/radio`.
public struct RadioRequest: Codable, Equatable, Sendable {
    public let seed: RadioSeed
    public let excludeTrackIds: [String]?
    public let limit: Int?
    public let mode: RadioMode?

    public init(
        seed: RadioSeed,
        excludeTrackIds: [String]? = nil,
        limit: Int? = nil,
        mode: RadioMode? = nil
    ) {
        self.seed = seed
        self.excludeTrackIds = excludeTrackIds
        self.limit = limit
        self.mode = mode
    }
}

/// Response body returned by `POST /api/radio`.
public struct RadioResponse: Codable, Equatable, Sendable {
    public let tracks: [Track]
    public let reason: String
    public let seed: RadioSeed
    public let mode: RadioMode

    public init(tracks: [Track], reason: String, seed: RadioSeed, mode: RadioMode) {
        self.tracks = tracks
        self.reason = reason
        self.seed = seed
        self.mode = mode
    }
}

// MARK: - FlowOrder

public enum FlowOrderMode: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case smooth
    case build
    case windDown = "wind_down"
}

/// Request body for `POST /api/queue/flow-order`.
public struct FlowOrderRequest: Codable, Equatable, Sendable {
    public let trackIds: [String]
    public let anchorTrackId: String?
    public let mode: FlowOrderMode?

    public init(trackIds: [String], anchorTrackId: String? = nil, mode: FlowOrderMode? = nil) {
        self.trackIds = trackIds
        self.anchorTrackId = anchorTrackId
        self.mode = mode
    }
}

/// Transition quality summary returned inside `FlowOrderResponse`.
public struct FlowOrderSummary: Codable, Equatable, Sendable {
    public let averageScore: Double
    public let harmonicMatches: Int
    public let tempoMatches: Int
    public let analyzedTrackCount: Int
    public let transitionCount: Int

    public init(
        averageScore: Double,
        harmonicMatches: Int,
        tempoMatches: Int,
        analyzedTrackCount: Int,
        transitionCount: Int
    ) {
        self.averageScore = averageScore
        self.harmonicMatches = harmonicMatches
        self.tempoMatches = tempoMatches
        self.analyzedTrackCount = analyzedTrackCount
        self.transitionCount = transitionCount
    }
}

/// Response returned by `POST /api/queue/flow-order`.
public struct FlowOrderResponse: Codable, Equatable, Sendable {
    public let trackIds: [String]
    public let mode: FlowOrderMode
    public let summary: FlowOrderSummary

    public init(trackIds: [String], mode: FlowOrderMode, summary: FlowOrderSummary) {
        self.trackIds = trackIds
        self.mode = mode
        self.summary = summary
    }
}
