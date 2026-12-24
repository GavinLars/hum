import Foundation

/// Canonical 5-band equalizer band identifiers matching `@hum/domain/src/eq.ts`.
public enum EqBandKey: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case hz60
    case hz230
    case hz910
    case hz3600
    case hz14000
}

/// Filter topology for each equalizer band matching `@hum/domain/src/eq.ts`.
public enum EqFilterType: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case lowshelf
    case peaking
    case highshelf
}

/// Definition of one band in the canonical 5-band equalizer.
public struct EqBandDefinition: Equatable, Hashable, Sendable {
    public let key: EqBandKey
    public let frequencyHz: Double
    public let label: String
    public let shortLabel: String
    public let filterType: EqFilterType
    public let q: Double

    public init(
        key: EqBandKey,
        frequencyHz: Double,
        label: String,
        shortLabel: String,
        filterType: EqFilterType,
        q: Double
    ) {
        self.key = key
        self.frequencyHz = frequencyHz
        self.label = label
        self.shortLabel = shortLabel
        self.filterType = filterType
        self.q = q
    }
}

/// 5-band equalizer gain values in dB (`[-12, +12] dB`).
public struct EqBands: Codable, Equatable, Hashable, Sendable {
    public var hz60: Double
    public var hz230: Double
    public var hz910: Double
    public var hz3600: Double
    public var hz14000: Double

    public static let flat = EqBands(hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0)

    public init(
        hz60: Double = 0,
        hz230: Double = 0,
        hz910: Double = 0,
        hz3600: Double = 0,
        hz14000: Double = 0
    ) {
        self.hz60 = hz60
        self.hz230 = hz230
        self.hz910 = hz910
        self.hz3600 = hz3600
        self.hz14000 = hz14000
    }

    public subscript(_ key: EqBandKey) -> Double {
        get {
            switch key {
            case .hz60: return hz60
            case .hz230: return hz230
            case .hz910: return hz910
            case .hz3600: return hz3600
            case .hz14000: return hz14000
            }
        }
        set {
            switch key {
            case .hz60: hz60 = newValue
            case .hz230: hz230 = newValue
            case .hz910: hz910 = newValue
            case .hz3600: hz3600 = newValue
            case .hz14000: hz14000 = newValue
            }
        }
    }

    public var orderedGains: [Double] {
        [hz60, hz230, hz910, hz3600, hz14000]
    }
}

/// Equalizer curve combining 5-band gains and preamp gain in dB.
public struct EqSettings: Codable, Equatable, Hashable, Sendable {
    public var bands: EqBands
    public var preampDb: Double

    public static let flat = EqSettings(bands: .flat, preampDb: 0)

    public init(bands: EqBands = .flat, preampDb: Double = 0) {
        self.bands = bands
        self.preampDb = preampDb
    }
}

/// Lightweight acoustic analysis input for `EffectiveEqCalculator` mirroring `TrackAudioAnalysis`
/// fields from `@hum/domain/src/eq.ts`.
public struct TrackAudioAnalysisEqInput: Codable, Equatable, Hashable, Sendable {
    public let integratedLufs: Double
    public let recommendedPreampDb: Double
    public let autoEqBands: EqBands

    public init(
        integratedLufs: Double,
        recommendedPreampDb: Double,
        autoEqBands: EqBands
    ) {
        self.integratedLufs = integratedLufs
        self.recommendedPreampDb = recommendedPreampDb
        self.autoEqBands = autoEqBands
    }
}

/// Output of `EffectiveEqCalculator.computeEffectiveEq(...)` applied directly to `HumAudioDSPGraph`.
public struct EffectiveEqResult: Equatable, Hashable, Sendable {
    public let bands: EqBands
    public let preampDb: Double
    public let loudnessPreampDb: Double
    public let appliedAutoEqBands: EqBands
    public let isBypassed: Bool

    public static let flat = EffectiveEqResult(
        bands: .flat,
        preampDb: 0,
        loudnessPreampDb: 0,
        appliedAutoEqBands: .flat,
        isBypassed: false
    )

    public static let bypassed = EffectiveEqResult(
        bands: .flat,
        preampDb: 0,
        loudnessPreampDb: 0,
        appliedAutoEqBands: .flat,
        isBypassed: true
    )

    public var settings: EqSettings {
        EqSettings(bands: bands, preampDb: preampDb)
    }

    public var isFlat: Bool {
        EffectiveEqCalculator.isFlatEq(settings)
    }

