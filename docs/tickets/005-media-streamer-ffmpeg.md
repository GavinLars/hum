# Ticket 005: Media Streamer & FFmpeg Transcoding

- **Spec**: [001-v1-core-player.md](../specs/001-v1-core-player.md)
- **Package**: `packages/media-streamer`
- **Door Type**: Two-way door | **Blast Radius**: Medium (security-sensitive: file paths + FFmpeg spawn)

## Scope

Build the `MediaStreamer` deep module behind a narrow interface (`resolveStreamProfile`, `openStream`):
- Validate canonicalized `Track` file path is strictly contained within its registered `LibraryRoot` (reject path traversal)
- Support HTTP `Range` requests (`206 Partial Content`, `Accept-Ranges: bytes`) for `direct` streaming
- Negotiate `StreamProfile`: return `direct` when client supports codec and no bitrate cap is requested; otherwise return `transcoded` (FFmpeg AAC/MP3)
- Spawn `ffmpeg` strictly with `shell: false` and explicit argument arrays, writing/serving through a bounded local transcode cache directory

## Acceptance Criteria

1. Boundary tests verify HTTP range slicing (`bytes=0-1023`, open-ended ranges, invalid ranges -> `416`), path-traversal rejection, and `StreamProfile` negotiation for iOS Safari vs desktop Chrome.
2. Integration test verifies real `ffmpeg` transcoding of a tiny generated WAV/OGG fixture to AAC/MP3 without shell interpolation.
3. `pnpm check` passes cleanly.
