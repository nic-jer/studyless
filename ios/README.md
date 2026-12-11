# Studyless for iPhone and iPad

A native shell around the Studyless web app (`web/` and `src/renderer/`). The app runs offline from its own bundle and keeps its data on the device. It can sync through your own Studyless sync server (see [docs/SELF-HOSTING.md](../docs/SELF-HOSTING.md)). You build it with Xcode and install it on your own iPhone or iPad. It is not in the App Store.

## Install on your iPhone or iPad

You need:
- a Mac with Xcode;
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`) and Node.js;
- an Apple ID signed in under Xcode → Settings → Accounts. A free account works, but then the app has to be reinstalled every 7 days. A paid developer account makes that a year.

On the device:
1. Connect it to the Mac once by cable and tap **Trust**.
2. Turn on Settings → Privacy & Security → **Developer Mode**.

1. **Create `ios/Local.xcconfig`.** It is ignored by git and holds your own signing values:

   ```sh
   cat > ios/Local.xcconfig <<'CONF'
   PRODUCT_BUNDLE_IDENTIFIER = com.yourname.studyless
   DEVELOPMENT_TEAM = ABCDE12345
   CONF
   ```

   - The bundle identifier can be anything that is unique to you.
   - `DEVELOPMENT_TEAM` is your 10-character team ID. It is the `OU` field of your signing certificate:

     ```sh
     security find-certificate -c "Apple Development" -p | openssl x509 -noout -subject
     ```

   - Optionally, add `STUDYLESS_DEFAULT_SERVER_URL = https:/$()/your-server.your-tailnet.ts.net:8443`. It prefills the server address in the pairing form. The `$()` stops xcconfig from reading `//` as a comment.

2. **Build and install.** Either in Xcode:

   ```sh
   cd ios && xcodegen generate && open Studyless.xcodeproj
   ```

   Select your device and press Run.

   Or from the command line:

   ```sh
   cd ios && xcodegen generate
   xcodebuild -project Studyless.xcodeproj -scheme Studyless -configuration Release \
     -destination 'generic/platform=iOS' -derivedDataPath build -allowProvisioningUpdates build
   xcrun devicectl list devices                     # the device's identifier
   xcrun devicectl device install app --device <identifier> build/Build/Products/Release-iphoneos/Studyless.app
   xcrun devicectl device process launch --device <identifier> com.yourname.studyless
   ```

   Every build first runs `node build-www.mjs`, which copies the web app into the bundle.

   With a free account, the first launch is blocked until you trust the developer under Settings → General → VPN & Device Management.

## Pairing with a sync server

The app starts in the phone's language (German or English) until you pick one under Einstellungen → Darstellung → Sprache; the native screens follow that choice.

On first launch the app offers **Mit Sync-Server verbinden** or **Ohne Server nutzen**. You can connect later in Einstellungen → Synchronisation. Cards you create before pairing are uploaded when you pair.

On the server, provision a token for the device. Set `SYNC_URL` to the address the phone reaches the server at:

```sh
SYNC_URL=https://<machine>.<tailnet>.ts.net:8443 node server/cli.js provision iphone "iPhone"
```

With `SYNC_URL` set, the command also prints a link, `iOS: studyless://pair?server=…#token=…`, and a QR code if `qrencode` is installed. To pair, do one of these:
- open the link on the phone, for example by scanning the QR code with the camera;
- paste the link in the app;
- type the address and the token in the app.

The app checks the token with the server before it saves anything. If the address ends in `.ts.net` and cannot be reached, it suggests turning on Tailscale.

The app syncs:
- on launch;
- when it comes back to the foreground;
- every 5 minutes;
- after a study session;
- whenever you tap **Jetzt synchronisieren**.

While the device is offline, changes stay local and are uploaded with the next sync.

## How it works

- `build-www.mjs` copies the web app into `Studyless/www/dashboard/app/` (generated, not in git). It adds two files that change nothing in `src/` or `web/`:
  - `web/ios.css` adapts the layout to phone and tablet screens;
  - `web/ios.js` connects the web app to the native pairing and sync screens, the theme and haptics.
- `StudylessSchemeHandler.swift` serves the bundle as `studyless://app/…`. It forwards `/v1/…`, `/dashboard/pair` and `/dashboard/assistant/…` to the sync server, so the web app's same-origin requests work unchanged.
- Data stays in the web view's IndexedDB. The sync token stays where the web app keeps it (`localStorage`); the native side stores only the server address.
- The pairing link uses the host `pair` (`studyless://pair`). The bundle itself is served from host `app`.

## End-to-end test

`ios/scripts/e2e.mjs` checks pairing and sync in the iOS Simulator against a temporary local sync server. `ios/scripts/sync-peer.mjs` plays a second device, using the desktop app's sync code. It covers:
- pairing by link;
- sync from the other device to the phone, and from the phone to the other device;
- the settings row;
- unpairing and pairing again, with the same token and with a different device;
- offline first, then pairing;
- a wrong token and an unreachable server.

```sh
node ios/scripts/e2e.mjs                               # builds Debug, uses a booted or the newest iPhone simulator
node ios/scripts/e2e.mjs --simulator "iPhone 17 Pro"   # a specific simulator (name or UDID)
node ios/scripts/e2e.mjs --app path/to/Studyless.app   # reuse a Debug build
```

## Debug-only launch arguments

These exist only in Debug builds:

- `-StudylessServerURL <url>` sets the sync server. `http://127.0.0.1` is allowed.
- `-StudylessOpenURL <url>` handles a `studyless://pair?…` link as if it had been opened.
- `-StudylessAutoConfirm` confirms the pairing sheet automatically.
- `-StudylessSeed <data.json>` loads a data snapshot into IndexedDB.
- `-StudylessTheme light|dark` sets the theme.
- `-StudylessEval <js>` runs JavaScript in the web view and prints `STUDYLESS_EVAL <json>`.
- `-StudylessDebugLog` logs requests and web console output.
