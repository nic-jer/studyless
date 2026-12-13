import CoreHaptics
import SwiftUI
import UIKit
import WebKit

struct WebView: UIViewRepresentable {
    static let initialURL = URL(string: "studyless://app/dashboard/app/index.html")!
    static let backgroundColor = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 9.0 / 255.0, green: 9.0 / 255.0, blue: 11.0 / 255.0, alpha: 1.0)
            : UIColor(red: 240.0 / 255.0, green: 240.0 / 255.0, blue: 242.0 / 255.0, alpha: 1.0)
    }

    @ObservedObject var coordinator: SyncCoordinator

    func makeCoordinator() -> Coordinator {
        Coordinator(syncCoordinator: coordinator)
    }

    func makeUIView(context: Context) -> WKWebView {
        #if DEBUG
        if CommandLine.arguments.contains("-StudylessDebugLog") {
            NSLog("[Studyless] makeUIView")
        }
        #endif
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.setURLSchemeHandler(context.coordinator.schemeHandler, forURLScheme: StudylessSchemeHandler.scheme)
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "studylessNative")
        config.userContentController.addUserScript(WKUserScript(
            source: "window.studylessSystemLanguage = '\(AppLanguage.systemDefault)';",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        #if DEBUG
        if CommandLine.arguments.contains("-StudylessDebugLog") {
            let logScript = WKUserScript(
                source: """
                window.addEventListener('error', (e) => console.error('WIN_ERR:', e.message, e.filename, e.lineno));
                window.addEventListener('unhandledrejection', (e) => console.error('REJ_ERR:', e.reason?.stack || e.reason));
                const origErr = console.error;
                console.error = (...a) => { window.webkit?.messageHandlers?.dbg?.postMessage(a.map(String).join(' ')); origErr.apply(console, a); };
                const origLog = console.log;
                console.log = (...a) => { window.webkit?.messageHandlers?.dbg?.postMessage('LOG: ' + a.map(String).join(' ')); origLog.apply(console, a); };
                """,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false
            )
            config.userContentController.addUserScript(logScript)
            config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "dbg")
        }
        #endif

        let webView = WKWebView(frame: .zero, configuration: config)
        #if DEBUG
        webView.isInspectable = true
        #endif
        webView.isOpaque = false
        webView.backgroundColor = Self.backgroundColor
        webView.scrollView.backgroundColor = Self.backgroundColor
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceVertical = false
        webView.scrollView.alwaysBounceHorizontal = false
        webView.scrollView.keyboardDismissMode = .interactive
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.allowsBackForwardNavigationGestures = false
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator

        context.coordinator.webView = webView
        Task { @MainActor in
            coordinator.webView = webView
        }
        webView.load(URLRequest(url: Self.initialURL))
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandlerWithReply {
        let schemeHandler = StudylessSchemeHandler()
        let syncCoordinator: SyncCoordinator
        weak var webView: WKWebView?
        private var downloadDestinations: [ObjectIdentifier: URL] = [:]
        private var keyboardObservers: [NSObjectProtocol] = []
        private var interfaceStyle: UIUserInterfaceStyle = .unspecified
        private let lightImpact = UIImpactFeedbackGenerator(style: .light)
        private let mediumImpact = UIImpactFeedbackGenerator(style: .medium)
        private let selectionFeedback = UISelectionFeedbackGenerator()
        private let notificationFeedback = UINotificationFeedbackGenerator()
        private var hapticEngine: CHHapticEngine?

        init(syncCoordinator: SyncCoordinator) {
            self.syncCoordinator = syncCoordinator
            super.init()
            let center = NotificationCenter.default
            keyboardObservers.append(
                center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] _ in
                    self?.setKeyboardOpen(true)
                }
            )
            keyboardObservers.append(
                center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
                    self?.setKeyboardOpen(false)
                }
            )
        }

        deinit {
            for observer in keyboardObservers {
                NotificationCenter.default.removeObserver(observer)
            }
        }

        private func setKeyboardOpen(_ open: Bool) {
            webView?.evaluateJavaScript(
                "document.body?.classList.toggle('kb-open', \(open ? "true" : "false"));",
                completionHandler: nil
            )
        }

        @MainActor
        private func applyInterfaceStyle(mode: String) {
            switch mode {
            case "light":
                interfaceStyle = .light
            case "dark":
                interfaceStyle = .dark
            default:
                interfaceStyle = .unspecified
            }
            applyCurrentInterfaceStyle()
        }

        @MainActor
        private func applyCurrentInterfaceStyle() {
            let window = webView?.window
                ?? UIApplication.shared.connectedScenes
                    .compactMap { $0 as? UIWindowScene }
                    .flatMap(\.windows)
                    .first(where: \.isKeyWindow)
            window?.overrideUserInterfaceStyle = interfaceStyle
        }

        @MainActor
        private func playHaptic(_ kind: String) {
            switch kind {
            case "light":
                lightImpact.impactOccurred()
            case "medium":
                mediumImpact.impactOccurred()
            case "selection":
                selectionFeedback.selectionChanged()
            case "success":
                notificationFeedback.notificationOccurred(.success)
            default:
                break
            }
        }

        /// The haptic half of the celebration when the day's due cards are done, timed to the web animation
        /// (views/celebrate.js): eight taps that speed up and grow while the ring draws, a heavy hit with a short
        /// rumble when the check pops at 0.52 s, sparkles that fade with the confetti, and a soft landing.
        @MainActor
        private func playCelebration() -> Bool {
            guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return false }
            do {
                if hapticEngine == nil {
                    let engine = try CHHapticEngine()
                    engine.isAutoShutdownEnabled = true
                    engine.resetHandler = { [weak engine] in try? engine?.start() }
                    hapticEngine = engine
                }
                guard let engine = hapticEngine else { return false }
                try engine.start()

                func tap(_ time: TimeInterval, _ intensity: Float, _ sharpness: Float) -> CHHapticEvent {
                    CHHapticEvent(
                        eventType: .hapticTransient,
                        parameters: [
                            CHHapticEventParameter(parameterID: .hapticIntensity, value: intensity),
                            CHHapticEventParameter(parameterID: .hapticSharpness, value: sharpness),
                        ],
                        relativeTime: time
                    )
                }
                var events: [CHHapticEvent] = []
                let build: [(TimeInterval, Float, Float)] = [
                    (0.00, 0.28, 0.30), (0.11, 0.36, 0.38), (0.20, 0.44, 0.46), (0.275, 0.53, 0.54),
                    (0.34, 0.62, 0.62), (0.395, 0.72, 0.70), (0.44, 0.82, 0.78), (0.48, 0.90, 0.86),
                ]
                events += build.map { tap($0.0, $0.1, $0.2) }
                events.append(tap(0.52, 1.0, 0.55))
                events.append(CHHapticEvent(
                    eventType: .hapticContinuous,
                    parameters: [
                        CHHapticEventParameter(parameterID: .hapticIntensity, value: 0.85),
                        CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.18),
                        CHHapticEventParameter(parameterID: .sustained, value: 0),
                        CHHapticEventParameter(parameterID: .decayTime, value: 0.36),
                    ],
                    relativeTime: 0.52,
                    duration: 0.4
                ))
                let sparkles: [(TimeInterval, Float)] = [(0.78, 0.55), (0.90, 0.46), (1.04, 0.38), (1.20, 0.30), (1.38, 0.24)]
                events += sparkles.map { tap($0.0, $0.1, 0.95) }
                events.append(tap(1.62, 0.7, 0.45))

                let player = try engine.makePlayer(with: CHHapticPattern(events: events, parameters: []))
                try player.start(atTime: CHHapticTimeImmediate)
                return true
            } catch {
                return false
            }
        }

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage,
            replyHandler: @escaping (Any?, String?) -> Void
        ) {
            if message.name == "studylessNative",
               let body = message.body as? [String: Any],
               let action = body["action"] as? String {
                Task { @MainActor in
                    switch action {
                    case "openSyncSettings":
                        syncCoordinator.openSyncSettings()
                        replyHandler(true, nil)
                    case "syncStatus":
                        syncCoordinator.updateFromWebStatus(body)
                        replyHandler(true, nil)
                    case "themeChanged":
                        applyInterfaceStyle(mode: (body["mode"] as? String) ?? "system")
                        replyHandler(true, nil)
                    case "language":
                        syncCoordinator.setLanguage((body["lang"] as? String) ?? "")
                        replyHandler(true, nil)
                    case "haptic":
                        playHaptic((body["kind"] as? String) ?? "")
                        replyHandler(true, nil)
                    case "hapticCelebrate":
                        // false: no Core Haptics here, the web app then plays the fallback taps itself.
                        replyHandler(playCelebration(), nil)
                    #if DEBUG
                    case "unpair":
                        await syncCoordinator.unpair()
                        replyHandler(true, nil)
                    #endif
                    default:
                        replyHandler(nil, nil)
                    }
                }
                return
            }
            #if DEBUG
            NSLog("[Studyless JS] %@", String(describing: message.body))
            #endif
            replyHandler(nil, nil)
        }

        // MARK: - WKNavigationDelegate

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            if navigationAction.shouldPerformDownload {
                decisionHandler(.download)
                return
            }
            if let url = navigationAction.request.url,
               let scheme = url.scheme?.lowercased(),
               scheme == "http" || scheme == "https" {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationResponse: WKNavigationResponse,
            decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
        ) {
            if !navigationResponse.canShowMIMEType {
                decisionHandler(.download)
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            Task { @MainActor in
                applyCurrentInterfaceStyle()
                syncCoordinator.webViewDidFinish(webView)
                #if DEBUG
                if CommandLine.arguments.contains("-StudylessDebugLog") {
                    NSLog("[Studyless] NAV_DID_FINISH: %@", webView.url?.absoluteString ?? "nil")
                }
                SelfTestRunner.runIfRequested(in: webView)
                #endif
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            #if DEBUG
            NSLog("[Studyless] NAV_DID_FAIL: %@", String(describing: error))
            #endif
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            #if DEBUG
            NSLog("[Studyless] NAV_DID_FAIL_PROVISIONAL: %@", String(describing: error))
            #endif
        }

        // MARK: - WKUIDelegate

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url,
               let scheme = url.scheme?.lowercased(),
               scheme == "http" || scheme == "https" {
                UIApplication.shared.open(url)
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            guard let presenter = topViewController() else {
                completionHandler()
                return
            }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
                completionHandler()
            })
            presenter.present(alert, animated: true)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            guard let presenter = topViewController() else {
                completionHandler(false)
                return
            }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Abbrechen", style: .cancel) { _ in
                completionHandler(false)
            })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
                completionHandler(true)
            })
            presenter.present(alert, animated: true)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptTextInputPanelWithPrompt prompt: String,
            defaultText: String?,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (String?) -> Void
        ) {
            guard let presenter = topViewController() else {
                completionHandler(nil)
                return
            }
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { field in
                field.text = defaultText
            }
            alert.addAction(UIAlertAction(title: "Abbrechen", style: .cancel) { _ in
                completionHandler(nil)
            })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
                completionHandler(alert.textFields?.first?.text)
            })
            presenter.present(alert, animated: true)
        }

        // MARK: - WKDownloadDelegate

        func download(
            _ download: WKDownload,
            decideDestinationUsing response: URLResponse,
            suggestedFilename: String,
            completionHandler: @escaping (URL?) -> Void
        ) {
            let safeName = (suggestedFilename as NSString).lastPathComponent
            let fileName = safeName.isEmpty ? "studyless-backup.json" : safeName
            let folder = FileManager.default.temporaryDirectory
                .appendingPathComponent("studyless-downloads", isDirectory: true)
                .appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let destination = folder.appendingPathComponent(fileName, isDirectory: false)
                downloadDestinations[ObjectIdentifier(download)] = destination
                completionHandler(destination)
            } catch {
                completionHandler(nil)
            }
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let destination = downloadDestinations.removeValue(forKey: ObjectIdentifier(download)) else {
                return
            }
            guard let presenter = topViewController() else {
                try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
                return
            }
            let activity = UIActivityViewController(activityItems: [destination], applicationActivities: nil)
            if let popover = activity.popoverPresentationController, let webView {
                popover.sourceView = webView
                popover.sourceRect = CGRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 1, height: 1)
                popover.permittedArrowDirections = []
            }
            activity.completionWithItemsHandler = { _, _, _, _ in
                try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
            }
            presenter.present(activity, animated: true)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            guard let destination = downloadDestinations.removeValue(forKey: ObjectIdentifier(download)) else {
                return
            }
            try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
        }

        // MARK: - Helpers

        private func topViewController() -> UIViewController? {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow)
                ?? webView?.window
                ?? scenes.flatMap(\.windows).first
            var controller = window?.rootViewController
            while let presented = controller?.presentedViewController {
                controller = presented
            }
            return controller
        }
    }
}
