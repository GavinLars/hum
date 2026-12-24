import Foundation

/// Narrow browsing, search, playlist, and settings API seam conformed to by `HumAPIClient`
/// and mockable in `HumKit` Swift unit tests.
public protocol HumBrowseAPIServicing: Sendable {
    func getHomeFeed(params: GetHomeFeedParams) async throws -> HomeFeedResponse
    func getEditorialCollection(
        id: EditorialCollectionId,
        params: GetEditorialCollectionParams
    ) async throws -> EditorialCollectionDetailResponse
    func universalSearch(params: UniversalSearchParams) async throws -> UniversalSearchResult

    func listTracks(params: ListTracksParams) async throws -> TrackPage
    func listAlbums(params: ListAlbumsParams) async throws -> AlbumPage
    func listArtists(params: ListArtistsParams) async throws -> ArtistPage
    func getArtistTopTracks(
        artist: String,
        limit: Int?,
        refresh: Bool?,
        hideLiveRecordings: Bool?,
        familyMode: Bool?
    ) async throws -> ArtistTopTracksResponse
    func getArtistMedia(name: String) async throws -> ArtistMedia

    func listPlaylists() async throws -> [Playlist]
    func getPlaylist(id: String) async throws -> PlaylistDetailResponse
    func createPlaylist(_ input: CreatePlaylistInput) async throws -> Playlist
    func updatePlaylist(id: String, patch: UpdatePlaylistInput) async throws -> Playlist
    func deletePlaylist(id: String) async throws
    func addPlaylistTracks(playlistId: String, trackIds: [String]) async throws -> AddPlaylistTracksResponse
    func removePlaylistTrack(playlistId: String, trackId: String) async throws -> Playlist

    func listSmartPlaylists() async throws -> [SmartPlaylist]
    func evaluateSmartPlaylistTracks(
        id: String,
        includeMissing: Bool?,
        hideLiveRecordings: Bool?,
        familyMode: Bool?
    ) async throws -> SmartPlaylistTracksResponse
    func evaluateVibe(
        _ vibe: Vibe,
        includeMissing: Bool?,
        hideLiveRecordings: Bool?,
        familyMode: Bool?
    ) async throws -> SmartPlaylistPreviewResponse

    func generateRadio(_ request: RadioRequest) async throws -> RadioResponse
    func computeFlowOrder(_ request: FlowOrderRequest) async throws -> FlowOrderResponse
    func setTrackPreference(trackId: String, preference: Preference) async throws -> Track

    func getSettings() async throws -> LibrarySettingsStatus
    func updateSettings(_ input: UpdateLibrarySettingsInput) async throws -> LibrarySettingsStatus
}

extension HumAPIClient: HumBrowseAPIServicing {}

public extension Array where Element == Track {
    /// Returns tracks sorted in canonical album `(discNumber, trackNumber)` order with
    /// deterministic title tie-breaking, matching the server's album track ordering.
    func sortedInCanonicalAlbumOrder() -> [Track] {
        sorted { lhs, rhs in
            let lhsDisc = lhs.metadata.discNumber ?? 1
            let rhsDisc = rhs.metadata.discNumber ?? 1
            if lhsDisc != rhsDisc {
                return lhsDisc < rhsDisc
            }
            let lhsTrack = lhs.metadata.trackNumber ?? Int.max
            let rhsTrack = rhs.metadata.trackNumber ?? Int.max
            if lhsTrack != rhsTrack {
                return lhsTrack < rhsTrack
            }
            let titleOrder = lhs.metadata.title.localizedCaseInsensitiveCompare(rhs.metadata.title)
            if titleOrder != .orderedSame {
                return titleOrder == .orderedAscending
            }
            return lhs.id < rhs.id
        }
    }
}
