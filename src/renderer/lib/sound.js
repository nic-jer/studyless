// Short interface sounds, synthesised with Web Audio (no files). Whether they play is a setting of this device.
const KEY = 'studyless.sound';

export function soundOn() { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } }
export function setSoundOn(on) { try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* storage unavailable */ } }

let ctx = null;
/** The shared audio context. Browsers start it suspended until a tap or key press, so every sound resumes it first. */
async function context() {
  ctx ||= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}

/** Two soft notes a fifth apart (C5, G5) for a finished session. `delay`: seconds from now. */
export async function playDone(delay = 0) {
  if (!soundOn()) return false;
  const called = performance.now();
  try {
    const ac = await context();
    // resuming can take a moment: keep the sound on the beat it belongs to
    const t0 = ac.currentTime + Math.max(0.02, delay - (performance.now() - called) / 1000);
    const out = ac.createBiquadFilter();
    out.type = 'lowpass'; out.frequency.value = 2400;
    out.connect(ac.destination);
    [[523.25, 0, 0.11], [783.99, 0.1, 0.085]].forEach(([freq, at, peak]) => {
      const osc = ac.createOscillator(), gain = ac.createGain();
      osc.type = 'triangle'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(peak, t0 + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.9);
      osc.connect(gain).connect(out);
      osc.start(t0 + at); osc.stop(t0 + at + 0.95);
    });
    return true;
  } catch { return false; /* no audio device, or blocked */ }
}
