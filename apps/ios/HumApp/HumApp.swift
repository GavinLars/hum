import HumKit
import SwiftUI
import UIKit

/// Minimal `UIApplicationDelegate` forwarding iOS background `URLSession` wakeup events to
/// `OfflineBackgroundSessionBridge` so background `OfflineBundle` downloads finish cleanly even
/// when the app was suspended or relaunched by iOS.
@MainActor
final class HumAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        OfflineBackgroundSessionBridge.shared.registerCompletionHandler(
            completionHandler,
            forIdentifier: identifier
        )
    }
}

@main
@MainActor
struct HumApp: App {
    @UIApplicationDelegateAdaptor(HumAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    private let sessionController = AppSessionController.shared

    var body: some Scene {
        WindowGroup {
            RootView(controller: sessionController)
                .preferredColorScheme(.dark)
                .task {
                    await sessionController.bootstrap()
                }
                .onChange(of: scenePhase) { _, newPhase in
                    if newPhase == .active {
                        sessionController.handleSceneDidBecomeActive()
                    }
                }
        }
    }
}
