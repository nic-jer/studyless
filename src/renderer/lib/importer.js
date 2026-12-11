// Anki-compatible plain-text import (SPEC §7). Pure, no DOM.

const SEPARATORS = ['\t', ';', '|', ','];
const NAMED = {
  tab: '\t', '\\t': '\t', semicolon: ';', pipe: '|', comma: ',', colon: ':', space: ' ',
};

/** Resolve a separator spec (name like 'tab' or a literal char) to a character, or null. */
function resolveSeparator(spec) {
  if (spec == null) return null;
  const s = String(spec);
  if (s === 'auto' || s === '') return null;
  const named = NAMED[s.trim().toLowerCase()];
  if (named) return named;
  return s.length === 1 ? s : null;
}

/** German label of a separator character. */
export function separatorLabel(sep) {
  switch (sep) {
    case '\t': return 'Tab';
    case ';': return 'Semikolon';
    case '|': return '|';
    case ',': return 'Komma';
    case ':': return 'Doppelpunkt';
    case ' ': return 'Leerzeichen';
    default: return String(sep);
  }
}

/**
 * Split text into records of fields. Fields starting with `"` are quoted (`""` = quote,
 * line breaks inside become `<br>`). A quote that never closes is kept literally.
 * @returns {{fields:string[], line:number, raw:string}[]} `line` is the 1-based start line
 */
function tokenize(text, sep, startLine) {
  const records = [];
  const n = text.length;
  let i = 0;
  let line = startLine;
  while (i < n) {
    const recStart = i;
    const recLine = line;
    let extraLines = 0;
    const fields = [];
    for (;;) {
      let value = null;
      if (text[i] === '"') {
        let j = i + 1;
        let buf = '';
        let lines = 0;
        let closed = false;
        while (j < n) {
          const c = text[j];
          if (c === '"') {
            if (text[j + 1] === '"') { buf += '"'; j += 2; continue; }
            closed = true; j++; break;
          }
          if (c === '\r' || c === '\n') {
            if (c === '\r' && text[j + 1] === '\n') j++;
            buf += '<br>'; lines++; j++; continue;
          }
          buf += c; j++;
        }
        if (closed) {
          let tail = ''; // junk after the closing quote is appended leniently
          while (j < n && text[j] !== sep && text[j] !== '\n' && text[j] !== '\r') tail += text[j++];
          value = buf + tail;
          extraLines += lines;
          i = j;
        }
      }
      if (value === null) {
        let j = i;
        while (j < n && text[j] !== sep && text[j] !== '\n' && text[j] !== '\r') j++;
        value = text.slice(i, j);
        i = j;
      }
      fields.push(value.trim());
      if (i < n && text[i] === sep) { i++; continue; }
      break;
    }
    const recEnd = i;
    if (text[i] === '\r') { i++; if (text[i] === '\n') i++; } else if (text[i] === '\n') i++;
    line += 1 + extraLines;
    records.push({ fields, line: recLine, raw: text.slice(recStart, recEnd).trim() });
  }
  return records.filter((r) => r.fields.some((f) => f !== ''));
}

/** Pick the most plausible separator (Tab preferred). */
function detectSeparator(text, startLine) {
  const stats = SEPARATORS.map((sep) => {
    const recs = tokenize(text, sep, startLine);
    return {
      sep, total: recs.length,
      two: recs.filter((r) => r.fields.length === 2).length,
      multi: recs.filter((r) => r.fields.length >= 2).length,
    };
  });
  const tab = stats[0];
  if (tab.total > 0 && tab.multi * 2 >= tab.total) return '\t'; // Tab on most lines wins outright
  let best = stats[0];
  for (const s of stats) {
    if (s.two > best.two || (s.two === best.two && s.two === 0 && s.multi > best.multi)) best = s;
  }
  return best.multi === 0 ? '\t' : best.sep;
}

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Parse Anki-style plain text into cards.
 * @param {string} text
 * @param {{separator?:string}} [opts] 'auto' | 'tab' | 'semicolon' | 'pipe' | 'comma' | literal char
 * @returns {{cards:{front:string,back:string,line:number}[], separator:string,
 *   errors:{line:number,text:string}[], deckHint:string|null,
 *   extraFields:{line:number,count:number}[], html:boolean|null}}
 */
export function parseTxt(text, { separator = 'auto' } = {}) {
  let src = String(text ?? '');
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);

  // --- leading header lines (#separator:…, #html:…, #deck:…, others skipped) ---
  let pos = 0;
  let line = 1;
  let headerSep = null;
  let html = null;
  let deckHint = null;
  while (pos < src.length) {
    let end = pos;
    while (end < src.length && src[end] !== '\n' && src[end] !== '\r') end++;
    const l = src.slice(pos, end).trim();
    if (l !== '' && !l.startsWith('#')) break;
    if (l.startsWith('#')) {
      const m = /^#\s*([A-Za-z_ ]+?)\s*:\s*(.*)$/.exec(l);
      if (m) {
        const key = m[1].toLowerCase();
        const val = m[2].trim();
        if (key === 'separator') headerSep = resolveSeparator(val) ?? (val.length === 1 ? val : null);
        else if (key === 'html') html = val.toLowerCase() === 'true';
        else if (key === 'deck') deckHint = val || null;
      }
    }
    pos = end;
    if (src[pos] === '\r' && src[pos + 1] === '\n') pos += 2; else pos++;
    line++;
  }
  const body = src.slice(pos);

  let sep = resolveSeparator(separator) ?? headerSep ?? detectSeparator(body, line);
  const records = tokenize(body, sep, line);

  const cards = [];
  const errors = [];
  const extraFields = [];
  for (const r of records) {
    if (r.fields.length < 2) { errors.push({ line: r.line, text: r.raw }); continue; }
    let [front, back] = r.fields;
    if (front === '' || back === '') { errors.push({ line: r.line, text: r.raw }); continue; }
    if (r.fields.length > 2) extraFields.push({ line: r.line, count: r.fields.length - 2 });
    if (html === false) { front = escapeHtml(front); back = escapeHtml(back); }
    cards.push({ front, back, line: r.line });
  }
  return { cards, separator: sep, errors, deckHint, extraFields, html };
}

/** Normalize a card field for duplicate checks: strip tags, collapse whitespace, lowercase. */
export function normalizeFront(s) {
  return String(s ?? '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Indices of parsed cards whose normalized front already exists among existing cards.
 * @param {{front:string}[]} parsedCards
 * @param {{front:string}[]} existingCards
 * @returns {Set<number>}
 */
export function findDuplicates(parsedCards, existingCards) {
  const known = new Set((existingCards || []).map((c) => normalizeFront(c.front)));
  const dup = new Set();
  (parsedCards || []).forEach((c, i) => { if (known.has(normalizeFront(c.front))) dup.add(i); });
  return dup;
}
