import Foundation

/// Exact 1:1 JSON contract fixtures mirroring live `hum` server responses
/// (`packages/domain/src/*.ts` and `apps/server/src/routes/*.ts`).
enum ContractFixtures {
    static let sampleArtworkHash =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

    static let authStatusAuthenticatedJSON = """
    {
      "state": "authenticated",
      "actor": {
        "id": "default",
        "username": "gavin",
        "name": "Gavin",
        "avatarColor": "indigo",
        "role": "admin",
        "hasPassword": true,
        "isDefault": true,
        "disabledAt": null,
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-12-22T12:00:00.000Z"
      },
      "effectiveProfile": {
        "id": "default",
        "username": "gavin",
        "name": "Gavin",
        "avatarColor": "indigo",
        "role": "admin",
        "hasPassword": true,
        "isDefault": true,
        "disabledAt": null,
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-12-22T12:00:00.000Z"
      },
      "isImpersonating": false
    }
    """

    static let authStatusUnauthenticatedJSON = """
    {
      "state": "unauthenticated",
      "actor": null,
      "effectiveProfile": null,
      "isImpersonating": false
    }
    """

    static let authStatusNeedsAdminSetupJSON = """
    {
      "state": "needs_admin_setup",
      "actor": null,
      "effectiveProfile": null,
      "isImpersonating": false
    }
    """

    static let authSessionResponseJSON = """
    {
      "state": "authenticated",
      "actor": {
        "id": "prof-member-1",
        "username": "alex",
        "name": "Alex Rivera",
        "avatarColor": "emerald",
        "role": "member",
        "hasPassword": true,
        "isDefault": false,
        "disabledAt": null,
        "createdAt": "2026-12-23T08:00:00.000Z",
        "updatedAt": "2026-12-23T08:00:00.000Z"
      },
      "effectiveProfile": {
        "id": "prof-member-1",
        "username": "alex",
        "name": "Alex Rivera",
        "avatarColor": "emerald",
        "role": "member",
        "hasPassword": true,
        "isDefault": false,
        "disabledAt": null,
        "createdAt": "2026-12-23T08:00:00.000Z",
        "updatedAt": "2026-12-23T08:00:00.000Z"
      },
      "isImpersonating": false,
      "profile": {
        "id": "prof-member-1",
        "username": "alex",
        "name": "Alex Rivera",
        "avatarColor": "emerald",
        "role": "member",
        "hasPassword": true,
        "isDefault": false,
        "disabledAt": null,
        "createdAt": "2026-12-23T08:00:00.000Z",
        "updatedAt": "2026-12-23T08:00:00.000Z"
      },
      "session": {
        "id": "sess-001",
        "profileId": "prof-member-1",
        "deviceLabel": "iPhone Air",
        "createdAt": "2026-12-23T08:00:00.000Z",
        "lastUsedAt": "2026-12-23T08:00:00.000Z",
        "revokedAt": null
      },
      "token": "hum_opaque_bearer_token_32bytes_hex"
    }
    """

    static let sampleTrackJSON = """
    {
      "id": "trk-001",
      "libraryRootId": "root-watched-1",
      "relativePath": "Daft Punk/Discovery/01 - One More Time.opus",
      "contentHash": "abc123contenthash",
      "artworkHash": "\(sampleArtworkHash)",
      "codec": "opus",
      "bitrateKbps": 162.4,
      "durationSeconds": 320.5,
      "sizeBytes": 6512340,
      "mtimeMs": 1734900000123.5,
      "metadata": {
        "title": "One More Time",
        "artist": "Daft Punk",
        "album": "Discovery",
        "albumArtist": "Daft Punk",
        "discNumber": 1,
        "trackNumber": 1,
        "year": 2001,
        "genres": ["Electronic", "House"]
      },
      "preference": "liked",
      "tags": ["car", "hype"],
      "autoVibeIds": ["car", "hype"],
      "playCount": 42,
      "addedAt": "2026-01-15T10:00:00.000Z",
      "updatedAt": "2026-12-20T18:30:00.000Z",
      "missing": false,
      "contentRating": "clean",
      "contentRatingSource": "lyrics",
      "cleanVariantKind": null
    }
    """

