import SwiftUI

struct ContentView: View {
    @ObservedObject var coordinator: SyncCoordinator

    /// One sheet at a time: when the route changes, SwiftUI dismisses the current sheet before presenting the next.
    private enum Route: Identifiable {
        case welcome
        case confirmPairing(PairingPayload)
        case syncSettings

        var id: String {
            switch self {
            case .welcome: "welcome"
            case .confirmPairing(let payload): "pair-\(payload.id)"
            case .syncSettings: "sync"
            }
        }
    }

    private var route: Binding<Route?> {
        Binding(
            get: {
                if let payload = coordinator.pendingPairLink { return .confirmPairing(payload) }
                if coordinator.showSyncSettings { return .syncSettings }
                if coordinator.shouldShowWelcome { return .welcome }
                return nil
            },
            set: { newValue in
                guard newValue == nil else { return }
                coordinator.pendingPairLink = nil
                coordinator.showSyncSettings = false
            }
        )
    }

    var body: some View {
        ZStack {
            Color(uiColor: WebView.backgroundColor)
                .ignoresSafeArea()
            WebView(coordinator: coordinator)
                .ignoresSafeArea(.container)
        }
        .sheet(item: route) { route in
            Group {
                switch route {
                case .welcome:
                    WelcomeSheetView(coordinator: coordinator)
                case .confirmPairing(let payload):
                    ConfirmPairSheet(payload: payload, coordinator: coordinator)
                case .syncSettings:
                    SyncSettingsSheet(coordinator: coordinator)
                }
            }
            .environment(\.locale, Locale(identifier: coordinator.language))
        }
        .environment(\.locale, Locale(identifier: coordinator.language))
    }
}
