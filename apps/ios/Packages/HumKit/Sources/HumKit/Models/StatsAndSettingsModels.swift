import Foundation

/// Timestamped listening record stored in SQLite for artist totals and Recap stats.
public struct PlayEvent: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let trackId: String
    public let playedAt: String
    public let listenedSeconds: Double
    public let completed: Bool

    public init(
        id: String,
        trackId: String,
        playedAt: String,
        listenedSeconds: Double,
        completed: Bool
    ) {
        self.id = id
        self.trackId = trackId
        self.playedAt = playedAt
        self.listenedSeconds = listenedSeconds
        self.completed = completed
    }
}

/// Request payload for `POST /api/tracks/:id/play-events`.
public struct RecordPlayEventInput: Codable, Equatable, Sendable {
    public let listenedSeconds: Double
    public let completed: Bool?
    public let playedAt: String?

    public init(listenedSeconds: Double, completed: Bool? = nil, playedAt: String? = nil) {
        self.listenedSeconds = listenedSeconds
        self.completed = completed
        self.playedAt = playedAt
    }
}

/// Response returned by `POST /api/tracks/:id/play-events`.
public struct RecordPlayEventResult: Codable, Equatable, Sendable {
    public let playEvent: PlayEvent
    public let track: Track
    public let countedAsPlay: Bool

    public init(playEvent: PlayEvent, track: Track, countedAsPlay: Bool) {
        self.playEvent = playEvent
        self.track = track
        self.countedAsPlay = countedAsPlay
    }
}

/// Profile-scoped playback, Hide Live Recordings, and FamilyMode settings returned by `GET/PATCH /api/settings`.
public struct LibrarySettingsStatus: Codable, Equatable, Sendable {
    public let hideLiveRecordings: Bool
    public let hiddenLiveTrackCount: Int
    public let likedLiveTrackCount: Int
    public let familyMode: Bool
    public let explicitTrackCount: Int
    public let cleanedTrackCount: Int
    public let uncleanedExplicitTrackCount: Int
    public let crossfadeSeconds: Int
    public let smartCrossfade: Bool

    public init(
        hideLiveRecordings: Bool,
        hiddenLiveTrackCount: Int,
        likedLiveTrackCount: Int,
        familyMode: Bool,
        explicitTrackCount: Int,
        cleanedTrackCount: Int,
        uncleanedExplicitTrackCount: Int,
        crossfadeSeconds: Int,
        smartCrossfade: Bool
    ) {
        self.hideLiveRecordings = hideLiveRecordings
        self.hiddenLiveTrackCount = hiddenLiveTrackCount
        self.likedLiveTrackCount = likedLiveTrackCount
        self.familyMode = familyMode
        self.explicitTrackCount = explicitTrackCount
        self.cleanedTrackCount = cleanedTrackCount
        self.uncleanedExplicitTrackCount = uncleanedExplicitTrackCount
        self.crossfadeSeconds = crossfadeSeconds
        self.smartCrossfade = smartCrossfade
    }
}

/// Request payload for `PATCH /api/settings`.
public struct UpdateLibrarySettingsInput: Codable, Equatable, Sendable {
    public let hideLiveRecordings: Bool?
    public let familyMode: Bool?
    public let crossfadeSeconds: Int?
    public let smartCrossfade: Bool?

    public init(
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil,
        crossfadeSeconds: Int? = nil,
        smartCrossfade: Bool? = nil
    ) {
        self.hideLiveRecordings = hideLiveRecordings
        self.familyMode = familyMode
        self.crossfadeSeconds = crossfadeSeconds
        self.smartCrossfade = smartCrossfade
    }
}
