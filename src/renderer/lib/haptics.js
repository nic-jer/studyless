// Haptics for the moments that deserve one. The timing follows the celebration in views/celebrate.js:
// three light taps while the check draws, one crisp hit when it settles (0.36 s), a soft echo.
//   - iPhone app: native Core Haptics pattern (`hapticCelebrate`). Older app builds answer null to that action;
//     then the same rhythm plays with the plain impact kinds every build knows.
//   - Android and other browsers with navigator.vibrate: a vibration pattern.
//   - Safari on iPhone (no vibrate API): toggling a hidden <input switch> gives a system tick (iOS 18+).

const BUILD = [160, 230, 290];
const POP = 360;
const LANDING = 520;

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
    ...BUILD.map((t) => [t, kind('selection')]),
    [POP, kind('medium')],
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
    // vibrate, pause, vibrate, …: three short pulses, the hit, a soft echo
    try { navigator.vibrate([0, 160, 8, 62, 8, 52, 10, 60, 40, 120, 12]); } catch { /* blocked */ }
    return;
  }
  if (isIOS()) schedule([...BUILD.map((t) => [t, iosTick]), [POP, iosTick], [LANDING, iosTick]]);
}

/** One light tap, e.g. when a preview opens. */
export function tap() {
  if (native()) { post({ action: 'haptic', kind: 'selection' }); return; }
  if (typeof navigator.vibrate === 'function' && !isIOS()) { try { navigator.vibrate(8); } catch { /* blocked */ } }
}
