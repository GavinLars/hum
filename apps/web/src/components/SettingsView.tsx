import {
  LOUDNESS_TARGET_LUFS,
  type OfflineDownloadQuality,
  OfflineDownloadQualitySchema,
  type Tag,
} from "@hum/domain";
import {
  AudioLines,
  ChevronRight,
  CloudDownload,
  FolderOpen,
  Hash,
  MicOff,
  ShieldCheck,
  Sliders,
  Sparkles,
  ThumbsDown,
  Wifi,
  WifiOff,
} from "lucide-react";
import { lazy, useState } from "react";
import type { AuthBootstrapController } from "../hooks/use-auth-bootstrap";
import type { EqualizerController } from "../hooks/use-equalizer";
import type { FamilyModeController } from "../hooks/use-family-mode";
import type { LibraryRootsController } from "../hooks/use-library-roots";
import type { LibrarySettingsController } from "../hooks/use-library-settings";
import {
  readDefaultOfflineDownloadQuality,
  writeDefaultOfflineDownloadQuality,
} from "../offline/download-quality-storage";
import type { OfflineBundlesController } from "../offline/use-offline-bundles";
import { isIosWebKit } from "../player/web-audio-eq";
import { AccountSecurityCard } from "./AccountSecurityCard";
import { LazyViewBoundary } from "./LazyViewBoundary";
import { LibraryFoldersView } from "./LibraryFoldersView";
import { PlaybackDebugLogPanel } from "./PlaybackDebugLogPanel";
import { SettingsAutoVibesCard } from "./SettingsAutoVibesCard";
import { SettingsFeedbackNotesCard } from "./SettingsFeedbackNotesCard";
import { formatFileSize } from "./format";

const LazyMetadataCleanupDrawer = lazy(() =>
  import("./MetadataCleanupDrawer").then((m) => ({ default: m.MetadataCleanupDrawer })),
);

const LazyAdminAccountsPanel = lazy(() =>
  import("./AdminAccountsPanel").then((m) => ({ default: m.AdminAccountsPanel })),
);

const LazyAdminArtistMediaPanel = lazy(() =>
  import("./AdminArtistMediaPanel").then((m) => ({ default: m.AdminArtistMediaPanel })),
);

const LazyAdminTranscodeCachePanel = lazy(() =>
  import("./AdminTranscodeCachePanel").then((m) => ({ default: m.AdminTranscodeCachePanel })),
);

export interface SettingsViewProps {
  readonly auth: AuthBootstrapController;
  readonly eq: EqualizerController;
  readonly libraryRoots: LibraryRootsController;
  readonly librarySettings: LibrarySettingsController;
  readonly familyMode: FamilyModeController;
  readonly offline: OfflineBundlesController;
  readonly tags: readonly Tag[];
  readonly isOnline: boolean;
  readonly onOpenEq: () => void;
  readonly onOpenHiddenLiveDrawer: () => void;
  readonly onOpenDisliked: () => void;
  readonly onSelectTag: (tagName: string | null) => void;
  readonly onOpenOfflineBundles: () => void;
  readonly onLibraryChanged?: (() => void) | undefined;
}

const QUALITY_LABELS: Readonly<Record<OfflineDownloadQuality, string>> = {
  "mobile-compact": "Compact AAC (Recommended for mobile)",
  direct: "Original Quality (Direct files)",
};

const CROSSFADE_STOP_VALUES = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

function crossfadeSecondsToSliderIndex(seconds: number): number {
  if (seconds <= 0) {
    return 0;
  }
  for (let i = 0; i < CROSSFADE_STOP_VALUES.length; i += 1) {
    if (CROSSFADE_STOP_VALUES[i] === seconds) {
      return i;
    }
  }
  return Math.max(1, Math.min(CROSSFADE_STOP_VALUES.length - 1, seconds - 1));
}

