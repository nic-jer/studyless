// Background sounds for the focus mode, generated locally with WebAudio: no files, no network.
// Brown, pink and white noise are rendered once into seamless stereo loops; rain is filtered pink noise, a low
// rumble and a stream of short droplet transients scheduled with a lookahead. The signal logic (filters, loop
// crossfade, droplet scheduler with injectable randomness, preferences) is pure and tested in Node; the engine
// below touches AudioContext only after a user gesture.

export const NOISE_KINDS = [
  { id: 'off', label: 'Aus' },
  { id: 'rain', label: 'Regen' },
  { id: 'brown', label: 'Brown Noise' },
  { id: 'pink', label: 'Rosa Rauschen' },
  { id: 'white', label: 'Weisses Rauschen' },
];
export const VOLUMES = [
  { id: 'leise', label: 'leise', gain: 0.1 },
  { id: 'mittel', label: 'mittel', gain: 0.22 },
  { id: 'laut', label: 'laut', gain: 0.4 },
];
export const DEFAULT_PREFS = { kind: 'off', volume: 'leise', followTimer: true, last: 'rain' };
const PREFS_KEY = 'studyless.focus.noise';

// ---------------------------------------------------------------- pure signal logic
/** Small deterministic PRNG (mulberry32) for tests and reproducible loops. */
export function seeded(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Brown noise: leaky integrator of white noise (−6 dB/oct). state = { last }. */
export function brownSample(state, white) {
  state.last = (state.last + 0.02 * white) / 1.02;
  return state.last * 3.5;
}
/** Pink noise: Paul Kellet's refined filter (−3 dB/oct). state = { b0…b6 }. */
export function pinkSample(s, w) {
  s.b0 = 0.99886 * s.b0 + w * 0.0555179;
  s.b1 = 0.99332 * s.b1 + w * 0.0750759;
  s.b2 = 0.969 * s.b2 + w * 0.153852;
  s.b3 = 0.8665 * s.b3 + w * 0.3104856;
  s.b4 = 0.55 * s.b4 + w * 0.5329522;
  s.b5 = -0.7616 * s.b5 - w * 0.016898;
  const out = s.b0 + s.b1 + s.b2 + s.b3 + s.b4 + s.b5 + s.b6 + w * 0.5362;
  s.b6 = w * 0.115926;
  return out * 0.11;
}
const pinkState = () => ({ b0: 0, b1: 0, b2: 0, b3: 0, b4: 0, b5: 0, b6: 0 });

/** length samples of 'white' | 'pink' | 'brown' noise in −1…1. */
export function fillNoise(kind, length, rand = Math.random) {
  const out = new Float32Array(length);
  const brown = { last: 0 }, pink = pinkState();
  for (let i = 0; i < length; i++) {
    const w = rand() * 2 - 1;
    const v = kind === 'brown' ? brownSample(brown, w) : kind === 'pink' ? pinkSample(pink, w) : w;
    out[i] = Math.max(-1, Math.min(1, v));
  }
  if (kind === 'brown') {
    // remove the slow DC drift of the integrator so the loop sits around zero
    let mean = 0;
    for (let i = 0; i < length; i++) mean += out[i];
    mean /= length || 1;
    for (let i = 0; i < length; i++) out[i] -= mean;
  }
  return out;
}

/**
 * Seamless loop: the last `fade` samples are cross-faded (equal power) into the first ones and dropped,
 * so the loop end runs straight into its start without a click. Returns length − fade samples.
 */
export function loopable(samples, fade) {
  const f = Math.max(0, Math.min(fade | 0, Math.floor(samples.length / 2)));
  const n = samples.length - f;
  const out = samples.slice(0, n);
  for (let i = 0; i < f; i++) {
    const x = (i + 0.5) / f;
    out[i] = samples[n + i] * Math.cos(x * Math.PI / 2) + samples[i] * Math.sin(x * Math.PI / 2);
  }
  return out;
}

/**
 * Droplets of the rain sound between `from` and `to` (seconds) as a Poisson process with `rate` drops per second.
 * Each drop: { at, gain, freq, q, decay, pan, heavy }. Deterministic for a given rand. Returns { drops, next }:
 * `next` is where the following call should start, so consecutive windows continue the same process.
 */
export function scheduleDrops({ from, to, rate = 34, rand = Math.random, next = null }) {
  const drops = [];
  let t = next ?? from + -Math.log(1 - rand()) / rate;
  while (t < to) {
    const heavy = rand() < 0.07;
    drops.push({
      at: t,
      heavy,
      gain: heavy ? 0.35 + rand() * 0.35 : 0.06 + rand() * 0.16,
      freq: heavy ? 700 + rand() * 1100 : 2200 + rand() * 5200,
      q: heavy ? 3 + rand() * 4 : 1.2 + rand() * 2.5,
      decay: heavy ? 0.05 + rand() * 0.06 : 0.012 + rand() * 0.03,
      pan: rand() * 1.6 - 0.8,
    });
    t += -Math.log(1 - rand()) / rate;
  }
  return { drops, next: t };
}

export const volumeGain = (id) => (VOLUMES.find((v) => v.id === id) || VOLUMES[0]).gain;
const soundKind = (id) => id !== 'off' && NOISE_KINDS.some((k) => k.id === id);
/** { kind, volume, followTimer, last } – last is the most recent sound (for «M» = sound on/off). */
export function normPrefs(p = {}) {
  const kind = NOISE_KINDS.some((k) => k.id === p?.kind) ? p.kind : DEFAULT_PREFS.kind;
  return {
    kind,
    volume: VOLUMES.some((v) => v.id === p?.volume) ? p.volume : DEFAULT_PREFS.volume,
    followTimer: p?.followTimer !== false,
    last: soundKind(kind) ? kind : soundKind(p?.last) ? p.last : DEFAULT_PREFS.last,
  };
}
/** Sound on/off: off → the last sound, a sound → off. */
export const toggledPrefs = (p) => (p.kind === 'off' ? { kind: p.last } : { kind: 'off', last: p.kind });
const ls = () => (typeof localStorage !== 'undefined' ? localStorage : null);
export function readPrefs(storage = ls()) {
  try { return normPrefs(JSON.parse(storage?.getItem(PREFS_KEY) || 'null') || {}); } catch { return { ...DEFAULT_PREFS }; }
}
export function writePrefs(patch, storage = ls()) {
  const next = normPrefs({ ...readPrefs(storage), ...patch });
  try { storage?.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  return next;
}
export const kindLabel = (id) => (NOISE_KINDS.find((k) => k.id === id) || NOISE_KINDS[0]).label;
/** Short chip text: «Regen · leise» or «Geräusch aus». */
export const noiseText = (p) => (p.kind === 'off' ? 'Geräusch aus' : `${kindLabel(p.kind).replace(' Noise', '').replace(' Rauschen', '')}, ${p.volume}`);

// ---------------------------------------------------------------- engine (browser only)
const FADE = 0.9;
let ctx = null, master = null, voice = null, playing = 'off', suspended = false, level = 0.1;
const loops = new Map();
let dropNoise = null;

function context() {
  if (!ctx) {
    const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended' && !suspended) ctx.resume().catch(() => {});
  return ctx;
}

function loopBuffer(kind) {
  if (loops.has(kind)) return loops.get(kind);
  const rate = ctx.sampleRate, fade = Math.round(rate * 0.25), len = rate * 9 + fade;
  const buf = ctx.createBuffer(2, len - fade, rate);
  for (let ch = 0; ch < 2; ch++) buf.copyToChannel(loopable(fillNoise(kind, len), fade), ch);
  loops.set(kind, buf);
  return buf;
}

function source(kind) {
  const src = ctx.createBufferSource();
  src.buffer = loopBuffer(kind);
  src.loop = true;
  src.start(ctx.currentTime, Math.random() * src.buffer.duration);
  return src;
}

function filter(type, frequency, q = 0.7) {
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = frequency; f.Q.value = q;
  return f;
}

function buildVoice(kind) {
  const out = ctx.createGain();
  out.gain.value = 0;
  out.connect(master);
  const nodes = [];
  let timer = null;
  if (kind === 'rain') {
    const hiss = source('pink'), hp = filter('highpass', 450), lp = filter('lowpass', 7200), hg = ctx.createGain();
    hg.gain.value = 0.5;
    hiss.connect(hp).connect(lp).connect(hg).connect(out);
    const rumble = source('brown'), rl = filter('lowpass', 380), rg = ctx.createGain();
    rg.gain.value = 0.55;
    rumble.connect(rl).connect(rg).connect(out);
    nodes.push(hiss, rumble);
    if (!dropNoise) {
      dropNoise = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.15), ctx.sampleRate);
      dropNoise.copyToChannel(fillNoise('white', dropNoise.length), 0);
    }
    const bus = ctx.createGain();
    bus.gain.value = 0.9;
    bus.connect(out);
    let next = null;
    let until = ctx.currentTime + 0.05;
    const tick = () => {
      if (!ctx || ctx.state !== 'running') return;
      const horizon = ctx.currentTime + 1.6;
      if (until < ctx.currentTime) { until = ctx.currentTime + 0.02; next = null; }
      const r = scheduleDrops({ from: until, to: horizon, next });
      next = r.next; until = horizon;
      for (const d of r.drops) {
        const s = ctx.createBufferSource(), bp = filter('bandpass', d.freq, d.q), g = ctx.createGain();
        s.buffer = dropNoise;
        g.gain.setValueAtTime(0.0001, d.at);
        g.gain.exponentialRampToValueAtTime(d.gain, d.at + 0.0015);
        g.gain.exponentialRampToValueAtTime(0.0001, d.at + d.decay);
        let tail = g;
        if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = d.pan; g.connect(p); tail = p; }
        s.connect(bp).connect(g);
        tail.connect(bus);
        s.start(d.at, Math.random() * 0.05, d.decay + 0.02);
      }
    };
    tick();
    timer = setInterval(tick, 400);
  } else {
    const src = source(kind);
    let node = src;
    if (kind === 'white') { const lp = filter('lowpass', 9000); src.connect(lp); node = lp; }
    const g = ctx.createGain();
    g.gain.value = kind === 'white' ? 0.55 : kind === 'pink' ? 0.9 : 1;
    node.connect(g).connect(out);
    nodes.push(src);
  }
  out.gain.setTargetAtTime(1, ctx.currentTime, FADE / 3);
  return {
    kind,
    stop() {
      clearInterval(timer);
      if (!ctx) return;
      const t = ctx.currentTime;
      out.gain.cancelScheduledValues(t);
      out.gain.setTargetAtTime(0, t, FADE / 4);
      nodes.forEach((n) => { try { n.stop(t + FADE * 1.5); } catch { /* already stopped */ } });
      setTimeout(() => { try { out.disconnect(); } catch { /* gone */ } }, FADE * 1600);
    },
  };
}

