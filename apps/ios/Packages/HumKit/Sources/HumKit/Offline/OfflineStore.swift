import CryptoKit
import Foundation

/// Disk-backed native `OfflineStore` for a single `Profile` stored under:
/// `Application Support/HumOffline/<profileId>/`
///
/// Guarantees:
/// - Every directory, manifest, audio file, square artwork file, and cached lyrics file is marked
///   with `URLResourceValues.isExcludedFromBackup = true` (`NSURLIsExcludedFromBackupKey`).
/// - Atomic manifest persistence (`manifest.json` written with `.atomic`) survives crashes/kills.
/// - Tracks shared across multiple `OfflineBundle`s are stored once on disk and reference-counted
///   by `(trackId, variant)` slot; deleting Bundle A preserves files still referenced by Bundle B.
/// - Fail-closed `FamilyMode` at BOTH download commit (`X-Hum-Audio-Variant` validation) and
///   playback time (never returns `.original` explicit files when `.clean` or `FamilyMode` is required).
/// - Strict path containment prevents directory traversal across `profileId`, `trackId`, `artworkHash`,
///   and manifest `relativeFilePath` values.
public final class OfflineStore: OfflineMediaResolving, OfflineLyricsResolving, @unchecked Sendable {
    public static let rootFolderName = "HumOffline"
    public static let manifestFileName = "manifest.json"
    public static let audioDirectoryName = "audio"
    public static let artworkDirectoryName = "artwork"
    public static let lyricsDirectoryName = "lyrics"

    public let profileId: String
    public let rootDirectoryURL: URL

    private let fileManager: FileManager
    private let lock = NSLock()
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder
    private let nowProvider: @Sendable () -> Date
    private var manifest: OfflineManifest

    /// Opens or initializes the `OfflineStore` for `profileId` inside `baseDirectoryURL`
    /// (defaults to `Application Support/HumOffline`).
    public init(
        profileId: String,
        baseDirectoryURL: URL? = nil,
        fileManager: FileManager = .default,
        nowProvider: @escaping @Sendable () -> Date = { Date() }
    ) throws {
        let validatedProfileId = try Self.validateProfileId(profileId)
        let resolvedBase = try baseDirectoryURL ?? Self.defaultBaseDirectory(fileManager: fileManager)

        self.profileId = validatedProfileId
        self.fileManager = fileManager
        self.nowProvider = nowProvider
        self.rootDirectoryURL = resolvedBase
            .appendingPathComponent(validatedProfileId, isDirectory: true)
            .standardizedFileURL

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        self.encoder = encoder
        self.decoder = JSONDecoder()

        self.manifest = OfflineManifest(
            profileId: validatedProfileId,
            updatedAt: Self.iso8601Timestamp(nowProvider())
        )

        try ensureDirectoryStructure(baseDirectoryURL: resolvedBase)
        loadManifestIfPresent()
    }

    // MARK: - Static Helpers & Cleanup

