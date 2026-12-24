import Foundation

/// Enrichment origin for cached `ArtistMedia` on the `hum` server.
public enum ArtistMediaSource: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case none
    case deezer
    case wikipedia
    case theaudiodb
    case mixed
    case manual
}

/// Ranking/matching origin for an owned `SimilarArtist` link.
public enum SimilarArtistSource: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case deezer
    case localFeatures = "local_features"
    case hybrid
}

/// Asset kinds served for an artist under `/api/artists/:name/*`.
public enum ArtistMediaAssetKind: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case portrait
    case heroImage = "hero_image"
    case wordmark
    case heroVideo = "hero_video"

    public var pathSegment: String {
        switch self {
        case .portrait:
            return "portrait"
        case .heroImage:
            return "hero-image"
        case .wordmark:
            return "wordmark"
        case .heroVideo:
            return "hero-video"
        }
    }
}

/// Owned `SimilarArtist` link returned inside `ArtistMedia.similarArtists`.
public struct SimilarArtist: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let artistKey: String
    public let displayName: String
    public let score: Double
    public let source: SimilarArtistSource
    public let hasPortrait: Bool
    public let portraitUrl: String?
    public let fallbackArtworkHash: String?

    public var id: String { artistKey }

    public init(
        artistKey: String,
        displayName: String,
        score: Double,
        source: SimilarArtistSource,
        hasPortrait: Bool,
        portraitUrl: String?,
        fallbackArtworkHash: String?
    ) {
        self.artistKey = artistKey
        self.displayName = displayName
        self.score = score
        self.source = source
        self.hasPortrait = hasPortrait
        self.portraitUrl = portraitUrl
        self.fallbackArtworkHash = fallbackArtworkHash
    }
}

/// Cached editorial visuals, bio, ambient accent color, and owned `SimilarArtist` links
/// returned by `GET /api/artists/:name/media`.
public struct ArtistMedia: Codable, Equatable, Hashable, Sendable {
    public let artistKey: String
    public let displayName: String
    public let bio: String?
    public let accentHex: String?
    public let source: ArtistMediaSource
    public let manualOverride: Bool
    public let hasPortrait: Bool
    public let portraitUrl: String?
    public let hasHeroImage: Bool
    public let heroImageUrl: String?
    public let hasWordmark: Bool
    public let wordmarkUrl: String?
    public let hasHeroVideo: Bool
    public let heroVideoUrl: String?
    public let enrichedAt: String?
    public let updatedAt: String
    public let similarArtists: [SimilarArtist]

    public init(
        artistKey: String,
        displayName: String,
        bio: String?,
        accentHex: String?,
        source: ArtistMediaSource,
        manualOverride: Bool,
        hasPortrait: Bool,
        portraitUrl: String?,
        hasHeroImage: Bool,
        heroImageUrl: String?,
        hasWordmark: Bool,
        wordmarkUrl: String?,
        hasHeroVideo: Bool,
        heroVideoUrl: String?,
        enrichedAt: String?,
        updatedAt: String,
        similarArtists: [SimilarArtist]
    ) {
        self.artistKey = artistKey
        self.displayName = displayName
        self.bio = bio
        self.accentHex = accentHex
        self.source = source
        self.manualOverride = manualOverride
        self.hasPortrait = hasPortrait
        self.portraitUrl = portraitUrl
        self.hasHeroImage = hasHeroImage
        self.heroImageUrl = heroImageUrl
        self.hasWordmark = hasWordmark
        self.wordmarkUrl = wordmarkUrl
        self.hasHeroVideo = hasHeroVideo
        self.heroVideoUrl = heroVideoUrl
        self.enrichedAt = enrichedAt
        self.updatedAt = updatedAt
        self.similarArtists = similarArtists
    }

