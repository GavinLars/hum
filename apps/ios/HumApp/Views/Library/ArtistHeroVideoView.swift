import AVFoundation
import HumKit
import SwiftUI
import UIKit

/// Seamless muted looping hero video player for editorial Artist pages.
///
/// Audio Session Isolation Invariant (Ticket 077 Acceptance Criterion 1):
/// - NEVER touches, configures, or activates `AVAudioSession`.
/// - Enforces `isMuted = true`, `volume = 0`, `allowsExternalPlayback = false`,
///   `preventsDisplaySleepDuringVideoPlayback = false`, and `.pauses` background policy.
/// - Disables any audio tracks on looped `AVPlayerItem`s so active music playback
///   in `HumAudioEngine` (including Bluetooth & CarPlay) is never ducked, paused, or interrupted.
struct ArtistHeroVideoView: View {
    @Environment(\.scenePhase) private var scenePhase

    let asset: AuthenticatedMediaAsset
    let onReadyChanged: @MainActor (Bool) -> Void
    let onFailure: @MainActor () -> Void

    @State private var isVisible = true

    var body: some View {
        HeroVideoPlayerRepresentable(
            asset: asset,
            shouldPlay: isVisible && scenePhase == .active,
            onReadyChanged: onReadyChanged,
            onFailure: onFailure
        )
        .onAppear {
            isVisible = true
        }
        .onDisappear {
            isVisible = false
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Core Animation `AVPlayerLayer`-backed `UIView` so stretchy pull-down parallax resizes
/// synchronously with zero black borders or frame lag.
private final class HeroPlayerLayerContainerView: UIView {
    override class var layerClass: AnyClass {
        AVPlayerLayer.self
    }

    var playerLayer: AVPlayerLayer {
        guard let typed = layer as? AVPlayerLayer else {
            fatalError("HeroPlayerLayerContainerView layer must be AVPlayerLayer")
        }
        return typed
    }
}

private struct HeroVideoPlayerRepresentable: UIViewRepresentable {
    let asset: AuthenticatedMediaAsset
    let shouldPlay: Bool
    let onReadyChanged: @MainActor (Bool) -> Void
    let onFailure: @MainActor () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> HeroPlayerLayerContainerView {
        let view = HeroPlayerLayerContainerView()
        view.backgroundColor = .clear
        view.clipsToBounds = true
        view.playerLayer.videoGravity = .resizeAspectFill
        view.playerLayer.backgroundColor = UIColor.clear.cgColor
        context.coordinator.attach(
            to: view.playerLayer,
            asset: asset,
            shouldPlay: shouldPlay,
            onReadyChanged: onReadyChanged,
            onFailure: onFailure
        )
        return view
    }

    func updateUIView(_ uiView: HeroPlayerLayerContainerView, context: Context) {
        context.coordinator.update(
            layer: uiView.playerLayer,
            asset: asset,
            shouldPlay: shouldPlay,
            onReadyChanged: onReadyChanged,
            onFailure: onFailure
        )
    }

    static func dismantleUIView(_ uiView: HeroPlayerLayerContainerView, coordinator: Coordinator) {
        coordinator.tearDown(layer: uiView.playerLayer)
    }

    @MainActor
    final class Coordinator {
        private var currentAsset: AuthenticatedMediaAsset?
        private var queuePlayer: AVQueuePlayer?
        private var looper: AVPlayerLooper?
        private var readyForDisplayObservation: NSKeyValueObservation?
        private var looperStatusObservation: NSKeyValueObservation?
        private var currentItemObservation: NSKeyValueObservation?
        private var activeItemStatusObservation: NSKeyValueObservation?
        private var onReadyChanged: (@MainActor (Bool) -> Void)?
        private var onFailure: (@MainActor () -> Void)?
        private var didReportFailure = false
        private var didReportReady = false

        func attach(
            to layer: AVPlayerLayer,
            asset: AuthenticatedMediaAsset,
            shouldPlay: Bool,
            onReadyChanged: @escaping @MainActor (Bool) -> Void,
            onFailure: @escaping @MainActor () -> Void
        ) {
            self.onReadyChanged = onReadyChanged
            self.onFailure = onFailure
            configure(layer: layer, asset: asset, shouldPlay: shouldPlay)
        }

        func update(
            layer: AVPlayerLayer,
            asset: AuthenticatedMediaAsset,
            shouldPlay: Bool,
            onReadyChanged: @escaping @MainActor (Bool) -> Void,
            onFailure: @escaping @MainActor () -> Void
        ) {
            self.onReadyChanged = onReadyChanged
            self.onFailure = onFailure

            if currentAsset != asset {
                configure(layer: layer, asset: asset, shouldPlay: shouldPlay)
                return
            }

            guard let queuePlayer else { return }
            if shouldPlay {
                if queuePlayer.timeControlStatus != .playing {
                    queuePlayer.play()
                }
            } else {
                queuePlayer.pause()
            }
        }

        func tearDown(layer: AVPlayerLayer?) {
            readyForDisplayObservation?.invalidate()
            readyForDisplayObservation = nil
            looperStatusObservation?.invalidate()
            looperStatusObservation = nil
            currentItemObservation?.invalidate()
            currentItemObservation = nil
            activeItemStatusObservation?.invalidate()
            activeItemStatusObservation = nil

            looper?.disableLooping()
            looper = nil

            queuePlayer?.pause()
            queuePlayer?.removeAllItems()
            queuePlayer = nil
            layer?.player = nil
            currentAsset = nil
            didReportFailure = false
            didReportReady = false
        }

        private func configure(
            layer: AVPlayerLayer,
            asset: AuthenticatedMediaAsset,
            shouldPlay: Bool
        ) {
            tearDown(layer: layer)
            currentAsset = asset

            var options: [String: Any] = [:]
            if !asset.headers.isEmpty {
                options[AudioStreamResolver.avURLAssetHTTPHeaderFieldsKey] = asset.headers
            }
            let urlAsset = AVURLAsset(url: asset.url, options: options)
            let templateItem = AVPlayerItem(asset: urlAsset)
            templateItem.preferredForwardBufferDuration = 3.0

            let player = AVQueuePlayer()
            // Strict silent-video isolation: never touch AVAudioSession, never duck or hijack audio/CarPlay/AirPlay.
            player.isMuted = true
            player.volume = 0
            player.allowsExternalPlayback = false
            player.preventsDisplaySleepDuringVideoPlayback = false
            player.automaticallyWaitsToMinimizeStalling = true
            player.audiovisualBackgroundPlaybackPolicy = .pauses

            let playerLooper = AVPlayerLooper(player: player, templateItem: templateItem)

            self.queuePlayer = player
            self.looper = playerLooper
            layer.player = player

            readyForDisplayObservation = layer.observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self] observedLayer, _ in
                let isReady = observedLayer.isReadyForDisplay
                Task { @MainActor [weak self] in
                    self?.handleReadyForDisplay(isReady)
                }
            }

            looperStatusObservation = playerLooper.observe(\.status, options: [.initial, .new]) { [weak self] observedLooper, _ in
                let status = observedLooper.status
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    switch status {
                    case .ready:
                        self.disableAllAudioTracks()
                    case .failed:
                        self.reportFailureOnce()
                    case .unknown, .cancelled:
                        break
                    @unknown default:
                        break
                    }
                }
            }

            currentItemObservation = player.observe(\.currentItem, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in
                    self?.handleActiveItemChanged()
                }
            }

            if shouldPlay {
                player.play()
            }
        }

        private func handleActiveItemChanged() {
            activeItemStatusObservation?.invalidate()
            activeItemStatusObservation = nil
            disableAllAudioTracks()

            guard let currentItem = queuePlayer?.currentItem else {
                return
            }
            activeItemStatusObservation = currentItem.observe(\.status, options: [.initial, .new]) { [weak self] observedItem, _ in
                let status = observedItem.status
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    switch status {
                    case .readyToPlay:
                        self.disableAllAudioTracks()
                    case .failed:
                        self.reportFailureOnce()
                    case .unknown:
                        break
                    @unknown default:
                        break
                    }
                }
            }
        }

        private func disableAllAudioTracks() {
            guard let queuePlayer else { return }
            for item in queuePlayer.items() {
                for playerTrack in item.tracks where playerTrack.assetTrack?.mediaType == .audio {
                    playerTrack.isEnabled = false
                }
            }
        }

        private func handleReadyForDisplay(_ isReady: Bool) {
            guard isReady, !didReportReady else { return }
            didReportReady = true
            disableAllAudioTracks()
            onReadyChanged?(true)
        }

        private func reportFailureOnce() {
            guard !didReportFailure else { return }
            didReportFailure = true
            onReadyChanged?(false)
            onFailure?()
        }
    }
}
