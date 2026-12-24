import Foundation
import XCTest
@testable import HumKit

final class CodableContractTests: XCTestCase {
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()

    func testDecodeAuthStatusVariants() throws {
        let authenticated = try decoder.decode(
            AccountAuthStatus.self,
            from: Data(ContractFixtures.authStatusAuthenticatedJSON.utf8)
        )
        guard case let .authenticated(actor, effectiveProfile, isImpersonating) = authenticated else {
            return XCTFail("Expected .authenticated state")
        }
        XCTAssertEqual(actor.id, "default")
        XCTAssertEqual(actor.username, "gavin")
        XCTAssertEqual(actor.role, .admin)
        XCTAssertEqual(actor.avatarColor, .indigo)
        XCTAssertEqual(actor.initials, "GA")
        XCTAssertEqual(effectiveProfile.id, "default")
        XCTAssertFalse(isImpersonating)

        let unauthenticated = try decoder.decode(
            AccountAuthStatus.self,
            from: Data(ContractFixtures.authStatusUnauthenticatedJSON.utf8)
        )
        XCTAssertEqual(unauthenticated, .unauthenticated)

        let needsSetup = try decoder.decode(
            AccountAuthStatus.self,
            from: Data(ContractFixtures.authStatusNeedsAdminSetupJSON.utf8)
        )
        XCTAssertEqual(needsSetup, .needsAdminSetup)
    }

    func testDecodeAuthSessionResponse() throws {
        let sessionResponse = try decoder.decode(
            AuthSessionResponse.self,
            from: Data(ContractFixtures.authSessionResponseJSON.utf8)
        )
        XCTAssertEqual(sessionResponse.state, "authenticated")
        XCTAssertEqual(sessionResponse.profile.role, .member)
        XCTAssertEqual(sessionResponse.profile.initials, "AR")
        XCTAssertEqual(sessionResponse.session.deviceLabel, "iPhone Air")
        XCTAssertEqual(sessionResponse.token, "hum_opaque_bearer_token_32bytes_hex")
    }

    func testDecodeTrackPageAndFamilyModeHelpers() throws {
        let page = try decoder.decode(
            TrackPage.self,
            from: Data(ContractFixtures.trackPageJSON.utf8)
        )
        XCTAssertEqual(page.totalCount, 2772)
        XCTAssertEqual(page.nextCursor, "eyJpZCI6InRyay0wMDIifQ")
        XCTAssertEqual(page.items.count, 2)

        let first = page.items[0]
        XCTAssertEqual(first.metadata.title, "One More Time")
        XCTAssertEqual(first.preference, .liked)
        XCTAssertEqual(first.autoVibeIds, [.car, .hype])
        XCTAssertFalse(first.isExplicit)
        XCTAssertFalse(first.isHiddenInFamilyMode(true))

        let second = page.items[1]
        XCTAssertTrue(second.isExplicit)
        XCTAssertTrue(second.hasCleanVariant)
        XCTAssertEqual(second.cleanVariantKind, .generatedAudio)
        XCTAssertFalse(second.isHiddenInFamilyMode(true))
    }

    func testDecodeHomeFeedResponseWithAllRecentlyPlayedVariants() throws {
        let feed = try decoder.decode(
            HomeFeedResponse.self,
            from: Data(ContractFixtures.homeFeedResponseJSON.utf8)
        )
        XCTAssertEqual(feed.recentlyPlayed.count, 3)
        XCTAssertTrue(feed.hideLiveRecordings)
        XCTAssertFalse(feed.familyMode)

        if case let .album(album, _) = feed.recentlyPlayed[0] {
            XCTAssertEqual(album.album, "Discovery")
            XCTAssertEqual(album.trackCount, 14)
        } else {
            XCTFail("Expected first recentlyPlayed item to be .album")
        }

        if case let .track(track, _) = feed.recentlyPlayed[1] {
            XCTAssertEqual(track.id, "trk-001")
        } else {
            XCTFail("Expected second recentlyPlayed item to be .track")
        }

        if case let .playlist(playlist, _) = feed.recentlyPlayed[2] {
            XCTAssertEqual(playlist.id, "pl-roadtrip")
            XCTAssertEqual(playlist.coverStyle, .mosaic)
        } else {
            XCTFail("Expected third recentlyPlayed item to be .playlist")
        }

        XCTAssertEqual(feed.vibes.count, 1)
        XCTAssertEqual(feed.vibes[0].vibe.id, .lateNight)
        XCTAssertEqual(feed.vibes[0].trackCount, 88)
        XCTAssertEqual(feed.vibes[0].artistNames, ["Daft Punk", "Kendrick Lamar"])

        XCTAssertEqual(feed.editorialCollections.count, 3)
        XCTAssertEqual(feed.editorialCollections.map(\.id), [.heavyRotation, .yourEssentials, .unheardGems])
        XCTAssertEqual(feed.editorialCollections[0].paletteKey, .amberGold)
        XCTAssertEqual(feed.editorialCollections[0].artistNames, ["Daft Punk", "Kendrick Lamar"])
        XCTAssertEqual(feed.editorialCollections[0].trackCount, 24)
        XCTAssertEqual(feed.editorialCollections[0].previewTracks.count, 1)

        // Backwards compatibility: older server payloads without `editorialCollections` or `vibes[].artistNames`
        let legacyFeed = try decoder.decode(
            HomeFeedResponse.self,
            from: Data(ContractFixtures.legacyHomeFeedResponseJSON.utf8)
        )
        XCTAssertTrue(legacyFeed.editorialCollections.isEmpty)
        XCTAssertEqual(legacyFeed.vibes.count, 1)
        XCTAssertTrue(legacyFeed.vibes[0].artistNames.isEmpty)
    }