    public init(
        bands: EqBands,
        preampDb: Double,
        loudnessPreampDb: Double = 0,
        appliedAutoEqBands: EqBands = .flat,
        isBypassed: Bool = false
    ) {
        self.bands = bands
        self.preampDb = preampDb
        self.loudnessPreampDb = loudnessPreampDb
        self.appliedAutoEqBands = appliedAutoEqBands
        self.isBypassed = isBypassed
    }
}

/// Pure, Swift 6 strict-concurrency (`Sendable`, `nonisolated`) 1:1 mirror of `@hum/domain/src/eq.ts`:
/// - `-11 LUFS` loudness normalization target clamped to `[-4, +6] dB`
/// - Vocal midrange protection (`230 Hz` & `910 Hz` Auto-EQ cuts floored at `-0.8 dB`)
/// - High-frequency air ceiling (`14 kHz` Auto-EQ boost capped at `+1.5 dB`)
/// - Precedence: manual `TrackEqOverride` > analyzed Auto-EQ > flat, layered with `ListeningProfile`
/// - Final band & combined preamp gains clamped strictly to `[-12, +12] dB`.
public enum EffectiveEqCalculator {
    public static let eqMinDb: Double = -12.0
    public static let eqMaxDb: Double = 12.0

    public static let loudnessTargetLufs: Double = -11.0
    public static let autoEqPreampMinDb: Double = -4.0
    public static let autoEqPreampMaxDb: Double = 6.0
    public static let autoEqBandMinDb: Double = -3.5
    public static let autoEqBandMaxDb: Double = 3.5
    public static let autoEqMidrangeMinDb: Double = -0.8
    public static let autoEqAirMaxDb: Double = 1.5

    /// Canonical 5-band equalizer definitions matching `EQ_BAND_DEFINITIONS` in `@hum/domain/src/eq.ts`.
    public static let bandDefinitions: [EqBandDefinition] = [
        EqBandDefinition(
            key: .hz60,
            frequencyHz: 60,
            label: "60 Hz",
            shortLabel: "60",
            filterType: .lowshelf,
            q: 1.0
        ),
        EqBandDefinition(
            key: .hz230,
            frequencyHz: 230,
            label: "230 Hz",
            shortLabel: "230",
            filterType: .peaking,
            q: 1.1
        ),
        EqBandDefinition(
            key: .hz910,
            frequencyHz: 910,
            label: "910 Hz",
            shortLabel: "910",
            filterType: .peaking,
            q: 1.1
        ),
        EqBandDefinition(
            key: .hz3600,
            frequencyHz: 3600,
            label: "3.6 kHz",
            shortLabel: "3.6k",
            filterType: .peaking,
            q: 1.1
        ),
        EqBandDefinition(
            key: .hz14000,
            frequencyHz: 14000,
            label: "14 kHz",
            shortLabel: "14k",
            filterType: .highshelf,
            q: 1.0
        ),
    ]

    /// Converts a filter Q factor into octave bandwidth for `AVAudioUnitEQFilterParameters.bandwidth`:
    /// `BW = (2 / ln(2)) * asinh(1 / (2 * Q))`. For `Q = 1.1`, yields `~1.2701` octaves.
    public static func bandwidthOctaves(forQ q: Double) -> Float {
        let safeQ = (q.isFinite && q > 0.05) ? q : 1.0
        let bw = (2.0 / log(2.0)) * asinh(1.0 / (2.0 * safeQ))
        return Float(min(max(bw, 0.05), 5.0))
    }

    /// Clamps a gain value in dB to `[-12, +12]`.
    /// Non-finite inputs match `@hum/domain/src/eq.ts`: `NaN -> 0`, `+infinity -> +12`, `-infinity -> -12`.
    public static func clampEqDb(_ value: Double) -> Double {
        clampRange(value, min: eqMinDb, max: eqMaxDb)
    }

    /// Computes loudness normalization preamp in dB targeting `-11 LUFS`, clamped to `[-4, +6] dB`
    /// and rounded to the nearest tenth (matching JavaScript `Math.round(x * 10) / 10`).
    public static func computeLoudnessPreampDb(
        integratedLufs: Double,
        fallbackRecommendedPreampDb: Double = 0
    ) -> Double {
        if integratedLufs.isFinite {
            return roundToTenth(
                clampRange(
                    loudnessTargetLufs - integratedLufs,
                    min: autoEqPreampMinDb,
                    max: autoEqPreampMaxDb
                )
            )
        }
        return clampRange(
            fallbackRecommendedPreampDb,
            min: autoEqPreampMinDb,
            max: autoEqPreampMaxDb
        )
    }

