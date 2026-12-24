import Foundation
import Observation

/// Coordinates native iOS 5-band EQ, `-11 LUFS` Loudness Normalization, per-track Auto-EQ,
/// `ListeningProfile` syncing (`GET`/`POST`/`PATCH`/`DELETE /api/eq/profiles`), per-track
/// `TrackAudioAnalysis` caching, and automatic `AudioRouteBinding` output switching across
/// Settings, Now Playing, and CarPlay.
///
/// Storage hygiene:
/// - Stores ONLY non-secret preferences (`eqEnabled`, `loudnessNormalizationEnabled`, `autoEqEnabled`,
///   `autoSwitchByOutputEnabled`, `activeProfileId`, cached `ListeningProfile` curves, custom
///   `AudioRouteBinding`s, and bounded `TrackAudioAnalysis` cache) scoped per `profileId` in
///   `UserDefaults` — zero credentials or Bearer tokens.
/// - Cleans up all in-memory state and per-profile preferences on Sign Out.
@MainActor
@Observable
public final class EqSettingsViewModel {
    private static let keyPrefix = "com.hum.ios.eq."
    private static let maxCachedAnalysisEntries = 256

    public private(set) var profiles: [ListeningProfile] = []
    public private(set) var activeProfileId: String?
    public private(set) var eqEnabled: Bool = true
    public private(set) var loudnessNormalizationEnabled: Bool = true
    public private(set) var autoEqEnabled: Bool = true
    public private(set) var autoSwitchByOutputEnabled: Bool = true
    public private(set) var customBindings: [AudioRouteBinding] = []
    public private(set) var currentRoute: AudioOutputRoute
    public private(set) var currentTrackId: String?
    public private(set) var currentTrackOverride: TrackEqOverride?
    public private(set) var currentTrackAnalysis: TrackAudioAnalysis?
    public private(set) var effectiveEq: EffectiveEqResult = .flat
    public private(set) var routeSwitchNotice: String?
    public private(set) var isLoading = false
    public private(set) var isSaving = false
    public private(set) var errorMessage: String?

    public let routeMonitor: AudioRouteMonitor

    private var api: HumEqAPIServicing?
    private let audioEngine: HumAudioEngine
    private let userDefaults: UserDefaults
    private let debounceNanoseconds: UInt64
    private let noticeDurationNanoseconds: UInt64
    private var activeAccountProfileId: String?

    private var analysisCache: [String: TrackAudioAnalysis] = [:]
    private var analysisCacheOrder: [String] = []
    private var trackOverrideCache: [String: TrackEqOverride] = [:]
    private var pendingPatchProfileId: String?
    private var pendingPatchCurve: EqSettings?
    private var didUserManuallyOverrideCurrentRoute = false

    private let patchDebounceTaskBox = CancellableTaskBox()
    private let trackFetchTaskBox = CancellableTaskBox()
    private let noticeDismissTaskBox = CancellableTaskBox()

    public init(
        audioEngine: HumAudioEngine,
        routeMonitor: AudioRouteMonitor? = nil,
        api: HumEqAPIServicing? = nil,
        profileId: String? = nil,
        userDefaults: UserDefaults = .standard,
        debounceNanoseconds: UInt64 = 400_000_000,
        noticeDurationNanoseconds: UInt64 = 3_500_000_000
    ) {
        let resolvedMonitor = routeMonitor ?? AudioRouteMonitor()
        self.audioEngine = audioEngine
        self.routeMonitor = resolvedMonitor
        self.api = api
        self.userDefaults = userDefaults
        self.debounceNanoseconds = debounceNanoseconds
        self.noticeDurationNanoseconds = noticeDurationNanoseconds
        self.currentRoute = resolvedMonitor.currentRoute

        resolvedMonitor.onRouteChanged = { [weak self] route in
            self?.handleRouteChanged(route)
        }

        if let profileId {
            configure(api: api, profileId: profileId)
        } else {
            applyEffectiveEqToEngine()
        }
    }

