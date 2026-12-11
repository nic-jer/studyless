// Appearance per device (like the theme): interface style, accent colour and Aurora background.
// Kept out of the synced op log. Tokens live in tokens.css; this module only sets data-* attributes and a few variables.
export const ACCENTS = [
  { id: 'emerald', label: 'Smaragd', light: '#0B7A52', dark: '#34D399' },
  { id: 'teal', label: 'Türkis', light: '#08776E', dark: '#4FD6C8' },
  { id: 'cyan', label: 'Cyan', light: '#0A6E8A', dark: '#4FD3EE' },
  { id: 'sky', label: 'Himmel', light: '#0868A8', dark: '#6CC4F5' },
  { id: 'blue', label: 'Blau', light: '#1F62D6', dark: '#6EA6FF' },
  { id: 'indigo', label: 'Indigo', light: '#4B4FD8', dark: '#9496FF' },
  { id: 'violet', label: 'Violett', light: '#6A3FD6', dark: '#B394FF' },
  { id: 'magenta', label: 'Magenta', light: '#A01F8C', dark: '#F28AE0' },
  { id: 'rose', label: 'Rosé', light: '#C2335C', dark: '#FF8FAE' },
  { id: 'red', label: 'Rot', light: '#C02A2E', dark: '#FF8A85' },
  { id: 'orange', label: 'Orange', light: '#B8430F', dark: '#FF9466' },
  { id: 'amber', label: 'Bernstein', light: '#945700', dark: '#F0B44C' },
  { id: 'lime', label: 'Limette', light: '#4D7508', dark: '#A8E05A' },
  { id: 'graphite', label: 'Graphit', light: '#2E2E2E', dark: '#DADADA' },
  { id: 'white', label: 'Weiss', light: '#1A1A1C', dark: '#F4F4F6' },
];
/** The three 3.0 styles. `mode` is the preferred mode on the first switch to the style. */
export const STYLES = [
  { id: 'graphit', label: 'Graphit', text: 'Haarlinien, dicht', mode: 'dark' },
  { id: 'aurora', label: 'Aurora', text: 'Glas über Licht', mode: 'dark' },
  { id: 'bento', label: 'Bento', text: 'Kacheln, grosse Zahlen', mode: 'light' },
];
export const DEFAULT_ACCENT = 'emerald';
export const DEFAULT_STYLE = 'graphit';
const KEY = 'studyless.accent';
const STYLE_KEY = 'studyless.style';
const SEEN_KEY = 'studyless.styleSeen';
const AURORA_KEY = 'studyless.aurora';
const KEY2 = 'studyless.accent2';
const HEX = /^#[0-9a-f]{6}$/i;
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };

/** Preset id, or a custom '#RRGGBB' from the full colour spectrum. */
export function getAccent() {
  const v = read(KEY);
  if (v && HEX.test(v)) return v.toUpperCase();
  return ACCENTS.some((a) => a.id === v) ? v : DEFAULT_ACCENT;
}
export function isCustomAccent(v = getAccent()) { return HEX.test(v); }
export function applyAccent(v = getAccent()) {
  const root = document.documentElement;
  if (HEX.test(v)) { root.dataset.accent = 'custom'; root.style.setProperty('--accent-src', v); }
  else { root.dataset.accent = v; root.style.removeProperty('--accent-src'); }
  notify();
}
export function setAccent(v) {
  if (!HEX.test(v) && !ACCENTS.some((a) => a.id === v)) return;
  write(KEY, v);
  applyAccent(v);
}

/**
 * Secondary accent: 'auto' (neighbour of the primary, same chroma: a white primary keeps everything neutral),
 * a preset id or a custom '#RRGGBB'. Used by Aurora's light, gradients and focus-mode breaks – never a colour of its own.
 */
export function getAccent2() {
  const v = read(KEY2);
  if (v && HEX.test(v)) return v.toUpperCase();
  return ACCENTS.some((a) => a.id === v) ? v : 'auto';
}
export function applyAccent2(v = getAccent2()) {
  const root = document.documentElement; const st = root.style;
  st.removeProperty('--accent2-src'); st.removeProperty('--accent2-pl'); st.removeProperty('--accent2-pd');
  const preset = ACCENTS.find((a) => a.id === v);
  if (HEX.test(v)) { root.dataset.accent2 = 'custom'; st.setProperty('--accent2-src', v); }
  else if (preset) { root.dataset.accent2 = 'preset'; st.setProperty('--accent2-pl', preset.light); st.setProperty('--accent2-pd', preset.dark); }
  else root.dataset.accent2 = 'auto';
  notify();
}
export function setAccent2(v) {
  if (v !== 'auto' && !HEX.test(v) && !ACCENTS.some((a) => a.id === v)) return;
  write(KEY2, v);
  applyAccent2(v);
}

/** Maps any stored value to a 3.0 style: 'aurora' stays Aurora (2.0), everything else becomes Graphit. */
export function migrateStyle(v) {
  if (v === 'aurora' || v === 'bento' || v === 'graphit') return v;
  return DEFAULT_STYLE;
}
export function getStyle() { return migrateStyle(read(STYLE_KEY)); }
export function applyStyle(v = getStyle()) { document.documentElement.dataset.style = v; notify(); }
/**
 * Switch style. Returns the style's preferred mode ('dark' | 'light') when this is the first switch to it on this
 * device, so the caller can apply it unless the user follows the system; otherwise null.
 */
export function setStyle(v) {
  if (!STYLES.some((s) => s.id === v)) return null;
  write(STYLE_KEY, v);
  applyStyle(v);
  let seen = [];
  try { seen = JSON.parse(read(SEEN_KEY) || '[]'); } catch { seen = []; }
  if (seen.includes(v)) return null;
  write(SEEN_KEY, JSON.stringify([...seen, v]));
  return STYLES.find((s) => s.id === v).mode;
}

/** Aurora background: intensity 0–1 (blob opacity), speed = seconds per drift cycle (14–90). */
export const AURORA_DEFAULT = { intensity: 0.55, speed: 28 };
export function getAurora() {
  let v = {};
  try { v = JSON.parse(read(AURORA_KEY) || '{}') || {}; } catch { v = {}; }
  const intensity = Number.isFinite(+v.intensity) ? Math.min(1, Math.max(0, +v.intensity)) : AURORA_DEFAULT.intensity;
  const speed = Number.isFinite(+v.speed) ? Math.min(90, Math.max(14, +v.speed)) : AURORA_DEFAULT.speed;
  return { intensity, speed };
}
export function applyAurora(v = getAurora()) {
  const s = document.documentElement.style;
  s.setProperty('--aurora-intensity', String(v.intensity));
  s.setProperty('--aurora-speed', `${v.speed}s`);
}
export function setAurora(patch) {
  const next = { ...getAurora(), ...patch };
  write(AURORA_KEY, JSON.stringify(next));
  applyAurora(next);
  return next;
}

const subs = new Set();
/** Called after style or accent changes (title bar overlay colour, previews). */
export function onAppearance(fn) { subs.add(fn); return () => subs.delete(fn); }
function notify() { subs.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }

export function applyAppearance() {
  const stored = read(STYLE_KEY);
  if (stored && stored !== migrateStyle(stored)) write(STYLE_KEY, migrateStyle(stored));
  applyStyle(); applyAccent(); applyAccent2(); applyAurora();
}
