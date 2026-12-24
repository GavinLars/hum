import Foundation
import HumKit
import Observation
import UIKit

/// Root authentication, AccountSession, and native Offline subsystem controller for the iOS NativeClient.
/// Persists `{ serverURL, bearerToken, profile }` in Keychain (`KeychainSessionStore`) so users
/// sign in once and resume directly into the app across cold launches, background audio, offline
/// downloads, and CarPlay.
@MainActor
@Observable
final class AppSessionController {
    /// Process-wide singleton container shared between the iPhone `UIWindowScene` and the
    /// CarPlay `CPTemplateApplicationScene` so Keychain `AccountSession`, `HumAPIClient`,
    /// `HumAudioEngine`, `OfflineStore`, `OfflineDownloadManager`, `OfflineSyncCoordinator`,
    /// and `ArtworkCache` remain 100% synchronized regardless of which scene launches first.
    static let shared = AppSessionController()

    enum SessionState {
        case bootstrapping
        case unauthenticated(notice: String?)
        case authenticated(session: StoredAccountSession, client: HumAPIClient)
        case offlineCached(session: StoredAccountSession, client: HumAPIClient, notice: String)
    }

    private static let lastKnownFamilyModeKeyPrefix = "com.hum.ios.lastKnownFamilyMode."

    private(set) var state: SessionState = .bootstrapping
    private(set) var bootstrappingSession: StoredAccountSession?
    private(set) var isSubmitting = false
    private(set) var errorMessage: String?
    private(set) var lastUpdatedTrack: Track?
    private(set) var trackUpdateVersion: UInt64 = 0

    let audioEngine: HumAudioEngine
    let artworkCache: ArtworkCache
    let eqViewModel: EqSettingsViewModel
    private(set) var offlineStore: OfflineStore?
    private(set) var offlineDownloadManager: OfflineDownloadManager?
    private(set) var offlineSyncCoordinator: OfflineSyncCoordinator?
    var defaultServerURL: String

    private let sessionStore: AccountSessionStore
    private let urlSession: URLSession
    private let userDefaults: UserDefaults
    private var hasBootstrapped = false
    private var inFlightBootstrapTask: Task<Void, Never>?
    private var activeOfflineProfileId: String?

    init(
        sessionStore: AccountSessionStore = KeychainSessionStore(),
        urlSession: URLSession = .shared,
        userDefaults: UserDefaults = .standard,
        defaultServerURL: String? = nil,
        audioEngine: HumAudioEngine? = nil,
        artworkCache: ArtworkCache = ArtworkCache()
    ) {
        self.sessionStore = sessionStore
        self.urlSession = urlSession
        self.userDefaults = userDefaults
        self.defaultServerURL = defaultServerURL ?? Self.resolveConfiguredDefaultServerURL()
        if let audioEngine {
            self.audioEngine = audioEngine
        } else {
            let savedBackend = userDefaults.string(forKey: SettingsViewModel.playbackBackendStorageKey)
                .flatMap(AudioPlaybackBackendKind.init(rawValue:)) ?? .humEngine
            self.audioEngine = HumAudioEngine(backendKind: savedBackend)
        }
        self.artworkCache = artworkCache
        let eqVM = EqSettingsViewModel(
            audioEngine: self.audioEngine,
            userDefaults: userDefaults
        )
        self.eqViewModel = eqVM
        self.audioEngine.onCurrentTrackChanged = { [weak eqVM] track in
            eqVM?.handleTrackChanged(trackId: track?.id)
        }
    }

    var activeSession: StoredAccountSession? {
        switch state {
        case let .authenticated(session, _),
             let .offlineCached(session, _, _):
            return session
        case .bootstrapping:
            return bootstrappingSession
        case .unauthenticated:
            return nil
        }
    }

    var activeClient: HumAPIClient? {
        switch state {
        case let .authenticated(_, client),
             let .offlineCached(_, client, _):
            return client
        case .bootstrapping, .unauthenticated:
            return nil
        }
    }