    static let explicitTrackWithCleanVariantJSON = """
    {
      "id": "trk-002",
      "libraryRootId": "root-watched-1",
      "relativePath": "Kendrick Lamar/GNX/02 - Squabble Up.opus",
      "contentHash": "def456contenthash",
      "artworkHash": "\(sampleArtworkHash)",
      "codec": "opus",
      "bitrateKbps": 148,
      "durationSeconds": 157.9,
      "sizeBytes": 2987654,
      "mtimeMs": 1734900000500,
      "metadata": {
        "title": "Squabble Up",
        "artist": "Kendrick Lamar",
        "album": "GNX",
        "albumArtist": "Kendrick Lamar",
        "discNumber": null,
        "trackNumber": 2,
        "year": 2024,
        "genres": ["Hip-Hop"]
      },
      "preference": "neutral",
      "tags": ["gym"],
      "autoVibeIds": ["gym", "hype"],
      "playCount": 9,
      "addedAt": "2026-02-01T10:00:00.000Z",
      "updatedAt": "2026-12-20T18:30:00.000Z",
      "missing": false,
      "contentRating": "explicit",
      "contentRatingSource": "tag",
      "cleanVariantKind": "generated_audio"
    }
    """

    static let trackPageJSON = """
    {
      "items": [\(sampleTrackJSON), \(explicitTrackWithCleanVariantJSON)],
      "nextCursor": "eyJpZCI6InRyay0wMDIifQ",
      "totalCount": 2772
    }
    """

    static let samplePlaylistJSON = """
    {
      "id": "pl-roadtrip",
      "name": "Desert Highway",
      "description": "Windows-down night drives",
      "coverStyle": "mosaic",
      "coverPreset": null,
      "coverImageHash": null,
      "createdAt": "2026-06-01T00:00:00.000Z",
      "updatedAt": "2026-12-22T09:15:00.000Z",
      "trackCount": 14,
      "totalDurationSeconds": 3421.5,
      "mosaicArtworkHashes": ["\(sampleArtworkHash)"]
    }
    """

    static let sampleVibeJSON = """
    {
      "id": "late-night",
      "label": "Late Night",
      "tagName": "late-night",
      "subtitle": "After-hours mood, velvet grooves & midnight drives",
      "coverPreset": "midnight",
      "icon": "moon",
      "ruleGroup": {
        "combinator": "and",
        "conditions": [
          { "field": "preference", "operator": "not_equals", "value": "disliked" }
        ],
        "groups": [
          {
            "combinator": "or",
            "conditions": [
              { "field": "tag", "operator": "includes", "value": "late-night" },
              { "field": "durationSeconds", "operator": "gte", "value": 220 }
            ],
            "groups": []
          }
        ]
      },
      "sortOrder": { "field": "addedAt", "direction": "desc" },
      "limit": 150
    }
    """

    static let homeFeedResponseJSON = """
    {
      "recentlyPlayed": [
        {
          "kind": "album",
          "album": {
            "album": "Discovery",
            "artist": "Daft Punk",
            "artworkHash": "\(sampleArtworkHash)",
            "year": 2001,
            "trackCount": 14,
            "totalDurationSeconds": 3654.2
          },
          "lastPlayedAt": "2026-12-22T20:00:00.000Z"
        },
        {
          "kind": "track",
          "track": \(sampleTrackJSON),
          "lastPlayedAt": "2026-12-22T19:45:00.000Z"
        },
        {
          "kind": "playlist",
          "playlist": \(samplePlaylistJSON),
          "lastPlayedAt": "2026-12-21T22:10:00.000Z"
        }
      ],
      "rediscover": [\(sampleTrackJSON)],
      "recentlyAdded": [
        {
          "album": "GNX",
          "artist": "Kendrick Lamar",
          "artworkHash": "\(sampleArtworkHash)",
          "year": 2024,
          "trackCount": 12,
          "totalDurationSeconds": 2660.0
        }
      ],
      "unheardGems": [\(explicitTrackWithCleanVariantJSON)],
      "vibes": [
        {
          "vibe": \(sampleVibeJSON),
          "trackCount": 88,
          "artistNames": ["Daft Punk", "Kendrick Lamar"]
        }
      ],
      "editorialCollections": [
        {
          "id": "heavy-rotation",
          "title": "Heavy Rotation",
          "subtitle": "Your most-played tracks lately",
          "paletteKey": "amber-gold",
          "artistNames": ["Daft Punk", "Kendrick Lamar"],
          "trackCount": 24,
          "previewTracks": [\(sampleTrackJSON)]
        },
        {
          "id": "your-essentials",
          "title": "Your Essentials",
          "subtitle": "All-time staples and defining artists",
          "paletteKey": "violet-rose",
          "artistNames": ["Daft Punk"],
          "trackCount": 40,
          "previewTracks": [\(sampleTrackJSON)]
        },
        {
          "id": "unheard-gems",
          "title": "Unheard Gems",
          "subtitle": "Fresh picks waiting in your library",
          "paletteKey": "emerald-cyan",
          "artistNames": ["Kendrick Lamar"],
          "trackCount": 18,
          "previewTracks": [\(explicitTrackWithCleanVariantJSON)]
        }
      ],
      "hideLiveRecordings": true,
      "familyMode": false,
      "generatedAt": "2026-12-23T11:00:00.000Z"
    }
    """

