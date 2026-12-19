// "Für heute erledigt": the quiet beat on top of the session summary when the last due card of a session is rated.
// It is part of the summary page, not a layer above it: nothing has to be blurred, timed out or tapped away.
//   0.00 s  an accent disc fades in, the lines below follow
//   0.16 s  the check draws itself (haptic build-up, lib/haptics.js)
//   0.36 s  one soft light pulse leaves the disc (haptic hit, sound: lib/sound.js)
import { h } from '../lib/render.js';
import { celebrate as haptic } from '../lib/haptics.js';
import { playDone } from '../lib/sound.js';

/** The badge for the summary head. Its animation starts when it is added to the page. */
export function celebrationBadge() {
  const badge = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  badge.setAttribute('viewBox', '0 0 64 64');
  badge.setAttribute('class', 'cel-badge');
  badge.innerHTML = '<circle class="cel-disc" cx="32" cy="32" r="30"/>'
    + '<path class="cel-check" d="M20 33 L28 41 L45 24" fill="none" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" pathLength="100"/>';
  return h('div', { class: 'cel-core', 'aria-hidden': 'true' }, h('i', { class: 'cel-pulse' }), badge);
}

/** Haptics and sound, timed to the badge. Call it together with adding the badge to the page. */
export function celebrationFeedback() {
  haptic();
  playDone(0.36);
}
