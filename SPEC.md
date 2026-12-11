# Studyless — Specification (binding contract for all workers)

Desktop flashcard app (Anki clone) for Windows, built with Electron. German UI.
Distinguishing features: every deck belongs to an **exam with a date**; the scheduler
is **exam-aware**; **5 rating levels**; **Mix-Modus** (interleave several subjects).

Visual design reference: the Design canvas (4 screens) — reproduced below in words.
Look: clean, classy, *native desktop app*, NOT a website. Warm-neutral greys, one
indigo accent, serif (Newsreader) only for headings and card content, Geist for UI.


> **Stand 3.0.0 (2026-11-17):** Diese Spezifikation beschreibt den Kern von 1.0. Für 3.0 gelten zusätzlich und vorrangig: das Datenmodell v4 (neue Entitäten `dayreviews`, `quizzes`, `quizresults`, `blobs`, Felder `exams.retention`, `cards.stability/difficulty/kind/occlusion`, Review-Kontext `retention`), die Schnittstellen (`api.ai`, `api.blobs`, Blob-Endpunkte `PUT/GET/HEAD /v1/blob/<sha256>`, `/v1/health` mit `schema: 3`), `docs/DESIGN-3.0.md` (Tokens, Stile, Komponenten). Der Scheduler (§5 unten) ist durch FSRS-6 ersetzt (`lib/fsrs.js`, `lib/scheduler.js`); Prüfungs-Constraint, Lernschritte und die fünf Stufen bleiben.

## 1. Tech stack (fixed)

