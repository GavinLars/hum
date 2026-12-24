import HumKit
import Foundation

/// Hashable navigation routes shared across tabs inside `NavigationStack`.
enum HumNavigationRoute: Hashable {
    case likedTracks
    case artistsList
    case albumsList
    case artist(name: String)
    case album(album: String, artist: String?, artworkHash: String?, year: Int?)
    case playlist(Playlist)
    case smartPlaylist(SmartPlaylist)
    case vibe(Vibe)
    case editorialCollection(EditorialCollection)
    case offlineBundle(bundleId: String)
    case equalizer
}
