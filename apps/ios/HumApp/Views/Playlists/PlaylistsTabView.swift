import HumKit
import SwiftUI

/// Tab 3 — Playlists & Vibes:
/// - Manual `Playlist`s (create, rename, delete, add/remove tracks)
/// - `SmartPlaylist`s
/// - `Vibe`s (7 curated mood/scenario presets)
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

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 24) {
                if let error = actionError ?? viewModel.errorMessage {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 16)
                }

                // Curated Vibes
                if !viewModel.vibes.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Vibes")
                            .font(.title3.weight(.bold))
                            .padding(.horizontal, 16)

                        ScrollView(.horizontal, showsIndicators: false) {
                            LazyHStack(spacing: 12) {
                                ForEach(viewModel.vibes, id: \.vibe.id) { card in
                                    Button {
                                        onNavigate(.vibe(card.vibe))
                                    } label: {
                                        VStack(alignment: .leading, spacing: 6) {
                                            Image(systemName: card.vibe.icon.systemImageName)
                                                .font(.title3.weight(.semibold))
                                                .foregroundStyle(.white)
                                            Spacer(minLength: 4)
                                            Text(card.vibe.label)
                                                .font(.headline.weight(.bold))
                                                .foregroundStyle(.white)
                                                .lineLimit(1)
                                            Text(HumFormatting.trackCountLabel(card.trackCount))
                                                .font(.caption)
                                                .foregroundStyle(.white.opacity(0.84))
                                                .lineLimit(1)
                                        }
                                        .padding(14)
                                        .frame(width: 140, height: 108, alignment: .leading)
                                        .background(
                                            LinearGradient(
                                                colors: card.vibe.coverPreset.gradientColors,
                                                startPoint: .topLeading,
                                                endPoint: .bottomTrailing
                                            ),
                                            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                                        )
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .padding(.horizontal, 16)
                        }
                    }
                }

                // Manual Playlists
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("Your Playlists")
                            .font(.title3.weight(.bold))
                        Spacer()
                        Button {
                            newPlaylistName = ""
                            isPresentingCreateAlert = true
                        } label: {
                            Label("New", systemImage: "plus")
                                .font(.subheadline.weight(.semibold))
                                .frame(minHeight: 44)
                        }
                        .disabled(offlineNotice != nil)
                    }
                    .padding(.horizontal, 16)

                    if viewModel.playlists.isEmpty && !viewModel.isLoading {
                        VStack(spacing: 10) {
                            Text("Create your first playlist to organize tracks your way.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                            Button {
                                newPlaylistName = ""
                                isPresentingCreateAlert = true
                            } label: {
                                Label("New Playlist", systemImage: "plus")
                                    .frame(minHeight: 44)
                            }
                            .buttonStyle(.bordered)
                            .disabled(offlineNotice != nil)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(20)
                        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .padding(.horizontal, 16)
                    } else {
                        VStack(spacing: 0) {
                            ForEach(viewModel.playlists) { playlist in
                                HStack(spacing: 12) {
                                    Button {
                                        onNavigate(.playlist(playlist))
                                    } label: {
                                        HStack(spacing: 12) {
                                            PlaylistCoverView(
                                                playlist: playlist,
                                                cache: artworkCache,
                                                fetcher: fetcher,
                                                size: 54,
                                                cornerRadius: 10
                                            )
                                            VStack(alignment: .leading, spacing: 3) {
                                                Text(playlist.name)
                                                    .font(.body.weight(.semibold))
                                                    .foregroundStyle(.primary)
                                                    .lineLimit(1)
                                                Text(HumFormatting.trackCountLabel(playlist.trackCount))
                                                    .font(.caption)
                                                    .foregroundStyle(.secondary)
                                            }
                                            Spacer()
                                        }
                                        .frame(minHeight: 62)
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)

                                    Menu {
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
                                            .font(.body.weight(.semibold))
                                            .foregroundStyle(.secondary)
                                            .frame(width: 44, height: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .accessibilityLabel("Options for \(playlist.name)")
                                }
                                .padding(.horizontal, 16)
                                .padding(.vertical, 4)

                                if playlist.id != viewModel.playlists.last?.id {
                                    Divider().padding(.leading, 82)
                                }
                            }
                        }
                    }
                }

                // Smart Playlists
                VStack(alignment: .leading, spacing: 10) {
                    Text("Smart Playlists")
                        .font(.title3.weight(.bold))
                        .padding(.horizontal, 16)

                    if viewModel.smartPlaylists.isEmpty && viewModel.isLoading {
                        ProgressView("Loading playlists…")
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 32)
                    } else if viewModel.smartPlaylists.isEmpty {
                        Text("No smart playlists available yet.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 16)
                    } else {
                        VStack(spacing: 0) {
                            ForEach(viewModel.smartPlaylists) { smartPlaylist in
                                Button {
                                    onNavigate(.smartPlaylist(smartPlaylist))
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "wand.and.stars")
                                            .font(.title3)
                                            .foregroundStyle(.tint)
                                            .frame(width: 48, height: 48)
                                            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(smartPlaylist.name)
                                                .font(.body.weight(.semibold))
                                                .foregroundStyle(.primary)
                                                .lineLimit(1)
                                            Text(smartPlaylistSubtitle(smartPlaylist))
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 6)
                                    .frame(minHeight: 58)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)

                                if smartPlaylist.id != viewModel.smartPlaylists.last?.id {
                                    Divider().padding(.leading, 76)
                                }
                            }
                        }
                    }
                }
            }
            .padding(.vertical, 12)
        }
        .navigationTitle("Playlists")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    newPlaylistName = ""
                    isPresentingCreateAlert = true
                } label: {
                    Image(systemName: "plus")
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