    /// Applies vocal midrange floor (`230 Hz` & `910 Hz >= -0.8 dB`) and air ceiling (`14 kHz <= +1.5 dB`)
    /// to analyzed Auto-EQ bands, mirroring `protectedAutoBands` in `@hum/domain/src/eq.ts`.
    public static func applyAutoEqProtection(_ rawBands: EqBands) -> EqBands {
        EqBands(
            hz60: sanitizeNumber(rawBands.hz60),
            hz230: max(autoEqMidrangeMinDb, sanitizeNumber(rawBands.hz230)),
            hz910: max(autoEqMidrangeMinDb, sanitizeNumber(rawBands.hz910)),
            hz3600: sanitizeNumber(rawBands.hz3600),
            hz14000: min(autoEqAirMaxDb, sanitizeNumber(rawBands.hz14000))
        )
    }

    /// Combines the active `ListeningProfile`, optional manual `TrackEqOverride`, and optional
    /// `TrackAudioAnalysisEqInput` into clamped 5-band gains and combined preamp dB
    /// (`basePreamp + manualPreamp + loudnessPreamp`).
    ///
    /// When `eqEnabled == false`, returns `.bypassed` (all bands `0 dB`, preamp `0 dB`, `isBypassed = true`).
    public static func computeEffectiveEq(
        profile: EqSettings?,
        trackOverride: EqSettings? = nil,
        analysis: TrackAudioAnalysisEqInput? = nil,
        eqEnabled: Bool = true,
        autoEqEnabled: Bool = false,
        loudnessNormalizationEnabled: Bool = false
    ) -> EffectiveEqResult {
        guard eqEnabled else {
            return .bypassed
        }

        let baseBands = profile?.bands ?? .flat
        let basePreamp = profile?.preampDb ?? 0

        let protectedAutoBands: EqBands
        if trackOverride == nil, autoEqEnabled, let analysis {
            protectedAutoBands = applyAutoEqProtection(analysis.autoEqBands)
        } else {
            protectedAutoBands = .flat
        }

        let perTrackBands = trackOverride?.bands ?? protectedAutoBands
        let perTrackManualPreamp = trackOverride?.preampDb ?? 0

        let loudnessPreamp: Double
        if loudnessNormalizationEnabled, let analysis {
            loudnessPreamp = computeLoudnessPreampDb(
                integratedLufs: analysis.integratedLufs,
                fallbackRecommendedPreampDb: analysis.recommendedPreampDb
            )
        } else {
            loudnessPreamp = 0
        }

        let combinedBands = EqBands(
            hz60: clampEqDb(baseBands.hz60 + perTrackBands.hz60),
            hz230: clampEqDb(baseBands.hz230 + perTrackBands.hz230),
            hz910: clampEqDb(baseBands.hz910 + perTrackBands.hz910),
            hz3600: clampEqDb(baseBands.hz3600 + perTrackBands.hz3600),
            hz14000: clampEqDb(baseBands.hz14000 + perTrackBands.hz14000)
        )
        let combinedPreamp = clampEqDb(basePreamp + perTrackManualPreamp + loudnessPreamp)

        return EffectiveEqResult(
            bands: combinedBands,
            preampDb: combinedPreamp,
            loudnessPreampDb: loudnessPreamp,
            appliedAutoEqBands: protectedAutoBands,
            isBypassed: false
        )
    }

    /// Converts a clamped gain in dB into a linear amplitude multiplier (`10^(dB / 20)`).
    public static func dbToLinearGain(_ db: Double) -> Double {
        pow(10.0, clampEqDb(db) / 20.0)
    }

    /// Returns `true` when every EQ band and preamp gain equals `0 dB`.
    public static func isFlatEq(_ settings: EqSettings) -> Bool {
        settings.preampDb == 0 &&
            settings.bands.hz60 == 0 &&
            settings.bands.hz230 == 0 &&
            settings.bands.hz910 == 0 &&
            settings.bands.hz3600 == 0 &&
            settings.bands.hz14000 == 0
    }

    // MARK: - Private Numeric Helpers

    private static func sanitizeNumber(_ value: Double) -> Double {
        value.isNaN ? 0 : value
    }

    private static func clampRange(_ value: Double, min minValue: Double, max maxValue: Double) -> Double {
        if value.isNaN {
            return 0
        }
        let clamped = Swift.max(minValue, Swift.min(maxValue, value))
        return clamped == 0 ? 0 : clamped
    }

    /// Matches JavaScript `Math.round(value * 10) / 10` (ties round toward +infinity)
    /// and normalizes `-0.0` to `+0.0`.
    private static func roundToTenth(_ value: Double) -> Double {
        guard value.isFinite else {
            return 0
        }
        let rounded = floor(value * 10.0 + 0.5) / 10.0
        return rounded == 0 ? 0 : rounded
    }
}
