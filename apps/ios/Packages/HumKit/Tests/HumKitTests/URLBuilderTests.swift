import Foundation
import XCTest
@testable import HumKit

final class URLBuilderTests: XCTestCase {
    func testServerURLValidatorNormalizationAndSecurity() throws {
        let normalized = try ServerURLValidator.normalize("  https://gavins-pc.tail892ada.ts.net:4173/api/  ")
        XCTAssertEqual(normalized.absoluteString, "https://gavins-pc.tail892ada.ts.net:4173")

        let bareHost = try ServerURLValidator.normalize("gavins-pc.tail892ada.ts.net:4173")
        XCTAssertEqual(bareHost.absoluteString, "https://gavins-pc.tail892ada.ts.net:4173")

        let loopback = try ServerURLValidator.normalize("http://127.0.0.1:4173/")
        XCTAssertEqual(loopback.absoluteString, "http://127.0.0.1:4173")

        XCTAssertThrowsError(try ServerURLValidator.normalize("http://gavins-pc.tail892ada.ts.net:4173")) { error in
            guard case .invalidServerURL = error as? HumAPIError else {
                return XCTFail("Expected invalidServerURL for non-loopback HTTP")
            }
        }

        XCTAssertThrowsError(try ServerURLValidator.normalize("https://user:pass@gavins-pc.tail892ada.ts.net:4173")) { error in
            guard case .invalidServerURL = error as? HumAPIError else {
                return XCTFail("Expected invalidServerURL for embedded credentials")
            }
        }

        XCTAssertThrowsError(try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173?token=abc")) { error in
            guard case .invalidServerURL = error as? HumAPIError else {
                return XCTFail("Expected invalidServerURL for query parameters")
            }
        }
    }

    func testStreamURLWithAllAudioQualityTiers() throws {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let builder = HumURLBuilder(baseURL: baseURL)

        for tier in AudioQualityTier.allCases {
            let url = try builder.trackStreamURL(
                trackId: "trk/with space?id",
                options: StreamURLOptions(quality: tier, ios: true, variant: .clean)
            )
            let components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
            XCTAssertEqual(components.percentEncodedPath, "/api/tracks/trk%2Fwith%20space%3Fid/stream")

            let queryMap = Dictionary(
                uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }
            )
            XCTAssertEqual(queryMap["quality"], tier.rawValue)
            XCTAssertEqual(queryMap["ios"], "1")
            XCTAssertEqual(queryMap["variant"], "clean")
            XCTAssertNil(queryMap["mode"])
            XCTAssertNil(queryMap["token"])
        }

