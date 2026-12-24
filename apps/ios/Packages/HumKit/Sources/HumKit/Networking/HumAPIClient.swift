import Foundation

// MARK: - Private Server Envelopes

private struct TrackEnvelope: Decodable {
    let track: Track
}

private struct LyricsEnvelope: Decodable {
    let lyrics: Lyrics
}

private struct PlaylistsListEnvelope: Decodable {
    let items: [Playlist]
}

private struct PlaylistEnvelope: Decodable {
    let playlist: Playlist
}

private struct SmartPlaylistsListEnvelope: Decodable {
    let items: [SmartPlaylist]
}

private struct GenresListEnvelope: Decodable {
    let items: [GenreSummary]
}

private struct TagsListEnvelope: Decodable {
    let items: [Tag]
}

private struct DjFeedbackEnvelope: Decodable {
    let feedback: DjFeedbackRecord
}

private struct ListeningProfilesListEnvelope: Decodable {
    let items: [ListeningProfile]
}

private struct ListeningProfileEnvelope: Decodable {
    let profile: ListeningProfile
}

private struct TrackEqOverrideEnvelope: Decodable {
    let override: TrackEqOverride?
}

private struct TrackEqOverrideNonOptionalEnvelope: Decodable {
    let override: TrackEqOverride
}

private struct TrackAudioAnalysisEnvelope: Decodable {
    let analysis: TrackAudioAnalysis?
}

private struct SetPreferenceBody: Encodable {
    let preference: Preference
}

private struct PatchLyricsOffsetBody: Encodable {
    let syncOffsetMs: Int
}

private struct TrackIdsBody: Encodable {
    let trackIds: [String]
}

