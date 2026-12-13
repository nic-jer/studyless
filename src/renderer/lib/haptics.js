// Haptics for the moments that deserve one. The timing follows the celebration in views/celebrate.js:
// taps that speed up and grow while the ring draws, a hit when the check pops (0.52 s), fading sparkles, a landing.
//   - iPhone app: native Core Haptics pattern (`hapticCelebrate`). Older app builds answer null to that action;
//     then the same rhythm plays with the plain impact kinds every build knows.
//   - Android and other browsers with navigator.vibrate: a vibration pattern.
//   - Safari on iPhone (no vibrate API): toggling a hidden <input switch> gives a system tick (iOS 18+).

const BUILD = [0, 110, 200, 275, 340, 395, 440, 480];
const POP = 520;
const SPARKLES = [780, 900, 1040, 1200, 1380];
const LANDING = 1620;

const native = () => window.webkit?.messageHandlers?.studylessNative || null;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function post(payload) {
  try { return native()?.postMessage(payload); } catch { return null; }
}

let switchEl = null;
function iosTick() {
  try {
    if (!switchEl) {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('switch', '');
      switchEl = document.createElement('label');
      switchEl.setAttribute('aria-hidden', 'true');
      switchEl.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;left:-99px;top:0';
      switchEl.append(input);
      document.body.append(switchEl);
    }
    switchEl.click();
  } catch { /* not supported */ }
}

function schedule(steps) {
  const timers = steps.map(([t, fn]) => setTimeout(fn, t));
  return () => timers.forEach(clearTimeout);
}

/** Native app builds without the Core Haptics pattern: the same rhythm with light / medium / selection / success. */
function nativeFallback() {
  const kind = (k) => () => post({ action: 'haptic', kind: k });
  return schedule([
    ...BUILD.map((t, i) => [t, kind(i < 5 ? 'selection' : 'light')]),
    [POP, kind('medium')], [POP + 40, kind('success')],
    ...SPARKLES.slice(0, 3).map((t) => [t, kind('selection')]),
    [LANDING, kind('light')],
  ]);
}

/** Plays the "day done" haptic. Safe to call anywhere: does nothing where the device cannot vibrate. */
export function celebrate() {
  if (native()) {
    Promise.resolve(post({ action: 'hapticCelebrate' }))
      .then((ok) => { if (ok !== true) nativeFallback(); })
      .catch(() => nativeFallback());
    return;
  }
  if (typeof navigator.vibrate === 'function' && !isIOS()) {
    // vibrate, pause, vibrate, …: the build-up as short pulses, then the hit, then sparkles
    try { navigator.vibrate([8, 102, 10, 80, 12, 63, 14, 51, 16, 39, 18, 27, 20, 20, 40, 0, 90, 170, 14, 106, 12, 128, 10, 150, 8, 232, 30]); } catch { /* blocked */ }
    return;
  }
  if (isIOS()) schedule([...BUILD.map((t) => [t, iosTick]), [POP, iosTick], [POP + 60, iosTick], ...SPARKLES.slice(0, 3).map((t) => [t, iosTick]), [LANDING, iosTick]]);
}

/** One light tap, e.g. when a preview opens. */
export function tap() {
  if (native()) { post({ action: 'haptic', kind: 'selection' }); return; }
  if (typeof navigator.vibrate === 'function' && !isIOS()) { try { navigator.vibrate(8); } catch { /* blocked */ } }
}
