// English strings the other dictionaries miss: found by opening every screen, style and dialog in English and listing
// the text that stayed German. Loaded by lib/i18n.js once English is active.
const WD = { Mo: 'Mon', Di: 'Tue', Mi: 'Wed', Do: 'Thu', Fr: 'Fri', Sa: 'Sat', So: 'Sun' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pl = (n, one, many) => `${n} ${Number(n) === 1 ? one : many}`;
/** German "18.12." to "Dec 18"; null when it is not a date. */
const dm = (d, m) => (+m >= 1 && +m <= 12 && +d >= 1 && +d <= 31 ? `${MON[+m - 1]} ${+d}` : null);

export default {
  // Heute
  'Heute lernen': 'Study today', 'neu': 'new', 'Noch keine Session': 'No session yet',
  'Behalten': 'Retention', 'letzte 30 Tage': 'last 30 days', 'Keine Termine mehr.': 'No more events.', 'Aktivität': 'Activity',
  // Decks, Kalender, Aufgaben, Statistik
  'Alle auf/zu': 'Expand/collapse all', 'Alle lernen': 'Study all', 'Decks filtern': 'Filter decks',
  'iCloud-Abgleich': 'iCloud sync', 'Zeitstrahl': 'Timeline', 'Neue Aufgabe': 'New task', 'Stand heute, mit Plan': 'Today, with plan',
  'Ohne weitere Wiederholung': 'Without further review',
  // Einstellungen → Darstellung
  'Pro Gerät. Jeder Stil hell und dunkel.': 'Per device. Every style in light and dark.',
  'System folgt dem Gerät.': 'System follows the device.', 'System folgt macOS.': 'System follows macOS.', 'System folgt Windows.': 'System follows Windows.',
  'Primärakzent': 'Primary accent', 'Auswahl, Fortschritt, Fokus.': 'Selection, progress, focus.',
  'Sekundärakzent': 'Secondary accent', 'Verläufe, Aurora-Licht, Pausen.': 'Gradients, aurora light, breaks.',
  'Automatisch: Nachbarton des Primärakzents': 'Automatic: a shade next to the primary accent',
  'Sekunden pro Zyklus.': 'Seconds per cycle.', 'Weiss': 'White',
  // Dialogs and the command palette
  'Math: $…$ inline, $$…$$ abgesetzt. HTML: <b>, <i>, <sub>, <sup>, <br>': 'Math: $…$ inline, $$…$$ on its own line. HTML: <b>, <i>, <sub>, <sup>, <br>',
  'z. B. Wahrscheinlichkeit Grundbegriffe': 'e.g. Probability basics',
  'Befehlspalette': 'Command palette', 'Befehl': 'Command', 'Pomodoro 25 Min. starten': 'Start a 25 min Pomodoro',
  // Decks: word before the count on the starred-cards button of a group
  'Markierte': 'Flagged',
  // Lernen ohne Fälligkeit (Vorlernen), ganzes Deck, Markierte üben
  'Vorlernen': 'Learn ahead', 'Runde vorgelernt': 'Round learned ahead', 'Noch keine Karten zum Lernen.': 'No cards to study yet.',
  'Nichts fällig: du lernst die nächsten Karten vor.': 'Nothing due: you learn the next cards ahead.',
  'Ganzes Deck': 'Whole deck', 'Ganzes Deck lernen': 'Study whole deck', 'Keine Karten in diesem Deck.': 'No cards in this deck.',
  'Alle Karten des Decks durch': 'Went through every card of the deck', 'Als Lernzeit erfasst': 'Logged as study time',
  'Ganzes Deck, ohne Einfluss auf den Lernplan': 'Whole deck, no effect on the study plan',
  'Markierte üben': 'Practise flagged', 'Üben, ohne Einfluss auf den Lernplan': 'Practice, no effect on the study plan',
  'Übung beendet.': 'Practice finished.', 'Alle markierten Karten durch': 'Went through every flagged card',
  'Keine markierten Karten.': 'No flagged cards.', 'Lernplan': 'Study plan', 'unverändert': 'unchanged',
  'Gewusst': 'Knew it', 'raus aus der Runde': 'leaves the round', 'kommt gleich wieder': 'comes back soon',
  'Nochmal üben': 'Practise again', 'Runde wiederholen': 'Repeat round',
  // 3.6: day-done celebration, card preview, back to where you were
  'Für heute erledigt!': 'Done for today!', 'Tagesziel erreicht!': 'Daily goal reached!', 'Für heute erledigt': 'Done for today',
  'Alle fälligen Karten für heute sind durch.': 'Every due card for today is done.',
  'Arbeitet …': 'Working …', 'Hält an …': 'Stopping …', 'Stopp': 'Stop', 'Angehalten.': 'Stopped.', 'Abgelehnt': 'Declined', 'Geöffnet': 'Opened', 'Löschen abgelehnt': 'Deletion declined', 'Karten löschen?': 'Delete cards?',
  'Kein Sync-Server verbunden': 'No sync server connected', 'Sync fehlgeschlagen': 'Sync failed',
  'Prüfungen, Decks, Karten, Kalender, Wochenplan, Aufgaben, Lernzeit. Auch mehrere Schritte auf einmal.': 'Exams, decks, cards, calendar, timetable, tasks, study time. Several steps at once work too.',
  'Nach 12 Schritten angehalten. Schreib «weiter», um fortzufahren.': 'Stopped after 12 steps. Write “continue” to go on.',
  'Ton am Ende einer Sitzung': 'Sound at the end of a session', 'Pro Gerät, leise.': 'Per device, quiet.',
  'Tag Serie': 'day streak', 'Tage Serie': 'day streak', 'Rekord': 'Record', 'richtig': 'correct',
  'Vorschau': 'Preview', 'Kartenvorschau': 'Card preview', 'Vorherige Karte': 'Previous card', 'Nächste Karte': 'Next card',
  'Vorherige Karte (←)': 'Previous card (←)', 'Nächste Karte (→)': 'Next card (→)', '← → blättern': '← → browse', 'Esc schliessen': 'Esc to close',
  'Karten gross ansehen, mit ← → blättern': 'View cards large, browse with ← →', 'Markiert': 'Flagged', 'Suche': 'Search', 'Statistik': 'Statistics',
};

export const patterns = [
  [/^Der Assistent will (\d+) Karten samt Lernverlauf löschen\.$/, 'The assistant wants to delete $1 cards and their learning history.'],
  [/^(\d+) weitere anzeigen$/, 'Show $1 more'],
  [/^(.+): alles Fällige geschafft\. Noch (\d+) in anderen Decks\.$/, '$1: everything due is done. $2 left in other decks.'],
  [/^alles Fällige geschafft\. Noch (\d+) in anderen Decks\.$/, 'Everything due is done. $1 left in other decks.'],
  [/^(\d+) wiederholen, (\d+) neu$/, '$1 to review, $2 new'],
  [/^(\d+) Wiederholung(?:en)?, (\d+) neu$/, (m, r, n) => `${pl(r, 'review', 'reviews')}, ${n} new`],
  [/^(\d+) von (\d+) Tagen aktiv$/, '$1 of $2 days active'],
  [/^Stand heute (\d+) %, mit Plan (\d+) %$/, 'Today $1 %, with plan $2 %'],
  [/^mit Plan (\d+) %$/, 'with plan $1 %'],
  [/^, Plan (\d+) %$/, ', plan $1 %'],
  [/^(\d+) % bereit, (Mo|Di|Mi|Do|Fr|Sa|So) (\d{1,2})\.(\d{1,2})\.$/, (m, p, w, d, mo) => { const s = dm(d, mo); return s ? `${p} % ready, ${WD[w]} ${s}` : m; }],
  // "<exam title>, Fr 18.12." and the same with a trailing comma, where the title is the user's own text.
  [/^(.*, )?(Mo|Di|Mi|Do|Fr|Sa|So) (\d{1,2})\.(\d{1,2})\.(,?)$/, (m, pre, w, d, mo, tail) => { const s = dm(d, mo); return s ? `${pre || ''}${WD[w]} ${s}${tail}` : m; }],
  [/^(.+), (\d+) Decks?, (\d+) Karten?$/, (m, t, d, k) => `${t}, ${pl(d, 'deck', 'decks')}, ${pl(k, 'card', 'cards')}`],
  [/^(\d+) Karten?, (\d+) Wiederholung(?:en)?$/, (m, k, r) => `${pl(k, 'card', 'cards')}, ${pl(r, 'review', 'reviews')}`],
  [/^Markierte? (\d+)$/, 'Flagged $1'],
  [/^Abrufbarkeit am (\d{1,2})\.(\d{1,2})\. je Deck, Stand heute$/, (m, d, mo) => { const s = dm(d, mo); return s ? `Recall on ${s} per deck, as of today` : m; }],
  [/^Karten-Pensum (.+), Polster (.+), frei im Kalender (.+)$/, 'Card workload $1, buffer $2, free in the calendar $3'],
];
