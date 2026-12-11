// English strings of the evening ritual (check-in, day review, re-planning). Format as lib/i18n-en.js.
export default {
  'Abendritual': 'Evening review', 'Abendritual starten': 'Start evening review',
  'Check-in': 'Check-in', 'Rückblick': 'Review', 'Plan': 'Plan',
  'Tagesrückblick': 'Day review', 'Starten': 'Start', 'Öffnen': 'Open', 'Fortsetzen': 'Resume', 'Entwurf': 'Draft',
  'Lernblock': 'Study block', 'Aufgabe': 'Task', 'Karten': 'Cards',
  'Erledigt': 'Done', 'Teilweise': 'Partial', 'Offen': 'Open',
  'Notiz (optional)': 'Note (optional)', 'Notiz zum Tag': 'Note for the day', 'Notiz': 'Note',
  'Nichts geplant.': 'Nothing planned.', 'Weiter': 'Next', 'Später': 'Later', 'Zurück': 'Back', 'Fertig': 'Done', 'Erneut': 'Retry',
  'Plane neu …': 'Re-planning …', 'Änderungen': 'Changes', 'Änderung': 'Change', 'Alle rückgängig': 'Undo all', 'Rückgängig': 'Undo',
  'Verschoben': 'Moved', 'Neu': 'New', 'Entfernt': 'Removed', 'Angepasst': 'Resized', 'Zurückgenommen': 'Undone',
  'Im Kalender zeigen': 'Show in calendar', 'Nicht mehr möglich': 'Not possible any more',
  'Ohne AI vorschlagen': 'Suggest without AI',
  'Kein AI-Key, Plan unverändert': 'No AI key, plan unchanged',
  'AI nicht erreichbar, Plan unverändert': 'AI unreachable, plan unchanged',
  'Keine gültige Änderung, Plan unverändert': 'No valid change, plan unchanged',
  'Keine Änderung nötig': 'No change needed',
  'Speichern fehlgeschlagen': 'Saving failed',
  'Karten ohne Prüfung': 'Cards without exam',
};
export const patterns = [
  [/^(\d+) von (\d+) erledigt(?:, (\d+) (Änderung|Änderungen))?$/, (m, a, b, c) => `${a} of ${b} done${c ? `, ${c} ${c === '1' ? 'change' : 'changes'}` : ''}`],
  [/^(.+), Tagesrückblick$/, (m, a) => `${a}, Day review`],
  [/^(\d+) verworfen$/, '$1 discarded'],
  [/^(.+), Karten$/, '$1, Cards'],
  [/^Rückgängig: (.+)$/, 'Undo: $1'],
  [/^Status: (.+)$/, 'Status: $1'],
];
