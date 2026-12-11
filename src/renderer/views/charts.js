// Small SVG chart kit: bars (single/stacked), rings, heatmap, tooltips. Thin marks, rounded data ends, recessive grid.
import { h } from '../lib/render.js';
import { uiZoom } from '../lib/motion.js';

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  kids.forEach((k) => k && el.append(k));
  return el;
}
const stext = (x, y, t, anchor = 'middle', cls = '') => { const e = svg('text', { x, y, 'text-anchor': anchor, class: cls }); e.textContent = t; return e; };

// ---------------------------------------------------------------- tooltip
let tip = null;
function tooltip() {
  if (!tip) { tip = h('div', { class: 'chart-tip', role: 'tooltip' }); document.body.append(tip); }
  return tip;
}
export function showTip(e, content) {
  const t = tooltip();
  t.replaceChildren(...(Array.isArray(content) ? content : [content]));
  t.classList.add('on');
  const pad = 14;
  const r = t.getBoundingClientRect();
  let x = e.clientX + pad; let y = e.clientY - r.height - pad;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - pad;
  if (y < 8) y = e.clientY + pad;
  const z = uiZoom();
  t.style.transform = `translate(${x / z}px, ${y / z}px)`;
}
export function hideTip() { tip?.classList.remove('on'); }
/** Tooltip body: title + rows [{color,label,value}] */
export function tipBody(title, rows = []) {
  return [h('b', null, title), ...rows.map((r) => h('div', { class: 'tip-row' }, r.color ? h('span', { class: 'dot', style: { '--c': r.color } }) : null, h('span', { class: 'grow' }, r.label), h('span', { class: 'tnum' }, String(r.value))))];
}
function hover(el, fn) {
  el.addEventListener('pointermove', (e) => showTip(e, fn()));
  el.addEventListener('pointerleave', hideTip);
}

function nice(max) {
  if (max <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= max) return m * p;
  return max;
}

/**
 * Bar chart. items: [{label, title?, value?, segs:[{n, color, label}]}] (one seg = single series; value overrides the tooltip number).
 * opts: {height, W, xLabels:[[i,text]], highlight: index, onClick(i)}
 */
export function bars(items, { height = 160, W = 600, xLabels = [], highlight = -1, onClick, unit = '' } = {}) {
  const padL = 30; const padB = 22; const padT = 10;
  const totals = items.map((it) => it.segs.reduce((s, x) => s + x.n, 0));
  const top = nice(Math.max(1, ...totals));
  const n = items.length; const slot = (W - padL) / n; const gap = Math.max(2, Math.min(8, slot * 0.28));
  const bw = Math.max(2, slot - gap);
  const ph = height - padB - padT;
  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${height}`, role: 'img' });
  [0, 0.5, 1].forEach((f) => {
    const y = padT + ph - f * ph;
    root.append(svg('line', { class: f ? 'grid' : 'axis', x1: padL, x2: W, y1: y, y2: y }), stext(padL - 8, y + 3.5, String(Math.round(top * f)), 'end'));
  });
  items.forEach((it, i) => {
    const x = padL + i * slot + gap / 2;
    const g = svg('g', { class: `b ${i === highlight ? 'hl' : ''}`, style: `--i:${i}` });
    g.append(svg('rect', { class: 'hit', x: x - gap / 2, y: padT, width: slot, height: ph }));
    let y = padT + ph;
    const segs = it.segs.filter((s) => s.n > 0);
    segs.forEach((s, k) => {
      const hh = Math.max(1.5, (s.n / top) * ph - (k ? 2 : 0));
      y -= hh + (k ? 2 : 0);
      const isTop = k === segs.length - 1;
      const r = Math.min(4, bw / 2);
      if (isTop) g.append(svg('path', { class: 'bar-r', fill: s.color, d: `M${x},${y + hh} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${y + hh} Z` }));
      else g.append(svg('rect', { class: 'bar-r', fill: s.color, x, y, width: bw, height: hh }));
    });
    hover(g, () => tipBody(it.title || it.label, it.segs.length > 1 ? it.segs.map((s) => ({ color: s.color, label: s.label, value: s.n })) : [{ label: it.segs[0]?.label || unit, value: it.value ?? totals[i] }]));
    if (onClick) g.addEventListener('click', () => onClick(i));
    root.append(g);
  });
  xLabels.forEach(([i, t]) => root.append(stext(padL + i * slot + slot / 2, height - 5, t)));
  return root;
}

/** Progress ring (0..1). */
export function ring(value, { size = 56, stroke = 6, color = 'var(--accent)', label = null } = {}) {
  const r = (size - stroke) / 2; const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value || 0));
  const el = svg('svg', { class: 'ring', width: size, height: size, viewBox: `0 0 ${size} ${size}` },
    svg('circle', { class: 'ring-track', cx: size / 2, cy: size / 2, r, 'stroke-width': stroke, fill: 'none' }),
    svg('circle', { class: 'ring-val', cx: size / 2, cy: size / 2, r, 'stroke-width': stroke, fill: 'none', stroke: color, 'stroke-linecap': 'round', 'stroke-dasharray': `${c}`, 'stroke-dashoffset': `${c * (1 - v)}`, style: `--c0:${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }));
  if (label !== null) el.append(stext(size / 2, size / 2 + 4, label, 'middle', 'ring-label'));
  return el;
}

