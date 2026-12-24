import Foundation
import Observation

/// Aggregated Artist detail data for `ArtistDetailView`.
public struct ArtistDetailData: Equatable, Sendable {
    public let artist: String
    public let topTracks: [ArtistTopTrackItem]
    public let albums: [AlbumSummary]
    public let appearsOn: [AlbumSummary]
    public let tracks: [Track]
    public let media: ArtistMedia?

    public init(
        artist: String,
        topTracks: [ArtistTopTrackItem],
        albums: [AlbumSummary],
        appearsOn: [AlbumSummary],
        tracks: [Track],
        media: ArtistMedia? = nil
    ) {
        self.artist = artist
        self.topTracks = topTracks
        self.albums = albums
        self.appearsOn = appearsOn
        self.tracks = tracks
        self.media = media
    }
}

/// View model powering Tab 2 (Library & Universal Search):
/// - Debounced Universal Search (`GET /api/search`) returning Tracks, Artists, Albums, Playlists, SmartPlaylists, and Vibes.
/// - Cursor-paginated All Tracks, Liked Tracks, Artists, and Albums (`LazyVStack` infinite scroll — never loading all tracks at once).
/// - Canonical `(discNumber, trackNumber)` Album track loading and Artist Top Tracks + discography loading.
/// - Reactive `FamilyMode` filtering and `Preference` updates across all cached lists.
@MainActor
@Observable
public final class LibraryViewModel {
    public static let defaultPageSize = 50
    public static let defaultSearchDebounceNanoseconds: UInt64 = 250_000_000

    // MARK: - Universal Search State
    public var searchQuery = ""
    public private(set) var searchResult: UniversalSearchResult?
    public private(set) var isSearching = false
    public private(set) var searchError: String?

    // MARK: - Cursor-Paginated All Tracks State
    public private(set) var tracks: [Track] = []
    public private(set) var tracksTotalCount = 0
    public private(set) var tracksNextCursor: String?
    public private(set) var isLoadingTracks = false
    public private(set) var isLoadingMoreTracks = false
    public private(set) var tracksError: String?
    public var tracksSortBy: TrackListSortField = .addedAt
    public var tracksSortDirection: SortDirection = .desc

    // MARK: - Cursor-Paginated Liked Tracks State
    public private(set) var likedTracks: [Track] = []
    public private(set) var likedTotalCount = 0
    public private(set) var likedNextCursor: String?
    public private(set) var isLoadingLiked = false
    public private(set) var isLoadingMoreLiked = false
    public private(set) var likedError: String?

    // MARK: - Cursor-Paginated Artists State
    public private(set) var artists: [ArtistSummary] = []
    public private(set) var artistsTotalCount = 0
    public private(set) var artistsNextCursor: String?
    public private(set) var isLoadingArtists = false
    public private(set) var isLoadingMoreArtists = false
    public private(set) var artistsError: String?

    // MARK: - Cursor-Paginated Albums State
    public private(set) var albums: [AlbumSummary] = []
    public private(set) var albumsTotalCount = 0
    public private(set) var albumsNextCursor: String?
    public private(set) var isLoadingAlbums = false
    public private(set) var isLoadingMoreAlbums = false
    public private(set) var albumsError: String?

    // MARK: - Listening Filter State
    public private(set) var familyMode: Bool
    public private(set) var hideLiveRecordings: Bool = false

    /// Optional offline fallback invoked when `setTrackPreference` encounters an offline/transient
    /// network error, allowing durable queueing in `OfflineMutationOutbox` with optimistic UI update.
    public var onOfflinePreferenceFallback: (@MainActor (_ track: Track, _ preference: Preference) async -> Track)?

    private let api: HumBrowseAPIServicing
    private let audioEngine: HumAudioEngine
    private let pageSize: Int
    private let debounceNanoseconds: UInt64

    private let searchTaskBox = CancellableTaskBox()
    private var searchGeneration: UInt64 = 0
    private var tracksGeneration: UInt64 = 0
    private var likedGeneration: UInt64 = 0
    private var artistsGeneration: UInt64 = 0
    private var albumsGeneration: UInt64 = 0

