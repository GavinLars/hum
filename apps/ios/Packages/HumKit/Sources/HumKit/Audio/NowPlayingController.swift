import Foundation
#if canImport(MediaPlayer)
import MediaPlayer
#endif
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Playback state published to `MPNowPlayingInfoCenter`.
public enum NowPlayingPlaybackState: String, Equatable, Sendable {
    case playing
    case paused
    case stopped
}

/// Pure, testable snapshot of metadata published to `MPNowPlayingInfoCenter`.
public struct NowPlayingSnapshot: Equatable, Sendable {
    public let trackId: String
    public let title: String
    public let artist: String
    public let album: String
    public let durationSeconds: Double
    public let elapsedSeconds: Double
    public let playbackRate: Double
    public let playbackState: NowPlayingPlaybackState
    public let artworkHash: String?
    public let artworkData: Data?

    public init(
        trackId: String,
        title: String,
        artist: String,
        album: String,
        durationSeconds: Double,
        elapsedSeconds: Double,
        playbackRate: Double,
        playbackState: NowPlayingPlaybackState,
        artworkHash: String?,
        artworkData: Data?
    ) {
        self.trackId = trackId
        self.title = title
        self.artist = artist
        self.album = album
        self.durationSeconds = durationSeconds
        self.elapsedSeconds = elapsedSeconds
        self.playbackRate = playbackRate
        self.playbackState = playbackState
        self.artworkHash = artworkHash
        self.artworkData = artworkData
    }
}

/// Explicit remote command enablement state for `MPRemoteCommandCenter`.
/// `skipForwardEnabled` and `skipBackwardEnabled` MUST remain `false` so iOS Lock Screen and
/// CarPlay always display Track Skip (`<<` / `>>`) rather than `10s` podcast jump buttons.
public struct RemoteCommandConfiguration: Equatable, Sendable {
    public let playEnabled: Bool
    public let pauseEnabled: Bool
    public let togglePlayPauseEnabled: Bool
    public let nextTrackEnabled: Bool
    public let previousTrackEnabled: Bool
    public let changePlaybackPositionEnabled: Bool
    public let skipForwardEnabled: Bool
    public let skipBackwardEnabled: Bool

    public init(
        playEnabled: Bool,
        pauseEnabled: Bool,
        togglePlayPauseEnabled: Bool,
        nextTrackEnabled: Bool,
        previousTrackEnabled: Bool,
        changePlaybackPositionEnabled: Bool
    ) {
        self.playEnabled = playEnabled
        self.pauseEnabled = pauseEnabled
        self.togglePlayPauseEnabled = togglePlayPauseEnabled
        self.nextTrackEnabled = nextTrackEnabled
        self.previousTrackEnabled = previousTrackEnabled
        self.changePlaybackPositionEnabled = changePlaybackPositionEnabled
        // Invariant: never enable skipForward/skipBackward on Lock Screen or CarPlay.
        self.skipForwardEnabled = false
        self.skipBackwardEnabled = false
    }

    public static let disabled = RemoteCommandConfiguration(
        playEnabled: false,
        pauseEnabled: false,
        togglePlayPauseEnabled: false,
        nextTrackEnabled: false,
        previousTrackEnabled: false,
        changePlaybackPositionEnabled: false
    )
}

/// Callback handlers invoked by `MPRemoteCommandCenter` (Lock Screen, Control Center, CarPlay, AirPods).
public struct RemoteCommandHandlers: Sendable {
    public let onPlay: @MainActor @Sendable () -> Void
    public let onPause: @MainActor @Sendable () -> Void
    public let onTogglePlayPause: @MainActor @Sendable () -> Void
    public let onNextTrack: @MainActor @Sendable () -> Void
    public let onPreviousTrack: @MainActor @Sendable () -> Void
    public let onSeek: @MainActor @Sendable (Double) -> Void

