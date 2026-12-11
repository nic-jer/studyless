import Foundation

enum ServerConfig {
    static let settingsKey = "server_url"
    static let onboardingCompletedKey = "studyless_onboarding_completed"
    static let launchOverrideKey = "StudylessServerURL"
    static let environmentOverrideKey = "STUDYLESS_SERVER_URL"
    static let defaultServerInfoKey = "StudylessDefaultServerURL"

    static let noServerErrorData = Data(
        #"{"error":"Kein Sync-Server eingestellt"}"#.utf8
    )

    static func hasLaunchOrEnvironmentOverride() -> Bool {
        launchOrEnvironmentOverride() != nil
    }

    static func defaultServerURLString() -> String {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: defaultServerInfoKey) as? String else {
            return ""
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let normalized = normalizeServerURL(trimmed) else {
            return ""
        }
        return normalized.absoluteString
    }

    static var hasCompletedOnboarding: Bool {
        get { UserDefaults.standard.bool(forKey: onboardingCompletedKey) }
        set { UserDefaults.standard.set(newValue, forKey: onboardingCompletedKey) }
    }

    static func currentServerURL() -> URL? {
        if let override = launchOrEnvironmentOverride() {
            return normalizeServerURL(override)
        }
        guard let configured = UserDefaults.standard.string(forKey: settingsKey) else {
            return nil
        }
        return normalizeServerURL(configured)
    }

    static func setServerURL(_ url: URL?) {
        if let url {
            UserDefaults.standard.set(url.absoluteString, forKey: settingsKey)
        } else {
            UserDefaults.standard.removeObject(forKey: settingsKey)
        }
    }

    static func normalizeServerURL(_ raw: String) -> URL? {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if !trimmed.contains("://") {
            trimmed = "https://\(trimmed)"
        }
        guard var components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              let host = components.host,
              !host.isEmpty else {
            return nil
        }

        let isLoopback = isLoopbackHost(host)
        #if DEBUG
        let schemeValid = scheme == "https" || (scheme == "http" && isLoopback)
        #else
        let schemeValid = scheme == "https"
        #endif
        guard schemeValid else { return nil }

        components.scheme = scheme
        components.user = nil
        components.password = nil
        components.query = nil
        components.fragment = nil

        var path = components.path
        let lowerPath = path.lowercased()
        if lowerPath == "/dashboard" || lowerPath.hasPrefix("/dashboard/") {
            path = ""
        } else {
            while path.hasSuffix("/") {
                path.removeLast()
            }
        }
        components.path = path
        return components.url
    }

    static func addressValidationError(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return String(localized: "Bitte eine Sync-Adresse eingeben.", bundle: AppLanguage.bundle)
        }
        if trimmed.lowercased().hasPrefix("http://") {
            let candidate = URL(string: trimmed)
            if let host = candidate?.host, isLoopbackHost(host) {
                #if DEBUG
                return normalizeServerURL(trimmed) == nil
                    ? String(localized: "Bitte eine gültige Sync-Adresse eingeben.", bundle: AppLanguage.bundle)
                    : nil
                #endif
            }
            return String(localized: "Die Sync-Adresse muss HTTPS verwenden.", bundle: AppLanguage.bundle)
        }
        return normalizeServerURL(trimmed) == nil
            ? String(localized: "Bitte eine gültige HTTPS-Adresse eingeben.", bundle: AppLanguage.bundle)
            : nil
    }

    static func hostWithPort(for url: URL) -> String {
        guard let host = url.host else { return url.absoluteString }
        if let port = url.port {
            return "\(host):\(port)"
        }
        return host
    }

    static func isTailnetURL(_ url: URL) -> Bool {
        url.host?.lowercased().hasSuffix(".ts.net") == true
    }

    static func isLoopbackHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        return lower == "localhost" || lower == "127.0.0.1" || lower == "::1" || lower == "[::1]"
    }

    // Test hook: launch arguments land in UserDefaults' argument domain.
    private static func launchOrEnvironmentOverride() -> String? {
        #if DEBUG
        UserDefaults.standard.string(forKey: launchOverrideKey)
            ?? ProcessInfo.processInfo.environment[environmentOverrideKey]
        #else
        nil
        #endif
    }
}
