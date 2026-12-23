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
            XCTAssertNil(queryMap["token"])
        }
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
}