    public init(
        onPlay: @escaping @MainActor @Sendable () -> Void,
        onPause: @escaping @MainActor @Sendable () -> Void,
        onTogglePlayPause: @escaping @MainActor @Sendable () -> Void,
        onNextTrack: @escaping @MainActor @Sendable () -> Void,
        onPreviousTrack: @escaping @MainActor @Sendable () -> Void,
        onSeek: @escaping @MainActor @Sendable (Double) -> Void
    ) {
        self.onPlay = onPlay
        self.onPause = onPause
        self.onTogglePlayPause = onTogglePlayPause
        self.onNextTrack = onNextTrack
        self.onPreviousTrack = onPreviousTrack
        self.onSeek = onSeek
    }
}

@MainActor
public protocol NowPlayingPublishing: AnyObject {
    func update(_ snapshot: NowPlayingSnapshot)
    func clear()
}

@MainActor
public protocol RemoteCommandControlling: AnyObject {
    func register(handlers: RemoteCommandHandlers)
    func update(configuration: RemoteCommandConfiguration)
    func unregister()
}

#if canImport(MediaPlayer)
/// Publishes track metadata, playback progress, and square `512x512` `MPMediaItemArtwork` to
/// `MPNowPlayingInfoCenter.default()`.
@MainActor
public final class MPNowPlayingController: NowPlayingPublishing {
    public static let squareArtworkSize = CGSize(width: 512, height: 512)

    private let infoCenter: MPNowPlayingInfoCenter
    private var cachedArtworkHash: String?
    private var cachedArtwork: MPMediaItemArtwork?

    public init(infoCenter: MPNowPlayingInfoCenter = .default()) {
        self.infoCenter = infoCenter
    }

    public func update(_ snapshot: NowPlayingSnapshot) {
        let clampedDuration = snapshot.durationSeconds.isFinite && snapshot.durationSeconds > 0
            ? snapshot.durationSeconds
            : 0
        let clampedElapsed: Double
        if snapshot.elapsedSeconds.isFinite && snapshot.elapsedSeconds > 0 {
            clampedElapsed = clampedDuration > 0
                ? min(snapshot.elapsedSeconds, clampedDuration)
                : snapshot.elapsedSeconds
        } else {
            clampedElapsed = 0
        }

        var info: [String: Any] = [
            MPMediaItemPropertyTitle: snapshot.title,
            MPMediaItemPropertyArtist: snapshot.artist,
            MPMediaItemPropertyAlbumTitle: snapshot.album,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: clampedElapsed,
            MPNowPlayingInfoPropertyPlaybackRate: snapshot.playbackState == .playing ? snapshot.playbackRate : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if clampedDuration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = clampedDuration
        }

        if let artwork = resolveArtwork(hash: snapshot.artworkHash, data: snapshot.artworkData) {
            info[MPMediaItemPropertyArtwork] = artwork
        }

        infoCenter.nowPlayingInfo = info
        #if os(macOS)
        switch snapshot.playbackState {
        case .playing:
            infoCenter.playbackState = .playing
        case .paused:
            infoCenter.playbackState = .paused
        case .stopped:
            infoCenter.playbackState = .stopped
        }
        #endif
    }

    public func clear() {
        cachedArtworkHash = nil
        cachedArtwork = nil
        infoCenter.nowPlayingInfo = nil
        #if os(macOS)
        infoCenter.playbackState = .stopped
        #endif
    }

    private func resolveArtwork(hash: String?, data: Data?) -> MPMediaItemArtwork? {
        guard let hash, !hash.isEmpty else {
            cachedArtworkHash = nil
            cachedArtwork = nil
            return nil
        }
        if hash == cachedArtworkHash, let cachedArtwork {
            return cachedArtwork
        }
        guard let data, !data.isEmpty else {
            return nil
        }

        #if canImport(UIKit)
        guard UIImage(data: data) != nil else {
            return nil
        }
        let artworkData = data
        let artwork = MPMediaItemArtwork(boundsSize: Self.squareArtworkSize) { _ in
            UIImage(data: artworkData) ?? UIImage()
        }
        cachedArtworkHash = hash
        cachedArtwork = artwork
        return artwork
        #elseif canImport(AppKit)
        guard NSImage(data: data) != nil else {
            return nil
        }
        let artworkData = data
        let artwork = MPMediaItemArtwork(boundsSize: Self.squareArtworkSize) { _ in
            NSImage(data: artworkData) ?? NSImage()
        }
        cachedArtworkHash = hash
        cachedArtwork = artwork
        return artwork
        #else
        return nil
        #endif
    }
}

