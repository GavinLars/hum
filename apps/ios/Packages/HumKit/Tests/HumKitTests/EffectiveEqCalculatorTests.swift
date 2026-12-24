import Foundation
import XCTest
@testable import HumKit

final class EffectiveEqCalculatorTests: XCTestCase {
    func testCanonicalFiveBandDefinitionsAndQBandwidthConversion() {
        let defs = EffectiveEqCalculator.bandDefinitions
        XCTAssertEqual(defs.map(\.key), [.hz60, .hz230, .hz910, .hz3600, .hz14000])
        XCTAssertEqual(defs.map(\.frequencyHz), [60, 230, 910, 3600, 14000])
        XCTAssertEqual(defs.map(\.filterType), [.lowshelf, .peaking, .peaking, .peaking, .highshelf])
        XCTAssertEqual(defs[1].q, 1.1, accuracy: 0.0001)
        XCTAssertEqual(defs[2].q, 1.1, accuracy: 0.0001)
        XCTAssertEqual(defs[3].q, 1.1, accuracy: 0.0001)

        // BW = (2 / ln(2)) * asinh(1 / (2 * 1.1)) ~= 1.2701 octaves
        let bw = EffectiveEqCalculator.bandwidthOctaves(forQ: 1.1)
        XCTAssertEqual(Double(bw), 1.2701, accuracy: 0.01)
    }

