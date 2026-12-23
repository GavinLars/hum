import HumKit
import SwiftUI

struct RootView: View {
    let controller: AppSessionController

    var body: some View {
        Group {
            switch controller.state {
            case .bootstrapping:
                BootstrappingView()
            case let .unauthenticated(notice):
                AuthFlowView(controller: controller, sessionNotice: notice)
            case let .authenticated(session, client):
                AuthenticatedShellView(
                    controller: controller,
                    session: session,
                    client: client,
                    offlineNotice: nil
                )
            case let .offlineCached(session, client, notice):
                AuthenticatedShellView(
                    controller: controller,
                    session: session,
                    client: client,
                    offlineNotice: notice
                )
            }
        }
        .animation(.easeInOut(duration: 0.2), value: stateAnimationKey)
    }

    private var stateAnimationKey: String {
        switch controller.state {
        case .bootstrapping:
            return "bootstrapping"
        case .unauthenticated:
            return "unauthenticated"
        case .authenticated:
            return "authenticated"
        case .offlineCached:
            return "offlineCached"
        }
    }
}

private struct BootstrappingView: View {
    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
            VStack(spacing: 16) {
                Image(systemName: "waveform.circle.fill")
                    .font(.system(size: 56))
                    .foregroundStyle(.tint)
                Text("hum")
                    .font(.title.bold())
                ProgressView()
                    .controlSize(.regular)
                Text("Connecting to your music library…")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(24)
        }
    }
}
