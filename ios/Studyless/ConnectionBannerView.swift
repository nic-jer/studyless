import SwiftUI
import UIKit

extension Color {
    static let studylessAccent = Color(uiColor: UIColor { trait in
        if trait.userInterfaceStyle == .dark {
            return UIColor(red: 52.0 / 255.0, green: 211.0 / 255.0, blue: 153.0 / 255.0, alpha: 1.0)
        }
        return UIColor(red: 11.0 / 255.0, green: 122.0 / 255.0, blue: 82.0 / 255.0, alpha: 1.0)
    })
}

struct ConnectionBannerView: View {
    let error: ConnectionError
    var onRetry: (() -> Void)?

    private var symbolName: String {
        switch error {
        case .invalidToken:
            return "key.slash"
        case .tailscaleUnavailable, .offline:
            return "network.slash"
        case .tlsUntrusted:
            return "lock.trianglebadge.exclamationmark"
        case .serverUnreachable, .notASyncServer, .other:
            return "exclamationmark.triangle"
        }
    }

    private var accentColor: Color {
        switch error {
        case .invalidToken, .tlsUntrusted:
            return .red
        default:
            return .orange
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: symbolName)
                    .font(.title3)
                    .foregroundStyle(accentColor)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(error.title)
                        .font(.subheadline.weight(.semibold))
                    Text(error.body)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if case .tailscaleUnavailable = error {
                HStack(spacing: 10) {
                    Button {
                        PairingService.openTailscaleOrAppStore()
                    } label: {
                        Text(PairingService.isTailscaleAppInstalled
                             ? String(localized: "Tailscale öffnen", bundle: AppLanguage.bundle)
                             : String(localized: "Tailscale im App Store laden", bundle: AppLanguage.bundle))
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)

                    if let onRetry {
                        Button("Erneut versuchen", action: onRetry)
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                    }
                }
            } else if let onRetry {
                Button("Erneut versuchen", action: onRetry)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
            }
        }
        .padding(.vertical, 4)
    }
}
