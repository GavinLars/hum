import Foundation
import XCTest
@testable import HumKit

private struct StubOfflineResolver: OfflineMediaResolving {
    let audioURLs: [String: URL]
    let artworkURLs: [String: URL]

    init(audioURLs: [String: URL] = [:], artworkURLs: [String: URL] = [:]) {
        self.audioURLs = audioURLs
        self.artworkURLs = artworkURLs
    }

    func localAudioURL(forTrackId trackId: String, variant: StreamAudioVariant) -> URL? {
        audioURLs["\(trackId):\(variant.rawValue)"]
    }

    func localArtworkURL(forHash artworkHash: String, square: Bool) -> URL? {
        artworkURLs["\(artworkHash):\(square ? "sq" : "orig")"]
    }
}

final class StreamResolverAndFamilyModeTests: XCTestCase {
    private var urlBuilder: HumURLBuilder!

    override func setUpWithError() throws {
        try super.setUpWithError()
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        urlBuilder = HumURLBuilder(baseURL: baseURL)
    }

    private func makeTrack(
        id: String,
        codec: String = "opus",
        relativePath: String? = nil,
        contentRating: ContentRating? = .clean,
        cleanVariantKind: CleanVariantKind? = nil
    ) -> Track {
        Track(
            id: id,
            libraryRootId: "root-1",
            relativePath: relativePath ?? "Artist/Album/\(id).\(codec)",
            contentHash: "hash-\(id)",
            artworkHash: ContractFixtures.sampleArtworkHash,
            codec: codec,
            bitrateKbps: 160,
            durationSeconds: 215,
            sizeBytes: 4_500_000,
            mtimeMs: 1_700_000_000_000,
            metadata: TrackMetadata(
                title: "Track \(id)",
                artist: "Artist",
                album: "Album",
                albumArtist: "Artist",
                discNumber: 1,
                trackNumber: 1,
                year: 2026,
                genres: ["Electronic"]
            ),
            preference: .neutral,
            tags: [],
            autoVibeIds: nil,
            playCount: 0,
            addedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            missing: false,
            contentRating: contentRating,
            contentRatingSource: .manual,
            cleanVariantKind: cleanVariantKind
        )
    }

