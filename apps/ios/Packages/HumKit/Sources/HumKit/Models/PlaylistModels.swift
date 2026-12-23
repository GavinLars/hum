import Foundation

/// Visual cover rendering mode for a manual Playlist.
public enum PlaylistCoverStyle: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case mosaic
    case gradient
    case custom
}

/// Curated gradient cover presets for manual Playlists and Vibes.
public enum PlaylistCoverPreset: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case sunset
    case ocean
    case midnight
    case emerald
    case rose
    case amber
    case violet
    case slate
}

/// User-curated manual Playlist enriched with Track count, duration, and up to 4 mosaic covers.
/// Distinct from SmartPlaylist (dynamic rule-evaluated playlists).
public struct Playlist: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let description: String
    public let coverStyle: PlaylistCoverStyle
    public let coverPreset: PlaylistCoverPreset?
    public let coverImageHash: String?
    public let createdAt: String
    public let updatedAt: String
    public let trackCount: Int
    public let totalDurationSeconds: Double
    public let mosaicArtworkHashes: [String]

    public init(
        id: String,
        name: String,
        description: String,
        coverStyle: PlaylistCoverStyle,
        coverPreset: PlaylistCoverPreset?,
        coverImageHash: String?,
        createdAt: String,
        updatedAt: String,
        trackCount: Int = 0,
        totalDurationSeconds: Double = 0,
        mosaicArtworkHashes: [String] = []
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.coverStyle = coverStyle
        self.coverPreset = coverPreset
        self.coverImageHash = coverImageHash
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.trackCount = trackCount
        self.totalDurationSeconds = totalDurationSeconds
        self.mosaicArtworkHashes = mosaicArtworkHashes
    }
}

/// Alias matching server-side `PlaylistSummary` naming.
public typealias PlaylistSummary = Playlist

/// Response returned by `GET /api/playlists/:id` and `PUT /api/playlists/:id/tracks/order`.
public struct PlaylistDetailResponse: Codable, Equatable, Sendable {
    public let playlist: Playlist
    public let items: [Track]
    public let totalCount: Int

    public init(playlist: Playlist, items: [Track], totalCount: Int) {
        self.playlist = playlist
        self.items = items
        self.totalCount = totalCount
    }
}

/// Request payload for `POST /api/playlists`.
public struct CreatePlaylistInput: Codable, Equatable, Sendable {
    public let name: String
    public let description: String?
    public let coverStyle: PlaylistCoverStyle?
    public let coverPreset: PlaylistCoverPreset?
    public let trackIds: [String]?

    public init(
        name: String,
        description: String? = nil,
        coverStyle: PlaylistCoverStyle? = nil,
        coverPreset: PlaylistCoverPreset? = nil,
        trackIds: [String]? = nil
    ) {
        self.name = name
        self.description = description
        self.coverStyle = coverStyle
        self.coverPreset = coverPreset
        self.trackIds = trackIds
    }
}

/// Request payload for `PATCH /api/playlists/:id`.
public struct UpdatePlaylistInput: Codable, Equatable, Sendable {
    public let name: String?
    public let description: String?
    public let coverStyle: PlaylistCoverStyle?
    public let coverPreset: PlaylistCoverPreset?

    public init(
        name: String? = nil,
        description: String? = nil,
        coverStyle: PlaylistCoverStyle? = nil,
        coverPreset: PlaylistCoverPreset? = nil
    ) {
        self.name = name
        self.description = description
        self.coverStyle = coverStyle
        self.coverPreset = coverPreset
    }
}

/// Response returned by `POST /api/playlists/:id/tracks`.
public struct AddPlaylistTracksResponse: Codable, Equatable, Sendable {
    public let addedCount: Int
    public let skippedDuplicateIds: [String]
    public let playlist: Playlist

    public init(addedCount: Int, skippedDuplicateIds: [String], playlist: Playlist) {
        self.addedCount = addedCount
        self.skippedDuplicateIds = skippedDuplicateIds
        self.playlist = playlist
    }
}

// MARK: - SmartPlaylist & RuleGroup

public enum RuleCombinator: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case and
    case or
}

public enum PreferenceOperator: String, Codable, Equatable, Hashable, Sendable {
    case equals
    case notEquals = "not_equals"
}

public enum GenreOperator: String, Codable, Equatable, Hashable, Sendable {
    case equals
    case notEquals = "not_equals"
    case contains
    case notContains = "not_contains"
    case includes
    case notIncludes = "not_includes"
}

public enum TagOperator: String, Codable, Equatable, Hashable, Sendable {
    case includes
    case notIncludes = "not_includes"
    case equals
    case notEquals = "not_equals"
}

