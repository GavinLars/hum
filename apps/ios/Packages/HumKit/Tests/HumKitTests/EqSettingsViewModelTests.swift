import Foundation
import XCTest
@testable import HumKit

private actor MockEqAPIService: HumEqAPIServicing {
    var profiles: [ListeningProfile]
    var overridesByTrackId: [String: TrackEqOverride] = [:]
    var analysesByTrackId: [String: TrackAudioAnalysis] = [:]
    private(set) var patchedCalls: [(id: String, patch: UpdateListeningProfilePatch)] = []
    private(set) var createdInputs: [CreateListeningProfileInput] = []
    private(set) var deletedIds: [String] = []

    init(profiles: [ListeningProfile]) {
        self.profiles = profiles
    }

    func setAnalysis(_ analysis: TrackAudioAnalysis, forTrackId trackId: String) {
        analysesByTrackId[trackId] = analysis
    }

    func setOverride(_ override: TrackEqOverride, forTrackId trackId: String) {
        overridesByTrackId[trackId] = override
    }

    func listListeningProfiles() async throws -> [ListeningProfile] {
        profiles
    }

    func createListeningProfile(_ input: CreateListeningProfileInput) async throws -> ListeningProfile {
        createdInputs.append(input)
        let created = ListeningProfile(
            id: "custom-\(createdInputs.count)",
            name: input.name,
            isBuiltIn: false,
            bands: input.bands,
            preampDb: input.preampDb,
            createdAt: "2026-12-24T06:00:00.000Z",
            updatedAt: "2026-12-24T06:00:00.000Z"
        )
        profiles.append(created)
        return created
    }

    func updateListeningProfile(
        id: String,
        patch: UpdateListeningProfilePatch
    ) async throws -> ListeningProfile {
        patchedCalls.append((id: id, patch: patch))
        guard let idx = profiles.firstIndex(where: { $0.id == id }) else {
            throw HumAPIError.notFound(message: "Not found")
        }
        let existing = profiles[idx]
        let updated = ListeningProfile(
            id: existing.id,
            name: patch.name ?? existing.name,
            isBuiltIn: existing.isBuiltIn,
            bands: patch.bands ?? existing.bands,
            preampDb: patch.preampDb ?? existing.preampDb,
            createdAt: existing.createdAt,
            updatedAt: "2026-12-24T06:05:00.000Z"
        )
        profiles[idx] = updated
        return updated
    }

    func deleteListeningProfile(id: String) async throws {
        deletedIds.append(id)
        profiles.removeAll { $0.id == id }
    }

    func getTrackEqOverride(trackId: String) async throws -> TrackEqOverride? {
        overridesByTrackId[trackId]
    }

    func upsertTrackEqOverride(
        trackId: String,
        input: UpsertTrackEqOverrideInput
    ) async throws -> TrackEqOverride {
        let saved = TrackEqOverride(
            trackId: trackId,
            bands: input.bands,
            preampDb: input.preampDb,
            updatedAt: "2026-12-24T06:05:00.000Z"
        )
        overridesByTrackId[trackId] = saved
        return saved
    }

    func deleteTrackEqOverride(trackId: String) async throws {
        overridesByTrackId.removeValue(forKey: trackId)
    }

    func getTrackAudioAnalysis(trackId: String) async throws -> TrackAudioAnalysis? {
        analysesByTrackId[trackId]
    }
}

@MainActor
private final class SpyEqBackend: QueuePlayerBackend {
    var onEvent: (@MainActor (QueuePlayerEvent) -> Void)?
    var currentDescriptor: QueuePlayerItemDescriptor?
    var prebufferedNextDescriptor: QueuePlayerItemDescriptor?
    var isPlaying = false
    var currentTimeSeconds: Double = 0
    var durationSeconds: Double = 0
    private(set) var appliedEqHistory: [EffectiveEqResult] = []

