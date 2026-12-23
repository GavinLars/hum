import Foundation
import Network
import Observation

/// Abstraction over `NWPathMonitor` connectivity observation so `OfflineSyncCoordinator`
/// can be tested deterministically without live OS network path transitions.
public protocol NetworkReachabilityMonitoring: AnyObject, Sendable {
    var onStatusChange: (@Sendable (_ isSatisfied: Bool) -> Void)? { get set }
    func start()
    func stop()
}

/// Production `NWPathMonitor` wrapper monitoring cellular, Wi-Fi, and Tailscale reachability.
public final class NWPathReachabilityMonitor: NetworkReachabilityMonitoring, @unchecked Sendable {
    private let monitor: NWPathMonitor
    private let queue: DispatchQueue
    private let lock = NSLock()
    private var started = false
    private var statusHandler: (@Sendable (_ isSatisfied: Bool) -> Void)?

    public var onStatusChange: (@Sendable (_ isSatisfied: Bool) -> Void)? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return statusHandler
        }
        set {
            lock.lock()
            statusHandler = newValue
            lock.unlock()
        }
    }

    public init(queueLabel: String = "com.hum.ios.network-reachability") {
        self.monitor = NWPathMonitor()
        self.queue = DispatchQueue(label: queueLabel, qos: .utility)
    }

    deinit {
        stop()
    }

    public func start() {
        lock.lock()
        guard !started else {
            lock.unlock()
            return
        }
        started = true
        lock.unlock()

        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let satisfied = path.status == .satisfied
            self.onStatusChange?(satisfied)
        }
        monitor.start(queue: queue)
    }

    public func stop() {
        lock.lock()
        guard started else {
            lock.unlock()
            return
        }
        started = false
        lock.unlock()

        monitor.pathUpdateHandler = nil
        monitor.cancel()
    }
}

/// Coordinates per-`profileId` offline `PlayEvent` & `Preference` queueing, `NWPathMonitor`
/// connectivity wakeups, foreground resume flushes, and optimistic `OfflineStore` updates.
@MainActor
@Observable
public final class OfflineSyncCoordinator {
    public let profileId: String
    public let outbox: OfflineMutationOutbox
    public let store: OfflineStore

    public private(set) var isOnline = true
    public private(set) var pendingMutationCount = 0
    public private(set) var isSyncing = false
    public private(set) var lastFlushResult: OfflineOutboxFlushResult?
    public private(set) var lastSyncError: String?

    /// Invoked for each `Track` returned after a queued `PlayEvent` or `Preference` flushes to the server.
    public var onTrackSynced: (@MainActor (Track) -> Void)?

    /// Invoked whenever connectivity transitions back to `.satisfied` so the app shell can also
    /// re-verify an `.offlineCached` session automatically.
    public var onConnectivityRestored: (@MainActor () async -> Void)?

    private var syncClient: OfflineMutationSyncing?
    private let reachability: NetworkReachabilityMonitoring
    private var isMonitoring = false
    private let flushTaskBox = CancellableTaskBox()

    public init(
        profileId: String,
        store: OfflineStore,
        outbox: OfflineMutationOutbox? = nil,
        syncClient: OfflineMutationSyncing?,
        reachability: NetworkReachabilityMonitoring = NWPathReachabilityMonitor()
    ) {
        self.profileId = profileId
        self.store = store
        self.outbox = outbox ?? OfflineMutationOutbox(store: store)
        self.syncClient = syncClient
        self.reachability = reachability

        Task { [weak self] in
            await self?.refreshPendingCount()
        }
    }

    public func updateSyncClient(_ client: OfflineMutationSyncing?) {
        self.syncClient = client
    }

    public func startMonitoring() {
        guard !isMonitoring else { return }
        isMonitoring = true

        reachability.onStatusChange = { [weak self] satisfied in
            Task { @MainActor [weak self] in
                await self?.handleReachabilityChanged(isSatisfied: satisfied)
            }
        }
        reachability.start()
    }

