import Foundation
import Observation

/// Narrow API seam needed by `OfflineDownloadManager` to resolve authenticated stream URLs,
/// square `Artwork` bytes, and `Lyrics` without coupling directly to concrete networking internals.
public protocol OfflineDownloadAPIServicing: ArtworkDataFetching, TrackLyricsFetching {
    var urlBuilder: HumURLBuilder { get }
    func currentBearerToken() async -> String?
}

extension HumAPIClient: OfflineDownloadAPIServicing {}

/// `@MainActor` bridge between iOS `UIApplicationDelegate.application(_:handleEventsForBackgroundURLSession:completionHandler:)`
/// and `OfflineDownloadManager`'s `URLSessionDelegate.urlSessionDidFinishEvents(forBackgroundURLSession:)`.
/// Isolated to `@MainActor` so non-`@Sendable` UIKit completion handlers never trigger strict-concurrency warnings
/// and are always invoked on the main queue as required by Apple's background `URLSession` contract.
@MainActor
public final class OfflineBackgroundSessionBridge {
    public static let shared = OfflineBackgroundSessionBridge()
    public static let defaultSessionIdentifier = "com.hum.ios.offline-downloads"

    private var handlers: [String: () -> Void] = [:]

    private init() {}

    public func registerCompletionHandler(
        _ handler: @escaping () -> Void,
        forIdentifier identifier: String
    ) {
        handlers[identifier] = handler
    }

    public func completeSessionIfPending(identifier: String) {
        guard let handler = handlers.removeValue(forKey: identifier) else {
            return
        }
        handler()
    }
}

/// Compact Codable descriptor attached to `URLSessionDownloadTask.taskDescription` so background
/// downloads survive app suspension/relaunch without ever storing Bearer tokens in task metadata.
internal struct OfflineDownloadTaskDescriptor: Codable, Equatable, Sendable {
    let bundleId: String
    let trackId: String
    let requestedVariant: StreamAudioVariant
    let qualityTier: AudioQualityTier
    let isExplicit: Bool
    let hasCleanVariant: Bool
}

/// Result produced synchronously inside `URLSessionDownloadDelegate.urlSession(_:downloadTask:didFinishDownloadingTo:)`
/// BEFORE iOS deletes the temporary downloaded file.
private enum DownloadCommitOutcome: Sendable {
    case committed(slotKey: String, bundleId: String, trackId: String, variant: StreamAudioVariant, bytes: Int64)
    case unauthorized(slotKey: String, bundleId: String, trackId: String, message: String)
    case failed(slotKey: String, bundleId: String, trackId: String, message: String)
}

