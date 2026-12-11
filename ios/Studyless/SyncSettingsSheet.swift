import SwiftUI
import UIKit

struct SyncSettingsSheet: View {
    @ObservedObject var coordinator: SyncCoordinator
    @Environment(\.dismiss) private var dismiss

    @State private var showUnpairConfirm = false

    private var isInvalidTokenError: Bool {
        coordinator.syncState == "error" && coordinator.syncStatusText.localizedCaseInsensitiveContains("token")
    }

    private var statusColor: Color {
        if !coordinator.isPaired {
            return .secondary
        }
        if isInvalidTokenError {
            return .red
        }
        if coordinator.syncState == "error" || coordinator.syncState == "warning" {
            return .orange
        }
        return .studylessAccent
    }

    private var statusTitle: String {
        if !coordinator.isPaired {
            return String(localized: "Nicht verbunden (nur lokal)", bundle: AppLanguage.bundle)
        }
        if isInvalidTokenError {
            return String(localized: "Gerätetoken ungültig", bundle: AppLanguage.bundle)
        }
        if coordinator.syncState == "error" {
            return String(localized: "Server momentan nicht erreichbar", bundle: AppLanguage.bundle)
        }
        return String(localized: "Verbunden", bundle: AppLanguage.bundle)
    }

    private var lastSyncFormatted: String {
        guard let date = coordinator.lastSyncAt else {
            return String(localized: "Noch kein Abgleich", bundle: AppLanguage.bundle)
        }
        let elapsed = Date().timeIntervalSince(date)
        if elapsed < 60 {
            return String(localized: "Gerade eben", bundle: AppLanguage.bundle)
        }
        if elapsed < 3600 {
            let mins = Int(elapsed / 60)
            return String(localized: "Vor \(mins) Min.", bundle: AppLanguage.bundle)
        }
        let formatter = DateFormatter()
        formatter.doesRelativeDateFormatting = true
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }

    private var isTailnetHost: Bool {
        guard let url = coordinator.serverURL else { return false }
        return ServerConfig.isTailnetURL(url)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Verbindung") {
                        HStack(spacing: 8) {
                            Circle()
                                .fill(statusColor)
                                .frame(width: 8, height: 8)
                            Text(statusTitle)
                        }
                    }

                    if let url = coordinator.serverURL {
                        LabeledContent("Server") {
                            Text(ServerConfig.hostWithPort(for: url))
                                .font(.system(.subheadline, design: .monospaced))
                                .textSelection(.enabled)
                        }
                    }

                    if !coordinator.deviceId.isEmpty {
                        LabeledContent("Geräte-ID") {
                            Text(coordinator.deviceId)
                                .font(.system(.subheadline, design: .monospaced))
                                .textSelection(.enabled)
                                .contextMenu {
                                    Button("Kopieren", systemImage: "doc.on.doc") {
                                        UIPasteboard.general.string = coordinator.deviceId
                                    }
                                }
                        }
                    }

                    if coordinator.isPaired {
                        LabeledContent("Letzter Abgleich", value: lastSyncFormatted)

                        Button {
                            Task { await coordinator.triggerSync() }
                        } label: {
                            HStack(spacing: 8) {
                                Label("Jetzt synchronisieren", systemImage: "arrow.triangle.2.circlepath")
                                Spacer()
                                if coordinator.isSyncing {
                                    ProgressView()
                                }
                            }
                        }
                        .disabled(coordinator.isSyncing)

                        if isTailnetHost && coordinator.syncState == "error" && !isInvalidTokenError {
                            Button {
                                PairingService.openTailscaleOrAppStore()
                            } label: {
                                Label(
                                    PairingService.isTailscaleAppInstalled
                                        ? String(localized: "Tailscale öffnen", bundle: AppLanguage.bundle)
                                        : String(localized: "Tailscale im App Store laden", bundle: AppLanguage.bundle),
                                    systemImage: "network"
                                )
                            }
                        }
                    }
                } header: {
                    Text("Status")
                } footer: {
                    if coordinator.syncState == "error" && !coordinator.syncStatusText.isEmpty {
                        Text(coordinator.syncStatusText)
                            .foregroundStyle(isInvalidTokenError ? .red : .orange)
                    } else if !coordinator.isPaired {
                        Text("Deine Karten sind lokal gespeichert. Verbinde einen Server, um mehrere Geräte abzugleichen.")
                    }
                }

                Section {
                    NavigationLink(coordinator.isPaired
                                   ? String(localized: "Verbindung ändern", bundle: AppLanguage.bundle)
                                   : String(localized: "Mit Sync-Server verbinden", bundle: AppLanguage.bundle)) {
                        ManualPairView(
                            coordinator: coordinator,
                            prefilledURL: coordinator.serverURL?.absoluteString ?? ""
                        ) {
                            dismiss()
                        }
                    }
                }

                if coordinator.isPaired || coordinator.serverURL != nil {
                    Section {
                        Button("Gerät trennen", role: .destructive) {
                            showUnpairConfirm = true
                        }
                    } footer: {
                        Text("Entfernt das gespeicherte Token von diesem Gerät. Alle lokalen Karten, Prüfungen und Termine bleiben erhalten.")
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color("LaunchBackground"))
            .navigationTitle("Synchronisation")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Fertig") {
                        dismiss()
                    }
                }
            }
            .confirmationDialog(
                "Dieses Gerät vom Sync-Server trennen?",
                isPresented: $showUnpairConfirm,
                titleVisibility: .visible
            ) {
                Button("Gerät trennen", role: .destructive) {
                    Task {
                        await coordinator.unpair()
                        dismiss()
                    }
                }
                Button("Abbrechen", role: .cancel) {}
            } message: {
                Text("Das Gerätetoken und der Sync-Stand werden entfernt. Deine lokalen Lerndaten auf diesem Gerät bleiben erhalten.")
            }
        }
        .tint(.studylessAccent)
    }
}
