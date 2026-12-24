import Foundation
import Observation
#if os(iOS)
import AVFoundation
#endif

// MARK: - Pure Testable AudioRouteMatcher

/// Pure, Swift 6 strict-concurrency (`nonisolated`) output-route matcher mapping an active
/// `AudioOutputRoute` (`portType` + `portName`) and ordered `AudioRouteBinding`s to a
/// `ListeningProfile`.
///
/// Priority tiers (highest wins):
/// 1. User custom binding (`isCustom == true`) matching normalized `portNamePattern` (longest pattern wins ties).
/// 2. User custom binding (`isCustom == true`) matching `portType` (without a name pattern).
/// 3. Built-in/default binding (`isCustom == false`) matching normalized `portNamePattern` (personal device curves beat built-in fallbacks; longest pattern wins ties).
/// 4. Built-in/default binding (`isCustom == false`) matching `portType` (personal device curves beat built-in fallbacks).
public enum AudioRouteMatcher {
    private static let genericPortNames: Set<String> = [
        "",
        "speaker",
        "iphone speaker",
        "built-in speaker",
        "receiver",
        "built-in receiver",
        "headphones",
        "wired headphones",
        "carplay",
        "car audio",
        "audio output",
    ]

    public nonisolated static func match(
        route: AudioOutputRoute,
        bindings: [AudioRouteBinding],
        profiles: [ListeningProfile]
    ) -> ListeningProfile? {
        guard !bindings.isEmpty, !profiles.isEmpty else {
            return nil
        }

        let profilesById = Dictionary(uniqueKeysWithValues: profiles.map { ($0.id, $0) })
        let routeName = route.normalizedPortName

        var bestProfile: ListeningProfile?
        var bestScore: (tier: Int, personalBonus: Int, exactTypeBonus: Int, patternLength: Int)?

        for binding in bindings {
            guard let profile = profilesById[binding.listeningProfileId] else {
                continue
            }

            let tier: Int
            let exactTypeBonus: Int
            let patternLength: Int

            if let pattern = binding.normalizedPattern {
                guard !routeName.isEmpty, routeName.contains(pattern) else {
                    continue
                }
                tier = binding.isCustom ? 4 : 2
                exactTypeBonus = (binding.portType == route.portType) ? 1 : 0
                patternLength = pattern.count
            } else if let requiredType = binding.portType {
                guard requiredType == route.portType else {
                    continue
                }
                tier = binding.isCustom ? 3 : 1
                exactTypeBonus = 1
                patternLength = 0
            } else {
                continue
            }

            let personalBonus = profile.isPersonalDeviceProfile ? 1 : 0
            let candidateScore = (
                tier: tier,
                personalBonus: personalBonus,
                exactTypeBonus: exactTypeBonus,
                patternLength: patternLength
            )

            if let currentBest = bestScore {
                if isHigherScore(candidateScore, than: currentBest) {
                    bestScore = candidateScore
                    bestProfile = profile
                }
            } else {
                bestScore = candidateScore
                bestProfile = profile
            }
        }

        return bestProfile
    }

