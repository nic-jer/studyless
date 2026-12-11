import Foundation
import WebKit

@MainActor
final class SyncCoordinator: ObservableObject {
    @Published var serverURL: URL?
    @Published var hasCompletedOnboarding: Bool
    @Published var pendingPairLink: PairingPayload?
    @Published var showSyncSettings = false
    @Published var syncState = "local"
    @Published var syncStatusText = ""
    @Published var isWebConfigured = false
    @Published var deviceId = ""
    @Published var lastSyncAt: Date?
    @Published var isSyncing = false
    @Published private(set) var language = AppLanguage.current

    weak var webView: WKWebView?

    init() {
        self.serverURL = ServerConfig.currentServerURL()
        self.hasCompletedOnboarding = ServerConfig.hasCompletedOnboarding
    }

    var shouldShowWelcome: Bool {
        !hasCompletedOnboarding && serverURL == nil && !ServerConfig.hasLaunchOrEnvironmentOverride()
    }

    var isPaired: Bool {
        serverURL != nil && isWebConfigured
    }

    func completeOnboardingLocalOnly() {
        ServerConfig.hasCompletedOnboarding = true
        hasCompletedOnboarding = true
    }

    func handleIncomingURL(_ url: URL) {
        guard let payload = PairingParser.parseDeepLink(url) else { return }
        showSyncSettings = false
        pendingPairLink = payload
    }

    func setLanguage(_ lang: String) {
        guard AppLanguage.supported.contains(lang), lang != language else { return }
        AppLanguage.current = lang
        language = lang
    }

    func openSyncSettings() {
        showSyncSettings = true
    }

    func onSceneActive() {
        // Web app's createSyncScheduler (src/renderer/lib/sync-controller.js:114-143) handles startup, 5-min interval, focus, post-session, and retry.
        guard serverURL != nil else { return }
        Task {
            await triggerSync()
        }
    }

    func webViewDidFinish(_ webView: WKWebView) {
        self.webView = webView
        let host = serverURL.map { ServerConfig.hostWithPort(for: $0) } ?? ""
        Task {
            try? await webView.callAsyncJavaScript(
                "window.__studylessIOS?.setServerHost?.(host);",
                arguments: ["host": host],
                in: nil,
                contentWorld: .page
            )
        }
    }

    func updateFromWebStatus(_ dict: [String: Any]) {
        if let state = dict["state"] as? String {
            syncState = state
            isSyncing = (state == "syncing")
        }
        if let text = dict["text"] as? String {
            syncStatusText = text
        }
        if let configured = dict["configured"] as? Bool {
            isWebConfigured = configured
        }
        if let id = dict["deviceId"] as? String, !id.isEmpty {
            deviceId = id
        }
        if let ts = dict["lastSyncAt"] as? Double, ts > 0 {
            lastSyncAt = Date(timeIntervalSince1970: ts / 1000.0)
        } else if let tsInt = dict["lastSyncAt"] as? Int, tsInt > 0 {
            lastSyncAt = Date(timeIntervalSince1970: Double(tsInt) / 1000.0)
        } else if isWebConfigured == false {
            lastSyncAt = nil
        }
    }

