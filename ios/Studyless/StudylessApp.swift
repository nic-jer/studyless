import SwiftUI

@main
struct StudylessApp: App {
    @StateObject private var coordinator = SyncCoordinator()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        #if DEBUG
        if CommandLine.arguments.contains("-StudylessDebugLog") {
            NSLog("[Studyless] App init")
        }
        #endif
    }

    var body: some Scene {
        WindowGroup {
            ContentView(coordinator: coordinator)
                .onOpenURL { url in
                    coordinator.handleIncomingURL(url)
                }
                #if DEBUG
                .onAppear {
                    SelfTestRunner.openURLIfRequested(coordinator: coordinator)
                }
                #endif
                .onChange(of: scenePhase) { _, newPhase in
                    if newPhase == .active {
                        coordinator.onSceneActive()
                    }
                }
        }
    }
}
