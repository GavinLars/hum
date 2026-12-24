import Foundation
import Observation

/// Playback launch mode for `Playlist`s, `SmartPlaylist`s, `Vibe`s, and Albums.
public enum CollectionPlaybackMode: Equatable, Sendable {
    case inOrder
    case shuffle
    case flowOrder(FlowOrderMode = .smooth)
}

/// View model powering Tab 3 (Playlists & Vibes):
/// - Manual `Playlist`s (create, rename, delete, add/remove tracks)
/// - `SmartPlaylist`s (evaluate dynamic rules)
/// - `Vibe`s (curated mood/scenario presets with live track counts)
/// - 1-tap Play, Shuffle, and Smart Flow (`FlowOrder`) playback
@MainActor
@Observable
public final class PlaylistsViewModel {
    public private(set) var playlists: [Playlist] = []
    public private(set) var smartPlaylists: [SmartPlaylist] = []
    public private(set) var vibes: [HomeVibeCard] = []
    public private(set) var isLoading = false
    public private(set) var isApplyingFlowOrder = false
    public private(set) var activeQuickPlayId: String?
    public private(set) var errorMessage: String?

    private let api: HumBrowseAPIServicing
    private let audioEngine: HumAudioEngine
    private var loadGeneration: UInt64 = 0

    public init(api: HumBrowseAPIServicing, audioEngine: HumAudioEngine) {
        self.api = api
        self.audioEngine = audioEngine
    }

    public func loadAll(familyMode: Bool? = nil, hideLiveRecordings: Bool? = nil) async {
        loadGeneration &+= 1
        let generation = loadGeneration
        isLoading = true
        errorMessage = nil

        defer {
            if loadGeneration == generation {
                isLoading = false
            }
        }

        do {
            async let playlistsTask = api.listPlaylists()
            async let smartPlaylistsTask = api.listSmartPlaylists()
            async let homeTask = api.getHomeFeed(
                params: GetHomeFeedParams(
                    limit: 1,
                    hideLiveRecordings: hideLiveRecordings,
                    familyMode: familyMode
                )
            )
            let (loadedPlaylists, loadedSmartPlaylists, homeFeed) = try await (
                playlistsTask,
                smartPlaylistsTask,
                homeTask
            )
            guard loadGeneration == generation else {
                return
            }
            playlists = loadedPlaylists
            smartPlaylists = loadedSmartPlaylists
            vibes = homeFeed.vibes
        } catch let apiError as HumAPIError {
            guard loadGeneration == generation else { return }
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            guard loadGeneration == generation else { return }
            errorMessage = error.localizedDescription
        }
    }

    // MARK: - Manual Playlist CRUD

    @discardableResult
    public func createPlaylist(
        name: String,
        description: String? = nil,
        coverPreset: PlaylistCoverPreset? = nil,
        trackIds: [String]? = nil
    ) async throws -> Playlist {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let created = try await api.createPlaylist(
            CreatePlaylistInput(
                name: trimmed,
                description: description,
                coverStyle: coverPreset != nil ? .gradient : .mosaic,
                coverPreset: coverPreset,
                trackIds: trackIds
            )
        )
        playlists.insert(created, at: 0)
        return created
    }

    @discardableResult
    public func renamePlaylist(id: String, newName: String) async throws -> Playlist {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        let updated = try await api.updatePlaylist(
            id: id,
            patch: UpdatePlaylistInput(name: trimmed)
        )
        upsertPlaylist(updated)
        return updated
    }

    public func deletePlaylist(id: String) async throws {
        try await api.deletePlaylist(id: id)
        playlists.removeAll { $0.id == id }
    }

    @discardableResult
    public func addTracks(playlistId: String, trackIds: [String]) async throws -> AddPlaylistTracksResponse {
        let response = try await api.addPlaylistTracks(playlistId: playlistId, trackIds: trackIds)
        upsertPlaylist(response.playlist)
        return response
    }

    @discardableResult
    public func removeTrack(playlistId: String, trackId: String) async throws -> Playlist {
        let updated = try await api.removePlaylistTrack(playlistId: playlistId, trackId: trackId)
        upsertPlaylist(updated)
        return updated
    }

    // MARK: - Detail Track Loaders

    public func loadPlaylistDetail(id: String) async throws -> PlaylistDetailResponse {
        let detail = try await api.getPlaylist(id: id)
        upsertPlaylist(detail.playlist)
        let safeItems = AudioStreamResolver.filterPlayableTracks(
            detail.items,
            familyMode: audioEngine.familyMode
        )
        return PlaylistDetailResponse(
            playlist: detail.playlist,
            items: safeItems,
            totalCount: safeItems.count
        )
    }

    public func loadSmartPlaylistTracks(
        id: String,
        hideLiveRecordings: Bool? = nil
    ) async throws -> SmartPlaylistTracksResponse {
        let response = try await api.evaluateSmartPlaylistTracks(
            id: id,
            includeMissing: false,
            hideLiveRecordings: hideLiveRecordings,
            familyMode: audioEngine.familyMode
        )
        let safeItems = AudioStreamResolver.filterPlayableTracks(
            response.items,
            familyMode: audioEngine.familyMode
        )
        return SmartPlaylistTracksResponse(
            smartPlaylist: response.smartPlaylist,
            items: safeItems,
            totalCount: safeItems.count
        )
    }

