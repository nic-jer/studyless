# Studyless

An exam-oriented flashcard app for Windows and macOS. Every deck belongs to an exam with a date,
and the scheduler (FSRS-6) plans reviews so you know the material on exam day. It also has a calendar,
tasks, a study timer, mock exams and an optional AI assistant. The interface is in German and English.

Everything works offline on a single device. If you want to sync several devices or use the web
app on your phone, you can run your own small sync server inside a private Tailscale network.
There is no central Studyless service and no account.

## Getting started

Requirements: Node.js 22 or newer.

```sh
npm ci
npm start              # run the app in development mode
npm test               # unit tests
npm run dist:mac       # macOS installer (Apple Silicon) → dist/
npm run dist           # Windows installer (NSIS, x64) → dist/
```

The macOS build is signed ad hoc, not notarized. On first launch, right-click the app and choose **Open**.

On first start, a short setup asks for your name, language, look, where your data should live,
your calendars and your first exams. Everything can be changed later in **Einstellungen**.

## Where your data lives

- **macOS:** `~/Library/Application Support/Studyless/data.json`
- **Windows:** `%APPDATA%\Studyless\data.json`

A rolling backup (`data.backup.json`) is written next to it. **Einstellungen → Daten** exports and imports a full JSON backup.

## Sync, iCloud and the AI assistant (optional)

See **[docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)** for:

- setting up the server
- Tailscale
- device tokens
- the phone web app
- Apple iCloud calendars
- API keys for the assistant

Secrets always stay on your own devices or your own server:

- **Sync tokens and API keys** are encrypted with the operating system's keychain.
- **Your iCloud login** is encrypted on your server.

## Importing cards

- Anki packages: `.apkg` and `.colpkg`, including the newer zstd format. Review history starts fresh, and images up to 160 KB are embedded.
- Text files: one card per line, `front<TAB>back` (also `;`, `|` or `,`). Anki headers such as `#separator:tab`, `#html:true` and `#deck:Name` are recognised.
- Math: `$...$`, `$$...$$` and `\(...\)` are rendered with KaTeX.

## Command line and AI agents

`node cli/studyless.mjs` sets up exams, decks and cards, imports decks, searches cards and syncs with your sync server from the terminal.
`studyless mcp` offers the same commands to AI agents as an MCP server.
See **[docs/AGENTS.md](docs/AGENTS.md)**.

## Project layout

| Path | Contents |
| --- | --- |
| `src/main/` | Electron main process: window, storage, sync client, assistant |
| `src/renderer/` | The whole UI (vanilla ES modules, no framework) |
| `web/` | Browser bridge so the same UI runs as a web app |
| `server/` | Sync server, web dashboard, iCloud bridge, systemd units |
| `cli/` | Command line and MCP server for scripts and AI agents |
| `scripts/` | Build, deploy and smoke-test scripts |
| `SPEC.md`, `docs/DESIGN-3.0.md` | Architecture, data model and design system |
