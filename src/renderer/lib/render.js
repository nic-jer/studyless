// DOM helper + sanitising renderer for card fields (HTML + KaTeX + highlighted code + images).
import { highlightIn, languageOf } from './highlight.js';

/** Escape text for use inside HTML. */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Tiny hyperscript helper. h('div', {class:'x', onClick:fn, style:{color:'red'}}, 'text', child…)
 * Strings become text nodes (never HTML), arrays are flattened, null/false are skipped.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  let late = null;
  if (attrs && typeof attrs === 'object' && !(attrs instanceof Node) && !Array.isArray(attrs)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class' || k === 'className') el.className = v;
      else if (k === 'style') {
        if (typeof v === 'string') el.style.cssText = v;
        else for (const [p, val] of Object.entries(v)) { if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val; }
      } else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' || k === 'checked' || k === 'selected') late = Object.assign(late || {}, { [k]: v });
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  } else if (attrs !== undefined && attrs !== null) children.unshift(attrs);
  appendAll(el, children);
  if (late) for (const [k, v] of Object.entries(late)) el[k] = v;
  return el;
}

function appendAll(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false || c === true) continue;
    if (Array.isArray(c)) appendAll(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

/** Replace the children of `el`. */
export function mount(el, ...children) {
  el.textContent = '';
  appendAll(el, children);
  return el;
}

// ---------------------------------------------------------------------------
// Sanitiser
// ---------------------------------------------------------------------------
const ALLOWED = new Set('b i u em strong br p div span ul ol li sub sup code pre img table thead tbody tfoot tr td th'.split(' '));
const DROP = new Set('script style iframe object embed link meta noscript template svg math form input button textarea select head title base audio video source canvas frame frameset applet'.split(' '));
const STYLE_PROPS = new Set(['color', 'background-color', 'font-weight', 'font-style', 'text-decoration', 'font-size']);

function cleanStyle(css) {
  const out = [];
  for (const decl of String(css).split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const val = decl.slice(i + 1).trim();
    if (!STYLE_PROPS.has(prop)) continue;
    if (/[\\@<>{}]|url\(|expression|javascript/i.test(val)) continue;
    if (prop === 'font-size' && !/^\d+(\.\d+)?(px|em|rem|%|pt)$/.test(val)) continue;
    out.push(`${prop}:${val}`);
  }
  return out.join(';');
}

function cleanNode(node, outParent) {
  for (const n of Array.from(node.childNodes)) {
    if (n.nodeType === 3) { outParent.appendChild(document.createTextNode(n.nodeValue)); continue; }
    if (n.nodeType !== 1) continue;
    const tag = n.nodeName.toLowerCase();
    if (DROP.has(tag)) continue;
    if (!ALLOWED.has(tag)) { cleanNode(n, outParent); continue; } // unwrap unknown tags
    if (tag === 'img') {
      const src = n.getAttribute('src') || '';
      if (!/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(src)) continue;
      const img = document.createElement('img');
      img.setAttribute('src', src);
      const alt = n.getAttribute('alt');
      if (alt) img.setAttribute('alt', alt);
      // line drawings (dark strokes on white): adapted to the dark theme by CSS
      if (/(?:^|\s)diagram(?:\s|$)/.test(n.getAttribute('class') || '')) img.className = 'diagram';
      outParent.appendChild(img);
      continue;
    }
    const el = document.createElement(tag);
    if (tag === 'span') {
      const st = n.getAttribute('style');
      if (st) { const c = cleanStyle(st); if (c) el.setAttribute('style', c); }
    }
    if (tag === 'pre' || tag === 'code') {
      const lang = languageOf(n.getAttribute('class'));
      if (lang) el.className = `language-${lang}`;
    }
    if (tag === 'table' && /(?:^|\s)truth(?:\s|$)/.test(n.getAttribute('class') || '')) el.className = 'truth';
    cleanNode(n, el);
    outParent.appendChild(el);
  }
}

const TAG_RE = /<\/?(?:b|i|u|em|strong|br|p|div|span|sub|sup|code|pre|ul|ol|li|img|table|thead|tbody|tfoot|tr|td|th)\b[^>]*>/gi;
const MATH_RE = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?=\S)[^$\n]+?(?<=\S)\$/g;

/** Inside math regions a lone "<" (e.g. $a<b$) must not start an HTML tag. */
function protectMath(html) {
  return html.replace(MATH_RE, (m) => {
    const keep = [];
    const masked = m.replace(TAG_RE, (t) => { keep.push(t); return `\u0000${keep.length - 1}\u0000`; });
    return masked.replace(/</g, '&lt;').replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  });
}

/** Sanitise card HTML into a DocumentFragment (allowlist; no scripts/handlers). */
export function sanitizeToFragment(html) {
  const doc = new DOMParser().parseFromString(`<body>${protectMath(String(html ?? ''))}`, 'text/html');
  const frag = document.createDocumentFragment();
  cleanNode(doc.body, frag);
  return frag;
}

export function sanitizeHtml(html) {
  const div = document.createElement('div');
  div.appendChild(sanitizeToFragment(html));
  return div.innerHTML;
}

const MATH_OPTS = {
  delimiters: [
    { left: '$$', right: '$$', display: true },
    { left: '\\[', right: '\\]', display: true },
    { left: '\\(', right: '\\)', display: false },
    { left: '$', right: '$', display: false },
  ],
  throwOnError: false,
  ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
};

export function renderMath(el) {
  try { if (typeof window.renderMathInElement === 'function') window.renderMathInElement(el, MATH_OPTS); } catch { /* ignore */ }
  return el;
}

/** Render a card field (sanitised HTML + math) into `el`. */
export function renderCardField(el, html) {
  el.textContent = '';
  el.appendChild(sanitizeToFragment(html));
  renderMath(el);
  highlightIn(el);
  return el;
}

/** Full-size view of a card image; any key or click closes it (keys do not reach the session underneath). */
export function openImage(src, alt = '', diagram = false) {
  const img = h('img', { src, alt, class: diagram ? 'diagram' : '' });
  const box = h('div', { class: 'img-zoom', role: 'dialog', 'aria-modal': 'true', 'aria-label': alt || 'Bild' }, img);
  const close = () => { window.removeEventListener('keydown', onKey, true); box.remove(); };
  const onKey = (e) => {
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    e.preventDefault(); e.stopImmediatePropagation(); close();
  };
  window.addEventListener('keydown', onKey, true);
  box.addEventListener('click', close);
  document.body.appendChild(box);
}

/** Element showing a rendered card field. */
export function cardField(html, cls = '') {
  const el = renderCardField(h('div', { class: `cardtext ${cls}` }), html);
  for (const img of el.querySelectorAll('img')) {
    img.classList.add('zoomable');
    img.addEventListener('click', (e) => { e.stopPropagation(); openImage(img.src, img.alt, img.classList.contains('diagram')); });
  }
  return el;
}

/** Plain text of card HTML (math source kept as written). */
export function plainText(html, max = 0) {
  const frag = sanitizeToFragment(String(html ?? '').replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li)>/gi, ' '));
  const div = document.createElement('div');
  div.appendChild(frag);
  let t = (div.textContent || '').replace(/\s+/g, ' ').trim();
  if (max && t.length > max) t = `${t.slice(0, max - 1)}…`;
  return t;
}

/** HTML -> text for editing in a textarea (<br> becomes newline). */
export function htmlToEditable(html) {
  return String(html ?? '').replace(/<br\s*\/?>/gi, '\n');
}
/** Text from a textarea -> stored HTML (newline becomes <br>). */
export function editableToHtml(text) {
  return String(text ?? '').trim().replace(/\r?\n/g, '<br>');
}

// ---- platform helpers
export const platform = (typeof window !== 'undefined' && window.api && window.api.platform) || (typeof location !== 'undefined' ? new URLSearchParams(location.search).get('platform') : null) || 'web';
export const isMac = platform === 'darwin';
export function modKey() { return isMac ? '\u2318' : 'Ctrl'; }
/** shortcut('K') -> '\u2318K' on Mac, 'Ctrl K' elsewhere; shortcut('Enter','+') -> 'Ctrl + Enter'. */
export function shortcut(key, sep = ' ') { return isMac ? modKey() + key : modKey() + sep + key; }
/** True when the platform modifier (Cmd on macOS, Ctrl elsewhere) is held. */
export function isMod(e) { return isMac ? e.metaKey : e.ctrlKey; }
