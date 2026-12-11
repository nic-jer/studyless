import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseApkg, renderTemplate, clozeNumbers } from '../src/renderer/lib/apkg.js';

const fixture = (n) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

test('legacy .apkg: basic+reversed, cloze, media, overflow pages', async () => {
  const r = await parseApkg(fixture('legacy.apkg'));
  assert.equal(r.decks.length, 1);
  assert.equal(r.decks[0].name, 'Grundlagen');
  assert.equal(r.decks[0].path, 'Statistik::Grundlagen');
  const cards = r.decks[0].cards;
  assert.equal(cards.length, 5);
  assert.equal(cards[0].front, 'Was ist $\\mu$?');
  assert.match(cards[0].back, /^Der Erwartungswert <img src="data:image\/png;base64,/);
  assert.match(cards[1].front, /^Der Erwartungswert/); // reversed card
  assert.equal(cards[1].back, 'Was ist $\\mu$?');
  assert.equal(cards[2].front, 'Die <b>[…]</b> misst die Streuung.');
  assert.match(cards[2].back, /<u>Varianz<\/u>.*Extra-Info/);
  assert.equal(cards[3].front, 'Die Varianz misst die <b>[Begriff]</b>.');
  assert.equal(cards[4].back.length, 'Lang '.repeat(2000).trim().length);
});

test('modern zstd .apkg (anki21b, WITHOUT ROWID tables, multi-page b-trees)', async () => {
  const r = await parseApkg(fixture('modern.apkg'));
  assert.equal(r.modern, true);
  assert.equal(r.decks[0].name, 'Kapitel 1');
  assert.equal(r.decks[0].cards.length, 300);
  assert.match(r.decks[0].cards[0].front, /^Frage 1 x+$/);
  assert.equal(r.decks[0].cards[0].back, 'Antwort 1');
});

test('template sections and filters', () => {
  assert.equal(renderTemplate('{{#A}}a:{{A}}{{/A}}{{^B}}-noB{{/B}}', { A: 'x', B: '' }), 'a:x-noB');
  assert.equal(renderTemplate('{{text:A}}{{type:A}}', { A: '<b>t</b>' }), 't');
  assert.deepEqual(clozeNumbers('{{c2::a}} {{c1::b}} {{c2::c}}'), [1, 2]);
});
