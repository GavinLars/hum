import CarPlay
import Foundation
import HumKit
import UIKit

/// Manages `CPNowPlayingTemplate.shared` for CarPlay:
/// - Syncs Like / Dislike `CPNowPlayingImageButton`s with `Preference` & `OfflineMutationOutbox`.
/// - Shows the **Switch DJ Set** button strictly when `hum` DJ is active, immediately pivoting to
///   the next themed chapter on tap.
/// - Enables **Up Next** (`isUpNextButtonEnabled = true`) and pushes the live `PlaybackQueue` list
///   when tapped by the driver.
/// - Artwork (`512x512` square) and steering-wheel / head-unit Play, Pause, Next, Previous controls
///   are fed natively via `HumAudioEngine`'s `MPNowPlayingController` and `MPRemoteCommandCenterController`.
@MainActor
final class CarPlayNowPlayingManager: NSObject, CPNowPlayingTemplateObserver {
    private let sessionController: AppSessionController
    private let artworkLoader: CarPlayArtworkLoader
    private weak var interfaceController: CPInterfaceController?
    private weak var upNextTemplate: CPListTemplate?

    private var lastAppliedState: CarPlayNowPlayingState?
    private var isObserving = false

    private var audioEngine: HumAudioEngine {
        sessionController.audioEngine
    }

    init(
        sessionController: AppSessionController,
        artworkLoader: CarPlayArtworkLoader
    ) {
        self.sessionController = sessionController
        self.artworkLoader = artworkLoader
        super.init()
    }

    func attach(to interfaceController: CPInterfaceController) {
        self.interfaceController = interfaceController
        let template = CPNowPlayingTemplate.shared
        template.isAlbumArtistButtonEnabled = false
        if !isObserving {
            template.add(self)
            isObserving = true
        }
        lastAppliedState = nil
        syncNowPlayingTemplate(force: true)
    }

    func detach() {
        if isObserving {
            CPNowPlayingTemplate.shared.remove(self)
            isObserving = false
        }
        interfaceController = nil
        upNextTemplate = nil
        lastAppliedState = nil
    }

    func clearForSignedOut() {
        let template = CPNowPlayingTemplate.shared
        template.isUpNextButtonEnabled = false
        template.upNextTitle = "Up Next"
        template.updateNowPlayingButtons([])
        lastAppliedState = .idle
        upNextTemplate = nil
    }

    /// Recomputes and applies `CPNowPlayingTemplate.shared` buttons & Up Next state only when
    /// relevant playback/preference/DJ state actually changed.
    func syncNowPlayingTemplate(force: Bool = false) {
        guard sessionController.isSignedIn else {
            clearForSignedOut()
            return
        }

        let nextState = CarPlayTemplateBuilder.buildNowPlayingState(
            currentTrack: audioEngine.currentTrack,
            isDjActive: audioEngine.dj.isActive,
            isDjPivoting: audioEngine.dj.isPivoting,
            upNextCount: audioEngine.queue.metrics.upNextCount
        )

        if force || nextState != lastAppliedState {
            lastAppliedState = nextState
            let template = CPNowPlayingTemplate.shared
            template.isUpNextButtonEnabled = nextState.isUpNextButtonEnabled
            template.upNextTitle = nextState.upNextTitle
            template.isAlbumArtistButtonEnabled = false
            template.updateNowPlayingButtons(nextState.buttons.map { makeNowPlayingButton($0) })
        }

        refreshUpNextTemplateIfVisible()
    }

    /// Safely presents `CPNowPlayingTemplate.shared` without ever duplicating it in the CarPlay
    /// navigation stack or exceeding Apple's 5-template stack depth limit.
    func presentNowPlaying(animated: Bool = true) async {
        guard let interfaceController else {
            return
        }
        syncNowPlayingTemplate(force: false)
        let nowPlaying = CPNowPlayingTemplate.shared

        if interfaceController.topTemplate === nowPlaying {
            return
        }
        if interfaceController.templates.contains(where: { $0 === nowPlaying }) {
            _ = try? await interfaceController.pop(to: nowPlaying, animated: animated)
            return
        }

        // Keep Now Playing at depth <= 4 so tapping Up Next (depth 5) always has room.
        if interfaceController.templates.count >= CarPlayLimits.maximumTemplateDepth - 1 {
            _ = try? await interfaceController.popToRootTemplate(animated: false)
        }
        if !interfaceController.templates.contains(where: { $0 === nowPlaying }) {
            _ = try? await interfaceController.pushTemplate(nowPlaying, animated: animated)
        }
    }

