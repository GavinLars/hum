import Foundation
import XCTest
@testable import HumKit

final class CarPlayTemplateBuilderTests: XCTestCase {
    // MARK: - Unauthenticated Fallback State

    func testUnauthenticatedColdLaunchResolvesToSignInNoticeRegardlessOfConnectivity() {
        let onlinePresentation = CarPlayTemplateBuilder.resolveRootPresentation(
            authState: .unauthenticated,
            isOnline: true,
            hasOfflineBundles: true
        )
        XCTAssertEqual(
            onlinePresentation,
            .unauthenticated(
                message: "Open hum on iPhone to sign in",
                detail: CarPlayTemplateBuilder.unauthenticatedDetail
            )
        )

        let offlinePresentation = CarPlayTemplateBuilder.resolveRootPresentation(
            authState: .unauthenticated,
            isOnline: false,
            hasOfflineBundles: false
        )
        XCTAssertEqual(offlinePresentation, onlinePresentation)

        let built = CarPlayTemplateBuilder.buildUnauthenticatedSections(
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        )
        XCTAssertEqual(built.sections.count, 1)
        XCTAssertEqual(built.totalItemCount, 1)
        XCTAssertEqual(built.sections[0].items.first?.title, "Open hum on iPhone to sign in")
        XCTAssertEqual(built.sections[0].items.first?.action, .retrySessionCheck)
    }

    // MARK: - Offline Tab Prioritization & Dead-Zone Behavior

    func testOfflineCachedSessionPrioritizesOfflineTab() {
        let presentation = CarPlayTemplateBuilder.resolveRootPresentation(
            authState: .offlineCached(profileName: "Gavin"),
            isOnline: false,
            hasOfflineBundles: true
        )
        XCTAssertEqual(
            presentation,
            .tabBar(
                tabs: [.home, .library, .playlists, .offline],
                selectedTab: .offline,
                isOfflinePrioritized: true
            )
        )

        let noOfflineBundles = CarPlayTemplateBuilder.resolveRootPresentation(
            authState: .offlineCached(profileName: "Gavin"),
            isOnline: false,
            hasOfflineBundles: false
        )
        XCTAssertEqual(
            noOfflineBundles,
            .tabBar(
                tabs: [.home, .library, .playlists, .offline],
                selectedTab: .home,
                isOfflinePrioritized: false
            )
        )
    }

    func testAuthenticatedDeadZoneWithOfflineBundlesPrioritizesOfflineTab() {
        let deadZoneWithDownloads = CarPlayTemplateBuilder.resolveRootPresentation(
            authState: .authenticated(profileName: "Gavin"),
            isOnline: false,
            hasOfflineBundles: true
        )
        XCTAssertEqual(
            deadZoneWithDownloads,
            .tabBar(
                tabs: [.home, .library, .playlists, .offline],
                selectedTab: .offline,
                isOfflinePrioritized: true
            )
        )

        let onlineNormal = CarPlayTemplateBuilder.resolveRootPresentation(
            authState: .authenticated(profileName: "Gavin"),
            isOnline: true,
            hasOfflineBundles: true
        )
        XCTAssertEqual(
            onlineNormal,
            .tabBar(
                tabs: [.home, .library, .playlists, .offline],
                selectedTab: .home,
                isOfflinePrioritized: false
            )
        )
    }

    func testHomeTabOfflineDeadZoneOffersDirectJumpToOfflineWithoutNetworkFeed() {
        let built = CarPlayTemplateBuilder.buildHomeSections(
            feed: nil,
            isOnline: false,
            isDjActive: false,
            currentDjSet: nil,
            isDjPivoting: false,
            activeTrackId: nil,
            familyMode: false,
            hasOfflineBundles: true,
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        )

        XCTAssertEqual(built.sections.count, 1)
        XCTAssertEqual(built.sections[0].header, "Offline")
        XCTAssertEqual(built.sections[0].items.first?.action, .openOfflineTab)
        XCTAssertTrue(built.sections[0].items.contains(where: { $0.action == .retryConnection }))
    }