    // MARK: - Computed Properties

    public var activeProfile: ListeningProfile? {
        guard let activeProfileId else {
            return profiles.first
        }
        return profiles.first(where: { $0.id == activeProfileId }) ?? profiles.first
    }

    public var personalAndCustomProfiles: [ListeningProfile] {
        profiles.filter { !$0.isBuiltIn }
    }

    public var builtInProfiles: [ListeningProfile] {
        profiles.filter { $0.isBuiltIn }
    }

    public var allRouteBindings: [AudioRouteBinding] {
        customBindings + AudioRouteMatcher.defaultBindings(for: profiles)
    }

    public func bindings(forProfileId profileId: String) -> [AudioRouteBinding] {
        allRouteBindings.filter { $0.listeningProfileId == profileId }
    }

    public func customBindings(forProfileId profileId: String) -> [AudioRouteBinding] {
        customBindings.filter { $0.listeningProfileId == profileId }
    }

    public func hasCustomBinding(forProfileId profileId: String) -> Bool {
        customBindings.contains { $0.listeningProfileId == profileId }
    }

    public func isProfileMatchedForCurrentRoute(_ profileId: String) -> Bool {
        AudioRouteMatcher.match(
            route: currentRoute,
            bindings: allRouteBindings,
            profiles: profiles
        )?.id == profileId
    }

    // MARK: - Lifecycle & Configuration

    public func configure(api: HumEqAPIServicing?, profileId: String) {
        let profileChanged = activeAccountProfileId != profileId
        self.api = api

        if profileChanged {
            patchDebounceTaskBox.cancel()
            trackFetchTaskBox.cancel()
            noticeDismissTaskBox.cancel()
            pendingPatchProfileId = nil
            pendingPatchCurve = nil
            didUserManuallyOverrideCurrentRoute = false
            routeSwitchNotice = nil
            errorMessage = nil
            activeAccountProfileId = profileId
            restorePersistedState(forProfileId: profileId)
        }

        routeMonitor.startMonitoring()
        currentRoute = routeMonitor.currentRoute

        if let trackId = audioEngine.currentTrack?.id {
            handleTrackChanged(trackId: trackId)
        } else {
            applyEffectiveEqToEngine()
        }
    }

