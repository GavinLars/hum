import Foundation

/// Pure, deterministic URL builder for all `hum` server endpoints, query parameters,
/// authenticated `AudioQualityTier` stream URLs, and square Lock Screen / CarPlay artwork URLs.
public struct HumURLBuilder: Equatable, Sendable {
    public let baseURL: URL

    /// Strict RFC 3986 unreserved characters for single path segments so `/`, `?`, `#`, and `%`
    /// inside IDs or hashes are always percent-encoded safely.
    private static let pathSegmentAllowed: CharacterSet = {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return allowed
    }()

    public init(baseURL: URL) {
        self.baseURL = baseURL
    }

    public static func encodePathSegment(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: pathSegmentAllowed) ?? value
    }

    public func endpointURL(path: String, queryItems: [URLQueryItem] = []) throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw HumAPIError.invalidServerURL("Could not compose endpoint URL from base server URL.")
        }

        let normalizedBasePath = components.percentEncodedPath.hasSuffix("/")
            ? String(components.percentEncodedPath.dropLast())
            : components.percentEncodedPath
        let normalizedSegment = path.hasPrefix("/") ? path : "/\(path)"
        components.percentEncodedPath = normalizedBasePath + normalizedSegment

        if !queryItems.isEmpty {
            components.queryItems = queryItems
        }

        guard let url = components.url else {
            throw HumAPIError.invalidServerURL("Could not build valid URL for path \(path).")
        }
        return url
    }

    // MARK: - Query Builders

    public func homeFeedURL(params: GetHomeFeedParams = GetHomeFeedParams()) throws -> URL {
        var items: [URLQueryItem] = []
        if let limit = params.limit {
            items.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let hideLive = params.hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLive ? "true" : "false"))
        }
        if let familyMode = params.familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(path: "/api/home", queryItems: items)
    }

    public func editorialCollectionURL(
        id: EditorialCollectionId,
        params: GetEditorialCollectionParams = GetEditorialCollectionParams()
    ) throws -> URL {
        var items: [URLQueryItem] = []
        if let limit = params.limit {
            items.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let hideLive = params.hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLive ? "true" : "false"))
        }
        if let familyMode = params.familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(
            path: "/api/home/collections/\(Self.encodePathSegment(id.rawValue))",
            queryItems: items
        )
    }

    public func listTracksURL(params: ListTracksParams = ListTracksParams()) throws -> URL {
        var items: [URLQueryItem] = []
        if let q = params.q?.trimmingCharacters(in: .whitespacesAndNewlines), !q.isEmpty {
            items.append(URLQueryItem(name: "q", value: q))
        }
        if let limit = params.limit {
            items.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let cursor = params.cursor, !cursor.isEmpty {
            items.append(URLQueryItem(name: "cursor", value: cursor))
        }
        if let sortBy = params.sortBy {
            items.append(URLQueryItem(name: "sortBy", value: sortBy.rawValue))
        }
        if let sortDirection = params.sortDirection {
            items.append(URLQueryItem(name: "sortDirection", value: sortDirection.rawValue))
        }
        if let preference = params.preference {
            items.append(URLQueryItem(name: "preference", value: preference.rawValue))
        }
        if let tag = params.tag?.trimmingCharacters(in: .whitespacesAndNewlines), !tag.isEmpty {
            items.append(URLQueryItem(name: "tag", value: tag))
        }
        if let genre = params.genre?.trimmingCharacters(in: .whitespacesAndNewlines), !genre.isEmpty {
            items.append(URLQueryItem(name: "genre", value: genre))
        }
        if let artist = params.artist?.trimmingCharacters(in: .whitespacesAndNewlines), !artist.isEmpty {
            items.append(URLQueryItem(name: "artist", value: artist))
        }
        if let album = params.album?.trimmingCharacters(in: .whitespacesAndNewlines), !album.isEmpty {
            items.append(URLQueryItem(name: "album", value: album))
        }
        if let rootId = params.libraryRootId?.trimmingCharacters(in: .whitespacesAndNewlines), !rootId.isEmpty {
            items.append(URLQueryItem(name: "libraryRootId", value: rootId))
        }
        if let includeMissing = params.includeMissing {
            items.append(URLQueryItem(name: "includeMissing", value: includeMissing ? "true" : "false"))
        }
        if let hideLive = params.hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLive ? "true" : "false"))
        }
        if let onlyHiddenLive = params.onlyHiddenLive {
            items.append(URLQueryItem(name: "onlyHiddenLive", value: onlyHiddenLive ? "true" : "false"))
        }
        if let familyMode = params.familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        if let contentRating = params.contentRating {
            items.append(URLQueryItem(name: "contentRating", value: contentRating.rawValue))
        }
        return try endpointURL(path: "/api/tracks", queryItems: items)
    }

    public func listAlbumsURL(params: ListAlbumsParams = ListAlbumsParams()) throws -> URL {
        var items: [URLQueryItem] = []
        if let q = params.q?.trimmingCharacters(in: .whitespacesAndNewlines), !q.isEmpty {
            items.append(URLQueryItem(name: "q", value: q))
        }
        if let artist = params.artist?.trimmingCharacters(in: .whitespacesAndNewlines), !artist.isEmpty {
            items.append(URLQueryItem(name: "artist", value: artist))
        }
        if let sortBy = params.sortBy {
            items.append(URLQueryItem(name: "sortBy", value: sortBy.rawValue))
        }
        if let sortDirection = params.sortDirection {
            items.append(URLQueryItem(name: "sortDirection", value: sortDirection.rawValue))
        }
        if let limit = params.limit {
            items.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let cursor = params.cursor, !cursor.isEmpty {
            items.append(URLQueryItem(name: "cursor", value: cursor))
        }
        if let includeMissing = params.includeMissing {
            items.append(URLQueryItem(name: "includeMissing", value: includeMissing ? "true" : "false"))
        }
        if let hideLive = params.hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLive ? "true" : "false"))
        }
        if let familyMode = params.familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(path: "/api/albums", queryItems: items)
    }

    public func listArtistsURL(params: ListArtistsParams = ListArtistsParams()) throws -> URL {
        var items: [URLQueryItem] = []
        if let q = params.q?.trimmingCharacters(in: .whitespacesAndNewlines), !q.isEmpty {
            items.append(URLQueryItem(name: "q", value: q))
        }
        if let sortBy = params.sortBy {
            items.append(URLQueryItem(name: "sortBy", value: sortBy.rawValue))
        }
        if let sortDirection = params.sortDirection {
            items.append(URLQueryItem(name: "sortDirection", value: sortDirection.rawValue))
        }
        if let limit = params.limit {
            items.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let cursor = params.cursor, !cursor.isEmpty {
            items.append(URLQueryItem(name: "cursor", value: cursor))
        }
        if let includeMissing = params.includeMissing {
            items.append(URLQueryItem(name: "includeMissing", value: includeMissing ? "true" : "false"))
        }
        if let hideLive = params.hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLive ? "true" : "false"))
        }
        if let familyMode = params.familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(path: "/api/artists", queryItems: items)
    }

    public func artistTopTracksURL(
        artist: String,
        limit: Int? = nil,
        refresh: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) throws -> URL {
        var items = [URLQueryItem(name: "artist", value: artist)]
        if let limit {
            items.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let refresh {
            items.append(URLQueryItem(name: "refresh", value: refresh ? "true" : "false"))
        }
        if let hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLiveRecordings ? "true" : "false"))
        }
        if let familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(path: "/api/artists/top-tracks", queryItems: items)
    }

    public func listGenresURL(
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) throws -> URL {
        var items: [URLQueryItem] = []
        if let includeMissing {
            items.append(URLQueryItem(name: "includeMissing", value: includeMissing ? "true" : "false"))
        }
        if let hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLiveRecordings ? "true" : "false"))
        }
        if let familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(path: "/api/genres", queryItems: items)
    }

    public func universalSearchURL(params: UniversalSearchParams) throws -> URL {
        var items = [URLQueryItem(name: "q", value: params.q)]
        if let limit = params.limit {
            items.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let includeMissing = params.includeMissing {
            items.append(URLQueryItem(name: "includeMissing", value: includeMissing ? "true" : "false"))
        }
        if let hideLive = params.hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLive ? "true" : "false"))
        }
        if let familyMode = params.familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(path: "/api/search", queryItems: items)
    }

    public func trackLyricsURL(trackId: String, refresh: Bool? = nil) throws -> URL {
        var items: [URLQueryItem] = []
        if let refresh {
            items.append(URLQueryItem(name: "refresh", value: refresh ? "true" : "false"))
        }
        return try endpointURL(
            path: "/api/tracks/\(Self.encodePathSegment(trackId))/lyrics",
            queryItems: items
        )
    }

    public func trackLyricsOffsetURL(trackId: String) throws -> URL {
        try endpointURL(
            path: "/api/tracks/\(Self.encodePathSegment(trackId))/lyrics/offset"
        )
    }

    public func smartPlaylistTracksURL(
        id: String,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) throws -> URL {
        var items: [URLQueryItem] = []
        if let includeMissing {
            items.append(URLQueryItem(name: "includeMissing", value: includeMissing ? "true" : "false"))
        }
        if let hideLiveRecordings {
            items.append(URLQueryItem(name: "hideLiveRecordings", value: hideLiveRecordings ? "true" : "false"))
        }
        if let familyMode {
            items.append(URLQueryItem(name: "familyMode", value: familyMode ? "true" : "false"))
        }
        return try endpointURL(
            path: "/api/smart-playlists/\(Self.encodePathSegment(id))/tracks",
            queryItems: items
        )
    }

    /// Builds `GET /api/tracks/:id/stream` (and `POST /api/tracks/:id/prewarm`) URLs with canonical
    /// `AudioQualityTier` (`direct`, `high`, `compact`), `ios=1` flag, and optional `FamilyMode` variant.
    /// Never embeds authentication tokens in query parameters; callers attach `Authorization: Bearer`.
    public func trackStreamURL(
        trackId: String,
        options: StreamURLOptions = StreamURLOptions()
    ) throws -> URL {
        try endpointURL(
            path: "/api/tracks/\(Self.encodePathSegment(trackId))/stream",
            queryItems: streamQueryItems(options: options)
        )
    }

    public func trackPrewarmURL(
        trackId: String,
        options: StreamURLOptions = StreamURLOptions()
    ) throws -> URL {
        try endpointURL(
            path: "/api/tracks/\(Self.encodePathSegment(trackId))/prewarm",
            queryItems: streamQueryItems(options: options)
        )
    }

    /// Builds `GET /api/artwork/:hash` URLs. Pass `square: true` for 512x512 center-cropped
    /// Lock Screen & CarPlay covers (`?square=1`).
    public func artworkURL(hash: String, square: Bool = false) throws -> URL {
        let items = square ? [URLQueryItem(name: "square", value: "1")] : []
        return try endpointURL(
            path: "/api/artwork/\(Self.encodePathSegment(hash))",
            queryItems: items
        )
    }

    /// Builds `GET /api/artists/:name/media` URLs for cached editorial `ArtistMedia`.
    public func artistMediaURL(artist: String) throws -> URL {
        let trimmed = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw HumAPIError.invalidServerURL("Artist name must not be empty.")
        }
        return try endpointURL(
            path: "/api/artists/\(Self.encodePathSegment(trimmed))/media"
        )
    }

    /// Builds authenticated `ArtistMedia` asset URLs (`/portrait`, `/hero-image`, `/wordmark`,
    /// `/hero-video`) with optional immutable `?v=<versionTag>` cache-busting query.
    /// Never embeds authentication tokens in URLs; callers attach `Authorization: Bearer`.
    public func artistMediaAssetURL(
        artist: String,
        kind: ArtistMediaAssetKind,
        versionTag: String? = nil
    ) throws -> URL {
        let trimmed = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw HumAPIError.invalidServerURL("Artist name must not be empty.")
        }
        var items: [URLQueryItem] = []
        if let trimmedVersion = versionTag?.trimmingCharacters(in: .whitespacesAndNewlines),
           !trimmedVersion.isEmpty
        {
            items.append(URLQueryItem(name: "v", value: trimmedVersion))
        }
        return try endpointURL(
            path: "/api/artists/\(Self.encodePathSegment(trimmed))/\(kind.pathSegment)",
            queryItems: items
        )
    }

    /// Builds `GET /api/artists/:name/portrait` URLs for cached real `ArtistMedia` portraits.
    public func artistPortraitURL(artist: String, versionTag: String? = nil) throws -> URL {
        try artistMediaAssetURL(artist: artist, kind: .portrait, versionTag: versionTag)
    }

    /// Builds `GET /api/artists/:name/hero-image` URLs for cached wide editorial artist backdrops.
    public func artistHeroImageURL(artist: String, versionTag: String? = nil) throws -> URL {
        try artistMediaAssetURL(artist: artist, kind: .heroImage, versionTag: versionTag)
    }

    /// Builds `GET /api/artists/:name/wordmark` URLs for cached transparent artist wordmarks.
    public func artistWordmarkURL(artist: String, versionTag: String? = nil) throws -> URL {
        try artistMediaAssetURL(artist: artist, kind: .wordmark, versionTag: versionTag)
    }

    /// Builds `GET /api/artists/:name/hero-video` URLs for cached byte-range looping muted hero videos.
    public func artistHeroVideoURL(artist: String, versionTag: String? = nil) throws -> URL {
        try artistMediaAssetURL(artist: artist, kind: .heroVideo, versionTag: versionTag)
    }

    /// Resolves a server-returned relative `/api/artists/...` asset path (preserving `?v=...`)
    /// strictly against `baseURL`. Rejects scheme/host overrides, protocol-relative URLs, and
    /// path traversal so Bearer tokens are never sent outside the configured `hum` origin.
    public func resolveArtistMediaURL(_ serverRelativePath: String) throws -> URL {
        let trimmed = serverRelativePath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("/api/artists/"),
              !trimmed.hasPrefix("//"),
              !trimmed.contains("\\"),
              !trimmed.contains("\r"),
              !trimmed.contains("\n"),
              let relativeComponents = URLComponents(string: trimmed),
              relativeComponents.scheme == nil,
              relativeComponents.host == nil,
              relativeComponents.user == nil,
              relativeComponents.password == nil,
              !relativeComponents.path.contains("\0")
        else {
            throw HumAPIError.invalidServerURL("Invalid ArtistMedia asset path.")
        }

        let decodedSegments = relativeComponents.path.split(separator: "/")
        if decodedSegments.contains("..") || decodedSegments.contains(".") {
            throw HumAPIError.invalidServerURL("ArtistMedia asset path contains forbidden traversal segments.")
        }

        guard var baseComponents = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw HumAPIError.invalidServerURL("Could not compose ArtistMedia URL from base server URL.")
        }

        let normalizedBasePath = baseComponents.percentEncodedPath.hasSuffix("/")
            ? String(baseComponents.percentEncodedPath.dropLast())
            : baseComponents.percentEncodedPath
        baseComponents.percentEncodedPath = normalizedBasePath + relativeComponents.percentEncodedPath
        baseComponents.percentEncodedQuery = relativeComponents.percentEncodedQuery
        baseComponents.fragment = nil

        guard let url = baseComponents.url else {
            throw HumAPIError.invalidServerURL("Could not build valid ArtistMedia asset URL.")
        }
        return url
    }

    private func streamQueryItems(options: StreamURLOptions) -> [URLQueryItem] {
        var items: [URLQueryItem] = []
        if let quality = options.quality {
            items.append(URLQueryItem(name: "quality", value: quality.rawValue))
        }
        if let profile = options.profile {
            items.append(URLQueryItem(name: "profile", value: profile.rawValue))
        }
        items.append(URLQueryItem(name: "ios", value: options.ios ? "1" : "0"))
        if let maxBitrateKbps = options.maxBitrateKbps {
            items.append(URLQueryItem(name: "maxBitrateKbps", value: String(maxBitrateKbps)))
        }
        if let format = options.format {
            items.append(URLQueryItem(name: "format", value: format.rawValue))
        }
        if let variant = options.variant {
            items.append(URLQueryItem(name: "variant", value: variant.rawValue))
        }
        if let mode = options.mode {
            items.append(URLQueryItem(name: "mode", value: mode.rawValue))
        }
        return items
    }
}