    func testOfflineRootTabPrioritizesReadyBundlesFiltersEmptyAndClampsToLimits() {
        let partialBundle = makeStoredBundle(
            id: "playlist:partial",
            name: "Road Trip Partial",
            status: .downloading,
            trackIds: ["t1", "t2", "t3"],
            cachedTrackIds: ["t1"],
            updatedAt: "2026-12-23T12:00:00Z"
        )
        let emptyBundle = makeStoredBundle(
            id: "playlist:empty",
            name: "Pending Empty",
            status: .pending,
            trackIds: ["t4"],
            cachedTrackIds: [],
            updatedAt: "2026-12-23T13:00:00Z"
        )
        let readyOlder = makeStoredBundle(
            id: "vibe:car",
            name: "Car Vibe",
            kind: .vibe,
            status: .ready,
            trackIds: ["t5", "t6"],
            cachedTrackIds: ["t5", "t6"],
            updatedAt: "2026-12-22T09:00:00Z"
        )
        let readyNewer = makeStoredBundle(
            id: "album:a1",
            name: "Midnight Drive",
            kind: .album,
            status: .ready,
            trackIds: ["t7", "t8"],
            cachedTrackIds: ["t7", "t8"],
            updatedAt: "2026-12-23T10:00:00Z"
        )

        let built = CarPlayTemplateBuilder.buildOfflineRootSections(
            bundles: [
                CarPlayOfflineBundleSummary(bundle: partialBundle, playableTrackCount: 1),
                CarPlayOfflineBundleSummary(bundle: emptyBundle, playableTrackCount: 0),
                CarPlayOfflineBundleSummary(bundle: readyOlder, playableTrackCount: 2),
                CarPlayOfflineBundleSummary(bundle: readyNewer, playableTrackCount: 2),
            ],
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        )

        let actions = built.sections.flatMap(\.items).map(\.action)
        XCTAssertEqual(
            actions,
            [
                .openBundle(bundleId: "album:a1"),
                .openBundle(bundleId: "vibe:car"),
                .openBundle(bundleId: "playlist:partial"),
            ]
        )
    }

    func testOfflineStoreZeroNetworkBundleDetailEnforcesFamilyModeFailClosed() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("hum-carplay-offline-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let store = try OfflineStore(profileId: "profile-carplay", baseDirectoryURL: tempDir)
        let cleanTrack = makeTrack(id: "t-clean", title: "Highway Star", contentRating: .clean)
        let explicitNoClean = makeTrack(id: "t-explicit", title: "Explicit Track", contentRating: .explicit, cleanVariantKind: nil)

        let bundle = try store.upsertBundle(
            from: OfflineBundleRequest(
                kind: .playlist,
                sourceId: "drive-mix",
                name: "Drive Playlist",
                tracks: [cleanTrack, explicitNoClean],
                qualityTier: .high,
                familyMode: false
            ),
            status: .downloading
        )

        _ = try store.commitDownloadedAudioData(
            Data("aac-clean-bytes".utf8),
            track: cleanTrack,
            requestedVariant: .original,
            responseAudioVariantHeader: .original,
            qualityTier: .high
        )
        _ = try store.commitDownloadedAudioData(
            Data("aac-explicit-bytes".utf8),
            track: explicitNoClean,
            requestedVariant: .original,
            responseAudioVariantHeader: .original,
            qualityTier: .high
        )

        let playableWithFamilyMode = store.playableOfflineTracks(forBundleId: bundle.id, familyMode: true)
        let detail = CarPlayTemplateBuilder.buildOfflineBundleDetailSections(
            bundle: bundle,
            playableTracks: playableWithFamilyMode,
            activeTrackId: nil,
            familyMode: true,
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        )

        let trackActions = detail.sections.flatMap(\.items).compactMap { item -> String? in
            if case let .playOfflineTrack(_, trackId) = item.action {
                return trackId
            }
            return nil
        }
        XCTAssertEqual(trackActions, ["t-clean"])
    }