/// Async/await `URLSession`-backed HTTP client for the `hum` server.
/// - Authenticates every protected request using `Authorization: Bearer <token>` (never cookies or query strings).
/// - Automatically wipes the stored session and invokes `onSessionRevoked` on `401` responses from authenticated endpoints.
/// - Preserves the stored session across `.offline`, `.transientNetwork`, and `5xx` errors so offline playback remains seamless.
public actor HumAPIClient {
    public let urlBuilder: HumURLBuilder

    private var bearerToken: String?
    private let urlSession: URLSession
    private let sessionStore: AccountSessionStore?
    private let onSessionRevoked: (@Sendable () async -> Void)?
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    public init(
        baseURL: URL,
        bearerToken: String? = nil,
        urlSession: URLSession = .shared,
        sessionStore: AccountSessionStore? = nil,
        onSessionRevoked: (@Sendable () async -> Void)? = nil
    ) {
        self.urlBuilder = HumURLBuilder(baseURL: baseURL)
        self.bearerToken = bearerToken
        self.urlSession = urlSession
        self.sessionStore = sessionStore
        self.onSessionRevoked = onSessionRevoked
        self.encoder = JSONEncoder()
        self.decoder = JSONDecoder()
    }

    public var baseURL: URL {
        urlBuilder.baseURL
    }

    public func currentBearerToken() -> String? {
        bearerToken
    }

    public func setBearerToken(_ token: String?) {
        bearerToken = token
    }

    /// Returns `Authorization: Bearer <token>` headers suitable for `AVURLAsset` (`AVURLAssetHTTPHeaderFieldsKey`)
    /// and background `URLSessionDownloadTask` requests without ever placing tokens in URLs.
    public func authorizedHTTPHeaders() -> [String: String] {
        guard let bearerToken, !bearerToken.isEmpty else {
            return [:]
        }
        return ["Authorization": "Bearer \(bearerToken)"]
    }

    // MARK: - Health & Auth

    public func health() async throws -> ServerHealthResponse {
        let url = try urlBuilder.endpointURL(path: "/api/health")
        return try await send(url: url, method: "GET", requiresAuth: false)
    }

    public func getAuthStatus() async throws -> AccountAuthStatus {
        let url = try urlBuilder.endpointURL(path: "/api/auth/status")
        return try await send(url: url, method: "GET", requiresAuth: false, attachTokenIfAvailable: true)
    }

    public func getCurrentAccount() async throws -> AccountAuthStatus {
        let url = try urlBuilder.endpointURL(path: "/api/auth/me")
        return try await send(url: url, method: "GET", requiresAuth: false, attachTokenIfAvailable: true)
    }

    public func login(_ input: LoginInput) async throws -> AuthSessionResponse {
        let url = try urlBuilder.endpointURL(path: "/api/auth/login")
        let payload = LoginInput(
            username: input.username,
            password: input.password,
            deviceLabel: input.deviceLabel,
            includeToken: input.includeToken ?? true
        )
        let response: AuthSessionResponse = try await send(
            url: url,
            method: "POST",
            body: payload,
            requiresAuth: false,
            isCredentialSubmission: true
        )
        if let token = response.token {
            bearerToken = token
        }
        return response
    }

    public func register(_ input: RegisterAccountInput) async throws -> AuthSessionResponse {
        let url = try urlBuilder.endpointURL(path: "/api/auth/register")
        let payload = RegisterAccountInput(
            inviteCode: input.inviteCode,
            username: input.username,
            displayName: input.displayName,
            password: input.password,
            avatarColor: input.avatarColor,
            deviceLabel: input.deviceLabel,
            includeToken: input.includeToken ?? true
        )
        let response: AuthSessionResponse = try await send(
            url: url,
            method: "POST",
            body: payload,
            requiresAuth: false,
            isCredentialSubmission: true
        )
        if let token = response.token {
            bearerToken = token
        }
        return response
    }

    public func setupAdmin(_ input: SetupAdminInput) async throws -> AuthSessionResponse {
        let url = try urlBuilder.endpointURL(path: "/api/auth/setup-admin")
        let payload = SetupAdminInput(
            username: input.username,
            displayName: input.displayName,
            password: input.password,
            deviceLabel: input.deviceLabel,
            includeToken: input.includeToken ?? true
        )
        let response: AuthSessionResponse = try await send(
            url: url,
            method: "POST",
            body: payload,
            requiresAuth: false,
            isCredentialSubmission: true
        )
        if let token = response.token {
            bearerToken = token
        }
        return response
    }

    public func logout() async throws -> AccountAuthStatus {
        let url = try urlBuilder.endpointURL(path: "/api/auth/logout")
        defer {
            bearerToken = nil
            try? sessionStore?.clear()
        }
        return try await send(
            url: url,
            method: "POST",
            requiresAuth: false,
            attachTokenIfAvailable: true
        )
    }

    public func changePassword(_ input: ChangePasswordInput) async throws -> ChangePasswordResponse {
        let url = try urlBuilder.endpointURL(path: "/api/auth/change-password")
        return try await send(
            url: url,
            method: "POST",
            body: input,
            requiresAuth: true,
            isCredentialSubmission: true
        )
    }

    // MARK: - Home

    public func getHomeFeed(params: GetHomeFeedParams = GetHomeFeedParams()) async throws -> HomeFeedResponse {
        let url = try urlBuilder.homeFeedURL(params: params)
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func getEditorialCollection(
        id: EditorialCollectionId,
        params: GetEditorialCollectionParams = GetEditorialCollectionParams()
    ) async throws -> EditorialCollectionDetailResponse {
        let url = try urlBuilder.editorialCollectionURL(id: id, params: params)
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    // MARK: - Library & Browse

    public func listTracks(params: ListTracksParams = ListTracksParams()) async throws -> TrackPage {
        let url = try urlBuilder.listTracksURL(params: params)
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func getTrack(id: String) async throws -> Track {
        let url = try urlBuilder.endpointURL(path: "/api/tracks/\(HumURLBuilder.encodePathSegment(id))")
        let envelope: TrackEnvelope = try await send(url: url, method: "GET", requiresAuth: true)
        return envelope.track
    }

    public func listAlbums(params: ListAlbumsParams = ListAlbumsParams()) async throws -> AlbumPage {
        let url = try urlBuilder.listAlbumsURL(params: params)
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func listArtists(params: ListArtistsParams = ListArtistsParams()) async throws -> ArtistPage {
        let url = try urlBuilder.listArtistsURL(params: params)
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func getArtistTopTracks(
        artist: String,
        limit: Int? = nil,
        refresh: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) async throws -> ArtistTopTracksResponse {
        let url = try urlBuilder.artistTopTracksURL(
            artist: artist,
            limit: limit,
            refresh: refresh,
            hideLiveRecordings: hideLiveRecordings,
            familyMode: familyMode
        )
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func getArtistMedia(name: String) async throws -> ArtistMedia {
        let url = try urlBuilder.artistMediaURL(artist: name)
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func listGenres(
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) async throws -> [GenreSummary] {
        let url = try urlBuilder.listGenresURL(
            includeMissing: includeMissing,
            hideLiveRecordings: hideLiveRecordings,
            familyMode: familyMode
        )
        let envelope: GenresListEnvelope = try await send(url: url, method: "GET", requiresAuth: true)
        return envelope.items
    }

    public func listTags() async throws -> [Tag] {
        let url = try urlBuilder.endpointURL(path: "/api/tags")
        let envelope: TagsListEnvelope = try await send(url: url, method: "GET", requiresAuth: true)
        return envelope.items
    }

    // MARK: - Universal Search

    public func universalSearch(params: UniversalSearchParams) async throws -> UniversalSearchResult {
        let url = try urlBuilder.universalSearchURL(params: params)
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    // MARK: - Playlists

    public func listPlaylists() async throws -> [Playlist] {
        let url = try urlBuilder.endpointURL(path: "/api/playlists")
        let envelope: PlaylistsListEnvelope = try await send(url: url, method: "GET", requiresAuth: true)
        return envelope.items
    }

    public func getPlaylist(id: String) async throws -> PlaylistDetailResponse {
        let url = try urlBuilder.endpointURL(path: "/api/playlists/\(HumURLBuilder.encodePathSegment(id))")
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func createPlaylist(_ input: CreatePlaylistInput) async throws -> Playlist {
        let url = try urlBuilder.endpointURL(path: "/api/playlists")
        let envelope: PlaylistEnvelope = try await send(
            url: url,
            method: "POST",
            body: input,
            requiresAuth: true
        )
        return envelope.playlist
    }

    public func updatePlaylist(id: String, patch: UpdatePlaylistInput) async throws -> Playlist {
        let url = try urlBuilder.endpointURL(path: "/api/playlists/\(HumURLBuilder.encodePathSegment(id))")
        let envelope: PlaylistEnvelope = try await send(
            url: url,
            method: "PATCH",
            body: patch,
            requiresAuth: true
        )
        return envelope.playlist
    }

    public func deletePlaylist(id: String) async throws {
        let url = try urlBuilder.endpointURL(path: "/api/playlists/\(HumURLBuilder.encodePathSegment(id))")
        try await sendVoid(url: url, method: "DELETE", requiresAuth: true)
    }

    public func addPlaylistTracks(
        playlistId: String,
        trackIds: [String]
    ) async throws -> AddPlaylistTracksResponse {
        let url = try urlBuilder.endpointURL(
            path: "/api/playlists/\(HumURLBuilder.encodePathSegment(playlistId))/tracks"
        )
        return try await send(
            url: url,
            method: "POST",
            body: TrackIdsBody(trackIds: trackIds),
            requiresAuth: true
        )
    }

    public func removePlaylistTrack(playlistId: String, trackId: String) async throws -> Playlist {
        let encodedPlaylist = HumURLBuilder.encodePathSegment(playlistId)
        let encodedTrack = HumURLBuilder.encodePathSegment(trackId)
        let url = try urlBuilder.endpointURL(path: "/api/playlists/\(encodedPlaylist)/tracks/\(encodedTrack)")
        let envelope: PlaylistEnvelope = try await send(url: url, method: "DELETE", requiresAuth: true)
        return envelope.playlist
    }

    public func reorderPlaylistTracks(
        playlistId: String,
        trackIds: [String]
    ) async throws -> PlaylistDetailResponse {
        let url = try urlBuilder.endpointURL(
            path: "/api/playlists/\(HumURLBuilder.encodePathSegment(playlistId))/tracks/order"
        )
        return try await send(
            url: url,
            method: "PUT",
            body: TrackIdsBody(trackIds: trackIds),
            requiresAuth: true
        )
    }

    // MARK: - SmartPlaylists & Vibes

    public func listSmartPlaylists() async throws -> [SmartPlaylist] {
        let url = try urlBuilder.endpointURL(path: "/api/smart-playlists")
        let envelope: SmartPlaylistsListEnvelope = try await send(url: url, method: "GET", requiresAuth: true)
        return envelope.items
    }

    public func evaluateSmartPlaylistTracks(
        id: String,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) async throws -> SmartPlaylistTracksResponse {
        let url = try urlBuilder.smartPlaylistTracksURL(
            id: id,
            includeMissing: includeMissing,
            hideLiveRecordings: hideLiveRecordings,
            familyMode: familyMode
        )
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func previewSmartPlaylist(
        _ input: PreviewSmartPlaylistInput
    ) async throws -> SmartPlaylistPreviewResponse {
        let url = try urlBuilder.endpointURL(path: "/api/smart-playlists/preview")
        return try await send(url: url, method: "POST", body: input, requiresAuth: true)
    }

    public func evaluateVibe(
        _ vibe: Vibe,
        includeMissing: Bool? = nil,
        hideLiveRecordings: Bool? = nil,
        familyMode: Bool? = nil
    ) async throws -> SmartPlaylistPreviewResponse {
        try await previewSmartPlaylist(
            PreviewSmartPlaylistInput(
                ruleGroup: vibe.ruleGroup,
                sortOrder: vibe.sortOrder,
                limit: vibe.limit,
                includeMissing: includeMissing,
                hideLiveRecordings: hideLiveRecordings,
                familyMode: familyMode,
                vibeId: vibe.id
            )
        )
    }

    // MARK: - Lyrics

    public func getTrackLyrics(trackId: String, refresh: Bool? = nil) async throws -> Lyrics {
        let url = try urlBuilder.trackLyricsURL(trackId: trackId, refresh: refresh)
        let envelope: LyricsEnvelope = try await send(url: url, method: "GET", requiresAuth: true)
        return envelope.lyrics
    }

    public func updateTrackLyricsOffset(trackId: String, syncOffsetMs: Int) async throws -> Lyrics {
        let url = try urlBuilder.trackLyricsOffsetURL(trackId: trackId)
        let clamped = LyricsViewModel.clampSyncOffsetMs(syncOffsetMs)
        let envelope: LyricsEnvelope = try await send(
            url: url,
            method: "PATCH",
            body: PatchLyricsOffsetBody(syncOffsetMs: clamped),
            requiresAuth: true
        )
        return envelope.lyrics
    }

    // MARK: - hum DJ, Radio & FlowOrder

    public func fetchNextDjSet(
        _ request: DjNextSetRequest = DjNextSetRequest()
    ) async throws -> DjNextSetResponse {
        let url = try urlBuilder.endpointURL(path: "/api/dj/next-set")
        return try await send(url: url, method: "POST", body: request, requiresAuth: true)
    }

    public func recordDjFeedback(_ input: DjFeedbackInput) async throws -> DjFeedbackRecord {
        let url = try urlBuilder.endpointURL(path: "/api/dj/feedback")
        let envelope: DjFeedbackEnvelope = try await send(
            url: url,
            method: "POST",
            body: input,
            requiresAuth: true
        )
        return envelope.feedback
    }

    public func generateRadio(_ request: RadioRequest) async throws -> RadioResponse {
        let url = try urlBuilder.endpointURL(path: "/api/radio")
        return try await send(url: url, method: "POST", body: request, requiresAuth: true)
    }

    public func computeFlowOrder(_ request: FlowOrderRequest) async throws -> FlowOrderResponse {
        let url = try urlBuilder.endpointURL(path: "/api/queue/flow-order")
        return try await send(url: url, method: "POST", body: request, requiresAuth: true)
    }

    // MARK: - Preferences, PlayEvents & Settings

    public func setTrackPreference(trackId: String, preference: Preference) async throws -> Track {
        let url = try urlBuilder.endpointURL(
            path: "/api/tracks/\(HumURLBuilder.encodePathSegment(trackId))/preference"
        )
        let envelope: TrackEnvelope = try await send(
            url: url,
            method: "PUT",
            body: SetPreferenceBody(preference: preference),
            requiresAuth: true
        )
        return envelope.track
    }

    public func recordPlayEvent(
        trackId: String,
        input: RecordPlayEventInput
    ) async throws -> RecordPlayEventResult {
        let url = try urlBuilder.endpointURL(
            path: "/api/tracks/\(HumURLBuilder.encodePathSegment(trackId))/play-events"
        )
        return try await send(url: url, method: "POST", body: input, requiresAuth: true)
    }

    public func getSettings() async throws -> LibrarySettingsStatus {
        let url = try urlBuilder.endpointURL(path: "/api/settings")
        return try await send(url: url, method: "GET", requiresAuth: true)
    }

    public func updateSettings(
        _ input: UpdateLibrarySettingsInput
    ) async throws -> LibrarySettingsStatus {
        let url = try urlBuilder.endpointURL(path: "/api/settings")
        return try await send(url: url, method: "PATCH", body: input, requiresAuth: true)
    }

    // MARK: - Equalizer & Audio Analysis

    public func listListeningProfiles() async throws -> [ListeningProfile] {
        let url = try urlBuilder.endpointURL(path: "/api/eq/profiles")
        let envelope: ListeningProfilesListEnvelope = try await send(
            url: url,
            method: "GET",
            requiresAuth: true
        )
        return envelope.items
    }

    public func createListeningProfile(
        _ input: CreateListeningProfileInput
    ) async throws -> ListeningProfile {
        let url = try urlBuilder.endpointURL(path: "/api/eq/profiles")
        let envelope: ListeningProfileEnvelope = try await send(
            url: url,
            method: "POST",
            body: input,
            requiresAuth: true
        )
        return envelope.profile
    }

    public func updateListeningProfile(
        id: String,
        patch: UpdateListeningProfilePatch
    ) async throws -> ListeningProfile {
        let url = try urlBuilder.endpointURL(
            path: "/api/eq/profiles/\(HumURLBuilder.encodePathSegment(id))"
        )
        let envelope: ListeningProfileEnvelope = try await send(
            url: url,
            method: "PATCH",
            body: patch,
            requiresAuth: true
        )
        return envelope.profile
    }

    public func deleteListeningProfile(id: String) async throws {
        let url = try urlBuilder.endpointURL(
            path: "/api/eq/profiles/\(HumURLBuilder.encodePathSegment(id))"
        )
        try await sendVoid(url: url, method: "DELETE", requiresAuth: true)
    }

    public func getTrackEqOverride(trackId: String) async throws -> TrackEqOverride? {
        let url = try urlBuilder.endpointURL(
            path: "/api/tracks/\(HumURLBuilder.encodePathSegment(trackId))/eq"
        )
        let envelope: TrackEqOverrideEnvelope = try await send(
            url: url,
            method: "GET",
            requiresAuth: true
        )
        return envelope.override
    }

    public func upsertTrackEqOverride(
        trackId: String,
        input: UpsertTrackEqOverrideInput
    ) async throws -> TrackEqOverride {
        let url = try urlBuilder.endpointURL(
            path: "/api/tracks/\(HumURLBuilder.encodePathSegment(trackId))/eq"
        )
        let envelope: TrackEqOverrideNonOptionalEnvelope = try await send(
            url: url,
            method: "PUT",
            body: input,
            requiresAuth: true
        )
        return envelope.override
    }

    public func deleteTrackEqOverride(trackId: String) async throws {
        let url = try urlBuilder.endpointURL(
            path: "/api/tracks/\(HumURLBuilder.encodePathSegment(trackId))/eq"
        )
        try await sendVoid(url: url, method: "DELETE", requiresAuth: true)
    }

    public func getTrackAudioAnalysis(trackId: String) async throws -> TrackAudioAnalysis? {
        let url = try urlBuilder.endpointURL(
            path: "/api/tracks/\(HumURLBuilder.encodePathSegment(trackId))/audio-analysis"
        )
        let envelope: TrackAudioAnalysisEnvelope = try await send(
            url: url,
            method: "GET",
            requiresAuth: true
        )
        return envelope.analysis
    }

    // MARK: - Media Stream & Artwork URLs

    public func streamURL(
        forTrackId trackId: String,
        options: StreamURLOptions = StreamURLOptions()
    ) throws -> URL {
        try urlBuilder.trackStreamURL(trackId: trackId, options: options)
    }

    public func prewarmTrack(
        id trackId: String,
        options: StreamURLOptions = StreamURLOptions()
    ) async throws -> PrewarmTrackResponse {
        let url = try urlBuilder.trackPrewarmURL(trackId: trackId, options: options)
        return try await send(url: url, method: "POST", requiresAuth: true)
    }

    public func artworkURL(forHash hash: String, square: Bool = false) throws -> URL {
        try urlBuilder.artworkURL(hash: hash, square: square)
    }

    public func artistPortraitURL(forArtist artist: String, versionTag: String? = nil) throws -> URL {
        try urlBuilder.artistPortraitURL(artist: artist, versionTag: versionTag)
    }

    public func artistHeroImageURL(forArtist artist: String, versionTag: String? = nil) throws -> URL {
        try urlBuilder.artistHeroImageURL(artist: artist, versionTag: versionTag)
    }

    public func artistWordmarkURL(forArtist artist: String, versionTag: String? = nil) throws -> URL {
        try urlBuilder.artistWordmarkURL(artist: artist, versionTag: versionTag)
    }

    public func artistHeroVideoURL(forArtist artist: String, versionTag: String? = nil) throws -> URL {
        try urlBuilder.artistHeroVideoURL(artist: artist, versionTag: versionTag)
    }

    /// Resolves a server-returned relative `ArtistMedia` path (e.g. `media.heroImageUrl`,
    /// `media.wordmarkUrl`, `media.portraitUrl`, `media.heroVideoUrl`) strictly onto `baseURL`.
    public func resolveArtistMediaAssetURL(_ serverRelativePath: String) throws -> URL {
        try urlBuilder.resolveArtistMediaURL(serverRelativePath)
    }

    /// Builds an authenticated `AuthenticatedMediaAsset` (`URL` + `Authorization: Bearer` headers)
    /// for an artist's cached looping hero video (`GET /api/artists/:name/hero-video`), returning `nil`
    /// when no hero video is available or no active Bearer session token exists.
    public func authenticatedHeroVideoAsset(
        forArtist artist: String,
        media: ArtistMedia?
    ) throws -> AuthenticatedMediaAsset? {
        guard let media, media.hasHeroVideo else {
            return nil
        }
        let headers = authorizedHTTPHeaders()
        guard !headers.isEmpty else {
            return nil
        }
        let url: URL
        if let relativePath = media.heroVideoUrl {
            url = try urlBuilder.resolveArtistMediaURL(relativePath)
        } else {
            url = try urlBuilder.artistHeroVideoURL(artist: artist)
        }
        return AuthenticatedMediaAsset(url: url, headers: headers)
    }

    /// Fetches authenticated binary Artwork bytes (`GET /api/artwork/:hash` or `?square=1` for
    /// 512x512 Lock Screen & CarPlay covers) using `Authorization: Bearer` without cookies.
    public func fetchArtworkData(forHash hash: String, square: Bool = true) async throws -> Data {
        let url = try urlBuilder.artworkURL(hash: hash, square: square)
        var request = try buildRequest(
            url: url,
            method: "GET",
            bodyData: nil,
            requiresAuth: true,
            attachTokenIfAvailable: false
        )
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        return try await execute(request: request, isCredentialSubmission: false)
    }

    /// Fetches authenticated `ArtistMedia` portrait bytes (`GET /api/artists/:name/portrait`)
    /// using `Authorization: Bearer` without cookies.
    public func fetchArtistPortraitData(forArtist artist: String) async throws -> Data {
        let url = try urlBuilder.artistPortraitURL(artist: artist)
        var request = try buildRequest(
            url: url,
            method: "GET",
            bodyData: nil,
            requiresAuth: true,
            attachTokenIfAvailable: false
        )
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        return try await execute(request: request, isCredentialSubmission: false)
    }

    /// Fetches authenticated image bytes from a same-origin `hum` server URL using `Authorization: Bearer`.
    /// Refuses cross-origin URLs so Bearer tokens are never sent to external hosts.
    public func fetchImageData(from url: URL) async throws -> Data {
        guard isSameOriginAsBaseURL(url) else {
            throw HumAPIError.invalidServerURL("Refused authenticated image fetch for non-matching server origin.")
        }
        var request = try buildRequest(
            url: url,
            method: "GET",
            bodyData: nil,
            requiresAuth: true,
            attachTokenIfAvailable: false
        )
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        return try await execute(request: request, isCredentialSubmission: false)
    }

    private func isSameOriginAsBaseURL(_ url: URL) -> Bool {
        guard let baseScheme = urlBuilder.baseURL.scheme?.lowercased(),
              let targetScheme = url.scheme?.lowercased(),
              baseScheme == targetScheme,
              let baseHost = urlBuilder.baseURL.host?.lowercased(),
              let targetHost = url.host?.lowercased(),
              baseHost == targetHost
        else {
            return false
        }
        let defaultPort = baseScheme == "https" ? 443 : 80
        let basePort = urlBuilder.baseURL.port ?? defaultPort
        let targetPort = url.port ?? defaultPort
        return basePort == targetPort
    }

    // MARK: - Transport Execution

    private func send<Response: Decodable>(
        url: URL,
        method: String,
        requiresAuth: Bool,
        attachTokenIfAvailable: Bool = false,
        isCredentialSubmission: Bool = false
    ) async throws -> Response {
        let request = try buildRequest(
            url: url,
            method: method,
            bodyData: nil,
            requiresAuth: requiresAuth,
            attachTokenIfAvailable: attachTokenIfAvailable
        )
        let data = try await execute(
            request: request,
            isCredentialSubmission: isCredentialSubmission
        )
        do {
            return try decoder.decode(Response.self, from: data)
        } catch {
            throw HumAPIError.decodingError(
                endpoint: url.path,
                message: error.localizedDescription
            )
        }
    }

    private func send<Body: Encodable, Response: Decodable>(
        url: URL,
        method: String,
        body: Body,
        requiresAuth: Bool,
        attachTokenIfAvailable: Bool = false,
        isCredentialSubmission: Bool = false
    ) async throws -> Response {
        let bodyData = try encoder.encode(body)
        let request = try buildRequest(
            url: url,
            method: method,
            bodyData: bodyData,
            requiresAuth: requiresAuth,
            attachTokenIfAvailable: attachTokenIfAvailable
        )
        let data = try await execute(
            request: request,
            isCredentialSubmission: isCredentialSubmission
        )
        do {
            return try decoder.decode(Response.self, from: data)
        } catch {
            throw HumAPIError.decodingError(
                endpoint: url.path,
                message: error.localizedDescription
            )
        }
    }

    private func sendVoid(
        url: URL,
        method: String,
        requiresAuth: Bool
    ) async throws {
        let request = try buildRequest(
            url: url,
            method: method,
            bodyData: nil,
            requiresAuth: requiresAuth,
            attachTokenIfAvailable: false
        )
        _ = try await execute(request: request, isCredentialSubmission: false)
    }

    private func buildRequest(
        url: URL,
        method: String,
        bodyData: Data?,
        requiresAuth: Bool,
        attachTokenIfAvailable: Bool
    ) throws -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpShouldHandleCookies = false

        if let bodyData {
            request.httpBody = bodyData
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }

        if requiresAuth {
            guard let token = bearerToken, !token.isEmpty else {
                throw HumAPIError.missingSessionToken
            }
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        } else if attachTokenIfAvailable, let token = bearerToken, !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        return request
    }

    private func execute(
        request: URLRequest,
        isCredentialSubmission: Bool
    ) async throws -> Data {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await urlSession.data(for: request)
        } catch let urlError as URLError {
            throw HumAPIError.fromURLError(urlError)
        } catch {
            throw HumAPIError.transientNetwork(message: error.localizedDescription)
        }

        guard let httpResponse = response as? HTTPURLResponse else {
            throw HumAPIError.unexpectedResponse(
                statusCode: 0,
                message: "Received non-HTTP response from server."
            )
        }

        guard (200 ... 299).contains(httpResponse.statusCode) else {
            let apiError = HumAPIError.fromHTTPResponse(
                statusCode: httpResponse.statusCode,
                data: data,
                headers: httpResponse.allHeaderFields,
                isCredentialSubmission: isCredentialSubmission
            )
            let shouldRevokeActiveSession: Bool
            switch apiError {
            case .sessionRevoked:
                shouldRevokeActiveSession = true
            case .accountDisabled:
                shouldRevokeActiveSession = !isCredentialSubmission && bearerToken != nil
            default:
                shouldRevokeActiveSession = false
            }
            if shouldRevokeActiveSession {
                bearerToken = nil
                try? sessionStore?.clear()
                if let onSessionRevoked {
                    await onSessionRevoked()
                }
            }
            throw apiError
        }

        return data
    }
}