    /// Generates sensible local default route bindings for whichever personal and built-in
    /// `ListeningProfile`s are present on the signed-in account.
    public nonisolated static func defaultBindings(
        for profiles: [ListeningProfile]
    ) -> [AudioRouteBinding] {
        var result: [AudioRouteBinding] = []
        let profileIds = Set(profiles.map(\.id))

        // Gavin's personal device-tuned curves (only emitted when present on Gavin's Profile).
        if profileIds.contains("personal-airpods-pro-3") {
            result.append(
                AudioRouteBinding(
                    id: "default-personal-airpods-pro-3",
                    listeningProfileId: "personal-airpods-pro-3",
                    portType: nil,
                    portNamePattern: "airpods pro",
                    isCustom: false
                )
            )
        }

        if profileIds.contains("personal-2009-mercedes-slk300") {
            result.append(
                AudioRouteBinding(
                    id: "default-personal-slk300-carplay",
                    listeningProfileId: "personal-2009-mercedes-slk300",
                    portType: .carAudio,
                    portNamePattern: nil,
                    isCustom: false
                )
            )
            result.append(
                AudioRouteBinding(
                    id: "default-personal-slk300-slk",
                    listeningProfileId: "personal-2009-mercedes-slk300",
                    portType: nil,
                    portNamePattern: "slk",
                    isCustom: false
                )
            )
            result.append(
                AudioRouteBinding(
                    id: "default-personal-slk300-mercedes",
                    listeningProfileId: "personal-2009-mercedes-slk300",
                    portType: nil,
                    portNamePattern: "mercedes",
                    isCustom: false
                )
            )
        }

        if profileIds.contains("personal-logitech-g-pro-x") {
            result.append(
                AudioRouteBinding(
                    id: "default-personal-logitech-prox",
                    listeningProfileId: "personal-logitech-g-pro-x",
                    portType: nil,
                    portNamePattern: "pro x",
                    isCustom: false
                )
            )
            result.append(
                AudioRouteBinding(
                    id: "default-personal-logitech",
                    listeningProfileId: "personal-logitech-g-pro-x",
                    portType: nil,
                    portNamePattern: "logitech",
                    isCustom: false
                )
            )
        }

        // Built-in fallbacks (resolving profile-namespaced member IDs via `canonicalBuiltInId`).
        let byCanonical = Dictionary(
            profiles.map { ($0.canonicalBuiltInId, $0.id) },
            uniquingKeysWith: { first, _ in first }
        )

        if let airpodsId = byCanonical["builtin-airpods"] {
            result.append(
                AudioRouteBinding(
                    id: "default-builtin-airpods",
                    listeningProfileId: airpodsId,
                    portType: nil,
                    portNamePattern: "airpods",
                    isCustom: false
                )
            )
        }
        if let carId = byCanonical["builtin-car"] {
            result.append(
                AudioRouteBinding(
                    id: "default-builtin-car",
                    listeningProfileId: carId,
                    portType: .carAudio,
                    portNamePattern: nil,
                    isCustom: false
                )
            )
        }
        if let headphonesId = byCanonical["builtin-headphones"] {
            result.append(
                AudioRouteBinding(
                    id: "default-builtin-headphones",
                    listeningProfileId: headphonesId,
                    portType: .headphones,
                    portNamePattern: nil,
                    isCustom: false
                )
            )
        }
        if let btSpeakerId = byCanonical["builtin-bluetooth-speaker"] {
            result.append(
                AudioRouteBinding(
                    id: "default-builtin-bluetooth-speaker",
                    listeningProfileId: btSpeakerId,
                    portType: .bluetoothA2DP,
                    portNamePattern: nil,
                    isCustom: false
                )
            )
        }
        if let phoneSpeakerId = byCanonical["builtin-phone-speaker"] {
            result.append(
                AudioRouteBinding(
                    id: "default-builtin-phone-speaker",
                    listeningProfileId: phoneSpeakerId,
                    portType: .builtInSpeaker,
                    portNamePattern: nil,
                    isCustom: false
                )
            )
        }

        return result
    }

    /// Creates a user-authored custom `AudioRouteBinding` for the currently connected output route
    /// ("Bind to Current Output"). Specific device names bind by `portNamePattern` + `portType`;
    /// generic port names (e.g., `"Speaker"`, `"CarPlay"`) bind cleanly by `portType`.
    public nonisolated static func makeCustomBinding(
        for route: AudioOutputRoute,
        listeningProfileId: String,
        createdAt: String? = nil
    ) -> AudioRouteBinding {
        let normalizedName = route.normalizedPortName
        let usePattern = !genericPortNames.contains(normalizedName)
        return AudioRouteBinding(
            id: UUID().uuidString,
            listeningProfileId: listeningProfileId,
            portType: route.portType,
            portNamePattern: usePattern ? route.portName : nil,
            isCustom: true,
            createdAt: createdAt
        )
    }

