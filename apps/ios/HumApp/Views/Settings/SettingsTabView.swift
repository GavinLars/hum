import HumKit
import SwiftUI

/// Tab 4 — Offline & Settings:
/// - Offline Downloads manager (storage summary, per-bundle progress bars, pause/resume/cancel,
///   tap-to-play offline bundles in Airplane Mode, 1-tap Remove Bundle & Clear All, and pending
///   offline `PlayEvent`/`Preference` sync status)
/// - Account card (signed-in display name, @username, Server URL, Sign Out)
/// - `AudioQualityTier` pickers (Streaming quality & Offline download quality)
/// - `FamilyMode` and Hide Live Recordings toggles synced immediately with `PATCH /api/settings`
struct SettingsTabView: View {
    let viewModel: SettingsViewModel
    let eqViewModel: EqSettingsViewModel
    let session: StoredAccountSession
    let offlineDownloadManager: OfflineDownloadManager?
    let offlineSyncCoordinator: OfflineSyncCoordinator?
    let offlineNotice: String?
    let onOpenOfflineBundle: (String) -> Void
    let onOpenEqualizer: () -> Void
    let onReconnect: () async -> Void
    let onSignOut: () async -> Void

    @State private var isConfirmingSignOut = false
    @State private var isConfirmingClearAll = false