    // MARK: - CPNowPlayingTemplateObserver

    nonisolated func nowPlayingTemplateUpNextButtonTapped(_: CPNowPlayingTemplate) {
        Task { @MainActor [weak self] in
            await self?.handleUpNextButtonTapped()
        }
    }

    // MARK: - Private Actions

    private func makeNowPlayingButton(_ kind: CarPlayNowPlayingButtonKind) -> CPNowPlayingButton {
        let image = artworkLoader.nowPlayingButtonImage(for: kind)
        let button = CPNowPlayingImageButton(image: image) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.handleButtonTap(kind)
            }
        }
        button.isSelected = kind.isSelected
        button.isEnabled = kind.isEnabled
        button.accessibilityLabel = kind.accessibilityLabel
        return button
    }

    private func handleButtonTap(_ kind: CarPlayNowPlayingButtonKind) async {
        guard let track = audioEngine.currentTrack else {
            return
        }

        switch kind {
        case .like:
            let target: Preference = track.preference == .liked ? .neutral : .liked
            _ = await sessionController.setTrackPreference(track: track, preference: target)
            syncNowPlayingTemplate(force: true)

        case .dislike:
            let target: Preference = track.preference == .disliked ? .neutral : .disliked
            _ = await sessionController.setTrackPreference(track: track, preference: target)
            syncNowPlayingTemplate(force: true)

        case .switchDjSet:
            guard audioEngine.dj.isActive, !audioEngine.dj.isPivoting else {
                return
            }
            syncNowPlayingTemplate(force: true)
            _ = try? await audioEngine.pivotDjSet()
            syncNowPlayingTemplate(force: true)
        }
    }

    private func handleUpNextButtonTapped() async {
        guard let interfaceController else {
            return
        }

        if let existing = upNextTemplate, interfaceController.topTemplate === existing {
            refreshUpNextTemplateIfVisible()
            return
        }

        let sections = buildUpNextCPSections()
        let template = CPListTemplate(title: "Up Next", sections: sections)
        upNextTemplate = template

        if interfaceController.templates.count >= CarPlayLimits.maximumTemplateDepth {
            _ = try? await interfaceController.popTemplate(animated: false)
        }
        _ = try? await interfaceController.pushTemplate(template, animated: true)
    }

    private func refreshUpNextTemplateIfVisible() {
        guard let interfaceController,
              let upNextTemplate,
              interfaceController.templates.contains(where: { $0 === upNextTemplate })
        else {
            return
        }
        upNextTemplate.updateSections(buildUpNextCPSections())
    }

    private func buildUpNextCPSections() -> [CPListSection] {
        let limits = CarPlayLimits(
            maximumItemCount: CPListTemplate.maximumItemCount,
            maximumSectionCount: CPListTemplate.maximumSectionCount
        )
        let built = CarPlayTemplateBuilder.buildUpNextSections(
            queueState: audioEngine.queue.state,
            tracksById: audioEngine.queue.tracksById,
            limits: limits
        )
        let allowNetwork = !sessionController.isOfflineSession
            && (sessionController.offlineSyncCoordinator?.isOnline ?? true)
        let fetcher = sessionController.activeClient
        let offlineResolver = sessionController.offlineStore

        return built.sections.map { sectionModel in
            let cpItems: [CPListItem] = sectionModel.items.map { itemModel in
                let placeholder = artworkLoader.placeholderImage(systemImageName: itemModel.systemImageName)
                let cpItem = CPListItem(
                    text: itemModel.title,
                    detailText: itemModel.subtitle,
                    image: placeholder,
                    accessoryImage: nil,
                    accessoryType: .none
                )
                cpItem.isExplicitContent = itemModel.isExplicit
                cpItem.isPlaying = itemModel.isPlaying
                artworkLoader.loadListItemArtwork(
                    hash: itemModel.artworkHash,
                    into: cpItem,
                    fetcher: fetcher,
                    offlineResolver: offlineResolver,
                    allowNetwork: allowNetwork
                )
                let action = itemModel.action
                cpItem.handler = { [weak self] _, completion in
                    let box = CarPlayCompletionBox(completion)
                    Task { @MainActor [weak self] in
                        defer { box.finish() }
                        guard let self else { return }
                        if case let .jumpToQueueIndex(index) = action {
                            self.audioEngine.jumpToQueueIndex(index)
                            self.interfaceController?.popTemplate(animated: true, completion: nil)
                        }
                    }
                }
                return cpItem
            }
            return CPListSection(items: cpItems, header: sectionModel.header, sectionIndexTitle: nil)
        }
    }
}