- Electron (latest stable), `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- Renderer: plain HTML/CSS + **vanilla ES modules** (no framework, no bundler).
  `src/renderer/package.json` = `{"type":"module"}` so Node tests can import renderer libs.
- Persistence: one JSON file `data.json` in `app.getPath('userData')`, atomic write
  (write `data.json.tmp`, then rename), plus rolling backup `data.backup.json` (copy of
  previous version, at most once per 10 min). No native modules.
- Bundled (offline) assets: fonts Geist + Newsreader (woff2, from `@fontsource-variable/*`
  or `@fontsource/*` npm packages) and KaTeX (`katex` npm, copied into `src/renderer/vendor/`).
- Packaging: `electron-builder`, target `nsis` (assisted installer wizard:
  `oneClick:false`, `allowToChangeInstallationDirectory:true`, desktop + start-menu shortcut,
  German installer language), x64. Output dir `dist/`.
- Node tests: `node --test test/` (built-in runner), no extra framework.

## 2. Folder layout & ownership

```
studyless/
  package.json                 (B)  scripts: start, test, dist, vendor
  SPEC.md                      (supervisor)
  build/icon.png, icon.ico     (B)  app icon (generated from build/icon.svg)
  scripts/copy-vendor.js       (B)  copies fonts + katex into src/renderer/vendor
  src/main/main.js             (B)  window, IPC, theme, menu
  src/main/preload.js          (B)  exposes window.api (contract §4)
  src/main/storage.js          (B)  load/save/backup
  src/main/seed.js             (supervisor, done) empty profile for the first start
  src/renderer/package.json    (A)  {"type":"module"}
  src/renderer/lib/dates.js    (A)
  src/renderer/lib/scheduler.js(A)
  src/renderer/lib/queue.js    (A)  Session + counts + forecast
  src/renderer/lib/importer.js (A)
  test/*.test.mjs              (A)
  src/renderer/index.html      (C)
  src/renderer/styles.css      (C)
  src/renderer/app.js          (C)  shell, router, state store
  src/renderer/views/*.js      (C)  one module per screen
  src/renderer/lib/render.js   (C)  sanitize HTML + KaTeX rendering of card fields
  src/renderer/lib/store.js    (C)  in-memory data + debounced api.save
  src/renderer/vendor/**       (B via copy-vendor)
```
Do not edit files you do not own; if you need a change in someone else's file,
describe it in your final report.

## 3. Data model (`data.json`)

```js
{
  version: 1,
  settings: {
    targetRetention: 0.92,    // used for readiness display + interval compression
    maxNewPerDay: 40,         // global upper bound per exam per day
    dayStartHour: 4,          // new study day starts at 04:00 local (like Anki)
    theme: 'system',          // 'system' | 'light' | 'dark'
  },
  exams: [{ id, course, title, date /* 'YYYY-MM-DD' */, time /* string|'' */,
            location, note, color /* hex */, tentative /* bool */ }],
  decks: [{ id, name, examId /* string|null */, createdAt /* ms */ }],
  cards: [{ id, deckId, front, back /* may contain HTML and $..$ / $$..$$ / \(..\) math */,
            createdAt, state /* 'new'|'learning'|'review'|'relearning' */,
            due /* ms timestamp|null for new */, interval /* days, 0 while learning */,
            ease /* 1.3..∞, start 2.5 */, reps, lapses, step /* learning step index */,
            lastReview /* ms|null */, suspended /* bool */ }],
  reviews: [{ id, cardId, ts, grade /* 1..5 */, prevState, prevInterval, newInterval, prevDue }],
}
```
IDs: `crypto.randomUUID()`.
The card's exam = its deck's `examId`. Decks are created/assigned to an exam when adding
cards (import dialog and "Neue Karte" dialog both show a "Gehört zu Prüfung" select).

## 4. IPC contract — `window.api` (preload, owned by B, consumed by C)

```ts
api.load(): Promise<Data>                // creates an empty profile on first run (seed.js)
api.save(data: Data): Promise<void>      // atomic write
api.openTxt(): Promise<{name, content}[] | null>   // multi-select .txt/.csv/.tsv; decodes UTF-8 (BOM-aware) and UTF-16LE/BE BOM
api.exportBackup(data): Promise<string|null>        // save dialog → JSON, returns path
api.importBackup(): Promise<Data|null>              // open dialog → parsed JSON (validated: has exams/decks/cards arrays)
api.setTheme(mode: 'system'|'light'|'dark'): Promise<boolean /*isDark*/>
api.isDark(): Promise<boolean>
api.onThemeChanged(cb: (isDark:boolean)=>void): void
api.setTitleBarOverlay({ color, symbolColor }): void   // Windows native caption buttons colours
api.platform: string                                   // process.platform
api.version: string                                    // app version
```
Window: `titleBarStyle:'hidden'` + `titleBarOverlay {height:40}` on win32 (native
min/max/close drawn by Windows; the renderer's custom title bar leaves 140px free on the right
and is `-webkit-app-region: drag`, interactive elements inside it `no-drag`).
On other platforms use the same (macOS: `hiddenInset`, leave 80px on the left). Min size 1000×680,
default 1280×820, `backgroundColor` matching theme, `show:false` until `ready-to-show`.
Remove the default menu (`Menu.setApplicationMenu(null)`), but keep DevTools on Ctrl+Shift+I.
Single instance lock. External links open in default browser.

## 5. Scheduler (owned by A) — `src/renderer/lib/scheduler.js`

Grades (UI labels, keys 1–5):

| grade | label     | meaning                              |
|-------|-----------|--------------------------------------|
| 1     | Blackout  | keine Ahnung                         |
| 2     | Falsch    | falsch, aber Antwort kam bekannt vor |
| 3     | Schwer    | richtig, mit grosser Mühe            |
| 4     | Gut       | richtig, nach kurzem Nachdenken      |
| 5     | Perfekt   | sofort und sicher                    |

Base algorithm: SM-2 / Anki style.
- `DEFAULTS = { learningSteps:[1,10] /*min*/, relearnSteps:[10], graduatingInterval:1, easyInterval:4,
   startEase:2.5, minEase:1.3, hardFactor:1.2, easyBonus:1.3, lapseFactor:0.0, maxInterval:36500 }`
- **new / learning / relearning** cards:
  g1 → step 0 (due now+1 min, or relearnSteps[0] for relearning);
  g2 → step 0, due +5 min;
  g3 → repeat current step (due + current step minutes);
  g4 → next step; past last step ⇒ graduate to review with `graduatingInterval` (relearning: max(1, previous interval × 0.5));
  g5 → graduate immediately with `easyInterval` (relearning: max(1, previous interval × 0.7)).
- **review** cards (I = current interval, d = days overdue ≥ 0):
  g1 → lapse: lapses++, ease −0.20, state relearning, interval stored for later, due +10 min;
  g2 → soft lapse: lapses++, ease −0.15, stays review, new I = 1 day;
  g3 → I' = max(I+1, I × hardFactor), ease −0.15;
  g4 → I' = max(I+1, (I + d/2) × ease);
  g5 → I' = max(I+2, (I + d) × ease × easyBonus), ease +0.15.
  Clamp ease ≥ minEase; deterministic fuzz ±5 % for I' ≥ 3 (seeded from card id + reps).
- **Exam awareness** (ctx.examDay given and > today): after the base interval I' (days):
  - `daysLeft = examDay - today`.
  - Compression: `cap = max(1, floor((daysLeft - 1) × f))`, f = 0.5 for g3/g4, 0.75 for g5,
    so reviews converge geometrically toward the exam (e.g. 24 → 12 → 6 → 3 → 1).
  - The final review must land on `examDay - 1` at the latest: I' = min(I', cap, daysLeft - 1), min 1.
  - Graduating new cards (g4/g5) are also capped this way.
  - If daysLeft ≤ 1: I' = 1 (review on/after the exam, then normal again).
  - After the exam date has passed: plain SM-2, no cap.
  - Record in the result whether the interval was capped (`capped:true`) so the UI can say
    "auf Prüfung am 30.10. ausgerichtet".
- Day logic: review intervals are in **days**; due for review cards = start of study day
  (dayStartHour) `today + I`. Learning steps use minutes.

Exports (pure functions, no DOM):
```js
export const GRADES                       // [{grade:1,label:'Blackout',key:'1'}, …]
export const DEFAULTS
export function newCardFields()           // {state:'new',due:null,interval:0,ease:2.5,reps:0,lapses:0,step:0,lastReview:null,suspended:false}
export function schedule(card, grade, nowMs, ctx)
     // ctx = { examDay:number|null, dayStartHour:number, settings?:object }
     // returns { fields: {state,due,interval,ease,reps,lapses,step,lastReview}, capped:boolean, intervalLabel:string }
