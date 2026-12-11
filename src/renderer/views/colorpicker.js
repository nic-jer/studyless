// Full RGB colour picker (saturation/value plane, hue rail, hex + RGB inputs, presets, randomizer).
import { h } from '../lib/render.js';
import { icon } from './ui.js';
import { burst, springTo, SPRING } from '../lib/motion.js';

export const PRESETS = ['#4F46E5', '#2563EB', '#0EA5E9', '#14B8A6', '#10B981', '#65A30D', '#EAB308', '#F59E0B', '#F97316', '#EF4444', '#F43F5E', '#EC4899', '#D946EF', '#8B5CF6', '#64748B', '#78716C'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  let x = m[1];
  if (x.length === 3) x = x.split('').map((c) => c + c).join('');
  const n = parseInt(x, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
export const rgbToHex = ({ r, g, b }) => `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
export function rgbToHsv({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  let hh = 0;
  if (d) {
    if (max === r) hh = ((g - b) / d) % 6;
    else if (max === g) hh = (b - r) / d + 2;
    else hh = (r - g) / d + 4;
    hh *= 60; if (hh < 0) hh += 360;
  }
  return { h: hh, s: max ? d / max : 0, v: max };
}
export function hsvToRgb({ h: hh, s, v }) {
  const c = v * s; const x = c * (1 - Math.abs(((hh / 60) % 2) - 1)); const m = v - c;
  const [r, g, b] = hh < 60 ? [c, x, 0] : hh < 120 ? [x, c, 0] : hh < 180 ? [0, c, x] : hh < 240 ? [0, x, c] : hh < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}
/** Pleasant random colour: any hue, saturation/value in a range that reads well on light and dark. */
export function randomColor(rng = Math.random) {
  return rgbToHex(hsvToRgb({ h: rng() * 360, s: 0.5 + rng() * 0.38, v: 0.62 + rng() * 0.3 }));
}

/**
 * Inline colour picker. Returns {el, get value(), set value(hex)}.
 * onChange(hex) fires on every change.
 */
export function colorPicker({ value = '#4F46E5', onChange } = {}) {
  let hsv = rgbToHsv(hexToRgb(value) || hexToRgb('#4F46E5'));
  const plane = h('div', { class: 'cp-plane', role: 'slider', tabindex: '0', 'aria-label': 'Sättigung und Helligkeit' });
  const knob = h('span', { class: 'cp-knob' });
  plane.append(knob);
  const hue = h('div', { class: 'cp-hue', role: 'slider', tabindex: '0', 'aria-label': 'Farbton', 'aria-valuemin': '0', 'aria-valuemax': '360' });
  const hueKnob = h('span', { class: 'cp-hue-knob' });
  hue.append(hueKnob);
  const preview = h('span', { class: 'cp-preview' });
  const hexIn = h('input', { class: 'input sm mono cp-hex', type: 'text', maxlength: '7', spellcheck: 'false', 'aria-label': 'Hex-Farbe' });
  const rgbIns = ['R', 'G', 'B'].map((l) => h('input', { class: 'input sm mono cp-rgb', type: 'number', min: '0', max: '255', 'aria-label': l }));
  const dice = h('button', { type: 'button', class: 'btn sm cp-dice', title: 'Zufällige Farbe', 'aria-label': 'Zufällige Farbe' }, icon('dice', 14), 'Zufall');
  const presets = h('div', { class: 'cp-presets' }, PRESETS.map((c) => h('button', { type: 'button', class: 'swatch', style: { '--c': c }, 'aria-label': `Farbe ${c}`, onClick: () => set(c, true) }, icon('check', 12))));

  const el = h('div', { class: 'cp' },
    h('div', { class: 'cp-main' }, plane, hue),
    h('div', { class: 'cp-side' },
      h('div', { class: 'cp-row' }, preview, hexIn, dice),
      h('div', { class: 'cp-row rgb' }, rgbIns.map((inp, i) => h('label', { class: 'cp-rgb-l' }, h('span', null, ['R', 'G', 'B'][i]), inp))),
      presets));

  const hex = () => rgbToHex(hsvToRgb(hsv));
  function paint(skip) {
    const cur = hex();
    const pure = rgbToHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }));
    plane.style.setProperty('--hue', pure);
    knob.style.left = `${hsv.s * 100}%`; knob.style.top = `${(1 - hsv.v) * 100}%`;
    knob.style.setProperty('--c', cur);
    hueKnob.style.left = `${(hsv.h / 360) * 100}%`;
    hueKnob.style.setProperty('--c', pure);
    hue.setAttribute('aria-valuenow', String(Math.round(hsv.h)));
    preview.style.setProperty('--c', cur);
    if (skip !== 'hex') hexIn.value = cur;
    if (skip !== 'rgb') { const rgb = hsvToRgb(hsv); rgbIns[0].value = Math.round(rgb.r); rgbIns[1].value = Math.round(rgb.g); rgbIns[2].value = Math.round(rgb.b); }
    presets.querySelectorAll('.swatch').forEach((b, i) => b.classList.toggle('on', PRESETS[i] === cur));
  }
  function emit() { onChange?.(hex()); }
  function set(hexValue, animate = false) {
    const rgb = hexToRgb(hexValue);
    if (!rgb) return;
    hsv = rgbToHsv(rgb);
    paint(); emit();
    if (animate) springTo(preview, [{ transform: 'scale(.6)' }, { transform: 'scale(1)' }], SPRING, { fill: 'none' });
  }
  function drag(target, onMove) {
    target.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      target.setPointerCapture(e.pointerId);
      target.classList.add('dragging');
      onMove(e);
      const move = (ev) => onMove(ev);
      const up = () => { target.classList.remove('dragging'); target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up); };
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', up);
      target.addEventListener('pointercancel', up);
    });
  }
  drag(plane, (e) => {
    const r = plane.getBoundingClientRect();
    hsv = { ...hsv, s: clamp((e.clientX - r.left) / r.width, 0, 1), v: clamp(1 - (e.clientY - r.top) / r.height, 0, 1) };
    paint(); emit();
  });
  drag(hue, (e) => {
    const r = hue.getBoundingClientRect();
    hsv = { ...hsv, h: clamp((e.clientX - r.left) / r.width, 0, 1) * 359.9 };
    paint(); emit();
  });
  plane.addEventListener('keydown', (e) => {
    const d = e.shiftKey ? 0.1 : 0.02;
    const k = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] }[e.key];
    if (!k) return;
    e.preventDefault(); e.stopPropagation();
    hsv = { ...hsv, s: clamp(hsv.s + k[0], 0, 1), v: clamp(hsv.v + k[1], 0, 1) };
    paint(); emit();
  });
  hue.addEventListener('keydown', (e) => {
    const d = (e.shiftKey ? 30 : 5) * ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key] || 0);
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    hsv = { ...hsv, h: (hsv.h + d + 360) % 360 };
    paint(); emit();
  });
  hexIn.addEventListener('input', () => {
    const v = hexIn.value.startsWith('#') ? hexIn.value : `#${hexIn.value}`;
    const rgb = hexToRgb(v);
    hexIn.classList.toggle('invalid', !rgb && hexIn.value.length >= 4);
    if (rgb && (v.length === 7 || v.length === 4)) { hsv = rgbToHsv(rgb); paint('hex'); emit(); }
  });
  hexIn.addEventListener('blur', () => paint());
  rgbIns.forEach((inp) => inp.addEventListener('input', () => {
    const [r, g, b] = rgbIns.map((x) => clamp(Number(x.value) || 0, 0, 255));
    hsv = rgbToHsv({ r, g, b }); paint('rgb'); emit();
  }));
  dice.addEventListener('click', () => {
    const next = randomColor();
    set(next, true);
    springTo(dice.querySelector('svg'), [{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(200deg) scale(1.25)', offset: 0.5 }, { transform: 'rotate(360deg) scale(1)' }], { ...SPRING, duration: SPRING.duration + 200 }, { fill: 'none' });
    burst(preview, { colors: [next, rgbToHex(hsvToRgb({ ...rgbToHsv(hexToRgb(next)), h: (rgbToHsv(hexToRgb(next)).h + 40) % 360 }))], count: 14, spread: 0.7 });
  });
  paint();
  return {
    el,
    get value() { return hex(); },
    set value(v) { const rgb = hexToRgb(v); if (rgb) { hsv = rgbToHsv(rgb); paint(); } },
    randomize() { dice.click(); },
  };
}

/**
 * Swatches from a palette plus «Eigene»: the last swatch opens the full colour picker below.
 * @returns {{ el: HTMLElement, readonly value: string }}
 */
export function swatchPicker({ palette, value, onChange } = {}) {
  let color = value || palette[0];
  let open = false;
  const row = h('div', { class: 'cal-swatches' });
  const host = h('div', { class: 'swatch-custom-host' });
  const el = h('div', { class: 'swatch-picker' }, row, host);
  let picker = null;
  const custom = () => !palette.some((c) => c.toLowerCase() === color.toLowerCase());
  function paint() {
    row.replaceChildren(...palette.map((c) => h('button', { type: 'button', class: 'accent-swatch', 'aria-label': c, 'aria-pressed': String(c.toLowerCase() === color.toLowerCase()), style: { '--sw': c }, onClick: () => { color = c; open = false; paint(); onChange?.(color); } })),
      h('button', { type: 'button', class: 'accent-swatch swatch-own', title: 'Eigene Farbe', 'aria-label': 'Eigene Farbe', 'aria-pressed': String(custom() || open), style: { '--sw': custom() ? color : 'transparent' }, onClick: () => { open = !open; paint(); } }, custom() ? null : icon('plus', 12)));
    if (open && !picker) picker = colorPicker({ value: color.startsWith('#') ? color : '#4F46E5', onChange: (v) => { color = v; paintOwn(); onChange?.(color); } });
    host.replaceChildren(open && picker ? picker.el : '');
  }
  function paintOwn() {
    const own = row.querySelector('.swatch-own');
    row.querySelectorAll('.accent-swatch:not(.swatch-own)').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    if (own) { own.style.setProperty('--sw', color); own.setAttribute('aria-pressed', 'true'); own.replaceChildren(); }
  }
  paint();
  return { el, get value() { return color; } };
}
