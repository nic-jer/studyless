import Foundation
import WebKit

final class StudylessSchemeHandler: NSObject, WKURLSchemeHandler, URLSessionDataDelegate {
    static let scheme = "studyless"
    static let host = "app"

    private final class ProxyTaskState {
        let schemeTask: WKURLSchemeTask
        let originalURL: URL
        var dataTask: URLSessionDataTask?
        var responseSent = false

        init(schemeTask: WKURLSchemeTask, originalURL: URL) {
            self.schemeTask = schemeTask
            self.originalURL = originalURL
        }
    }

    private let wwwAppURL: URL?
    private lazy var urlSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 300
        return URLSession(configuration: config, delegate: self, delegateQueue: .main)
    }()

    private let lock = NSLock()
    private var activeTasks: [ObjectIdentifier: ProxyTaskState] = [:]
    private var taskIDsBySessionTask: [Int: ObjectIdentifier] = [:]

    override init() {
        self.wwwAppURL = Bundle.main.resourceURL?
            .appendingPathComponent("www/dashboard/app", isDirectory: true)
            .resolvingSymlinksInPath()
        super.init()
    }

    // MARK: - WKURLSchemeHandler

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        #if DEBUG
        if CommandLine.arguments.contains("-StudylessDebugLog") {
            NSLog("[Studyless] scheme start: %@", urlSchemeTask.request.url?.absoluteString ?? "nil")
        }
        #endif
        guard let url = urlSchemeTask.request.url,
              url.scheme?.lowercased() == Self.scheme,
              url.host?.lowercased() == Self.host else {
            respondJSON(to: urlSchemeTask, status: 404, data: Data(#"{"error":"not found"}"#.utf8))
            return
        }

        let path = url.path
        if path == "/dashboard/app" || path.hasPrefix("/dashboard/app/") {
            serveBundledAsset(url: url, for: urlSchemeTask)
            return
        }

        if path == "/dashboard/pair" || path.hasPrefix("/v1/") || path.hasPrefix("/dashboard/assistant/") {
            proxyRequest(url: url, for: urlSchemeTask)
            return
        }

        respondJSON(to: urlSchemeTask, url: url, status: 404, data: Data(#"{"error":"not found"}"#.utf8))
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let id = ObjectIdentifier(urlSchemeTask)
        let removed: ProxyTaskState?
        lock.lock()
        removed = activeTasks.removeValue(forKey: id)
        if let taskID = removed?.dataTask?.taskIdentifier {
            taskIDsBySessionTask.removeValue(forKey: taskID)
        }
        lock.unlock()
        removed?.dataTask?.cancel()
    }

    // MARK: - Bundled App Assets

    private func serveBundledAsset(url: URL, for schemeTask: WKURLSchemeTask) {
        let method = (schemeTask.request.httpMethod ?? "GET").uppercased()
        guard method == "GET" || method == "HEAD" else {
            respondJSON(to: schemeTask, url: url, status: 405, data: Data(#"{"error":"method not allowed"}"#.utf8))
            return
        }

        guard let baseDir = wwwAppURL else {
            respondJSON(to: schemeTask, url: url, status: 404, data: Data(#"{"error":"missing bundle"}"#.utf8))
            return
        }

        let prefix = "/dashboard/app/"
        var relativePath = url.path.hasPrefix(prefix) ? String(url.path.dropFirst(prefix.count)) : ""
        if relativePath.isEmpty {
            relativePath = "index.html"
        }

        guard !relativePath.contains("\\"),
              !url.pathComponents.contains("..") else {
            respondJSON(to: schemeTask, url: url, status: 404, data: Data(#"{"error":"not found"}"#.utf8))
            return
        }

        let fileURL = baseDir.appendingPathComponent(relativePath, isDirectory: false).resolvingSymlinksInPath()
        let basePrefix = baseDir.path.hasSuffix("/") ? baseDir.path : baseDir.path + "/"
        guard fileURL.path.hasPrefix(basePrefix) else {
            respondJSON(to: schemeTask, url: url, status: 404, data: Data(#"{"error":"not found"}"#.utf8))
            return
        }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir),
              !isDir.boolValue,
              let data = try? Data(contentsOf: fileURL) else {
            respondJSON(to: schemeTask, url: url, status: 404, data: Data(#"{"error":"not found"}"#.utf8))
            return
        }

        let mimeType = Self.mimeType(forPathExtension: fileURL.pathExtension)
        let headers = [
            "Content-Type": mimeType,
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-store"
        ]
        guard let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else {
            return
        }
        schemeTask.didReceive(response)
        if method != "HEAD" {
            schemeTask.didReceive(data)
        }
        schemeTask.didFinish()
    }

    private static func mimeType(forPathExtension ext: String) -> String {
        switch ext.lowercased() {
        case "js", "mjs":
            return "text/javascript; charset=utf-8"
        case "css":
            return "text/css; charset=utf-8"
        case "svg":
            return "image/svg+xml"
        case "png":
            return "image/png"
        case "woff2":
            return "font/woff2"
        case "json":
            return "application/json; charset=utf-8"
        case "html":
            return "text/html; charset=utf-8"
        default:
            return "application/octet-stream"
        }
    }

    // MARK: - Sync Server Proxy

    private func proxyRequest(url: URL, for schemeTask: WKURLSchemeTask) {
        guard let serverURL = ServerConfig.currentServerURL(),
              let targetURL = Self.targetURL(serverURL: serverURL, requestURL: url) else {
            respondJSON(to: schemeTask, url: url, status: 503, data: ServerConfig.noServerErrorData)
            return
        }

        let originalRequest = schemeTask.request
        var upstreamRequest = URLRequest(url: targetURL)
        upstreamRequest.httpMethod = originalRequest.httpMethod ?? "GET"
        upstreamRequest.cachePolicy = .reloadIgnoringLocalCacheData

        let forwardedHeaders: Set<String> = [
            "authorization",
            "x-studyless-device-id",
            "content-type"
        ]
        if let headers = originalRequest.allHTTPHeaderFields {
            for (key, value) in headers where forwardedHeaders.contains(key.lowercased()) {
                upstreamRequest.setValue(value, forHTTPHeaderField: key)
            }
        }

        if let body = Self.extractBody(from: originalRequest) {
            upstreamRequest.httpBody = body
        }

        let taskID = ObjectIdentifier(schemeTask)
        let state = ProxyTaskState(schemeTask: schemeTask, originalURL: url)
        let dataTask = urlSession.dataTask(with: upstreamRequest)
        state.dataTask = dataTask

        lock.lock()
        activeTasks[taskID] = state
        taskIDsBySessionTask[dataTask.taskIdentifier] = taskID
        lock.unlock()

        dataTask.resume()
    }

    private static func targetURL(serverURL: URL, requestURL: URL) -> URL? {
        guard var components = URLComponents(url: serverURL, resolvingAgainstBaseURL: false),
              let requestComponents = URLComponents(url: requestURL, resolvingAgainstBaseURL: false) else {
            return nil
        }
        let basePath = components.percentEncodedPath.hasSuffix("/")
            ? String(components.percentEncodedPath.dropLast())
            : components.percentEncodedPath
        components.percentEncodedPath = basePath + requestComponents.percentEncodedPath
        components.percentEncodedQuery = requestComponents.percentEncodedQuery
        return components.url
    }

    private static func extractBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody {
            return body
        }
        guard let stream = request.httpBodyStream else {
            return nil
        }
        stream.open()
        defer { stream.close() }

        let bufferSize = 65_536
        let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: bufferSize)
        defer { buffer.deallocate() }

        var data = Data()
        while true {
            let bytesRead = stream.read(buffer, maxLength: bufferSize)
            if bytesRead > 0 {
                data.append(buffer, count: bytesRead)
            } else {
                break
            }
        }
        return data
    }

    // MARK: - URLSessionDataDelegate

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let state = activeState(for: dataTask) else {
            completionHandler(.cancel)
            return
        }

        if let httpResponse = response as? HTTPURLResponse {
            var filteredHeaders: [String: String] = [:]
            let hopByHop: Set<String> = ["content-encoding", "transfer-encoding", "connection", "content-length"]
            for (rawKey, rawValue) in httpResponse.allHeaderFields {
                guard let key = rawKey as? String,
                      let value = rawValue as? String,
                      !hopByHop.contains(key.lowercased()) else {
                    continue
                }
                filteredHeaders[key] = value
            }
            if let mapped = HTTPURLResponse(
                url: state.originalURL,
                statusCode: httpResponse.statusCode,
                httpVersion: "HTTP/1.1",
                headerFields: filteredHeaders
            ) {
                state.responseSent = true
                state.schemeTask.didReceive(mapped)
            }
        } else {
            state.responseSent = true
            state.schemeTask.didReceive(response)
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let state = activeState(for: dataTask) else { return }
        state.schemeTask.didReceive(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let state = removeActiveState(for: task) else { return }

        if let error {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
                return
            }
            if !state.responseSent {
                let payload = try? JSONSerialization.data(withJSONObject: ["error": error.localizedDescription])
                respondJSON(
                    to: state.schemeTask,
                    url: state.originalURL,
                    status: 502,
                    data: payload ?? Data(#"{"error":"Sync-Server nicht erreichbar"}"#.utf8)
                )
            } else {
                state.schemeTask.didFailWithError(error)
            }
            return
        }

        state.schemeTask.didFinish()
    }

    private func activeState(for task: URLSessionTask) -> ProxyTaskState? {
        lock.lock()
        defer { lock.unlock() }
        guard let schemeID = taskIDsBySessionTask[task.taskIdentifier] else { return nil }
        return activeTasks[schemeID]
    }

    private func removeActiveState(for task: URLSessionTask) -> ProxyTaskState? {
        lock.lock()
        defer { lock.unlock() }
        guard let schemeID = taskIDsBySessionTask.removeValue(forKey: task.taskIdentifier) else {
            return nil
        }
        return activeTasks.removeValue(forKey: schemeID)
    }

    private func respondJSON(
        to schemeTask: WKURLSchemeTask,
        url: URL? = nil,
        status: Int,
        data: Data
    ) {
        let targetURL = url ?? schemeTask.request.url ?? URL(string: "studyless://app/")!
        let headers = [
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-store"
        ]
        guard let response = HTTPURLResponse(
            url: targetURL,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else {
            return
        }
        schemeTask.didReceive(response)
        schemeTask.didReceive(data)
        schemeTask.didFinish()
    }
}