/// Manages `MPRemoteCommandCenter.shared()` registrations for Lock Screen, Control Center,
/// AirPods, and CarPlay. Explicitly keeps `skipForwardCommand` and `skipBackwardCommand` disabled.
@MainActor
public final class MPRemoteCommandCenterController: RemoteCommandControlling {
    private let commandCenter: MPRemoteCommandCenter
    private var registeredTargets: [(MPRemoteCommand, Any)] = []

    public init(commandCenter: MPRemoteCommandCenter = .shared()) {
        self.commandCenter = commandCenter
    }

    public func register(handlers: RemoteCommandHandlers) {
        unregister()

        // Explicitly keep skip/seek +/- commands disabled so Lock Screen & CarPlay show `<<` / `>>`.
        disableSkipCommands()

        let playTarget = commandCenter.playCommand.addTarget { _ in
            Task { @MainActor in
                handlers.onPlay()
            }
            return .success
        }
        registeredTargets.append((commandCenter.playCommand, playTarget))

        let pauseTarget = commandCenter.pauseCommand.addTarget { _ in
            Task { @MainActor in
                handlers.onPause()
            }
            return .success
        }
        registeredTargets.append((commandCenter.pauseCommand, pauseTarget))

        let toggleTarget = commandCenter.togglePlayPauseCommand.addTarget { _ in
            Task { @MainActor in
                handlers.onTogglePlayPause()
            }
            return .success
        }
        registeredTargets.append((commandCenter.togglePlayPauseCommand, toggleTarget))

        let nextTarget = commandCenter.nextTrackCommand.addTarget { _ in
            Task { @MainActor in
                handlers.onNextTrack()
            }
            return .success
        }
        registeredTargets.append((commandCenter.nextTrackCommand, nextTarget))

        let prevTarget = commandCenter.previousTrackCommand.addTarget { _ in
            Task { @MainActor in
                handlers.onPreviousTrack()
            }
            return .success
        }
        registeredTargets.append((commandCenter.previousTrackCommand, prevTarget))

        let scrubTarget = commandCenter.changePlaybackPositionCommand.addTarget { event in
            guard let positionEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let targetTime = positionEvent.positionTime
            Task { @MainActor in
                handlers.onSeek(targetTime)
            }
            return .success
        }
        registeredTargets.append((commandCenter.changePlaybackPositionCommand, scrubTarget))
    }

    public func update(configuration: RemoteCommandConfiguration) {
        commandCenter.playCommand.isEnabled = configuration.playEnabled
        commandCenter.pauseCommand.isEnabled = configuration.pauseEnabled
        commandCenter.togglePlayPauseCommand.isEnabled = configuration.togglePlayPauseEnabled
        commandCenter.nextTrackCommand.isEnabled = configuration.nextTrackEnabled
        commandCenter.previousTrackCommand.isEnabled = configuration.previousTrackEnabled
        commandCenter.changePlaybackPositionCommand.isEnabled = configuration.changePlaybackPositionEnabled
        disableSkipCommands()
    }

    public func unregister() {
        for (command, target) in registeredTargets {
            command.removeTarget(target)
        }
        registeredTargets.removeAll()
        update(configuration: .disabled)
    }

    private func disableSkipCommands() {
        commandCenter.skipForwardCommand.isEnabled = false
        commandCenter.skipBackwardCommand.isEnabled = false
        commandCenter.seekForwardCommand.isEnabled = false
        commandCenter.seekBackwardCommand.isEnabled = false
    }
}
#endif