public enum TextOperator: String, Codable, Equatable, Hashable, Sendable {
    case equals
    case notEquals = "not_equals"
    case contains
    case notContains = "not_contains"
    case startsWith = "starts_with"
    case endsWith = "ends_with"
}

public enum NumberOperator: String, Codable, Equatable, Hashable, Sendable {
    case equals
    case notEquals = "not_equals"
    case gt
    case gte
    case lt
    case lte
}

public enum DateOperator: String, Codable, Equatable, Hashable, Sendable {
    case before
    case after
    case onOrBefore = "on_or_before"
    case onOrAfter = "on_or_after"
}

/// Single predicate on a Track field inside a SmartPlaylist or Vibe RuleGroup.
public enum RuleCondition: Equatable, Hashable, Sendable {
    case preference(operator: PreferenceOperator, value: Preference)
    case genre(operator: GenreOperator, value: String)
    case tag(operator: TagOperator, value: String)
    case artist(operator: TextOperator, value: String)
    case album(operator: TextOperator, value: String)
    case title(operator: TextOperator, value: String)
    case year(operator: NumberOperator, value: Int)
    case durationSeconds(operator: NumberOperator, value: Double)
    case playCount(operator: NumberOperator, value: Int)
    case addedAt(operator: DateOperator, value: String)
}