    func loadAndPlay(_ descriptor: QueuePlayerItemDescriptor, startAtSeconds _: Double?, autoPlay _: Bool) {
        currentDescriptor = descriptor
    }
    func setPrebufferedNext(_ descriptor: QueuePlayerItemDescriptor?) {
        prebufferedNextDescriptor = descriptor
    }
    func setPauseAtItemEnd(_: Bool) {}
    func play() { isPlaying = true }
    func pause() { isPlaying = false }
    func seek(toSeconds seconds: Double) { currentTimeSeconds = seconds }
    func stopAndClear() {
        currentDescriptor = nil
        prebufferedNextDescriptor = nil
        isPlaying = false
    }
    func handleAudioSessionInterruption(_: AudioInterruptionEvent) {}
    func applyEqSettings(_ settings: EffectiveEqResult) {
        appliedEqHistory.append(settings)
    }
}

@MainActor
final class EqSettingsViewModelTests: XCTestCase {
    private let ts = "2026-12-24T00:00:00.000Z"
    private var suiteName: String!
    private var defaults: UserDefaults!

    override func setUpWithError() throws {
        try super.setUpWithError()
        suiteName = "com.hum.tests.eq.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)!
    }

    override func tearDownWithError() throws {
        if let suiteName {
            defaults?.removePersistentDomain(forName: suiteName)
        }
        defaults = nil
        suiteName = nil
        try super.tearDownWithError()
    }

    private func sampleProfiles() -> [ListeningProfile] {
        [
            ListeningProfile(
                id: "builtin-flat",
                name: "Flat",
                isBuiltIn: true,
                bands: .flat,
                preampDb: 0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "builtin-phone-speaker",
                name: "Phone Speaker",
                isBuiltIn: true,
                bands: EqBands(hz60: -3.5, hz230: 2.0, hz910: 1.5, hz3600: 2.5, hz14000: 1.0),
                preampDb: -1.0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "personal-airpods-pro-3",
                name: "AirPods Pro 3",
                isBuiltIn: false,
                bands: EqBands(hz60: 1.0, hz230: -0.5, hz910: 0.5, hz3600: 1.2, hz14000: 1.8),
                preampDb: -1.5,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "personal-2009-mercedes-slk300",
                name: "2009 Mercedes SLK300",
                isBuiltIn: false,
                bands: EqBands(hz60: 2.5, hz230: -2.2, hz910: 1.5, hz3600: 2.4, hz14000: 1.5),
                preampDb: -2.0,
                createdAt: ts,
                updatedAt: ts
            ),
        ]
    }