    /// Resolves `Application Support/HumOffline`.
    public static func defaultBaseDirectory(fileManager: FileManager = .default) throws -> URL {
        guard let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            throw OfflineStoreError.storageUnavailable
        }
        return appSupport.appendingPathComponent(rootFolderName, isDirectory: true)
    }

    /// Removes all offline storage (audio, artwork, lyrics, manifest, and outbox) for `profileId`
    /// cleanly (e.g. on Sign Out or account revocation).
    public static func removeProfileStorage(
        profileId: String,
        baseDirectoryURL: URL? = nil,
        fileManager: FileManager = .default
    ) throws {
        let validated = try validateProfileId(profileId)
        let base = try baseDirectoryURL ?? defaultBaseDirectory(fileManager: fileManager)
        let resolvedBase = base.resolvingSymlinksInPath().standardizedFileURL
        let profileDir = resolvedBase
            .appendingPathComponent(validated, isDirectory: true)
            .resolvingSymlinksInPath()
            .standardizedFileURL
        let basePrefix = resolvedBase.path.hasSuffix("/") ? resolvedBase.path : resolvedBase.path + "/"
        guard profileDir.path.hasPrefix(basePrefix) else {
            throw OfflineStoreError.invalidProfileId(profileId)
        }
        if fileManager.fileExists(atPath: profileDir.path) {
            try fileManager.removeItem(at: profileDir)
        }
    }

    public static func slotKey(trackId: String, variant: StreamAudioVariant) -> String {
        "\(trackId)::\(variant.rawValue)"
    }

    public static func validateProfileId(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed.count <= 128,
              trimmed != ".",
              trimmed != "..",
              !trimmed.hasPrefix("."),
              !trimmed.hasSuffix("."),
              !trimmed.contains("/"),
              !trimmed.contains("\\"),
              !trimmed.contains("\0")
        else {
            throw OfflineStoreError.invalidProfileId(raw)
        }
        for scalar in trimmed.unicodeScalars {
            let valid = (scalar.value >= 48 && scalar.value <= 57) // 0-9
                || (scalar.value >= 65 && scalar.value <= 90) // A-Z
                || (scalar.value >= 97 && scalar.value <= 122) // a-z
                || scalar.value == 45 // -
                || scalar.value == 95 // _
                || scalar.value == 46 // .
            if !valid {
                throw OfflineStoreError.invalidProfileId(raw)
            }
        }
        return trimmed
    }

    // MARK: - OfflineMediaResolving & OfflineLyricsResolving

    /// Returns the local `file://` URL for `(trackId, variant)` ONLY if that exact variant slot
    /// is verified in the manifest, contained inside `rootDirectoryURL`, and present on disk.
    /// NEVER falls back from `.clean` to `.original` (fail-closed `FamilyMode`).
    public func localAudioURL(forTrackId trackId: String, variant: StreamAudioVariant) -> URL? {
        lock.lock()
        defer { lock.unlock() }

        let key = Self.slotKey(trackId: trackId, variant: variant)
        guard let record = manifest.audioFiles[key],
              record.variant == variant,
              let url = try? resolveContainedURL(relativePath: record.relativeFilePath),
              fileManager.fileExists(atPath: url.path)
        else {
            return nil
        }
        return url
    }

    /// Fail-closed `FamilyMode` audio lookup taking full `Track` metadata:
    /// - Blocks un-cleaned explicit tracks immediately when `familyMode == true`.
    /// - Requires a verified `.clean` local file for explicit tracks when `familyMode == true`.
    /// - Never serves `.original` explicit bytes in `FamilyMode`.
    public func localAudioURL(for track: Track, familyMode: Bool) -> URL? {
        guard let requiredVariant = try? OfflineVariantGuard.requiredVariant(
            for: track,
            familyMode: familyMode
        ) else {
            return nil
        }
        return localAudioURL(forTrackId: track.id, variant: requiredVariant)
    }

    /// Returns the local `file://` URL for cached square `Artwork` if present on disk.
    public func localArtworkURL(forHash artworkHash: String, square _: Bool) -> URL? {
        let normalized = artworkHash.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard NowPlayingArtworkCache.isValidArtworkHash(normalized) else {
            return nil
        }

        lock.lock()
        defer { lock.unlock() }

        guard let record = manifest.artworkFiles[normalized],
              let url = try? resolveContainedURL(relativePath: record.relativeFilePath),
              fileManager.fileExists(atPath: url.path)
        else {
            return nil
        }
        return url
    }

    /// Decodes and returns cached `Lyrics` for `trackId` from disk if available.
    public func localLyrics(forTrackId trackId: String) -> Lyrics? {
        lock.lock()
        defer { lock.unlock() }

        guard let record = manifest.lyricsFiles[trackId],
              let url = try? resolveContainedURL(relativePath: record.relativeFilePath),
              let data = try? Data(contentsOf: url)
        else {
            return nil
        }
        return try? decoder.decode(Lyrics.self, from: data)
    }

    // MARK: - Queries & Offline Browsing

    public func allBundles() -> [StoredOfflineBundle] {
        lock.lock()
        defer { lock.unlock() }
        return manifest.bundles.values.sorted { lhs, rhs in
            if lhs.updatedAt != rhs.updatedAt {
                return lhs.updatedAt > rhs.updatedAt
            }
            return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
        }
    }

    public func bundle(id: String) -> StoredOfflineBundle? {
        lock.lock()
        defer { lock.unlock() }
        return manifest.bundles[id]
    }

    public func track(id: String) -> Track? {
        lock.lock()
        defer { lock.unlock() }
        return manifest.tracks[id]
    }

    /// Returns the set of cached `(trackId::variant)` slot keys currently stored in the manifest
    /// for fast O(1) in-memory offline badge checks while scrolling long track lists.
    public func cachedAudioSlotKeys() -> Set<String> {
        lock.lock()
        defer { lock.unlock() }
        return Set(manifest.audioFiles.keys)
    }

    public func hasCachedAudio(trackId: String, variant: StreamAudioVariant) -> Bool {
        localAudioURL(forTrackId: trackId, variant: variant) != nil
    }

    public func hasCachedArtwork(hash: String) -> Bool {
        localArtworkURL(forHash: hash, square: true) != nil
    }

    public func hasCachedLyrics(trackId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let record = manifest.lyricsFiles[trackId],
              let url = try? resolveContainedURL(relativePath: record.relativeFilePath)
        else {
            return false
        }
        return fileManager.fileExists(atPath: url.path)
    }

    public func audioRecord(trackId: String, variant: StreamAudioVariant) -> OfflineTrackAudioRecord? {
        lock.lock()
        defer { lock.unlock() }
        return manifest.audioFiles[Self.slotKey(trackId: trackId, variant: variant)]
    }

    /// Returns ordered `Track`s belonging to `bundleId` that are playable offline under `familyMode`.
    /// Enforces fail-closed `FamilyMode`:
    /// - When `familyMode == true`, explicit tracks without a `CleanVariant` OR without a verified
    ///   `.clean` audio file on disk are strictly excluded.
    /// - When `familyMode == false`, tracks with their `.original` file on disk are included.
    public func playableOfflineTracks(forBundleId bundleId: String, familyMode: Bool) -> [Track] {
        lock.lock()
        defer { lock.unlock() }

        guard let bundle = manifest.bundles[bundleId] else {
            return []
        }

        var result: [Track] = []
        result.reserveCapacity(bundle.trackIds.count)

        for trackId in bundle.trackIds {
            guard let track = manifest.tracks[trackId] else {
                continue
            }
            guard let requiredVariant = try? OfflineVariantGuard.requiredVariant(
                for: track,
                familyMode: familyMode
            ) else {
                continue
            }
            let key = Self.slotKey(trackId: track.id, variant: requiredVariant)
            if let record = manifest.audioFiles[key],
               record.variant == requiredVariant,
               let url = try? resolveContainedURL(relativePath: record.relativeFilePath),
               fileManager.fileExists(atPath: url.path)
            {
                result.append(track)
            }
        }
        return result
    }

    /// Returns all cached `Track` metadata snapshots in `bundleId` (filtered fail-closed for `FamilyMode`
    /// even if some tracks are still downloading).
    public func bundleTracks(forBundleId bundleId: String, familyMode: Bool) -> [Track] {
        lock.lock()
        defer { lock.unlock() }

        guard let bundle = manifest.bundles[bundleId] else {
            return []
        }

        return bundle.trackIds.compactMap { trackId -> Track? in
            guard let track = manifest.tracks[trackId] else {
                return nil
            }
            if familyMode {
                if track.isHiddenInFamilyMode(true) {
                    return nil
                }
                // If explicit with clean variant, only display while in FamilyMode if the bundle
                // targets or has cached the clean slot.
                if track.isExplicit {
                    let targetVariant = bundle.trackVariants[trackId] ?? bundle.familyModeVariant
                    let hasCleanOnDisk = manifest.audioFiles[Self.slotKey(trackId: trackId, variant: .clean)] != nil
                    if targetVariant != .clean && !hasCleanOnDisk {
                        return nil
                    }
                }
            }
            return track
        }
    }

    /// Computes deduplicated disk usage across all cached audio, square artwork, and lyrics files.
    public func storageSummary() -> OfflineStorageSummary {
        lock.lock()
        defer { lock.unlock() }

        let audioBytes = manifest.audioFiles.values.reduce(Int64(0)) { $0 + $1.byteSize }
        let artworkBytes = manifest.artworkFiles.values.reduce(Int64(0)) { $0 + $1.byteSize }
        let lyricsBytes = manifest.lyricsFiles.values.reduce(Int64(0)) { $0 + $1.byteSize }

        return OfflineStorageSummary(
            bundleCount: manifest.bundles.count,
            cachedTrackFileCount: manifest.audioFiles.count,
            cachedArtworkCount: manifest.artworkFiles.count,
            cachedLyricsCount: manifest.lyricsFiles.count,
            audioBytes: audioBytes,
            artworkBytes: artworkBytes,
            lyricsBytes: lyricsBytes
        )
    }

    // MARK: - Bundle & Asset Mutations

    /// Creates or updates a bundle registration in the manifest, enforcing fail-closed `FamilyMode`
    /// track filtering and storing each track's required variant slot for reference counting.
    @discardableResult
    public func upsertBundle(
        from request: OfflineBundleRequest,
        status: OfflineBundleDownloadState = .pending,
        lastError: String? = nil
    ) throws -> StoredOfflineBundle {
        lock.lock()
        defer { lock.unlock() }

        let safeTracks = AudioStreamResolver.filterPlayableTracks(
            request.tracks,
            familyMode: request.familyMode
        )

        var orderedTrackIds: [String] = []
        var seen = Set<String>()
        var trackVariants: [String: StreamAudioVariant] = [:]

        for track in safeTracks {
            guard !seen.contains(track.id) else { continue }
            let requiredVariant = try OfflineVariantGuard.requiredVariant(
                for: track,
                familyMode: request.familyMode
            )
            seen.insert(track.id)
            orderedTrackIds.append(track.id)
            trackVariants[track.id] = requiredVariant
            manifest.tracks[track.id] = track
        }

        let familyModeVariant: StreamAudioVariant = request.familyMode ? .clean : .original
        let timestamp = Self.iso8601Timestamp(nowProvider())
        let resolvedArtworkHash = request.artworkHash ?? safeTracks.first?.artworkHash

        let draft = StoredOfflineBundle(
            id: request.id,
            kind: request.kind,
            sourceId: request.sourceId,
            name: request.name,
            subtitle: request.subtitle,
            artworkHash: resolvedArtworkHash,
            qualityTier: request.qualityTier,
            familyModeVariant: familyModeVariant,
            trackIds: orderedTrackIds,
            trackVariants: trackVariants,
            cachedTrackIds: [],
            downloadedBytes: 0,
            status: status,
            lastError: lastError,
            updatedAt: timestamp
        )

        let reconciled = reconcileBundleMetrics(draft, statusOverride: status, errorOverride: lastError)
        manifest.bundles[reconciled.id] = reconciled
        pruneUnreferencedFilesLocked()
        try persistManifestLocked()
        return reconciled
    }

    /// Updates status / error message on an existing bundle and recalculates cached counts & byte totals.
    @discardableResult
    public func updateBundleStatus(
        bundleId: String,
        status: OfflineBundleDownloadState,
        lastError: String? = nil
    ) throws -> StoredOfflineBundle? {
        lock.lock()
        defer { lock.unlock() }

        guard let existing = manifest.bundles[bundleId] else {
            return nil
        }
        let updated = reconcileBundleMetrics(
            existing,
            statusOverride: status,
            errorOverride: lastError
        )
        manifest.bundles[bundleId] = updated
        try persistManifestLocked()
        return updated
    }

    /// Commits a downloaded audio file into `Application Support/HumOffline/<profileId>/audio/`,
    /// validating `X-Hum-Audio-Variant` fail-closed before touching disk or manifest, excluding the
    /// committed file from iCloud backup, and updating every bundle that references `(trackId, variant)`.
    @discardableResult
    public func commitDownloadedAudio(
        fromTemporaryURL tempFileURL: URL,
        track: Track,
        requestedVariant: StreamAudioVariant,
        responseAudioVariantHeader: StreamAudioVariant?,
        qualityTier: AudioQualityTier,
        contentType: String? = nil
    ) throws -> OfflineTrackAudioRecord {
        // Fail-closed FamilyMode check BEFORE writing any bytes into the OfflineStore.
        if requestedVariant == .clean && track.isExplicit && !track.hasCleanVariant {
            throw OfflineStoreError.blockedExplicitInFamilyMode(trackId: track.id)
        }
        let validatedVariant = try OfflineVariantGuard.validateDownloadHeader(
            requestedVariant: requestedVariant,
            headerVariant: responseAudioVariantHeader
        )

        let data = try Data(contentsOf: tempFileURL, options: [.mappedIfSafe])
        guard !data.isEmpty else {
            throw OfflineStoreError.emptyPayload
        }

        return try commitDownloadedAudioData(
            data,
            track: track,
            requestedVariant: validatedVariant,
            responseAudioVariantHeader: responseAudioVariantHeader,
            qualityTier: qualityTier,
            contentType: contentType
        )
    }

    /// Commits validated audio bytes atomically into `audio/<safeTrackId>-<variant>.<ext>` with
    /// `isExcludedFromBackup = true` and SHA-256 digest.
    @discardableResult
    public func commitDownloadedAudioData(
        _ data: Data,
        track: Track,
        requestedVariant: StreamAudioVariant,
        responseAudioVariantHeader: StreamAudioVariant?,
        qualityTier: AudioQualityTier,
        contentType: String? = nil
    ) throws -> OfflineTrackAudioRecord {
        if requestedVariant == .clean && track.isExplicit && !track.hasCleanVariant {
            throw OfflineStoreError.blockedExplicitInFamilyMode(trackId: track.id)
        }
        let validatedVariant = try OfflineVariantGuard.validateDownloadHeader(
            requestedVariant: requestedVariant,
            headerVariant: responseAudioVariantHeader
        )
        guard !data.isEmpty else {
            throw OfflineStoreError.emptyPayload
        }

        let sha256Hex = OfflineVariantGuard.sha256Hex(of: data)
        let ext = Self.fileExtension(forContentType: contentType, qualityTier: qualityTier)
        let stem = Self.safeFileStem(for: track.id)
        let relativePath = "\(Self.audioDirectoryName)/\(stem)-\(validatedVariant.rawValue).\(ext)"
        let destinationURL = try resolveContainedURL(relativePath: relativePath)

        lock.lock()
        defer { lock.unlock() }

        try ensureSubdirectory(Self.audioDirectoryName)
        let key = Self.slotKey(trackId: track.id, variant: validatedVariant)
        if let previous = manifest.audioFiles[key],
           previous.relativeFilePath != relativePath,
           let oldURL = try? resolveContainedURL(relativePath: previous.relativeFilePath)
        {
            try? fileManager.removeItem(at: oldURL)
        }

        try data.write(to: destinationURL, options: [.atomic])
        try excludeFromBackup(url: destinationURL)

        let record = OfflineTrackAudioRecord(
            slotKey: key,
            trackId: track.id,
            variant: validatedVariant,
            qualityTier: qualityTier,
            relativeFilePath: relativePath,
            byteSize: Int64(data.count),
            sha256Hex: sha256Hex,
            contentType: contentType,
            downloadedAt: Self.iso8601Timestamp(nowProvider())
        )

        manifest.audioFiles[key] = record
        if manifest.tracks[track.id] == nil {
            manifest.tracks[track.id] = track
        }
        reconcileAllBundlesLocked()
        try persistManifestLocked()
        return record
    }

    /// Commits square `Artwork` bytes (`512x512`) into `artwork/<hash>-square.jpg` with backup exclusion.
    @discardableResult
    public func commitArtworkData(_ data: Data, forHash rawHash: String) throws -> OfflineArtworkRecord {
        let normalized = rawHash.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard NowPlayingArtworkCache.isValidArtworkHash(normalized) else {
            throw OfflineStoreError.invalidIdentifier(rawHash)
        }
        guard !data.isEmpty else {
            throw OfflineStoreError.emptyPayload
        }

        let relativePath = "\(Self.artworkDirectoryName)/\(normalized)-square.jpg"
        let destinationURL = try resolveContainedURL(relativePath: relativePath)

        lock.lock()
        defer { lock.unlock() }

        try ensureSubdirectory(Self.artworkDirectoryName)
        try data.write(to: destinationURL, options: [.atomic])
        try excludeFromBackup(url: destinationURL)

        let record = OfflineArtworkRecord(
            artworkHash: normalized,
            relativeFilePath: relativePath,
            byteSize: Int64(data.count),
            downloadedAt: Self.iso8601Timestamp(nowProvider())
        )
        manifest.artworkFiles[normalized] = record
        try persistManifestLocked()
        return record
    }

    /// Commits `Lyrics` JSON into `lyrics/<safeTrackId>.json` with backup exclusion.
    @discardableResult
    public func commitLyrics(_ lyrics: Lyrics, forTrackId trackId: String) throws -> OfflineLyricsRecord {
        let trimmed = trackId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw OfflineStoreError.invalidIdentifier(trackId)
        }

        let data = try encoder.encode(lyrics)
        let stem = Self.safeFileStem(for: trimmed)
        let relativePath = "\(Self.lyricsDirectoryName)/\(stem).json"
        let destinationURL = try resolveContainedURL(relativePath: relativePath)

        lock.lock()
        defer { lock.unlock() }

        try ensureSubdirectory(Self.lyricsDirectoryName)
        try data.write(to: destinationURL, options: [.atomic])
        try excludeFromBackup(url: destinationURL)

        let record = OfflineLyricsRecord(
            trackId: trimmed,
            relativeFilePath: relativePath,
            byteSize: Int64(data.count),
            downloadedAt: Self.iso8601Timestamp(nowProvider())
        )
        manifest.lyricsFiles[trimmed] = record
        try persistManifestLocked()
        return record
    }

    /// Updates a cached `Track`'s `Preference` (e.g. when liking/disliking offline) so offline UI
    /// reflects the change immediately without waiting for network sync.
    @discardableResult
    public func updateCachedTrackPreference(trackId: String, preference: Preference) throws -> Track? {
        lock.lock()
        defer { lock.unlock() }

        guard let existing = manifest.tracks[trackId] else {
            return nil
        }
        let updated = Track(
            id: existing.id,
            libraryRootId: existing.libraryRootId,
            relativePath: existing.relativePath,
            contentHash: existing.contentHash,
            artworkHash: existing.artworkHash,
            codec: existing.codec,
            bitrateKbps: existing.bitrateKbps,
            durationSeconds: existing.durationSeconds,
            sizeBytes: existing.sizeBytes,
            mtimeMs: existing.mtimeMs,
            metadata: existing.metadata,
            preference: preference,
            tags: existing.tags,
            autoVibeIds: existing.autoVibeIds,
            playCount: existing.playCount,
            addedAt: existing.addedAt,
            updatedAt: Self.iso8601Timestamp(nowProvider()),
            missing: existing.missing,
            contentRating: existing.contentRating,
            contentRatingSource: existing.contentRatingSource,
            cleanVariantKind: existing.cleanVariantKind
        )
        manifest.tracks[trackId] = updated
        try persistManifestLocked()
        return updated
    }

    /// Updates a cached `Track` snapshot from a fresh server response.
    public func updateCachedTrack(_ track: Track) throws {
        lock.lock()
        defer { lock.unlock() }

        guard manifest.tracks[track.id] != nil else {
            return
        }
        manifest.tracks[track.id] = track
        try persistManifestLocked()
    }

    /// Deletes a single `OfflineBundle` and garbage-collects ONLY audio, artwork, lyrics, and track
    /// records that are no longer referenced by any remaining `OfflineBundle`.
    public func deleteBundle(id bundleId: String) throws {
        lock.lock()
        defer { lock.unlock() }

        guard manifest.bundles.removeValue(forKey: bundleId) != nil else {
            return
        }
        pruneUnreferencedFilesLocked()
        try persistManifestLocked()
    }

    /// Removes all `OfflineBundle`s and deletes every cached audio, artwork, and lyrics file for
    /// this profile while keeping the empty excluded root directory intact.
    public func clearAllBundles() throws {
        lock.lock()
        defer { lock.unlock() }

        manifest.bundles.removeAll()
        pruneUnreferencedFilesLocked()
        try persistManifestLocked()
    }

    /// Re-reads the manifest from disk (primarily useful for tests verifying persistence across restarts).
    public func reloadFromDisk() {
        lock.lock()
        defer { lock.unlock() }
        loadManifestIfPresent()
    }

    // MARK: - Reference Counting & Garbage Collection

    private func pruneUnreferencedFilesLocked() {
        var referencedTrackIds = Set<String>()
        var referencedAudioSlotKeys = Set<String>()
        var referencedArtworkHashes = Set<String>()

        for bundle in manifest.bundles.values {
            if let bundleArt = bundle.artworkHash?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
               NowPlayingArtworkCache.isValidArtworkHash(bundleArt)
            {
                referencedArtworkHashes.insert(bundleArt)
            }
            for trackId in bundle.trackIds {
                referencedTrackIds.insert(trackId)
                let variant = bundle.trackVariants[trackId] ?? {
                    if bundle.familyModeVariant == .clean,
                       let track = manifest.tracks[trackId],
                       track.isExplicit && track.hasCleanVariant
                    {
                        return .clean
                    }
                    return .original
                }()
                referencedAudioSlotKeys.insert(Self.slotKey(trackId: trackId, variant: variant))

                if let art = manifest.tracks[trackId]?.artworkHash?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                   NowPlayingArtworkCache.isValidArtworkHash(art)
                {
                    referencedArtworkHashes.insert(art)
                }
            }
        }

        // Remove unreferenced audio files
        let staleAudioKeys = manifest.audioFiles.keys.filter { !referencedAudioSlotKeys.contains($0) }
        for key in staleAudioKeys {
            if let record = manifest.audioFiles.removeValue(forKey: key),
               let url = try? resolveContainedURL(relativePath: record.relativeFilePath)
            {
                try? fileManager.removeItem(at: url)
            }
        }

        // Remove unreferenced artwork files
        let staleArtworkHashes = manifest.artworkFiles.keys.filter { !referencedArtworkHashes.contains($0) }
        for hash in staleArtworkHashes {
            if let record = manifest.artworkFiles.removeValue(forKey: hash),
               let url = try? resolveContainedURL(relativePath: record.relativeFilePath)
            {
                try? fileManager.removeItem(at: url)
            }
        }

        // Remove unreferenced lyrics files
        let staleLyricsIds = manifest.lyricsFiles.keys.filter { !referencedTrackIds.contains($0) }
        for trackId in staleLyricsIds {
            if let record = manifest.lyricsFiles.removeValue(forKey: trackId),
               let url = try? resolveContainedURL(relativePath: record.relativeFilePath)
            {
                try? fileManager.removeItem(at: url)
            }
        }

        // Remove unreferenced track metadata
        let staleTrackIds = manifest.tracks.keys.filter { !referencedTrackIds.contains($0) }
        for trackId in staleTrackIds {
            manifest.tracks.removeValue(forKey: trackId)
        }
    }

    private func reconcileAllBundlesLocked() {
        for (bundleId, bundle) in manifest.bundles {
            manifest.bundles[bundleId] = reconcileBundleMetrics(
                bundle,
                statusOverride: nil,
                errorOverride: nil
            )
        }
    }

    private func reconcileBundleMetrics(
        _ bundle: StoredOfflineBundle,
        statusOverride: OfflineBundleDownloadState?,
        errorOverride: String?
    ) -> StoredOfflineBundle {
        var cachedIds: [String] = []
        var totalBytes: Int64 = 0

        for trackId in bundle.trackIds {
            let variant = bundle.trackVariants[trackId] ?? .original
            let key = Self.slotKey(trackId: trackId, variant: variant)
            if let record = manifest.audioFiles[key],
               record.variant == variant,
               let url = try? resolveContainedURL(relativePath: record.relativeFilePath),
               fileManager.fileExists(atPath: url.path)
            {
                cachedIds.append(trackId)
                totalBytes += record.byteSize
            }
        }

        let resolvedStatus: OfflineBundleDownloadState
        if let statusOverride {
            resolvedStatus = statusOverride
        } else if !bundle.trackIds.isEmpty && cachedIds.count >= bundle.trackIds.count {
            resolvedStatus = .ready
        } else {
            resolvedStatus = bundle.status
        }

        let resolvedError: String?
        if let errorOverride {
            resolvedError = errorOverride
        } else if resolvedStatus == .ready || resolvedStatus == .downloading {
            resolvedError = nil
        } else {
            resolvedError = bundle.lastError
        }

        return StoredOfflineBundle(
            id: bundle.id,
            kind: bundle.kind,
            sourceId: bundle.sourceId,
            name: bundle.name,
            subtitle: bundle.subtitle,
            artworkHash: bundle.artworkHash,
            qualityTier: bundle.qualityTier,
            familyModeVariant: bundle.familyModeVariant,
            trackIds: bundle.trackIds,
            trackVariants: bundle.trackVariants,
            cachedTrackIds: cachedIds,
            downloadedBytes: totalBytes,
            status: resolvedStatus,
            lastError: resolvedError,
            updatedAt: Self.iso8601Timestamp(nowProvider())
        )
    }

    // MARK: - Filesystem & Atomic Persistence

    private var manifestFileURL: URL {
        rootDirectoryURL.appendingPathComponent(Self.manifestFileName, isDirectory: false)
    }

    private func ensureDirectoryStructure(baseDirectoryURL: URL) throws {
        try fileManager.createDirectory(at: baseDirectoryURL, withIntermediateDirectories: true)
        try excludeFromBackup(url: baseDirectoryURL)

        try fileManager.createDirectory(at: rootDirectoryURL, withIntermediateDirectories: true)
        try excludeFromBackup(url: rootDirectoryURL)

        for subdir in [Self.audioDirectoryName, Self.artworkDirectoryName, Self.lyricsDirectoryName] {
            try ensureSubdirectory(subdir)
        }
    }

    private func ensureSubdirectory(_ name: String) throws {
        let dirURL = rootDirectoryURL.appendingPathComponent(name, isDirectory: true)
        if !fileManager.fileExists(atPath: dirURL.path) {
            try fileManager.createDirectory(at: dirURL, withIntermediateDirectories: true)
        }
        try excludeFromBackup(url: dirURL)
    }

    private func excludeFromBackup(url: URL) throws {
        var mutableURL = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try mutableURL.setResourceValues(values)
    }

    private func loadManifestIfPresent() {
        guard fileManager.fileExists(atPath: manifestFileURL.path),
              let data = try? Data(contentsOf: manifestFileURL),
              let decoded = try? decoder.decode(OfflineManifest.self, from: data),
              decoded.profileId == profileId
        else {
            return
        }
        manifest = decoded
        reconcileAllBundlesLocked()
    }

    private func persistManifestLocked() throws {
        manifest.updatedAt = Self.iso8601Timestamp(nowProvider())
        let data = try encoder.encode(manifest)
        try data.write(to: manifestFileURL, options: [.atomic])
        try excludeFromBackup(url: manifestFileURL)
    }

    private func resolveContainedURL(relativePath: String) throws -> URL {
        guard !relativePath.isEmpty,
              !relativePath.hasPrefix("/"),
              !relativePath.contains("\\"),
              !relativePath.contains("\0")
        else {
            throw OfflineStoreError.invalidRelativePath(relativePath)
        }
        let segments = relativePath.split(separator: "/", omittingEmptySubsequences: false)
        for segment in segments {
            if segment.isEmpty || segment == "." || segment == ".." {
                throw OfflineStoreError.invalidRelativePath(relativePath)
            }
        }
        let candidate = rootDirectoryURL.appendingPathComponent(relativePath, isDirectory: false).standardizedFileURL
        let resolvedRoot = rootDirectoryURL.resolvingSymlinksInPath().standardizedFileURL
        let resolvedCandidate = candidate.resolvingSymlinksInPath().standardizedFileURL
        let rootPrefix = resolvedRoot.path.hasSuffix("/")
            ? resolvedRoot.path
            : resolvedRoot.path + "/"
        guard resolvedCandidate.path.hasPrefix(rootPrefix) else {
            throw OfflineStoreError.invalidRelativePath(relativePath)
        }
        return candidate
    }

    private static func safeFileStem(for identifier: String) -> String {
        let trimmed = identifier.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && trimmed.count <= 96 {
            let isSafe = trimmed.unicodeScalars.allSatisfy { scalar in
                (scalar.value >= 48 && scalar.value <= 57)
                    || (scalar.value >= 65 && scalar.value <= 90)
                    || (scalar.value >= 97 && scalar.value <= 122)
                    || scalar.value == 45
                    || scalar.value == 95
            }
            if isSafe {
                return trimmed
            }
        }
        return OfflineVariantGuard.sha256Hex(of: Data(identifier.utf8))
    }

    private static func fileExtension(forContentType contentType: String?, qualityTier: AudioQualityTier) -> String {
        let normalized = (contentType ?? "").lowercased()
        if normalized.contains("flac") {
            return "flac"
        }
        if normalized.contains("mpeg") || normalized.contains("mp3") {
            return "mp3"
        }
        if normalized.contains("wav") || normalized.contains("wave") {
            return "wav"
        }
        if normalized.contains("aac") && !normalized.contains("mp4") {
            return "aac"
        }
        // `high` (256k AAC) and `compact` (128k AAC) transcodes produce M4A / fragmented MP4 AAC audio.
        _ = qualityTier
        return "m4a"
    }

    private static func iso8601Timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: date)
    }
}
