// English strings of views/planning.js (readiness, time buffer). Loaded by lib/i18n.js once English is active.
const WD = { Mo: 'Mon', Di: 'Tue', Mi: 'Wed', Do: 'Thu', Fr: 'Fri', Sa: 'Sat', So: 'Sun' };
const WDS = '(Mo|Di|Mi|Do|Fr|Sa|So)';
const wd = (s) => s.replace(/\b(Mo|Di|Mi|Do|Fr|Sa|So)\b(?= \d)/g, (m) => WD[m]);
const dur = (s) => s.replace(/(\d) Min\./g, '$1 min');

export default {
  'Bereitschaft': 'Readiness',
  'Prüfungsbereitschaft': 'Exam readiness',
  'Zeitpolster': 'Time buffer',
  'Karten-Pensum': 'Card workload',
  'Polster': 'Buffer',
  'Fehlt': 'Short by',
  'Frei im Kalender': 'Free in calendar',
  'Prüfung vorbei.': 'Exam is over.',
  'Kein Zeitpolster berechenbar.': 'No time buffer to calculate.',
  'Keine Decks.': 'No decks.',
  'Keine Karten': 'No cards',
  'Heute': 'Today',
  'Am Prüfungstag voraussichtlich': 'Expected on exam day',
  'Aktuell': 'Currently',
  'abrufbar': 'recallable',
  'Im Kalender öffnen': 'Open in calendar',
  'Verschieben': 'Move',
  'Verwerfen': 'Dismiss',
  'Abbrechen': 'Cancel',
  'Tag': 'Day',
  'Startzeit': 'Start time',
  'Rückgängig': 'Undo',
  'Wiederholen': 'Review',
  'Neue Karten': 'New cards',
  'Probeklausur': 'Mock exam',
  'Pensum und freie Zeit je Tag': 'Workload and free time per day',
};

export const patterns = [
  [/^Bereitschaft (\d+ %).*Details öffnen$/, 'Readiness $1. Open details'],
  [/^Bereitschaft (?!\d)(.+)$/, 'Readiness $1'],
  [/^Polster ([+−].+)$/, (m, v) => `Buffer ${v}`],
  [/^Karten-Pensum (.+), Frei im Kalender (.+)$/, (m, a, b) => `Card workload ${dur(a)}, Free in calendar ${dur(b)}`],
  [/^Abrufbarkeit am (\d{2}\.\d{2}\.) je Deck$/, 'Retrievability on $1 by deck'],
  [/^Verlauf der Abrufbarkeit bis (.+), am Ende (.+)$/, (m, d, p) => `Retrievability until ${wd(d)}, ${p} at the end`],
  [/^(\d+) Tage$/, '$1 days'],
  [/^Bis (.+), (\d+) Tage?$/, (m, d, n) => `Until ${wd(d)}, ${n} ${n === '1' ? 'day' : 'days'}`],
  [new RegExp(`^(${WDS} \\d{2}\\.\\d{2}\\.), Pensum (.+), Frei (.+)$`), (m, d, _w, p, f) => `${wd(d)}, Workload ${dur(p)}, Free ${dur(f)}`],
  [new RegExp(`^(${WDS} \\d{2}\\.\\d{2}\\.|Heute), (\\d+ %)$`), (m, d, _w, p) => `${d === 'Heute' ? 'Today' : wd(d)}, ${p}`],
  [new RegExp(`^${WDS} (\\d{2}:\\d{2})$`), (m, w, t) => `${WD[w]} ${t}`],
  [new RegExp(`^${WDS} (\\d{2}\\.\\d{2}\\.)$`), (m, w, d) => `${WD[w]} ${d}`],
  [/^(\d+) Min\.$/, '$1 min'],
  [/^(\d+) (?:Block|Blöcke), (.+)$/, (m, n, d) => `${n} ${n === '1' ? 'block' : 'blocks'}, ${dur(d)}`],
];