    func testDecodeEditorialCollectionDetailResponse() throws {
        let detail = try decoder.decode(
            EditorialCollectionDetailResponse.self,
            from: Data(ContractFixtures.editorialCollectionDetailResponseJSON.utf8)
        )
        XCTAssertEqual(detail.collection.id, .yourEssentials)
        XCTAssertEqual(detail.collection.title, "Your Essentials")
        XCTAssertEqual(detail.collection.paletteKey, .violetRose)
        XCTAssertEqual(detail.collection.artistNames, ["Daft Punk", "Kendrick Lamar"])
        XCTAssertEqual(detail.collection.trackCount, 2)
        XCTAssertEqual(detail.tracks.count, 2)
        XCTAssertTrue(detail.hideLiveRecordings)
        XCTAssertFalse(detail.familyMode)
    }

    func testDecodeDjNextSetResponse() throws {
        let response = try decoder.decode(
            DjNextSetResponse.self,
            from: Data(ContractFixtures.djNextSetResponseJSON.utf8)
        )
        XCTAssertEqual(response.set.setId, "dj-set-99")
        XCTAssertEqual(response.set.kind, .timeOfDayVibe)
        XCTAssertEqual(response.set.vibeSlug, .lateNight)
        XCTAssertEqual(response.set.trackIds, ["trk-001", "trk-002"])
        XCTAssertEqual(response.tracks.count, 2)
    }

    func testDecodePlaylistAndSmartPlaylistResponses() throws {
        let playlistDetail = try decoder.decode(
            PlaylistDetailResponse.self,
            from: Data(ContractFixtures.playlistDetailResponseJSON.utf8)
        )
        XCTAssertEqual(playlistDetail.playlist.name, "Desert Highway")
        XCTAssertEqual(playlistDetail.totalCount, 1)
        XCTAssertEqual(playlistDetail.items.first?.id, "trk-001")

        let smartResponse = try decoder.decode(
            SmartPlaylistTracksResponse.self,
            from: Data(ContractFixtures.smartPlaylistTracksResponseJSON.utf8)
        )
        XCTAssertEqual(smartResponse.smartPlaylist.name, "Liked Tracks")
        XCTAssertNil(smartResponse.smartPlaylist.limit)
        XCTAssertEqual(smartResponse.smartPlaylist.ruleGroup.conditions.count, 3)

        // Verify PreviewSmartPlaylistInput explicitly encodes `"limit": null` when nil
        // (required by server Zod `.nullable()` without `.optional()`).
        let previewInput = PreviewSmartPlaylistInput(
            ruleGroup: smartResponse.smartPlaylist.ruleGroup,
            sortOrder: smartResponse.smartPlaylist.sortOrder,
            limit: nil,
            vibeId: .car
        )
        let encoded = try encoder.encode(previewInput)
        let jsonObject = try XCTUnwrap(
            JSONSerialization.jsonObject(with: encoded) as? [String: Any]
        )
        XCTAssertTrue(jsonObject.keys.contains("limit"))
        XCTAssertTrue(jsonObject["limit"] is NSNull)
        XCTAssertEqual(jsonObject["vibeId"] as? String, "car")
    }

    func testDecodeLyricsFoundAndNotFound() throws {
        struct Envelope: Decodable { let lyrics: Lyrics }

        let foundEnvelope = try decoder.decode(
            Envelope.self,
            from: Data(ContractFixtures.lyricsFoundEnvelopeJSON.utf8)
        )
        guard case let .found(trackId, source, plainLyrics, _, syncedLines, hasWordTimings, _, syncOffsetMs) = foundEnvelope.lyrics else {
            return XCTFail("Expected .found Lyrics")
        }
        XCTAssertEqual(syncOffsetMs, 0)
        XCTAssertEqual(trackId, "trk-001")
        XCTAssertEqual(source, .lrclib)
        XCTAssertNotNil(plainLyrics)
        XCTAssertTrue(hasWordTimings)
        XCTAssertEqual(syncedLines.count, 1)
        XCTAssertEqual(syncedLines[0].words?.count, 3)

        let notFoundEnvelope = try decoder.decode(
            Envelope.self,
            from: Data(ContractFixtures.lyricsNotFoundEnvelopeJSON.utf8)
        )
        guard case let .notFound(missingTrackId, _) = notFoundEnvelope.lyrics else {
            return XCTFail("Expected .notFound Lyrics")
        }
        XCTAssertEqual(missingTrackId, "trk-002")
    }

