// Small syntax highlighter for code blocks on cards: <pre><code class="language-c">…</code></pre>.
// No dependency, works offline. tokenize() is pure (tested in Node); highlightIn() only creates text nodes and spans.

const words = (s) => new Set(s.split(' '));
const C_KW = 'auto break case const continue default do else enum extern for goto if inline register return sizeof static struct switch typedef union volatile while NULL';
const C_TY = 'char double float int long short signed unsigned void size_t FILE bool uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t byte boolean String';
const C_STR = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/y;
const C_COM = /\/\/[^\n]*|\/\*[\s\S]*?\*\//y;
const NUM = /\b(?:0x[\da-f]+|0b[01]+|\d+(?:\.\d+)?)[a-z]*\b/iy;
const ASM_NUM = /#-?(?:0x[\da-f]+|0b[01]+|\d+)|\b(?:0x[\da-f]+|0b[01]+|\d+)\b/iy;

const LANGS = {
  c: { com: C_COM, str: C_STR, pre: /^[ \t]*#[ \t]*\w+/y, kw: words(C_KW), ty: words(C_TY) },
  arduino: { com: C_COM, str: C_STR, pre: /^[ \t]*#[ \t]*\w+/y, kw: words(`${C_KW} HIGH LOW INPUT OUTPUT INPUT_PULLUP FALLING RISING CHANGE true false`), ty: words(C_TY) },
  java: { com: C_COM, str: C_STR, meta: /@\w+/y, kw: words('abstract assert break case catch class continue default do else enum extends final finally for if implements import instanceof interface module exports requires new null package private protected public record return static super switch this throw throws try var void while true false'), ty: words('boolean byte char double float int long short String List Object Integer') },
  kotlin: { com: C_COM, str: C_STR, kw: words('plugins dependencies repositories implementation testImplementation id val var fun tasks'), ty: words('') },
  python: { com: /#[^\n]*/y, str: C_STR, kw: words('and as assert break class continue def elif else for from if import in is lambda not or pass return while None True False'), ty: words('int float str list dict set bool len') },
  alloy: { com: /\/\/[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\//y, kw: words('abstract sig extends in fact pred assert fun run check for but var one lone some no all set disj let and or not implies iff always eventually after until else exactly'), ty: words('univ none iden Int') },
  asm: { com: /\/\/[^\n]*|;[^\n]*/y, label: /^[ \t]*[A-Za-z_]\w*:/y, num: ASM_NUM, asm: true },
  bash: { com: /(?<=^|\s)#[^\n]*/y, str: C_STR, kw: words('git gradle ls cd make gcc gdb push pull clone fetch merge commit checkout branch remote add'), ty: words('') },
  make: { com: /#[^\n]*/y, label: /^[\w.$()-]+(?=\s*:)/y, meta: /\$[@^<*]|\$\(\w+\)/y, kw: words('gcc rm'), ty: words('') },
  yaml: { com: /#[^\n]*/y, str: C_STR, label: /^[ \t]*(?:- )?[\w-]+(?=:)/y, kw: words(''), ty: words('') },
  prolog: { com: /%[^\n]*/y, str: C_STR, kw: words(''), ty: words('') },
};
const ALIAS = { legv8: 'asm', avr: 'asm', arm: 'asm', cpp: 'c', h: 'c', py: 'python', sh: 'bash', shell: 'bash', makefile: 'make', yml: 'yaml', kts: 'kotlin', als: 'alloy' };
const REGISTER = /^(?:[XWSDxwsd]\d{1,2}|[Rr]\d{1,2}|XZR|WZR|SP|FP|LR|PC|SREG|DDR[A-D]|PORT[A-D]|PIN[A-D])$/;
const MNEMONIC = /[ \t]*(?:B\.[A-Za-z]{2}|[A-Za-z]{1,7})\b/y;

const langOf = (name) => { const n = String(name || '').toLowerCase(); return LANGS[ALIAS[n] || n] || null; };

/**
 * Split code into tokens. The joined `text` of all tokens is always exactly `code`.
 * @returns {{text:string, type:''|'com'|'str'|'num'|'kw'|'ty'|'fn'|'reg'|'lab'|'meta'}[]}
 */
export function tokenize(code, lang) {
  const src = String(code ?? '');
  const L = langOf(lang);
  if (!L) return src ? [{ text: src, type: '' }] : [];
  const out = [];
  const push = (text, type) => {
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text; else out.push({ text, type });
  };
  const at = (re, i) => { if (!re) return null; re.lastIndex = i; const m = re.exec(src); return m && m[0] ? m[0] : null; };
  let i = 0;
  let mnemonic = true; // asm: the next word is the instruction
  while (i < src.length) {
    const bol = i === 0 || src[i - 1] === '\n';
    if (bol) mnemonic = true;
    let m;
    if ((m = at(L.com, i))) { push(m, 'com'); i += m.length; continue; }
    if (bol && L.pre && (m = at(new RegExp(L.pre.source.slice(1), 'y'), i))) { push(m, 'meta'); i += m.length; continue; }
    if (bol && L.label && (m = at(new RegExp(L.label.source.slice(1), L.label.flags), i))) { push(m, 'lab'); i += m.length; continue; }
    if ((m = at(L.str, i))) { push(m, 'str'); i += m.length; continue; }
    if ((m = at(L.meta, i))) { push(m, 'meta'); i += m.length; continue; }
    if (L.asm && mnemonic && (m = at(MNEMONIC, i))) { push(m, 'kw'); i += m.length; mnemonic = false; continue; }
    if ((m = at(L.num || NUM, i))) { push(m, 'num'); i += m.length; continue; }
    if ((m = at(/[A-Za-z_]\w*/y, i))) {
      let type = '';
      if (L.asm) type = REGISTER.test(m) ? 'reg' : '';
      else if (L.kw.has(m)) type = 'kw';
      else if (L.ty.has(m)) type = 'ty';
      else if (/^\s*\(/.test(src.slice(i + m.length, i + m.length + 4))) type = 'fn';
      push(m, type); i += m.length; continue;
    }
    push(src[i], ''); i++;
  }
  return out;
}

/** Language name from a class attribute such as "language-c", or ''. */
export function languageOf(cls) {
  const m = /(?:^|\s)language-([a-z0-9]{1,16})(?:\s|$)/i.exec(String(cls || ''));
  return m ? m[1].toLowerCase() : '';
}

/** Text of a node with <br> as line break. */
function codeText(node) {
  let t = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) t += n.nodeValue;
    else if (n.nodeName === 'BR') t += '\n';
    else if (n.nodeType === 1) t += codeText(n);
  }
  return t;
}

/** Highlight every <pre> with a language class inside `el` (DOM only, no HTML strings). */
export function highlightIn(el) {
  for (const pre of el.querySelectorAll('pre')) {
    const code = pre.querySelector('code') || pre;
    const lang = languageOf(code.className) || languageOf(pre.className);
    if (!lang) continue;
    const tokens = tokenize(codeText(code).replace(/ /g, ' ').replace(/^\n+|\s+$/g, ''), lang);
    code.textContent = '';
    for (const t of tokens) {
      if (!t.type) { code.appendChild(document.createTextNode(t.text)); continue; }
      const span = document.createElement('span');
      span.className = `tok-${t.type}`;
      span.textContent = t.text;
      code.appendChild(span);
    }
  }
  return el;
}