export function previewAll(card, nowMs, ctx)   // {1:{label,capped},…,5:{…}} — labels like '<1 Min.', '10 Min.', '1 T', '3 W', '2 Mo'
export function formatInterval(minutes)        // German short labels
export function retrievability(card, atMs)     // exp(ln(0.9)·elapsedDays/max(interval,1)), 0 for new
export function readiness(cards, examDayMs)    // mean retrievability at exam (new cards count 0), 0..1
```

`src/renderer/lib/dates.js`:
```js
export function dayNumber(ms, dayStartHour)     // integer local study-day index (shifted by dayStartHour)
export function dayNumberFromISO(iso)           // 'YYYY-MM-DD' → same index scale (local midnight of that date)
export function startOfDayMs(day, dayStartHour) // inverse → ms at dayStartHour local
export function daysUntil(iso, nowMs, dayStartHour)
export function formatDateDe(iso, {weekday?:boolean}) // 'Do, 15.10.' / '15.10.2026'
export function todayLabelDe(nowMs)             // 'Dienstag, 6. Oktober 2026'
```

## 6. Queue / Session (owned by A) — `src/renderer/lib/queue.js`

```js
export function examOfCard(data, card)            // exam object or null
export function countsByDeck(data, nowMs)          // {[deckId]: {due, new, learning, total, newToday}}
export function countsByExam(data, nowMs)          // {[examId|'none']: {...}}
export function newLimitForExam(data, examId, nowMs)
     // exam pacing: remainingNew / max(1, daysLeft - 1), ceil, min settings.maxNewPerDay,
     // minus new cards already introduced today; exam past/none → settings.maxNewPerDay (min 20)
