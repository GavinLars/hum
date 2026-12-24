import Foundation
import XCTest
@testable import HumKit

final class ArtistDiscographyClassifierTests: XCTestCase {
    private func makeAlbum(
        title: String,
        year: Int? = nil,
        trackCount: Int = 10,
        duration: Double = 2400
    ) -> AlbumSummary {
        AlbumSummary(
            album: title,
            artist: "Test Artist",
            artworkHash: ContractFixtures.sampleArtworkHash,
            year: year,
            trackCount: trackCount,
            totalDurationSeconds: duration
        )
    }

    func testClassifiesAlbumsEPsAndSinglesByTitleAndTrackCount() {
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Random Access Memories", trackCount: 13)),
            .album
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Seven Wonders", trackCount: 7)),
            .album
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Midnight EP", trackCount: 4)),
            .ep
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Acoustic Sessions - EP", trackCount: 8)),
            .ep
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Summer (EP)", trackCount: 5)),
            .ep
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Five Cuts", trackCount: 5)),
            .ep
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Get Lucky - Single", trackCount: 3)),
            .single
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Lead Track (Single)", trackCount: 1)),
            .single
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Radio Edit [Single]", trackCount: 2)),
            .single
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Double A-Side", trackCount: 2)),
            .single
        )
    }

    func testDoesNotMisclassifyWordsEndingInEpOrContainingSingle() {
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Deep Sleep", trackCount: 11)),
            .album
        )
        XCTAssertEqual(
            ArtistDiscographyClassifier.classify(makeAlbum(title: "Non-Single Stories", trackCount: 10)),
            .album
        )
    }

    func testSplitsDiscographyNewestFirstAndSelectsLatestRelease() {
        let releases = [
            makeAlbum(title: "Debut LP", year: 2019, trackCount: 10),
            makeAlbum(title: "Fresh Drop - Single", year: 2025, trackCount: 1),
            makeAlbum(title: "Second LP", year: 2023, trackCount: 12),
            makeAlbum(title: "Summer Sessions (EP)", year: 2021, trackCount: 4),
            makeAlbum(title: "Undated Demo", year: nil, trackCount: 3),
            makeAlbum(title: "Bonus Edition", year: 2023, trackCount: 15),
        ]

        let split = ArtistDiscographyClassifier.split(releases)

        XCTAssertEqual(split.latestRelease?.album, "Fresh Drop - Single")
        XCTAssertEqual(
            split.albums.map(\.album),
            ["Bonus Edition", "Second LP", "Debut LP"]
        )
        XCTAssertEqual(
            split.singlesAndEps.map(\.album),
            ["Fresh Drop - Single", "Summer Sessions (EP)", "Undated Demo"]
        )
    }

    func testHandlesEmptyDiscographyCleanly() {
        let split = ArtistDiscographyClassifier.split([])
        XCTAssertNil(split.latestRelease)
        XCTAssertTrue(split.albums.isEmpty)
        XCTAssertTrue(split.singlesAndEps.isEmpty)
    }
}
