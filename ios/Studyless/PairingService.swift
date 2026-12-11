import Foundation
import UIKit

enum ConnectionError: LocalizedError, Equatable {
    case invalidToken
    case tailscaleUnavailable(host: String)
    case serverUnreachable(host: String)
    case tlsUntrusted(host: String)
    case notASyncServer
    case offline
    case other(String)

    var title: String {
        switch self {
        case .invalidToken:
            return String(localized: "Gerätetoken ungültig oder widerrufen", bundle: AppLanguage.bundle)
        case .tailscaleUnavailable:
            return String(localized: "Tailscale scheint nicht verbunden zu sein", bundle: AppLanguage.bundle)
        case .serverUnreachable:
            return String(localized: "Sync-Server nicht erreichbar", bundle: AppLanguage.bundle)
        case .tlsUntrusted:
            return String(localized: "Sichere HTTPS-Verbindung fehlgeschlagen", bundle: AppLanguage.bundle)
        case .notASyncServer:
            return String(localized: "Kein Studyless-Sync-Server unter dieser Adresse", bundle: AppLanguage.bundle)
        case .offline:
            return String(localized: "Keine Internetverbindung", bundle: AppLanguage.bundle)
        case .other:
            return String(localized: "Verbindung fehlgeschlagen", bundle: AppLanguage.bundle)
        }
    }

    var body: String {
        switch self {
        case .invalidToken:
            return String(localized: "Der Server hat das Token abgelehnt. Prüfe die Eingabe oder erstelle auf dem Server mit «cli.js provision» (bzw. «rotate») ein neues Token.", bundle: AppLanguage.bundle)
        case .tailscaleUnavailable(let host):
            return String(localized: "\(host) liegt in deinem Tailnet und ist nur erreichbar, wenn Tailscale auf diesem Gerät aktiv ist.", bundle: AppLanguage.bundle)
        case .serverUnreachable(let host):
            return String(localized: "Keine Antwort unter \(host). Prüfe die Adresse, den Port und ob der Sync-Dienst läuft.", bundle: AppLanguage.bundle)
        case .tlsUntrusted(let host):
            return String(localized: "Das Zertifikat von \(host) ist ungültig. Nutze «tailscale serve --https=8443» oder ein gültiges TLS-Zertifikat.", bundle: AppLanguage.bundle)
        case .notASyncServer:
            return String(localized: "Der Server antwortet, stellt aber keinen Sync-Dienst bereit. Gib nur die Basisadresse ohne /dashboard an.", bundle: AppLanguage.bundle)
        case .offline:
            return String(localized: "Stelle eine Verbindung über WLAN oder Mobilfunk her, um die Kopplung abzuschliessen.", bundle: AppLanguage.bundle)
        case .other(let message):
            return message
        }
    }

    var errorDescription: String? { title }
}

enum PairingService {
    private static let tailscaleAppURL = URL(string: "tailscale://")!
    private static let tailscaleAppStoreURL = URL(string: "https://apps.apple.com/app/id1470499037")!
    private static let deviceIDRegex = try! NSRegularExpression(pattern: #"^[\w:-]{1,180}$"#)

    private static func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        return URLSession(configuration: config)
    }

    @MainActor
    static var isTailscaleAppInstalled: Bool {
        UIApplication.shared.canOpenURL(tailscaleAppURL)
    }

    @MainActor
    static func openTailscaleOrAppStore() {
        let target = isTailscaleAppInstalled ? tailscaleAppURL : tailscaleAppStoreURL
        UIApplication.shared.open(target)
    }

    static func preflight(serverURL: URL, token: String) async throws -> String {
        let session = makeSession()
        defer { session.invalidateAndCancel() }

        let host = ServerConfig.hostWithPort(for: serverURL)

        let pairURL = serverURL.appendingPathComponent("dashboard/pair")
        var pairRequest = URLRequest(url: pairURL)
        pairRequest.httpMethod = "POST"
        pairRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        pairRequest.httpBody = try JSONSerialization.data(withJSONObject: ["token": token])

        let pairData: Data
        let pairResponse: URLResponse
        do {
            (pairData, pairResponse) = try await session.data(for: pairRequest)
        } catch {
            throw mapTransportError(error, serverURL: serverURL, host: host)
        }

        guard let httpPair = pairResponse as? HTTPURLResponse else {
            throw ConnectionError.serverUnreachable(host: host)
        }

        switch httpPair.statusCode {
        case 200:
            break
        case 401:
            throw ConnectionError.invalidToken
        case 404:
            throw ConnectionError.notASyncServer
        case 502, 503, 504:
            throw ConnectionError.serverUnreachable(host: host)
        default:
            throw ConnectionError.other(String(localized: "Unerwartete Antwort vom Server (HTTP \(httpPair.statusCode)).", bundle: AppLanguage.bundle))
        }

        guard let pairJSON = try? JSONSerialization.jsonObject(with: pairData) as? [String: Any],
              let deviceId = pairJSON["deviceId"] as? String,
              isValidDeviceID(deviceId) else {
            throw ConnectionError.notASyncServer
        }

        let healthURL = serverURL.appendingPathComponent("v1/health")
        var healthRequest = URLRequest(url: healthURL)
        healthRequest.httpMethod = "GET"
        healthRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        healthRequest.setValue(deviceId, forHTTPHeaderField: "X-Studyless-Device-Id")

        let healthData: Data
        let healthResponse: URLResponse
        do {
            (healthData, healthResponse) = try await session.data(for: healthRequest)
        } catch {
            throw mapTransportError(error, serverURL: serverURL, host: host)
        }

        guard let httpHealth = healthResponse as? HTTPURLResponse else {
            throw ConnectionError.serverUnreachable(host: host)
        }

        if httpHealth.statusCode == 401 {
            throw ConnectionError.invalidToken
        }
        guard httpHealth.statusCode == 200,
              let healthJSON = try? JSONSerialization.jsonObject(with: healthData) as? [String: Any],
              (healthJSON["ok"] as? Bool) == true else {
            throw ConnectionError.notASyncServer
        }

        return deviceId
    }

    private static func isValidDeviceID(_ value: String) -> Bool {
        let range = NSRange(value.startIndex..<value.endIndex, in: value)
        return deviceIDRegex.firstMatch(in: value, range: range) != nil
    }

    private static func mapTransportError(_ error: Error, serverURL: URL, host: String) -> Error {
        if error is CancellationError {
            return error
        }
        let urlError = error as? URLError ?? URLError(_nsError: error as NSError)
        switch urlError.code {
        case .cancelled:
            return CancellationError()
        case .notConnectedToInternet:
            return ConnectionError.offline
        case .serverCertificateUntrusted,
             .secureConnectionFailed,
             .serverCertificateHasBadDate,
             .serverCertificateHasUnknownRoot,
             .serverCertificateNotYetValid:
            return ConnectionError.tlsUntrusted(host: host)
        case .cannotFindHost,
             .dnsLookupFailed,
             .cannotConnectToHost,
             .timedOut,
             .networkConnectionLost:
            if ServerConfig.isTailnetURL(serverURL) {
                return ConnectionError.tailscaleUnavailable(host: host)
            }
            return ConnectionError.serverUnreachable(host: host)
        default:
            return ServerConfig.isTailnetURL(serverURL)
                ? ConnectionError.tailscaleUnavailable(host: host)
                : ConnectionError.serverUnreachable(host: host)
        }
    }
}
