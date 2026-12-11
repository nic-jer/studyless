import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadExtraDictionaries, translate } from '../src/renderer/lib/i18n.js';

test('English covers the composed texts of Today, Decks and the readiness view', async () => {
  await loadExtraDictionaries();
  const cases = {
    '0 wiederholen, 40 neu': '0 to review, 40 new',
    '1 Wiederholung, 3 neu': '1 review, 3 new',
    '5 von 14 Tagen aktiv': '5 of 14 days active',
    'Stand heute 0 %, mit Plan 66 %': 'Today 0 %, with plan 66 %',
    '0 % bereit, Fr 18.12.': '0 % ready, Fri Dec 18',
    'Final exam, Fr 18.12.': 'Final exam, Fri Dec 18',
    'Computer Architecture, Final exam, Fr 18.12.,': 'Computer Architecture, Final exam, Fri Dec 18,',
    'Final exam, 3 Decks, 420 Karten': 'Final exam, 3 decks, 420 cards',
    '420 Karten, 1 Wiederholung': '420 cards, 1 review',
    'Markiert 0': 'Flagged 0',
    'Heute lernen': 'Study today',
  };
  for (const [de, en] of Object.entries(cases)) assert.equal(translate(de), en, de);
  assert.equal(translate('Exam, Fr 31.13.'), null, 'not a date: left alone');
});
