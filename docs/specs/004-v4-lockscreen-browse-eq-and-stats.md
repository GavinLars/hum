# Spec 004: `hum` v4 — Lock Screen Parity, Artists/Albums Browser, Per-Song EQ & Recap Stats

- **Status**: Approved
- **Motivation**: Real-world iPhone comparison against Apple Music & Spotify exposed two Lock Screen issues (`↺10`/`↻10` instead of `<<`/`>>`, and pillarboxed non-square cover art), while growing the library to 2,772+ tracks highlighted the need for Artists/Albums navigation, per-song/per-output EQ, and Wrapped-style listening stats.

## 1. Goals

1. **iOS Lock Screen Parity (Ticket 015)**:
   - Remove `seekbackward` / `seekforward` `MediaSession` handlers so iOS displays `<<` (Previous) and `>>` (Next) track buttons just like Apple Music and Spotify.
   - Serve 1:1 square center-cropped artwork (`GET /api/artwork/:hash?square=1`, 512×512 JPEG cached on disk, trimming dark pillarboxes from 16:9 embedded covers) and pass explicit `sizes: "512x512"` + `type: "image/jpeg"` into `MediaSession` artwork.
2. **Artists & Albums Library Browser (Ticket 016)**:
   - Add paginated/fast SQLite aggregation endpoints for **Albums** and **Artists**, plus a **Songs | Albums | Artists** view switcher inside the Library tab with cover-art grids and drill-down views (Play Album, Shuffle Artist).
3. **Per-Song & Per-Output-Profile Equalizer (Ticket 017)**:
   - Support switchable **Listening Profiles** (`Flat`, `Car`, `Headphones`, `Bluetooth Speaker`, `Desktop`, + custom) and **Track EQ Overrides** (5-band EQ: 60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz + preamp dB) synced in SQLite, applied live via Web Audio API `BiquadFilterNode` with a safe bypass toggle for iOS background playback.
4. **Listening Stats & "hum Recap" (Ticket 018)**:
   - Record real `PlayEvent`s (`listenedSeconds`, `playedAt`, `completed`) in SQLite and surface a **Recap** view with total listening time, Top Artists ranked by total play time, Top Tracks, Top Albums, and selectable time ranges (`7d`, `30d`, `year`, `all`).

## 2. Ticket Breakdown (Smart-Zone Sized)

| # | Ticket | Primary Module(s) | Door Type |
| :--- | :--- | :--- | :--- |
| 015 | [iOS Lock Screen Parity: Square Artwork Crop & Skip Controls](../tickets/015-ios-lockscreen-artwork-and-controls.md) | `server`, `web` | Two-way |
| 016 | [Library Browser: Artists & Albums Grid Views](../tickets/016-artists-and-albums-browser.md) | `domain`, `db`, `server`, `web` | Two-way |
| 017 | [Per-Song & Output-Profile Equalizer](../tickets/017-per-song-and-profile-equalizer.md) | `domain`, `db`, `server`, `web` | One-way (additive EQ tables) |
| 018 | [Listening Stats & "hum Recap" View](../tickets/018-listening-stats-and-recap.md) | `domain`, `db`, `server`, `web` | One-way (additive `play_events` table) |
