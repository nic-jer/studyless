import SwiftUI
import UIKit

struct ConfirmPairSheet: View {
    let payload: PairingPayload
    @ObservedObject var coordinator: SyncCoordinator
    @Environment(\.dismiss) private var dismiss

    @State private var isConnecting = false
    @State private var connectionError: ConnectionError?
    @State private var connectedDeviceId: String?

    private var connectionLabel: String {
        guard let url = payload.serverURL else { return "—" }
        if url.scheme?.lowercased() == "http" {
            return String(localized: "HTTP (Lokal)", bundle: AppLanguage.bundle)
        }
        return ServerConfig.isTailnetURL(url)
            ? String(localized: "HTTPS (Tailscale)", bundle: AppLanguage.bundle)
            : "HTTPS"
    }

    private var maskedToken: String {
        guard let token = payload.token, token.count >= 4 else { return "—" }
        return "••••••••" + String(token.suffix(4))
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Image(systemName: "server.rack")
                    .font(.system(size: 34))
                    .foregroundStyle(Color.studylessAccent)
                    .padding(.top, 8)
                    .accessibilityHidden(true)

                VStack(spacing: 8) {
                    Text("Mit diesem Server verbinden?")
                        .font(.title2.bold())
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Prüfe die Adresse. Studyless gleicht deine Karten, Prüfungen und Termine mit diesem Server ab.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }

                VStack(alignment: .leading, spacing: 10) {
                    LabeledContent("Server") {
                        Text(payload.serverURL.map { ServerConfig.hostWithPort(for: $0) } ?? (payload.rawServer ?? "—"))
                            .font(.system(.body, design: .monospaced).weight(.semibold))
                            .textSelection(.enabled)
                    }
                    Divider()
                    LabeledContent("Verbindung", value: connectionLabel)
                    Divider()
                    LabeledContent("Token") {
                        Text(maskedToken)
                            .font(.system(.subheadline, design: .monospaced))
                    }
                }
                .padding(14)
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                if let existing = coordinator.serverURL {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                        Text("Dieser Schritt ersetzt die bisherige Verbindung zu \(ServerConfig.hostWithPort(for: existing)).")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                if let validationError = payload.validationError {
                    ConnectionBannerView(error: .other(validationError))
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else if let connectionError {
                    ConnectionBannerView(error: connectionError) {
                        Task { await connect() }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }

                if let connectedDeviceId, let serverURL = payload.serverURL {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.title3)
                            .foregroundStyle(Color.studylessAccent)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Verbunden mit \(ServerConfig.hostWithPort(for: serverURL))")
                                .font(.subheadline.weight(.semibold))
                            Text("Geräte-ID: \(connectedDeviceId). Synchronisation läuft im Hintergrund.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }

                Spacer()

                VStack(spacing: 10) {
                    Button {
                        Task { await connect() }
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
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(!payload.isValid || isConnecting || connectedDeviceId != nil)

                    Button(role: .cancel) {
                        dismiss()
                    } label: {
                        Text("Abbrechen")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .disabled(isConnecting)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 16)
            .background(Color("LaunchBackground"))
        }
        .tint(.studylessAccent)
        .presentationDetents([.fraction(0.75), .large])
        .task {
            #if DEBUG
            if CommandLine.arguments.contains("-StudylessAutoConfirm"),
               !isConnecting, connectedDeviceId == nil {
                if payload.isValid {
                    try? await Task.sleep(for: .milliseconds(300))
                    await connect()
                } else if let validationError = payload.validationError {
                    print("STUDYLESS_CONNECT_ERROR validation(\(validationError))")
                    fflush(stdout)
                }
            }
            #endif
        }
    }

    private func connect() async {
        guard let serverURL = payload.serverURL, let token = payload.token else { return }
        isConnecting = true
        connectionError = nil
        defer { isConnecting = false }

        do {
            let deviceId = try await coordinator.connect(serverURL: serverURL, token: token)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            connectedDeviceId = deviceId
            #if DEBUG
            print("STUDYLESS_CONNECT_OK \(deviceId)")
            fflush(stdout)
            #endif
            try? await Task.sleep(for: .milliseconds(600))
            dismiss()
        } catch is CancellationError {
            return
        } catch let error as ConnectionError {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            connectionError = error
            #if DEBUG
            print("STUDYLESS_CONNECT_ERROR \(error)")
            fflush(stdout)
            #endif
        } catch {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            connectionError = .other(error.localizedDescription)
            #if DEBUG
            let jsMsg = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
            let detail = jsMsg ?? error.localizedDescription
            print("STUDYLESS_CONNECT_ERROR other(\(detail))")
            fflush(stdout)
            #endif
        }
    }
}
