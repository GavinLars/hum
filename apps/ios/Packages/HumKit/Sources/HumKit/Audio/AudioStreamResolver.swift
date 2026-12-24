import Foundation

/// Seam implemented by Ticket 070's disk-backed `OfflineStore` so `HumAudioEngine` plays locally
/// cached `file://` audio and square `Artwork` automatically when available.
/// Implementations MUST enforce `FamilyMode` variant isolation: never return `.original` explicit
/// bytes when `.clean` is requested.
public protocol OfflineMediaResolving: Sendable {
    func localAudioURL(forTrackId trackId: String, variant: StreamAudioVariant) -> URL?
    func localArtworkURL(forHash artworkHash: String, square: Bool) -> URL?
}

public extension OfflineMediaResolving {
    func localArtworkURL(forHash artworkHash: String, square: Bool) -> URL? {
        nil
    }
}

/// Discriminated resolution result for playing a `Track` — makes illegal playback states
/// (such as streaming an un-cleaned explicit Track during `FamilyMode` or omitting auth) unrepresentable.
public enum ResolvedPlaybackSource: Equatable, Sendable {
    case localFile(url: URL, variant: StreamAudioVariant)
    case remoteStream(
        url: URL,
        headers: [String: String],
        effectiveQuality: AudioQualityTier,
        variant: StreamAudioVariant
    )
    case blockedExplicitInFamilyMode(trackId: String)
    case missingAuthentication

    public var isPlayable: Bool {
        switch self {
        case .localFile, .remoteStream:
            return true
        case .blockedExplicitInFamilyMode, .missingAuthentication:
            return false
        }
    }

    public var variant: StreamAudioVariant? {
        switch self {
        case let .localFile(_, variant),
             let .remoteStream(_, _, _, variant):
            return variant
        case .blockedExplicitInFamilyMode, .missingAuthentication:
            return nil
        }
    }
}

/// Pure, fail-closed resolver mapping `(Track, AudioQualityTier, familyMode, bearerToken, OfflineMediaResolving?)`
/// into a `ResolvedPlaybackSource` (`file://` or authenticated `GET /api/tracks/:id/stream`).
public enum AudioStreamResolver {
    /// AVFoundation dictionary key for passing HTTP headers to `AVURLAsset(url:options:)`.
    public static let avURLAssetHTTPHeaderFieldsKey = "AVURLAssetHTTPHeaderFieldsKey"

    /// Mirrors `packages/media-streamer/src/profile.ts` iOS codec support (`mp3`, `aac`/`m4a`,
    /// `alac`, `wav`/`pcm`, `flac`). `.opus`, `.ogg`, `.wma`, and unknown formats require transcoding.
    public static func isIOSNativeCodec(codec: String, relativePath: String) -> Bool {
        let codecRaw = codec.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let normalizedPath = relativePath.replacingOccurrences(of: "\\", with: "/")
        let ext = URL(fileURLWithPath: normalizedPath).pathExtension.lowercased()

        if codecRaw.contains("alac") {
            return true
        }
        if codecRaw.contains("wma") || ext == "wma" {
            return false
        }
        if codecRaw.contains("opus") || ext == "opus" {
            return false
        }
        if codecRaw.contains("vorbis") || codecRaw == "ogg" || ext == "ogg" {
            return false
        }
        if codecRaw.contains("flac") || ext == "flac" {
            return true
        }
        if codecRaw.contains("mp3") || codecRaw.contains("layer 3") || codecRaw == "mpeg" || ext == "mp3" {
            return true
        }
        if codecRaw.contains("aac") || codecRaw.contains("mp4a") || ext == "aac" {
            return true
        }
        if ext == "m4a" || ext == "mp4" || codecRaw.contains("mp4") || codecRaw == "m4a" {
            return true
        }
        if codecRaw.contains("pcm") || codecRaw.contains("wav") || codecRaw.contains("wave") || ext == "wav" {
            return true
        }
        return false
    }

    public static func isIOSNativeTrack(_ track: Track) -> Bool {
        isIOSNativeCodec(codec: track.codec, relativePath: track.relativePath)
    }

