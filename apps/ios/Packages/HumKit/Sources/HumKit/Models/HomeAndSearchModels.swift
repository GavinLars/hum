import Foundation

/// Discriminated union for items in `HomeFeedResponse.recentlyPlayed`.
public enum HomeRecentlyPlayedItem: Equatable, Sendable {
    case album(album: AlbumSummary, lastPlayedAt: String)
    case track(track: Track, lastPlayedAt: String)
    case playlist(playlist: Playlist, lastPlayedAt: String)

    public var lastPlayedAt: String {
        switch self {
        case let .album(_, lastPlayedAt),
             let .track(_, lastPlayedAt),
             let .playlist(_, lastPlayedAt):
            return lastPlayedAt
        }
    }
}

extension HomeRecentlyPlayedItem: Codable {
    private enum CodingKeys: String, CodingKey {
        case kind
        case album
        case track
        case playlist
        case lastPlayedAt
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        let lastPlayedAt = try container.decode(String.self, forKey: .lastPlayedAt)
        switch kind {
        case "album":
            let album = try container.decode(AlbumSummary.self, forKey: .album)
            self = .album(album: album, lastPlayedAt: lastPlayedAt)
        case "track":
            let track = try container.decode(Track.self, forKey: .track)
            self = .track(track: track, lastPlayedAt: lastPlayedAt)
        case "playlist":
            let playlist = try container.decode(Playlist.self, forKey: .playlist)
            self = .playlist(playlist: playlist, lastPlayedAt: lastPlayedAt)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "Unknown HomeRecentlyPlayedItem kind: \(kind)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .album(album, lastPlayedAt):
            try container.encode("album", forKey: .kind)
            try container.encode(album, forKey: .album)
            try container.encode(lastPlayedAt, forKey: .lastPlayedAt)
        case let .track(track, lastPlayedAt):
            try container.encode("track", forKey: .kind)
            try container.encode(track, forKey: .track)
            try container.encode(lastPlayedAt, forKey: .lastPlayedAt)
        case let .playlist(playlist, lastPlayedAt):
            try container.encode("playlist", forKey: .kind)
            try container.encode(playlist, forKey: .playlist)
            try container.encode(lastPlayedAt, forKey: .lastPlayedAt)
        }
    }
}

/// Vibe shelf entry returned by `GET /api/home`.
public struct HomeVibeCard: Codable, Equatable, Sendable {
    public let vibe: Vibe
    public let trackCount: Int

    public init(vibe: Vibe, trackCount: Int) {
        self.vibe = vibe
        self.trackCount = trackCount
    }
}

/// Personalized Home feed returned by `GET /api/home`.
public struct HomeFeedResponse: Codable, Equatable, Sendable {
    public let recentlyPlayed: [HomeRecentlyPlayedItem]
    public let rediscover: [Track]
    public let recentlyAdded: [AlbumSummary]
    public let unheardGems: [Track]
    public let vibes: [HomeVibeCard]
    public let hideLiveRecordings: Bool
    public let familyMode: Bool
    public let generatedAt: String

    public init(
        recentlyPlayed: [HomeRecentlyPlayedItem],
        rediscover: [Track],
        recentlyAdded: [AlbumSummary],
        unheardGems: [Track],
        vibes: [HomeVibeCard],
        hideLiveRecordings: Bool,
        familyMode: Bool,
        generatedAt: String
    ) {
        self.recentlyPlayed = recentlyPlayed
        self.rediscover = rediscover
        self.recentlyAdded = recentlyAdded
        self.unheardGems = unheardGems
        self.vibes = vibes
        self.hideLiveRecordings = hideLiveRecordings
        self.familyMode = familyMode
        self.generatedAt = generatedAt
    }
}

/// Query parameters for `GET /api/home`.
public struct GetHomeFeedParams: Equatable, Sendable {
    public var limit: Int?
    public var hideLiveRecordings: Bool?
    public var familyMode: Bool?

    public init(limit: Int? = nil, hideLiveRecordings: Bool? = nil, familyMode: Bool? = nil) {
        self.limit = limit
        self.hideLiveRecordings = hideLiveRecordings
        self.familyMode = familyMode
    }
}

// MARK: - Universal Search

/// Discriminated Top Result returned by `GET /api/search`.
public enum SearchTopResult: Equatable, Sendable {
    case track(Track)
    case album(AlbumSummary)
    case artist(ArtistSummary)
    case playlist(Playlist)
    case smartPlaylist(SmartPlaylist)
    case vibe(Vibe)
}

extension SearchTopResult: Codable {
    private enum CodingKeys: String, CodingKey {
        case kind
        case track
        case album
        case artist
        case playlist
        case smartPlaylist
        case vibe
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "track":
            self = .track(try container.decode(Track.self, forKey: .track))
        case "album":
            self = .album(try container.decode(AlbumSummary.self, forKey: .album))
        case "artist":
            self = .artist(try container.decode(ArtistSummary.self, forKey: .artist))
        case "playlist":
            self = .playlist(try container.decode(Playlist.self, forKey: .playlist))
        case "smartPlaylist":
            self = .smartPlaylist(try container.decode(SmartPlaylist.self, forKey: .smartPlaylist))
        case "vibe":
            self = .vibe(try container.decode(Vibe.self, forKey: .vibe))
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "Unknown SearchTopResult kind: \(kind)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .track(track):
            try container.encode("track", forKey: .kind)
            try container.encode(track, forKey: .track)
        case let .album(album):
            try container.encode("album", forKey: .kind)
            try container.encode(album, forKey: .album)
        case let .artist(artist):
            try container.encode("artist", forKey: .kind)
            try container.encode(artist, forKey: .artist)
        case let .playlist(playlist):
            try container.encode("playlist", forKey: .kind)
            try container.encode(playlist, forKey: .playlist)
        case let .smartPlaylist(smartPlaylist):
            try container.encode("smartPlaylist", forKey: .kind)
            try container.encode(smartPlaylist, forKey: .smartPlaylist)
        case let .vibe(vibe):
            try container.encode("vibe", forKey: .kind)
            try container.encode(vibe, forKey: .vibe)
        }
    }
}

/// Response returned by `GET /api/search`.
public struct UniversalSearchResult: Codable, Equatable, Sendable {
    public let query: String
    public let topResult: SearchTopResult?
    public let tracks: [Track]
    public let albums: [AlbumSummary]
    public let artists: [ArtistSummary]
    public let playlists: [Playlist]
    public let smartPlaylists: [SmartPlaylist]
    public let vibes: [Vibe]

    public init(
        query: String,
        topResult: SearchTopResult?,
        tracks: [Track],
        albums: [AlbumSummary],
        artists: [ArtistSummary],
        playlists: [Playlist],
        smartPlaylists: [SmartPlaylist],
        vibes: [Vibe]
    ) {
        self.query = query
        self.topResult = topResult
        self.tracks = tracks
        self.albums = albums
        self.artists = artists
        self.playlists = playlists
        self.smartPlaylists = smartPlaylists
        self.vibes = vibes
    }
}

/// Query parameters for `GET /api/search`.
public struct UniversalSearchParams: Equatable, Sendable {
    public var q: String
    public var limit: Int?
    public var includeMissing: Bool?
    public var hideLiveRecordings: Bool?
    public var familyMode: Bool?

    public init(
        q: String,
        limit: Int? = nil,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) {
        self.q = q
        self.limit = limit
        self.includeMissing = includeMissing
        self.hideLiveRecordings = hideLiveRecordings
        self.familyMode = familyMode
    }
}