    var body: some View {
        List {
            if let offlineNotice {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        Label("Offline Mode", systemImage: "wifi.slash")
                            .font(.headline)
                            .foregroundStyle(.orange)
                        Text(offlineNotice)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        Button {
                            Task { await onReconnect() }
                        } label: {
                            Text("Reconnect")
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    .padding(.vertical, 6)
                }
            }

            // Offline Downloads & Storage Management
            offlineDownloadsSection

            // Account Card
            Section("Account") {
                HStack(spacing: 14) {
                    Circle()
                        .fill(session.profile.avatarColor.swiftColor)
                        .frame(width: 48, height: 48)
                        .overlay {
                            Text(session.profile.initials)
                                .font(.headline.bold())
                                .foregroundStyle(.white)
                        }

                    VStack(alignment: .leading, spacing: 3) {
                        Text(session.profile.name)
                            .font(.headline)
                        if let username = session.profile.username {
                            Text("@\(username)")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }

                    Spacer()

                    Text(session.profile.role == .admin ? "Admin" : "Member")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color.accentColor.opacity(0.18), in: Capsule())
                }
                .padding(.vertical, 4)

                LabeledContent("Server", value: session.serverURL.host() ?? session.serverURL.absoluteString)
                LabeledContent("Status", value: offlineNotice == nil ? "Connected" : "Offline")
            }

            // Equalizer & Sound
            Section {
                Button {
                    HumHaptics.selectionTick()
                    onOpenEqualizer()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "slider.vertical.3")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(eqViewModel.eqEnabled ? Color.accentColor : .secondary)
                            .frame(width: 32)

                        VStack(alignment: .leading, spacing: 2) {
                            Text("Equalizer & Sound")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(.primary)
                            Text(eqViewModel.currentRoute.displayBadge)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 6)

                        Text(eqViewModel.eqEnabled ? (eqViewModel.activeProfile?.name ?? "Flat") : "Off")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(eqViewModel.eqEnabled ? Color.accentColor : .secondary)
                            .lineLimit(1)

                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } header: {
                Text("Sound")
            }

            // Audio Quality Tier Pickers
            Section {
                Picker(
                    "Streaming Quality",
                    selection: Binding(
                        get: { viewModel.streamingQuality },
                        set: { viewModel.setStreamingQuality($0) }
                    )
                ) {
                    Text("High 256k AAC").tag(AudioQualityTier.high)
                    Text("Direct / Lossless").tag(AudioQualityTier.direct)
                    Text("Compact 128k AAC").tag(AudioQualityTier.compact)
                }

                Picker(
                    "Offline Download Quality",
                    selection: Binding(
                        get: { viewModel.offlineQuality },
                        set: { viewModel.setOfflineQuality($0) }
                    )
                ) {
                    Text("High 256k AAC").tag(AudioQualityTier.high)
                    Text("Compact 128k AAC").tag(AudioQualityTier.compact)
                }

                Picker(
                    "Audio Engine",
                    selection: Binding(
                        get: { viewModel.playbackBackend },
                        set: { viewModel.setPlaybackBackend($0) }
                    )
                ) {
                    Text("Hum Engine (Fast + EQ)").tag(AudioPlaybackBackendKind.humEngine)
                    Text("Classic Player").tag(AudioPlaybackBackendKind.classicPlayer)
                }
            } header: {
                Text("Audio Quality")
            } footer: {
                Text("Direct plays original lossless or native files when supported and automatically uses High 256k AAC for other formats. Hum Engine enables instant progressive playback and built-in equalizer processing; switch to Classic Player as a fallback.")
            }

            // Listening Filters (FamilyMode & Hide Live Recordings)
            Section {
                Toggle(
                    isOn: Binding(
                        get: { viewModel.familyMode },
                        set: { enabled in
                            Task { await viewModel.setFamilyMode(enabled) }
                        }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Family Mode")
                        if let status = viewModel.settings {
                            Text(familyModeSubtitle(status))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        } else {
                            Text("Plays clean versions when available and hides uncleaned explicit tracks.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .disabled(offlineNotice != nil || viewModel.isUpdatingFamilyMode)

                Toggle(
                    isOn: Binding(
                        get: { viewModel.hideLiveRecordings },
                        set: { enabled in
                            Task { await viewModel.setHideLiveRecordings(enabled) }
                        }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Hide Live Recordings")
                        if let status = viewModel.settings {
                            Text(hideLiveSubtitle(status))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        } else {
                            Text("Keeps studio recordings front and center while keeping liked live tracks visible.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .disabled(offlineNotice != nil || viewModel.isUpdatingHideLive)

                if let errorMessage = viewModel.errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                }
            } header: {
                Text("Listening Filters")
            }

            // Sign Out
            Section {
                Button(role: .destructive) {
                    isConfirmingSignOut = true
                } label: {
                    HStack {
                        Spacer()
                        Text("Sign Out")
                            .font(.body.weight(.semibold))
                        Spacer()
                    }
                    .frame(minHeight: 44)
                }
            }
        }
        .navigationTitle("Offline & Settings")
        .confirmationDialog(
            "Sign out of hum?",
            isPresented: $isConfirmingSignOut,
            titleVisibility: .visible
        ) {
            Button("Sign Out", role: .destructive) {
                Task { await onSignOut() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Playback will stop and your saved session and offline downloads on this iPhone will be removed.")
        }
        .confirmationDialog(
            "Clear All Offline Downloads?",
            isPresented: $isConfirmingClearAll,
            titleVisibility: .visible
        ) {
            Button("Clear All", role: .destructive) {
                offlineDownloadManager?.clearAll()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Removes all downloaded audio, artwork, and offline lyrics stored on this iPhone.")
        }
        .refreshable {
            offlineDownloadManager?.refreshSnapshotFromStore()
            if offlineNotice == nil {
                await viewModel.load()
                _ = await offlineSyncCoordinator?.flushPendingMutations(ignoreBackoff: true)
            }
        }
        .task {
            offlineDownloadManager?.refreshSnapshotFromStore()
            await offlineSyncCoordinator?.refreshPendingCount()
            if viewModel.settings == nil && offlineNotice == nil {
                await viewModel.load()
            }
        }
    }

    // MARK: - Offline Downloads Section

    @ViewBuilder
    private var offlineDownloadsSection: some View {
        Section {
            if let manager = offlineDownloadManager {
                let summary = manager.storageSummary
                let bundles = manager.bundles

                // Storage Usage Summary
                HStack(spacing: 12) {
                    Image(systemName: "internaldrive.fill")
                        .font(.title3)
                        .foregroundStyle(.tint)
                        .frame(width: 32)

                    VStack(alignment: .leading, spacing: 2) {
                        Text("Offline Storage")
                            .font(.subheadline.weight(.semibold))
                        Text(storageSubtitle(summary))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }

                    Spacer()

                    Text(HumFormatting.byteSize(summary.totalBytes))
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.primary)
                }
                .padding(.vertical, 2)

                // Pending Offline Sync Queue (PlayEvents & Preferences)
                if let sync = offlineSyncCoordinator, sync.pendingMutationCount > 0 {
                    HStack(spacing: 12) {
                        Image(systemName: sync.isSyncing ? "arrow.triangle.2.circlepath" : "clock.arrow.circlepath")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.orange)
                            .frame(width: 32)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(pendingSyncTitle(sync.pendingMutationCount))
                                .font(.subheadline.weight(.semibold))
                            Text(sync.isOnline ? "Ready to sync with your library" : "Will sync automatically when back online")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }

                        Spacer()

                        if sync.isSyncing {
                            ProgressView()
                        } else {
                            Button("Sync") {
                                Task {
                                    _ = await sync.flushPendingMutations(ignoreBackoff: true)
                                }
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(!sync.isOnline)
                        }
                    }
                    .padding(.vertical, 2)
                }

                if bundles.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("No Offline Downloads Yet")
                            .font(.subheadline.weight(.semibold))
                        Text("Open any Playlist, Smart Playlist, Vibe, or Album and tap Download for Offline to listen without signal.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                } else {
                    ForEach(bundles) { bundle in
                        offlineBundleRow(bundle: bundle, manager: manager)
                            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                                Button(role: .destructive) {
                                    Task { await manager.deleteBundle(id: bundle.id) }
                                } label: {
                                    Label("Remove", systemImage: "trash")
                                }
                            }
                    }

                    Button(role: .destructive) {
                        isConfirmingClearAll = true
                    } label: {
                        HStack {
                            Image(systemName: "trash")
                            Text("Clear All Offline Downloads")
                                .font(.subheadline.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                }
            } else {
                Text("Offline storage is unavailable right now.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("Offline Downloads")
        } footer: {
            Text("Downloads continue in the background while locked, deduplicate shared tracks, and stay excluded from iCloud backup.")
        }
    }

    private func offlineBundleRow(
        bundle: StoredOfflineBundle,
        manager: OfflineDownloadManager
    ) -> some View {
        let progress = manager.progress(forBundleId: bundle.id)
        let state = progress?.state ?? bundle.status
        let fraction = progress?.fractionCompleted ?? bundle.completionFraction
        let completed = progress?.completedTracks ?? bundle.cachedTrackIds.count
        let total = max(bundle.trackIds.count, progress?.totalTracks ?? 0)

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Button {
                    onOpenOfflineBundle(bundle.id)
                } label: {
                    HStack(spacing: 12) {
                        bundleStatusIcon(state: state)
                            .frame(width: 32)

                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(bundle.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)

                                if bundle.familyModeVariant == .clean {
                                    Text("Family")
                                        .font(.caption2.weight(.semibold))
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1)
                                        .background(Color.green.opacity(0.18), in: Capsule())
                                }
                            }

                            Text(bundleSubtitle(bundle: bundle, state: state, completed: completed, total: total))
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 4)
                    }
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                switch state {
                case .downloading, .pending:
                    Button {
                        Task { await manager.pauseBundle(id: bundle.id) }
                    } label: {
                        Image(systemName: "pause.circle.fill")
                            .font(.title3)
                            .foregroundStyle(.tint)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Pause \(bundle.name)")

                case .paused, .error:
                    Button {
                        Task { await manager.resumeBundle(id: bundle.id) }
                    } label: {
                        Image(systemName: "play.circle.fill")
                            .font(.title3)
                            .foregroundStyle(.tint)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Resume \(bundle.name)")

                case .ready:
                    Button(role: .destructive) {
                        Task { await manager.deleteBundle(id: bundle.id) }
                    } label: {
                        Image(systemName: "trash")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove \(bundle.name)")
                }
            }

            if state == .downloading || state == .pending || state == .paused {
                ProgressView(value: fraction)
                    .tint(state == .paused ? .secondary : .accentColor)
            }

            if state == .error, let errorMsg = progress?.errorMessage ?? bundle.lastError {
                Text(errorMsg)
                    .font(.caption)
                    .foregroundStyle(.orange)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func bundleStatusIcon(state: OfflineBundleDownloadState) -> some View {
        switch state {
        case .ready:
            Image(systemName: "arrow.down.circle.fill")
                .font(.title3)
                .foregroundStyle(.green)
        case .downloading, .pending:
            ProgressView()
                .controlSize(.small)
        case .paused:
            Image(systemName: "pause.circle")
                .font(.title3)
                .foregroundStyle(.secondary)
        case .error:
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.title3)
                .foregroundStyle(.orange)
        }
    }

    // MARK: - Formatting Helpers

    private func storageSubtitle(_ summary: OfflineStorageSummary) -> String {
        if summary.bundleCount == 0 {
            return "0 bundles · 0 cached tracks"
        }
        let bundleLabel = summary.bundleCount == 1 ? "1 bundle" : "\(summary.bundleCount) bundles"
        let trackLabel = summary.cachedTrackFileCount == 1 ? "1 unique track" : "\(summary.cachedTrackFileCount) unique tracks"
        return "\(bundleLabel) · \(trackLabel)"
    }

    private func pendingSyncTitle(_ count: Int) -> String {
        count == 1 ? "1 Offline Change Queued" : "\(count) Offline Changes Queued"
    }

    private func bundleSubtitle(
        bundle: StoredOfflineBundle,
        state: OfflineBundleDownloadState,
        completed: Int,
        total: Int
    ) -> String {
        let quality = bundle.qualityTier == .compact ? "128k" : "256k"
        switch state {
        case .downloading, .pending:
            return "\(bundle.kind.displayName) · Downloading \(completed)/\(total) · \(quality)"
        case .paused:
            return "\(bundle.kind.displayName) · Paused \(completed)/\(total) · \(quality)"
        case .ready:
            return "\(bundle.kind.displayName) · \(HumFormatting.trackCountLabel(total)) · \(quality) · \(HumFormatting.byteSize(bundle.downloadedBytes))"
        case .error:
            return "\(bundle.kind.displayName) · \(completed)/\(total) saved · \(quality)"
        }
    }

    private func familyModeSubtitle(_ status: LibrarySettingsStatus) -> String {
        if status.explicitTrackCount == 0 {
            return "Plays clean versions when available and hides explicit tracks."
        }
        return "\(status.cleanedTrackCount) clean versions ready · \(status.uncleanedExplicitTrackCount) explicit hidden when on."
    }

    private func hideLiveSubtitle(_ status: LibrarySettingsStatus) -> String {
        if status.hiddenLiveTrackCount == 0 {
            return "Hides live versions while keeping liked live tracks visible."
        }
        return "\(status.hiddenLiveTrackCount) live tracks filtered · \(status.likedLiveTrackCount) liked kept."
    }
}