export function forecast(data, days, nowMs)        // [{day, ms, count}] due reviews per upcoming day
export function reviewsPerDay(data, days, nowMs)   // history for stats
export class Session {
  constructor(data, { deckIds=null, examIds=null, mix=false, nowMs })
     // collects: due learning cards, due review cards, new cards (respecting per-exam limits)
     // ordering: learning due first; then reviews sorted by exam proximity (sooner exam first)
     //   then overdue ratio; new cards interleaved (1 new after every 4 reviews).
     // mix=true: interleave round-robin across exams (subjects) instead of grouping.
  current()          // card or null
  answer(grade, nowMs) // applies schedule(), mutates the card in data.cards, pushes review log,
                       // re-queues learning cards when due (if none else left, show the earliest
                       // learning card if it is due within 20 min — Anki "learn ahead")
                       // returns {card, capped, intervalLabel}
  undo()             // reverts the last answer (card fields + review log), returns card
  get stats()        // {done, remaining, total, correct}
  get finished()
}
```

## 7. Importer (owned by A) — `src/renderer/lib/importer.js`

Anki-compatible plain text import:
- One note per line, `front<sep>back`. Auto-detect separator among Tab, `;`, `|`, `,`
  (prefer Tab; choose the one giving 2 fields on most lines). Header lines starting with
  `#` (`#separator:tab`, `#html:true`, `#columns:…`, `#deck:…`) are honoured/skipped.
- Quoted fields (`"…"` with `""` escapes) may span multiple lines (Anki export style).
- More than 2 fields: first = front, second = back, rest ignored (reported).
- Lines with only one field are reported as `errors` (line number + text).
- Trim, ignore empty lines; `<br>` kept; plain newlines inside quoted fields → `<br>`.
```js
export function parseTxt(text, { separator='auto' } = {})
   // → { cards:[{front,back,line}], separator:'\t'|';'|'|'|',', errors:[{line,text}], deckHint:string|null }
export function findDuplicates(parsedCards, existingCards)   // Set of indices whose normalized front already exists
export function separatorLabel(sep)                          // 'Tab' | 'Semikolon' | '|' | 'Komma'
```

## 8. UI (owned by C)

Window chrome: custom 40px title bar (app glyph + "Studyless" + semester tag left; centered
quick search "Karten, Decks, Prüfungen suchen  Ctrl K"; right 140px reserved for native buttons).

Sidebar (232px, `#EFEFEC`): Heute · Mix-Modus · Decks · Prüfungsplan · Statistik · Importieren,
then "NÄCHSTE PRÜFUNGEN" list (colour square, short name, countdown "9 T", ≤10 days in orange
`#A0460B`), bottom: "Einstellungen" + version.

Screens:
1. **Heute** — date line, serif greeting ("Guten Morgen/Tag/Abend, <Name>."), buttons
   ".txt importieren" (outline) and "Mix-Sitzung starten" (dark). Three cards: *Heute fällig*
   (big number, est. minutes ≈ 12 s/card, stacked colour bar per exam, legend), *Nächste Prüfung*
   (serif title, location, days left, readiness bar), *Lernrhythmus 14 Tage* (bars, streak,
   avg retention). Below: Decks table grouped by exam (Deck · Prüfung · Fällig · Neu ·
   Bereitschaft am Prüfungstag · [Lernen]). Empty state when no decks: friendly hint to import.
