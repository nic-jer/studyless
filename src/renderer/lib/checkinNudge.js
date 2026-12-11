// Check-in reminder: from 15:00 on, as long as today's check-in is open, a system notification every two hours
// (15, 17, 19, 21, 23 h). Missed slots are not repeated: when the app opens at 18:30 there is one reminder for 17:00,
// the next at 19:00. Nothing after midnight, nothing once the check-in is done. The last slot shown is kept per device.
import { t } from './i18n.js';

export const SLOTS = [15, 17, 19, 21, 23];
const KEY = 'studyless.checkinNudge';

/** The slot key ('YYYY-MM-DD@H') that should be shown now, or null. */
export function dueSlot(nowMs, isoToday, lastKey, slots = SLOTS) {
  const hr = new Date(nowMs).getHours();
  const slot = [...slots].reverse().find((s) => hr >= s);
  if (slot === undefined) return null;
  const key = `${isoToday}@${slot}`;
  return key === lastKey ? null : key;
}

/**
 * @param {{ isDone: () => boolean, enabled: () => boolean, today: () => string, onOpen: () => void }} o
 * @returns {() => void} stop
 */
export function installCheckinNudge({ isDone, enabled, today, onOpen }) {
  if (typeof Notification === 'undefined') return () => {};
  const read = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
  const write = (v) => { try { localStorage.setItem(KEY, v); } catch { /* ignore */ } };
  let asked = false;
  function check() {
    if (!enabled() || isDone()) return;
    const key = dueSlot(Date.now(), today(), read());
    if (!key) return;
    if (Notification.permission === 'default') {
      if (!asked) { asked = true; try { Notification.requestPermission().then(check); } catch { /* optional */ } }
      return;
    }
    if (Notification.permission !== 'granted') return;
    write(key);
    try {
      const n = new Notification(t('Check-in offen'), { body: t('Wie war dein Tag?'), tag: 'studyless-checkin' });
      n.onclick = () => { try { window.api?.window?.show?.(); window.focus(); } catch { /* ignore */ } onOpen(); n.close(); };
    } catch (e) { console.error(e); }
  }
  const iv = setInterval(check, 60 * 1000);
  setTimeout(check, 5000);
  return () => clearInterval(iv);
}
