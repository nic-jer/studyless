# Command line and AI agents

`cli/studyless.mjs` reads and changes your Studyless data from a terminal, a script or an AI agent.
It is the same data the app shows. You don't have to click through the window.
It also runs as an MCP server, so agents like Claude Code, Codex or Gemini CLI get the commands as tools.

It needs Node.js 22 or newer and a checkout of this repository (`npm ci` is only needed for the tests).
It has no dependencies of its own: it uses the app's own modules for the operation log, the scheduler fields and the importers.

## Using it

```sh
node cli/studyless.mjs help                  # all commands
node cli/studyless.mjs exam add --help       # options of one command
npm link                                     # optional: puts `studyless` on your PATH
```

The output is JSON. Errors go to stderr as `{"error": {"code", "message"}}`. The exit code is 1 for an error and 2 for a usage mistake.

A first setup without the onboarding screens:

```sh
studyless profile set --name "Ada" --onboarded
studyless exam add --course "Computer Architecture" --title "Final exam" --date 2027-01-20 --time "14:00-16:00" --location "U1.131"
studyless import ~/Downloads/deck.apkg --exam <exam id>
studyless status
```

| Command | What it does |
| --- | --- |
| `status` | Data folder, whether the app is open, profile, settings, exams with deck and card counts |
| `profile set` | Name and `--onboarded` (skips the first-start setup) |
| `settings set` | `--max-new-per-day`, `--target-retention`, `--day-start-hour` |
| `exam list`, `exam add`, `exam update <id>`, `exam delete <id>` | Exams. Deleting one keeps its decks and unlinks them |
| `deck list`, `deck add`, `deck update <id>`, `deck delete <id>` | Decks. `--exam none` unlinks a deck. Deleting a deck also deletes its cards and their history |
| `card list`, `card add`, `card update <id>`, `card delete <id>` | Cards: `--search`, `--deck`, `--exam`, `--limit`, `--offset`; suspend, star, move |
| `import <file>` | `.apkg`, `.colpkg`, `.txt`, `.csv`, `.tsv`, with the app's importer. Duplicates are skipped. Supports `--dry-run` |
| `sync status`, `sync connect`, `sync now` | Sync with your own sync server (see [Sync](#sync)) |

You can shorten an id to any unique prefix of 6 or more characters.
`card list` shortens inline images (Anki imports embed them) unless you pass `--full`, so the results stay small.

The interface language and the look are not part of the data: each device keeps its own. Set them in the app under **Einstellungen → Darstellung** (the language is **Sprache**, German or English).

## Which data it uses

`--data-dir <dir>`, else `STUDYLESS_DATA_DIR`, else the app's folder:
- macOS: `~/Library/Application Support/Studyless`
- Windows: `%APPDATA%\Studyless`
- Linux: `~/.config/Studyless`

## Safety

- **The app must be closed for changes.** While Studyless runs it keeps the data in memory and would overwrite the file. The CLI sees the app's single-instance lock in the data folder and refuses with `APP_RUNNING`. Reading always works.
- **Changes are made the way the app makes them.** Each change is diffed into the operation log with this device's id (`device.json`), then the rows are rebuilt from the log, exactly as the app does when it starts. Sync therefore picks them up like changes made in the app.
- **Your previous data is kept.** Before every write, the previous `data.json` is copied to `data.pre-cli-<time>.json` (the newest three are kept). The new file is written atomically.
- **Bad input changes nothing.** Every input is checked against the command's schema and the operation log's rules first.
- **One writer at a time.** Parallel CLI calls wait for each other through `cli.lock`.
- **Old profiles are left alone.** A profile from an older app version is not touched: open the app once and it upgrades the profile.

## Sync

The CLI syncs with your own sync server ([SELF-HOSTING.md](SELF-HOSTING.md)) the way the app does: it runs the app's sync cycle and sync client on `data.json`.
Images are left to the app, which sends and fetches them on its next sync.

```sh
studyless sync connect --url https://<machine>.<tailnet>.ts.net:8443 --token <device token>
studyless sync now --token <device token>      # or set STUDYLESS_SYNC_TOKEN
studyless sync status
```

- **Connecting sets the app's sync address** (`sync-config.json`) and syncs once. The server ties each token to one device id (`node server/cli.js provision <device-id> <name>`). Data that has never synced takes the token's device id, so its changes reach the server under the id the token belongs to. Data that has already synced under another id is refused with `OTHER_DEVICE`; create a token for that id instead.
- **The token stays out of files.** The app keeps its token encrypted in the system keychain, where only the app can write. Enter it once in **Einstellungen → Synchronisation** and the app also syncs by itself; until then, `sync now` needs the token each time.
- **The same rules as the app.** Only `https://…ts.net` addresses (plain HTTP only on this machine, for tests), the app must be closed, and `data.json` is backed up before every sync.

A new device starts like this: on the server, `node server/cli.js provision <device-id> <name>` prints a token; on the device, `studyless sync connect` with that token.

## MCP server

`studyless mcp` speaks MCP over stdio (protocol versions 2024-11-05 to 2025-11-25). It offers every command as a tool: `exam add` becomes `exam_add`. Results come back as JSON text and as `structuredContent`.

Claude Code:

```sh
claude mcp add studyless -- node /path/to/studyless/cli/studyless.mjs mcp
```

Codex:

```sh
codex mcp add studyless -- node /path/to/studyless/cli/studyless.mjs mcp
```

Gemini CLI (`~/.gemini/settings.json`) and other clients that take a JSON config:

```json
{
  "mcpServers": {
    "studyless": { "command": "node", "args": ["/path/to/studyless/cli/studyless.mjs", "mcp"] }
  }
}
```

Add `--data-dir <dir>` after `mcp` to point the server at another profile.

## Tests

- `npm test` runs `test/cli.test.mjs` (commands, the log check, locking, import), `test/cli-sync.test.mjs` (sync against a real sync server) and `test/mcp.test.mjs` (the protocol over stdio).
- `npm run test:cli-smoke` (or `npm run test:cli-smoke -- <path to a built app's executable>`) does a round trip with the real app: the CLI sets up a profile, the app opens it, writes are refused while the app runs, and the data is intact after it quits. 
## The assistant inside the app

The assistant panel (`Ctrl/⌘ J`) can do what the commands above do, on the data the open app holds: exams (with their own target retention), decks, cards, study settings, your name and syncing.
It can also edit calendar events, the weekly timetable, tasks and study time, and read check-ins, mock exams and statistics.

- **It works in steps.** Up to 200 changes per step and 12 steps per request. It gets the result of each step, including new ids and errors, before it plans the next one. **Stopp** ends the run after the current step.
- **Before the first edit or deletion of a request** the app copies `data.json` to `data.pre-assistant-<time>.json` (the newest three are kept). Deleting more than 20 cards at once asks you first.
- **Left out on purpose:** connecting a sync server (its token would go to the AI provider) and reading files. For an import the assistant opens the import dialog and you pick the file.
