import Foundation

/// The 4 driver-friendly root tabs displayed in CarPlay's `CPTabBarTemplate`.
public enum CarPlayTabId: String, CaseIterable, Equatable, Hashable, Sendable {
    case home
    case library
    case playlists
    case offline

    public var title: String {
        switch self {
        case .home:
            return "Home"
        case .library:
            return "Library"
        case .playlists:
            return "Playlists"
        case .offline:
            return "Offline"
        }
    }

    public var systemImageName: String {
        switch self {
        case .home:
            return "house.fill"
        case .library:
            return "music.note.list"
        case .playlists:
            return "rectangle.stack.fill"
        case .offline:
            return "arrow.down.circle.fill"
        }
    }
}

/// Platform-independent runtime cap values mirrored from `CPListTemplate.maximumItemCount`
/// and `CPListTemplate.maximumSectionCount`.
public struct CarPlayLimits: Equatable, Hashable, Sendable {
    public static let defaultMaximumItemCount = 24
    public static let defaultMaximumSectionCount = 4
    public static let maximumTemplateDepth = 5

    public let maximumItemCount: Int
    public let maximumSectionCount: Int

    public init(
        maximumItemCount: Int = CarPlayLimits.defaultMaximumItemCount,
        maximumSectionCount: Int = CarPlayLimits.defaultMaximumSectionCount
    ) {
        self.maximumItemCount = max(1, maximumItemCount)
        self.maximumSectionCount = max(1, maximumSectionCount)
    }
}

/// Snapshot of authentication state consumed by CarPlay root routing.
public enum CarPlayAuthSnapshot: Equatable, Sendable {
    case unauthenticated
    case authenticated(profileName: String)
    case offlineCached(profileName: String)

    public var isSignedIn: Bool {
        switch self {
        case .unauthenticated:
            return false
        case .authenticated, .offlineCached:
            return true
        }
    }
}

/// Root template presentation resolved for CarPlay on connect and whenever auth/connectivity changes.
public enum CarPlayRootPresentation: Equatable, Sendable {
    case unauthenticated(message: String, detail: String)
    case tabBar(tabs: [CarPlayTabId], selectedTab: CarPlayTabId, isOfflinePrioritized: Bool)
}

/// Visual accessory hint rendered on a `CPListItem`.
public enum CarPlayRowAccessory: Equatable, Hashable, Sendable {
    case none
    case disclosure
    case cloud
    case downloaded
}

/// Pure, testable description of a single row in a CarPlay `CPListTemplate`.
public struct CarPlayListItemModel<Action: Equatable & Sendable>: Equatable, Sendable {
    public let id: String
    public let title: String
    public let subtitle: String?
    public let artworkHash: String?
    public let systemImageName: String?
    public let isExplicit: Bool
    public let isPlaying: Bool
    public let accessory: CarPlayRowAccessory
    public let action: Action

    public init(
        id: String,
        title: String,
        subtitle: String? = nil,
        artworkHash: String? = nil,
        systemImageName: String? = nil,
        isExplicit: Bool = false,
        isPlaying: Bool = false,
        accessory: CarPlayRowAccessory = .none,
        action: Action
    ) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.artworkHash = artworkHash
        self.systemImageName = systemImageName
        self.isExplicit = isExplicit
        self.isPlaying = isPlaying
        self.accessory = accessory
        self.action = action
    }
}

/// Pure, testable description of a `CPListSection`.
public struct CarPlayListSectionModel<Action: Equatable & Sendable>: Equatable, Sendable {
    public let header: String?
    public let items: [CarPlayListItemModel<Action>]

    public init(header: String?, items: [CarPlayListItemModel<Action>]) {
        self.header = header
        self.items = items
    }
}

/// Clamped CarPlay list payload guaranteed to respect `CarPlayLimits.maximumItemCount`
/// and `CarPlayLimits.maximumSectionCount`.
public struct CarPlayListBuildResult<Action: Equatable & Sendable>: Equatable, Sendable {
    public let sections: [CarPlayListSectionModel<Action>]
    public let totalItemCount: Int
    public let wasClamped: Bool
    public let omittedItemCount: Int

    public init(
        sections: [CarPlayListSectionModel<Action>],
        totalItemCount: Int,
        wasClamped: Bool,
        omittedItemCount: Int
    ) {
        self.sections = sections
        self.totalItemCount = totalItemCount
        self.wasClamped = wasClamped
        self.omittedItemCount = omittedItemCount
    }
}

// MARK: - Tab & Drill-Down Actions

public enum CarPlayUnauthenticatedAction: Equatable, Sendable {
    case retrySessionCheck
}