    func testAppliesCombinedProfileLoudnessAndAutoEqOnTrackAndRouteChange() async throws {
        let spyBackend = SpyEqBackend()
        let engine = HumAudioEngine(backend: spyBackend)
        let routeMonitor = AudioRouteMonitor(routeProvider: {
            AudioOutputRoute(portType: .bluetoothA2DP, portName: "Gavin's AirPods Pro")
        })
        let mockApi = MockEqAPIService(profiles: sampleProfiles())
        await mockApi.setAnalysis(
            TrackAudioAnalysis(
                trackId: "trk-1",
                integratedLufs: -14.0,
                recommendedPreampDb: 3.0,
                autoEqBands: EqBands(hz60: 0.5, hz230: -2.0, hz910: -1.5, hz3600: 0.4, hz14000: 2.5),
                analyzedAt: ts,
                loudnessAnalyzed: true
            ),
            forTrackId: "trk-1"
        )
        await mockApi.setAnalysis(
            TrackAudioAnalysis(
                trackId: "trk-feature-only",
                integratedLufs: -18.0,
                recommendedPreampDb: 6.0,
                autoEqBands: EqBands(hz60: 2.0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0),
                analyzedAt: ts,
                loudnessAnalyzed: false
            ),
            forTrackId: "trk-feature-only"
        )

        let vm = EqSettingsViewModel(
            audioEngine: engine,
            routeMonitor: routeMonitor,
            api: mockApi,
            profileId: "default",
            userDefaults: defaults,
            debounceNanoseconds: 10_000_000,
            noticeDurationNanoseconds: 500_000_000
        )

        await vm.loadProfiles()
        // Auto-switch matched AirPods Pro 3 on initial route.
        XCTAssertEqual(vm.activeProfileId, "personal-airpods-pro-3")

        // Trigger track change -> fetches analysis and combines AirPods Pro 3 + -11 LUFS (+3.0 dB) + protected Auto-EQ.
        vm.handleTrackChanged(trackId: "trk-1")
        try await Task.sleep(nanoseconds: 50_000_000)

        // AirPods Pro 3: 60Hz +1.0, 230Hz -0.5, 910Hz +0.5, 3.6k +1.2, 14k +1.8, preamp -1.5
        // Protected Auto-EQ: 60Hz +0.5, 230Hz max(-0.8, -2.0) = -0.8, 910Hz max(-0.8, -1.5) = -0.8, 3.6k +0.4, 14k min(1.5, 2.5) = +1.5
        // Loudness preamp (-11 - (-14)) = +3.0 dB -> total preamp -1.5 + 3.0 = +1.5 dB
        XCTAssertEqual(engine.effectiveEq.bands.hz60, 1.5, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.bands.hz230, -1.3, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.bands.hz910, -0.3, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.bands.hz3600, 1.6, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.bands.hz14000, 3.3, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.preampDb, 1.5, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.loudnessPreampDb, 3.0, accuracy: 0.001)

        // Simulate connecting CarPlay -> immediately switches to 2009 Mercedes SLK300 + pushes to engine!
        routeMonitor.simulateRouteChange(AudioOutputRoute(portType: .carAudio, portName: "CarPlay"))
        XCTAssertEqual(vm.activeProfileId, "personal-2009-mercedes-slk300")
        XCTAssertEqual(vm.routeSwitchNotice, "EQ switched to 2009 Mercedes SLK300")
        // SLK300 60Hz (+2.5) + Auto-EQ (+0.5) = +3.0 dB; preamp (-2.0) + loudness (+3.0) = +1.0 dB
        XCTAssertEqual(engine.effectiveEq.bands.hz60, 3.0, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.preampDb, 1.0, accuracy: 0.001)

        // Feature-only row (loudnessAnalyzed == false) must NOT apply loudness or Auto-EQ!
        vm.handleTrackChanged(trackId: "trk-feature-only")
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(engine.effectiveEq.bands.hz60, 2.5, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.loudnessPreampDb, 0.0, accuracy: 0.001)
        XCTAssertEqual(engine.effectiveEq.preampDb, -2.0, accuracy: 0.001)

        // Bypassing master EQ pushes .bypassed immediately.
        vm.setEqEnabled(false)
        XCTAssertTrue(engine.effectiveEq.isBypassed)
        XCTAssertEqual(engine.effectiveEq.bands, .flat)
        XCTAssertEqual(engine.effectiveEq.preampDb, 0)
    }

    func testDisablingAutoSwitchPreservesManualSelectionAcrossRouteChanges() async {
        let engine = HumAudioEngine(backend: SpyEqBackend())
        let routeMonitor = AudioRouteMonitor(routeProvider: { .builtInSpeaker })
        let mockApi = MockEqAPIService(profiles: sampleProfiles())
        let vm = EqSettingsViewModel(
            audioEngine: engine,
            routeMonitor: routeMonitor,
            api: mockApi,
            profileId: "default",
            userDefaults: defaults,
            debounceNanoseconds: 10_000_000
        )

        await vm.loadProfiles()
        vm.setAutoSwitchByOutputEnabled(false)
        vm.selectProfile(id: "builtin-flat", isManualSelection: true)
        XCTAssertEqual(vm.activeProfileId, "builtin-flat")

        // Route changes to CarPlay and AirPods Pro must NOT override manual choice while disabled.
        routeMonitor.simulateRouteChange(AudioOutputRoute(portType: .carAudio, portName: "CarPlay"))
        XCTAssertEqual(vm.activeProfileId, "builtin-flat")
        XCTAssertNil(vm.routeSwitchNotice)

        routeMonitor.simulateRouteChange(AudioOutputRoute(portType: .bluetoothA2DP, portName: "Gavin's AirPods Pro"))
        XCTAssertEqual(vm.activeProfileId, "builtin-flat")

        // Re-enabling Auto-Switch immediately matches the current output.
        vm.setAutoSwitchByOutputEnabled(true)
        XCTAssertEqual(vm.activeProfileId, "personal-airpods-pro-3")
        XCTAssertEqual(vm.routeSwitchNotice, "EQ switched to AirPods Pro 3")
    }

