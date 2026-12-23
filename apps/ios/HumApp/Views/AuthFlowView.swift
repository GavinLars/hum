import HumKit
import SwiftUI

struct AuthFlowView: View {
    enum Mode: String, CaseIterable, Identifiable {
        case signIn = "Sign In"
        case createAccount = "Create Account"

        var id: String { rawValue }
    }

    enum ServerProbeState: Equatable {
        case idle
        case checking
        case reachable(version: String)
        case failed(String)
    }

    let controller: AppSessionController
    let sessionNotice: String?

    @State private var mode: Mode = .signIn
    @State private var serverURL: String = ""
    @State private var username: String = ""
    @State private var displayName: String = ""
    @State private var inviteCode: String = ""
    @State private var password: String = ""
    @State private var probeState: ServerProbeState = .idle
    @State private var didInitializeServerURL = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    headerSection

                    if let sessionNotice, !sessionNotice.isEmpty {
                        banner(
                            text: sessionNotice,
                            systemImage: "exclamationmark.circle.fill",
                            tint: .orange
                        )
                    }

                    if let errorMessage = controller.errorMessage, !errorMessage.isEmpty {
                        banner(
                            text: errorMessage,
                            systemImage: "xmark.octagon.fill",
                            tint: .red
                        )
                    }

                    serverSection

                    Picker("Authentication Mode", selection: $mode) {
                        ForEach(Mode.allCases) { item in
                            Text(item.rawValue).tag(item)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: mode) { _, _ in
                        controller.clearError()
                    }

                    credentialsSection

                    submitButton
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 28)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color(.systemGroupedBackground).ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                if !didInitializeServerURL {
                    serverURL = controller.defaultServerURL
                    didInitializeServerURL = true
                }
            }
        }
    }

    private var headerSection: some View {
        VStack(spacing: 10) {
            Image(systemName: "waveform.circle.fill")
                .font(.system(size: 60))
                .foregroundStyle(.tint)

            Text("hum")
                .font(.largeTitle.bold())

            Text("Sign in once to stream your library on iPhone and CarPlay.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(.top, 8)
    }

    private var serverSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Server Address", systemImage: "server.rack")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    Task { await runHealthCheck() }
                } label: {
                    HStack(spacing: 6) {
                        if case .checking = probeState {
                            ProgressView()
                                .controlSize(.mini)
                        } else {
                            Image(systemName: "network")
                        }
                        Text("Check")
                    }
                    .font(.footnote.weight(.medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(probeState == .checking || controller.isSubmitting)
            }

            TextField(ServerURLValidator.defaultTailscaleHint, text: $serverURL)
                .textContentType(.URL)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(.horizontal, 14)
                .frame(minHeight: 48)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
                .onChange(of: serverURL) { _, _ in
                    if probeState != .idle {
                        probeState = .idle
                    }
                }

            switch probeState {
            case .idle, .checking:
                EmptyView()
            case let .reachable(version):
                Label("Connected to hum server v\(version)", systemImage: "checkmark.circle.fill")
                    .font(.footnote)
                    .foregroundStyle(.green)
            case let .failed(message):
                Label(message, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.orange)
            }
        }
    }

    private var credentialsSection: some View {
        VStack(spacing: 14) {
            if mode == .createAccount {
                fieldRow(title: "Invite Code") {
                    TextField("Enter invite code", text: $inviteCode)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
            }

            fieldRow(title: "Username") {
                TextField("username", text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            }

            if mode == .createAccount {
                fieldRow(title: "Display Name") {
                    TextField("Your name", text: $displayName)
                        .textContentType(.name)
                        .autocorrectionDisabled()
                }
            }

            fieldRow(title: "Password") {
                SecureField(
                    mode == .createAccount ? "At least 8 characters" : "Password",
                    text: $password
                )
                .textContentType(mode == .createAccount ? .newPassword : .password)
                .submitLabel(.go)
                .onSubmit {
                    Task { await submit() }
                }
            }
        }
    }

    private var submitButton: some View {
        Button {
            Task { await submit() }
        } label: {
            HStack(spacing: 10) {
                if controller.isSubmitting {
                    ProgressView()
                        .tint(.white)
                }
                Text(mode == .signIn ? "Sign In" : "Create Account")
                    .font(.headline)
            }
            .frame(maxWidth: .infinity, minHeight: 50)
        }
        .buttonStyle(.borderedProminent)
        .disabled(!canSubmit || controller.isSubmitting)
        .padding(.top, 4)
    }

    private var canSubmit: Bool {
        let hasServer = !serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let hasUser = !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let hasPassword = !password.isEmpty
        switch mode {
        case .signIn:
            return hasServer && hasUser && hasPassword
        case .createAccount:
            let hasInvite = !inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let hasName = !displayName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            return hasServer && hasUser && hasPassword && hasInvite && hasName
        }
    }

    private func fieldRow<Content: View>(
        title: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
            content()
                .padding(.horizontal, 14)
                .frame(minHeight: 48)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private func banner(text: String, systemImage: String, tint: Color) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: systemImage)
                .foregroundStyle(tint)
                .padding(.top, 2)
            Text(text)
                .font(.footnote)
                .foregroundStyle(.primary)
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 12))
    }

    private func runHealthCheck() async {
        probeState = .checking
        do {
            let health = try await controller.checkServerHealth(serverURLRaw: serverURL)
            probeState = .reachable(version: health.version)
        } catch {
            probeState = .failed(error.localizedDescription)
        }
    }

    private func submit() async {
        switch mode {
        case .signIn:
            await controller.signIn(
                serverURLRaw: serverURL,
                username: username,
                password: password
            )
        case .createAccount:
            await controller.register(
                serverURLRaw: serverURL,
                inviteCode: inviteCode,
                username: username,
                displayName: displayName,
                password: password
            )
        }
    }
}