    func testAudioQualityTierResolutionAcrossNativeAndNonNativeCodecs() throws {
        let opusTrack = makeTrack(id: "trk-opus", codec: "Opus", relativePath: "Artist/track.opus")
        let oggTrack = makeTrack(id: "trk-ogg", codec: "Vorbis", relativePath: "Artist/track.ogg")
        let flacTrack = makeTrack(id: "trk-flac", codec: "FLAC", relativePath: "Artist/track.flac")
        let alacTrack = makeTrack(id: "trk-alac", codec: "ALAC", relativePath: "Artist/track.m4a")
        let mp3Track = makeTrack(id: "trk-mp3", codec: "MPEG 1 Layer 3", relativePath: "Artist/track.mp3")
        let wavTrack = makeTrack(id: "trk-wav", codec: "PCM", relativePath: "Artist/track.wav")

        // iOS-native codec detection
        XCTAssertFalse(AudioStreamResolver.isIOSNativeTrack(opusTrack))
        XCTAssertFalse(AudioStreamResolver.isIOSNativeTrack(oggTrack))
        XCTAssertTrue(AudioStreamResolver.isIOSNativeTrack(flacTrack))
        XCTAssertTrue(AudioStreamResolver.isIOSNativeTrack(alacTrack))
        XCTAssertTrue(AudioStreamResolver.isIOSNativeTrack(mp3Track))
        XCTAssertTrue(AudioStreamResolver.isIOSNativeTrack(wavTrack))

        // Default `.high`: 256k AAC for Opus & native tracks alike
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: opusTrack, preferredQuality: .high), .high)
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: flacTrack, preferredQuality: .high), .high)

        // `.direct`: passthrough for lossless/iOS-native, automatic safe fallback to `.high` for `.opus`/`.ogg`
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: flacTrack, preferredQuality: .direct), .direct)
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: alacTrack, preferredQuality: .direct), .direct)
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: mp3Track, preferredQuality: .direct), .direct)
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: wavTrack, preferredQuality: .direct), .direct)
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: opusTrack, preferredQuality: .direct), .high)
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: oggTrack, preferredQuality: .direct), .high)

        // `.compact`: always 128k AAC
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: flacTrack, preferredQuality: .compact), .compact)
        XCTAssertEqual(AudioStreamResolver.resolveEffectiveQuality(for: opusTrack, preferredQuality: .compact), .compact)

        // Verify query parameters and Bearer header hygiene
        let flacDirect = try AudioStreamResolver.resolveSource(
            for: flacTrack,
            preferredQuality: .direct,
            familyMode: false,
            urlBuilder: urlBuilder,
            bearerToken: "secret-token-123"
        )
        guard case let .remoteStream(flacURL, flacHeaders, flacQuality, flacVariant) = flacDirect else {
            return XCTFail("Expected .remoteStream for lossless FLAC")
        }
        XCTAssertEqual(flacQuality, .direct)
        XCTAssertEqual(flacVariant, .original)
        XCTAssertEqual(flacHeaders, ["Authorization": "Bearer secret-token-123"])
        XCTAssertFalse(flacURL.absoluteString.contains("secret-token-123"))
        let flacQuery = queryMap(flacURL)
        XCTAssertEqual(flacQuery["quality"], "direct")
        XCTAssertEqual(flacQuery["ios"], "1")

        let opusDirectFallback = try AudioStreamResolver.resolveSource(
            for: opusTrack,
            preferredQuality: .direct,
            familyMode: false,
            urlBuilder: urlBuilder,
            bearerToken: "secret-token-123"
        )
        guard case let .remoteStream(opusURL, _, opusQuality, _) = opusDirectFallback else {
            return XCTFail("Expected .remoteStream fallback for Opus")
        }
        XCTAssertEqual(opusQuality, .high)
        XCTAssertEqual(queryMap(opusURL)["quality"], "high")
        XCTAssertEqual(queryMap(opusURL)["ios"], "1")
        XCTAssertNil(queryMap(opusURL)["mode"])

        // Progressive delivery mode attaches `?mode=progressive` on remote transcoded streams,
        // while omitting it on direct lossless passthrough streams.
        let opusProgressive = try AudioStreamResolver.resolveSource(
            for: opusTrack,
            preferredQuality: .high,
            familyMode: false,
            urlBuilder: urlBuilder,
            bearerToken: "secret-token-123",
            deliveryMode: .progressive
        )
        guard case let .remoteStream(progOpusURL, _, _, _) = opusProgressive else {
            return XCTFail("Expected progressive .remoteStream for Opus")
        }
        XCTAssertEqual(queryMap(progOpusURL)["mode"], "progressive")

        let flacDirectProgressive = try AudioStreamResolver.resolveSource(
            for: flacTrack,
            preferredQuality: .direct,
            familyMode: false,
            urlBuilder: urlBuilder,
            bearerToken: "secret-token-123",
            deliveryMode: .progressive
        )
        guard case let .remoteStream(progFlacURL, _, _, _) = flacDirectProgressive else {
            return XCTFail("Expected direct .remoteStream for FLAC")
        }
        XCTAssertNil(queryMap(progFlacURL)["mode"])
    }

    @MainActor
    func testFailClosedFamilyModeResolutionAndVariantSelection() throws {
        let explicitUncleaned = makeTrack(id: "trk-exp-raw", contentRating: .explicit, cleanVariantKind: nil)
        let explicitCleaned = makeTrack(id: "trk-exp-clean", contentRating: .explicit, cleanVariantKind: .generatedAudio)
        let explicitLinked = makeTrack(id: "trk-exp-linked", contentRating: .explicit, cleanVariantKind: .linkedTrack)
        let cleanTrack = makeTrack(id: "trk-clean", contentRating: .clean, cleanVariantKind: nil)

        // Filter playable tracks fail-closed
        let filtered = AudioStreamResolver.filterPlayableTracks(
            [explicitUncleaned, explicitCleaned, explicitLinked, cleanTrack],
            familyMode: true
        )
        XCTAssertEqual(filtered.map(\.id), ["trk-exp-clean", "trk-exp-linked", "trk-clean"])

        // Un-cleaned explicit track MUST fail closed in FamilyMode even if an offline file exists!
        let offlineWithOriginal = StubOfflineResolver(
            audioURLs: ["trk-exp-raw:original": URL(fileURLWithPath: "/tmp/trk-exp-raw.m4a")]
        )
        let blocked = try AudioStreamResolver.resolveSource(
            for: explicitUncleaned,
            preferredQuality: .high,
            familyMode: true,
            urlBuilder: urlBuilder,
            bearerToken: "tok",
            offlineResolver: offlineWithOriginal
        )
        XCTAssertEqual(blocked, .blockedExplicitInFamilyMode(trackId: "trk-exp-raw"))
        XCTAssertFalse(blocked.isPlayable)
        XCTAssertNil(AVQueuePlayerBackend.makeAVURLAsset(for: blocked))

        // Cleaned explicit tracks resolve to `?variant=clean` when FamilyMode is active.
        for track in [explicitCleaned, explicitLinked] {
            let resolved = try AudioStreamResolver.resolveSource(
                for: track,
                preferredQuality: .high,
                familyMode: true,
                urlBuilder: urlBuilder,
                bearerToken: "tok"
            )
            guard case let .remoteStream(url, headers, quality, variant) = resolved else {
                return XCTFail("Expected clean .remoteStream for \(track.id)")
            }
            XCTAssertEqual(quality, .high)
            XCTAssertEqual(variant, .clean)
            XCTAssertEqual(headers["Authorization"], "Bearer tok")
            XCTAssertEqual(queryMap(url)["variant"], "clean")
        }

        // When FamilyMode is OFF, explicit/cleaned tracks explicitly request `?variant=original`
        // to avoid racing against an in-flight `PATCH /api/settings` write.
        let originalWhenOff = try AudioStreamResolver.resolveSource(
            for: explicitCleaned,
            preferredQuality: .high,
            familyMode: false,
            urlBuilder: urlBuilder,
            bearerToken: "tok"
        )
        guard case let .remoteStream(origURL, _, _, origVariant) = originalWhenOff else {
            return XCTFail("Expected original .remoteStream")
        }
        XCTAssertEqual(origVariant, .original)
        XCTAssertEqual(queryMap(origURL)["variant"], "original")
    }

    @MainActor
    func testOfflineLocalFileSeamPrioritizesCleanFileAndRejectsNonFileURLs() throws {
        let explicitCleaned = makeTrack(id: "trk-exp", contentRating: .explicit, cleanVariantKind: .generatedAudio)
        let cleanFile = URL(fileURLWithPath: "/tmp/offline/trk-exp-clean.m4a")
        let originalFile = URL(fileURLWithPath: "/tmp/offline/trk-exp-orig.m4a")

        let offline = StubOfflineResolver(
            audioURLs: [
                "trk-exp:clean": cleanFile,
                "trk-exp:original": originalFile,
            ]
        )

        // Works offline even when bearerToken is nil!
        let cleanLocal = try AudioStreamResolver.resolveSource(
            for: explicitCleaned,
            preferredQuality: .compact,
            familyMode: true,
            urlBuilder: urlBuilder,
            bearerToken: nil,
            offlineResolver: offline
        )
        XCTAssertEqual(cleanLocal, .localFile(url: cleanFile, variant: .clean))
        XCTAssertNotNil(AVQueuePlayerBackend.makeAVURLAsset(for: cleanLocal))

        // When FamilyMode is off, resolves `.original` offline file.
        let originalLocal = try AudioStreamResolver.resolveSource(
            for: explicitCleaned,
            preferredQuality: .high,
            familyMode: false,
            urlBuilder: urlBuilder,
            bearerToken: nil,
            offlineResolver: offline
        )
        XCTAssertEqual(originalLocal, .localFile(url: originalFile, variant: .original))

        // Non-file URL returned by a buggy resolver must be ignored and fall back to remote/auth check.
        let badOffline = StubOfflineResolver(
            audioURLs: ["trk-exp:clean": URL(string: "https://evil.example/audio.m4a")!]
        )
        let missingAuth = try AudioStreamResolver.resolveSource(
            for: explicitCleaned,
            preferredQuality: .high,
            familyMode: true,
            urlBuilder: urlBuilder,
            bearerToken: nil,
            offlineResolver: badOffline
        )
        XCTAssertEqual(missingAuth, .missingAuthentication)
        XCTAssertNil(AVQueuePlayerBackend.makeAVURLAsset(for: missingAuth))
    }

    private func queryMap(_ url: URL) -> [String: String] {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return [:]
        }
        return Dictionary(
            uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }
        )
    }
}
