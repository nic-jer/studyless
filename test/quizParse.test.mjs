import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuiz, formatQuiz } from '../src/renderer/lib/quizParse.js';

const SAMPLE = `# Statistik K1 Probe

## SC: Was misst die Varianz?
- [ ] Die Lage
- [x] Die Streuung
  > Mittlere quadrierte Abweichung vom Mittelwert
- [ ] Die Schiefe

## MC: Welche sind Lagemasse?
- [x] Median
* [x] Mittelwert
- [ ] Spannweite
  > Streuungsmass

## KPRIM: Aussagen zur Normalverteilung
- [x] Symmetrisch
- [ ] Schief
- [x] Glockenform
- [ ] Diskret
`;

describe('parseQuiz', () => {
  test('parses title, types, options and reasons', () => {
    const r = parseQuiz(SAMPLE, { filename: 'x.md' });
    assert.equal(r.ok, true);
    assert.equal(r.title, 'Statistik K1 Probe');
    assert.equal(r.questions.length, 3);
    const [sc, mc, kp] = r.questions;
    assert.equal(sc.type, 'sc'); assert.equal(sc.text, 'Was misst die Varianz?');
    assert.deepEqual(sc.options.map((o) => o.correct), [false, true, false]);
    assert.equal(sc.options[1].why, 'Mittlere quadrierte Abweichung vom Mittelwert');
    assert.equal(sc.options[0].why, '');
    assert.equal(mc.type, 'mc'); assert.equal(mc.options[1].text, 'Mittelwert'); assert.equal(mc.options[2].why, 'Streuungsmass');
    assert.equal(kp.type, 'kprim'); assert.equal(kp.options.length, 4);
    assert.deepEqual(sc.sources, []);
    assert.ok(sc.id && sc.id !== mc.id);
  });
  test('title falls back to the file name', () => {
    const r = parseQuiz('## SC: a?\n- [x] b\n- [ ] c\n', { filename: 'C:\\x\\Probe Lineare Algebra.txt' });
    assert.equal(r.ok, true);
    assert.equal(r.title, 'Probe Lineare Algebra');
    assert.equal(parseQuiz('## SC: a?\n- [x] b\n- [ ] c').title, 'Quiz');
  });
  test('CRLF, BOM, tabs and trailing spaces', () => {
    const r = parseQuiz('\uFEFF# T  \r\n\r\n## sc: Frage?   \r\n\t- [X] ja \r\n\t- [ ] nein\t\r\n\t\t> weil   \r\n');
    assert.equal(r.ok, true);
    assert.equal(r.title, 'T');
    assert.deepEqual(r.questions[0].options, [{ text: 'ja', correct: true, why: '' }, { text: 'nein', correct: false, why: 'weil' }]);
  });
  test('K-PRIM spellings and case', () => {
    for (const head of ['KPRIM', 'K-PRIM', 'kprim', 'K-Prim', 'k-prim']) {
      const r = parseQuiz(`## ${head}: X\n- [x] a\n- [ ] b\n- [ ] c\n- [ ] d\n`);
      assert.equal(r.ok, true, head);
      assert.equal(r.questions[0].type, 'kprim');
    }
    const none = parseQuiz('## KPRIM: X\n- [ ] a\n- [ ] b\n- [ ] c\n- [ ] d\n');
    assert.equal(none.ok, true, 'K-Prim allows 0 true statements');
  });
  test('question text continues on following lines', () => {
    const r = parseQuiz('## MC: Gegeben ist\n$f(x) = x^2$.\nWas gilt?\n\n- [x] $f(2)=4$\n- [ ] $f(2)=2$\n');
    assert.equal(r.ok, true);
    assert.equal(r.questions[0].text, 'Gegeben ist\n$f(x) = x^2$.\nWas gilt?');
  });
  test('line-exact errors, nothing imported', () => {
    const text = [
      '# Probe',            // 1
      '',                   // 2
      '## SC: Zwei richtig', // 3
      '- [x] a',            // 4
      '- [x] b',            // 5
      '## MC: keine',       // 6
      '- [ ] a',            // 7
      '- [ ] b',            // 8
      '## KPRIM: drei',     // 9
      '- [x] a',            // 10
      '- [ ] b',            // 11
      '- [ ] c',            // 12
      '## SC: eine',        // 13
      '- [x] a',            // 14
      '## TF: falsch',      // 15
      '- [x] a',            // 16
    ].join('\n');
    const r = parseQuiz(text);
    assert.equal(r.ok, false);
    assert.equal(r.questions, undefined);
    const msg = (line) => r.errors.filter((e) => e.line === line).map((e) => e.message);
    assert.deepEqual(msg(3), ['SC braucht genau eine richtige Option']);
    assert.deepEqual(msg(6), ['MC braucht mindestens eine richtige Option']);
    assert.match(msg(9)[0], /K-Prim braucht genau 4 Aussagen/);
    assert.match(msg(13)[0], /SC braucht 2–6 Optionen/);
    assert.match(msg(15)[0], /Unbekannter Fragetyp «TF»/);
    assert.deepEqual(r.errors.map((e) => e.line), [...r.errors.map((e) => e.line)].sort((a, b) => a - b));
  });
  test('option limits', () => {
    const opts = (k, right = 1) => Array.from({ length: k }, (_, i) => `- [${i < right ? 'x' : ' '}] o${i}`).join('\n');
    assert.equal(parseQuiz(`## SC: q\n${opts(6)}`).ok, true);
    assert.equal(parseQuiz(`## SC: q\n${opts(7)}`).ok, false);
    assert.equal(parseQuiz(`## SC: q\n${opts(1)}`).ok, false);
    assert.equal(parseQuiz(`## MC: q\n${opts(8, 8)}`).ok, true);
    assert.equal(parseQuiz(`## MC: q\n${opts(9, 2)}`).ok, false);
    assert.equal(parseQuiz(`## KPRIM: q\n${opts(5)}`).ok, false);
  });
  test('structural errors', () => {
    const e = (t) => parseQuiz(t).errors;
    assert.deepEqual(e('- [x] a'), [{ line: 1, message: 'Option ohne Frage: zuerst «## SC: …», «## MC: …» oder «## KPRIM: …»' }]);
    assert.equal(e('## SC: q\n> warum\n- [x] a\n- [ ] b')[0].line, 2);
    assert.match(e('## SC: q\n- [x] a\n  > eins\n  > zwei\n- [ ] b')[0].message, /Nur eine Begründungszeile/);
    assert.equal(e('## SC: q\n- [x] a\nlose Zeile\n- [ ] b')[0].line, 3);
    assert.match(e('## SC: q\n- [x] a\n- [ ] b\n# Titel')[0].message, /Titel/);
    assert.match(e('## SC:\n- [x] a\n- [ ] b')[0].message, /Fragetext fehlt/);
    assert.match(e('## SC: q\n- [x]\n- [ ] b')[0].message, /Option ohne Text/);
    assert.deepEqual(e(''), [{ line: 1, message: 'Keine Fragen gefunden' }]);
    assert.deepEqual(e('# Nur Titel\n\n'), [{ line: 1, message: 'Keine Fragen gefunden' }]);
  });
  test('round trip through formatQuiz', () => {
    const a = parseQuiz(SAMPLE);
    const b = parseQuiz(formatQuiz(a.title, a.questions));
    assert.deepEqual(b, a);
  });
});
