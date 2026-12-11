import Foundation

struct PairingPayload: Equatable, Identifiable {
    let id = UUID()
    let serverURL: URL?
    let token: String?
    let rawServer: String?
    let validationError: String?

    var isValid: Bool {
        validationError == nil && serverURL != nil && token != nil
    }
}

struct ClipboardParseResult: Equatable {
    let server: String?
    let token: String?
}

enum PairingParser {
    private static let tokenRegex = try! NSRegularExpression(pattern: #"^[A-Za-z0-9._~-]{32,256}$"#)
    private static let pairLinkRegex = try! NSRegularExpression(pattern: #"studyless://pair[^\s<>"']+"#, options: [.caseInsensitive])
    private static let httpURLRegex = try! NSRegularExpression(pattern: #"https?://[^\s<>"']+"#, options: [.caseInsensitive])

    static func isValidToken(_ value: String) -> Bool {
        let range = NSRange(value.startIndex..<value.endIndex, in: value)
        return tokenRegex.firstMatch(in: value, range: range) != nil
    }

    static func parseDeepLink(_ url: URL) -> PairingPayload? {
        guard url.scheme?.lowercased() == "studyless",
              url.host?.lowercased() == "pair" else {
            return nil
        }

        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        var params: [String: String] = [:]
        for item in components?.queryItems ?? [] {
            if let value = item.value {
                params[item.name.lowercased()] = value
            }
        }
        if let fragment = components?.percentEncodedFragment, !fragment.isEmpty {
            for part in fragment.split(separator: "&") {
                let pair = part.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                guard pair.count == 2 else { continue }
                let key = String(pair[0]).removingPercentEncoding?.lowercased() ?? String(pair[0]).lowercased()
                let value = String(pair[1]).removingPercentEncoding ?? String(pair[1])
                params[key] = value
            }
        }

        let rawServer = params["server"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawToken = params["token"]?.trimmingCharacters(in: .whitespacesAndNewlines)

        guard let rawServer, !rawServer.isEmpty else {
            return PairingPayload(
                serverURL: nil,
                token: rawToken,
                rawServer: nil,
                validationError: String(localized: "Ungültiger Kopplungslink. Die Server-Adresse fehlt.", bundle: AppLanguage.bundle)
            )
        }

        guard let normalizedURL = ServerConfig.normalizeServerURL(rawServer) else {
            let reason = rawServer.lowercased().hasPrefix("http://")
                ? String(localized: "Ungültiger Kopplungslink. Die Server-Adresse muss HTTPS verwenden.", bundle: AppLanguage.bundle)
                : String(localized: "Ungültiger Kopplungslink. Die Server-Adresse ist ungültig.", bundle: AppLanguage.bundle)
            return PairingPayload(
                serverURL: nil,
                token: rawToken,
                rawServer: rawServer,
                validationError: reason
            )
        }

        guard let rawToken, isValidToken(rawToken) else {
            return PairingPayload(
                serverURL: normalizedURL,
                token: nil,
                rawServer: rawServer,
                validationError: String(localized: "Ungültiger Kopplungslink. Das Gerätetoken fehlt oder ist ungültig.", bundle: AppLanguage.bundle)
            )
        }

        return PairingPayload(
            serverURL: normalizedURL,
            token: rawToken,
            rawServer: rawServer,
            validationError: nil
        )
    }

    static func parseClipboard(_ raw: String) -> ClipboardParseResult {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            return ClipboardParseResult(server: nil, token: nil)
        }

        let fullRange = NSRange(text.startIndex..<text.endIndex, in: text)
        if let match = pairLinkRegex.firstMatch(in: text, range: fullRange),
           let range = Range(match.range, in: text),
           let url = URL(string: String(text[range])),
           let payload = parseDeepLink(url) {
            return ClipboardParseResult(
                server: payload.serverURL?.absoluteString ?? payload.rawServer,
                token: payload.token
            )
        }

        var foundServer: String?
        var textWithoutURLs = text
        if let match = httpURLRegex.firstMatch(in: text, range: fullRange),
           let range = Range(match.range, in: text) {
            let candidateURL = String(text[range]).trimmingCharacters(in: CharacterSet(charactersIn: ".,;)>\"'"))
            if let normalized = ServerConfig.normalizeServerURL(candidateURL) {
                foundServer = normalized.absoluteString
            }
            textWithoutURLs.removeSubrange(range)
        }

        var foundToken: String?
        let separators = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",;<>\"'()[]{}"))
        for piece in textWithoutURLs.components(separatedBy: separators) {
            let trimmed = piece.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            if isValidToken(trimmed) && !looksLikeHost(trimmed) {
                foundToken = trimmed
                break
            }
        }

        if foundServer == nil && foundToken == nil && !text.contains(where: \.isNewline) && !text.contains(" ") {
            if let normalized = ServerConfig.normalizeServerURL(text) {
                foundServer = normalized.absoluteString
            }
        }

        return ClipboardParseResult(server: foundServer, token: foundToken)
    }

    private static func looksLikeHost(_ candidate: String) -> Bool {
        let lower = candidate.lowercased()
        if lower.hasSuffix(".ts.net") || lower.hasSuffix(".local") || lower.contains("://") || lower.contains("/") {
            return true
        }
        return false
    }
}
