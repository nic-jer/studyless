import Foundation

/// The interface language. The web app keeps the user's choice (Einstellungen → Darstellung → Sprache) and reports it
/// through ios.js; the native screens follow it. Until the user picks one, the language chosen for this app in the iOS
/// settings, or else the device language, applies.
enum AppLanguage {
    static let supported = ["de", "en"]
    private static let key = "app_language"

    static var systemDefault: String {
        Bundle.main.preferredLocalizations.first(where: supported.contains) ?? "en"
    }

    static var current: String {
        get { UserDefaults.standard.string(forKey: key).flatMap { supported.contains($0) ? $0 : nil } ?? systemDefault }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    /// For String(localized:bundle:) outside SwiftUI views, which do not see the environment's locale.
    static var bundle: Bundle {
        Bundle.main.path(forResource: current, ofType: "lproj").flatMap(Bundle.init(path:)) ?? .main
    }
}