/** GitHub-style heatmap. days: [{day, ms, count}] oldest→newest; weeks columns, Mo..So rows. */
export function heatmap(days, { cell = 16, gap = 4, label = (d) => '', onClick, value = (d) => d.count, rows = (d) => [{ label: 'Wiederholungen', value: d.count }] } = {}) {
  if (!days.length) return svg('svg');
  const first = new Date(days[0].ms);
  const lead = (first.getDay() + 6) % 7;
  const cols = Math.ceil((days.length + lead) / 7);
  const max = Math.max(1, ...days.map(value));
  const W = cols * (cell + gap) + 26; const H = 7 * (cell + gap) + 18;
  const root = svg('svg', { class: 'chart heat', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' });
  ['Mo', '', 'Mi', '', 'Fr', '', ''].forEach((t, r) => t && root.append(stext(0, 18 + r * (cell + gap) + cell - 3, t, 'start')));
  let lastMonth = -1; let lastCol = -9;
  days.forEach((d, i) => {
    const k = i + lead; const col = Math.floor(k / 7); const row = k % 7;
    const x = 26 + col * (cell + gap); const y = 18 + row * (cell + gap);
    const m = new Date(d.ms).getMonth();
    if (row === 0 && m !== lastMonth && col - lastCol >= 3) { lastMonth = m; lastCol = col; root.append(stext(x, 10, ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'][m], 'start')); }
    const v = value(d);
    const lvl = v ? Math.min(4, 1 + Math.floor((v / max) * 3.999)) : 0;
    const rect = svg('rect', { class: `hc l${lvl}`, x, y, width: cell, height: cell, rx: 3, style: `--i:${col}` });
    hover(rect, () => tipBody(label(d), rows(d)));
    if (onClick) rect.addEventListener('click', () => onClick(d));
    root.append(rect);
  });
  return root;
}

/** Horizontal stacked share bar with legend. parts: [{label, n, color}] */
export function shareBar(parts) {
  const total = parts.reduce((s, p) => s + p.n, 0) || 1;
  const bar = h('div', { class: 'state-bar' }, parts.filter((p) => p.n).map((p) => {
    const seg = h('span', { style: { width: `${(p.n / total) * 100}%`, '--c': p.color } });
    seg.addEventListener('pointermove', (e) => showTip(e, tipBody(p.label, [{ label: 'Anteil', value: `${Math.round((p.n / total) * 100)} %` }, { label: 'Anzahl', value: p.n }])));
    seg.addEventListener('pointerleave', hideTip);
    return seg;
  }));
  const legend = h('div', { class: 'legend' }, parts.map((p) => h('span', null, h('span', { class: 'dot', style: { '--c': p.color } }), `${p.label} `, h('b', { class: 'tnum' }, String(p.n)))));
  return h('div', { class: 'share' }, bar, legend);
}

/**
 * Line chart for shares (0..1) over time. series: [{label, points:[{x, y, title?}], accent?}] – x is any increasing number
 * (e.g. ms). Monochrome: every line in --st-line, the accent series in the accent; dots on the points, the last one filled.
 * opts: {height, W, xLabels:[[x, text]], yTicks:[0, .5, 1], fmt(y), xMin, xMax}
 */
export function lineChart(series, { height = 180, W = 600, xLabels = [], yTicks = [0, 0.5, 1], fmt = (y) => `${Math.round(y * 100)} %`, xMin, xMax } = {}) {
  const padL = 40; const padR = 12; const padB = 22; const padT = 10;
  const xs = series.flatMap((s) => s.points.map((p) => p.x));
  const x0 = xMin ?? Math.min(...xs); const x1 = xMax ?? Math.max(...xs);
  const span = Math.max(1, x1 - x0);
  const ph = height - padB - padT; const pw = W - padL - padR;
  const X = (x) => padL + ((x - x0) / span) * pw;
  const Y = (y) => padT + ph - Math.max(0, Math.min(1, y)) * ph;
  const root = svg('svg', { class: 'chart line-chart', viewBox: `0 0 ${W} ${height}`, role: 'img' });
  yTicks.forEach((t) => root.append(svg('line', { class: t ? 'grid' : 'axis', x1: padL, x2: W - padR, y1: Y(t), y2: Y(t) }), stext(padL - 8, Y(t) + 3.5, fmt(t), 'end')));
  xLabels.forEach(([x, t], i) => root.append(stext(X(x), height - 5, t, i === 0 && X(x) < padL + 20 ? 'start' : i === xLabels.length - 1 && X(x) > W - padR - 20 ? 'end' : 'middle')));
  series.forEach((s, si) => {
    const pts = s.points;
    if (!pts.length) return;
    const g = svg('g', { class: `ln${s.accent ? ' accent' : ''}`, style: `--i:${si}` });
    if (pts.length > 1) g.append(svg('path', { class: 'ln-path', d: pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ') }));
    pts.forEach((p, i) => {
      const dotEl = svg('circle', { class: `ln-dot${i === pts.length - 1 ? ' last' : ''}`, cx: X(p.x), cy: Y(p.y), r: i === pts.length - 1 ? 3.5 : 2.5 });
      const hit = svg('circle', { class: 'hit', cx: X(p.x), cy: Y(p.y), r: 10 });
      hover(hit, () => tipBody(p.title || s.label, [{ label: s.label, value: fmt(p.y) }]));
      g.append(dotEl, hit);
    });
    root.append(g);
  });
  return root;
}

/** Tiny line (0..1 values) without axes, for table rows. */
export function sparkline(values, { W = 120, height = 28, accentLast = true } = {}) {
  const root = svg('svg', { class: 'spark', viewBox: `0 0 ${W} ${height}`, width: W, height, 'aria-hidden': 'true' });
  if (!values.length) return root;
  const X = (i) => (values.length === 1 ? W / 2 : 3 + (i / (values.length - 1)) * (W - 6));
  const Y = (v) => 3 + (1 - Math.max(0, Math.min(1, v))) * (height - 6);
  if (values.length > 1) root.append(svg('path', { class: 'sp-path', d: values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ') }));
  if (accentLast) root.append(svg('circle', { class: 'sp-dot', cx: X(values.length - 1), cy: Y(values[values.length - 1]), r: 2.5 }));
  return root;
}