    /// Resolves the effective `AudioQualityTier` for a Track on iOS:
    /// - `.compact` -> `.compact` (`128 kbps` AAC-LC)
    /// - `.high` -> `.high` (`256 kbps` AAC-LC default for `.opus` & bandwidth-friendly streaming)
    /// - `.direct` -> `.direct` for lossless/iOS-native files (`FLAC`, `ALAC`, `M4A`, `MP3`, `WAV`),
    ///   automatically falling back to `.high` (`256 kbps` AAC-LC) for `.opus`/incompatible codecs.
    public static func resolveEffectiveQuality(
        for track: Track,
        preferredQuality: AudioQualityTier
    ) -> AudioQualityTier {
        switch preferredQuality {
        case .compact:
            return .compact
        case .high:
            return .high
        case .direct:
            return isIOSNativeTrack(track) ? .direct : .high
        }
    }

    /// Filters a list of Tracks fail-closed when `FamilyMode` is active, removing explicit Tracks
    /// that lack an active `CleanVariant`.
    public static func filterPlayableTracks(_ tracks: [Track], familyMode: Bool) -> [Track] {
        guard familyMode else {
            return tracks
        }
        return tracks.filter { !$0.isHiddenInFamilyMode(true) }
    }

    /// Resolves `StreamURLOptions` for remote streaming or prewarming, returning `nil` if the Track
    /// is blocked fail-closed by `FamilyMode`.
    /// When `deliveryMode == .progressive`, attaches `?mode=progressive` for remote transcoded
    /// streams (`effectiveQuality != .direct`).
    public static func resolveStreamURLOptions(
        for track: Track,
        preferredQuality: AudioQualityTier,
        familyMode: Bool,
        deliveryMode: StreamDeliveryMode? = nil
    ) -> (options: StreamURLOptions, effectiveQuality: AudioQualityTier, variant: StreamAudioVariant)? {
        // Fail closed: never produce a stream URL for an un-cleaned explicit Track in FamilyMode.
        if track.isHiddenInFamilyMode(familyMode) {
            return nil
        }

        let effectiveQuality = resolveEffectiveQuality(for: track, preferredQuality: preferredQuality)

        let variant: StreamAudioVariant
        let queryVariant: StreamAudioVariant?
        if familyMode && track.isExplicit && track.hasCleanVariant {
            variant = .clean
            queryVariant = .clean
        } else if !familyMode && (track.hasCleanVariant || track.isExplicit) {
            // Explicitly pass `?variant=original` when FamilyMode is off on explicit/cleaned tracks
            // so toggling FamilyMode off never races against an in-flight `PATCH /api/settings`.
            variant = .original
            queryVariant = .original
        } else {
            variant = .original
            queryVariant = nil
        }

        let resolvedMode: StreamDeliveryMode?
        switch deliveryMode {
        case .progressive:
            resolvedMode = effectiveQuality != .direct ? .progressive : nil
        case .cached:
            resolvedMode = .cached
        case nil:
            resolvedMode = nil
        }

        let options = StreamURLOptions(
            quality: effectiveQuality,
            ios: true,
            variant: queryVariant,
            mode: resolvedMode
        )
        return (options, effectiveQuality, variant)
    }

    /// Resolves the complete playback source for a Track, checking:
    /// 1. Fail-closed `FamilyMode` policy (blocks un-cleaned explicit Tracks even if cached offline).
    /// 2. Local `file://` URL via `OfflineMediaResolving` (Ticket 070 seam).
    /// 3. Authenticated remote stream URL with `Authorization: Bearer <token>` header (never in URL).
    public static func resolveSource(
        for track: Track,
        preferredQuality: AudioQualityTier,
        familyMode: Bool,
        urlBuilder: HumURLBuilder,
        bearerToken: String?,
        offlineResolver: OfflineMediaResolving? = nil,
        deliveryMode: StreamDeliveryMode? = nil
    ) throws -> ResolvedPlaybackSource {
        guard let resolved = resolveStreamURLOptions(
            for: track,
            preferredQuality: preferredQuality,
            familyMode: familyMode,
            deliveryMode: deliveryMode
        ) else {
            return .blockedExplicitInFamilyMode(trackId: track.id)
        }

        if let localURL = offlineResolver?.localAudioURL(forTrackId: track.id, variant: resolved.variant),
           localURL.isFileURL
        {
            return .localFile(url: localURL, variant: resolved.variant)
        }

        guard let bearerToken, !bearerToken.isEmpty else {
            return .missingAuthentication
        }

        let streamURL = try urlBuilder.trackStreamURL(trackId: track.id, options: resolved.options)
        return .remoteStream(
            url: streamURL,
            headers: ["Authorization": "Bearer \(bearerToken)"],
            effectiveQuality: resolved.effectiveQuality,
            variant: resolved.variant
        )
    }
}
