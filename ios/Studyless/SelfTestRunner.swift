#if DEBUG
import Foundation
import WebKit

@MainActor
enum SelfTestRunner {
    private static var didOpenURL = false
    private static var didSeed = false
    private static var didRunHooks = false

    private static let waitReadyJS = """
    for (let i = 0; i < 150; i++) {
      if (document.body?.dataset?.ready === '1' && window.api?.save) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (document.body?.dataset?.ready !== '1' || !window.api?.save) throw new Error('App did not become ready');
    """

    static func openURLIfRequested(coordinator: SyncCoordinator) {
        guard !didOpenURL, let raw = arg("-StudylessOpenURL"), let url = URL(string: raw) else { return }
        didOpenURL = true
        coordinator.handleIncomingURL(url)
    }

    static func runIfRequested(in webView: WKWebView) {
        if !didSeed, let seedPath = arg("-StudylessSeed") {
            didSeed = true
            Task { await seed(path: seedPath, in: webView) }
            return
        }
        let theme = arg("-StudylessTheme")
        let evalJS = arg("-StudylessEval")
        if !didRunHooks, theme != nil || evalJS != nil {
            didRunHooks = true
            Task { await applyThemeAndEval(theme: theme, evalJS: evalJS, in: webView) }
        }
    }

    private static func arg(_ flag: String) -> String? {
        let args = CommandLine.arguments
        guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else { return nil }
        return args[idx + 1]
    }

    private static func seed(path: String, in webView: WKWebView) async {
        do {
            let text = try String(contentsOfFile: path, encoding: .utf8)
            let js = """
            \(waitReadyJS)
            await window.api.save(JSON.parse(seedJson));
            if (!localStorage.getItem('studyless-web-v1-token')) localStorage.setItem('studyless-web-v1-token', 'debug-seed-token');
            """
            _ = try await webView.callAsyncJavaScript(js, arguments: ["seedJson": text], in: nil, contentWorld: .page)
            webView.reload()
        } catch {
            print("STUDYLESS_SEED_ERROR \(error)")
            fflush(stdout)
        }
    }

    private static func applyThemeAndEval(theme: String?, evalJS: String?, in webView: WKWebView) async {
        if theme == "light" || theme == "dark" {
            let js = """
            \(waitReadyJS)
            try { const s = await import('./lib/store.js'); if (s.getData?.()) s.updateSettings({ theme }); } catch {}
            document.documentElement.dataset.theme = theme;
            await new Promise((r) => setTimeout(r, 150));
            """
            _ = try? await webView.callAsyncJavaScript(js, arguments: ["theme": theme ?? ""], in: nil, contentWorld: .page)
        }
        guard let evalJS else { return }
        do {
            let json = try await evaluate(evalJS, in: webView)
            print("STUDYLESS_EVAL \(json)")
        } catch {
            let data = try? JSONSerialization.data(withJSONObject: ["error": String(describing: error)])
            let errJSON = data.flatMap { String(data: $0, encoding: .utf8) } ?? "{\"error\":\"eval failed\"}"
            print("STUDYLESS_EVAL \(errJSON)")
        }
        fflush(stdout)
    }

    private static func evaluate(_ js: String, in webView: WKWebView) async throws -> String {
        let run = { (expr: String) async throws -> String in
            let body = "\(waitReadyJS)\nconst __r = await (\(expr));\nreturn JSON.stringify(__r === undefined ? null : __r);"
            return (try await webView.callAsyncJavaScript(body, arguments: [:], in: nil, contentWorld: .page) as? String) ?? "null"
        }
        do {
            return try await run(js)
        } catch let error as NSError
            where error.domain == WKError.errorDomain && error.code == WKError.javaScriptExceptionOccurred.rawValue {
            let msg = (error.userInfo["WKJavaScriptExceptionMessage"] as? String) ?? ""
            guard msg.localizedCaseInsensitiveContains("syntax") || msg.localizedCaseInsensitiveContains("unexpected") else {
                throw error
            }
            return try await run("(async () => {\n\(js)\n})()")
        }
    }
}
#endif
