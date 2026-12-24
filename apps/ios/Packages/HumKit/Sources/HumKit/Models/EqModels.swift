import Foundation

// MARK: - ListeningProfile & TrackEqOverride

/// A named output-device equalizer profile stored in SQLite (`GET /api/eq/profiles`).
public struct ListeningProfile: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let isBuiltIn: Bool
    public let bands: EqBands
    public let preampDb: Double
    public let createdAt: String
    public let updatedAt: String

    public init(
        id: String,
        name: String,
        isBuiltIn: Bool,
        bands: EqBands,
        preampDb: Double,
        createdAt: String,
        updatedAt: String
    ) {
        self.id = id
        self.name = name
        self.isBuiltIn = isBuiltIn
        self.bands = bands
        self.preampDb = preampDb
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public var eqSettings: EqSettings {
        EqSettings(bands: bands, preampDb: preampDb)
    }

    /// Extracts the canonical built-in ListeningProfile seed ID from either a default-profile ID
    /// (`"builtin-car"`) or a profile-namespaced ID (`"<profileId>:builtin-car"`).
    public var canonicalBuiltInId: String {
        Self.canonicalBuiltInId(for: id)
    }

    /// True when this profile is one of Gavin's personal device-tuned curves seeded by migration `0024`.
    public var isPersonalDeviceProfile: Bool {
        id.hasPrefix("personal-")
    }

    public static func canonicalBuiltInId(for id: String) -> String {
        if let colonIndex = id.lastIndex(of: ":") {
            return String(id[id.index(after: colonIndex)...])
        }
        return id
    }

    /// Returns the canonical default EQ curve for Reset on built-in or personal device-tuned profiles.
    /// Falls back to flat (`0 dB`) for arbitrary user-created custom profiles.
    public static func defaultEqSettings(forProfileId id: String) -> EqSettings {
        let canonical = canonicalBuiltInId(for: id)
        switch canonical {
        case "builtin-flat":
            return .flat
        case "builtin-car":
            return EqSettings(
                bands: EqBands(hz60: 3.5, hz230: -1.5, hz910: 1.0, hz3600: 2.5, hz14000: 2.0),
                preampDb: -1.5
            )
        case "builtin-headphones":
            return EqSettings(
                bands: EqBands(hz60: 2.0, hz230: 0.5, hz910: 0.0, hz3600: 1.5, hz14000: 2.5),
                preampDb: -1.0
            )
        case "builtin-airpods":
            return EqSettings(
                bands: EqBands(hz60: 1.5, hz230: 0.0, hz910: 0.0, hz3600: 0.5, hz14000: 1.5),
                preampDb: -0.5
            )
        case "builtin-phone-speaker":
            return EqSettings(
                bands: EqBands(hz60: -3.5, hz230: 2.0, hz910: 1.5, hz3600: 2.5, hz14000: 1.0),
                preampDb: -1.0
            )
        case "builtin-bluetooth-speaker":
            return EqSettings(
                bands: EqBands(hz60: 4.0, hz230: 1.5, hz910: 0.5, hz3600: 2.0, hz14000: 3.0),
                preampDb: -2.0
            )
        case "builtin-desktop":
            return EqSettings(
                bands: EqBands(hz60: 1.5, hz230: -1.0, hz910: 0.5, hz3600: 1.5, hz14000: 1.0),
                preampDb: -0.5
            )
        case "personal-airpods-pro-3":
            return EqSettings(
                bands: EqBands(hz60: 1.0, hz230: -0.5, hz910: 0.5, hz3600: 1.2, hz14000: 1.8),
                preampDb: -1.5
            )
        case "personal-logitech-g-pro-x":
            return EqSettings(
                bands: EqBands(hz60: 1.5, hz230: -2.0, hz910: 0.8, hz3600: 2.2, hz14000: 2.5),
                preampDb: -2.0
            )
        case "personal-2009-mercedes-slk300":
            return EqSettings(
                bands: EqBands(hz60: 2.5, hz230: -2.2, hz910: 1.5, hz3600: 2.4, hz14000: 1.5),
                preampDb: -2.0
            )
        default:
            return .flat
        }
    }

    public func withUpdatedCurve(bands: EqBands, preampDb: Double, updatedAt: String? = nil) -> ListeningProfile {
        ListeningProfile(
            id: id,
            name: name,
            isBuiltIn: isBuiltIn,
            bands: bands,
            preampDb: preampDb,
            createdAt: createdAt,
            updatedAt: updatedAt ?? self.updatedAt
        )
    }
}

/// Request payload for `POST /api/eq/profiles`.
public struct CreateListeningProfileInput: Codable, Equatable, Hashable, Sendable {
    public let name: String
    public let bands: EqBands
    public let preampDb: Double

    public init(name: String, bands: EqBands, preampDb: Double) {
        self.name = name
        self.bands = bands
        self.preampDb = preampDb
    }
}

/// Partial update payload for `PATCH /api/eq/profiles/:id`.
public struct UpdateListeningProfilePatch: Codable, Equatable, Hashable, Sendable {
    public let name: String?
    public let bands: EqBands?
    public let preampDb: Double?