    // MARK: - List-Builder Clamping (`maximumItemCount` & `maximumSectionCount`)

    func testClampSectionsStrictlyEnforcesItemAndSectionLimits() {
        let sections: [CarPlayListSectionModel<CarPlayUpNextAction>] = (0 ..< 5).map { sectionIndex in
            CarPlayListSectionModel(
                header: "Section \(sectionIndex)",
                items: (0 ..< 10).map { itemIndex in
                    CarPlayListItemModel(
                        id: "s\(sectionIndex)-i\(itemIndex)",
                        title: "Track \(sectionIndex)-\(itemIndex)",
                        action: .jumpToQueueIndex(sectionIndex * 10 + itemIndex)
                    )
                }
            )
        }

        let result = CarPlayTemplateBuilder.clampSections(
            sections,
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 2)
        )

        XCTAssertLessThanOrEqual(result.sections.count, 2)
        XCTAssertEqual(result.totalItemCount, 12)
        XCTAssertEqual(result.sections.reduce(0) { $0 + $1.items.count }, 12)
        XCTAssertTrue(result.wasClamped)
        XCTAssertEqual(result.omittedItemCount, 38)
    }

    func testLibraryTrackDrilldownClampsToMaximumItemCountWithPagingRow() {
        let tracks = (0 ..< 40).map { index in
            makeTrack(id: "t-\(index)", title: "Track \(index)")
        }
        let limits = CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)

        let page1 = CarPlayTemplateBuilder.buildTrackDrilldownSections(
            tracks: tracks,
            activeTrackId: "t-0",
            familyMode: false,
            startOffset: 0,
            nextServerCursor: "cursor-page-2",
            showPlayControls: true,
            limits: limits
        )

        // 2 controls (Play All, Shuffle) + 9 tracks + 1 "More Tracks…" = 12 exact items.
        XCTAssertEqual(page1.totalItemCount, 12)
        XCTAssertLessThanOrEqual(page1.totalItemCount, limits.maximumItemCount)
        XCTAssertEqual(page1.sections.count, 2)
        XCTAssertEqual(page1.sections[0].items.map(\.action), [.playAllTracks, .shuffleAllTracks])
        XCTAssertEqual(page1.sections[1].items.last?.action, .openNextLocalPage(startOffset: 9))

        // Final local slice exposes server cursor paging row without exceeding maximumItemCount.
        let finalLocalPage = CarPlayTemplateBuilder.buildTrackDrilldownSections(
            tracks: tracks,
            activeTrackId: nil,
            familyMode: false,
            startOffset: 35,
            nextServerCursor: "cursor-page-2",
            showPlayControls: true,
            limits: limits
        )
        XCTAssertLessThanOrEqual(finalLocalPage.totalItemCount, limits.maximumItemCount)
        XCTAssertEqual(finalLocalPage.sections.first?.items.last?.action, .openNextServerPage(cursor: "cursor-page-2"))
    }

    func testArtistsAndAlbumsListsClampCleanlyIncludingSingleItemCap() {
        let artists = (0 ..< 30).map { i in
            ArtistSummary(
                artist: "Artist \(i)",
                artworkHash: nil,
                albumCount: 2,
                trackCount: 10,
                totalDurationSeconds: 2400
            )
        }
        let clampedArtists = CarPlayTemplateBuilder.buildArtistsSections(
            artists: artists,
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        )
        XCTAssertEqual(clampedArtists.totalItemCount, 12)
        XCTAssertEqual(clampedArtists.sections[0].items.last?.action, .openNextLocalPage(startOffset: 11))

        let extremeCap = CarPlayTemplateBuilder.buildAlbumsSections(
            albums: (0 ..< 5).map { i in
                AlbumSummary(
                    album: "Album \(i)",
                    artist: "Artist \(i)",
                    artworkHash: nil,
                    year: 2024,
                    trackCount: 8,
                    totalDurationSeconds: 1800
                )
            },
            limits: CarPlayLimits(maximumItemCount: 1, maximumSectionCount: 1)
        )
        XCTAssertEqual(extremeCap.totalItemCount, 1)
        XCTAssertEqual(extremeCap.sections.count, 1)
    }

    func testHomeTabClampsToTightHeadUnitCapWhilePreservingDjContinueAndCarFirstVibes() {
        let recentTracks: [HomeRecentlyPlayedItem] = (0 ..< 10).map { i in
            .track(track: makeTrack(id: "r-\(i)", title: "Recent \(i)"), lastPlayedAt: "2026-12-23T10:00:00Z")
        }
        let vibes = VibeId.allCases.reversed().map { id in
            HomeVibeCard(vibe: makeVibe(id: id), trackCount: 25)
        }
        let feed = HomeFeedResponse(
            recentlyPlayed: recentTracks,
            rediscover: [],
            recentlyAdded: [],
            unheardGems: [],
            vibes: vibes,
            hideLiveRecordings: false,
            familyMode: false,
            generatedAt: "2026-12-23T10:00:00Z"
        )

        let built = CarPlayTemplateBuilder.buildHomeSections(
            feed: feed,
            isOnline: true,
            isDjActive: false,
            currentDjSet: nil,
            isDjPivoting: false,
            activeTrackId: nil,
            familyMode: false,
            hasOfflineBundles: false,
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        )

        XCTAssertLessThanOrEqual(built.totalItemCount, 12)
        XCTAssertEqual(built.sections.map(\.header), ["hum DJ", "Continue Listening", "Quick Vibes"])
        XCTAssertEqual(built.sections[0].items.first?.title, "Start hum DJ")
        XCTAssertEqual(built.sections[0].items.first?.action, .startDj)
        // Quick Vibes orders `Car` first for driving ergonomics.
        if case let .playVibe(firstVibe)? = built.sections[2].items.first?.action {
            XCTAssertEqual(firstVibe.id, .car)
        } else {
            XCTFail("Expected first Quick Vibe to be Car")
        }
    }

    func testPlaylistsTabBalancesManualSmartAndVibesUnderTightCap() {
        let manual = (0 ..< 25).map { i in
            Playlist(
                id: "pl-\(i)",
                name: "Playlist \(i)",
                description: "",
                coverStyle: .mosaic,
                coverPreset: nil,
                coverImageHash: nil,
                createdAt: "2026-12-20T00:00:00Z",
                updatedAt: "2026-12-20T00:00:00Z",
                trackCount: 12
            )
        }
        let smart = (0 ..< 10).map { i in
            SmartPlaylist(
                id: "sp-\(i)",
                name: "Smart \(i)",
                ruleGroup: RuleGroup(combinator: .and, conditions: []),
                sortOrder: SortOrder(field: .addedAt, direction: .desc),
                limit: 50,
                createdAt: "2026-12-20T00:00:00Z",
                updatedAt: "2026-12-20T00:00:00Z"
            )
        }
        let vibes = VibeId.allCases.map { HomeVibeCard(vibe: makeVibe(id: $0), trackCount: 20) }

        let limits = CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        let built = CarPlayTemplateBuilder.buildPlaylistsRootSections(
            isOnline: true,
            playlists: manual,
            smartPlaylists: smart,
            vibes: vibes,
            hasOfflineBundles: false,
            limits: limits
        )

        XCTAssertEqual(built.totalItemCount, 12)
        XCTAssertEqual(built.sections.map(\.header), ["Playlists", "Smart Playlists", "Vibes"])
        XCTAssertTrue(built.sections[0].items.contains(where: { $0.action == .openAllPlaylists }))
        XCTAssertTrue(built.sections[1].items.contains(where: { $0.action == .openAllSmartPlaylists }))
        XCTAssertTrue(built.sections[2].items.contains(where: { $0.action == .openAllVibes }))
    }

    // MARK: - DJ Pivot Button Visibility & CarPlay Now Playing

    func testNowPlayingStateHidesDjPivotWhenDjInactiveAndShowsItWhenDjActive() {
        let likedTrack = makeTrack(id: "t1", title: "Nightcall", preference: .liked, artworkHash: String(repeating: "a", count: 64))

        let standardState = CarPlayTemplateBuilder.buildNowPlayingState(
            currentTrack: likedTrack,
            isDjActive: false,
            isDjPivoting: false,
            upNextCount: 6
        )
        XCTAssertFalse(standardState.isDjPivotVisible)
        XCTAssertTrue(standardState.isUpNextButtonEnabled)
        XCTAssertEqual(standardState.upNextTitle, "Up Next (6)")
        XCTAssertEqual(standardState.artworkHash, likedTrack.artworkHash)
        XCTAssertEqual(
            standardState.buttons,
            [.like(isSelected: true), .dislike(isSelected: false)]
        )

        let djActiveState = CarPlayTemplateBuilder.buildNowPlayingState(
            currentTrack: likedTrack,
            isDjActive: true,
            isDjPivoting: false,
            upNextCount: 4
        )
        XCTAssertTrue(djActiveState.isDjPivotVisible)
        XCTAssertEqual(
            djActiveState.buttons,
            [.like(isSelected: true), .dislike(isSelected: false), .switchDjSet(isPivoting: false)]
        )
        XCTAssertEqual(djActiveState.buttons.last?.isEnabled, true)

        let djPivotingState = CarPlayTemplateBuilder.buildNowPlayingState(
            currentTrack: likedTrack,
            isDjActive: true,
            isDjPivoting: true,
            upNextCount: 4
        )
        XCTAssertTrue(djPivotingState.isDjPivotVisible)
        XCTAssertEqual(djPivotingState.buttons.last, .switchDjSet(isPivoting: true))
        XCTAssertEqual(djPivotingState.buttons.last?.isEnabled, false)

        let idleState = CarPlayTemplateBuilder.buildNowPlayingState(
            currentTrack: nil,
            isDjActive: true,
            isDjPivoting: false,
            upNextCount: 0
        )
        XCTAssertEqual(idleState, .idle)
        XCTAssertFalse(idleState.isUpNextButtonEnabled)
        XCTAssertFalse(idleState.isDjPivotVisible)
        XCTAssertTrue(idleState.buttons.isEmpty)
    }

    func testHomeTabSwitchesDjRowToPivotWhenDjIsActive() {
        let activeSet = DjSet(
            setId: "set-1",
            kind: .energyLift,
            headline: "Highway Lift",
            subtitle: "Upbeat driving tracks",
            vibeSlug: .car,
            trackIds: ["t1", "t2"]
        )
        let built = CarPlayTemplateBuilder.buildHomeSections(
            feed: nil,
            isOnline: true,
            isDjActive: true,
            currentDjSet: activeSet,
            isDjPivoting: false,
            activeTrackId: "t1",
            familyMode: false,
            hasOfflineBundles: false,
            limits: CarPlayLimits(maximumItemCount: 12, maximumSectionCount: 4)
        )

        let djRow = built.sections.first?.items.first
        XCTAssertEqual(djRow?.title, "Switch Vibe / Next Set")
        XCTAssertEqual(djRow?.subtitle, "Highway Lift · Upbeat driving tracks")
        XCTAssertEqual(djRow?.action, .pivotDjSet)
    }

    func testUpNextSectionsMapExactQueueIndicesAndClamp() {
        let tracks = (0 ..< 15).map { makeTrack(id: "q-\($0)", title: "Queue Track \($0)") }
        let tracksById = Dictionary(uniqueKeysWithValues: tracks.map { ($0.id, $0) })

        let queueState = PlaybackQueueState.fromParts(
            historyTrackIds: ["q-0"],
            currentTrackId: "q-1",
            manualTrackIds: ["q-2", "q-3"],
            contextTrackIds: (4 ..< 15).map { "q-\($0)" },
            originalContextTrackIds: (1 ..< 15).map { "q-\($0)" },
            contextSource: PlaybackContextSource(kind: .playlist, label: "Evening Drive"),
            shuffled: false,
            repeatMode: .off
        )

        let built = CarPlayTemplateBuilder.buildUpNextSections(
            queueState: queueState,
            tracksById: tracksById,
            limits: CarPlayLimits(maximumItemCount: 6, maximumSectionCount: 4)
        )

        XCTAssertEqual(built.totalItemCount, 6)
        XCTAssertTrue(built.wasClamped)
        XCTAssertEqual(built.sections.map(\.header), ["Next in Queue", "Continue Playing From Evening Drive"])
        // History has 1 item (index 0), current is index 1, manual starts at index 2, context starts at index 4.
        XCTAssertEqual(built.sections[0].items.map(\.action), [.jumpToQueueIndex(2), .jumpToQueueIndex(3)])
        XCTAssertEqual(built.sections[1].items.first?.action, .jumpToQueueIndex(4))
    }

    // MARK: - Fixtures

    private func makeTrack(
        id: String,
        title: String,
        preference: Preference = .neutral,
        artworkHash: String? = nil,
        contentRating: ContentRating = .clean,
        cleanVariantKind: CleanVariantKind? = nil
    ) -> Track {
        Track(
            id: id,
            libraryRootId: "root-1",
            relativePath: "music/\(id).opus",
            contentHash: "hash-\(id)",
            artworkHash: artworkHash,
            codec: "opus",
            bitrateKbps: 160,
            durationSeconds: 210,
            sizeBytes: 4_200_000,
            mtimeMs: 1_700_000_000_000,
            metadata: TrackMetadata(
                title: title,
                artist: "Test Artist",
                album: "Test Album",
                albumArtist: "Test Artist",
                discNumber: 1,
                trackNumber: 1,
                year: 2025,
                genres: ["Electronic"]
            ),
            preference: preference,
            tags: [],
            autoVibeIds: [.car],
            playCount: 3,
            addedAt: "2026-12-20T00:00:00Z",
            updatedAt: "2026-12-20T00:00:00Z",
            missing: false,
            contentRating: contentRating,
            contentRatingSource: .tag,
            cleanVariantKind: cleanVariantKind
        )
    }

    private func makeVibe(id: VibeId) -> Vibe {
        let icon: VibeIcon
        switch id {
        case .car: icon = .car
        case .flight: icon = .plane
        case .focus: icon = .brain
        case .gym: icon = .dumbbell
        case .lateNight: icon = .moon
        case .chill: icon = .coffee
        case .hype: icon = .flame
        }
        return Vibe(
            id: id,
            label: id.rawValue.capitalized,
            tagName: id,
            subtitle: "Curated \(id.rawValue)",
            coverPreset: .midnight,
            icon: icon,
            ruleGroup: RuleGroup(combinator: .and, conditions: []),
            sortOrder: SortOrder(field: .addedAt, direction: .desc),
            limit: 100
        )
    }

    private func makeStoredBundle(
        id: String,
        name: String,
        kind: OfflineBundleKind = .playlist,
        status: OfflineBundleDownloadState,
        trackIds: [String],
        cachedTrackIds: [String],
        updatedAt: String
    ) -> StoredOfflineBundle {
        StoredOfflineBundle(
            id: id,
            kind: kind,
            sourceId: id,
            name: name,
            subtitle: nil,
            artworkHash: nil,
            qualityTier: .high,
            familyModeVariant: .original,
            trackIds: trackIds,
            trackVariants: Dictionary(uniqueKeysWithValues: trackIds.map { ($0, .original) }),
            cachedTrackIds: cachedTrackIds,
            downloadedBytes: Int64(cachedTrackIds.count * 3_500_000),
            status: status,
            lastError: nil,
            updatedAt: updatedAt
        )
    }
}