    func testBindToCurrentOutputDebouncedPatchResetAndSignOutCleanup() async throws {
        let engine = HumAudioEngine(backend: SpyEqBackend())
        let dongleRoute = AudioOutputRoute(portType: .carAudio, portName: "Carlinkit-SLK")
        let routeMonitor = AudioRouteMonitor(routeProvider: { dongleRoute })
        let mockApi = MockEqAPIService(profiles: sampleProfiles())

        let vm = EqSettingsViewModel(
            audioEngine: engine,
            routeMonitor: routeMonitor,
            api: mockApi,
            profileId: "default",
            userDefaults: defaults,
            debounceNanoseconds: 25_000_000
        )

        await vm.loadProfiles()
        vm.bindProfileToCurrentOutput(profileId: "builtin-flat")
        XCTAssertEqual(vm.activeProfileId, "builtin-flat")
        XCTAssertTrue(vm.hasCustomBinding(forProfileId: "builtin-flat"))

        // Switch away to AirPods Pro and back to dongle -> custom binding wins!
        routeMonitor.simulateRouteChange(AudioOutputRoute(portType: .bluetoothA2DP, portName: "Gavin's AirPods Pro"))
        XCTAssertEqual(vm.activeProfileId, "personal-airpods-pro-3")
        routeMonitor.simulateRouteChange(dongleRoute)
        XCTAssertEqual(vm.activeProfileId, "builtin-flat")

        // Live band edit updates engine immediately and debounces PATCH.
        vm.updateActiveProfileBand(.hz60, gainDb: 3.2)
        XCTAssertEqual(engine.effectiveEq.bands.hz60, 3.2, accuracy: 0.001)
        let patchDeadline = Date().addingTimeInterval(1.0)
        var patches = await mockApi.patchedCalls
        while patches.isEmpty && Date() < patchDeadline {
            try await Task.sleep(nanoseconds: 15_000_000)
            patches = await mockApi.patchedCalls
        }
        XCTAssertEqual(patches.count, 1)
        XCTAssertEqual(patches.first?.id, "builtin-flat")
        XCTAssertEqual(patches.first?.patch.bands?.hz60 ?? 0, 3.2, accuracy: 0.001)

        // Reset restores builtin-flat to 0 dB.
        await vm.resetActiveProfileToDefault()
        XCTAssertEqual(engine.effectiveEq.bands.hz60, 0, accuracy: 0.001)

        // Create and delete custom profile.
        let created = try await vm.createCustomProfile(
            name: "Late Night IEMs",
            bands: EqBands(hz60: 1.0, hz230: 0, hz910: 0.5, hz3600: 1.0, hz14000: 0.5),
            preampDb: -0.5
        )
        XCTAssertEqual(vm.activeProfileId, created.id)
        try await vm.deleteCustomProfile(id: created.id)
        XCTAssertFalse(vm.profiles.contains(where: { $0.id == created.id }))

        // Sign out cleans up persisted defaults and resets engine.
        vm.resetForSignOut(clearingProfileId: "default")
        XCTAssertTrue(vm.profiles.isEmpty)
        XCTAssertTrue(vm.customBindings.isEmpty)
        XCTAssertNil(defaults.data(forKey: "com.hum.ios.eq.customBindings.default"))
        XCTAssertEqual(engine.effectiveEq, .flat)
    }
}