    func connect(serverURL candidateURL: URL, token: String) async throws -> String {
        let canonicalDeviceId = try await PairingService.preflight(serverURL: candidateURL, token: token)
        let previousServerURL = ServerConfig.currentServerURL()
        let serverChanged = previousServerURL?.absoluteString != candidateURL.absoluteString

        // Push what is still pending under the current identity before it changes.
        if isPaired, let webView {
            await pushPendingChanges(in: webView)
        }
        ServerConfig.setServerURL(candidateURL)

        do {
            let webView = try await waitForWebView()
            let host = ServerConfig.hostWithPort(for: candidateURL)
            let js = """
            for (let i = 0; i < 200; i++) {
              if (document.body?.dataset?.ready === '1' && window.api?.sync) break;
              await new Promise((r) => setTimeout(r, 50));
            }
            if (document.body?.dataset?.ready !== '1' || !window.api?.sync) {
              throw new Error('Die App wird noch geladen.');
            }
            const store = await import('./lib/store.js');
            await store.flush();
            const prevId = window.api.deviceId;
            await window.api.sync.configure({ url: location.origin, token });
            const nextId = window.api.deviceId;
            // Ops written while unpaired carry a local web-<uuid> ID (web-api.js, ios.js unpair) and were never
            // pushed, so this device adopts them. In memory and without an await, so no sync cycle can interleave.
            if (/^web-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(prevId) && nextId !== prevId) {
              let touched = false;
              for (const op of store.getData().ops || []) {
                if (op.deviceId !== prevId) continue;
                op.deviceId = nextId;
                if (op.hlc) op.hlc.deviceId = nextId;
                touched = true;
              }
              if (touched) {
                store.save();
                await store.flush();
              }
            }
            // A cycle that started during configure may still be running, possibly with the old server's cursor.
            await Promise.resolve(window.runStudylessSync?.()).catch(() => {});
            if (serverChanged) {
              localStorage.removeItem('studyless-web-v1-cursor');
            }
            window.__studylessIOS?.setServerHost?.(serverHost);
            const syncResult = await window.runStudylessSync?.();
            return {
              deviceId: nextId,
              syncState: syncResult?.state || '',
              syncMessage: syncResult?.message || ''
            };
            """

            let rawResult = try await webView.callAsyncJavaScript(
                js,
                arguments: [
                    "token": token,
                    "serverHost": host,
                    "serverChanged": serverChanged
                ],
                in: nil,
                contentWorld: .page
            )

            ServerConfig.hasCompletedOnboarding = true
            hasCompletedOnboarding = true
            serverURL = candidateURL
            isWebConfigured = true
            deviceId = canonicalDeviceId

            if let dict = rawResult as? [String: Any] {
                if let state = dict["syncState"] as? String, !state.isEmpty {
                    syncState = state
                }
                if let msg = dict["syncMessage"] as? String {
                    syncStatusText = msg
                }
                if syncState == "synced" || syncState == "warning" {
                    lastSyncAt = Date()
                }
            }
            return canonicalDeviceId
        } catch {
            ServerConfig.setServerURL(previousServerURL)
            throw error
        }
    }

    func triggerSync() async {
        guard let webView, serverURL != nil else { return }
        isSyncing = true
        defer { isSyncing = false }
        let js = """
        if (typeof window.runStudylessSync === 'function') {
          return await window.runStudylessSync();
        }
        return null;
        """
        if let res = try? await webView.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page) as? [String: Any] {
            if let state = res["state"] as? String {
                syncState = state
            }
            if let message = res["message"] as? String {
                syncStatusText = message
            }
            if syncState == "synced" || syncState == "warning" {
                lastSyncAt = Date()
            }
        }
    }

    func unpair() async {
        if let webView {
            await pushPendingChanges(in: webView)
            _ = try? await webView.callAsyncJavaScript(
                "await window.api?.sync?.unpair?.();",
                arguments: [:], in: nil, contentWorld: .page
            )
        }
        ServerConfig.setServerURL(nil)
        serverURL = nil
        isWebConfigured = false
        lastSyncAt = nil
        syncState = "local"
        syncStatusText = String(localized: "Lokal gespeichert", bundle: AppLanguage.bundle)
    }

    /// Best-effort sync with a short timeout, so changes under the current identity rarely stay behind.
    private func pushPendingChanges(in webView: WKWebView) async {
        let js = """
        await Promise.race([
          Promise.resolve(window.runStudylessSync?.()).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 2500))
        ]);
        """
        _ = try? await webView.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page)
    }

    private func waitForWebView() async throws -> WKWebView {
        for _ in 0..<150 {
            if let webView, webView.url != nil, !webView.isLoading { return webView }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw ConnectionError.other(String(localized: "Die App konnte nicht initialisiert werden.", bundle: AppLanguage.bundle))
    }
}