    /// Loads `ListeningProfile`s from `GET /api/eq/profiles`, updates local offline cache,
    /// reconciles the active profile, and applies automatic route matching when enabled.
    public func loadProfiles() async {
        guard let api else {
            applyEffectiveEqToEngine()
            return
        }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let loaded = try await api.listListeningProfiles()
            profiles = loaded
            persistCachedProfiles()
            reconcileActiveProfileSelection()

            if autoSwitchByOutputEnabled && !didUserManuallyOverrideCurrentRoute {
                applyRouteMatch(for: currentRoute, announce: false)
            } else {
                applyEffectiveEqToEngine()
            }
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Resets in-memory EQ state and clears per-profile `UserDefaults` on Sign Out or revocation.
    public func resetForSignOut(clearingProfileId profileId: String?) {
        patchDebounceTaskBox.cancel()
        trackFetchTaskBox.cancel()
        noticeDismissTaskBox.cancel()
        routeMonitor.stopMonitoring()

        let idToClear = profileId ?? activeAccountProfileId
        if let idToClear {
            clearPersistedState(forProfileId: idToClear)
        }

        api = nil
        activeAccountProfileId = nil
        profiles = []
        activeProfileId = nil
        customBindings = []
        currentTrackId = nil
        currentTrackOverride = nil
        currentTrackAnalysis = nil
        analysisCache.removeAll()
        analysisCacheOrder.removeAll()
        trackOverrideCache.removeAll()
        pendingPatchProfileId = nil
        pendingPatchCurve = nil
        didUserManuallyOverrideCurrentRoute = false
        routeSwitchNotice = nil
        errorMessage = nil
        eqEnabled = true
        loudnessNormalizationEnabled = true
        autoEqEnabled = true
        autoSwitchByOutputEnabled = true
        effectiveEq = .flat
        audioEngine.applyEqSettings(.flat)
    }

    // MARK: - Master Toggles

    public func setEqEnabled(_ enabled: Bool) {
        guard eqEnabled != enabled else { return }
        eqEnabled = enabled
        persistBool(enabled, suffix: "enabled")
        applyEffectiveEqToEngine()
    }

    public func setLoudnessNormalizationEnabled(_ enabled: Bool) {
        guard loudnessNormalizationEnabled != enabled else { return }
        loudnessNormalizationEnabled = enabled
        persistBool(enabled, suffix: "loudnessNormalization")
        applyEffectiveEqToEngine()
    }

    public func setAutoEqEnabled(_ enabled: Bool) {
        guard autoEqEnabled != enabled else { return }
        autoEqEnabled = enabled
        persistBool(enabled, suffix: "autoEq")
        applyEffectiveEqToEngine()
    }

    public func setAutoSwitchByOutputEnabled(_ enabled: Bool) {
        guard autoSwitchByOutputEnabled != enabled else { return }
        autoSwitchByOutputEnabled = enabled
        persistBool(enabled, suffix: "autoSwitchByOutput")

        if enabled {
            didUserManuallyOverrideCurrentRoute = false
            applyRouteMatch(for: currentRoute, announce: true)
        } else {
            clearRouteSwitchNotice()
        }
    }

    // MARK: - Profile Selection & Editing

    public func selectProfile(id: String, isManualSelection: Bool = true) {
        guard profiles.contains(where: { $0.id == id }) else {
            return
        }
        if isManualSelection {
            didUserManuallyOverrideCurrentRoute = true
        }
        if activeProfileId != id {
            activeProfileId = id
            persistString(id, suffix: "activeProfileId")
        }
        applyEffectiveEqToEngine()
    }

    /// Updates a single band or preamp on the active `ListeningProfile`, pushing live to
    /// `HumAudioEngine` immediately and debouncing `PATCH /api/eq/profiles/:id`.
    public func updateActiveProfileBand(_ band: EqBandKey, gainDb: Double) {
        guard let current = activeProfile else { return }
        var nextBands = current.bands
        nextBands[band] = roundToTenth(EffectiveEqCalculator.clampEqDb(gainDb))
        updateActiveProfileCurve(bands: nextBands, preampDb: current.preampDb)
    }

    public func updateActiveProfilePreamp(_ preampDb: Double) {
        guard let current = activeProfile else { return }
        let clamped = roundToTenth(EffectiveEqCalculator.clampEqDb(preampDb))
        updateActiveProfileCurve(bands: current.bands, preampDb: clamped)
    }

    public func updateActiveProfileCurve(bands: EqBands, preampDb: Double) {
        guard let current = activeProfile,
              let idx = profiles.firstIndex(where: { $0.id == current.id })
        else {
            return
        }

        let sanitizedBands = EqBands(
            hz60: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz60)),
            hz230: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz230)),
            hz910: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz910)),
            hz3600: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz3600)),
            hz14000: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz14000))
        )
        let sanitizedPreamp = roundToTenth(EffectiveEqCalculator.clampEqDb(preampDb))
        let updated = current.withUpdatedCurve(bands: sanitizedBands, preampDb: sanitizedPreamp)
        profiles[idx] = updated
        persistCachedProfiles()
        applyEffectiveEqToEngine()

        scheduleDebouncedProfilePatch(
            profileId: current.id,
            curve: EqSettings(bands: sanitizedBands, preampDb: sanitizedPreamp)
        )
    }

    /// Flushes any pending debounced `PATCH /api/eq/profiles/:id` immediately (e.g., on view disappear).
    public func flushPendingProfileSave() async {
        patchDebounceTaskBox.cancel()
        guard let profileId = pendingPatchProfileId,
              let curve = pendingPatchCurve
        else {
            return
        }
        pendingPatchProfileId = nil
        pendingPatchCurve = nil
        await performProfilePatch(profileId: profileId, curve: curve)
    }

    /// Resets the active `ListeningProfile` back to its canonical built-in or personal default curve
    /// (or flat for user-created custom profiles) and syncs with the server.
    public func resetActiveProfileToDefault() async {
        guard let current = activeProfile else { return }
        let target = ListeningProfile.defaultEqSettings(forProfileId: current.id)
        patchDebounceTaskBox.cancel()
        pendingPatchProfileId = nil
        pendingPatchCurve = nil

        if let idx = profiles.firstIndex(where: { $0.id == current.id }) {
            profiles[idx] = current.withUpdatedCurve(bands: target.bands, preampDb: target.preampDb)
            persistCachedProfiles()
        }
        applyEffectiveEqToEngine()
        await performProfilePatch(profileId: current.id, curve: target)
    }

    @discardableResult
    public func createCustomProfile(
        name: String,
        bands: EqBands,
        preampDb: Double
    ) async throws -> ListeningProfile {
        guard let api else {
            throw HumAPIError.offline(message: "Connect to your hum server to create a custom profile.")
        }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw HumAPIError.validation(message: "Enter a profile name.")
        }

        isSaving = true
        errorMessage = nil
        defer { isSaving = false }

        let sanitizedBands = EqBands(
            hz60: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz60)),
            hz230: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz230)),
            hz910: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz910)),
            hz3600: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz3600)),
            hz14000: roundToTenth(EffectiveEqCalculator.clampEqDb(bands.hz14000))
        )
        let sanitizedPreamp = roundToTenth(EffectiveEqCalculator.clampEqDb(preampDb))

        do {
            let created = try await api.createListeningProfile(
                CreateListeningProfileInput(
                    name: trimmed,
                    bands: sanitizedBands,
                    preampDb: sanitizedPreamp
                )
            )
            profiles.append(created)
            persistCachedProfiles()
            selectProfile(id: created.id, isManualSelection: true)
            return created
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
            throw apiError
        } catch {
            errorMessage = error.localizedDescription
            throw error
        }
    }

    public func deleteCustomProfile(id: String) async throws {
        guard let target = profiles.first(where: { $0.id == id }), !target.isBuiltIn else {
            return
        }
        guard let api else {
            throw HumAPIError.offline(message: "Connect to your hum server to delete a custom profile.")
        }

        isSaving = true
        errorMessage = nil
        defer { isSaving = false }

        do {
            try await api.deleteListeningProfile(id: id)
            profiles.removeAll { $0.id == id }
            customBindings.removeAll { $0.listeningProfileId == id }
            persistCachedProfiles()
            persistCustomBindings()

            if activeProfileId == id {
                activeProfileId = profiles.first(where: { $0.canonicalBuiltInId == "builtin-flat" })?.id
                    ?? profiles.first?.id
                if let activeProfileId {
                    persistString(activeProfileId, suffix: "activeProfileId")
                }
            }
            applyEffectiveEqToEngine()
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
            throw apiError
        } catch {
            errorMessage = error.localizedDescription
            throw error
        }
    }

    // MARK: - Output Route Binding & Auto-Switching

    /// Binds `profileId` permanently to the currently connected audio output route so connecting
    /// this device/output automatically activates `profileId` when Auto-Switch is enabled.
    public func bindProfileToCurrentOutput(profileId: String) {
        guard let profile = profiles.first(where: { $0.id == profileId }) else {
            return
        }
        let binding = AudioRouteMatcher.makeCustomBinding(
            for: currentRoute,
            listeningProfileId: profileId
        )
        customBindings.removeAll { AudioRouteMatcher.targetsSameRoute($0, binding) }
        customBindings.append(binding)
        persistCustomBindings()

        didUserManuallyOverrideCurrentRoute = false
        if activeProfileId != profileId {
            activeProfileId = profileId
            persistString(profileId, suffix: "activeProfileId")
        }
        applyEffectiveEqToEngine()
        showRouteSwitchNotice("Bound \(profile.name) to \(currentRoute.displayBadge)")
    }

    /// Removes all custom user output bindings for `profileId`.
    public func clearCustomBindings(forProfileId profileId: String) {
        let beforeCount = customBindings.count
        customBindings.removeAll { $0.listeningProfileId == profileId }
        if customBindings.count != beforeCount {
            persistCustomBindings()
        }
    }

    public func handleRouteChanged(_ route: AudioOutputRoute) {
        let didRouteChange = route != currentRoute
        currentRoute = route
        if didRouteChange {
            didUserManuallyOverrideCurrentRoute = false
        }
        guard autoSwitchByOutputEnabled else {
            return
        }
        applyRouteMatch(for: route, announce: true)
    }

    // MARK: - Per-Track Audio Analysis & Override Synchronization

    /// Called immediately whenever `HumAudioEngine`'s active `Track` changes (play, gapless advance,
    /// next/previous, CarPlay, Lock Screen, `hum` DJ). Applies cached analysis/override synchronously
    /// and fetches missing server analysis in the background without blocking playback start.
    public func handleTrackChanged(trackId: String?) {
        trackFetchTaskBox.cancel()
        currentTrackId = trackId

        guard let trackId else {
            currentTrackAnalysis = nil
            currentTrackOverride = nil
            applyEffectiveEqToEngine()
            return
        }

        currentTrackAnalysis = analysisCache[trackId]
        currentTrackOverride = trackOverrideCache[trackId]
        applyEffectiveEqToEngine()

        guard let api else {
            return
        }

        let needsAnalysisFetch = analysisCache[trackId] == nil
        let targetTrackId = trackId
        let task = Task { @MainActor [weak self] in
            let overrideResult: Result<TrackEqOverride?, Error>
            let resolvedAnalysis: TrackAudioAnalysis?

            if needsAnalysisFetch {
                async let overrideTask = api.getTrackEqOverride(trackId: targetTrackId)
                async let analysisTask = api.getTrackAudioAnalysis(trackId: targetTrackId)
                do {
                    overrideResult = .success(try await overrideTask)
                } catch {
                    overrideResult = .failure(error)
                }
                resolvedAnalysis = try? await analysisTask
            } else {
                do {
                    overrideResult = .success(try await api.getTrackEqOverride(trackId: targetTrackId))
                } catch {
                    overrideResult = .failure(error)
                }
                resolvedAnalysis = nil
            }

            guard let self, !Task.isCancelled else {
                return
            }

            if case let .success(fetchedOverride) = overrideResult {
                if let fetchedOverride {
                    self.trackOverrideCache[targetTrackId] = fetchedOverride
                } else {
                    self.trackOverrideCache.removeValue(forKey: targetTrackId)
                }
            }

            if let resolvedAnalysis {
                self.storeCachedAnalysis(resolvedAnalysis)
            }

            guard self.currentTrackId == targetTrackId else {
                return
            }
            self.currentTrackOverride = self.trackOverrideCache[targetTrackId]
            self.currentTrackAnalysis = self.analysisCache[targetTrackId]
            self.applyEffectiveEqToEngine()
        }
        trackFetchTaskBox.replace(with: task)
    }

    /// Seeds a known `TrackAudioAnalysis` directly into the bounded per-profile cache (helpful for
    /// offline bundle preloading or unit tests).
    public func cacheTrackAudioAnalysis(_ analysis: TrackAudioAnalysis) {
        storeCachedAnalysis(analysis)
        if currentTrackId == analysis.trackId {
            currentTrackAnalysis = analysis
            applyEffectiveEqToEngine()
        }
    }

    public func dismissRouteSwitchNotice() {
        clearRouteSwitchNotice()
    }

    // MARK: - Private DSP Push & Route Matching

    private func applyRouteMatch(for route: AudioOutputRoute, announce: Bool) {
        guard let matched = AudioRouteMatcher.match(
            route: route,
            bindings: allRouteBindings,
            profiles: profiles
        ) else {
            applyEffectiveEqToEngine()
            return
        }

        let changed = activeProfileId != matched.id
        activeProfileId = matched.id
        persistString(matched.id, suffix: "activeProfileId")
        applyEffectiveEqToEngine()

        if announce && changed {
            showRouteSwitchNotice("EQ switched to \(matched.name)")
        }
    }

    private func applyEffectiveEqToEngine() {
        let computed = EffectiveEqCalculator.computeEffectiveEq(
            profile: activeProfile?.eqSettings,
            trackOverride: currentTrackOverride?.eqSettings,
            analysis: currentTrackAnalysis?.eqInput,
            eqEnabled: eqEnabled,
            autoEqEnabled: autoEqEnabled,
            loudnessNormalizationEnabled: loudnessNormalizationEnabled
        )
        effectiveEq = computed
        audioEngine.applyEqSettings(computed)
    }

    private func reconcileActiveProfileSelection() {
        if let activeProfileId, profiles.contains(where: { $0.id == activeProfileId }) {
            return
        }
        let fallback = profiles.first(where: { $0.canonicalBuiltInId == "builtin-flat" })?.id
            ?? profiles.first?.id
        activeProfileId = fallback
        if let fallback {
            persistString(fallback, suffix: "activeProfileId")
        }
    }

    private func scheduleDebouncedProfilePatch(profileId: String, curve: EqSettings) {
        pendingPatchProfileId = profileId
        pendingPatchCurve = curve

        let delay = debounceNanoseconds
        let task = Task { @MainActor [weak self] in
            if delay > 0 {
                try? await Task.sleep(nanoseconds: delay)
            }
            guard let self, !Task.isCancelled else {
                return
            }
            self.pendingPatchProfileId = nil
            self.pendingPatchCurve = nil
            await self.performProfilePatch(profileId: profileId, curve: curve)
        }
        patchDebounceTaskBox.replace(with: task)
    }

    private func performProfilePatch(profileId: String, curve: EqSettings) async {
        guard let api else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }

        do {
            let saved = try await api.updateListeningProfile(
                id: profileId,
                patch: UpdateListeningProfilePatch(bands: curve.bands, preampDb: curve.preampDb)
            )
            if let idx = profiles.firstIndex(where: { $0.id == saved.id }) {
                profiles[idx] = saved
                persistCachedProfiles()
            }
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func showRouteSwitchNotice(_ message: String) {
        routeSwitchNotice = message
        let duration = noticeDurationNanoseconds
        let task = Task { @MainActor [weak self] in
            if duration > 0 {
                try? await Task.sleep(nanoseconds: duration)
            }
            guard let self, !Task.isCancelled else {
                return
            }
            if self.routeSwitchNotice == message {
                self.routeSwitchNotice = nil
            }
        }
        noticeDismissTaskBox.replace(with: task)
    }

    private func clearRouteSwitchNotice() {
        noticeDismissTaskBox.cancel()
        routeSwitchNotice = nil
    }

    // MARK: - Per-Profile Non-Secret Persistence

    private func storageKey(_ suffix: String, profileId: String? = nil) -> String? {
        guard let resolved = profileId ?? activeAccountProfileId, !resolved.isEmpty else {
            return nil
        }
        return "\(Self.keyPrefix)\(suffix).\(resolved)"
    }

    private func persistBool(_ value: Bool, suffix: String) {
        guard let key = storageKey(suffix) else { return }
        userDefaults.set(value, forKey: key)
    }

    private func persistString(_ value: String, suffix: String) {
        guard let key = storageKey(suffix) else { return }
        userDefaults.set(value, forKey: key)
    }

    private func persistCachedProfiles() {
        guard let key = storageKey("cachedProfiles"),
              let data = try? JSONEncoder().encode(profiles)
        else {
            return
        }
        userDefaults.set(data, forKey: key)
    }

    private func persistCustomBindings() {
        guard let key = storageKey("customBindings"),
              let data = try? JSONEncoder().encode(customBindings)
        else {
            return
        }
        userDefaults.set(data, forKey: key)
    }

    private func storeCachedAnalysis(_ analysis: TrackAudioAnalysis) {
        analysisCache[analysis.trackId] = analysis
        analysisCacheOrder.removeAll { $0 == analysis.trackId }
        analysisCacheOrder.append(analysis.trackId)
        while analysisCacheOrder.count > Self.maxCachedAnalysisEntries {
            let oldest = analysisCacheOrder.removeFirst()
            analysisCache.removeValue(forKey: oldest)
        }
        persistAnalysisCache()
    }

    private func persistAnalysisCache() {
        guard let key = storageKey("analysisCache") else { return }
        let ordered = analysisCacheOrder.compactMap { analysisCache[$0] }
        if let data = try? JSONEncoder().encode(ordered) {
            userDefaults.set(data, forKey: key)
        }
    }

    private func restorePersistedState(forProfileId profileId: String) {
        eqEnabled = readBool(suffix: "enabled", profileId: profileId, defaultValue: true)
        loudnessNormalizationEnabled = readBool(
            suffix: "loudnessNormalization",
            profileId: profileId,
            defaultValue: true
        )
        autoEqEnabled = readBool(suffix: "autoEq", profileId: profileId, defaultValue: true)
        autoSwitchByOutputEnabled = readBool(
            suffix: "autoSwitchByOutput",
            profileId: profileId,
            defaultValue: true
        )

        if let key = storageKey("activeProfileId", profileId: profileId) {
            activeProfileId = userDefaults.string(forKey: key)
        } else {
            activeProfileId = nil
        }

        if let key = storageKey("cachedProfiles", profileId: profileId),
           let data = userDefaults.data(forKey: key),
           let decoded = try? JSONDecoder().decode([ListeningProfile].self, from: data)
        {
            profiles = decoded
        } else {
            profiles = []
        }

        if let key = storageKey("customBindings", profileId: profileId),
           let data = userDefaults.data(forKey: key),
           let decoded = try? JSONDecoder().decode([AudioRouteBinding].self, from: data)
        {
            customBindings = decoded
        } else {
            customBindings = []
        }

        analysisCache.removeAll()
        analysisCacheOrder.removeAll()
        if let key = storageKey("analysisCache", profileId: profileId),
           let data = userDefaults.data(forKey: key),
           let decoded = try? JSONDecoder().decode([TrackAudioAnalysis].self, from: data)
        {
            for item in decoded.suffix(Self.maxCachedAnalysisEntries) {
                analysisCache[item.trackId] = item
                analysisCacheOrder.append(item.trackId)
            }
        }
        trackOverrideCache.removeAll()
        reconcileActiveProfileSelection()
    }

    private func clearPersistedState(forProfileId profileId: String) {
        let suffixes = [
            "enabled",
            "loudnessNormalization",
            "autoEq",
            "autoSwitchByOutput",
            "activeProfileId",
            "cachedProfiles",
            "customBindings",
            "analysisCache",
        ]
        for suffix in suffixes {
            if let key = storageKey(suffix, profileId: profileId) {
                userDefaults.removeObject(forKey: key)
            }
        }
    }

    private func readBool(suffix: String, profileId: String, defaultValue: Bool) -> Bool {
        guard let key = storageKey(suffix, profileId: profileId),
              userDefaults.object(forKey: key) != nil
        else {
            return defaultValue
        }
        return userDefaults.bool(forKey: key)
    }

    private func roundToTenth(_ value: Double) -> Double {
        let rounded = (value * 10.0).rounded() / 10.0
        return rounded == 0 ? 0 : rounded
    }
}