public enum CarPlayHomeAction: Equatable, Sendable {
    case startDj
    case pivotDjSet
    case playRecentTrack(Track)
    case openRecentAlbum(AlbumSummary)
    case openRecentPlaylist(Playlist)
    case playVibe(Vibe)
    case openOfflineTab
    case retryConnection
    case none
}

public enum CarPlayLibraryAction: Equatable, Sendable {
    case openLikedTracks
    case shuffleLikedTracks
    case openArtists
    case openAlbums
    case openArtist(ArtistSummary)
    case openAlbum(AlbumSummary)
    case playAllTracks
    case shuffleAllTracks
    case playTrack(trackId: String)
    case openNextLocalPage(startOffset: Int)
    case openNextServerPage(cursor: String)
    case openOfflineTab
    case retryConnection
    case none
}

public enum CarPlayPlaylistsAction: Equatable, Sendable {
    case openPlaylist(Playlist)
    case openSmartPlaylist(SmartPlaylist)
    case openVibe(Vibe)
    case openAllPlaylists
    case openAllSmartPlaylists
    case openAllVibes
    case playCollectionInOrder
    case shuffleCollection
    case playTrack(trackId: String)
    case openNextLocalPage(startOffset: Int)
    case openOfflineTab
    case retryConnection
    case none
}

public enum CarPlayOfflineAction: Equatable, Sendable {
    case openBundle(bundleId: String)
    case playBundleInOrder(bundleId: String)
    case shuffleBundle(bundleId: String)
    case playOfflineTrack(bundleId: String, trackId: String)
    case openNextLocalPage(startOffset: Int)
    case none
}

public enum CarPlayUpNextAction: Equatable, Sendable {
    case jumpToQueueIndex(Int)
    case none
}

// MARK: - CarPlay Now Playing State

/// Driver-safe custom buttons displayed on `CPNowPlayingTemplate.shared`.
public enum CarPlayNowPlayingButtonKind: Equatable, Hashable, Sendable {
    case like(isSelected: Bool)
    case dislike(isSelected: Bool)
    case switchDjSet(isPivoting: Bool)

    public var systemImageName: String {
        switch self {
        case let .like(isSelected):
            return isSelected ? "heart.fill" : "heart"
        case let .dislike(isSelected):
            return isSelected ? "hand.thumbsdown.fill" : "hand.thumbsdown"
        case .switchDjSet:
            return "arrow.triangle.2.circlepath"
        }
    }

    public var accessibilityLabel: String {
        switch self {
        case let .like(isSelected):
            return isSelected ? "Remove Like" : "Like Track"
        case let .dislike(isSelected):
            return isSelected ? "Remove Dislike" : "Dislike Track"
        case let .switchDjSet(isPivoting):
            return isPivoting ? "Switching hum DJ Set" : "Switch hum DJ Set"
        }
    }

    public var isSelected: Bool {
        switch self {
        case let .like(isSelected), let .dislike(isSelected):
            return isSelected
        case .switchDjSet:
            return false
        }
    }

    public var isEnabled: Bool {
        switch self {
        case .like, .dislike:
            return true
        case let .switchDjSet(isPivoting):
            return !isPivoting
        }
    }
}

/// Complete, pure configuration snapshot for `CPNowPlayingTemplate.shared`.
public struct CarPlayNowPlayingState: Equatable, Sendable {
    public let trackId: String?
    public let artworkHash: String?
    public let buttons: [CarPlayNowPlayingButtonKind]
    public let isUpNextButtonEnabled: Bool
    public let upNextTitle: String
    public let isDjPivotVisible: Bool

    public init(
        trackId: String?,
        artworkHash: String?,
        buttons: [CarPlayNowPlayingButtonKind],
        isUpNextButtonEnabled: Bool,
        upNextTitle: String,
        isDjPivotVisible: Bool
    ) {
        self.trackId = trackId
        self.artworkHash = artworkHash
        self.buttons = buttons
        self.isUpNextButtonEnabled = isUpNextButtonEnabled
        self.upNextTitle = upNextTitle
        self.isDjPivotVisible = isDjPivotVisible
    }

    public static let idle = CarPlayNowPlayingState(
        trackId: nil,
        artworkHash: nil,
        buttons: [],
        isUpNextButtonEnabled: false,
        upNextTitle: "Up Next",
        isDjPivotVisible: false
    )
}

/// Snapshot describing a locally available `OfflineBundle` for instant zero-network CarPlay rendering.
public struct CarPlayOfflineBundleSummary: Equatable, Sendable {
    public let bundle: StoredOfflineBundle
    public let playableTrackCount: Int

    public init(bundle: StoredOfflineBundle, playableTrackCount: Int) {
        self.bundle = bundle
        self.playableTrackCount = max(0, playableTrackCount)
    }
}