    static let legacyHomeFeedResponseJSON = """
    {
      "recentlyPlayed": [],
      "rediscover": [\(sampleTrackJSON)],
      "recentlyAdded": [],
      "unheardGems": [],
      "vibes": [
        {
          "vibe": \(sampleVibeJSON),
          "trackCount": 12
        }
      ],
      "hideLiveRecordings": false,
      "familyMode": false,
      "generatedAt": "2026-12-23T11:00:00.000Z"
    }
    """

    static let editorialCollectionDetailResponseJSON = """
    {
      "collection": {
        "id": "your-essentials",
        "title": "Your Essentials",
        "subtitle": "All-time staples and defining artists",
        "paletteKey": "violet-rose",
        "artistNames": ["Daft Punk", "Kendrick Lamar"],
        "trackCount": 2,
        "previewTracks": [\(sampleTrackJSON), \(explicitTrackWithCleanVariantJSON)]
      },
      "tracks": [\(sampleTrackJSON), \(explicitTrackWithCleanVariantJSON)],
      "hideLiveRecordings": true,
      "familyMode": false,
      "generatedAt": "2026-12-24T12:00:00.000Z"
    }
    """

    static let djNextSetResponseJSON = """
    {
      "set": {
        "setId": "dj-set-99",
        "kind": "time_of_day_vibe",
        "headline": "Late-Night Chill Flow",
        "subtitle": "Smooth transitions matched to your midnight rotation",
        "vibeSlug": "late-night",
        "trackIds": ["trk-001", "trk-002"]
      },
      "tracks": [\(sampleTrackJSON), \(explicitTrackWithCleanVariantJSON)]
    }
    """

    static let playlistDetailResponseJSON = """
    {
      "playlist": \(samplePlaylistJSON),
      "items": [\(sampleTrackJSON)],
      "totalCount": 1
    }
    """

    static let smartPlaylistTracksResponseJSON = """
    {
      "smartPlaylist": {
        "id": "sp-liked",
        "name": "Liked Tracks",
        "ruleGroup": {
          "combinator": "and",
          "conditions": [
            { "field": "preference", "operator": "equals", "value": "liked" },
            { "field": "year", "operator": "gte", "value": 2000 },
            { "field": "playCount", "operator": "gte", "value": 1 }
          ],
          "groups": []
        },
        "sortOrder": { "field": "addedAt", "direction": "desc" },
        "limit": null,
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z"
      },
      "items": [\(sampleTrackJSON)],
      "totalCount": 1
    }
    """

    static let lyricsFoundEnvelopeJSON = """
    {
      "lyrics": {
        "trackId": "trk-001",
        "status": "found",
        "source": "lrclib",
        "plainLyrics": "One more time\\nWe're gonna celebrate",
        "syncedLrc": "[00:31.50] <00:31.50>One <00:31.90>more <00:32.30>time",
        "syncedLines": [
          {
            "startTimeMs": 31500,
            "endTimeMs": 34200,
            "text": "One more time",
            "words": [
              { "startTimeMs": 31500, "endTimeMs": 31900, "text": "One " },
              { "startTimeMs": 31900, "endTimeMs": 32300, "text": "more " },
              { "startTimeMs": 32300, "endTimeMs": 34200, "text": "time" }
            ]
          }
        ],
        "hasWordTimings": true,
        "fetchedAt": "2026-12-20T00:00:00.000Z"
      }
    }
    """

    static let lyricsNotFoundEnvelopeJSON = """
    {
      "lyrics": {
        "trackId": "trk-002",
        "status": "not_found",
        "source": null,
        "plainLyrics": null,
        "syncedLrc": null,
        "syncedLines": [],
        "hasWordTimings": false,
        "fetchedAt": "2026-12-20T00:00:00.000Z"
      }
    }
    """

