import HumKit
import SwiftUI

/// Sheet allowing the listener to add a `Track` to an existing manual `Playlist` or create a new one.
struct AddToPlaylistSheet: View {
    @Environment(\.dismiss) private var dismiss

    let track: Track
    let playlistsViewModel: PlaylistsViewModel
    let artworkCache: ArtworkCache
    let fetcher: ArtworkDataFetching?

    @State private var newPlaylistName = ""
    @State private var isCreating = false
    @State private var feedbackMessage: String?

    var body: some View {
        NavigationStack {
            List {
                Section("New Playlist") {
                    HStack(spacing: 10) {
                        TextField("Playlist name", text: $newPlaylistName)
                            .textInputAutocapitalization(.words)
                            .submitLabel(.done)
                            .onSubmit {
                                Task { await createAndAdd() }
                            }

                        Button {
                            Task { await createAndAdd() }
                        } label: {
                            Text("Create")
                                .font(.subheadline.weight(.semibold))
                                .frame(minHeight: 44)
                        }
                        .disabled(trimmedNewName.isEmpty || isCreating)
                    }
                }

                if let feedbackMessage {
                    Section {
                        Text(feedbackMessage)
                            .font(.footnote)
                            .foregroundStyle(.orange)
                    }
                }

                Section("Your Playlists") {
                    if playlistsViewModel.playlists.isEmpty {
                        Text("No manual playlists yet. Create one above.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(playlistsViewModel.playlists) { playlist in
                            Button {
                                Task { await addToExisting(playlist) }
                            } label: {
                                HStack(spacing: 12) {
                                    PlaylistCoverView(
                                        playlist: playlist,
                                        cache: artworkCache,
                                        fetcher: fetcher,
                                        size: 44,
                                        cornerRadius: 8
                                    )
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(playlist.name)
                                            .font(.body.weight(.medium))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                        Text(HumFormatting.trackCountLabel(playlist.trackCount))
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "plus.circle")
                                        .foregroundStyle(.tint)
                                }
                                .frame(minHeight: 48)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .navigationTitle("Add to Playlist")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                }
            }
            .task {
                if playlistsViewModel.playlists.isEmpty {
                    await playlistsViewModel.loadAll()
                }
            }
        }
    }

    private var trimmedNewName: String {
        newPlaylistName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func createAndAdd() async {
        guard !trimmedNewName.isEmpty else { return }
        isCreating = true
        feedbackMessage = nil
        defer { isCreating = false }

        do {
            _ = try await playlistsViewModel.createPlaylist(
                name: trimmedNewName,
                trackIds: [track.id]
            )
            dismiss()
        } catch {
            feedbackMessage = error.localizedDescription
        }
    }

    private func addToExisting(_ playlist: Playlist) async {
        feedbackMessage = nil
        do {
            _ = try await playlistsViewModel.addTracks(playlistId: playlist.id, trackIds: [track.id])
            dismiss()
        } catch {
            feedbackMessage = error.localizedDescription
        }
    }
}