    public func stopMonitoring() {
        flushTaskBox.cancel()
        guard isMonitoring else { return }
        isMonitoring = false
        reachability.onStatusChange = nil
        reachability.stop()
    }

    // MARK: - Enqueue Offline Mutations

    /// Persists a deferred `PlayEvent` in the active profile's durable outbox.
    public func enqueuePlayEvent(_ event: PendingPlayEvent) async {
        do {
            _ = try await outbox.enqueuePlayEvent(event, profileId: profileId)
            await refreshPendingCount()
        } catch {
            lastSyncError = error.localizedDescription
        }
    }

    /// Persists an offline `Preference` (`liked`/`neutral`/`disliked`) mutation in the active profile's
    /// durable outbox and optimistically updates the Track snapshot inside `OfflineStore` so offline
    /// UI reflects the new preference immediately.
    @discardableResult
    public func enqueuePreference(track: Track, preference: Preference) async -> Track {
        do {
            _ = try await outbox.enqueuePreference(
                trackId: track.id,
                preference: preference,
                profileId: profileId
            )
            await refreshPendingCount()
        } catch {
            lastSyncError = error.localizedDescription
        }

        if let updatedStored = try? store.updateCachedTrackPreference(
            trackId: track.id,
            preference: preference
        ) {
            return updatedStored
        }

        return Track(
            id: track.id,
            libraryRootId: track.libraryRootId,
            relativePath: track.relativePath,
            contentHash: track.contentHash,
            artworkHash: track.artworkHash,
            codec: track.codec,
            bitrateKbps: track.bitrateKbps,
            durationSeconds: track.durationSeconds,
            sizeBytes: track.sizeBytes,
            mtimeMs: track.mtimeMs,
            metadata: track.metadata,
            preference: preference,
            tags: track.tags,
            autoVibeIds: track.autoVibeIds,
            playCount: track.playCount,
            addedAt: track.addedAt,
            updatedAt: track.updatedAt,
            missing: track.missing,
            contentRating: track.contentRating,
            contentRatingSource: track.contentRatingSource,
            cleanVariantKind: track.cleanVariantKind
        )
    }

    // MARK: - Flushing

    /// Triggers an outbox flush on foreground resume if mutations are waiting and connectivity is satisfied.
    public func handleForegroundResume() {
        let task = Task { [weak self] in
            guard let self else { return }
            await self.refreshPendingCount()
            if self.isOnline && self.pendingMutationCount > 0 {
                _ = await self.flushPendingMutations(ignoreBackoff: true)
            }
        }
        flushTaskBox.replace(with: task)
    }

    /// Flushes queued `PlayEvent` and `Preference` mutations strictly for `profileId`.
    @discardableResult
    public func flushPendingMutations(ignoreBackoff: Bool = false) async -> OfflineOutboxFlushResult? {
        guard !isSyncing, let syncClient else {
            return nil
        }
        let currentPending = await outbox.pendingCount(forProfileId: profileId)
        pendingMutationCount = currentPending
        guard currentPending > 0 else {
            return OfflineOutboxFlushResult()
        }

        isSyncing = true
        lastSyncError = nil
        defer { isSyncing = false }

        let result = await outbox.flush(
            forProfileId: profileId,
            using: syncClient,
            ignoreBackoff: ignoreBackoff
        )
        lastFlushResult = result
        await refreshPendingCount()

        for syncedTrack in result.syncedTracks {
            try? store.updateCachedTrack(syncedTrack)
            onTrackSynced?(syncedTrack)
        }

        return result
    }

    public func refreshPendingCount() async {
        pendingMutationCount = await outbox.pendingCount(forProfileId: profileId)
    }

    // MARK: - Private Reachability Handling

    private func handleReachabilityChanged(isSatisfied: Bool) async {
        let wasOffline = !isOnline
        isOnline = isSatisfied

        guard isSatisfied else {
            return
        }

        if wasOffline {
            await onConnectivityRestored?()
        }

        await refreshPendingCount()
        if pendingMutationCount > 0 {
            _ = await flushPendingMutations(ignoreBackoff: true)
        }
    }
}