    public init(name: String? = nil, bands: EqBands? = nil, preampDb: Double? = nil) {
        self.name = name
        self.bands = bands
        self.preampDb = preampDb
    }
}

/// Per-track fine-tuning EQ offsets stored in SQLite (`GET`/`PUT /api/tracks/:id/eq`).
public struct TrackEqOverride: Codable, Equatable, Hashable, Sendable {
    public let trackId: String
    public let bands: EqBands
    public let preampDb: Double
    public let updatedAt: String

    public init(trackId: String, bands: EqBands, preampDb: Double, updatedAt: String) {
        self.trackId = trackId
        self.bands = bands
        self.preampDb = preampDb
        self.updatedAt = updatedAt
    }

    public var eqSettings: EqSettings {
        EqSettings(bands: bands, preampDb: preampDb)
    }
}

/// Request payload for `PUT /api/tracks/:id/eq`.
public struct UpsertTrackEqOverrideInput: Codable, Equatable, Hashable, Sendable {
    public let bands: EqBands
    public let preampDb: Double

    public init(bands: EqBands, preampDb: Double) {
        self.bands = bands
        self.preampDb = preampDb
    }
}

// MARK: - TrackAudioAnalysis & AudioFeatures

public enum AudioFeaturesSource: String, Codable, Equatable, Hashable, Sendable {
    case heuristic
    case pythonDsp = "python_dsp"
}

/// Extended acoustic descriptors stored alongside `TrackAudioAnalysis` in SQLite.
public struct AudioFeatures: Codable, Equatable, Hashable, Sendable {
    public let bpm: Double?
    public let musicalKey: String?
    public let energy: Double?
    public let valence: Double?
    public let introSilenceMs: Int?
    public let outroSilenceMs: Int?
    public let featuresSource: AudioFeaturesSource

    public init(
        bpm: Double? = nil,
        musicalKey: String? = nil,
        energy: Double? = nil,
        valence: Double? = nil,
        introSilenceMs: Int? = nil,
        outroSilenceMs: Int? = nil,
        featuresSource: AudioFeaturesSource
    ) {
        self.bpm = bpm
        self.musicalKey = musicalKey
        self.energy = energy
        self.valence = valence
        self.introSilenceMs = introSilenceMs
        self.outroSilenceMs = outroSilenceMs
        self.featuresSource = featuresSource
    }
}

/// Read-only acoustic analysis cached on the `hum` server (`GET /api/tracks/:id/audio-analysis`),
/// powering automatic `-11 LUFS` loudness normalization and per-track Auto-EQ.
public struct TrackAudioAnalysis: Codable, Equatable, Hashable, Sendable {
    public let trackId: String
    public let integratedLufs: Double
    public let recommendedPreampDb: Double
    public let autoEqBands: EqBands
    public let analyzedAt: String
    public let loudnessAnalyzed: Bool?
    public let audioFeatures: AudioFeatures?

    public init(
        trackId: String,
        integratedLufs: Double,
        recommendedPreampDb: Double,
        autoEqBands: EqBands,
        analyzedAt: String,
        loudnessAnalyzed: Bool? = true,
        audioFeatures: AudioFeatures? = nil
    ) {
        self.trackId = trackId
        self.integratedLufs = integratedLufs
        self.recommendedPreampDb = recommendedPreampDb
        self.autoEqBands = autoEqBands
        self.analyzedAt = analyzedAt
        self.loudnessAnalyzed = loudnessAnalyzed
        self.audioFeatures = audioFeatures
    }

    /// True when real loudness + Auto-EQ measurements are populated (feature-only placeholder rows
    /// have `loudnessAnalyzed == false` and must not drive loudness normalization or Auto-EQ).
    public var isLoudnessAnalyzed: Bool {
        loudnessAnalyzed ?? true
    }

    /// Converts this analysis into `TrackAudioAnalysisEqInput` for `EffectiveEqCalculator`,
    /// returning `nil` for unmeasured feature-only placeholder rows.
    public var eqInput: TrackAudioAnalysisEqInput? {
        guard isLoudnessAnalyzed else {
            return nil
        }
        return TrackAudioAnalysisEqInput(
            integratedLufs: integratedLufs,
            recommendedPreampDb: recommendedPreampDb,
            autoEqBands: autoEqBands
        )
    }
}

// MARK: - AudioRouteBinding & Output Route Types