    /// Trimmed non-empty editorial biography text, or `nil` when absent.
    public var trimmedBio: String? {
        guard let bio else { return nil }
        let trimmed = bio.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// Authenticated media asset descriptor (`url` + `Authorization: Bearer` headers) for
/// `AVURLAsset` (`AVURLAssetHTTPHeaderFieldsKey`) without ever embedding tokens in URLs.
public struct AuthenticatedMediaAsset: Equatable, Sendable {
    public let url: URL
    public let headers: [String: String]

    public init(url: URL, headers: [String: String]) {
        self.url = url
        self.headers = headers
    }
}

// MARK: - Discography Classification (Latest Release / Albums / Singles & EPs)

/// Canonical release classification for an artist's owned discography.
public enum ArtistReleaseKind: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case album = "Album"
    case ep = "EP"
    case single = "Single"
}

/// Output of `ArtistDiscographyClassifier.split(_:)` grouping owned releases newest-first into
/// `latestRelease`, full-length `albums`, and `singlesAndEps`.
public struct ArtistDiscographySplit: Equatable, Sendable {
    public let latestRelease: AlbumSummary?
    public let albums: [AlbumSummary]
    public let singlesAndEps: [AlbumSummary]

    public init(
        latestRelease: AlbumSummary?,
        albums: [AlbumSummary],
        singlesAndEps: [AlbumSummary]
    ) {
        self.latestRelease = latestRelease
        self.albums = albums
        self.singlesAndEps = singlesAndEps
    }
}

/// Pure, deterministic classifier splitting an artist's owned releases into
/// **Latest Release**, **Albums**, and **Singles & EPs** (1–6 track releases or `- Single` / `EP` titles).
public enum ArtistDiscographyClassifier {
    private static let singleTitlePattern =
        #"(?:(?:^|\s)-\s*single\b|\(single\)|\[single\]|\bsingle\s+version\b)"#
    private static let epTitlePattern =
        #"(?:(?:^|\s)-\s*ep\b|\(ep\)|\[ep\]|\bep$)"#

    public static func classify(_ album: AlbumSummary) -> ArtistReleaseKind {
        let title = album.album.trimmingCharacters(in: .whitespacesAndNewlines)

        if title.range(of: singleTitlePattern, options: [.regularExpression, .caseInsensitive]) != nil {
            return .single
        }
        if title.range(of: epTitlePattern, options: [.regularExpression, .caseInsensitive]) != nil {
            return .ep
        }
        if album.trackCount <= 2 {
            return .single
        }
        if album.trackCount <= 6 {
            return .ep
        }
        return .album
    }

    public static func split(_ releases: [AlbumSummary]) -> ArtistDiscographySplit {
        guard !releases.isEmpty else {
            return ArtistDiscographySplit(latestRelease: nil, albums: [], singlesAndEps: [])
        }

        let sorted = releases.sorted(by: isNewerRelease)
        var albums: [AlbumSummary] = []
        var singlesAndEps: [AlbumSummary] = []

        for release in sorted {
            if classify(release) == .album {
                albums.append(release)
            } else {
                singlesAndEps.append(release)
            }
        }

        return ArtistDiscographySplit(
            latestRelease: sorted.first,
            albums: albums,
            singlesAndEps: singlesAndEps
        )
    }

    private static func isNewerRelease(_ lhs: AlbumSummary, _ rhs: AlbumSummary) -> Bool {
        switch (lhs.year, rhs.year) {
        case let (lhsYear?, rhsYear?) where lhsYear != rhsYear:
            return lhsYear > rhsYear
        case (_?, nil):
            return true
        case (nil, _?):
            return false
        default:
            break
        }

        if lhs.trackCount != rhs.trackCount {
            return lhs.trackCount > rhs.trackCount
        }

        let titleOrder = lhs.album.localizedCaseInsensitiveCompare(rhs.album)
        if titleOrder != .orderedSame {
            return titleOrder == .orderedAscending
        }
        return lhs.album < rhs.album
    }
}