/// Dedicated `URLSessionDownloadDelegate` proxy that commits downloaded audio synchronously to
/// `OfflineStore` inside `didFinishDownloadingTo` (preventing iOS temp-file deletion races)
/// and forwards progress/lifecycle events to `OfflineDownloadManager` on `@MainActor`.
private final class OfflineDownloadSessionDelegateProxy: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    typealias ProgressCallback = @Sendable (_ taskIdentifier: Int, _ descriptor: OfflineDownloadTaskDescriptor, _ fraction: Double) -> Void
    typealias FinishedCallback = @Sendable (_ taskIdentifier: Int, _ descriptor: OfflineDownloadTaskDescriptor?, _ outcome: DownloadCommitOutcome?, _ error: Error?) -> Void
    typealias BackgroundEventsCallback = @Sendable (_ identifier: String) -> Void

    private let store: OfflineStore
    private let lock = NSLock()
    private var commitOutcomesByTaskId: [Int: DownloadCommitOutcome] = [:]
    private var progressCallback: ProgressCallback?
    private var finishedCallback: FinishedCallback?
    private var backgroundEventsCallback: BackgroundEventsCallback?

    init(store: OfflineStore) {
        self.store = store
        super.init()
    }

    func setCallbacks(
        onProgress: @escaping ProgressCallback,
        onTaskFinished: @escaping FinishedCallback,
        onBackgroundEventsFinished: @escaping BackgroundEventsCallback
    ) {
        lock.lock()
        progressCallback = onProgress
        finishedCallback = onTaskFinished
        backgroundEventsCallback = onBackgroundEventsFinished
        lock.unlock()
    }

    func urlSession(
        _: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData _: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        guard let descriptor = decodeDescriptor(from: downloadTask) else {
            return
        }
        let fraction: Double
        if totalBytesExpectedToWrite > 0 {
            fraction = min(1.0, max(0.0, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)))
        } else {
            fraction = 0
        }
        lock.lock()
        let callback = progressCallback
        lock.unlock()
        callback?(downloadTask.taskIdentifier, descriptor, fraction)
    }

    func urlSession(
        _: URLSession,
        downloadTask: URLSessionDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        guard let descriptor = decodeDescriptor(from: downloadTask) else {
            return
        }
        let slotKey = OfflineStore.slotKey(
            trackId: descriptor.trackId,
            variant: descriptor.requestedVariant
        )

        guard let httpResponse = downloadTask.response as? HTTPURLResponse else {
            recordOutcome(
                .failed(
                    slotKey: slotKey,
                    bundleId: descriptor.bundleId,
                    trackId: descriptor.trackId,
                    message: "Server returned a non-HTTP response while downloading audio."
                ),
                forTaskId: downloadTask.taskIdentifier
            )
            return
        }

        guard (200 ... 299).contains(httpResponse.statusCode) else {
            if httpResponse.statusCode == 401 {
                recordOutcome(
                    .unauthorized(
                        slotKey: slotKey,
                        bundleId: descriptor.bundleId,
                        trackId: descriptor.trackId,
                        message: "Your session expired. Sign in again to continue downloading."
                    ),
                    forTaskId: downloadTask.taskIdentifier
                )
                return
            }
            let message: String
            switch httpResponse.statusCode {
            case 403, 404:
                message = descriptor.requestedVariant == .clean
                    ? "Clean version is unavailable for this track."
                    : "Track audio is currently unavailable (HTTP \(httpResponse.statusCode))."
            default:
                message = "Download failed with HTTP \(httpResponse.statusCode)."
            }
            recordOutcome(
                .failed(
                    slotKey: slotKey,
                    bundleId: descriptor.bundleId,
                    trackId: descriptor.trackId,
                    message: message
                ),
                forTaskId: downloadTask.taskIdentifier
            )
            return
        }

        // Fail-closed `X-Hum-Audio-Variant` verification BEFORE committing bytes to OfflineStore.
        let headerVariant = OfflineVariantGuard.parseAudioVariantHeader(from: httpResponse.allHeaderFields)
        let contentType = httpResponse.value(forHTTPHeaderField: "Content-Type")

        guard let track = store.track(id: descriptor.trackId) else {
            recordOutcome(
                .failed(
                    slotKey: slotKey,
                    bundleId: descriptor.bundleId,
                    trackId: descriptor.trackId,
                    message: "Track metadata was removed before download finished."
                ),
                forTaskId: downloadTask.taskIdentifier
            )
            return
        }

        do {
            let record = try store.commitDownloadedAudio(
                fromTemporaryURL: location,
                track: track,
                requestedVariant: descriptor.requestedVariant,
                responseAudioVariantHeader: headerVariant,
                qualityTier: descriptor.qualityTier,
                contentType: contentType
            )
            recordOutcome(
                .committed(
                    slotKey: slotKey,
                    bundleId: descriptor.bundleId,
                    trackId: descriptor.trackId,
                    variant: record.variant,
                    bytes: record.byteSize
                ),
                forTaskId: downloadTask.taskIdentifier
            )
        } catch {
            recordOutcome(
                .failed(
                    slotKey: slotKey,
                    bundleId: descriptor.bundleId,
                    trackId: descriptor.trackId,
                    message: error.localizedDescription
                ),
                forTaskId: downloadTask.taskIdentifier
            )
        }
    }

    func urlSession(_: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let descriptor = decodeDescriptor(from: task)
        let outcome = consumeOutcome(forTaskId: task.taskIdentifier)
        lock.lock()
        let callback = finishedCallback
        lock.unlock()
        callback?(task.taskIdentifier, descriptor, outcome, error)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        guard let identifier = session.configuration.identifier else {
            return
        }
        lock.lock()
        let callback = backgroundEventsCallback
        lock.unlock()
        callback?(identifier)
    }

    private func decodeDescriptor(from task: URLSessionTask) -> OfflineDownloadTaskDescriptor? {
        guard let description = task.taskDescription,
              let data = description.data(using: .utf8)
        else {
            return nil
        }
        return try? JSONDecoder().decode(OfflineDownloadTaskDescriptor.self, from: data)
    }

    private func recordOutcome(_ outcome: DownloadCommitOutcome, forTaskId taskId: Int) {
        lock.lock()
        commitOutcomesByTaskId[taskId] = outcome
        lock.unlock()
    }

    private func consumeOutcome(forTaskId taskId: Int) -> DownloadCommitOutcome? {
        lock.lock()
        let outcome = commitOutcomesByTaskId.removeValue(forKey: taskId)
        lock.unlock()
        return outcome
    }
}