/// Normalized iOS audio output port categories mapped from `AVAudioSession.Port`.
public enum AudioOutputPortType: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case carAudio = "car_audio"
    case bluetoothA2DP = "bluetooth_a2dp"
    case bluetoothHFP = "bluetooth_hfp"
    case bluetoothLE = "bluetooth_le"
    case airPlay = "airplay"
    case headphones = "headphones"
    case usbAudio = "usb_audio"
    case builtInSpeaker = "built_in_speaker"
    case builtInReceiver = "built_in_receiver"
    case other = "other"

    public var displayName: String {
        switch self {
        case .carAudio: return "CarPlay"
        case .bluetoothA2DP: return "Bluetooth"
        case .bluetoothHFP: return "Bluetooth"
        case .bluetoothLE: return "Bluetooth"
        case .airPlay: return "AirPlay"
        case .headphones: return "Headphones"
        case .usbAudio: return "USB Audio"
        case .builtInSpeaker: return "iPhone Speaker"
        case .builtInReceiver: return "Receiver"
        case .other: return "Audio Output"
        }
    }

    public var systemImageName: String {
        switch self {
        case .carAudio: return "car.fill"
        case .bluetoothA2DP, .bluetoothHFP, .bluetoothLE: return "headphones"
        case .airPlay: return "airplayaudio"
        case .headphones: return "headphones"
        case .usbAudio: return "cable.connector"
        case .builtInSpeaker, .builtInReceiver: return "iphone"
        case .other: return "speaker.wave.2.fill"
        }
    }
}

/// Snapshot of the currently active iOS audio output route (`AVAudioSession.currentRoute.outputs`).
public struct AudioOutputRoute: Codable, Equatable, Hashable, Sendable {
    public let portType: AudioOutputPortType
    public let portName: String
    public let uid: String?

    public static let builtInSpeaker = AudioOutputRoute(
        portType: .builtInSpeaker,
        portName: "iPhone Speaker",
        uid: nil
    )

    public init(portType: AudioOutputPortType, portName: String, uid: String? = nil) {
        self.portType = portType
        self.portName = portName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.uid = uid
    }

    public var normalizedPortName: String {
        portName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// Clean user-facing output summary (e.g., `"Gavin's AirPods Pro · Bluetooth"` or `"iPhone Speaker"`).
    public var displayBadge: String {
        let trimmedName = portName.trimmingCharacters(in: .whitespacesAndNewlines)
        let typeLabel = portType.displayName
        guard !trimmedName.isEmpty else {
            return typeLabel
        }
        if trimmedName.caseInsensitiveCompare(typeLabel) == .orderedSame
            || (portType == .builtInSpeaker && trimmedName.lowercased() == "speaker")
        {
            return typeLabel
        }
        return "\(trimmedName) · \(typeLabel)"
    }

    public var systemImageName: String {
        let lower = normalizedPortName
        if lower.contains("airpods pro") {
            return "airpodspro"
        }
        if lower.contains("airpods max") {
            return "airpodsmax"
        }
        if lower.contains("airpods") {
            return "airpods"
        }
        if portType == .carAudio || lower.contains("carplay") || lower.contains("mercedes") || lower.contains("slk") {
            return "car.fill"
        }
        return portType.systemImageName
    }
}

/// A `ListeningProfile`-linked iOS output-route matcher (`portType` and/or normalized `portNamePattern`)
/// enabling automatic EQ profile switching when `AVAudioSession` routes change.
public struct AudioRouteBinding: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let listeningProfileId: String
    public let portType: AudioOutputPortType?
    public let portNamePattern: String?
    public let isCustom: Bool
    public let createdAt: String?

    public init(
        id: String = UUID().uuidString,
        listeningProfileId: String,
        portType: AudioOutputPortType? = nil,
        portNamePattern: String? = nil,
        isCustom: Bool = true,
        createdAt: String? = nil
    ) {
        self.id = id
        self.listeningProfileId = listeningProfileId
        self.portType = portType
        let cleanedPattern = portNamePattern?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.portNamePattern = (cleanedPattern?.isEmpty == false) ? cleanedPattern : nil
        self.isCustom = isCustom
        self.createdAt = createdAt
    }

    public var normalizedPattern: String? {
        guard let portNamePattern else { return nil }
        let normalized = portNamePattern.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return normalized.isEmpty ? nil : normalized
    }

    public var displayDescription: String {
        if let pattern = portNamePattern, !pattern.isEmpty {
            if let portType {
                return "\(pattern) (\(portType.displayName))"
            }
            return pattern
        }
        if let portType {
            return portType.displayName
        }
        return "Output Route"
    }
}

// MARK: - Narrow EQ API Service Protocol

/// Narrow async EQ & audio-analysis service seam conformed to by `HumAPIClient` so
/// `EqSettingsViewModel` stays 100% deterministic and unit-testable without network I/O.
public protocol HumEqAPIServicing: Sendable {
    func listListeningProfiles() async throws -> [ListeningProfile]
    func createListeningProfile(_ input: CreateListeningProfileInput) async throws -> ListeningProfile
    func updateListeningProfile(
        id: String,
        patch: UpdateListeningProfilePatch
    ) async throws -> ListeningProfile
    func deleteListeningProfile(id: String) async throws
    func getTrackEqOverride(trackId: String) async throws -> TrackEqOverride?
    func upsertTrackEqOverride(
        trackId: String,
        input: UpsertTrackEqOverrideInput
    ) async throws -> TrackEqOverride
    func deleteTrackEqOverride(trackId: String) async throws
    func getTrackAudioAnalysis(trackId: String) async throws -> TrackAudioAnalysis?
}

extension HumAPIClient: HumEqAPIServicing {}
