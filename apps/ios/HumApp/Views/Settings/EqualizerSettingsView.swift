import HumKit
import SwiftUI

/// Native iOS Equalizer & Sound settings screen:
/// - Live connected audio output badge (`Output: <Device> · <Type>`)
/// - Master Equalizer, Loudness Normalization (`-11 LUFS`), Auto-EQ, and Auto-Switch by Output toggles
/// - `ListeningProfile` picker (Personal / Custom & Built-In) with 1-tap **"Bind to Current Output"**
/// - Interactive 5-band sliders (`60 Hz`, `230 Hz`, `910 Hz`, `3.6 kHz`, `14 kHz`) + Preamp + Reset
/// - **"Create Custom Profile"** sheet
/// - Subordinate EQ controls visually dimmed and disabled when Equalizer is bypassed.
struct EqualizerSettingsView: View {
    let viewModel: EqSettingsViewModel
    let audioEngine: HumAudioEngine
    let offlineNotice: String?

    @State private var isCreateProfilePresented = false
    @State private var newProfileName = ""
    @State private var createErrorMessage: String?

    private var activeProfile: ListeningProfile? {
        viewModel.activeProfile
    }

    var body: some View {
        List {
            liveOutputSection

            if audioEngine.activeBackendKind == .classicPlayer {
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: "info.circle.fill")
                            .foregroundStyle(.orange)
                        Text("Switch Audio Engine to Hum Engine in Settings to hear live equalizer adjustments.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 2)
                }
            }

            soundControlsSection

            profilesSection
                .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
                .disabled(!viewModel.eqEnabled)

            if let profile = activeProfile {
                outputBindingSection(for: profile)
                    .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
                    .disabled(!viewModel.eqEnabled)

                slidersSection(for: profile)
                    .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
                    .disabled(!viewModel.eqEnabled)
            }

            if let errorMessage = viewModel.errorMessage {
                Section {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("Equalizer & Sound")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            viewModel.routeMonitor.refreshCurrentRoute(notifyIfUnchanged: false)
            if offlineNotice == nil {
                await viewModel.loadProfiles()
            }
        }
        .task {
            viewModel.routeMonitor.refreshCurrentRoute(notifyIfUnchanged: false)
            if viewModel.profiles.isEmpty && offlineNotice == nil {
                await viewModel.loadProfiles()
            }
        }
        .onDisappear {
            Task {
                await viewModel.flushPendingProfileSave()
            }
        }
        .sheet(isPresented: $isCreateProfilePresented) {
            createCustomProfileSheet
        }
    }

    // MARK: - Live Connected Output Card

    private var liveOutputSection: some View {
        Section {
            HStack(spacing: 14) {
                Image(systemName: viewModel.currentRoute.systemImageName)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(viewModel.eqEnabled ? Color.accentColor : .secondary)
                    .frame(width: 40, height: 40)
                    .background(
                        (viewModel.eqEnabled ? Color.accentColor : Color.secondary).opacity(0.16),
                        in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                    )

                VStack(alignment: .leading, spacing: 3) {
                    Text("Output: \(viewModel.currentRoute.displayBadge)")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(2)

                    Text(activeStatusSubtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                Spacer(minLength: 4)
            }
            .padding(.vertical, 4)

            if let notice = viewModel.routeSwitchNotice {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                    Text(notice)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.primary)
                    Spacer()
                }
                .padding(.vertical, 2)
            }
        }
    }

    private var activeStatusSubtitle: String {
        guard viewModel.eqEnabled else {
            return "Equalizer bypassed"
        }
        let profileName = activeProfile?.name ?? "Flat"
        if viewModel.loudnessNormalizationEnabled,
           let analysis = viewModel.currentTrackAnalysis,
           analysis.isLoudnessAnalyzed
        {
            let gainText = formattedSignedDb(viewModel.effectiveEq.loudnessPreampDb)
            return "\(profileName) · Loudness \(gainText)"
        }
        return "Active profile: \(profileName)"
    }

    // MARK: - Sound Toggles

    private var soundControlsSection: some View {
        Section {
            Toggle(
                isOn: Binding(
                    get: { viewModel.eqEnabled },
                    set: { enabled in
                        HumHaptics.selectionTick()
                        viewModel.setEqEnabled(enabled)
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Equalizer")
                        .font(.body.weight(.semibold))
                    Text("Applies 5-band tuning and loudness balancing during playback.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Toggle(
                isOn: Binding(
                    get: { viewModel.loudnessNormalizationEnabled },
                    set: { enabled in
                        HumHaptics.selectionTick()
                        viewModel.setLoudnessNormalizationEnabled(enabled)
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Loudness Normalization (-11 LUFS)")
                    Text("Balances volume consistently across quiet and loud tracks.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
            .disabled(!viewModel.eqEnabled)

            Toggle(
                isOn: Binding(
                    get: { viewModel.autoEqEnabled },
                    set: { enabled in
                        HumHaptics.selectionTick()
                        viewModel.setAutoEqEnabled(enabled)
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Auto-EQ")
                    Text("Gentle per-track tonal balance that preserves vocals.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
            .disabled(!viewModel.eqEnabled)

            Toggle(
                isOn: Binding(
                    get: { viewModel.autoSwitchByOutputEnabled },
                    set: { enabled in
                        HumHaptics.selectionTick()
                        viewModel.setAutoSwitchByOutputEnabled(enabled)
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Auto-Switch EQ by Output")
                    Text("Switches profiles automatically when connecting AirPods, CarPlay, or speakers.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
            .disabled(!viewModel.eqEnabled)
        } header: {
            Text("Sound Processing")
        }
    }

    // MARK: - Listening Profiles Picker

    private var profilesSection: some View {
        Section {
            if viewModel.isLoading && viewModel.profiles.isEmpty {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Loading profiles...")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 6)
            }

            if !viewModel.personalAndCustomProfiles.isEmpty {
                ForEach(viewModel.personalAndCustomProfiles) { profile in
                    profileRow(profile)
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            if offlineNotice == nil {
                                Button(role: .destructive) {
                                    Task {
                                        try? await viewModel.deleteCustomProfile(id: profile.id)
                                    }
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }
                            }
                        }
                }
            }

            ForEach(viewModel.builtInProfiles) { profile in
                profileRow(profile)
            }

            Button {
                newProfileName = ""
                createErrorMessage = nil
                isCreateProfilePresented = true
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "plus.circle.fill")
                        .foregroundStyle(Color.accentColor)
                    Text("Create Custom Profile")
                        .font(.subheadline.weight(.semibold))
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            }
            .disabled(offlineNotice != nil)
        } header: {
            Text("Listening Profiles")
        } footer: {
            Text("Personal and custom profiles sync across your devices. Swipe left on a custom profile to delete it.")
        }
    }

    private func profileRow(_ profile: ListeningProfile) -> some View {
        let isSelected = activeProfile?.id == profile.id
        let profileBindings = viewModel.bindings(forProfileId: profile.id)
        let hasCustom = viewModel.hasCustomBinding(forProfileId: profile.id)

        return Button {
            HumHaptics.selectionTick()
            viewModel.selectProfile(id: profile.id, isManualSelection: true)
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(profile.name)
                            .font(.body.weight(isSelected ? .semibold : .regular))
                            .foregroundStyle(.primary)
                            .lineLimit(1)

                        if !profile.isBuiltIn {
                            Text(profile.isPersonalDeviceProfile ? "Personal" : "Custom")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.accentColor.opacity(0.16), in: Capsule())
                        }
                    }

                    if !profileBindings.isEmpty {
                        HStack(spacing: 4) {
                            Image(systemName: hasCustom ? "link.circle.fill" : "sparkles")
                                .font(.caption2)
                            Text(bindingSummaryText(profileBindings))
                                .font(.caption)
                                .lineLimit(1)
                        }
                        .foregroundStyle(.secondary)
                    } else {
                        Text(curveSummaryText(profile))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 8)

                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Output Binding Section

    private func outputBindingSection(for profile: ListeningProfile) -> some View {
        let customForProfile = viewModel.customBindings(forProfileId: profile.id)

        return Section {
            Button {
                HumHaptics.mediumTick()
                viewModel.bindProfileToCurrentOutput(profileId: profile.id)
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "link.badge.plus")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Bind to Current Output")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                        Text("Always select \(profile.name) for \(viewModel.currentRoute.displayBadge)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                    Spacer()
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if !customForProfile.isEmpty {
                ForEach(customForProfile) { binding in
                    HStack {
                        Label(binding.displayDescription, systemImage: "link")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text("Custom")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                }

                Button(role: .destructive) {
                    HumHaptics.lightTick()
                    viewModel.clearCustomBindings(forProfileId: profile.id)
                } label: {
                    Text("Clear Custom Output Binding")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
            }
        } header: {
            Text("Output Route Binding")
        } footer: {
            Text("Bind any Bluetooth headset, CarPlay adapter, or wired output permanently to this profile on this iPhone.")
        }
    }

    // MARK: - 5-Band Sliders & Preamp

    private func slidersSection(for profile: ListeningProfile) -> some View {
        Section {
            ForEach(EffectiveEqCalculator.bandDefinitions, id: \.key) { band in
                eqSliderRow(
                    title: band.label,
                    value: Binding(
                        get: { profile.bands[band.key] },
                        set: { newValue in
                            viewModel.updateActiveProfileBand(band.key, gainDb: newValue)
                        }
                    )
                )
            }

            eqSliderRow(
                title: "Preamp",
                value: Binding(
                    get: { profile.preampDb },
                    set: { newValue in
                        viewModel.updateActiveProfilePreamp(newValue)
                    }
                )
            )

            Button {
                HumHaptics.mediumTick()
                Task {
                    await viewModel.resetActiveProfileToDefault()
                }
            } label: {
                HStack {
                    Image(systemName: "arrow.counterclockwise")
                    Text("Reset \(profile.name)")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    if viewModel.isSaving {
                        ProgressView()
                            .controlSize(.small)
                    }
                }
                .frame(minHeight: 44)
            }
        } header: {
            HStack {
                Text("5-Band Equalizer")
                Spacer()
                if viewModel.isSaving {
                    Text("Saving...")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        } footer: {
            Text("Adjustments apply immediately to playback and save automatically to your profile.")
        }
    }

    private func eqSliderRow(title: String, value: Binding<Double>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title)
                    .font(.subheadline.weight(.medium))
                Spacer()
                Text(formattedSignedDb(value.wrappedValue))
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(abs(value.wrappedValue) < 0.05 ? .secondary : Color.accentColor)
                    .frame(minWidth: 64, alignment: .trailing)
            }

            Slider(
                value: value,
                in: EffectiveEqCalculator.eqMinDb ... EffectiveEqCalculator.eqMaxDb,
                step: 0.1
            )
            .accessibilityLabel("\(title) gain")
            .accessibilityValue(formattedSignedDb(value.wrappedValue))
        }
        .padding(.vertical, 2)
    }

    // MARK: - Create Custom Profile Sheet

    private var createCustomProfileSheet: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Profile Name (e.g., Studio Monitors)", text: $newProfileName)
                        .textInputAutocapitalization(.words)
                        .autocorrectionDisabled()
                } header: {
                    Text("Name")
                } footer: {
                    Text("Starts with your currently active 5-band curve and preamp settings.")
                }

                if let createErrorMessage {
                    Section {
                        Text(createErrorMessage)
                            .font(.footnote)
                            .foregroundStyle(.orange)
                    }
                }
            }
            .navigationTitle("New Profile")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        isCreateProfilePresented = false
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        let base = activeProfile?.eqSettings ?? .flat
                        Task {
                            do {
                                _ = try await viewModel.createCustomProfile(
                                    name: newProfileName,
                                    bands: base.bands,
                                    preampDb: base.preampDb
                                )
                                HumHaptics.mediumTick()
                                isCreateProfilePresented = false
                            } catch {
                                createErrorMessage = error.localizedDescription
                            }
                        }
                    }
                    .fontWeight(.semibold)
                    .disabled(newProfileName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || viewModel.isSaving)
                }
            }
        }
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }

    // MARK: - Formatting Helpers

    private func formattedSignedDb(_ db: Double) -> String {
        let normalized = abs(db) < 0.05 ? 0.0 : db
        if normalized > 0 {
            return String(format: "+%.1f dB", normalized)
        }
        return String(format: "%.1f dB", normalized)
    }

    private func bindingSummaryText(_ bindings: [AudioRouteBinding]) -> String {
        let custom = bindings.filter(\.isCustom)
        let source = custom.isEmpty ? bindings : custom
        let labels = source.prefix(2).map(\.displayDescription)
        let joined = labels.joined(separator: ", ")
        return custom.isEmpty ? "Auto: \(joined)" : "Bound: \(joined)"
    }

    private func curveSummaryText(_ profile: ListeningProfile) -> String {
        if EffectiveEqCalculator.isFlatEq(profile.eqSettings) {
            return "Flat (0.0 dB)"
        }
        let b = profile.bands
        return String(
            format: "%+.1f  %+.1f  %+.1f  %+.1f  %+.1f dB",
            b.hz60, b.hz230, b.hz910, b.hz3600, b.hz14000
        )
    }
}