/// Native iOS background `OfflineBundle` download manager backed by `URLSessionConfiguration.background`.
/// - Supports 1-tap Download for Offline on any `Playlist`, `SmartPlaylist`, `Vibe`, or Album in
///   `high` (256k AAC) or `compact` (128k AAC) quality.
/// - Continues reliably when backgrounded or screen-locked, with per-bundle progress, pause/resume/cancel,
///   deduplication across overlapping bundles, square artwork + lyrics caching, and fail-closed
///   `FamilyMode` (`X-Hum-Audio-Variant`) enforcement.
@MainActor
@Observable
public final class OfflineDownloadManager {
    public static let defaultMaxConcurrentDownloads = 3

    public private(set) var bundles: [StoredOfflineBundle] = []
    public private(set) var progressByBundleId: [String: OfflineBundleProgress] = [:]
    public private(set) var storageSummary: OfflineStorageSummary = OfflineStorageSummary()
    public private(set) var cachedAudioSlotKeys: Set<String> = []
    public private(set) var storeRevision: UInt64 = 0
    public private(set) var lastErrorMessage: String?

    /// Invoked whenever local offline files are added or removed so `HumAudioEngine` can refresh
    /// its pre-buffered next item seamlessly.
    public var onOfflineMediaUpdated: (@MainActor () -> Void)?

    /// Invoked whenever a background download receives HTTP `401` so the host app can wipe
    /// Keychain credentials, cached offline storage, and return cleanly to the Sign In screen.
    public var onSessionRevoked: (@MainActor () -> Void)?

    public let store: OfflineStore

    private let api: OfflineDownloadAPIServicing
    private let maxConcurrentDownloads: Int
    private let delegateProxy: OfflineDownloadSessionDelegateProxy
    private let urlSession: URLSession

    private var activeTasksBySlotKey: [String: URLSessionDownloadTask] = [:]
    private var activeTaskDescriptorsByTaskId: [Int: OfflineDownloadTaskDescriptor] = [:]
    private var activeSlotFractionBySlotKey: [String: Double] = [:]
    private var resumeDataBySlotKey: [String: Data] = [:]
    private var pausedBundleIds = Set<String>()
    private var cancelledBundleIds = Set<String>()
    private var bundleFirstError: [String: String] = [:]
    private var failedSlotsByBundleId: [String: Set<String>] = [:]
    private var companionTasksByBundleId: [String: Task<Void, Never>] = [:]

    /// Creates a production background `URLSessionConfiguration.background` download manager,
    /// or uses a custom `sessionConfiguration` (e.g. `.ephemeral` with `MockURLProtocol`) in unit tests.
    public init(
        store: OfflineStore,
        api: OfflineDownloadAPIServicing,
        sessionConfiguration: URLSessionConfiguration? = nil,
        backgroundSessionIdentifier: String = OfflineBackgroundSessionBridge.defaultSessionIdentifier,
        maxConcurrentDownloads: Int = OfflineDownloadManager.defaultMaxConcurrentDownloads
    ) {
        self.store = store
        self.api = api
        self.maxConcurrentDownloads = max(1, maxConcurrentDownloads)

        let config: URLSessionConfiguration
        if let sessionConfiguration {
            config = sessionConfiguration
        } else {
            config = Self.makeBackgroundSessionConfiguration(identifier: backgroundSessionIdentifier)
        }

        let proxy = OfflineDownloadSessionDelegateProxy(store: store)
        self.delegateProxy = proxy
        self.urlSession = URLSession(configuration: config, delegate: proxy, delegateQueue: nil)

        wireDelegateCallbacks()
        refreshSnapshotFromStore()
        Task { [weak self] in
            await self?.reattachPendingBackgroundTasks()
        }
    }