2. **Lernsitzung** (full window, sidebar hidden) — top bar: "‹ Sitzung beenden", mode label,
   subjects, progress "47 / 128" + thin bar + timer. Exam chip above card ("SciComp · Midterm 1 ·
   in 24 Tagen", tinted by exam colour), deck + card type + current interval on the right.
   Card: white, radius 14, soft shadow, "FRAGE" eyebrow + serif 30px front; after Space/click
   "Antwort zeigen": divider + "ANTWORT" + serif 22px back. Five grade buttons in a row
   (Blackout #FBF3F1/#7E1F14, Falsch #FBF5EE/#7A3E06, Schwer white/#3A3A40, Gut #EEF1FC/#1F3594,
   Perfekt #18181B/white) each showing "1 · <1 Min." etc. from `previewAll`. Hint line: "Intervalle
   auf Prüfung am 30.10. ausgerichtet · Space · 1–5 · Ctrl Z". Finished screen with summary.
   Keys: Space/Enter reveal, 1–5 grade (only after reveal), Ctrl+Z undo, Esc end, E edit card.
3. **Mix-Modus** — pick subjects/exams (checkbox cards with due counts) → start Session(mix:true).
4. **Decks** — list of decks with exam, counts; actions: Lernen, Karten durchsuchen (card browser
   with search, edit front/back, suspend, delete), Umbenennen, Prüfung ändern, Löschen; "Neue Karte",
   "Neues Deck".
5. **Prüfungsplan** — list grouped by period (date block "DO / 15.10", colour square + title,
   time · location · note, countdown pill), right column: month mini-calendar with exam days
   tinted, "Wie der Plan rechnet" explanation, target retention. Add/Edit/Delete exam dialog
   (course, title, date, time, location, note, colour, tentative). Tentative shows "vorläufig".
6. **Import** — modal dialog: file chooser (api.openTxt) or drag & drop onto window, detected
   encoding/separator, Deck select (existing or "Neues Deck…" with name prefilled from file name),
   **"Gehört zu Prüfung" select (required, default the nearest upcoming exam)**, preview table of
   first rows, info box with pacing ("Bis zur Klausur bleiben 8 Lerntage: etwa 18 neue Karten pro
   Tag, letzte Wiederholung am 14.10."), duplicates count, primary button "139 Karten importieren".
7. **Statistik** — reviews last 30 days (bars), forecast next 14 days, retention (share of grades ≥3
   on review cards), counts per state, readiness per exam.
8. **Einstellungen** — theme (System/Hell/Dunkel), target retention, max new/day, day start hour,
   backup export/import, data folder info.

Design tokens (light):
```
--bg:#F7F7F5 --sidebar:#EFEFEC --titlebar:#EDEDEA --surface:#FFFFFF --line:#E4E4DF --line-soft:#EDEDE9
--ink:#18181B --ink-2:#3A3A40 --muted:#5E5E66 --faint:#6B6B73 --accent:#2E4AC7 --accent-ink:#1F3594
--accent-soft:#EEF1FC --warn:#A0460B --warn-soft:#FBF1E8
radius: 6 (controls) 7 (buttons) 10 (cards) 14 (study card/dialogs); font sizes 11/12/13/14/22/24/30/36
```
Dark: `--bg:#161618 --sidebar:#1C1C1F --titlebar:#1A1A1D --surface:#222226 --line:#2E2E33
--ink:#EDEDEF --ink-2:#C9C9CF --muted:#9C9CA6 --accent:#8EA2FF` (grade buttons get dark variants).
Font stacks: `Geist, "Segoe UI Variable", system-ui, sans-serif`; serif `Newsreader, Georgia, serif`.
Desktop feel: `user-select:none` on chrome, `cursor:default` on non-links, no hover underlines,
focus rings `0 0 0 3px` accent-soft, smooth 120 ms transitions, custom thin scrollbars,
no page-level scroll on the shell (only content panes scroll), tabular numbers.
All text German. Icons: inline stroke SVG (1.5px), never emoji.
```
