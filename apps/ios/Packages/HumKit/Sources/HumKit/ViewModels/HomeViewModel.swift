import Foundation
import Observation

/// View model powering Tab 1 (Home & `hum` DJ):
/// - Fetches personalized shelves (`recentlyPlayed`, `vibes`, `recentlyAdded`, `rediscover`, `unheardGems`)
///   from `GET /api/home`.
/// - Coordinates 1-tap "Start `hum` DJ" and "Switch Vibe / Next Set" pivoting with `HumAudioEngine`.
/// - Reactively filters displayed tracks when `FamilyMode` toggles on.
@MainActor
@Observable
public final class HomeViewModel {
    public private(set) var feed: HomeFeedResponse?
    public private(set) var isLoading = false
    public private(set) var isStartingVibeId: VibeId?
    public private(set) var errorMessage: String?
    public private(set) var djErrorMessage: String?

    private let api: HumBrowseAPIServicing
    private let audioEngine: HumAudioEngine
    private var loadGeneration: UInt64 = 0

    public init(api: HumBrowseAPIServicing, audioEngine: HumAudioEngine) {
        self.api = api
        self.audioEngine = audioEngine
    }

    public var isDjActive: Bool {
        audioEngine.dj.isActive
    }

    public var currentDjSet: DjSet? {
        audioEngine.dj.currentSet
    }

    public var isStartingDj: Bool {
        audioEngine.dj.isStarting
    }

    public var isPivotingDj: Bool {
        audioEngine.dj.isPivoting
    }

    public func load(familyMode: Bool? = nil, hideLiveRecordings: Bool? = nil) async {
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
            let response = try await api.getHomeFeed(
                params: GetHomeFeedParams(
                    limit: 12,
                    hideLiveRecordings: hideLiveRecordings,
                    familyMode: familyMode
                )
            )
            guard loadGeneration == generation else {
                return
            }
            feed = applyFamilyMode(audioEngine.familyMode, to: response)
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

    /// Starts `hum` DJ in 1 tap.
    public func startDj() async {
        djErrorMessage = nil
        do {
            try await audioEngine.startDj()
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                djErrorMessage = apiError.localizedDescription
            }
        } catch {
            djErrorMessage = error.localizedDescription
        }
    }

    /// Pivots the active `DjSession` to a fresh chapter ("Switch Vibe / Next Set").
    public func pivotDjSet() async {
        djErrorMessage = nil
        do {
            try await audioEngine.pivotDjSet()
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                djErrorMessage = apiError.localizedDescription
            }
        } catch {
            djErrorMessage = error.localizedDescription
        }
    }

    /// Evaluates a Quick `Vibe` card and immediately starts playback.
    public func playVibe(_ vibe: Vibe, hideLiveRecordings: Bool? = nil) async {
        isStartingVibeId = vibe.id
        errorMessage = nil
        defer {
            if isStartingVibeId == vibe.id {
                isStartingVibeId = nil
            }
        }

        do {
            let response = try await api.evaluateVibe(
                vibe,
                includeMissing: false,
                hideLiveRecordings: hideLiveRecordings,
                familyMode: audioEngine.familyMode
            )
            let playable = AudioStreamResolver.filterPlayableTracks(
                response.items,
                familyMode: audioEngine.familyMode
            )
            guard let first = playable.first else {
                errorMessage = "No playable tracks found for \(vibe.label)."
                return
            }
            audioEngine.play(
                track: first,
                in: playable,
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

    /// Immediately prunes un-cleaned explicit tracks from cached Home shelves when `FamilyMode` turns on.
    public func applyFamilyModeFilter(_ enabled: Bool) {
        guard let currentFeed = feed else { return }
        feed = applyFamilyMode(enabled, to: currentFeed)
    }

    /// Updates a track's `Preference` across cached Home shelves.
    public func updateCachedTrack(_ updated: Track) {
        guard let currentFeed = feed else { return }
        let recentlyPlayed: [HomeRecentlyPlayedItem] = currentFeed.recentlyPlayed.map { item in
            switch item {
            case let .track(track, lastPlayedAt) where track.id == updated.id:
                return .track(track: updated, lastPlayedAt: lastPlayedAt)
            default:
                return item
            }
        }
        let rediscover = currentFeed.rediscover.map { $0.id == updated.id ? updated : $0 }
        let unheardGems = currentFeed.unheardGems.map { $0.id == updated.id ? updated : $0 }
        let editorialCollections = currentFeed.editorialCollections.map { collection in
            EditorialCollection(
                id: collection.id,
                title: collection.title,
                subtitle: collection.subtitle,
                paletteKey: collection.paletteKey,
                artistNames: collection.artistNames,
                trackCount: collection.trackCount,
                previewTracks: collection.previewTracks.map { $0.id == updated.id ? updated : $0 }
            )
        }
        feed = HomeFeedResponse(
            recentlyPlayed: recentlyPlayed,
            rediscover: rediscover,
            recentlyAdded: currentFeed.recentlyAdded,
            unheardGems: unheardGems,
            vibes: currentFeed.vibes,
            editorialCollections: editorialCollections,
            hideLiveRecordings: currentFeed.hideLiveRecordings,
            familyMode: currentFeed.familyMode,
            generatedAt: currentFeed.generatedAt
        )
    }

    // MARK: - Private Helpers

    private func applyFamilyMode(_ enabled: Bool, to response: HomeFeedResponse) -> HomeFeedResponse {
        guard enabled else {
            return response
        }
        let filteredRecentlyPlayed = response.recentlyPlayed.filter { item in
            switch item {
            case let .track(track, _):
                return !track.isHiddenInFamilyMode(true)
            case .album, .playlist:
                return true
            }
        }
        let filteredCollections = response.editorialCollections.map { collection in
            let filteredPreview = AudioStreamResolver.filterPlayableTracks(
                collection.previewTracks,
                familyMode: true
            )
            let droppedCount = max(0, collection.previewTracks.count - filteredPreview.count)
            return EditorialCollection(
                id: collection.id,
                title: collection.title,
                subtitle: collection.subtitle,
                paletteKey: collection.paletteKey,
                artistNames: collection.artistNames,
                trackCount: max(filteredPreview.count, collection.trackCount - droppedCount),
                previewTracks: filteredPreview
            )
        }
        return HomeFeedResponse(
            recentlyPlayed: filteredRecentlyPlayed,
            rediscover: AudioStreamResolver.filterPlayableTracks(response.rediscover, familyMode: true),
            recentlyAdded: response.recentlyAdded,
            unheardGems: AudioStreamResolver.filterPlayableTracks(response.unheardGems, familyMode: true),
            vibes: response.vibes,
            editorialCollections: filteredCollections,
            hideLiveRecordings: response.hideLiveRecordings,
            familyMode: true,
            generatedAt: response.generatedAt
        )
    }
}