    /// Returns true if two custom bindings target the exact same route selector so re-binding an
    /// output cleanly replaces any previous custom assignment for that device/port.
    public nonisolated static func targetsSameRoute(
        _ lhs: AudioRouteBinding,
        _ rhs: AudioRouteBinding
    ) -> Bool {
        if let lp = lhs.normalizedPattern, let rp = rhs.normalizedPattern {
            return lp == rp
        }
        return lhs.normalizedPattern == nil
            && rhs.normalizedPattern == nil
            && lhs.portType == rhs.portType
    }

    private nonisolated static func isHigherScore(
        _ candidate: (tier: Int, personalBonus: Int, exactTypeBonus: Int, patternLength: Int),
        than current: (tier: Int, personalBonus: Int, exactTypeBonus: Int, patternLength: Int)
    ) -> Bool {
        if candidate.tier != current.tier {
            return candidate.tier > current.tier
        }
        if candidate.personalBonus != current.personalBonus {
            return candidate.personalBonus > current.personalBonus
        }
        if candidate.patternLength != current.patternLength {
            return candidate.patternLength > current.patternLength
        }
        return candidate.exactTypeBonus > current.exactTypeBonus
    }
}

// MARK: - Live AudioRouteMonitor

/// Live iOS output-route observer inspecting `AVAudioSession.sharedInstance().currentRoute.outputs`
/// on launch and `AVAudioSession.routeChangeNotification`. Safe and injectable on macOS SwiftPM.
@MainActor
@Observable
public final class AudioRouteMonitor {
    public private(set) var currentRoute: AudioOutputRoute
    public var onRouteChanged: (@MainActor (AudioOutputRoute) -> Void)?

    private let routeProvider: @MainActor () -> AudioOutputRoute
    private let notificationCenter: NotificationCenter
    private let observerBag: NotificationObserverBag
    private var isMonitoring = false

    public init(
        routeProvider: (@MainActor () -> AudioOutputRoute)? = nil,
        notificationCenter: NotificationCenter = .default
    ) {
        let resolvedProvider: @MainActor () -> AudioOutputRoute = routeProvider ?? { @MainActor in
            Self.readSystemCurrentRoute()
        }
        self.routeProvider = resolvedProvider
        self.notificationCenter = notificationCenter
        self.observerBag = NotificationObserverBag(center: notificationCenter)
        self.currentRoute = resolvedProvider()
    }

    public func startMonitoring() {
        guard !isMonitoring else { return }
        isMonitoring = true
        refreshCurrentRoute(notifyIfUnchanged: false)

        #if os(iOS)
        let token = notificationCenter.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refreshCurrentRoute(notifyIfUnchanged: false)
            }
        }
        observerBag.add(token)
        #endif
    }

    public func stopMonitoring() {
        isMonitoring = false
        observerBag.removeAll()
    }

    public func refreshCurrentRoute(notifyIfUnchanged: Bool = false) {
        let detected = routeProvider()
        let didChange = detected != currentRoute
        currentRoute = detected
        if didChange || notifyIfUnchanged {
            onRouteChanged?(detected)
        }
    }

    /// Injects a route transition directly (primarily for deterministic SwiftPM testing).
    public func simulateRouteChange(_ route: AudioOutputRoute) {
        currentRoute = route
        onRouteChanged?(route)
    }

    private static func readSystemCurrentRoute() -> AudioOutputRoute {
        #if os(iOS)
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        guard let primary = outputs.first else {
            return .builtInSpeaker
        }
        return AudioOutputRoute(
            portType: mapPortType(primary.portType),
            portName: primary.portName,
            uid: primary.uid
        )
        #else
        return .builtInSpeaker
        #endif
    }

    #if os(iOS)
    private static func mapPortType(_ portType: AVAudioSession.Port) -> AudioOutputPortType {
        switch portType {
        case .carAudio:
            return .carAudio
        case .bluetoothA2DP:
            return .bluetoothA2DP
        case .bluetoothHFP:
            return .bluetoothHFP
        case .bluetoothLE:
            return .bluetoothLE
        case .airPlay:
            return .airPlay
        case .headphones:
            return .headphones
        case .usbAudio:
            return .usbAudio
        case .builtInSpeaker:
            return .builtInSpeaker
        case .builtInReceiver:
            return .builtInReceiver
        default:
            return .other
        }
    }
    #endif
}