    var isSignedIn: Bool {
        activeSession != nil
    }

    var isOfflineSession: Bool {
        if case .offlineCached = state {
            return true
        }
        return false
    }

    /// Synchronously primes the Keychain `AccountSession` and local `OfflineStore` (if a session is
    /// already stored) so CarPlay cold launches in cellular dead zones can browse and play local
    /// `OfflineBundle`s immediately without waiting for network verification.
    @discardableResult
    func primeStoredSessionSynchronouslyIfNeeded() -> StoredAccountSession? {
        if let existing = activeSession {
            return existing
        }
        guard let stored = try? sessionStore.load() else {
            return nil
        }
        defaultServerURL = stored.serverURL.absoluteString
        bootstrappingSession = stored
        let client = makeAuthenticatedClient(serverURL: stored.serverURL, bearerToken: stored.bearerToken)
        activateOfflineSubsystems(
            profileId: stored.profile.id,
            bearerToken: stored.bearerToken,
            client: client
        )
        return stored
    }

    /// Cold-start AccountSession bootstrap (coalesced across iPhone and CarPlay scenes):
    /// - No Keychain session -> `.unauthenticated`
    /// - Valid Keychain session -> mounts local `OfflineStore` immediately, then verifies with server
    /// - Server reachable -> refreshes Profile and enters `.authenticated`
    /// - Server unreachable/offline -> preserves Keychain + local `OfflineStore` and enters `.offlineCached`
    /// - Server reports session revoked / unauthenticated -> wipes Keychain + offline files and returns to `.unauthenticated`
    func bootstrap(force: Bool = false) async {
        if let existingTask = inFlightBootstrapTask {
            await existingTask.value
            if !force {
                return
            }
        }
        if hasBootstrapped && !force {
            return
        }

        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.performBootstrap()
        }
        inFlightBootstrapTask = task
        await task.value
        inFlightBootstrapTask = nil
    }

    private func performBootstrap() async {
        hasBootstrapped = true
        errorMessage = nil

        let stored: StoredAccountSession?
        do {
            stored = try sessionStore.load()
        } catch {
            try? sessionStore.clear()
            bootstrappingSession = nil
            state = .unauthenticated(
                notice: "Your saved session could not be restored. Please sign in again."
            )
            return
        }

        guard let stored else {
            bootstrappingSession = nil
            state = .unauthenticated(notice: nil)
            return
        }

        defaultServerURL = stored.serverURL.absoluteString
        bootstrappingSession = stored
        state = .bootstrapping

        // Mount OfflineStore + AudioEngine resolver synchronously before hitting the network so
        // CarPlay and iPhone Offline tabs work instantaneously even in cellular dead zones.
        let client = makeAuthenticatedClient(serverURL: stored.serverURL, bearerToken: stored.bearerToken)
        activateOfflineSubsystems(
            profileId: stored.profile.id,
            bearerToken: stored.bearerToken,
            client: client
        )

        await verifyStoredSession(stored, client: client)
    }

    /// Re-verifies an offline-cached session once connectivity returns and flushes pending offline mutations.
    func retryConnection() async {
        switch state {
        case let .offlineCached(session, client, _),
             let .authenticated(session, client):
            errorMessage = nil
            await verifyStoredSession(session, client: client)
        case .bootstrapping, .unauthenticated:
            await bootstrap(force: true)
        }
    }

    /// Updates a Track's `Preference` (`liked` / `neutral` / `disliked`), syncing directly to the
    /// server when online or queueing durably into `OfflineMutationOutbox` when offline, and
    /// broadcasting the updated Track across both iPhone and CarPlay scenes.
    @discardableResult
    func setTrackPreference(track: Track, preference: Preference) async -> Track {
        let shouldAttemptNetwork = activeClient != nil
            && !isOfflineSession
            && (offlineSyncCoordinator?.isOnline ?? true)

        if shouldAttemptNetwork, let client = activeClient {
            do {
                let updated = try await client.setTrackPreference(trackId: track.id, preference: preference)
                try? offlineStore?.updateCachedTrack(updated)
                audioEngine.updateTrack(updated)
                offlineDownloadManager?.refreshSnapshotFromStore()
                publishTrackUpdate(updated)
                return updated
            } catch {
                guard case .retryWithBackoff = OfflineSyncClassifier.classify(error) else {
                    return track
                }
            }
        }

        if let sync = offlineSyncCoordinator {
            let optimistic = await sync.enqueuePreference(track: track, preference: preference)
            audioEngine.updateTrack(optimistic)
            offlineDownloadManager?.refreshSnapshotFromStore()
            publishTrackUpdate(optimistic)
            return optimistic
        }

        return track
    }

    /// Publishes an externally updated `Track` snapshot so both iPhone views and CarPlay stay aligned.
    func publishTrackUpdate(_ updated: Track) {
        lastUpdatedTrack = updated
        trackUpdateVersion &+= 1
    }

    /// Probes `/api/health` on the user-entered server URL before signing in.
    func checkServerHealth(serverURLRaw: String) async throws -> ServerHealthResponse {
        let serverURL = try ServerURLValidator.normalize(serverURLRaw)
        let probeClient = HumAPIClient(baseURL: serverURL, urlSession: urlSession)
        return try await probeClient.health()
    }

    /// Signs in with username + password, persists the Bearer AccountSession in Keychain,
    /// activates the profile's `OfflineStore`, and transitions to `.authenticated`.
    func signIn(serverURLRaw: String, username: String, password: String) async {
        errorMessage = nil
        isSubmitting = true
        defer { isSubmitting = false }

        do {
            let serverURL = try ServerURLValidator.normalize(serverURLRaw)
            let trimmedUsername = username.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedUsername.isEmpty else {
                errorMessage = "Enter your username."
                return
            }
            guard !password.isEmpty else {
                errorMessage = "Enter your password."
                return
            }

            let tempClient = HumAPIClient(baseURL: serverURL, urlSession: urlSession)
            let response = try await tempClient.login(
                LoginInput(
                    username: trimmedUsername,
                    password: password,
                    deviceLabel: Self.defaultDeviceLabel(),
                    includeToken: true
                )
            )
            try persistAndActivateSession(serverURL: serverURL, response: response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Creates a new member account using an admin-generated InviteCode, persists the
    /// Bearer AccountSession in Keychain, and transitions to `.authenticated`.
    func register(
        serverURLRaw: String,
        inviteCode: String,
        username: String,
        displayName: String,
        password: String
    ) async {
        errorMessage = nil
        isSubmitting = true
        defer { isSubmitting = false }

        do {
            let serverURL = try ServerURLValidator.normalize(serverURLRaw)
            let trimmedInvite = inviteCode.trimmingCharacters(in: .whitespacesAndNewlines)
            let trimmedUsername = username.trimmingCharacters(in: .whitespacesAndNewlines)
            let trimmedDisplayName = displayName.trimmingCharacters(in: .whitespacesAndNewlines)

            guard trimmedInvite.count >= 6 else {
                errorMessage = "Enter a valid invite code (at least 6 characters)."
                return
            }
            guard trimmedUsername.count >= 3 else {
                errorMessage = "Username must be at least 3 characters."
                return
            }
            guard !trimmedDisplayName.isEmpty else {
                errorMessage = "Enter a display name."
                return
            }
            guard password.count >= 8 else {
                errorMessage = "Password must be at least 8 characters."
                return
            }

            let tempClient = HumAPIClient(baseURL: serverURL, urlSession: urlSession)
            let response = try await tempClient.register(
                RegisterAccountInput(
                    inviteCode: trimmedInvite,
                    username: trimmedUsername,
                    displayName: trimmedDisplayName,
                    password: password,
                    deviceLabel: Self.defaultDeviceLabel(),
                    includeToken: true
                )
            )
            try persistAndActivateSession(serverURL: serverURL, response: response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Revokes the active server session (best-effort), tears down playback/downloads, removes all
    /// offline storage for the signed-out profile, and clears Keychain locally.
    func signOut() async {
        errorMessage = nil
        let activeClient: HumAPIClient?
        let signedOutProfileId: String?
        switch state {
        case let .authenticated(session, client),
             let .offlineCached(session, client, _):
            activeClient = client
            signedOutProfileId = session.profile.id
        case .bootstrapping, .unauthenticated:
            activeClient = nil
            signedOutProfileId = activeOfflineProfileId
        }

        tearDownOfflineSubsystems(removeStorageForProfileId: signedOutProfileId)
        eqViewModel.resetForSignOut(clearingProfileId: signedOutProfileId)
        audioEngine.resetForSignOut()
        await artworkCache.clearAll()
        await artworkCache.setOfflineResolver(nil)
        await HeroFocalPointDetector.shared.clearCache()
        bootstrappingSession = nil

        if let activeClient {
            _ = try? await activeClient.logout()
        }
        try? sessionStore.clear()
        state = .unauthenticated(notice: nil)
    }

    /// Persists the active profile's `FamilyMode` flag locally so cold launches in Airplane Mode
    /// restore fail-closed `FamilyMode` protection before reaching the server.
    func rememberFamilyMode(_ enabled: Bool, forProfileId profileId: String) {
        userDefaults.set(enabled, forKey: Self.lastKnownFamilyModeKeyPrefix + profileId)
    }

    /// Invoked when the app returns to foreground so background-suspended `SleepTimer` countdowns,
    /// Lock Screen Now Playing metadata, and queued offline mutations synchronize immediately.
    func handleSceneDidBecomeActive() {
        audioEngine.syncOnForegroundResume()
        eqViewModel.routeMonitor.refreshCurrentRoute(notifyIfUnchanged: false)
        offlineDownloadManager?.refreshSnapshotFromStore()
        offlineSyncCoordinator?.handleForegroundResume()
    }

    func clearError() {
        errorMessage = nil
    }

    // MARK: - Private Helpers

    private func verifyStoredSession(
        _ stored: StoredAccountSession,
        client existingClient: HumAPIClient? = nil
    ) async {
        let client = existingClient ?? makeAuthenticatedClient(
            serverURL: stored.serverURL,
            bearerToken: stored.bearerToken
        )

        do {
            let authStatus = try await client.getCurrentAccount()
            switch authStatus {
            case let .authenticated(_, effectiveProfile, _):
                let refreshed = StoredAccountSession(
                    serverURL: stored.serverURL,
                    bearerToken: stored.bearerToken,
                    profile: effectiveProfile
                )
                try? sessionStore.save(refreshed)
                bootstrappingSession = nil
                activateOfflineSubsystems(
                    profileId: refreshed.profile.id,
                    bearerToken: refreshed.bearerToken,
                    client: client
                )
                state = .authenticated(session: refreshed, client: client)
                await syncAudioSettings(using: client, profileId: refreshed.profile.id)
                _ = await offlineSyncCoordinator?.flushPendingMutations(ignoreBackoff: true)

            case .unauthenticated, .needsAdminSetup:
                bootstrappingSession = nil
                tearDownOfflineSubsystems(removeStorageForProfileId: stored.profile.id)
                eqViewModel.resetForSignOut(clearingProfileId: stored.profile.id)
                audioEngine.resetForSignOut()
                await artworkCache.clearAll()
                await artworkCache.setOfflineResolver(nil)
                await HeroFocalPointDetector.shared.clearCache()
                try? sessionStore.clear()
                state = .unauthenticated(
                    notice: "Your session has expired or was signed out. Please sign in again."
                )
            }
        } catch let apiError as HumAPIError {
            bootstrappingSession = nil
            if apiError.isOfflineOrTransient {
                // Keep valid Keychain session and local OfflineStore intact so offline playback works seamlessly.
                activateOfflineSubsystems(
                    profileId: stored.profile.id,
                    bearerToken: stored.bearerToken,
                    client: client
                )
                state = .offlineCached(
                    session: stored,
                    client: client,
                    notice: apiError.localizedDescription
                )
            } else if apiError.requiresReauthentication {
                tearDownOfflineSubsystems(removeStorageForProfileId: stored.profile.id)
                eqViewModel.resetForSignOut(clearingProfileId: stored.profile.id)
                audioEngine.resetForSignOut()
                await artworkCache.clearAll()
                await artworkCache.setOfflineResolver(nil)
                await HeroFocalPointDetector.shared.clearCache()
                try? sessionStore.clear()
                state = .unauthenticated(notice: apiError.localizedDescription)
            } else {
                activateOfflineSubsystems(
                    profileId: stored.profile.id,
                    bearerToken: stored.bearerToken,
                    client: client
                )
                state = .offlineCached(
                    session: stored,
                    client: client,
                    notice: apiError.localizedDescription
                )
            }
        } catch {
            bootstrappingSession = nil
            activateOfflineSubsystems(
                profileId: stored.profile.id,
                bearerToken: stored.bearerToken,
                client: client
            )
            state = .offlineCached(
                session: stored,
                client: client,
                notice: error.localizedDescription
            )
        }
    }

    private func persistAndActivateSession(
        serverURL: URL,
        response: AuthSessionResponse
    ) throws {
        guard let token = response.token, !token.isEmpty else {
            throw HumAPIError.unexpectedResponse(
                statusCode: 200,
                message: "Server did not return a session token. Verify your hum server is running v8."
            )
        }

        let stored = StoredAccountSession(
            serverURL: serverURL,
            bearerToken: token,
            profile: response.effectiveProfile
        )
        try sessionStore.save(stored)
        defaultServerURL = serverURL.absoluteString

        let client = makeAuthenticatedClient(serverURL: serverURL, bearerToken: token)
        bootstrappingSession = nil
        activateOfflineSubsystems(
            profileId: stored.profile.id,
            bearerToken: token,
            client: client
        )
        state = .authenticated(session: stored, client: client)
        Task { [weak self] in
            await self?.syncAudioSettings(using: client, profileId: stored.profile.id)
            _ = await self?.offlineSyncCoordinator?.flushPendingMutations(ignoreBackoff: true)
        }
    }

    private func activateOfflineSubsystems(
        profileId: String,
        bearerToken: String,
        client: HumAPIClient
    ) {
        // Restore persisted FamilyMode immediately before any offline playback can begin.
        let persistedFamilyMode = userDefaults.bool(forKey: Self.lastKnownFamilyModeKeyPrefix + profileId)
        audioEngine.setFamilyMode(persistedFamilyMode)
        eqViewModel.configure(api: client, profileId: profileId)

        if activeOfflineProfileId == profileId,
           let existingStore = offlineStore,
           let existingSync = offlineSyncCoordinator
        {
            existingSync.updateSyncClient(client)
            audioEngine.configure(
                apiService: client,
                bearerToken: bearerToken,
                offlineResolver: existingStore
            )
            wireDeferredPlayEvents(to: existingSync)
            return
        }

        tearDownOfflineSubsystems(removeStorageForProfileId: nil)

        if let store = try? OfflineStore(profileId: profileId) {
            let downloadManager = OfflineDownloadManager(store: store, api: client)
            downloadManager.onOfflineMediaUpdated = { [weak self] in
                self?.audioEngine.refreshOfflineMediaAvailability()
            }
            downloadManager.onSessionRevoked = { [weak self] in
                self?.handleSessionRevoked()
            }

            let syncCoordinator = OfflineSyncCoordinator(
                profileId: profileId,
                store: store,
                syncClient: client
            )
            syncCoordinator.onConnectivityRestored = { [weak self] in
                guard let self else { return }
                if case .offlineCached = self.state {
                    await self.retryConnection()
                }
            }
            syncCoordinator.onTrackSynced = { [weak self] updatedTrack in
                guard let self else { return }
                self.audioEngine.updateTrack(updatedTrack)
                self.offlineDownloadManager?.refreshSnapshotFromStore()
                self.publishTrackUpdate(updatedTrack)
            }
            syncCoordinator.startMonitoring()

            self.offlineStore = store
            self.offlineDownloadManager = downloadManager
            self.offlineSyncCoordinator = syncCoordinator
            self.activeOfflineProfileId = profileId

            let sharedArtworkCache = self.artworkCache
            Task {
                await sharedArtworkCache.setOfflineResolver(store)
            }

            audioEngine.configure(
                apiService: client,
                bearerToken: bearerToken,
                offlineResolver: store
            )
            wireDeferredPlayEvents(to: syncCoordinator)
        } else {
            audioEngine.configure(apiService: client, bearerToken: bearerToken, offlineResolver: nil)
        }
    }

    private func wireDeferredPlayEvents(to syncCoordinator: OfflineSyncCoordinator) {
        audioEngine.onDeferredPlayEvent = { event in
            await syncCoordinator.enqueuePlayEvent(event)
        }
    }

    private func tearDownOfflineSubsystems(removeStorageForProfileId profileIdToWipe: String?) {
        audioEngine.onDeferredPlayEvent = nil
        audioEngine.setOfflineResolver(nil)
        offlineSyncCoordinator?.stopMonitoring()
        offlineDownloadManager?.cancelAllAndInvalidate()
        offlineSyncCoordinator = nil
        offlineDownloadManager = nil
        offlineStore = nil
        activeOfflineProfileId = nil

        if let profileIdToWipe {
            try? OfflineStore.removeProfileStorage(profileId: profileIdToWipe)
            userDefaults.removeObject(forKey: Self.lastKnownFamilyModeKeyPrefix + profileIdToWipe)
        }
    }

    private func syncAudioSettings(using client: HumAPIClient, profileId: String) async {
        if let settings = try? await client.getSettings() {
            rememberFamilyMode(settings.familyMode, forProfileId: profileId)
            audioEngine.setFamilyMode(settings.familyMode)
        }
        await eqViewModel.loadProfiles()
    }

    private func makeAuthenticatedClient(serverURL: URL, bearerToken: String) -> HumAPIClient {
        HumAPIClient(
            baseURL: serverURL,
            bearerToken: bearerToken,
            urlSession: urlSession,
            sessionStore: sessionStore,
            onSessionRevoked: { [weak self] in
                await MainActor.run {
                    self?.handleSessionRevoked()
                }
            }
        )
    }

    private func handleSessionRevoked() {
        let revokedProfileId = activeOfflineProfileId
        bootstrappingSession = nil
        tearDownOfflineSubsystems(removeStorageForProfileId: revokedProfileId)
        eqViewModel.resetForSignOut(clearingProfileId: revokedProfileId)
        audioEngine.resetForSignOut()
        try? sessionStore.clear()
        let sharedArtworkCache = artworkCache
        Task {
            await sharedArtworkCache.clearAll()
            await sharedArtworkCache.setOfflineResolver(nil)
            await HeroFocalPointDetector.shared.clearCache()
        }
        state = .unauthenticated(notice: "Your session was signed out. Please sign in again.")
    }

    private static func resolveConfiguredDefaultServerURL() -> String {
        if let raw = Bundle.main.object(forInfoDictionaryKey: "HumDefaultServerURL") as? String {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, !trimmed.hasPrefix("$(") {
                return trimmed
            }
        }
        return ServerURLValidator.defaultTailscaleHint
    }

    private static func defaultDeviceLabel() -> String {
        let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty {
            return String(name.prefix(120))
        }
        return "iPhone"
    }
}