    func testClampEqDbMatchesDomainEdgeCases() {
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(0), 0)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(-0.0), 0)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(-0.0).sign, .plus)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(6.5), 6.5)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(-12), -12)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(12), 12)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(18.5), 12)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(-25), -12)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(.infinity), 12)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(-.infinity), -12)
        XCTAssertEqual(EffectiveEqCalculator.clampEqDb(.nan), 0)
    }

    func testLoudnessNormalizationTargetsMinusElevenLufsClampedToMinusFourThroughPlusSixDb() {
        XCTAssertEqual(EffectiveEqCalculator.loudnessTargetLufs, -11.0, accuracy: 0.0001)
        XCTAssertEqual(EffectiveEqCalculator.autoEqPreampMinDb, -4.0, accuracy: 0.0001)
        XCTAssertEqual(EffectiveEqCalculator.autoEqPreampMaxDb, 6.0, accuracy: 0.0001)

        // Exact target -> 0 dB
        XCTAssertEqual(EffectiveEqCalculator.computeLoudnessPreampDb(integratedLufs: -11.0), 0.0)
        // Quiet track (-14.5 LUFS -> +3.5 dB)
        XCTAssertEqual(EffectiveEqCalculator.computeLoudnessPreampDb(integratedLufs: -14.5), 3.5, accuracy: 0.0001)
        // Loud track (-8.6 LUFS -> -2.4 dB)
        XCTAssertEqual(EffectiveEqCalculator.computeLoudnessPreampDb(integratedLufs: -8.6), -2.4, accuracy: 0.0001)
        // Very quiet master (-28 LUFS -> clamped to +6.0 dB)
        XCTAssertEqual(EffectiveEqCalculator.computeLoudnessPreampDb(integratedLufs: -28.0), 6.0, accuracy: 0.0001)
        // Very loud master (-5 LUFS -> clamped to -4.0 dB)
        XCTAssertEqual(EffectiveEqCalculator.computeLoudnessPreampDb(integratedLufs: -5.0), -4.0, accuracy: 0.0001)
        // Non-finite LUFS falls back safely to recommendedPreampDb clamped to [-4, +6]
        XCTAssertEqual(
            EffectiveEqCalculator.computeLoudnessPreampDb(integratedLufs: .nan, fallbackRecommendedPreampDb: 2.5),
            2.5,
            accuracy: 0.0001
        )
        XCTAssertEqual(
            EffectiveEqCalculator.computeLoudnessPreampDb(integratedLufs: .nan, fallbackRecommendedPreampDb: 12.0),
            6.0,
            accuracy: 0.0001
        )
    }

    func testAutoEqMidrangeFloorAndHighFrequencyAirCeiling() {
        let aggressiveRaw = EqBands(
            hz60: -3.2,
            hz230: -3.5,
            hz910: -2.4,
            hz3600: 2.8,
            hz14000: 3.5
        )
        let protected = EffectiveEqCalculator.applyAutoEqProtection(aggressiveRaw)
        XCTAssertEqual(protected.hz60, -3.2, accuracy: 0.0001)
        XCTAssertEqual(protected.hz230, -0.8, accuracy: 0.0001)
        XCTAssertEqual(protected.hz910, -0.8, accuracy: 0.0001)
        XCTAssertEqual(protected.hz3600, 2.8, accuracy: 0.0001)
        XCTAssertEqual(protected.hz14000, 1.5, accuracy: 0.0001)

        // Positive midrange & negative air values pass through untouched.
        let gentleRaw = EqBands(hz60: 1.5, hz230: 0.6, hz910: -0.4, hz3600: -1.0, hz14000: -1.2)
        let protectedGentle = EffectiveEqCalculator.applyAutoEqProtection(gentleRaw)
        XCTAssertEqual(protectedGentle, gentleRaw)
    }

    func testManualOverridePrecedenceAndCombinedClampingParityWithDomain() {
        let profile = EqSettings(
            bands: EqBands(hz60: 3, hz230: -1, hz910: 0.5, hz3600: 2, hz14000: 1.5),
            preampDb: -1.5
        )
        let analysis = TrackAudioAnalysisEqInput(
            integratedLufs: -16,
            recommendedPreampDb: 5,
            autoEqBands: EqBands(hz60: 2, hz230: 0.5, hz910: -0.5, hz3600: -1, hz14000: -1.5)
        )
        let manualOverride = EqSettings(
            bands: EqBands(hz60: -2, hz230: 1, hz910: 0, hz3600: 0.5, hz14000: 1),
            preampDb: -2
        )

        // 1. Auto-EQ ON + Loudness ON (no manual override)
        let autoResult = EffectiveEqCalculator.computeEffectiveEq(
            profile: profile,
            trackOverride: nil,
            analysis: analysis,
            eqEnabled: true,
            autoEqEnabled: true,
            loudnessNormalizationEnabled: true
        )
        XCTAssertEqual(
            autoResult.bands,
            EqBands(hz60: 5, hz230: -0.5, hz910: 0, hz3600: 1, hz14000: 0)
        )
        XCTAssertEqual(autoResult.preampDb, 3.5, accuracy: 0.0001)
        XCTAssertEqual(autoResult.loudnessPreampDb, 5.0, accuracy: 0.0001)
        XCTAssertFalse(autoResult.isBypassed)

        // 2. Manual TrackEqOverride takes precedence over Auto-EQ bands, while loudness preamp still layers.
        let overrideResult = EffectiveEqCalculator.computeEffectiveEq(
            profile: profile,
            trackOverride: manualOverride,
            analysis: analysis,
            eqEnabled: true,
            autoEqEnabled: true,
            loudnessNormalizationEnabled: true
        )
        XCTAssertEqual(
            overrideResult.bands,
            EqBands(hz60: 1, hz230: 0, hz910: 0.5, hz3600: 2.5, hz14000: 2.5)
        )
        XCTAssertEqual(overrideResult.preampDb, 1.5, accuracy: 0.0001)
        XCTAssertEqual(overrideResult.appliedAutoEqBands, .flat)

        // 3. Auto-EQ OFF + Loudness OFF falls back to ListeningProfile + flat.
        let profileOnly = EffectiveEqCalculator.computeEffectiveEq(
            profile: profile,
            trackOverride: nil,
            analysis: analysis,
            eqEnabled: true,
            autoEqEnabled: false,
            loudnessNormalizationEnabled: false
        )
        XCTAssertEqual(profileOnly.settings, profile)
        XCTAssertEqual(profileOnly.loudnessPreampDb, 0)

        // 4. Extreme combined bands & preamp clamp strictly to [-12, +12] with midrange floor applied.
        // Matches packages/domain/src/eq.test.ts line 327 exactly!
        let loudProfile = EqSettings(
            bands: EqBands(hz60: 11, hz230: -11, hz910: 0, hz3600: 11, hz14000: -11),
            preampDb: 9
        )
        let extremeAnalysis = TrackAudioAnalysisEqInput(
            integratedLufs: -16,
            recommendedPreampDb: 6,
            autoEqBands: EqBands(hz60: 3.5, hz230: -3.5, hz910: 0, hz3600: 3.5, hz14000: -3.5)
        )
        let clampedResult = EffectiveEqCalculator.computeEffectiveEq(
            profile: loudProfile,
            trackOverride: nil,
            analysis: extremeAnalysis,
            eqEnabled: true,
            autoEqEnabled: true,
            loudnessNormalizationEnabled: true
        )
        XCTAssertEqual(clampedResult.bands.hz60, 12, accuracy: 0.0001)
        XCTAssertEqual(clampedResult.bands.hz230, -11.8, accuracy: 0.0001)
        XCTAssertEqual(clampedResult.bands.hz910, 0, accuracy: 0.0001)
        XCTAssertEqual(clampedResult.bands.hz3600, 12, accuracy: 0.0001)
        XCTAssertEqual(clampedResult.bands.hz14000, -12, accuracy: 0.0001)
        XCTAssertEqual(clampedResult.preampDb, 12, accuracy: 0.0001)
    }

    func testBypassBehaviorLinearGainAndIsFlatEq() {
        let profile = EqSettings(
            bands: EqBands(hz60: 4, hz230: -2, hz910: 1, hz3600: 2.5, hz14000: 2),
            preampDb: -1.5
        )
        let analysis = TrackAudioAnalysisEqInput(
            integratedLufs: -18,
            recommendedPreampDb: 6,
            autoEqBands: EqBands(hz60: 2, hz230: -1, hz910: 0.5, hz3600: 1, hz14000: 2)
        )

        let bypassed = EffectiveEqCalculator.computeEffectiveEq(
            profile: profile,
            trackOverride: nil,
            analysis: analysis,
            eqEnabled: false,
            autoEqEnabled: true,
            loudnessNormalizationEnabled: true
        )
        XCTAssertTrue(bypassed.isBypassed)
        XCTAssertEqual(bypassed.bands, .flat)
        XCTAssertEqual(bypassed.preampDb, 0)
        XCTAssertEqual(bypassed.loudnessPreampDb, 0)
        XCTAssertTrue(bypassed.isFlat)

        XCTAssertEqual(EffectiveEqCalculator.dbToLinearGain(0), 1.0, accuracy: 0.000001)
        XCTAssertEqual(EffectiveEqCalculator.dbToLinearGain(-6), 0.501187, accuracy: 0.00001)
        XCTAssertEqual(EffectiveEqCalculator.dbToLinearGain(6), 1.995262, accuracy: 0.00001)
        XCTAssertEqual(
            EffectiveEqCalculator.dbToLinearGain(30),
            EffectiveEqCalculator.dbToLinearGain(12),
            accuracy: 0.000001
        )

        XCTAssertTrue(EffectiveEqCalculator.isFlatEq(.flat))
        XCTAssertFalse(EffectiveEqCalculator.isFlatEq(EqSettings(bands: .flat, preampDb: -0.5)))
        XCTAssertFalse(
            EffectiveEqCalculator.isFlatEq(
                EqSettings(bands: EqBands(hz60: 0.5, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0), preampDb: 0)
            )
        )
    }
}