extension RuleCondition: Codable {
    private enum CodingKeys: String, CodingKey {
        case field
        case `operator`
        case value
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let field = try container.decode(String.self, forKey: .field)
        switch field {
        case "preference":
            let op = try container.decode(PreferenceOperator.self, forKey: .operator)
            let value = try container.decode(Preference.self, forKey: .value)
            self = .preference(operator: op, value: value)
        case "genre":
            let op = try container.decode(GenreOperator.self, forKey: .operator)
            let value = try container.decode(String.self, forKey: .value)
            self = .genre(operator: op, value: value)
        case "tag":
            let op = try container.decode(TagOperator.self, forKey: .operator)
            let value = try container.decode(String.self, forKey: .value)
            self = .tag(operator: op, value: value)
        case "artist":
            let op = try container.decode(TextOperator.self, forKey: .operator)
            let value = try container.decode(String.self, forKey: .value)
            self = .artist(operator: op, value: value)
        case "album":
            let op = try container.decode(TextOperator.self, forKey: .operator)
            let value = try container.decode(String.self, forKey: .value)
            self = .album(operator: op, value: value)
        case "title":
            let op = try container.decode(TextOperator.self, forKey: .operator)
            let value = try container.decode(String.self, forKey: .value)
            self = .title(operator: op, value: value)
        case "year":
            let op = try container.decode(NumberOperator.self, forKey: .operator)
            let value = try container.decode(Int.self, forKey: .value)
            self = .year(operator: op, value: value)
        case "durationSeconds":
            let op = try container.decode(NumberOperator.self, forKey: .operator)
            let value = try container.decode(Double.self, forKey: .value)
            self = .durationSeconds(operator: op, value: value)
        case "playCount":
            let op = try container.decode(NumberOperator.self, forKey: .operator)
            let value = try container.decode(Int.self, forKey: .value)
            self = .playCount(operator: op, value: value)
        case "addedAt":
            let op = try container.decode(DateOperator.self, forKey: .operator)
            let value = try container.decode(String.self, forKey: .value)
            self = .addedAt(operator: op, value: value)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .field,
                in: container,
                debugDescription: "Unknown RuleCondition field: \(field)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .preference(op, value):
            try container.encode("preference", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .genre(op, value):
            try container.encode("genre", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .tag(op, value):
            try container.encode("tag", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .artist(op, value):
            try container.encode("artist", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .album(op, value):
            try container.encode("album", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .title(op, value):
            try container.encode("title", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .year(op, value):
            try container.encode("year", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .durationSeconds(op, value):
            try container.encode("durationSeconds", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .playCount(op, value):
            try container.encode("playCount", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        case let .addedAt(op, value):
            try container.encode("addedAt", forKey: .field)
            try container.encode(op, forKey: .operator)
            try container.encode(value, forKey: .value)
        }
    }
}

/// Recursive boolean filter node for SmartPlaylist and Vibe rules.
public struct RuleGroup: Codable, Equatable, Hashable, Sendable {
    public let combinator: RuleCombinator
    public let conditions: [RuleCondition]
    public let groups: [RuleGroup]

    public init(
        combinator: RuleCombinator,
        conditions: [RuleCondition],
        groups: [RuleGroup] = []
    ) {
        self.combinator = combinator
        self.conditions = conditions
        self.groups = groups
    }
}

public enum SortField: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case addedAt
    case playCount
    case title
    case artist
    case random
}

public struct SortOrder: Codable, Equatable, Hashable, Sendable {
    public let field: SortField
    public let direction: SortDirection

    public init(field: SortField, direction: SortDirection) {
        self.field = field
        self.direction = direction
    }
}

/// Saved dynamic playlist evaluated on the server against SQLite.
public struct SmartPlaylist: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let ruleGroup: RuleGroup
    public let sortOrder: SortOrder
    public let limit: Int?
    public let createdAt: String
    public let updatedAt: String

    public init(
        id: String,
        name: String,
        ruleGroup: RuleGroup,
        sortOrder: SortOrder,
        limit: Int?,
        createdAt: String,
        updatedAt: String
    ) {
        self.id = id
        self.name = name
        self.ruleGroup = ruleGroup
        self.sortOrder = sortOrder
        self.limit = limit
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// Response returned by `GET /api/smart-playlists/:id/tracks`.
public struct SmartPlaylistTracksResponse: Codable, Equatable, Sendable {
    public let smartPlaylist: SmartPlaylist
    public let items: [Track]
    public let totalCount: Int

    public init(smartPlaylist: SmartPlaylist, items: [Track], totalCount: Int) {
        self.smartPlaylist = smartPlaylist
        self.items = items
        self.totalCount = totalCount
    }
}

/// Request payload for `POST /api/smart-playlists/preview` (also used to evaluate built-in Vibes).
public struct PreviewSmartPlaylistInput: Codable, Equatable, Sendable {
    public let ruleGroup: RuleGroup
    public let sortOrder: SortOrder
    public let limit: Int?
    public let includeMissing: Bool?
    public let hideLiveRecordings: Bool?
    public let familyMode: Bool?
    public let vibeId: VibeId?

    public init(
        ruleGroup: RuleGroup,
        sortOrder: SortOrder,
        limit: Int?,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil,
        vibeId: VibeId? = nil
    ) {
        self.ruleGroup = ruleGroup
        self.sortOrder = sortOrder
        self.limit = limit
        self.includeMissing = includeMissing
        self.hideLiveRecordings = hideLiveRecordings
        self.familyMode = familyMode
        self.vibeId = vibeId
    }

    private enum CodingKeys: String, CodingKey {
        case ruleGroup
        case sortOrder
        case limit
        case includeMissing
        case hideLiveRecordings
        case familyMode
        case vibeId
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(ruleGroup, forKey: .ruleGroup)
        try container.encode(sortOrder, forKey: .sortOrder)
        if let limit {
            try container.encode(limit, forKey: .limit)
        } else {
            // Server schema requires explicit `null` when unlimited (`.nullable()`, not `.optional()`).
            try container.encodeNil(forKey: .limit)
        }
        try container.encodeIfPresent(includeMissing, forKey: .includeMissing)
        try container.encodeIfPresent(hideLiveRecordings, forKey: .hideLiveRecordings)
        try container.encodeIfPresent(familyMode, forKey: .familyMode)
        try container.encodeIfPresent(vibeId, forKey: .vibeId)
    }
}

/// Response returned by `POST /api/smart-playlists/preview`.
public struct SmartPlaylistPreviewResponse: Codable, Equatable, Sendable {
    public let items: [Track]
    public let totalCount: Int

    public init(items: [Track], totalCount: Int) {
        self.items = items
        self.totalCount = totalCount
    }
}

// MARK: - Vibes

/// Exact 7 canonical built-in Vibe identifiers.
public enum VibeId: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case car
    case flight
    case focus
    case gym
    case lateNight = "late-night"
    case chill
    case hype
}

/// Canonical icon identifiers for the 7 built-in Vibes.
public enum VibeIcon: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case car
    case plane
    case brain
    case dumbbell
    case moon
    case coffee
    case flame
}

/// Curated mood/scenario preset surfaced inside Smart Playlists and Home.
public struct Vibe: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: VibeId
    public let label: String
    public let tagName: VibeId
    public let subtitle: String
    public let coverPreset: PlaylistCoverPreset
    public let icon: VibeIcon
    public let ruleGroup: RuleGroup
    public let sortOrder: SortOrder
    public let limit: Int?

    public init(
        id: VibeId,
        label: String,
        tagName: VibeId,
        subtitle: String,
        coverPreset: PlaylistCoverPreset,
        icon: VibeIcon,
        ruleGroup: RuleGroup,
        sortOrder: SortOrder,
        limit: Int?
    ) {
        self.id = id
        self.label = label
        self.tagName = tagName
        self.subtitle = subtitle
        self.coverPreset = coverPreset
        self.icon = icon
        self.ruleGroup = ruleGroup
        self.sortOrder = sortOrder
        self.limit = limit
    }
}