    public init(
        api: HumBrowseAPIServicing,
        audioEngine: HumAudioEngine,
        pageSize: Int = LibraryViewModel.defaultPageSize,
        debounceNanoseconds: UInt64 = LibraryViewModel.defaultSearchDebounceNanoseconds
    ) {
        self.api = api
        self.audioEngine = audioEngine
        self.pageSize = max(1, pageSize)
        self.debounceNanoseconds = debounceNanoseconds
        self.familyMode = audioEngine.familyMode
    }

    public var isSearchActive: Bool {
        !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // MARK: - Universal Search (Debounced)

    /// Updates `searchQuery` and schedules a debounced `GET /api/search` call.
    /// Clearing the query immediately cancels any in-flight search and clears results.
    public func updateSearchQuery(_ newValue: String) {
        searchQuery = newValue
        let trimmed = newValue.trimmingCharacters(in: .whitespacesAndNewlines)

        searchGeneration &+= 1
        let generation = searchGeneration
        searchTaskBox.cancel()
        searchError = nil

        guard !trimmed.isEmpty else {
            isSearching = false
            searchResult = nil
            return
        }

        isSearching = true
        let debounce = debounceNanoseconds
        let task = Task { [weak self] in
            if debounce > 0 {
                try? await Task.sleep(nanoseconds: debounce)
            }
            guard !Task.isCancelled, let self else {
                return
            }
            await self.performSearch(query: trimmed, generation: generation)
        }
        searchTaskBox.replace(with: task)
    }

    /// Executes search immediately (e.g. on keyboard Submit) without waiting for the debounce window.
    public func submitSearchNow() async {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        searchGeneration &+= 1
        let generation = searchGeneration
        searchTaskBox.cancel()
        searchError = nil

        guard !trimmed.isEmpty else {
            isSearching = false
            searchResult = nil
            return
        }

        isSearching = true
        await performSearch(query: trimmed, generation: generation)
    }

    private func performSearch(query: String, generation: UInt64) async {
        do {
            let result = try await api.universalSearch(
                params: UniversalSearchParams(
                    q: query,
                    limit: 12,
                    includeMissing: false,
                    hideLiveRecordings: hideLiveRecordings,
                    familyMode: familyMode
                )
            )
            guard !Task.isCancelled, searchGeneration == generation else {
                return
            }
            searchResult = filterSearchResultForFamilyMode(result, familyMode: familyMode)
            isSearching = false
        } catch let apiError as HumAPIError {
            guard searchGeneration == generation else { return }
            isSearching = false
            if !apiError.requiresReauthentication {
                searchError = apiError.localizedDescription
            }
        } catch {
            guard searchGeneration == generation else { return }
            isSearching = false
            searchError = error.localizedDescription
        }
    }

    // MARK: - All Tracks (Cursor Pagination)

    public func setTracksSort(sortBy: TrackListSortField, direction: SortDirection) async {
        tracksSortBy = sortBy
        tracksSortDirection = direction
        await loadTracks(reset: true)
    }

    public func loadTracks(reset: Bool = false) async {
        if reset {
            tracksGeneration &+= 1
            tracksNextCursor = nil
            isLoadingMoreTracks = false
        } else if isLoadingTracks || isLoadingMoreTracks {
            return
        }

        let generation = tracksGeneration
        let cursor = reset ? nil : tracksNextCursor
        if !reset && !tracks.isEmpty && cursor == nil {
            return
        }

        if reset || tracks.isEmpty {
            isLoadingTracks = true
        } else {
            isLoadingMoreTracks = true
        }
        tracksError = nil

        defer {
            if tracksGeneration == generation {
                isLoadingTracks = false
                isLoadingMoreTracks = false
            }
        }

        do {
            let page = try await api.listTracks(
                params: ListTracksParams(
                    limit: pageSize,
                    cursor: cursor,
                    sortBy: tracksSortBy,
                    sortDirection: tracksSortDirection,
                    includeMissing: false,
                    hideLiveRecordings: hideLiveRecordings,
                    familyMode: familyMode
                )
            )
            guard tracksGeneration == generation else {
                return
            }
            let safeItems = AudioStreamResolver.filterPlayableTracks(page.items, familyMode: familyMode)
            if reset || cursor == nil {
                tracks = safeItems
            } else {
                appendUniqueTracks(safeItems, into: &tracks)
            }
            tracksTotalCount = page.totalCount
            tracksNextCursor = page.nextCursor
        } catch let apiError as HumAPIError {
            guard tracksGeneration == generation else { return }
            if !apiError.requiresReauthentication {
                tracksError = apiError.localizedDescription
            }
        } catch {
            guard tracksGeneration == generation else { return }
            tracksError = error.localizedDescription
        }
    }

    /// Triggers fetching the next cursor page when the user scrolls near the end of `tracks`.
    public func loadNextTracksPageIfNeeded(currentTrackId: String) async {
        guard tracksNextCursor != nil, !isLoadingTracks, !isLoadingMoreTracks else {
            return
        }
        let threshold = min(8, max(1, pageSize / 2))
        guard let index = tracks.firstIndex(where: { $0.id == currentTrackId }),
              index >= max(0, tracks.count - threshold)
        else {
            return
        }
        await loadTracks(reset: false)
    }

    // MARK: - Liked Tracks (Cursor Pagination)

    public func loadLikedTracks(reset: Bool = false) async {
        if reset {
            likedGeneration &+= 1
            likedNextCursor = nil
            isLoadingMoreLiked = false
        } else if isLoadingLiked || isLoadingMoreLiked {
            return
        }

        let generation = likedGeneration
        let cursor = reset ? nil : likedNextCursor
        if !reset && !likedTracks.isEmpty && cursor == nil {
            return
        }

        if reset || likedTracks.isEmpty {
            isLoadingLiked = true
        } else {
            isLoadingMoreLiked = true
        }
        likedError = nil

        defer {
            if likedGeneration == generation {
                isLoadingLiked = false
                isLoadingMoreLiked = false
            }
        }

        do {
            let page = try await api.listTracks(
                params: ListTracksParams(
                    limit: pageSize,
                    cursor: cursor,
                    sortBy: .addedAt,
                    sortDirection: .desc,
                    preference: .liked,
                    includeMissing: false,
                    hideLiveRecordings: hideLiveRecordings,
                    familyMode: familyMode
                )
            )
            guard likedGeneration == generation else {
                return
            }
            let safeItems = AudioStreamResolver.filterPlayableTracks(page.items, familyMode: familyMode)
            if reset || cursor == nil {
                likedTracks = safeItems
            } else {
                appendUniqueTracks(safeItems, into: &likedTracks)
            }
            likedTotalCount = page.totalCount
            likedNextCursor = page.nextCursor
        } catch let apiError as HumAPIError {
            guard likedGeneration == generation else { return }
            if !apiError.requiresReauthentication {
                likedError = apiError.localizedDescription
            }
        } catch {
            guard likedGeneration == generation else { return }
            likedError = error.localizedDescription
        }
    }

    public func loadNextLikedPageIfNeeded(currentTrackId: String) async {
        guard likedNextCursor != nil, !isLoadingLiked, !isLoadingMoreLiked else {
            return
        }
        guard let index = likedTracks.firstIndex(where: { $0.id == currentTrackId }),
              index >= max(0, likedTracks.count - 8)
        else {
            return
        }
        await loadLikedTracks(reset: false)
    }

    // MARK: - Artists (Cursor Pagination)

    public func loadArtists(reset: Bool = false) async {
        if reset {
            artistsGeneration &+= 1
            artistsNextCursor = nil
            isLoadingMoreArtists = false
        } else if isLoadingArtists || isLoadingMoreArtists {
            return
        }

        let generation = artistsGeneration
        let cursor = reset ? nil : artistsNextCursor
        if !reset && !artists.isEmpty && cursor == nil {
            return
        }

        if reset || artists.isEmpty {
            isLoadingArtists = true
        } else {
            isLoadingMoreArtists = true
        }
        artistsError = nil

        defer {
            if artistsGeneration == generation {
                isLoadingArtists = false
                isLoadingMoreArtists = false
            }
        }

        do {
            let page = try await api.listArtists(
                params: ListArtistsParams(
                    sortBy: .artist,
                    sortDirection: .asc,
                    limit: pageSize,
                    cursor: cursor,
                    includeMissing: false,
                    hideLiveRecordings: hideLiveRecordings,
                    familyMode: familyMode
                )
            )
            guard artistsGeneration == generation else {
                return
            }
            if reset || cursor == nil {
                artists = page.items
            } else {
                let existing = Set(artists.map(\.artist))
                for item in page.items where !existing.contains(item.artist) {
                    artists.append(item)
                }
            }
            artistsTotalCount = page.totalCount
            artistsNextCursor = page.nextCursor
        } catch let apiError as HumAPIError {
            guard artistsGeneration == generation else { return }
            if !apiError.requiresReauthentication {
                artistsError = apiError.localizedDescription
            }
        } catch {
            guard artistsGeneration == generation else { return }
            artistsError = error.localizedDescription
        }
    }

    public func loadNextArtistsPageIfNeeded(currentArtist: String) async {
        guard artistsNextCursor != nil, !isLoadingArtists, !isLoadingMoreArtists else {
            return
        }
        guard let index = artists.firstIndex(where: { $0.artist == currentArtist }),
              index >= max(0, artists.count - 8)
        else {
            return
        }
        await loadArtists(reset: false)
    }

    // MARK: - Albums (Cursor Pagination)

    public func loadAlbums(reset: Bool = false) async {
        if reset {
            albumsGeneration &+= 1
            albumsNextCursor = nil
            isLoadingMoreAlbums = false
        } else if isLoadingAlbums || isLoadingMoreAlbums {
            return
        }

        let generation = albumsGeneration
        let cursor = reset ? nil : albumsNextCursor
        if !reset && !albums.isEmpty && cursor == nil {
            return
        }

        if reset || albums.isEmpty {
            isLoadingAlbums = true
        } else {
            isLoadingMoreAlbums = true
        }
        albumsError = nil

        defer {
            if albumsGeneration == generation {
                isLoadingAlbums = false
                isLoadingMoreAlbums = false
            }
        }

        do {
            let page = try await api.listAlbums(
                params: ListAlbumsParams(
                    sortBy: .album,
                    sortDirection: .asc,
                    limit: pageSize,
                    cursor: cursor,
                    includeMissing: false,
                    hideLiveRecordings: hideLiveRecordings,
                    familyMode: familyMode
                )
            )
            guard albumsGeneration == generation else {
                return
            }
            if reset || cursor == nil {
                albums = page.items
            } else {
                let existing = Set(albums.map { "\($0.album)|\($0.artist ?? "")" })
                for item in page.items where !existing.contains("\(item.album)|\(item.artist ?? "")") {
                    albums.append(item)
                }
            }
            albumsTotalCount = page.totalCount
            albumsNextCursor = page.nextCursor
        } catch let apiError as HumAPIError {
            guard albumsGeneration == generation else { return }
            if !apiError.requiresReauthentication {
                albumsError = apiError.localizedDescription
            }
        } catch {
            guard albumsGeneration == generation else { return }
            albumsError = error.localizedDescription
        }
    }

    public func loadNextAlbumsPageIfNeeded(currentAlbum: AlbumSummary) async {
        guard albumsNextCursor != nil, !isLoadingAlbums, !isLoadingMoreAlbums else {
            return
        }
        guard let index = albums.firstIndex(of: currentAlbum),
              index >= max(0, albums.count - 8)
        else {
            return
        }
        await loadAlbums(reset: false)
    }

    // MARK: - Detail Loaders (Artist & Album)

    /// Loads an Artist's Top Tracks (`GET /api/artists/top-tracks`), `ArtistMedia`
    /// (`GET /api/artists/:name/media`), Albums, and Tracks in parallel.
    public func loadArtistDetail(artist: String) async throws -> ArtistDetailData {
        async let topTracksTask = api.getArtistTopTracks(
            artist: artist,
            limit: 20,
            refresh: false,
            hideLiveRecordings: hideLiveRecordings,
            familyMode: familyMode
        )
        async let mediaTask = api.getArtistMedia(name: artist)
        async let albumsTask = api.listAlbums(
            params: ListAlbumsParams(
                artist: artist,
                sortBy: .year,
                sortDirection: .desc,
                limit: 100,
                includeMissing: false,
                hideLiveRecordings: hideLiveRecordings,
                familyMode: familyMode
            )
        )
        async let tracksTask = api.listTracks(
            params: ListTracksParams(
                limit: 200,
                sortBy: .playCount,
                sortDirection: .desc,
                artist: artist,
                includeMissing: false,
                hideLiveRecordings: hideLiveRecordings,
                familyMode: familyMode
            )
        )

        let topTracksResponse = try? await topTracksTask
        let artistMedia = try? await mediaTask
        let albumsPage = try await albumsTask
        let tracksPage = try await tracksTask

        let safeTopTracks = (topTracksResponse?.items ?? []).filter {
            !$0.track.isHiddenInFamilyMode(familyMode)
        }
        let safeTracks = AudioStreamResolver.filterPlayableTracks(
            tracksPage.items,
            familyMode: familyMode
        )

        return ArtistDetailData(
            artist: artist,
            topTracks: safeTopTracks,
            albums: albumsPage.items,
            appearsOn: topTracksResponse?.appearsOn ?? [],
            tracks: safeTracks,
            media: artistMedia
        )
    }

    /// Loads an Album's tracks in canonical `(discNumber, trackNumber)` order.
    public func loadAlbumTracks(album: String, artist: String? = nil) async throws -> [Track] {
        let page = try await api.listTracks(
            params: ListTracksParams(
                limit: 200,
                sortBy: .trackNumber,
                sortDirection: .asc,
                artist: artist,
                album: album,
                includeMissing: false,
                hideLiveRecordings: hideLiveRecordings,
                familyMode: familyMode
            )
        )
        let safeTracks = AudioStreamResolver.filterPlayableTracks(page.items, familyMode: familyMode)
        return safeTracks.sortedInCanonicalAlbumOrder()
    }

    // MARK: - Actions (Preference, Radio & Reactive Settings Sync)

    @discardableResult
    public func setTrackPreference(track: Track, preference: Preference) async throws -> Track {
        do {
            let updated = try await api.setTrackPreference(trackId: track.id, preference: preference)
            audioEngine.updateTrack(updated)
            applyUpdatedTrack(updated)
            return updated
        } catch {
            if case .retryWithBackoff = OfflineSyncClassifier.classify(error),
               let fallback = onOfflinePreferenceFallback
            {
                let optimistic = await fallback(track, preference)
                audioEngine.updateTrack(optimistic)
                applyUpdatedTrack(optimistic)
                return optimistic
            }
            throw error
        }
    }

    public func applyExternalTrackUpdate(_ updated: Track) {
        applyUpdatedTrack(updated)
    }

    public func startRadio(seed: RadioSeed, label: String) async throws {
        let response = try await api.generateRadio(
            RadioRequest(seed: seed, limit: 25, mode: .balanced)
        )
        let playable = AudioStreamResolver.filterPlayableTracks(response.tracks, familyMode: familyMode)
        guard let first = playable.first else {
            return
        }
        audioEngine.play(
            track: first,
            in: playable,
            contextSource: PlaybackContextSource(kind: .radio, label: label)
        )
    }

    /// Reactively updates `FamilyMode` and `Hide Live Recordings` filters across all cached lists.
    /// Immediately prunes un-cleaned explicit tracks from memory when `FamilyMode` turns on.
    public func syncListeningFilters(familyMode: Bool, hideLiveRecordings: Bool) {
        self.familyMode = familyMode
        self.hideLiveRecordings = hideLiveRecordings

        if familyMode {
            let beforeTracksCount = tracks.count
            tracks = AudioStreamResolver.filterPlayableTracks(tracks, familyMode: true)
            let removedTracks = beforeTracksCount - tracks.count
            if removedTracks > 0 {
                tracksTotalCount = max(tracks.count, tracksTotalCount - removedTracks)
            }

            let beforeLikedCount = likedTracks.count
            likedTracks = AudioStreamResolver.filterPlayableTracks(likedTracks, familyMode: true)
            let removedLiked = beforeLikedCount - likedTracks.count
            if removedLiked > 0 {
                likedTotalCount = max(likedTracks.count, likedTotalCount - removedLiked)
            }

            if let currentSearch = searchResult {
                searchResult = filterSearchResultForFamilyMode(currentSearch, familyMode: true)
            }
        }
    }

    /// Reloads currently populated browse shelves and active search after a settings change.
    public func refreshLoadedSections() async {
        if !tracks.isEmpty {
            await loadTracks(reset: true)
        }
        if !likedTracks.isEmpty {
            await loadLikedTracks(reset: true)
        }
        if !artists.isEmpty {
            await loadArtists(reset: true)
        }
        if !albums.isEmpty {
            await loadAlbums(reset: true)
        }
        if isSearchActive {
            await submitSearchNow()
        }
    }

    // MARK: - Private Helpers

    private func applyUpdatedTrack(_ updated: Track) {
        tracks = tracks.map { $0.id == updated.id ? updated : $0 }

        if updated.preference == .liked {
            if let existingIndex = likedTracks.firstIndex(where: { $0.id == updated.id }) {
                likedTracks[existingIndex] = updated
            } else if !updated.isHiddenInFamilyMode(familyMode) {
                likedTracks.insert(updated, at: 0)
                likedTotalCount += 1
            }
        } else if let existingIndex = likedTracks.firstIndex(where: { $0.id == updated.id }) {
            likedTracks.remove(at: existingIndex)
            likedTotalCount = max(likedTracks.count, likedTotalCount - 1)
        }

        if let currentSearch = searchResult {
            let updatedSearchTracks = currentSearch.tracks.map { $0.id == updated.id ? updated : $0 }
            let updatedTop: SearchTopResult?
            if case let .track(topTrack) = currentSearch.topResult, topTrack.id == updated.id {
                updatedTop = .track(updated)
            } else {
                updatedTop = currentSearch.topResult
            }
            searchResult = UniversalSearchResult(
                query: currentSearch.query,
                topResult: updatedTop,
                tracks: updatedSearchTracks,
                albums: currentSearch.albums,
                artists: currentSearch.artists,
                playlists: currentSearch.playlists,
                smartPlaylists: currentSearch.smartPlaylists,
                vibes: currentSearch.vibes
            )
        }
    }

    private func filterSearchResultForFamilyMode(
        _ result: UniversalSearchResult,
        familyMode: Bool
    ) -> UniversalSearchResult {
        guard familyMode else {
            return result
        }
        let safeTracks = AudioStreamResolver.filterPlayableTracks(result.tracks, familyMode: true)
        let safeTopResult: SearchTopResult?
        if case let .track(topTrack) = result.topResult, topTrack.isHiddenInFamilyMode(true) {
            safeTopResult = safeTracks.first.map { .track($0) }
        } else {
            safeTopResult = result.topResult
        }
        return UniversalSearchResult(
            query: result.query,
            topResult: safeTopResult,
            tracks: safeTracks,
            albums: result.albums,
            artists: result.artists,
            playlists: result.playlists,
            smartPlaylists: result.smartPlaylists,
            vibes: result.vibes
        )
    }

    private func appendUniqueTracks(_ incoming: [Track], into destination: inout [Track]) {
        var seen = Set(destination.map(\.id))
        for track in incoming where !seen.contains(track.id) {
            seen.insert(track.id)
            destination.append(track)
        }
    }
}
