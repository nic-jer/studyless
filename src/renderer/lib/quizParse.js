// Quiz upload parser (.md / .txt). Format (docs: Studyless - Quiz-Format):
//   # Titel                      optional, first content line; otherwise the file name
//   ## SC: Frage?                type SC | MC | KPRIM (also K-PRIM), case-insensitive; text may continue on following lines
//   - [x] richtig                "- [x]" correct, "- [ ]" wrong; "*" instead of "-" allowed
//     > Begründung               optional, one line, directly below an option
// Rules: SC 2–6 options with exactly one correct; MC 2–8 options with at least one correct; KPRIM exactly 4 statements.
// Errors are reported per line; with any error nothing is imported. Pure module (no DOM), used by views/quiz.js.

export const QUIZ_LIMITS = { sc: [2, 6], mc: [2, 8], kprim: [4, 4] };
const TYPE_LABEL = { sc: 'SC', mc: 'MC', kprim: 'K-Prim' };
/** Serialized questions must fit into one sync operation (quizzes.questions ≤ 225 000 characters, op ≤ 250 000 bytes). */
export const MAX_QUESTIONS_BYTES = 200_000;
const MAX_QUESTIONS = 500;

const HEAD = /^##(?!#)\s*(.*)$/;
const TYPED = /^(SC|MC|K-?PRIM)\s*:\s*(.*)$/i;
const OPTION = /^[-*]\s*\[\s*([xX ]?)\s*\]\s*(.*)$/;
const WHY = /^>\s?(.*)$/;
const TITLE = /^#(?!#)\s*(.*)$/;

function titleFromFilename(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/\.(md|markdown|txt|text)$/i, '').trim();
  return base;
}

const byteLength = (s) => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : Buffer.byteLength(s, 'utf8'));

/**
 * Parse an uploaded quiz.
 * @param {string} text
 * @param {{filename?: string}} [opts]
 * @returns {{ok: true, title: string, questions: object[]} | {ok: false, errors: {line: number, message: string}[]}}
 */
export function parseQuiz(text, { filename = '' } = {}) {
  const lines = String(text ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const errors = [];
  const err = (line, message) => { if (errors.length < 50) errors.push({ line, message }); };
  const questions = [];
  let title = '';
  let sawContent = false;
  let q = null;      // current question being built
  let last = null;   // last option of the current question (for "> Begründung")

  const finish = () => {
    if (!q) return;
    if (q.broken) { q = null; last = null; return; }
    const [min, max] = QUIZ_LIMITS[q.type];
    const label = TYPE_LABEL[q.type];
    const right = q.options.filter((o) => o.correct).length;
    q.text = q.text.trim();
    if (!q.text) err(q.line, `${label}: Fragetext fehlt`);
    if (q.type === 'kprim') {
      if (q.options.length !== 4) err(q.line, `K-Prim braucht genau 4 Aussagen (${q.options.length} gefunden)`);
    } else if (q.options.length < min || q.options.length > max) {
      err(q.line, `${label} braucht ${min}–${max} Optionen (${q.options.length} gefunden)`);
    }
    if (q.type === 'sc' && q.options.length && right !== 1) err(q.line, 'SC braucht genau eine richtige Option');
    if (q.type === 'mc' && q.options.length && right < 1) err(q.line, 'MC braucht mindestens eine richtige Option');
    questions.push({ id: `q${questions.length + 1}`, type: q.type, text: q.text, options: q.options.map(({ text: t, correct, why }) => ({ text: t, correct, why })), sources: [] });
    q = null; last = null;
  };

  lines.forEach((raw, i) => {
    const n = i + 1;
    const line = raw.replace(/\t/g, '    ').replace(/\s+$/, '');
    const s = line.trim();
    if (!s) return;
    const first = !sawContent;
    sawContent = true;

    const head = HEAD.exec(s);
    if (head) {
      finish();
      const typed = TYPED.exec(head[1].trim());
      if (!typed) {
        const word = head[1].split(':')[0].trim();
        err(n, word ? `Unbekannter Fragetyp «${word.slice(0, 20)}» (SC, MC oder KPRIM)` : 'Fragetyp fehlt (SC, MC oder KPRIM)');
        q = { type: 'sc', text: 'x', options: [], line: n, broken: true };
        return;
      }
      const kind = typed[1].toLowerCase().replace('-', '');
      q = { type: kind === 'kprim' ? 'kprim' : kind, text: typed[2].trim(), options: [], line: n };
      return;
    }
    const title1 = TITLE.exec(s);
    if (title1) {
      if (first) { title = title1[1].trim(); return; }
      err(n, 'Titel «# …» nur in der ersten Zeile');
      return;
    }
    const opt = OPTION.exec(s);
    if (opt) {
      if (!q) { err(n, 'Option ohne Frage: zuerst «## SC: …», «## MC: …» oder «## KPRIM: …»'); return; }
      const t = opt[2].trim();
      if (!t) err(n, 'Option ohne Text');
      last = { text: t, correct: opt[1].toLowerCase() === 'x', why: '', whyLine: 0 };
      q.options.push(last);
      return;
    }
    const why = WHY.exec(s);
    if (why) {
      if (!q || !last) { err(n, 'Begründung «>» muss direkt unter einer Option stehen'); return; }
      if (last.whyLine) { err(n, 'Nur eine Begründungszeile pro Option'); return; }
      last.why = why[1].trim();
      last.whyLine = n;
      return;
    }
    if (q && !q.options.length) { q.text += (q.text ? '\n' : '') + s; return; }
    if (q && q.broken) return;
    if (!q) { err(n, 'Erwartet «## SC: …», «## MC: …» oder «## KPRIM: …»'); return; }
    err(n, 'Erwartet Option «- [x] …» oder «- [ ] …»');
  });
  finish();

  if (!questions.length && !errors.length) err(1, 'Keine Fragen gefunden');
  if (questions.length > MAX_QUESTIONS) err(1, `Höchstens ${MAX_QUESTIONS} Fragen`);
  if (!errors.length && byteLength(JSON.stringify(questions)) > MAX_QUESTIONS_BYTES) err(1, 'Quiz zu gross');
  if (errors.length) return { ok: false, errors: errors.sort((a, b) => a.line - b.line) };
  return { ok: true, title: (title || titleFromFilename(filename) || 'Quiz').slice(0, 240), questions };
}

/** Serialize questions back into the upload format (export / round-trip). */
export function formatQuiz(title, questions) {
  const out = [];
  if (title) out.push(`# ${title}`, '');
  for (const q of questions) {
    out.push(`## ${TYPE_LABEL[q.type] === 'K-Prim' ? 'KPRIM' : TYPE_LABEL[q.type]}: ${q.text}`);
    for (const o of q.options) {
      out.push(`- [${o.correct ? 'x' : ' '}] ${o.text}`);
      if (o.why) out.push(`  > ${o.why}`);
    }
    out.push('');
  }
  return out.join('\n');
}