        // Progressive mode attaches `?mode=progressive` without exposing credentials.
        let progressiveURL = try builder.trackStreamURL(
            trackId: "trk-prog",
            options: StreamURLOptions(quality: .high, ios: true, variant: .original, mode: .progressive)
        )
        let progComponents = try XCTUnwrap(URLComponents(url: progressiveURL, resolvingAgainstBaseURL: false))
        let progQuery = Dictionary(
            uniqueKeysWithValues: (progComponents.queryItems ?? []).map { ($0.name, $0.value ?? "") }
        )
        XCTAssertEqual(progQuery["quality"], "high")
        XCTAssertEqual(progQuery["ios"], "1")
        XCTAssertEqual(progQuery["variant"], "original")
        XCTAssertEqual(progQuery["mode"], "progressive")
        XCTAssertNil(progQuery["token"])
    }

    func testArtworkSquareAndOriginalURLs() throws {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let builder = HumURLBuilder(baseURL: baseURL)
        let hash = ContractFixtures.sampleArtworkHash

        let originalURL = try builder.artworkURL(hash: hash, square: false)
        XCTAssertEqual(
            originalURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artwork/\(hash)"
        )

        let squareURL = try builder.artworkURL(hash: hash, square: true)
        XCTAssertEqual(
            squareURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artwork/\(hash)?square=1"
        )

        let portraitURL = try builder.artistPortraitURL(artist: "Sum 41 / Live?")
        XCTAssertEqual(
            portraitURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artists/Sum%2041%20%2F%20Live%3F/portrait"
        )
    }

    func testListTracksQueryParameters() throws {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let builder = HumURLBuilder(baseURL: baseURL)

        let url = try builder.listTracksURL(
            params: ListTracksParams(
                limit: 50,
                cursor: "abc123",
                sortBy: .playCount,
                sortDirection: .desc,
                preference: .liked,
                hideLiveRecordings: true,
                familyMode: false
            )
        )
        let components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        let queryMap = Dictionary(
            uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }
        )
        XCTAssertEqual(components.path, "/api/tracks")
        XCTAssertEqual(queryMap["limit"], "50")
        XCTAssertEqual(queryMap["cursor"], "abc123")
        XCTAssertEqual(queryMap["sortBy"], "playCount")
        XCTAssertEqual(queryMap["sortDirection"], "desc")
        XCTAssertEqual(queryMap["preference"], "liked")
        XCTAssertEqual(queryMap["hideLiveRecordings"], "true")
        XCTAssertEqual(queryMap["familyMode"], "false")
    }

    func testArtistMediaEndpointsAndAuthenticatedHeroVideoAsset() async throws {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let builder = HumURLBuilder(baseURL: baseURL)

        let mediaURL = try builder.artistMediaURL(artist: "AC/DC?")
        XCTAssertEqual(
            mediaURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artists/AC%2FDC%3F/media"
        )

        let heroImageURL = try builder.artistHeroImageURL(artist: "Daft Punk", versionTag: "v123")
        XCTAssertEqual(
            heroImageURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artists/Daft%20Punk/hero-image?v=v123"
        )

        let wordmarkURL = try builder.artistWordmarkURL(artist: "Daft Punk")
        XCTAssertEqual(
            wordmarkURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artists/Daft%20Punk/wordmark"
        )

        let heroVideoURL = try builder.artistHeroVideoURL(artist: "Daft Punk", versionTag: "998877")
        XCTAssertEqual(
            heroVideoURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artists/Daft%20Punk/hero-video?v=998877"
        )
        XCTAssertFalse(heroVideoURL.absoluteString.contains("token"))

        // Relative server path preserves version query and binds strictly to baseURL.
        let resolvedVideo = try builder.resolveArtistMediaURL("/api/artists/Daft%20Punk/hero-video?v=998877665544")
        XCTAssertEqual(
            resolvedVideo.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artists/Daft%20Punk/hero-video?v=998877665544"
        )

        // Reject cross-origin, protocol-relative, and traversal paths.
        for badPath in [
            "https://evil.example.com/api/artists/Daft%20Punk/hero-video",
            "//evil.example.com/api/artists/Daft%20Punk/hero-video",
            "/api/artists/../admin/secret",
            "/api/artists/%2e%2e/admin/secret",
            "/other/path",
            "",
        ] {
            XCTAssertThrowsError(try builder.resolveArtistMediaURL(badPath)) { error in
                guard case .invalidServerURL = error as? HumAPIError else {
                    return XCTFail("Expected invalidServerURL for \(badPath)")
                }
            }
        }

        // Verify HumAPIClient attaches Authorization: Bearer header and never puts token in URL.
        let enriched = try JSONDecoder().decode(
            ArtistMedia.self,
            from: Data(ContractFixtures.artistMediaEnrichedJSON.utf8)
        )
        let client = HumAPIClient(baseURL: baseURL, bearerToken: "hum_secret_token_test")
        let videoAssetOpt = try await client.authenticatedHeroVideoAsset(forArtist: "Daft Punk", media: enriched)
        let videoAsset = try XCTUnwrap(videoAssetOpt)
        XCTAssertEqual(
            videoAsset.url.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/artists/Daft%20Punk/hero-video?v=998877665544"
        )
        XCTAssertEqual(videoAsset.headers["Authorization"], "Bearer hum_secret_token_test")
        XCTAssertFalse(videoAsset.url.absoluteString.contains("hum_secret_token_test"))

        // Fallback artist without heroVideo returns nil cleanly.
        let fallback = try JSONDecoder().decode(
            ArtistMedia.self,
            from: Data(ContractFixtures.artistMediaFallbackJSON.utf8)
        )
        let missingAsset = try await client.authenticatedHeroVideoAsset(
            forArtist: "Local Bedroom Project",
            media: fallback
        )
        XCTAssertNil(missingAsset)

        // Unauthenticated client fails closed and returns nil.
        let unauthedClient = HumAPIClient(baseURL: baseURL, bearerToken: nil)
        let unauthedAsset = try await unauthedClient.authenticatedHeroVideoAsset(
            forArtist: "Daft Punk",
            media: enriched
        )
        XCTAssertNil(unauthedAsset)

        let lyricsOffsetURL = try builder.trackLyricsOffsetURL(trackId: "trk/001?x=1")
        XCTAssertEqual(
            lyricsOffsetURL.absoluteString,
            "https://gavins-pc.tail892ada.ts.net:4173/api/tracks/trk%2F001%3Fx%3D1/lyrics/offset"
        )
    }

    func testEditorialCollectionURL() throws {
        let baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        let builder = HumURLBuilder(baseURL: baseURL)

        let url = try builder.editorialCollectionURL(
            id: .yourEssentials,
            params: GetEditorialCollectionParams(limit: 50, hideLiveRecordings: true, familyMode: false)
        )
        let components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(components.percentEncodedPath, "/api/home/collections/your-essentials")
        let queryMap = Dictionary(
            uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }
        )
        XCTAssertEqual(queryMap["limit"], "50")
        XCTAssertEqual(queryMap["hideLiveRecordings"], "true")
        XCTAssertEqual(queryMap["familyMode"], "false")
    }
}