    func testDecodeSearchRadioFlowOrderStatsSettingsAndPrewarm() throws {
        let search = try decoder.decode(
            UniversalSearchResult.self,
            from: Data(ContractFixtures.universalSearchResultJSON.utf8)
        )
        XCTAssertEqual(search.query, "daft")
        if case let .artist(artist) = search.topResult {
            XCTAssertEqual(artist.artist, "Daft Punk")
        } else {
            XCTFail("Expected topResult to be .artist")
        }

        let radio = try decoder.decode(
            RadioResponse.self,
            from: Data(ContractFixtures.radioResponseJSON.utf8)
        )
        XCTAssertEqual(radio.mode, .balanced)
        XCTAssertEqual(radio.seed, .album(album: "Discovery", albumArtist: "Daft Punk"))

        let flow = try decoder.decode(
            FlowOrderResponse.self,
            from: Data(ContractFixtures.flowOrderResponseJSON.utf8)
        )
        XCTAssertEqual(flow.mode, .smooth)
        XCTAssertEqual(flow.summary.harmonicMatches, 1)

        let playResult = try decoder.decode(
            RecordPlayEventResult.self,
            from: Data(ContractFixtures.recordPlayEventResultJSON.utf8)
        )
        XCTAssertTrue(playResult.countedAsPlay)
        XCTAssertEqual(playResult.playEvent.listenedSeconds, 245.5)

        let settings = try decoder.decode(
            LibrarySettingsStatus.self,
            from: Data(ContractFixtures.librarySettingsStatusJSON.utf8)
        )
        XCTAssertTrue(settings.hideLiveRecordings)
        XCTAssertEqual(settings.uncleanedExplicitTrackCount, 25)
        XCTAssertEqual(settings.crossfadeSeconds, 4)

        let warming = try decoder.decode(
            PrewarmTrackResponse.self,
            from: Data(ContractFixtures.prewarmWarmingJSON.utf8)
        )
        XCTAssertEqual(warming.status, .warming)
        XCTAssertEqual(warming.targetBitrateKbps, 256)

        let notNeeded = try decoder.decode(
            PrewarmTrackResponse.self,
            from: Data(ContractFixtures.prewarmNotNeededJSON.utf8)
        )
        XCTAssertEqual(notNeeded.status, .notNeeded)
        XCTAssertNil(notNeeded.transcodeFormat)
    }

    func testDecodeArtistMediaEnrichedAndFallback() throws {
        let enriched = try decoder.decode(
            ArtistMedia.self,
            from: Data(ContractFixtures.artistMediaEnrichedJSON.utf8)
        )
        XCTAssertEqual(enriched.artistKey, "daft punk")
        XCTAssertEqual(enriched.displayName, "Daft Punk")
        XCTAssertEqual(enriched.accentHex, "#4f46e5")
        XCTAssertEqual(enriched.source, .mixed)
        XCTAssertFalse(enriched.manualOverride)
        XCTAssertTrue(enriched.hasPortrait)
        XCTAssertEqual(enriched.portraitUrl, "/api/artists/Daft%20Punk/portrait?v=a1b2c3d4e5f6")
        XCTAssertTrue(enriched.hasHeroImage)
        XCTAssertEqual(enriched.heroImageUrl, "/api/artists/Daft%20Punk/hero-image?v=f6e5d4c3b2a1")
        XCTAssertTrue(enriched.hasWordmark)
        XCTAssertEqual(enriched.wordmarkUrl, "/api/artists/Daft%20Punk/wordmark?v=112233445566")
        XCTAssertTrue(enriched.hasHeroVideo)
        XCTAssertEqual(enriched.heroVideoUrl, "/api/artists/Daft%20Punk/hero-video?v=998877665544")
        XCTAssertNotNil(enriched.trimmedBio)
        XCTAssertEqual(enriched.similarArtists.count, 2)
        XCTAssertEqual(enriched.similarArtists[0].displayName, "Justice")
        XCTAssertEqual(enriched.similarArtists[0].source, .hybrid)
        XCTAssertTrue(enriched.similarArtists[0].hasPortrait)
        XCTAssertEqual(enriched.similarArtists[1].displayName, "Kavinsky")
        XCTAssertEqual(enriched.similarArtists[1].source, .localFeatures)
        XCTAssertFalse(enriched.similarArtists[1].hasPortrait)
        XCTAssertNil(enriched.similarArtists[1].portraitUrl)

        let fallback = try decoder.decode(
            ArtistMedia.self,
            from: Data(ContractFixtures.artistMediaFallbackJSON.utf8)
        )
        XCTAssertEqual(fallback.source, .none)
        XCTAssertNil(fallback.trimmedBio)
        XCTAssertFalse(fallback.hasPortrait)
        XCTAssertFalse(fallback.hasHeroImage)
        XCTAssertFalse(fallback.hasWordmark)
        XCTAssertFalse(fallback.hasHeroVideo)
        XCTAssertTrue(fallback.similarArtists.isEmpty)
    }

