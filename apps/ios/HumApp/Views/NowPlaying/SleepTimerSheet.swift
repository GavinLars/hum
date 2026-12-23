import HumKit
import SwiftUI

/// Quick `SleepTimer` preset picker (`15m`, `30m`, `45m`, `60m`, `End of current track`, `Off`)
/// with live remaining countdown readout when active.
struct SleepTimerSheet: View {
    @Environment(\.dismiss) private var dismiss

    let audioEngine: HumAudioEngine

    private var snapshot: SleepTimerSnapshot {
        audioEngine.sleepTimer.snapshot
    }

    private let presets: [SleepTimerPreset] = [
        .minutes15,
        .minutes30,
        .minutes45,
        .minutes60,
        .endOfTrack,
        .off,
    ]

    var body: some View {
        NavigationStack {
            List {
                if snapshot.isActive {
                    Section {
                        HStack(spacing: 12) {
                            Image(systemName: "moon.zzz.fill")
                                .font(.title3)
                                .foregroundStyle(Color.accentColor)

                            VStack(alignment: .leading, spacing: 2) {
                                Text("Sleep Timer Active")
                                    .font(.subheadline.weight(.semibold))
                                Text(activeCountdownDetail)
                                    .font(.footnote.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }

                            Spacer()
                        }
                        .padding(.vertical, 4)
                    }
                }

                Section {
                    ForEach(presets, id: \.self) { preset in
                        Button {
                            if preset == .off {
                                audioEngine.cancelSleepTimer()
                            } else {
                                audioEngine.setSleepTimer(preset)
                            }
                            dismiss()
                        } label: {
                            HStack {
                                Text(presetTitle(preset))
                                    .font(.body)
                                    .foregroundStyle(preset == .off && !snapshot.isActive ? .secondary : .primary)

                                Spacer()

                                if isSelected(preset) {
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
                } header: {
                    Text("Stop Audio After")
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Sleep Timer")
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
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }

    private var activeCountdownDetail: String {
        switch snapshot.mode {
        case .off:
            return "Off"
        case .endOfTrack:
            return "Pausing at end of current track"
        case .countdown:
            if let remaining = snapshot.remainingSeconds {
                return "Pausing in \(HumFormatting.duration(Double(remaining)))"
            }
            return "Countdown active"
        }
    }

    private func presetTitle(_ preset: SleepTimerPreset) -> String {
        switch preset {
        case .off:
            return "Off"
        case .minutes15:
            return "15 minutes"
        case .minutes30:
            return "30 minutes"
        case .minutes45:
            return "45 minutes"
        case .minutes60:
            return "60 minutes"
        case .endOfTrack:
            return "End of current track"
        }
    }

    private func isSelected(_ preset: SleepTimerPreset) -> Bool {
        if preset == .off {
            return !snapshot.isActive
        }
        return snapshot.isActive && snapshot.preset == preset
    }
}