export function SettingsView({
  auth,
  eq,
  libraryRoots,
  librarySettings,
  familyMode,
  offline,
  tags,
  isOnline,
  onOpenEq,
  onOpenHiddenLiveDrawer,
  onOpenDisliked,
  onSelectTag,
  onOpenOfflineBundles,
  onLibraryChanged,
}: SettingsViewProps): React.JSX.Element {
  const [defaultQuality, setDefaultQuality] = useState<OfflineDownloadQuality>(() =>
    readDefaultOfflineDownloadQuality(),
  );
  const [cleanupDrawerOpen, setCleanupDrawerOpen] = useState(false);
  const isAdmin = auth.isAdmin;
  const isIosDevice = isIosWebKit();
  const crossfadeActive = !isIosDevice && librarySettings.crossfadeSeconds > 0;
  const crossfadeSliderIndex = crossfadeSecondsToSliderIndex(librarySettings.crossfadeSeconds);

  const handleQualityChange = (nextQuality: OfflineDownloadQuality): void => {
    setDefaultQuality(nextQuality);
    writeDefaultOfflineDownloadQuality(nextQuality);
  };

  return (
    <div className="panel-scroll settings-view">
      {/* 0. Account & Security */}
      <AccountSecurityCard auth={auth} isOnline={isOnline} />

      {/* 0.25. Admin Accounts & Invites (strictly React.lazy, admin-only) */}
      {isAdmin ? (
        <LazyViewBoundary resetKey="admin-accounts" label="Accounts and Invites">
          <LazyAdminAccountsPanel auth={auth} isOnline={isOnline} />
        </LazyViewBoundary>
      ) : null}

      {/* 0.5. Cross-Device Feedback Notes */}
      <SettingsFeedbackNotesCard key={auth.activeProfileId} isOnline={isOnline} />

      {/* 1. Playback & Audio */}
      <section className="settings-group" aria-label="Playback and Audio">
        <div className="settings-group-header">
          <div className="settings-group-title">
            <Sliders size={16} />
            <h2>Playback &amp; Audio</h2>
          </div>
          <button type="button" className="btn-secondary btn-xs" onClick={onOpenEq}>
            <Sliders size={13} />
            <span>Open Equalizer</span>
          </button>
        </div>

        <div className="settings-card-list">
          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">Output Profile</div>
              <div className="settings-row-sub">
                Choose the default Listening Profile for this device.
              </div>
            </div>
            <div className="settings-row-control">
              <select
                className="rule-control settings-select"
                aria-label="Default Output Profile"
                value={eq.activeProfile.id}
                onChange={(event) => eq.selectProfile(event.target.value)}
              >
                {eq.profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">Equalizer</div>
              <div className="settings-row-sub">
                Apply your active Listening Profile and per-track EQ overrides during playback.
              </div>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={eq.enabled}
                  onChange={(event) => eq.setEnabled(event.target.checked)}
                />
                <span>{eq.enabled ? "On" : "Bypassed"}</span>
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">Auto-EQ</div>
              <div className="settings-row-sub">
                Gently balance tonal differences between older and modern recordings.
              </div>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={eq.autoEqEnabled}
                  disabled={!eq.enabled}
                  onChange={(event) => eq.setAutoEqEnabled(event.target.checked)}
                />
                <span>{eq.autoEqEnabled ? "On" : "Off"}</span>
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">
                Loudness Normalization ({LOUDNESS_TARGET_LUFS} LUFS)
              </div>
              <div className="settings-row-sub">
                Keep playback volume consistent across quiet and loud albums.
              </div>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={eq.loudnessNormalizationEnabled}
                  disabled={!eq.enabled}
                  onChange={(event) => eq.setLoudnessNormalizationEnabled(event.target.checked)}
                />
                <span>{eq.loudnessNormalizationEnabled ? "On" : "Off"}</span>
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title-line">
                <AudioLines size={15} className="settings-inline-icon" />
                <span className="settings-row-title">Crossfade</span>
                <span
                  className={`offline-pill ${
                    crossfadeActive ? "offline-pill--ready" : "offline-pill--cached"
                  }`}
                >
                  {isIosDevice
                    ? "Desktop only"
                    : librarySettings.crossfadeSeconds === 0
                      ? "Off"
                      : `${librarySettings.crossfadeSeconds}s`}
                </span>
              </div>
              <div className="settings-row-sub">
                {isIosDevice
                  ? "Crossfade is available on desktop browsers. Flow Order smooth transitions work on all devices."
                  : "Smoothly blend the end of one track into the start of the next with equal-power overlap."}
              </div>
            </div>
            <div className="settings-row-control">
              <div
                className={`settings-slider-control${isIosDevice ? " settings-slider-control--disabled" : ""}`}
              >
                <input
                  type="range"
                  className="settings-range-input"
                  aria-label="Crossfade duration"
                  min={0}
                  max={CROSSFADE_STOP_VALUES.length - 1}
                  step={1}
                  value={crossfadeSliderIndex}
                  disabled={isIosDevice || !isOnline}
                  onChange={(event) => {
                    const idx = Number.parseInt(event.target.value, 10);
                    const nextSeconds = CROSSFADE_STOP_VALUES[idx] ?? 0;
                    void librarySettings.setCrossfadeSeconds(nextSeconds);
                  }}
                />
                <span className="settings-slider-value">
                  {librarySettings.crossfadeSeconds === 0
                    ? "Off"
                    : `${librarySettings.crossfadeSeconds}s`}
                </span>
              </div>
            </div>
          </div>

          <div
            className={`settings-row${!crossfadeActive ? " settings-row--subordinate-disabled" : ""}`}
          >
            <div className="settings-row-copy">
              <div className="settings-row-title">Smart Intro/Outro Overlap</div>
              <div className="settings-row-sub">
                {isIosDevice
                  ? "Automatically trims silent intros and outros during desktop Crossfade."
                  : "Trim trailing silence and cue past silent intros when audio analysis is available."}
              </div>
            </div>
            <div className="settings-row-control">
              <label
                className={`settings-switch${!crossfadeActive ? " settings-switch--disabled" : ""}`}
              >
                <input
                  type="checkbox"
                  aria-label="Smart Intro/Outro Overlap"
                  checked={librarySettings.smartCrossfade}
                  disabled={!crossfadeActive || !isOnline}
                  onChange={(event) => void librarySettings.setSmartCrossfade(event.target.checked)}
                />
                <span>{librarySettings.smartCrossfade ? "On" : "Off"}</span>
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title-line">
                <ShieldCheck size={15} className="settings-inline-icon" />
                <span className="settings-row-title">Family Mode</span>
                <span
                  className={`offline-pill ${
                    familyMode.enabled ? "offline-pill--ready" : "offline-pill--cached"
                  }`}
                >
                  {familyMode.enabled ? "Active" : "Off"}
                </span>
              </div>
              <div className="settings-row-sub">
                {familyMode.enabled
                  ? `Playing clean versions for ${familyMode.cleanedTrackCount.toLocaleString()} explicit ${
                      familyMode.cleanedTrackCount === 1 ? "track" : "tracks"
                    } and hiding ${familyMode.uncleanedExplicitTrackCount.toLocaleString()} un-cleaned explicit ${
                      familyMode.uncleanedExplicitTrackCount === 1 ? "track" : "tracks"
                    }.`
                  : `${familyMode.explicitTrackCount.toLocaleString()} explicit ${
                      familyMode.explicitTrackCount === 1 ? "track" : "tracks"
                    } detected (${familyMode.cleanedTrackCount.toLocaleString()} clean ready).`}
              </div>
            </div>
            <div className="settings-row-control settings-row-control--wrap">
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={familyMode.enabled}
                  disabled={!isOnline || familyMode.isUpdating}
                  aria-label="Family Mode"
                  onChange={(event) => void familyMode.setEnabled(event.target.checked)}
                />
                <span>{familyMode.enabled ? "On" : "Off"}</span>
              </label>
              {isAdmin ? (
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={!isOnline}
                  onClick={familyMode.openDrawer}
                >
                  Manage Explicit &amp; Clean
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Library & Filtering */}
      <section className="settings-group" aria-label="Library and Filtering">
        <div className="settings-group-header">
          <div className="settings-group-title">
            <FolderOpen size={16} />
            <h2>Library &amp; Filtering</h2>
          </div>
        </div>

        <div className="settings-card-list">
          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title-line">
                <MicOff size={15} className="settings-inline-icon" />
                <span className="settings-row-title">Hide Live Recordings</span>
                <span
                  className={`offline-pill ${
                    librarySettings.hideLiveRecordings
                      ? "offline-pill--ready"
                      : "offline-pill--cached"
                  }`}
                >
                  {librarySettings.hideLiveRecordings ? "Active" : "Off"}
                </span>
              </div>
              <div className="settings-row-sub">
                {librarySettings.hideLiveRecordings
                  ? `Hiding ${librarySettings.hiddenLiveTrackCount.toLocaleString()} live ${
                      librarySettings.hiddenLiveTrackCount === 1 ? "track" : "tracks"
                    }. Liked live tracks always stay visible.`
                  : `${librarySettings.hiddenLiveTrackCount.toLocaleString()} unliked live ${
                      librarySettings.hiddenLiveTrackCount === 1 ? "track" : "tracks"
                    } detected across your library.`}
              </div>
            </div>
            <div className="settings-row-control settings-row-control--wrap">
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={librarySettings.hideLiveRecordings}
                  disabled={!isOnline || librarySettings.isUpdating}
                  onChange={(event) =>
                    void librarySettings.setHideLiveRecordings(event.target.checked)
                  }
                />
                <span>{librarySettings.hideLiveRecordings ? "On" : "Off"}</span>
              </label>
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!isOnline}
                onClick={onOpenHiddenLiveDrawer}
              >
                Review Hidden Live Tracks
              </button>
            </div>
          </div>

          {isAdmin ? (
            <SettingsAutoVibesCard isOnline={isOnline} onLibraryChanged={onLibraryChanged} />
          ) : null}

          {isAdmin ? (
            <div className="settings-row">
              <div className="settings-row-copy">
                <div className="settings-row-title-line">
                  <Sparkles size={15} className="settings-inline-icon" />
                  <span className="settings-row-title">Metadata Cleanup</span>
                </div>
                <div className="settings-row-sub">
                  Merge duplicate artist spellings, strip rip clutter from track titles, and fix
                  album release years with 1-click undo.
                </div>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={!isOnline}
                  onClick={() => setCleanupDrawerOpen(true)}
                >
                  <Sparkles size={13} />
                  <span>Open Metadata Cleanup</span>
                </button>
              </div>
            </div>
          ) : null}

          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title-line">
                <ThumbsDown size={15} className="settings-inline-icon" />
                <span className="settings-row-title">Disliked Tracks</span>
              </div>
              <div className="settings-row-sub">
                Review tracks you marked as Disliked and restore any you want back in rotation.
              </div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!isOnline}
                onClick={onOpenDisliked}
              >
                <ThumbsDown size={13} />
                <span>Review Disliked</span>
              </button>
            </div>
          </div>

          <div className="settings-row settings-row--column">
            <div className="settings-row-top-split">
              <div className="settings-row-copy">
                <div className="settings-row-title-line">
                  <Hash size={15} className="settings-inline-icon" />
                  <span className="settings-row-title">Tags</span>
                  <span className="track-count-pill">{tags.length}</span>
                </div>
                <div className="settings-row-sub">
                  Jump straight into any Tag to browse and organize tagged Tracks.
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={!isOnline}
                onClick={() => onSelectTag(null)}
              >
                Browse All Tags
              </button>
            </div>

            {tags.length > 0 ? (
              <div className="settings-tags-list" aria-label="Library Tags">
                {tags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    className="tag-pill settings-tag-pill"
                    disabled={!isOnline}
                    onClick={() => onSelectTag(tag.name)}
                  >
                    <Hash size={12} />
                    <span>{tag.name}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="settings-row-sub">
                No tags created yet. Add tags from any Track&apos;s metadata editor.
              </div>
            )}
          </div>
        </div>

        {isAdmin ? (
          <LibraryFoldersView
            controller={libraryRoots}
            isOnline={isOnline}
            librarySettings={librarySettings}
            onOpenHiddenLiveDrawer={onOpenHiddenLiveDrawer}
            embedded
          />
        ) : null}
      </section>

      {/* 2.5. Admin Artist Media Manager (strictly React.lazy, admin-only) */}
      {isAdmin ? (
        <LazyViewBoundary resetKey="admin-artist-media" label="Artist Media">
          <LazyAdminArtistMediaPanel isOnline={isOnline} onMediaUpdated={onLibraryChanged} />
        </LazyViewBoundary>
      ) : null}

      {/* 2.75. Admin Transcode Cache Pre-Warmer (strictly React.lazy, admin-only) */}
      {isAdmin ? (
        <LazyViewBoundary resetKey="admin-transcode-cache" label="Transcode Cache">
          <LazyAdminTranscodeCachePanel isOnline={isOnline} />
        </LazyViewBoundary>
      ) : null}

      {/* 3. Offline & Storage */}
      <section className="settings-group" aria-label="Offline and Storage">
        <div className="settings-group-header">
          <div className="settings-group-title">
            <CloudDownload size={16} />
            <h2>Offline &amp; Storage</h2>
          </div>
          <button type="button" className="btn-secondary btn-xs" onClick={onOpenOfflineBundles}>
            <CloudDownload size={13} />
            <span>Manage Offline Storage</span>
          </button>
        </div>

        <div className="settings-card-list">
          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">Default Mobile Download Quality</div>
              <div className="settings-row-sub">
                Compact AAC saves storage space and ensures smooth offline playback on iPhone.
              </div>
            </div>
            <div className="settings-row-control">
              <select
                className="rule-control settings-select"
                aria-label="Default Mobile Download Quality"
                value={defaultQuality}
                onChange={(event) => {
                  const parsed = OfflineDownloadQualitySchema.safeParse(event.target.value);
                  if (parsed.success) {
                    handleQualityChange(parsed.data);
                  }
                }}
              >
                {OfflineDownloadQualitySchema.options.map((quality) => (
                  <option key={quality} value={quality}>
                    {QUALITY_LABELS[quality]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <div className="settings-row-title">Offline Bundles</div>
              <div className="settings-row-sub">
                {offline.bundles.length} {offline.bundles.length === 1 ? "bundle" : "bundles"}{" "}
                cached · {formatFileSize(offline.totalCachedBytes)} used
              </div>
            </div>
            <div className="settings-row-control">
              <button type="button" className="btn-secondary btn-xs" onClick={onOpenOfflineBundles}>
                Open Offline Bundles
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Diagnostics (collapsed disclosure) */}
      <details className="offline-diagnostics-disclosure settings-diagnostics">
        <summary className="offline-diagnostics-summary">
          <ChevronRight size={14} className="offline-diagnostics-chevron" />
          <span>Diagnostics</span>
        </summary>
        <div className="settings-diagnostics-body">
          <div className="settings-diag-status-row">
            <span
              className={`offline-pill ${isOnline ? "offline-pill--ready" : "offline-pill--cached"}`}
            >
              {isOnline ? <Wifi size={12} /> : <WifiOff size={12} />}
              <span>{isOnline ? "Connected" : "Offline"}</span>
            </span>
            <span className="settings-diag-meta">
              Offline Cache: {offline.swRegistered ? "Ready" : "Unavailable"}
            </span>
            <span className="settings-diag-meta">
              Pending Sync: {offline.pendingPreferences.length} preference{" "}
              {offline.pendingPreferences.length === 1 ? "change" : "changes"},{" "}
              {offline.pendingPlayEvents.length} play{" "}
              {offline.pendingPlayEvents.length === 1 ? "event" : "events"}
            </span>
          </div>

          <PlaybackDebugLogPanel embedded />
        </div>
      </details>

      {isAdmin && cleanupDrawerOpen ? (
        <LazyViewBoundary resetKey="metadata-cleanup-drawer" label="Metadata Cleanup">
          <LazyMetadataCleanupDrawer
            open={cleanupDrawerOpen}
            isOnline={isOnline}
            onClose={() => setCleanupDrawerOpen(false)}
            onMetadataChanged={onLibraryChanged}
          />
        </LazyViewBoundary>
      ) : null}
    </div>
  );
}
