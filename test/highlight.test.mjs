import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, languageOf } from '../src/renderer/lib/highlight.js';

const join = (t) => t.map((x) => x.text).join('');
const has = (t, text, type) => assert.ok(t.some((x) => x.text.trim() === text && x.type === type), `${text} should be ${type}: ${JSON.stringify(t)}`);

test('tokens always add up to the source', () => {
  const samples = {
    c: '#include <stdio.h>\nint *p = &b; /* x */ // y\nprintf("%d\n", *p); char c = \'\0\';',
    asm: 'Loop: LSL X10, X22, #3\n  B.LE Exit // skip\nMOVZ X9, #255, LSL 16\nsbi DDRB, 5',
    make: 'main: main.o util.o\n\tgcc -o $@ $^', alloy: "sig Node { next: one Node }\nfact { always s.loc' != s.loc }",
    java: '@Test void t() { assertEquals(1, x); }', python: 'while x != y:\n    x -= y', yaml: 'on: [push]\njobs:\n  - uses: a', unknown: 'x < y',
  };
  for (const [lang, code] of Object.entries(samples)) assert.equal(join(tokenize(code, lang)), code, lang);
});
test('C: keywords, types, strings, calls and preprocessor', () => {
  const t = tokenize('#define N 3\nint main(void) { return f("a"); }', 'c');
  has(t, '#define', 'meta'); has(t, 'int', 'ty'); has(t, 'return', 'kw'); has(t, '"a"', 'str'); has(t, 'f', 'fn'); has(t, '3', 'num');
});
test('LEGv8: label, instruction, registers and immediates', () => {
  const t = tokenize('Loop: ADDI X1, XZR, #-1 // c\nB.LE Loop', 'legv8');
  has(t, 'Loop:', 'lab'); has(t, 'ADDI', 'kw'); has(t, 'X1', 'reg'); has(t, 'XZR', 'reg'); has(t, '#-1', 'num'); has(t, '// c', 'com'); has(t, 'B.LE', 'kw');
});
test('languageOf accepts only plain language classes', () => {
  assert.equal(languageOf('language-C'), 'c');
  assert.equal(languageOf('x language-legv8 y'), 'legv8');
  assert.equal(languageOf('language-"><img'), '');
  assert.equal(languageOf(''), '');
});