    static let universalSearchResultJSON = """
    {
      "query": "daft",
      "topResult": {
        "kind": "artist",
        "artist": {
          "artist": "Daft Punk",
          "artworkHash": "\(sampleArtworkHash)",
          "albumCount": 4,
          "trackCount": 48,
          "totalDurationSeconds": 12420.0
        }
      },
      "tracks": [\(sampleTrackJSON)],
      "albums": [
        {
          "album": "Discovery",
          "artist": "Daft Punk",
          "artworkHash": "\(sampleArtworkHash)",
          "year": 2001,
          "trackCount": 14,
          "totalDurationSeconds": 3654.2
        }
      ],
      "artists": [
        {
          "artist": "Daft Punk",
          "artworkHash": "\(sampleArtworkHash)",
          "albumCount": 4,
          "trackCount": 48,
          "totalDurationSeconds": 12420.0
        }
      ],
      "playlists": [\(samplePlaylistJSON)],
      "smartPlaylists": [],
      "vibes": [\(sampleVibeJSON)]
    }
    """

    static let radioResponseJSON = """
    {
      "tracks": [\(sampleTrackJSON)],
      "reason": "Electronic & House picks inspired by Discovery",
      "seed": {
        "kind": "album",
        "album": "Discovery",
        "albumArtist": "Daft Punk"
      },
      "mode": "balanced"
    }
    """

    static let flowOrderResponseJSON = """
    {
      "trackIds": ["trk-001", "trk-002"],
      "mode": "smooth",
      "summary": {
        "averageScore": 0.87,
        "harmonicMatches": 1,
        "tempoMatches": 1,
        "analyzedTrackCount": 2,
        "transitionCount": 1
      }
    }
    """

    static let recordPlayEventResultJSON = """
    {
      "playEvent": {
        "id": "pe-001",
        "trackId": "trk-001",
        "playedAt": "2026-12-23T11:30:00.000Z",
        "listenedSeconds": 245.5,
        "completed": true
      },
      "track": \(sampleTrackJSON),
      "countedAsPlay": true
    }
    """

    static let librarySettingsStatusJSON = """
    {
      "hideLiveRecordings": true,
      "hiddenLiveTrackCount": 34,
      "likedLiveTrackCount": 5,
      "familyMode": false,
      "explicitTrackCount": 210,
      "cleanedTrackCount": 185,
      "uncleanedExplicitTrackCount": 25,
      "crossfadeSeconds": 4,
      "smartCrossfade": true
    }
    """

    static let prewarmWarmingJSON = """
    {
      "status": "warming",
      "profile": "transcoded",
      "transcodeFormat": "aac",
      "targetBitrateKbps": 256
    }
    """

    static let prewarmNotNeededJSON = """
    {
      "status": "not_needed",
      "profile": "direct",
      "transcodeFormat": null,
      "targetBitrateKbps": null
    }
    """

    static let artistMediaEnrichedJSON = """
    {
      "artistKey": "daft punk",
      "displayName": "Daft Punk",
      "bio": "Daft Punk were a French electronic music duo formed in Paris in 1993 by Thomas Bangalter and Guy-Manuel de Homem-Christo.",
      "accentHex": "#4f46e5",
      "source": "mixed",
      "manualOverride": false,
      "hasPortrait": true,
      "portraitUrl": "/api/artists/Daft%20Punk/portrait?v=a1b2c3d4e5f6",
      "hasHeroImage": true,
      "heroImageUrl": "/api/artists/Daft%20Punk/hero-image?v=f6e5d4c3b2a1",
      "hasWordmark": true,
      "wordmarkUrl": "/api/artists/Daft%20Punk/wordmark?v=112233445566",
      "hasHeroVideo": true,
      "heroVideoUrl": "/api/artists/Daft%20Punk/hero-video?v=998877665544",
      "enrichedAt": "2026-12-23T14:00:00.000Z",
      "updatedAt": "2026-12-23T14:05:00.000Z",
      "similarArtists": [
        {
          "artistKey": "justice",
          "displayName": "Justice",
          "score": 0.9125,
          "source": "hybrid",
          "hasPortrait": true,
          "portraitUrl": "/api/artists/Justice/portrait?v=abcd1234ef56",
          "fallbackArtworkHash": "\(sampleArtworkHash)"
        },
        {
          "artistKey": "kavinsky",
          "displayName": "Kavinsky",
          "score": 0.74,
          "source": "local_features",
          "hasPortrait": false,
          "portraitUrl": null,
          "fallbackArtworkHash": "\(sampleArtworkHash)"
        }
      ]
    }
    """

