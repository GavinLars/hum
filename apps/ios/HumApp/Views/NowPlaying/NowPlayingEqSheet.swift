import HumKit
import SwiftUI

/// Compact mid-playback EQ quick-picker half-sheet launched from `NowPlayingSheet`.
/// Lets the listener switch `ListeningProfile`s, toggle Equalizer / Loudness Normalization / Auto-EQ,
/// inspect active track Auto-EQ & loudness adjustments, or jump to full 5-band tuning.
struct NowPlayingEqSheet: View {
    @Environment(\.dismiss) private var dismiss

    let viewModel: EqSettingsViewModel
    let audioEngine: HumAudioEngine
    let onOpenFullEqualizer: () -> Void

    var body: some View {
        NavigationStack {
            List {
                // Connected output badge + quick bypass
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: viewModel.currentRoute.systemImageName)
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(viewModel.eqEnabled ? Color.accentColor : .secondary)
                            .frame(width: 34, height: 34)
                            .background(
                                (viewModel.eqEnabled ? Color.accentColor : Color.secondary).opacity(0.16),
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )

                        VStack(alignment: .leading, spacing: 2) {
                            Text(viewModel.currentRoute.displayBadge)
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1)
                            Text(viewModel.eqEnabled ? (viewModel.activeProfile?.name ?? "Flat") : "Equalizer Off")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }

                        Spacer()
                    }
                    .padding(.vertical, 2)

                    Toggle(
                        "Equalizer",
                        isOn: Binding(
                            get: { viewModel.eqEnabled },
                            set: { enabled in
                                HumHaptics.selectionTick()
                                viewModel.setEqEnabled(enabled)
                            }
                        )
                    )

                    if audioEngine.activeBackendKind == .classicPlayer {
                        Text("Switch Audio Engine to Hum Engine in Settings to hear live equalizer adjustments.")
                            .font(.caption)
                            .foregroundStyle(.orange)
                    }

                    Toggle(
                        "Loudness Normalization (-11 LUFS)",
                        isOn: Binding(
                            get: { viewModel.loudnessNormalizationEnabled },
                            set: { enabled in
                                HumHaptics.selectionTick()
                                viewModel.setLoudnessNormalizationEnabled(enabled)
                            }
                        )
                    )
                    .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
                    .disabled(!viewModel.eqEnabled)

                    Toggle(
                        "Auto-EQ",
                        isOn: Binding(
                            get: { viewModel.autoEqEnabled },
                            set: { enabled in
                                HumHaptics.selectionTick()
                                viewModel.setAutoEqEnabled(enabled)
                            }
                        )
                    )
                    .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
                    .disabled(!viewModel.eqEnabled)
                }

                // Active Track Loudness & Auto-EQ Summary
                if viewModel.eqEnabled,
                   let analysis = viewModel.currentTrackAnalysis,
                   analysis.isLoudnessAnalyzed
                {
                    Section("Current Track Adjustment") {
                        HStack {
                            Text("Loudness Level")
                                .font(.subheadline)
                            Spacer()
                            Text(
                                String(
                                    format: "%.1f LUFS (%@)",
                                    analysis.integratedLufs,
                                    formattedSignedDb(viewModel.effectiveEq.loudnessPreampDb)
                                )
                            )
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(.secondary)
                        }

                        if viewModel.autoEqEnabled {
                            let autoBands = viewModel.effectiveEq.appliedAutoEqBands
                            HStack(spacing: 8) {
                                ForEach(EffectiveEqCalculator.bandDefinitions, id: \.key) { band in
                                    VStack(spacing: 2) {
                                        Text(band.shortLabel)
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                        Text(formattedCompactDb(autoBands[band.key]))
                                            .font(.caption2.weight(.semibold).monospacedDigit())
                                            .foregroundStyle(abs(autoBands[band.key]) < 0.05 ? .secondary : Color.accentColor)
                                    }
                                    .frame(maxWidth: .infinity)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }

                // Quick Profile Picker
                Section("Listening Profile") {
                    ForEach(orderedProfiles) { profile in
                        let isSelected = viewModel.activeProfile?.id == profile.id
                        Button {
                            HumHaptics.selectionTick()
                            viewModel.selectProfile(id: profile.id, isManualSelection: true)
                            dismiss()
                        } label: {
                            HStack(spacing: 10) {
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

                                Spacer()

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
                }
                .opacity(viewModel.eqEnabled ? 1.0 : 0.45)
                .disabled(!viewModel.eqEnabled)

                Section {
                    Button {
                        onOpenFullEqualizer()
                    } label: {
                        HStack {
                            Label("Tune 5-Band EQ & Output Bindings", systemImage: "slider.vertical.3")
                                .font(.subheadline.weight(.semibold))
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .frame(minHeight: 44)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Equalizer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task {
            viewModel.routeMonitor.refreshCurrentRoute(notifyIfUnchanged: false)
            if viewModel.profiles.isEmpty {
                await viewModel.loadProfiles()
            }
        }
    }

    private var orderedProfiles: [ListeningProfile] {
        viewModel.personalAndCustomProfiles + viewModel.builtInProfiles
    }

    private func formattedSignedDb(_ db: Double) -> String {
        let normalized = abs(db) < 0.05 ? 0.0 : db
        return normalized > 0
            ? String(format: "+%.1f dB", normalized)
            : String(format: "%.1f dB", normalized)
    }

    private func formattedCompactDb(_ db: Double) -> String {
        let normalized = abs(db) < 0.05 ? 0.0 : db
        return normalized > 0
            ? String(format: "+%.1f", normalized)
            : String(format: "%.1f", normalized)
    }
}
