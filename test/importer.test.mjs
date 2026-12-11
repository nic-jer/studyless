import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseTxt, findDuplicates, separatorLabel, normalizeFront } from '../src/renderer/lib/importer.js';

describe('separators', () => {
  test('tab', () => {
    const r = parseTxt('Frage 1\tAntwort 1\nFrage 2\tAntwort 2\n');
    assert.equal(r.separator, '\t');
    assert.deepEqual(r.cards, [
      { front: 'Frage 1', back: 'Antwort 1', line: 1 },
      { front: 'Frage 2', back: 'Antwort 2', line: 2 },
    ]);
    assert.deepEqual(r.errors, []);
    assert.equal(r.deckHint, null);
  });
  test('semicolon', () => {
    const r = parseTxt('a;b\nc;d');
    assert.equal(r.separator, ';');
    assert.equal(r.cards.length, 2);
  });
  test('pipe', () => {
    const r = parseTxt('a|b\nc|d\ne|f');
    assert.equal(r.separator, '|');
    assert.equal(r.cards[2].back, 'f');
  });
  test('comma', () => {
    const r = parseTxt('a,b\nc,d');
    assert.equal(r.separator, ',');
    assert.equal(r.cards.length, 2);
  });
  test('tab preferred when several candidates appear', () => {
    const r = parseTxt('x, y\tz; w\nfoo, bar\tbaz');
    assert.equal(r.separator, '\t');
    assert.equal(r.cards[0].front, 'x, y');
    assert.equal(r.cards[0].back, 'z; w');
  });
  test('prefers the separator giving 2 fields on most lines', () => {
    const r = parseTxt('Was ist 1;2?;Antwort\nWas ist 3;4?;Zwei\nA;B\n');
    // semicolon: 3,3,2 fields; comma: 1 each -> semicolon despite 3 fields
    assert.equal(r.separator, ';');
    const r2 = parseTxt('a;b;c\nd;e\nf;g\nh;i');
    assert.equal(r2.separator, ';');
  });
  test('prefers 2-field separator over noisy one', () => {
    const r = parseTxt('Hallo, Welt;Antwort\nA, B;C\nD;E');
    assert.equal(r.separator, ';');
    assert.equal(r.cards[0].front, 'Hallo, Welt');
  });
  test('explicit separator option (names and literal)', () => {
    assert.equal(parseTxt('a;b,c\nd;e,f', { separator: ',' }).cards[0].front, 'a;b');
    assert.equal(parseTxt('a;b,c', { separator: 'semicolon' }).cards[0].back, 'b,c');
    assert.equal(parseTxt('a|b', { separator: 'pipe' }).separator, '|');
    assert.equal(parseTxt('a\tb', { separator: 'tab' }).separator, '\t');
    assert.equal(parseTxt('a:b', { separator: ':' }).cards.length, 1);
  });
  test('no separator at all -> default tab, everything is an error', () => {
    const r = parseTxt('nur eine Zeile\nnoch eine');
    assert.equal(r.separator, '\t');
    assert.equal(r.cards.length, 0);
    assert.deepEqual(r.errors.map((e) => e.line), [1, 2]);
  });
  test('separatorLabel', () => {
    assert.equal(separatorLabel('\t'), 'Tab');
    assert.equal(separatorLabel(';'), 'Semikolon');
    assert.equal(separatorLabel('|'), '|');
    assert.equal(separatorLabel(','), 'Komma');
  });
});

describe('quotes and newlines', () => {
  test('quoted fields with separator, escaped quotes', () => {
    const r = parseTxt('"a;b";"he said ""hi"""\nc;d');
    assert.equal(r.separator, ';');
    assert.equal(r.cards[0].front, 'a;b');
    assert.equal(r.cards[0].back, 'he said "hi"');
  });
  test('newline inside quotes becomes <br>; line numbers continue correctly', () => {
    const r = parseTxt('"Zeile 1\nZeile 2"\t"A\nB\nC"\nnext\tcard\nbroken');
    assert.equal(r.cards[0].front, 'Zeile 1<br>Zeile 2');
    assert.equal(r.cards[0].back, 'A<br>B<br>C');
    assert.equal(r.cards[0].line, 1);
    assert.equal(r.cards[1].line, 5); // first note spans lines 1-4
    assert.deepEqual(r.errors, [{ line: 6, text: 'broken' }]);
  });
  test('CRLF files and CRLF inside quotes', () => {
    const r = parseTxt('a\tb\r\n"x\r\ny"\tz\r\nlast\tone\r\n');
    assert.equal(r.cards.length, 3);
    assert.equal(r.cards[1].front, 'x<br>y');
    assert.equal(r.cards[2].line, 4);
    assert.equal(r.cards[0].back, 'b');
  });
  test('lone CR line endings', () => {
    const r = parseTxt('a\tb\rc\td');
    assert.equal(r.cards.length, 2);
  });
  test('existing <br> is kept', () => {
    assert.equal(parseTxt('a<br>b\tc').cards[0].front, 'a<br>b');
  });
  test('quote in the middle of a field is literal', () => {
    const r = parseTxt('5" Rohr\tdick');
    assert.equal(r.cards[0].front, '5" Rohr');
  });
  test('unterminated quote does not swallow the file', () => {
    const r = parseTxt('"offen\tx\nok\tfine');
    assert.equal(r.cards.length, 2);
    assert.equal(r.cards[1].front, 'ok');
  });
  test('Anki export style with HTML and quotes', () => {
    const r = parseTxt('#separator:tab\n#html:true\n"<b>Was ist</b> <i>x</i>?"\t"Es gilt: ""x"" = 1<br>fertig"\n');
    assert.equal(r.cards[0].front, '<b>Was ist</b> <i>x</i>?');
    assert.equal(r.cards[0].back, 'Es gilt: "x" = 1<br>fertig');
  });
  test('LaTeX is preserved', () => {
    const r = parseTxt('Formel\t$\\frac{a}{b}$ und \\(x^2\\)');
    assert.equal(r.cards[0].back, '$\\frac{a}{b}$ und \\(x^2\\)');
  });
});

