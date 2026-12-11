import SwiftUI
import UIKit

struct ManualPairView: View {
    @ObservedObject var coordinator: SyncCoordinator
    var prefilledURL: String = ""
    var onPaired: () -> Void

    @State private var serverInput = ""
    @State private var tokenInput = ""
    @State private var showToken = false
    @State private var clipboardFeedback: String?
    @State private var isConnecting = false
    @State private var connectionError: ConnectionError?
    @State private var connectedDeviceId: String?
    @State private var connectedHost: String?
    @State private var didInitialize = false
    @FocusState private var focusedField: Field?

    private enum Field {
        case server
        case token
    }

    private var normalizedURL: URL? {
        ServerConfig.normalizeServerURL(serverInput)
    }

    private var trimmedToken: String {
        tokenInput.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canSubmit: Bool {
        normalizedURL != nil && PairingParser.isValidToken(trimmedToken)
    }

    private var addressInlineError: String? {
        let trimmed = serverInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, focusedField != .server else { return nil }
        return ServerConfig.addressValidationError(trimmed)
    }

    var body: some View {
        Form {
            Section {
                TextField("https://server.tailnet.ts.net:8443", text: $serverInput)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.system(.body, design: .monospaced))
                    .submitLabel(.next)
                    .focused($focusedField, equals: .server)
                    .disabled(isConnecting)
                    .onSubmit {
                        normalizeInputInPlace()
                        focusedField = .token
                    }

                HStack(spacing: 8) {
                    Group {
                        if showToken {
                            TextField("Gerätetoken", text: $tokenInput)
                        } else {
                            SecureField("Gerätetoken", text: $tokenInput)
                        }
                    }
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.system(.body, design: .monospaced))
                    .submitLabel(.go)
                    .focused($focusedField, equals: .token)
                    .disabled(isConnecting)
                    .onSubmit {
                        if canSubmit {
                            Task { await submit() }
                        }
                    }

                    Button {
                        showToken.toggle()
                    } label: {
                        Image(systemName: showToken ? "eye.slash" : "eye")
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(showToken
                                        ? String(localized: "Token verbergen", bundle: AppLanguage.bundle)
                                        : String(localized: "Token einblenden", bundle: AppLanguage.bundle))
                }

                if let addressInlineError {
                    Text(addressInlineError)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
            } header: {
                Text("Server & Zugang")
            } footer: {
                Text("Token auf dem Server erstellen: node cli.js provision iphone \"iPhone\"\nMit gesetztem SYNC_URL gibt der Befehl einen Link aus, den du hier einfügen kannst.")
            }

            Section {
                HStack {
                    Text("Aus Zwischenablage einfügen")
                    Spacer()
                    PasteButton(payloadType: String.self) { strings in
                        guard let text = strings.first else { return }
                        applyClipboardText(text)
                    }
                }
                if let clipboardFeedback {
                    Text(clipboardFeedback)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }

            if let connectionError {
                Section {
                    ConnectionBannerView(error: connectionError) {
                        Task { await submit() }
                    }
                }
            }

            if let connectedHost, let connectedDeviceId {
                Section {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.title3)
                            .foregroundStyle(Color.studylessAccent)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Verbunden mit \(connectedHost)")
                                .font(.subheadline.weight(.semibold))
                            Text("Geräte-ID: \(connectedDeviceId). Synchronisation läuft im Hintergrund.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }

            Section {
                Button {
                    Task { await submit() }
                } label: {
                    HStack(spacing: 8) {
                        Spacer()
                        if isConnecting {
                            ProgressView()
                            Text("Verbinde …")
                        } else {
                            Text("Verbinden")
                                .fontWeight(.semibold)
                        }
                        Spacer()
                    }
                }
                .disabled(!canSubmit || isConnecting || connectedHost != nil)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color("LaunchBackground"))
        .navigationTitle("Sync-Server verbinden")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: focusedField) { _, newFocus in
            if newFocus != .server {
                normalizeInputInPlace()
            }
        }
        .onAppear {
            guard !didInitialize else { return }
            didInitialize = true
            let initialServer = prefilledURL.isEmpty ? ServerConfig.defaultServerURLString() : prefilledURL
            if !initialServer.isEmpty {
                serverInput = initialServer
            }
        }
    }

    private func normalizeInputInPlace() {
        let trimmed = serverInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let normalized = ServerConfig.normalizeServerURL(trimmed) else { return }
        serverInput = normalized.absoluteString
    }

    private func applyClipboardText(_ text: String) {
        let parsed = PairingParser.parseClipboard(text)
        connectionError = nil

        switch (parsed.server, parsed.token) {
        case (let server?, let token?):
            serverInput = server
            tokenInput = token
            clipboardFeedback = String(localized: "Adresse und Token eingefügt", bundle: AppLanguage.bundle)
        case (let server?, nil):
            serverInput = server
            clipboardFeedback = String(localized: "Sync-Adresse eingefügt", bundle: AppLanguage.bundle)
        case (nil, let token?):
            tokenInput = token
            clipboardFeedback = String(localized: "Gerätetoken eingefügt", bundle: AppLanguage.bundle)
        case (nil, nil):
            clipboardFeedback = String(localized: "Keine Sync-Daten in der Zwischenablage", bundle: AppLanguage.bundle)
        }
    }

    private func submit() async {
        focusedField = nil
        normalizeInputInPlace()
        guard let targetURL = normalizedURL else {
            connectionError = .other(ServerConfig.addressValidationError(serverInput) ?? String(localized: "Bitte eine gültige HTTPS-Adresse eingeben.", bundle: AppLanguage.bundle))
            return
        }
        let token = trimmedToken
        guard PairingParser.isValidToken(token) else {
            connectionError = .invalidToken
            return
        }

        isConnecting = true
        connectionError = nil
        defer { isConnecting = false }

        do {
            let deviceId = try await coordinator.connect(serverURL: targetURL, token: token)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            connectedHost = ServerConfig.hostWithPort(for: targetURL)
            connectedDeviceId = deviceId
            try? await Task.sleep(for: .milliseconds(600))
            onPaired()
        } catch is CancellationError {
            return
        } catch let error as ConnectionError {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            connectionError = error
        } catch {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            connectionError = .other(error.localizedDescription)
        }
    }
}