/** The shared noise player. play() must follow a user gesture the first time (AudioContext policy). */
export const noise = {
  get kind() { return playing; },
  get active() { return playing !== 'off' && !suspended; },
  play(kind, volumeId) {
    if (volumeId) level = volumeGain(volumeId);
    if (!kind || kind === 'off') { this.stop(); return; }
    if (!context()) return;
    suspended = false;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (playing !== kind || !voice) { voice?.stop(); voice = buildVoice(kind); playing = kind; }
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(level, ctx.currentTime, FADE / 3);
  },
  volume(volumeId) {
    level = volumeGain(volumeId);
    if (ctx && !suspended && playing !== 'off') master.gain.setTargetAtTime(level, ctx.currentTime, 0.25);
  },
  /** Fade out and suspend (with the timer's pause); resume() fades back in. */
  pause() {
    if (!ctx || playing === 'off' || suspended) return;
    suspended = true;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
    setTimeout(() => { if (suspended && ctx) ctx.suspend().catch(() => {}); }, 1200);
  },
  resume() {
    if (!ctx || playing === 'off' || !suspended) return;
    suspended = false;
    ctx.resume().catch(() => {});
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(level, ctx.currentTime, FADE / 3);
  },
  stop() {
    if (!ctx) { playing = 'off'; return; }
    voice?.stop();
    voice = null;
    playing = 'off';
    suspended = false;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(0, ctx.currentTime, FADE / 4);
  },
  /** Stop everything and release the audio device (focus mode closed). */
  close() {
    if (!ctx) return;
    this.stop();
    const c = ctx;
    ctx = null; master = null; loops.clear(); dropNoise = null;
    setTimeout(() => c.close().catch(() => {}), FADE * 1600);
  },
};
