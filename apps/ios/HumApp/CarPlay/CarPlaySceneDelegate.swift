import CarPlay
import UIKit

/// CarPlay `CPTemplateApplicationSceneDelegate` registered under
/// `CPTemplateApplicationSceneSessionRoleApplication` in `Info.plist`.
/// Shares the exact same `AppSessionController.shared` singleton graph (`HumAPIClient`,
/// `HumAudioEngine`, `OfflineStore`, `OfflineSyncCoordinator`, `ArtworkCache`, and Keychain
/// `AccountSession`) as the iPhone `UIWindowScene`.
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var coordinator: CarPlayCoordinator?

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        let coordinator = CarPlayCoordinator(sessionController: .shared)
        self.coordinator = coordinator
        coordinator.connect(
            interfaceController: interfaceController,
            traitCollection: templateApplicationScene.carTraitCollection
        )
    }

    func templateApplicationScene(
        _: CPTemplateApplicationScene,
        didDisconnectInterfaceController _: CPInterfaceController
    ) {
        coordinator?.disconnect()
        coordinator = nil
    }
}
