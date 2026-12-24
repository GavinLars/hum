import HumKit
import SwiftUI

/// Tab 3 — Playlists & Vibes:
/// - Curated `Vibe`s carousel with 1-tap Play & Smart Flow (`FlowOrder`) pills
/// - Bold 2-column manual `Playlist` cover grid with 1-tap Play / Smart Flow & rename/delete
/// - `SmartPlaylist`s with instant Play & Smart Flow pills
struct PlaylistsTabView: View {
    let viewModel: PlaylistsViewModel
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?
    let offlineNotice: String?
    let onNavigate: (HumNavigationRoute) -> Void

    @State private var isPresentingCreateAlert = false
    @State private var newPlaylistName = ""
    @State private var renamingPlaylist: Playlist?
    @State private var renameText = ""
    @State private var actionError: String?

    private let playlistGridColumns = [
        GridItem(.flexible(), spacing: 14),
        GridItem(.flexible(), spacing: 14),
    ]

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: HumTheme.sectionSpacing) {
                if let error = actionError ?? viewModel.errorMessage {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, HumTheme.horizontalPadding)
                }

                // Curated Vibes
                if !viewModel.vibes.isEmpty {
                    vibesSection
                }

                // Manual Playlists (Bold 2-Column Cover Grid)
                manualPlaylistsSection

                // Smart Playlists
                smartPlaylistsSection
            }
            .padding(.top, 8)
            .padding(.bottom, 20)
        }
        .navigationTitle("Playlists")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    newPlaylistName = ""
                    isPresentingCreateAlert = true
                } label: {
                    Image(systemName: "plus")
                        .font(.body.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                }
                .disabled(offlineNotice != nil)
                .accessibilityLabel("Create Playlist")
            }
        }
        .alert("New Playlist", isPresented: $isPresentingCreateAlert) {
            TextField("Playlist name", text: $newPlaylistName)
            Button("Cancel", role: .cancel) {}
            Button("Create") {
                Task { await createPlaylist() }
            }
            .disabled(newPlaylistName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: {
            Text("Enter a name for your new playlist.")
        }
        .alert(
            "Rename Playlist",
            isPresented: Binding(
                get: { renamingPlaylist != nil },
                set: { if !$0 { renamingPlaylist = nil } }
            )
        ) {
            TextField("Playlist name", text: $renameText)
            Button("Cancel", role: .cancel) {
                renamingPlaylist = nil
            }
            Button("Save") {
                if let target = renamingPlaylist {
                    Task { await renamePlaylist(target) }
                }
            }
            .disabled(renameText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .refreshable {
            await viewModel.loadAll()
        }
        .task {
            if viewModel.playlists.isEmpty && viewModel.smartPlaylists.isEmpty && viewModel.vibes.isEmpty && offlineNotice == nil {
                await viewModel.loadAll()
            }
        }
    }

    // MARK: - Curated Vibes

    private var vibesSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(title: "Vibes")

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 12) {
                    ForEach(viewModel.vibes, id: \.vibe.id) { card in
                        vibeCard(card)
                    }
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
            }
        }
    }

    private func vibeCard(_ card: HomeVibeCard) -> some View {
        let isBusy = viewModel.activeQuickPlayId == "vibe:\(card.vibe.id.rawValue)"

        return VStack(alignment: .leading, spacing: 10) {
            Button {
                onNavigate(.vibe(card.vibe))
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Image(systemName: card.vibe.icon.systemImageName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(width: 32, height: 32)
                            .background(.white.opacity(0.18), in: Circle())
                            .overlay {
                                Circle().strokeBorder(.white.opacity(0.22), lineWidth: 0.75)
                            }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.white.opacity(0.65))
                    }

                    Spacer(minLength: 2)

                    Text(card.vibe.label)
                        .font(.headline.weight(.bold))
                        .foregroundStyle(.white)
                        .lineLimit(1)

                    Text(HumFormatting.trackCountLabel(card.trackCount))
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.84))
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            HStack(spacing: 6) {
                Button {
                    HumHaptics.lightTick()
                    Task { await viewModel.quickPlay(vibe: card.vibe, mode: .inOrder) }
                } label: {
                    HStack(spacing: 4) {
                        if isBusy && !viewModel.isApplyingFlowOrder {
                            ProgressView()
                                .controlSize(.mini)
                                .tint(.white)
                        } else {
                            Image(systemName: "play.fill")
                                .font(.caption2.weight(.bold))
                        }
                        Text("Play")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 38)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay {
                        Capsule().strokeBorder(.white.opacity(0.22), lineWidth: 0.75)
                    }
                }
                .buttonStyle(.plain)
                .disabled(offlineNotice != nil || isBusy)
                .accessibilityLabel("Play \(card.vibe.label) Vibe")

                Button {
                    HumHaptics.lightTick()
                    Task { await viewModel.quickPlay(vibe: card.vibe, mode: .flowOrder(.smooth)) }
                } label: {
                    HStack(spacing: 4) {
                        if isBusy && viewModel.isApplyingFlowOrder {
                            ProgressView()
                                .controlSize(.mini)
                                .tint(.white)
                        } else {
                            Image(systemName: "waveform.path")
                                .font(.caption2.weight(.bold))
                        }
                        Text("Flow")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 38)
                    .background(.white.opacity(0.18), in: Capsule())
                    .overlay {
                        Capsule().strokeBorder(.white.opacity(0.22), lineWidth: 0.75)
                    }
                }
                .buttonStyle(.plain)
                .disabled(offlineNotice != nil || isBusy)
                .accessibilityLabel("Play \(card.vibe.label) Vibe with Smart Flow")
            }
        }
        .padding(13)
        .frame(width: 174, height: 154, alignment: .leading)
        .background {
            LinearGradient(
                colors: card.vibe.coverPreset.gradientColors,
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(HumTheme.glassHighlightGradient, lineWidth: 0.9)
        }
        .shadow(color: .black.opacity(0.26), radius: 12, x: 0, y: 6)
    }

    // MARK: - Manual Playlists (Bold 2-Column Cover Grid)

    private var manualPlaylistsSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(title: "Your Playlists") {
                Button {
                    newPlaylistName = ""
                    isPresentingCreateAlert = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "plus")
                            .font(.caption.weight(.bold))
                        Text("New")
                            .font(.caption.weight(.semibold))
                    }
                    .padding(.horizontal, 12)
                }
                .buttonStyle(HumGlassPillButtonStyle(emphasis: .accentGlass, minHeight: 34))
                .disabled(offlineNotice != nil)
            }

            if viewModel.playlists.isEmpty && !viewModel.isLoading {
                VStack(spacing: 12) {
                    Text("Create your first playlist to organize tracks your way.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    Button {
                        newPlaylistName = ""
                        isPresentingCreateAlert = true
                    } label: {
                        Label("New Playlist", systemImage: "plus")
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, 18)
                    }
                    .buttonStyle(HumGlassPillButtonStyle(emphasis: .prominent, minHeight: 44))
                    .disabled(offlineNotice != nil)
                }
                .frame(maxWidth: .infinity)
                .padding(20)
                .humGlassCard(cornerRadius: HumTheme.cardRadius)
                .padding(.horizontal, HumTheme.horizontalPadding)
            } else {
                LazyVGrid(columns: playlistGridColumns, spacing: 18) {
                    ForEach(viewModel.playlists) { playlist in
                        playlistGridCard(playlist)
                    }
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
            }
        }
    }

    private func playlistGridCard(_ playlist: Playlist) -> some View {
        let isBusy = viewModel.activeQuickPlayId == "playlist:\(playlist.id)"

        return VStack(alignment: .leading, spacing: 8) {
            ZStack(alignment: .bottomTrailing) {
                Button {
                    onNavigate(.playlist(playlist))
                } label: {
                    GeometryReader { proxy in
                        PlaylistCoverView(
                            playlist: playlist,
                            cache: artworkCache,
                            fetcher: fetcher,
                            size: proxy.size.width,
                            cornerRadius: 16
                        )
                    }
                    .aspectRatio(1, contentMode: .fit)
                    .shadow(color: .black.opacity(0.30), radius: 12, x: 0, y: 6)
                }
                .buttonStyle(.plain)

                // Floating Liquid Glass 1-Tap Play + Smart Flow Pill Cluster
                HStack(spacing: 6) {
                    Button {
                        HumHaptics.lightTick()
                        Task { await viewModel.quickPlay(playlist: playlist, mode: .flowOrder(.smooth)) }
                    } label: {
                        Image(systemName: "waveform.path")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 36, height: 36)
                            .background(.ultraThinMaterial, in: Circle())
                            .overlay {
                                Circle().strokeBorder(.white.opacity(0.24), lineWidth: 0.75)
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(offlineNotice != nil || playlist.trackCount == 0 || isBusy)
                    .accessibilityLabel("Play \(playlist.name) with Smart Flow")

                    Button {
                        HumHaptics.lightTick()
                        Task { await viewModel.quickPlay(playlist: playlist, mode: .inOrder) }
                    } label: {
                        Group {
                            if isBusy {
                                ProgressView()
                                    .controlSize(.mini)
                                    .tint(.white)
                            } else {
                                Image(systemName: "play.fill")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.white)
                            }
                        }
                        .frame(width: 36, height: 36)
                        .background(Color.accentColor.opacity(0.92), in: Circle())
                        .overlay {
                            Circle().strokeBorder(.white.opacity(0.24), lineWidth: 0.75)
                        }
                        .shadow(color: .black.opacity(0.28), radius: 6, x: 0, y: 2)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(offlineNotice != nil || playlist.trackCount == 0 || isBusy)
                    .accessibilityLabel("Play \(playlist.name)")
                }
                .padding(8)
            }

            HStack(alignment: .center, spacing: 4) {
                Button {
                    onNavigate(.playlist(playlist))
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(playlist.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        Text(HumFormatting.trackCountLabel(playlist.trackCount))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)

                Menu {
                    Button {
                        Task { await viewModel.quickPlay(playlist: playlist, mode: .inOrder) }
                    } label: {
                        Label("Play", systemImage: "play.fill")
                    }
                    .disabled(playlist.trackCount == 0)

                    Button {
                        Task { await viewModel.quickPlay(playlist: playlist, mode: .flowOrder(.smooth)) }
                    } label: {
                        Label("Smart Flow", systemImage: "waveform.path")
                    }
                    .disabled(playlist.trackCount == 0)

                    Divider()

                    Button {
                        renamingPlaylist = playlist
                        renameText = playlist.name
                    } label: {
                        Label("Rename", systemImage: "pencil")
                    }

                    Button(role: .destructive) {
                        Task { await deletePlaylist(playlist) }
                    } label: {
                        Label("Delete Playlist", systemImage: "trash")
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 32, height: 36)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Options for \(playlist.name)")
            }
        }
    }

    // MARK: - Smart Playlists

    private var smartPlaylistsSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HumSectionHeader(title: "Smart Playlists")

            if viewModel.smartPlaylists.isEmpty && viewModel.isLoading {
                ProgressView("Loading playlists…")
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
            } else if viewModel.smartPlaylists.isEmpty {
                Text("No smart playlists available yet.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, HumTheme.horizontalPadding)
            } else {
                VStack(spacing: 10) {
                    ForEach(viewModel.smartPlaylists) { smartPlaylist in
                        smartPlaylistRow(smartPlaylist)
                    }
                }
                .padding(.horizontal, HumTheme.horizontalPadding)
            }
        }
    }

    private func smartPlaylistRow(_ smartPlaylist: SmartPlaylist) -> some View {
        let isBusy = viewModel.activeQuickPlayId == "smart:\(smartPlaylist.id)"

        return HStack(spacing: 12) {
            Button {
                onNavigate(.smartPlaylist(smartPlaylist))
            } label: {
                HStack(spacing: 12) {
                    LinearGradient(
                        colors: PlaylistCoverPreset.violet.gradientColors,
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                    .overlay {
                        Image(systemName: "wand.and.stars")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.white)
                    }
                    .frame(width: 46, height: 46)
                    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .strokeBorder(.white.opacity(0.16), lineWidth: 0.75)
                    }

                    VStack(alignment: .leading, spacing: 2.5) {
                        Text(smartPlaylist.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        Text(smartPlaylistSubtitle(smartPlaylist))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 4)
                }
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            HStack(spacing: 6) {
                Button {
                    HumHaptics.lightTick()
                    Task { await viewModel.quickPlay(smartPlaylist: smartPlaylist, mode: .flowOrder(.smooth)) }
                } label: {
                    Image(systemName: "waveform.path")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.primary)
                        .frame(width: 36, height: 36)
                        .background(.ultraThinMaterial, in: Circle())
                        .overlay {
                            Circle().strokeBorder(.white.opacity(0.14), lineWidth: 0.75)
                        }
                }
                .buttonStyle(.plain)
                .frame(minWidth: 40, minHeight: 44)
                .disabled(offlineNotice != nil || isBusy)
                .accessibilityLabel("Play \(smartPlaylist.name) with Smart Flow")

                Button {
                    HumHaptics.lightTick()
                    Task { await viewModel.quickPlay(smartPlaylist: smartPlaylist, mode: .inOrder) }
                } label: {
                    Group {
                        if isBusy {
                            ProgressView()
                                .controlSize(.mini)
                        } else {
                            Image(systemName: "play.fill")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(.white)
                        }
                    }
                    .frame(width: 36, height: 36)
                    .background(Color.accentColor.opacity(0.9), in: Circle())
                }
                .buttonStyle(.plain)
                .frame(minWidth: 40, minHeight: 44)
                .disabled(offlineNotice != nil || isBusy)
                .accessibilityLabel("Play \(smartPlaylist.name)")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .humGlassCard(cornerRadius: HumTheme.cardRadius, shadowRadius: 6)
    }

    // MARK: - Helpers

    private func smartPlaylistSubtitle(_ smartPlaylist: SmartPlaylist) -> String {
        if let limit = smartPlaylist.limit {
            return "Dynamic · Up to \(limit) tracks"
        }
        return "Dynamic smart playlist"
    }

    private func createPlaylist() async {
        let trimmed = newPlaylistName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        actionError = nil
        do {
            _ = try await viewModel.createPlaylist(name: trimmed)
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func renamePlaylist(_ playlist: Playlist) async {
        let trimmed = renameText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        actionError = nil
        renamingPlaylist = nil
        do {
            _ = try await viewModel.renamePlaylist(id: playlist.id, newName: trimmed)
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func deletePlaylist(_ playlist: Playlist) async {
        actionError = nil
        do {
            try await viewModel.deletePlaylist(id: playlist.id)
        } catch {
            actionError = error.localizedDescription
        }
    }
}
