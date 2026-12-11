// Wochenplan blocks: validation and drag geometry (pure, no DOM, no store).
export const BLOCK_FIELDS = ['title', 'day', 'startTime', 'endTime', 'color', 'until'];
export const BLOCK_DEFAULTS = { title: '', day: 1, startTime: '09:00', endTime: '10:00', color: '#5458E8', until: '' };
export const STEP = 15; // minutes a dragged block snaps to
export const LAST_MINUTE = 23 * 60 + 59;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const pad = (n) => String(n).padStart(2, '0');
export const toTime = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const toMinutes = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  try { return new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s; } catch { return false; }
}

/** Only the fields that exist in the shared log (anything else would be rejected by the operation log). */
export const pickBlock = (b) => Object.fromEntries(BLOCK_FIELDS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));

/** Normalise and validate a complete block. Throws an Error with a user-readable message. */
export function normBlock(input) {
  const b = pickBlock({ ...BLOCK_DEFAULTS, ...input });
  b.title = String(b.title ?? '').trim().slice(0, 240);
  b.day = Number(b.day);
  b.until = b.until || '';
  if (!b.title) throw new Error('Bitte eine Bezeichnung eingeben.');
  if (!Number.isInteger(b.day) || b.day < 0 || b.day > 6) throw new Error('Ungültiger Wochentag.');
  if (!HHMM.test(b.startTime) || !HHMM.test(b.endTime)) throw new Error('Bitte Beginn und Ende als Uhrzeit angeben.');
  if (b.endTime <= b.startTime) throw new Error('Das Ende muss nach dem Beginn liegen.');
  if (b.until && !validDate(b.until)) throw new Error('Ungültiges Datum bei „Gültig bis“.');
  if (!/^#[0-9a-f]{6}$/i.test(b.color || '')) throw new Error('Ungültige Farbe.');
  return b;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** New start (minutes) for a block of `dur` minutes dragged by `deltaPx`, snapped and kept inside [min, max]. */
export function snapStart({ start, dur, deltaPx, pxPerMin, step = STEP, min, max }) {
  const snapped = start + Math.round(deltaPx / pxPerMin / step) * step;
  return clamp(snapped, min, Math.max(min, Math.min(max, LAST_MINUTE) - dur));
}

/** New end (minutes) when the bottom edge is dragged by `deltaPx`; at least one step long, never past 23:59. */
export function snapEnd({ start, end, deltaPx, pxPerMin, step = STEP, max }) {
  const snapped = end + Math.round(deltaPx / pxPerMin / step) * step;
  return clamp(snapped, start + step, Math.min(max, LAST_MINUTE));
}

/** Index of the column that is under x (or the nearest one). */
export function columnAt(rects, x) {
  let best = 0, bestDist = Infinity;
  rects.forEach((r, i) => {
    const dist = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    if (dist < bestDist) { best = i; bestDist = dist; }
  });
  return best;
}

export const rectsIntersect = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Side-by-side layout for one weekday. Only blocks that really overlap share the width:
 * overlapping blocks form a cluster and each cluster is split into as many lanes as it needs.
 * A block also spans free lanes to its right. items: [{ id, start, end }] (minutes).
 * Returns Map id -> { lane, lanes, span }.
 */
export function layoutDay(items) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end || String(a.id).localeCompare(String(b.id)));
  const out = new Map();
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    if (!cluster.length) return;
    const laneEnds = [];
    const laneOf = new Map();
    for (const it of cluster) {
      let l = laneEnds.findIndex((end) => end <= it.start);
      if (l < 0) { l = laneEnds.length; laneEnds.push(0); }
      laneEnds[l] = it.end;
      laneOf.set(it.id, l);
    }
    const lanes = laneEnds.length;
    for (const it of cluster) {
      const lane = laneOf.get(it.id);
      let span = 1;
      for (let l = lane + 1; l < lanes; l++) {
        if (cluster.some((o) => o !== it && laneOf.get(o.id) === l && o.start < it.end && o.end > it.start)) break;
        span++;
      }
      out.set(it.id, { lane, lanes, span });
    }
    cluster = [];
  };
  for (const it of sorted) {
    if (cluster.length && it.start >= clusterEnd) { flush(); clusterEnd = -1; }
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  flush();
  return out;
}
