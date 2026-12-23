import Foundation
#if os(iOS)
import AVFoundation
#endif

/// Normalized audio interruption events (incoming phone calls, Siri, alarms).
public enum AudioInterruptionEvent: Equatable, Sendable {
    case began(wasSuspended: Bool)
    case ended(shouldResume: Bool)
}

/// Normalized audio route change events (headphone unplug, CarPlay / Bluetooth disconnect/connect).
public enum AudioRouteChangeEvent: Equatable, Sendable {
    case oldDeviceUnavailable
    case newDeviceAvailable
    case other
}

/// Narrow abstraction over iOS `AVAudioSession` (`.playback` / `.default`) so interruption and
/// route-change handling is 100% unit-testable on macOS SwiftPM and runs natively on iOS.
@MainActor
public protocol AudioSessionControlling: AnyObject {
    var onInterruption: (@MainActor (AudioInterruptionEvent) -> Void)? { get set }
    var onRouteChange: (@MainActor (AudioRouteChangeEvent) -> Void)? { get set }
    var onMediaServicesReset: (@MainActor () -> Void)? { get set }

    func configureAndActivate() throws
    func deactivate()
}

#if os(iOS)
/// Production iOS `AVAudioSession` controller configuring `.playback` category and `.default` mode
/// (without `.mixWithOthers` so Lock Screen `MPNowPlayingInfoCenter`, `MPRemoteCommandCenter`, and
/// CarPlay audio ownership work reliably while Apple Maps navigation automatically ducks audio).
@MainActor
public final class IOSAudioSessionController: AudioSessionControlling {
    public var onInterruption: (@MainActor (AudioInterruptionEvent) -> Void)?
    public var onRouteChange: (@MainActor (AudioRouteChangeEvent) -> Void)?
    public var onMediaServicesReset: (@MainActor () -> Void)?

    private let session: AVAudioSession
    private let notificationCenter: NotificationCenter
    private let observerBag: NotificationObserverBag
    private var isObserving = false

    public init(
        session: AVAudioSession = .sharedInstance(),
        notificationCenter: NotificationCenter = .default
    ) {
        self.session = session
        self.notificationCenter = notificationCenter
        self.observerBag = NotificationObserverBag(center: notificationCenter)
    }

    public func configureAndActivate() throws {
        startObservingIfNeeded()
        try session.setCategory(.playback, mode: .default, options: [])
        try session.setActive(true)
    }

    public func deactivate() {
        try? session.setActive(false, options: [.notifyOthersOnDeactivation])
    }

    private func startObservingIfNeeded() {
        guard !isObserving else {
            return
        }
        isObserving = true

        let interruptionToken = notificationCenter.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { [weak self] notification in
            let typeRaw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let optionsRaw = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
            let wasSuspended = (notification.userInfo?[AVAudioSessionInterruptionWasSuspendedKey] as? Bool) ?? false

            Task { @MainActor [weak self] in
                guard let self, let typeRaw,
                      let type = AVAudioSession.InterruptionType(rawValue: typeRaw)
                else {
                    return
                }
                switch type {
                case .began:
                    self.onInterruption?(.began(wasSuspended: wasSuspended))
                case .ended:
                    let options = AVAudioSession.InterruptionOptions(rawValue: optionsRaw ?? 0)
                    self.onInterruption?(.ended(shouldResume: options.contains(.shouldResume)))
                @unknown default:
                    break
                }
            }
        }
        observerBag.add(interruptionToken)

        let routeToken = notificationCenter.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: session,
            queue: .main
        ) { [weak self] notification in
            let reasonRaw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt

            Task { @MainActor [weak self] in
                guard let self, let reasonRaw,
                      let reason = AVAudioSession.RouteChangeReason(rawValue: reasonRaw)
                else {
                    return
                }
                switch reason {
                case .oldDeviceUnavailable:
                    self.onRouteChange?(.oldDeviceUnavailable)
                case .newDeviceAvailable:
                    self.onRouteChange?(.newDeviceAvailable)
                default:
                    self.onRouteChange?(.other)
                }
            }
        }
        observerBag.add(routeToken)

        let resetToken = notificationCenter.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification,
            object: session,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.onMediaServicesReset?()
            }
        }
        observerBag.add(resetToken)
    }
}
#else
/// No-op `AudioSessionControlling` used on macOS SwiftPM builds where `AVAudioSession` is absent.
@MainActor
public final class NoOpAudioSessionController: AudioSessionControlling {
    public var onInterruption: (@MainActor (AudioInterruptionEvent) -> Void)?
    public var onRouteChange: (@MainActor (AudioRouteChangeEvent) -> Void)?
    public var onMediaServicesReset: (@MainActor () -> Void)?

    public init() {}

    public func configureAndActivate() throws {}

    public func deactivate() {}
}
#endif