    public static func makeBackgroundSessionConfiguration(
        identifier: String = OfflineBackgroundSessionBridge.defaultSessionIdentifier
    ) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.background(withIdentifier: identifier)
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.allowsCellularAccess = true
        config.waitsForConnectivity = true
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        return config
    }

    public var activeDownloadCount: Int {
        activeTasksBySlotKey.count
    }

    public func bundle(forId bundleId: String) -> StoredOfflineBundle? {
        bundles.first { $0.id == bundleId }
    }

    public func progress(forBundleId bundleId: String) -> OfflineBundleProgress? {
        progressByBundleId[bundleId]
    }

    // MARK: - 1-Tap Download, Pause, Resume, Cancel, Delete

    /// Registers or refreshes an `OfflineBundle` and begins background downloading of any uncached
    /// audio files, square artwork, and lyrics. Already-cached tracks shared with other bundles are
    /// immediately deduplicated without re-downloading.
    @discardableResult
    public func downloadBundle(_ request: OfflineBundleRequest) async -> StoredOfflineBundle? {
        lastErrorMessage = nil
        pausedBundleIds.remove(request.id)
        cancelledBundleIds.remove(request.id)
        bundleFirstError.removeValue(forKey: request.id)
        failedSlotsByBundleId.removeValue(forKey: request.id)

        let safeTracks = AudioStreamResolver.filterPlayableTracks(
            request.tracks,
            familyMode: request.familyMode
        )
        guard !safeTracks.isEmpty else {
            lastErrorMessage = request.familyMode
                ? "No Family Mode playable tracks are available to download."
                : "No tracks available to download."
            return nil
        }

        do {
            let registered = try store.upsertBundle(
                from: request,
                status: .downloading,
                lastError: nil
            )
            refreshSnapshotFromStore()

            // Fetch square artwork and lyrics for offline display alongside background audio downloads.
            startCompanionAssetsTask(for: registered)

            await scheduleNextDownloads()
            reconcileBundleCompletionIfIdle(bundleId: registered.id)
            refreshSnapshotFromStore()
            return store.bundle(id: registered.id)
        } catch {
            lastErrorMessage = error.localizedDescription
            return nil
        }
    }

    /// Pauses an active `OfflineBundle` download, preserving `resumeData` for in-flight tasks not
    /// shared with another actively downloading bundle.
    public func pauseBundle(id bundleId: String) async {
        pausedBundleIds.insert(bundleId)
        companionTasksByBundleId.removeValue(forKey: bundleId)?.cancel()

        if let bundle = store.bundle(id: bundleId) {
            _ = try? store.updateBundleStatus(bundleId: bundleId, status: .paused, lastError: nil)
            let exclusiveSlots = exclusiveActiveSlots(forBundle: bundle)
            for slotKey in exclusiveSlots {
                if let task = activeTasksBySlotKey.removeValue(forKey: slotKey) {
                    activeTaskDescriptorsByTaskId.removeValue(forKey: task.taskIdentifier)
                    activeSlotFractionBySlotKey.removeValue(forKey: slotKey)
                    let resumeData = await task.cancelByProducingResumeData()
                    if let resumeData, !resumeData.isEmpty {
                        resumeDataBySlotKey[slotKey] = resumeData
                    }
                }
            }
        }

        refreshSnapshotFromStore()
        await scheduleNextDownloads()
    }

    /// Resumes a paused or errored `OfflineBundle` download from saved `resumeData` or remaining tracks.
    public func resumeBundle(id bundleId: String) async {
        guard let bundle = store.bundle(id: bundleId) else {
            return
        }
        pausedBundleIds.remove(bundleId)
        cancelledBundleIds.remove(bundleId)
        bundleFirstError.removeValue(forKey: bundleId)
        failedSlotsByBundleId.removeValue(forKey: bundleId)

        _ = try? store.updateBundleStatus(bundleId: bundleId, status: .downloading, lastError: nil)
        refreshSnapshotFromStore()
        startCompanionAssetsTask(for: bundle)
        await scheduleNextDownloads()
        reconcileBundleCompletionIfIdle(bundleId: bundleId)
        refreshSnapshotFromStore()
    }

    /// Cancels an in-progress `OfflineBundle` download and removes the bundle (plus any unreferenced files).
    public func cancelBundle(id bundleId: String) async {
        cancelledBundleIds.insert(bundleId)
        pausedBundleIds.remove(bundleId)
        bundleFirstError.removeValue(forKey: bundleId)
        failedSlotsByBundleId.removeValue(forKey: bundleId)
        companionTasksByBundleId.removeValue(forKey: bundleId)?.cancel()

        if let bundle = store.bundle(id: bundleId) {
            let exclusiveSlots = exclusiveActiveSlots(forBundle: bundle)
            for slotKey in exclusiveSlots {
                if let task = activeTasksBySlotKey.removeValue(forKey: slotKey) {
                    activeTaskDescriptorsByTaskId.removeValue(forKey: task.taskIdentifier)
                    activeSlotFractionBySlotKey.removeValue(forKey: slotKey)
                    task.cancel()
                }
                resumeDataBySlotKey.removeValue(forKey: slotKey)
            }
        }

        try? store.deleteBundle(id: bundleId)
        refreshSnapshotFromStore()
        onOfflineMediaUpdated?()
        await scheduleNextDownloads()
    }

    /// Deletes a stored `OfflineBundle`, preserving shared tracks still referenced by other bundles.
    public func deleteBundle(id bundleId: String) async {
        await cancelBundle(id: bundleId)
    }

    /// Cancels all active downloads and removes every stored `OfflineBundle` and cached file for this profile.
    public func clearAll() {
        for task in companionTasksByBundleId.values {
            task.cancel()
        }
        companionTasksByBundleId.removeAll()

        for task in activeTasksBySlotKey.values {
            task.cancel()
        }
        activeTasksBySlotKey.removeAll()
        activeTaskDescriptorsByTaskId.removeAll()
        activeSlotFractionBySlotKey.removeAll()
        resumeDataBySlotKey.removeAll()
        pausedBundleIds.removeAll()
        cancelledBundleIds.removeAll()
        bundleFirstError.removeAll()
        failedSlotsByBundleId.removeAll()

        try? store.clearAllBundles()
        refreshSnapshotFromStore()
        onOfflineMediaUpdated?()
    }

    /// Tears down and invalidates the `URLSession` cleanly on Sign Out or profile switch.
    public func cancelAllAndInvalidate() {
        for task in companionTasksByBundleId.values {
            task.cancel()
        }
        companionTasksByBundleId.removeAll()
        activeTasksBySlotKey.removeAll()
        activeTaskDescriptorsByTaskId.removeAll()
        activeSlotFractionBySlotKey.removeAll()
        resumeDataBySlotKey.removeAll()
        urlSession.invalidateAndCancel()
    }

    /// Refreshes observable bundles, progress, and storage summary from `OfflineStore`.
    public func refreshSnapshotFromStore() {
        let currentBundles = store.allBundles()
        bundles = currentBundles
        storageSummary = store.storageSummary()
        cachedAudioSlotKeys = store.cachedAudioSlotKeys()
        storeRevision &+= 1

        var nextProgress: [String: OfflineBundleProgress] = [:]
        nextProgress.reserveCapacity(currentBundles.count)

        for bundle in currentBundles {
            var activeFractionSum = 0.0
            for trackId in bundle.trackIds {
                let variant = bundle.trackVariants[trackId] ?? .original
                let key = OfflineStore.slotKey(trackId: trackId, variant: variant)
                if let fraction = activeSlotFractionBySlotKey[key] {
                    activeFractionSum += fraction
                }
            }
            nextProgress[bundle.id] = OfflineBundleProgress(
                bundleId: bundle.id,
                completedTracks: bundle.cachedTrackIds.count,
                totalTracks: bundle.trackIds.count,
                downloadedBytes: bundle.downloadedBytes,
                activeTrackFraction: min(1.0, activeFractionSum),
                state: bundle.status,
                errorMessage: bundle.lastError
            )
        }
        progressByBundleId = nextProgress
    }

    // MARK: - Scheduling & Companion Assets

    private func scheduleNextDownloads() async {
        guard activeTasksBySlotKey.count < maxConcurrentDownloads else {
            return
        }

        let currentBundles = store.allBundles().filter { bundle in
            bundle.status == .downloading && !pausedBundleIds.contains(bundle.id)
        }
        guard !currentBundles.isEmpty else {
            return
        }

        guard let token = await api.currentBearerToken(), !token.isEmpty else {
            for bundle in currentBundles {
                _ = try? store.updateBundleStatus(
                    bundleId: bundle.id,
                    status: .error,
                    lastError: "Sign in to download tracks for offline listening."
                )
            }
            refreshSnapshotFromStore()
            return
        }

        for bundle in currentBundles {
            let failedSlots = failedSlotsByBundleId[bundle.id] ?? []
            for trackId in bundle.trackIds {
                if activeTasksBySlotKey.count >= maxConcurrentDownloads {
                    return
                }
                let variant = bundle.trackVariants[trackId] ?? .original
                let slotKey = OfflineStore.slotKey(trackId: trackId, variant: variant)

                // Deduplicate: already on disk, already downloading, or failed in this pass.
                if store.hasCachedAudio(trackId: trackId, variant: variant)
                    || activeTasksBySlotKey[slotKey] != nil
                    || failedSlots.contains(slotKey)
                {
                    continue
                }

                guard let track = store.track(id: trackId) else {
                    continue
                }

                // Fail-closed FamilyMode guard before constructing any download request.
                if variant == .clean && track.isExplicit && !track.hasCleanVariant {
                    var failed = failedSlotsByBundleId[bundle.id] ?? []
                    failed.insert(slotKey)
                    failedSlotsByBundleId[bundle.id] = failed
                    bundleFirstError[bundle.id] = bundleFirstError[bundle.id]
                        ?? OfflineStoreError.blockedExplicitInFamilyMode(trackId: track.id).localizedDescription
                    continue
                }

                let task: URLSessionDownloadTask
                if let resumeData = resumeDataBySlotKey.removeValue(forKey: slotKey) {
                    task = urlSession.downloadTask(withResumeData: resumeData)
                } else {
                    do {
                        let streamOptions = StreamURLOptions(
                            quality: bundle.qualityTier,
                            ios: true,
                            variant: variant
                        )
                        let url = try api.urlBuilder.trackStreamURL(
                            trackId: track.id,
                            options: streamOptions
                        )
                        var request = URLRequest(url: url)
                        request.httpMethod = "GET"
                        request.httpShouldHandleCookies = false
                        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
                        task = urlSession.downloadTask(with: request)
                    } catch {
                        var failed = failedSlotsByBundleId[bundle.id] ?? []
                        failed.insert(slotKey)
                        failedSlotsByBundleId[bundle.id] = failed
                        bundleFirstError[bundle.id] = bundleFirstError[bundle.id] ?? error.localizedDescription
                        continue
                    }
                }

                let descriptor = OfflineDownloadTaskDescriptor(
                    bundleId: bundle.id,
                    trackId: track.id,
                    requestedVariant: variant,
                    qualityTier: bundle.qualityTier,
                    isExplicit: track.isExplicit,
                    hasCleanVariant: track.hasCleanVariant
                )
                if let encoded = try? JSONEncoder().encode(descriptor),
                   let descriptionString = String(data: encoded, encoding: .utf8)
                {
                    task.taskDescription = descriptionString
                }

                activeTasksBySlotKey[slotKey] = task
                activeTaskDescriptorsByTaskId[task.taskIdentifier] = descriptor
                activeSlotFractionBySlotKey[slotKey] = 0
                task.resume()
            }
        }
    }

    private func startCompanionAssetsTask(for bundle: StoredOfflineBundle) {
        companionTasksByBundleId.removeValue(forKey: bundle.id)?.cancel()

        let storeRef = store
        let apiRef = api
        let bundleId = bundle.id
        let trackIds = bundle.trackIds
        let bundleArtworkHash = bundle.artworkHash

        let task = Task { [weak self] in
            var artworkHashes = Set<String>()
            if let bundleArtworkHash, NowPlayingArtworkCache.isValidArtworkHash(bundleArtworkHash) {
                artworkHashes.insert(bundleArtworkHash.lowercased())
            }
            for trackId in trackIds {
                if let hash = storeRef.track(id: trackId)?.artworkHash,
                   NowPlayingArtworkCache.isValidArtworkHash(hash)
                {
                    artworkHashes.insert(hash.lowercased())
                }
            }

            // 1. Download deduplicated square 512x512 Artwork for Lock Screen, CarPlay & Offline UI.
            for hash in artworkHashes {
                if Task.isCancelled { return }
                if storeRef.hasCachedArtwork(hash: hash) {
                    continue
                }
                if let data = try? await apiRef.fetchArtworkData(forHash: hash, square: true),
                   !data.isEmpty
                {
                    _ = try? storeRef.commitArtworkData(data, forHash: hash)
                }
            }

            // 2. Download deduplicated Lyrics for offline Now Playing synced lyrics.
            for trackId in trackIds {
                if Task.isCancelled { return }
                if storeRef.hasCachedLyrics(trackId: trackId) {
                    continue
                }
                if let lyrics = try? await apiRef.getTrackLyrics(trackId: trackId, refresh: nil) {
                    _ = try? storeRef.commitLyrics(lyrics, forTrackId: trackId)
                }
            }

            await MainActor.run { [weak self] in
                guard let self else { return }
                self.companionTasksByBundleId.removeValue(forKey: bundleId)
                self.refreshSnapshotFromStore()
            }
        }
        companionTasksByBundleId[bundle.id] = task
    }

    // MARK: - Delegate Event Handling

    private func wireDelegateCallbacks() {
        delegateProxy.setCallbacks(
            onProgress: { [weak self] _, descriptor, fraction in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let slotKey = OfflineStore.slotKey(
                        trackId: descriptor.trackId,
                        variant: descriptor.requestedVariant
                    )
                    self.activeSlotFractionBySlotKey[slotKey] = fraction
                    self.refreshSnapshotFromStore()
                }
            },
            onTaskFinished: { [weak self] taskId, descriptor, outcome, error in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    await self.handleTaskCompleted(
                        taskId: taskId,
                        descriptor: descriptor,
                        outcome: outcome,
                        transportError: error
                    )
                }
            },
            onBackgroundEventsFinished: { identifier in
                Task { @MainActor in
                    OfflineBackgroundSessionBridge.shared.completeSessionIfPending(
                        identifier: identifier
                    )
                }
            }
        )
    }

    private func handleTaskCompleted(
        taskId: Int,
        descriptor: OfflineDownloadTaskDescriptor?,
        outcome: DownloadCommitOutcome?,
        transportError: Error?
    ) async {
        let resolvedDescriptor = descriptor ?? activeTaskDescriptorsByTaskId[taskId]
        activeTaskDescriptorsByTaskId.removeValue(forKey: taskId)

        let slotKey: String?
        if let resolvedDescriptor {
            slotKey = OfflineStore.slotKey(
                trackId: resolvedDescriptor.trackId,
                variant: resolvedDescriptor.requestedVariant
            )
        } else {
            slotKey = nil
        }

        if let slotKey {
            if activeTasksBySlotKey[slotKey]?.taskIdentifier == taskId {
                activeTasksBySlotKey.removeValue(forKey: slotKey)
            }
            activeSlotFractionBySlotKey.removeValue(forKey: slotKey)
        }

        // Ignore intentionally cancelled tasks (pause or cancel already updated bundle state).
        if let urlError = transportError as? URLError, urlError.code == .cancelled {
            refreshSnapshotFromStore()
            await scheduleNextDownloads()
            return
        }

        if let outcome {
            switch outcome {
            case .committed:
                onOfflineMediaUpdated?()

            case let .unauthorized(failedSlot, bundleId, _, message):
                recordSlotFailure(slotKey: failedSlot, originatingBundleId: bundleId, message: message)
                cancelAllAndInvalidate()
                onSessionRevoked?()
                return

            case let .failed(failedSlot, bundleId, _, message):
                recordSlotFailure(slotKey: failedSlot, originatingBundleId: bundleId, message: message)
            }
        } else if let transportError, let resolvedDescriptor, let slotKey {
            if let resumeData = (transportError as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data,
               !resumeData.isEmpty
            {
                resumeDataBySlotKey[slotKey] = resumeData
            }
            recordSlotFailure(
                slotKey: slotKey,
                originatingBundleId: resolvedDescriptor.bundleId,
                message: transportError.localizedDescription
            )
        }

        // Reconcile completion/error status for every bundle currently marked `.downloading`.
        for bundle in store.allBundles() where bundle.status == .downloading {
            reconcileBundleCompletionIfIdle(bundleId: bundle.id)
        }
        refreshSnapshotFromStore()
        await scheduleNextDownloads()
    }

    private func recordSlotFailure(slotKey: String, originatingBundleId: String, message: String) {
        let affectedBundles = store.allBundles().filter { bundle in
            bundle.id == originatingBundleId || bundleReferencesSlot(bundle, slotKey: slotKey)
        }
        for bundle in affectedBundles {
            if pausedBundleIds.contains(bundle.id) || cancelledBundleIds.contains(bundle.id) {
                continue
            }
            var set = failedSlotsByBundleId[bundle.id] ?? []
            set.insert(slotKey)
            failedSlotsByBundleId[bundle.id] = set
            if bundleFirstError[bundle.id] == nil {
                bundleFirstError[bundle.id] = message
            }
        }
        lastErrorMessage = message
    }

    private func reconcileBundleCompletionIfIdle(bundleId: String) {
        guard let bundle = store.bundle(id: bundleId),
              !pausedBundleIds.contains(bundleId),
              !cancelledBundleIds.contains(bundleId)
        else {
            return
        }

        if !bundle.trackIds.isEmpty && bundle.cachedTrackIds.count >= bundle.trackIds.count {
            _ = try? store.updateBundleStatus(bundleId: bundleId, status: .ready, lastError: nil)
            failedSlotsByBundleId.removeValue(forKey: bundleId)
            bundleFirstError.removeValue(forKey: bundleId)
            return
        }

        // Check whether any remaining uncached track is still downloadable or in flight.
        let failedSlots = failedSlotsByBundleId[bundleId] ?? []
        var hasRemainingRunnableWork = false
        for trackId in bundle.trackIds {
            let variant = bundle.trackVariants[trackId] ?? .original
            let slotKey = OfflineStore.slotKey(trackId: trackId, variant: variant)
            if store.hasCachedAudio(trackId: trackId, variant: variant) {
                continue
            }
            if activeTasksBySlotKey[slotKey] != nil {
                hasRemainingRunnableWork = true
                break
            }
            if !failedSlots.contains(slotKey) {
                hasRemainingRunnableWork = true
                break
            }
        }

        if !hasRemainingRunnableWork, !failedSlots.isEmpty {
            let message = bundleFirstError[bundleId] ?? "Some tracks could not be downloaded."
            _ = try? store.updateBundleStatus(bundleId: bundleId, status: .error, lastError: message)
        }
    }

    private func exclusiveActiveSlots(forBundle targetBundle: StoredOfflineBundle) -> [String] {
        let otherActiveBundles = store.allBundles().filter { other in
            other.id != targetBundle.id
                && other.status == .downloading
                && !pausedBundleIds.contains(other.id)
                && !cancelledBundleIds.contains(other.id)
        }

        var result: [String] = []
        for trackId in targetBundle.trackIds {
            let variant = targetBundle.trackVariants[trackId] ?? .original
            let slotKey = OfflineStore.slotKey(trackId: trackId, variant: variant)
            guard activeTasksBySlotKey[slotKey] != nil else { continue }
            let sharedWithOtherActive = otherActiveBundles.contains { bundleReferencesSlot($0, slotKey: slotKey) }
            if !sharedWithOtherActive {
                result.append(slotKey)
            }
        }
        return result
    }

    private func bundleReferencesSlot(_ bundle: StoredOfflineBundle, slotKey: String) -> Bool {
        for trackId in bundle.trackIds {
            let variant = bundle.trackVariants[trackId] ?? .original
            if OfflineStore.slotKey(trackId: trackId, variant: variant) == slotKey {
                return true
            }
        }
        return false
    }

    private func reattachPendingBackgroundTasks() async {
        let (_, _, downloadTasks) = await urlSession.tasks
        for task in downloadTasks {
            guard let desc = task.taskDescription,
                  let data = desc.data(using: .utf8),
                  let descriptor = try? JSONDecoder().decode(OfflineDownloadTaskDescriptor.self, from: data)
            else {
                continue
            }
            let slotKey = OfflineStore.slotKey(
                trackId: descriptor.trackId,
                variant: descriptor.requestedVariant
            )
            activeTasksBySlotKey[slotKey] = task
            activeTaskDescriptorsByTaskId[task.taskIdentifier] = descriptor
        }
        refreshSnapshotFromStore()
        await scheduleNextDownloads()
    }
}
