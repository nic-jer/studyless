import SwiftUI

struct WelcomeSheetView: View {
    @ObservedObject var coordinator: SyncCoordinator

    var body: some View {
        NavigationStack {
            VStack(spacing: 24) {
                Spacer()

                Image("AppIconMark")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 64, height: 64)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .accessibilityHidden(true)

                VStack(spacing: 8) {
                    Text("Studyless")
                        .font(.largeTitle.bold())
                    Text("Karten lernen und Prüfungen planen. Deine Daten bleiben auf Geräten, die dir gehören.")
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                VStack(alignment: .leading, spacing: 14) {
                    Label("Funktioniert komplett offline auf diesem Gerät", systemImage: "iphone")
                    Label("Optionaler Abgleich über deinen eigenen Sync-Server", systemImage: "arrow.triangle.2.circlepath")
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(.top, 8)

                Spacer()
            }
            .padding(.horizontal, 28)
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 12) {
                    NavigationLink {
                        ManualPairView(coordinator: coordinator) {}
                    } label: {
                        Text("Mit Sync-Server verbinden")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)

                    Button {
                        coordinator.completeOnboardingLocalOnly()
                    } label: {
                        Text("Ohne Server nutzen")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)

                    Text("Du kannst den Sync-Server jederzeit später in den Einstellungen verbinden.")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                        .multilineTextAlignment(.center)
                        .padding(.top, 4)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 16)
            }
            .background(Color("LaunchBackground").ignoresSafeArea())
        }
        .tint(.studylessAccent)
        .interactiveDismissDisabled()
    }
}