    static let artistMediaFallbackJSON = """
    {
      "artistKey": "local bedroom project",
      "displayName": "Local Bedroom Project",
      "bio": null,
      "accentHex": "#0d9488",
      "source": "none",
      "manualOverride": false,
      "hasPortrait": false,
      "portraitUrl": null,
      "hasHeroImage": false,
      "heroImageUrl": null,
      "hasWordmark": false,
      "wordmarkUrl": null,
      "hasHeroVideo": false,
      "heroVideoUrl": null,
      "enrichedAt": null,
      "updatedAt": "2026-12-23T14:10:00.000Z",
      "similarArtists": []
    }
    """

    static let listeningProfilesListEnvelopeJSON = """
    {
      "items": [
        {
          "id": "builtin-flat",
          "name": "Flat",
          "isBuiltIn": true,
          "bands": { "hz60": 0, "hz230": 0, "hz910": 0, "hz3600": 0, "hz14000": 0 },
          "preampDb": 0,
          "createdAt": "2026-01-01T00:00:00.000Z",
          "updatedAt": "2026-01-01T00:00:00.000Z"
        },
        {
          "id": "personal-airpods-pro-3",
          "name": "AirPods Pro 3",
          "isBuiltIn": false,
          "bands": { "hz60": 1.0, "hz230": -0.5, "hz910": 0.5, "hz3600": 1.2, "hz14000": 1.8 },
          "preampDb": -1.5,
          "createdAt": "2026-12-24T00:00:00.000Z",
          "updatedAt": "2026-12-24T00:00:00.000Z"
        },
        {
          "id": "personal-2009-mercedes-slk300",
          "name": "2009 Mercedes SLK300",
          "isBuiltIn": false,
          "bands": { "hz60": 2.5, "hz230": -2.2, "hz910": 1.5, "hz3600": 2.4, "hz14000": 1.5 },
          "preampDb": -2.0,
          "createdAt": "2026-12-24T00:00:00.000Z",
          "updatedAt": "2026-12-24T00:00:00.000Z"
        }
      ]
    }
    """

    static let trackEqOverrideEnvelopeJSON = """
    {
      "override": {
        "trackId": "trk-001",
        "bands": { "hz60": 2.0, "hz230": -1.0, "hz910": 0.0, "hz3600": 1.5, "hz14000": 0.5 },
        "preampDb": -1.0,
        "updatedAt": "2026-12-24T05:00:00.000Z"
      }
    }
    """

    static let trackEqOverrideNullEnvelopeJSON = """
    {
      "override": null
    }
    """

    static let trackAudioAnalysisEnvelopeJSON = """
    {
      "analysis": {
        "trackId": "trk-001",
        "integratedLufs": -13.6,
        "recommendedPreampDb": 2.6,
        "autoEqBands": { "hz60": 0.8, "hz230": -1.2, "hz910": -0.4, "hz3600": 0.6, "hz14000": 2.0 },
        "analyzedAt": "2026-12-20T12:00:00.000Z",
        "loudnessAnalyzed": true,
        "audioFeatures": {
          "bpm": 122.8,
          "musicalKey": "8A",
          "energy": 0.84,
          "valence": 0.76,
          "introSilenceMs": 140,
          "outroSilenceMs": 920,
          "featuresSource": "python_dsp"
        }
      }
    }
    """

    static let trackAudioAnalysisFeatureOnlyEnvelopeJSON = """
    {
      "analysis": {
        "trackId": "trk-002",
        "integratedLufs": -11.0,
        "recommendedPreampDb": 0.0,
        "autoEqBands": { "hz60": 0, "hz230": 0, "hz910": 0, "hz3600": 0, "hz14000": 0 },
        "analyzedAt": "2026-12-20T12:05:00.000Z",
        "loudnessAnalyzed": false,
        "audioFeatures": {
          "bpm": 140.0,
          "musicalKey": null,
          "energy": 0.72,
          "valence": 0.51,
          "introSilenceMs": null,
          "outroSilenceMs": null,
          "featuresSource": "heuristic"
        }
      }
    }
    """
}