    func testDecodeListeningProfilesTrackEqOverrideAndAudioAnalysis() throws {
        struct ProfilesEnvelope: Decodable { let items: [ListeningProfile] }
        struct OverrideEnvelope: Decodable { let override: TrackEqOverride? }
        struct AnalysisEnvelope: Decodable { let analysis: TrackAudioAnalysis? }

        let profiles = try decoder.decode(
            ProfilesEnvelope.self,
            from: Data(ContractFixtures.listeningProfilesListEnvelopeJSON.utf8)
        ).items
        XCTAssertEqual(profiles.count, 3)
        XCTAssertTrue(profiles[0].isBuiltIn)
        XCTAssertEqual(profiles[0].canonicalBuiltInId, "builtin-flat")
        XCTAssertFalse(profiles[1].isBuiltIn)
        XCTAssertTrue(profiles[1].isPersonalDeviceProfile)
        XCTAssertEqual(profiles[1].name, "AirPods Pro 3")
        XCTAssertEqual(profiles[1].bands.hz14000, 1.8)
        XCTAssertEqual(profiles[1].preampDb, -1.5)
        XCTAssertEqual(profiles[2].name, "2009 Mercedes SLK300")
        XCTAssertEqual(profiles[2].bands.hz60, 2.5)
        XCTAssertEqual(profiles[2].bands.hz230, -2.2)

        let overrideEnvelope = try decoder.decode(
            OverrideEnvelope.self,
            from: Data(ContractFixtures.trackEqOverrideEnvelopeJSON.utf8)
        )
        let trackOverride = try XCTUnwrap(overrideEnvelope.override)
        XCTAssertEqual(trackOverride.trackId, "trk-001")
        XCTAssertEqual(trackOverride.bands.hz60, 2.0)
        XCTAssertEqual(trackOverride.preampDb, -1.0)

        let nullOverride = try decoder.decode(
            OverrideEnvelope.self,
            from: Data(ContractFixtures.trackEqOverrideNullEnvelopeJSON.utf8)
        )
        XCTAssertNil(nullOverride.override)

        let analysisEnvelope = try decoder.decode(
            AnalysisEnvelope.self,
            from: Data(ContractFixtures.trackAudioAnalysisEnvelopeJSON.utf8)
        )
        let analysis = try XCTUnwrap(analysisEnvelope.analysis)
        XCTAssertEqual(analysis.trackId, "trk-001")
        XCTAssertEqual(analysis.integratedLufs, -13.6)
        XCTAssertTrue(analysis.isLoudnessAnalyzed)
        XCTAssertNotNil(analysis.eqInput)
        XCTAssertEqual(analysis.audioFeatures?.bpm, 122.8)
        XCTAssertEqual(analysis.audioFeatures?.musicalKey, "8A")
        XCTAssertEqual(analysis.audioFeatures?.featuresSource, .pythonDsp)

        let featureOnly = try XCTUnwrap(
            decoder.decode(
                AnalysisEnvelope.self,
                from: Data(ContractFixtures.trackAudioAnalysisFeatureOnlyEnvelopeJSON.utf8)
            ).analysis
        )
        XCTAssertFalse(featureOnly.isLoudnessAnalyzed)
        XCTAssertNil(featureOnly.eqInput)

        // Verify partial UpdateListeningProfilePatch omits nil fields for server z.strictObject().
        let patch = UpdateListeningProfilePatch(
            bands: EqBands(hz60: 1.5, hz230: 0, hz910: 0, hz3600: 0.5, hz14000: 1.0),
            preampDb: -1.0
        )
        let encodedPatch = try encoder.encode(patch)
        let patchJSON = try XCTUnwrap(
            JSONSerialization.jsonObject(with: encodedPatch) as? [String: Any]
        )
        XCTAssertFalse(patchJSON.keys.contains("name"))
        XCTAssertNotNil(patchJSON["bands"])
        XCTAssertEqual(patchJSON["preampDb"] as? Double, -1.0)
    }
}