    public func loadVibeTracks(
        _ vibe: Vibe,
        hideLiveRecordings: Bool? = nil
    ) async throws -> [Track] {
        let response = try await api.evaluateVibe(
            vibe,
            includeMissing: false,
            hideLiveRecordings: hideLiveRecordings,
            familyMode: audioEngine.familyMode
        )
        return AudioStreamResolver.filterPlayableTracks(
            response.items,
            familyMode: audioEngine.familyMode
        )
    }

    // MARK: - 1-Tap Play, Shuffle & Smart Flow (FlowOrder)

    /// Loads and starts a manual `Playlist` in 1 tap (standard, Shuffle, or Smart Flow `FlowOrder`).
    public func quickPlay(
        playlist: Playlist,
        mode: CollectionPlaybackMode
    ) async {
        let token = "playlist:\(playlist.id)"
        activeQuickPlayId = token
        errorMessage = nil
        defer {
            if activeQuickPlayId == token {
                activeQuickPlayId = nil
            }
        }

        do {
            let detail = try await loadPlaylistDetail(id: playlist.id)
            await playCollection(
                tracks: detail.items,
                mode: mode,
                contextSource: PlaybackContextSource(kind: .playlist, label: detail.playlist.name)
            )
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Loads and starts a `SmartPlaylist` in 1 tap (standard, Shuffle, or Smart Flow `FlowOrder`).
    public func quickPlay(
        smartPlaylist: SmartPlaylist,
        mode: CollectionPlaybackMode,
        hideLiveRecordings: Bool? = nil
    ) async {
        let token = "smart:\(smartPlaylist.id)"
        activeQuickPlayId = token
        errorMessage = nil
        defer {
            if activeQuickPlayId == token {
                activeQuickPlayId = nil
            }
        }

        do {
            let response = try await loadSmartPlaylistTracks(
                id: smartPlaylist.id,
                hideLiveRecordings: hideLiveRecordings
            )
            await playCollection(
                tracks: response.items,
                mode: mode,
                contextSource: PlaybackContextSource(kind: .smartPlaylist, label: smartPlaylist.name)
            )
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Evaluates and starts a curated `Vibe` in 1 tap (standard, Shuffle, or Smart Flow `FlowOrder`).
    public func quickPlay(
        vibe: Vibe,
        mode: CollectionPlaybackMode,
        hideLiveRecordings: Bool? = nil
    ) async {
        let token = "vibe:\(vibe.id.rawValue)"
        activeQuickPlayId = token
        errorMessage = nil
        defer {
            if activeQuickPlayId == token {
                activeQuickPlayId = nil
            }
        }

        do {
            let tracks = try await loadVibeTracks(vibe, hideLiveRecordings: hideLiveRecordings)
            await playCollection(
                tracks: tracks,
                mode: mode,
                contextSource: PlaybackContextSource(kind: .vibe, label: vibe.label)
            )
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    public func playCollection(
        tracks: [Track],
        mode: CollectionPlaybackMode,
        contextSource: PlaybackContextSource
    ) async {
        errorMessage = nil
        let playable = AudioStreamResolver.filterPlayableTracks(tracks, familyMode: audioEngine.familyMode)
        guard let first = playable.first else {
            errorMessage = audioEngine.familyMode
                ? "No Family Mode playable tracks are available here."
                : "No tracks available to play."
            return
        }

        switch mode {
        case .inOrder:
            audioEngine.play(track: first, in: playable, contextSource: contextSource, shuffle: false)

        case .shuffle:
            audioEngine.playShuffled(tracks: playable, contextSource: contextSource)

        case let .flowOrder(flowMode):
            guard playable.count > 1 else {
                audioEngine.play(track: first, in: playable, contextSource: contextSource, shuffle: false)
                return
            }

            isApplyingFlowOrder = true
            defer { isApplyingFlowOrder = false }

            do {
                let response = try await api.computeFlowOrder(
                    FlowOrderRequest(
                        trackIds: playable.map(\.id),
                        anchorTrackId: first.id,
                        mode: flowMode
                    )
                )
                let byId = Dictionary(uniqueKeysWithValues: playable.map { ($0.id, $0) })
                let ordered = response.trackIds.compactMap { byId[$0] }
                let finalTracks = ordered.isEmpty ? playable : ordered
                if let start = finalTracks.first {
                    audioEngine.play(
                        track: start,
                        in: finalTracks,
                        contextSource: contextSource,
                        shuffle: false
                    )
                }
            } catch {
                // Graceful fallback to standard order if FlowOrder request fails.
                audioEngine.play(track: first, in: playable, contextSource: contextSource, shuffle: false)
            }
        }
    }

    // MARK: - Private Helpers

    private func upsertPlaylist(_ updated: Playlist) {
        if let index = playlists.firstIndex(where: { $0.id == updated.id }) {
            playlists[index] = updated
        } else {
            playlists.insert(updated, at: 0)
        }
    }
}
