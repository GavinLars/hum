import Foundation
import Observation

/// View model powering Tab 4 (Offline & Settings):
/// - Persists local `AudioQualityTier` preferences (Streaming & Offline Download) via `UserDefaults`
///   and keeps `HumAudioEngine.audioQualityTier` synchronized.
/// - Loads and updates `FamilyMode` and `Hide Live Recordings` via `GET`/`PATCH /api/settings`.
/// - Reactively prunes `HumAudioEngine`'s active `PlaybackQueue` and notifies sibling view models
///   immediately whenever `FamilyMode` or `Hide Live Recordings` changes.
@MainActor
@Observable
public final class SettingsViewModel {
    public nonisolated static let streamingQualityStorageKey = "com.hum.ios.streamingAudioQualityTier"
    public nonisolated static let offlineQualityStorageKey = "com.hum.ios.offlineAudioQualityTier"
    public nonisolated static let playbackBackendStorageKey = "com.hum.ios.playbackBackendKind"

    public static let offlineQualityOptions: [AudioQualityTier] = [.high, .compact]

    public private(set) var settings: LibrarySettingsStatus?
    public private(set) var familyMode: Bool
    public private(set) var hideLiveRecordings = false
    public private(set) var streamingQuality: AudioQualityTier
    public private(set) var offlineQuality: AudioQualityTier
    public private(set) var playbackBackend: AudioPlaybackBackendKind
    public private(set) var isLoading = false
    public private(set) var isUpdatingFamilyMode = false
    public private(set) var isUpdatingHideLive = false
    public private(set) var errorMessage: String?

    /// Invoked whenever `FamilyMode` or `Hide Live Recordings` changes so Home, Library, and
    /// Playlists can reactively filter and refresh their views.
    public var onListeningFiltersChanged: (@MainActor (_ familyMode: Bool, _ hideLiveRecordings: Bool) -> Void)?

    private let api: HumBrowseAPIServicing
    private let audioEngine: HumAudioEngine
    private let userDefaults: UserDefaults

    public init(
        api: HumBrowseAPIServicing,
        audioEngine: HumAudioEngine,
        userDefaults: UserDefaults = .standard
    ) {
        self.api = api
        self.audioEngine = audioEngine
        self.userDefaults = userDefaults

        let savedStreaming = userDefaults.string(forKey: Self.streamingQualityStorageKey)
            .flatMap(AudioQualityTier.init(rawValue:)) ?? .high
        let savedOfflineRaw = userDefaults.string(forKey: Self.offlineQualityStorageKey)
            .flatMap(AudioQualityTier.init(rawValue:)) ?? .high
        let savedOffline: AudioQualityTier = Self.offlineQualityOptions.contains(savedOfflineRaw)
            ? savedOfflineRaw
            : .high
        let savedBackend = userDefaults.string(forKey: Self.playbackBackendStorageKey)
            .flatMap(AudioPlaybackBackendKind.init(rawValue:)) ?? .humEngine

        self.streamingQuality = savedStreaming
        self.offlineQuality = savedOffline
        self.playbackBackend = savedBackend
        self.familyMode = audioEngine.familyMode
        audioEngine.setAudioQualityTier(savedStreaming)
        if savedBackend != audioEngine.activeBackendKind {
            audioEngine.setPlaybackBackendKind(savedBackend)
        }
    }

    public func load() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let loaded = try await api.getSettings()
            applyServerSettings(loaded)
        } catch let apiError as HumAPIError {
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    public func setStreamingQuality(_ tier: AudioQualityTier) {
        guard streamingQuality != tier else { return }
        streamingQuality = tier
        userDefaults.set(tier.rawValue, forKey: Self.streamingQualityStorageKey)
        audioEngine.setAudioQualityTier(tier)
    }

    public func setOfflineQuality(_ tier: AudioQualityTier) {
        let resolved: AudioQualityTier = Self.offlineQualityOptions.contains(tier) ? tier : .high
        guard offlineQuality != resolved else { return }
        offlineQuality = resolved
        userDefaults.set(resolved.rawValue, forKey: Self.offlineQualityStorageKey)
    }

    public func setPlaybackBackend(_ kind: AudioPlaybackBackendKind) {
        guard playbackBackend != kind else { return }
        playbackBackend = kind
        userDefaults.set(kind.rawValue, forKey: Self.playbackBackendStorageKey)
        audioEngine.setPlaybackBackendKind(kind)
    }

    /// Syncs `FamilyMode` with `PATCH /api/settings` and reactively prunes the active `PlaybackQueue`
    /// and notifies sibling views immediately. Rolls back on server error.
    public func setFamilyMode(_ enabled: Bool) async {
        guard familyMode != enabled else { return }
        let previous = familyMode
        errorMessage = nil
        isUpdatingFamilyMode = true

        // Apply immediately so the active queue prunes fail-closed without waiting for network latency.
        familyMode = enabled
        audioEngine.setFamilyMode(enabled)
        onListeningFiltersChanged?(enabled, hideLiveRecordings)

        defer { isUpdatingFamilyMode = false }

        do {
            let updated = try await api.updateSettings(
                UpdateLibrarySettingsInput(familyMode: enabled)
            )
            applyServerSettings(updated)
        } catch let apiError as HumAPIError {
            familyMode = previous
            audioEngine.setFamilyMode(previous)
            onListeningFiltersChanged?(previous, hideLiveRecordings)
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            familyMode = previous
            audioEngine.setFamilyMode(previous)
            onListeningFiltersChanged?(previous, hideLiveRecordings)
            errorMessage = error.localizedDescription
        }
    }

    /// Syncs `Hide Live Recordings` with `PATCH /api/settings` and notifies sibling views.
    /// Rolls back on server error.
    public func setHideLiveRecordings(_ enabled: Bool) async {
        guard hideLiveRecordings != enabled else { return }
        let previous = hideLiveRecordings
        errorMessage = nil
        isUpdatingHideLive = true
        hideLiveRecordings = enabled
        onListeningFiltersChanged?(familyMode, enabled)

        defer { isUpdatingHideLive = false }

        do {
            let updated = try await api.updateSettings(
                UpdateLibrarySettingsInput(hideLiveRecordings: enabled)
            )
            applyServerSettings(updated)
        } catch let apiError as HumAPIError {
            hideLiveRecordings = previous
            onListeningFiltersChanged?(familyMode, previous)
            if !apiError.requiresReauthentication {
                errorMessage = apiError.localizedDescription
            }
        } catch {
            hideLiveRecordings = previous
            onListeningFiltersChanged?(familyMode, previous)
            errorMessage = error.localizedDescription
        }
    }

    private func applyServerSettings(_ status: LibrarySettingsStatus) {
        let changed = familyMode != status.familyMode || hideLiveRecordings != status.hideLiveRecordings
        settings = status
        familyMode = status.familyMode
        hideLiveRecordings = status.hideLiveRecordings
        audioEngine.setFamilyMode(status.familyMode)
        if changed {
            onListeningFiltersChanged?(status.familyMode, status.hideLiveRecordings)
        }
    }
}