describe('headers', () => {
  test('#separator names', () => {
    for (const [name, ch] of [['tab', '\t'], ['semicolon', ';'], ['pipe', '|'], ['comma', ',']]) {
      const r = parseTxt(`#separator:${name}\na${ch}b`);
      assert.equal(r.separator, ch);
      assert.equal(r.cards.length, 1, name);
      assert.equal(r.cards[0].line, 2);
    }
  });
  test('#separator literal char', () => {
    assert.equal(parseTxt('#separator:|\na|b').separator, '|');
    assert.equal(parseTxt('#separator:;\na;b').cards[0].back, 'b');
  });
  test('header overrides autodetect; option overrides header', () => {
    assert.equal(parseTxt('#separator:comma\na;b,c').cards[0].front, 'a;b');
    assert.equal(parseTxt('#separator:comma\na;b,c', { separator: 'semicolon' }).cards[0].front, 'a');
  });
  test('#deck sets deckHint; #columns, #tags etc. are skipped', () => {
    const r = parseTxt('#separator:tab\n#html:true\n#columns:Front\tBack\tTags\n#deck:Statistik::Kap 1\n#tags column:3\nf\tb\n');
    assert.equal(r.deckHint, 'Statistik::Kap 1');
    assert.equal(r.cards.length, 1);
    assert.equal(r.cards[0].line, 6);
    assert.equal(r.html, true);
  });
  test('# lines after the data are normal data', () => {
    const r = parseTxt('a\tb\n#hash\tcard');
    assert.equal(r.cards.length, 2);
    assert.equal(r.cards[1].front, '#hash');
  });
  test('#html:false escapes markup', () => {
    const r = parseTxt('#html:false\n<b>x</b> & y\tz');
    assert.equal(r.cards[0].front, '&lt;b&gt;x&lt;/b&gt; &amp; y');
  });
  test('blank lines between headers; BOM stripped', () => {
    const r = parseTxt('﻿#separator:tab\n\n#deck:Test\nq\ta');
    assert.equal(r.deckHint, 'Test');
    assert.equal(r.cards[0].front, 'q');
    assert.equal(parseTxt('﻿foo\tbar').cards[0].front, 'foo');
  });
});

describe('errors and edge cases', () => {
  test('one-field lines become errors with 1-based line numbers', () => {
    const r = parseTxt('a\tb\nnur eins\n\nc\td\n   lonely  \n');
    assert.deepEqual(r.errors, [{ line: 2, text: 'nur eins' }, { line: 5, text: 'lonely' }]);
    assert.deepEqual(r.cards.map((c) => c.line), [1, 4]);
  });
  test('line numbers include header lines', () => {
    const r = parseTxt('#separator:tab\n#html:true\nx\n');
    assert.deepEqual(r.errors, [{ line: 3, text: 'x' }]);
  });
  test('more than two fields: extras ignored and reported', () => {
    const r = parseTxt('f\tb\ttag1\tx\ng\tc\n');
    assert.equal(r.cards.length, 2);
    assert.equal(r.cards[0].back, 'b');
    assert.deepEqual(r.extraFields, [{ line: 1, count: 2 }]);
  });
  test('empty front or back is an error', () => {
    const r = parseTxt('\tback\nfront\t\nok\tok\n');
    assert.equal(r.cards.length, 1);
    assert.deepEqual(r.errors.map((e) => e.line), [1, 2]);
  });
  test('trimming and empty input', () => {
    assert.deepEqual(parseTxt('  a  \t  b  ').cards[0], { front: 'a', back: 'b', line: 1 });
    for (const t of ['', '\n\n', '   ', null, undefined]) {
      const r = parseTxt(t);
      assert.equal(r.cards.length, 0);
      assert.equal(r.errors.length, 0);
    }
  });
  test('Umlauts and unicode', () => {
    assert.equal(parseTxt('Größe\tÄpfel – 🍎').cards[0].back, 'Äpfel – 🍎');
  });
  test('large file performance', () => {
    const lines = Array.from({ length: 20000 }, (_, i) => `Frage ${i}\tAntwort ${i}`).join('\n');
    const t = Date.now();
    const r = parseTxt(lines);
    assert.equal(r.cards.length, 20000);
    assert.ok(Date.now() - t < 3000);
  });
});

describe('findDuplicates', () => {
  const existing = [{ front: 'Was ist <b>Varianz</b>?' }, { front: 'Hallo   Welt' }, { front: 'A<br>B' }];
  test('normalizes tags, whitespace, case', () => {
    const parsed = [
      { front: 'was ist varianz?' }, { front: 'hallo welt' }, { front: 'neu' }, { front: ' HALLO\n Welt ' }, { front: 'a b' },
    ];
    assert.deepEqual([...findDuplicates(parsed, existing)].sort(), [0, 1, 3, 4]);
  });
  test('no existing cards / no parsed cards', () => {
    assert.equal(findDuplicates([{ front: 'a' }], []).size, 0);
    assert.equal(findDuplicates([], existing).size, 0);
  });
  test('normalizeFront', () => {
    assert.equal(normalizeFront('<p>Ab&nbsp; C</p>'), 'ab c');
  });
});
