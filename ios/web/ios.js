// Bridge between the Studyless web app and the native iOS shell.
// Loaded right after web-api.js so window.api calls are wrapped before app.js boots.
(() => {
  'use strict';

  const TOKEN_KEY = 'studyless-web-v1-token';
  const LAST_SYNC_KEY = 'studyless-ios-last-sync';
  const SERVER_HOST_KEY = 'studyless-ios-server-host';
  const THEME_MODE_KEY = 'studyless-ios-theme-mode';

  // The web app defaults to German. Follow the language chosen for this app or the device (set by the shell) until the
  // user picks one in Einstellungen → Darstellung → Sprache.
  const LANG_KEY = 'studyless.lang';
  const AUTO_LANG_KEY = 'studyless-ios-lang-auto';
  const systemLang = window.studylessSystemLanguage === 'de' ? 'de' : 'en';
  const storedLang = localStorage.getItem(LANG_KEY);
  if (!storedLang || storedLang === localStorage.getItem(AUTO_LANG_KEY)) {
    localStorage.setItem(LANG_KEY, systemLang);
    localStorage.setItem(AUTO_LANG_KEY, systemLang);
  }

  let serverHost = localStorage.getItem(SERVER_HOST_KEY) || '';
  let lastReportedKey = '';
  let lastThemeKey = '';
  let lastLang = '';
  let lastGradeTapAt = 0;
  let storePromise = null;

  const isEn = () => localStorage.getItem('studyless.lang') === 'en';
  const hasToken = () => !!localStorage.getItem(TOKEN_KEY);

  function postNative(payload) {
    try {
      window.webkit?.messageHandlers?.studylessNative?.postMessage(payload);
    } catch { /* running outside WKWebView */ }
  }

  // Apply cached theme before first paint so light-mode launches avoid a dark frame flash.
  function applyInitialTheme() {
    const mode = localStorage.getItem(THEME_MODE_KEY) || 'system';
    const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const effective = mode === 'dark' || (mode === 'system' && systemDark) ? 'dark' : 'light';
    document.documentElement.dataset.theme = effective;
    postNative({ action: 'themeChanged', mode, effective });
  }

  async function reportTheme() {
    const effective = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    let mode = localStorage.getItem(THEME_MODE_KEY) || 'system';
    if (document.body?.dataset?.ready === '1') {
      try {
        storePromise ||= import('./lib/store.js');
        const store = await storePromise;
        if (store.getData?.()) {
          mode = store.settings?.().theme || 'system';
          localStorage.setItem(THEME_MODE_KEY, mode);
        }
      } catch { /* store unavailable */ }
    }
    const key = `${mode}:${effective}`;
    if (key === lastThemeKey) return;
    lastThemeKey = key;
    postNative({ action: 'themeChanged', mode, effective });
  }

  // i18n.js sets <html lang> on start and on every switch.
  function reportLanguage() {
    const lang = document.documentElement.lang === 'en' ? 'en' : 'de';
    if (lang === lastLang) return;
    // A switch after start is the user's choice: stop following the device language.
    if (lastLang) localStorage.removeItem(AUTO_LANG_KEY);
    lastLang = lang;
    postNative({ action: 'language', lang });
    updateSettingsSyncRow();
  }

  function readLastSyncAt() {
    const raw = Number(localStorage.getItem(LAST_SYNC_KEY) || 0);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  }

  function formatLastSync(ts) {
    const en = isEn();
    if (!ts) return en ? 'Not synced yet' : 'Noch kein Abgleich';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return en ? 'Last sync: Just now' : 'Letzter Abgleich: Gerade eben';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) {
      return en ? `Last sync: ${diffMin} min ago` : `Letzter Abgleich: Vor ${diffMin} Min.`;
    }
    const d = new Date(ts);
    const today = new Date();
    const sameDay = d.getFullYear() === today.getFullYear()
      && d.getMonth() === today.getMonth()
      && d.getDate() === today.getDate();
    const hhmm = d.toLocaleTimeString(en ? 'en-US' : 'de-CH', { hour: '2-digit', minute: '2-digit' });
    if (sameDay) {
      return en ? `Last sync: Today, ${hhmm}` : `Letzter Abgleich: Heute, ${hhmm}`;
    }
    const dayStr = d.toLocaleDateString(en ? 'en-US' : 'de-CH', { day: '2-digit', month: '2-digit' });
    return en ? `Last sync: ${dayStr}, ${hhmm}` : `Letzter Abgleich: ${dayStr}, ${hhmm}`;
  }

  function updateSettingsSyncRow() {
    const section = document.getElementById('settings-sync');
    if (!section) return;
    const panel = section.querySelector('.panel');
    if (!panel) return;

    const en = isEn();
    const paired = hasToken() && !!serverHost;
    const titleText = paired ? serverHost : (en ? 'Local only' : 'Nur lokal');
    const descText = paired
      ? formatLastSync(readLastSyncAt())
      : (en ? 'No sync server connected' : 'Kein Sync-Server verbunden');
    const btnText = en ? 'Manage sync …' : 'Synchronisation verwalten …';

    let row = panel.querySelector('.ios-sync-row');
    if (!row) {
      row = document.createElement('div');
      row.className = 'set-row ios-sync-row no-i18n';
      const left = document.createElement('div');
      const lbl = document.createElement('div');
      lbl.className = 'lbl';
      const desc = document.createElement('div');
      desc.className = 'desc';
      left.append(lbl, desc);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.addEventListener('click', () => postNative({ action: 'openSyncSettings' }));

      row.append(left, btn);
      panel.append(row);
    }

    const setText = (el, value) => {
      if (el && el.textContent !== value) el.textContent = value;
    };
    setText(row.querySelector('.lbl'), titleText);
    setText(row.querySelector('.desc'), descText);
    setText(row.querySelector('button'), btnText);
  }

  function reportStatus() {
    const el = document.getElementById('sync-status');
    const state = el?.dataset?.state || 'local';
    const text = el?.textContent || '';
    if (state === 'synced' || state === 'warning') {
      localStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
    }
    updateSettingsSyncRow();
    const key = `${state}|${text}|${readLastSyncAt()}`;
    if (key === lastReportedKey) return;
    lastReportedKey = key;
    postNative({
      action: 'syncStatus',
      state,
      text,
      configured: hasToken(),
      deviceId: window.api?.deviceId || '',
      lastSyncAt: readLastSyncAt(),
    });
  }

  function wrapApi() {
    const sync = window.api?.sync;
    if (!sync) return;

    const origUnpair = sync.unpair.bind(sync);
    sync.unpair = async () => {
      await origUnpair();
      // A fresh local ID marks everything written from now on as never pushed, so the next pairing adopts it.
      const localId = `web-${crypto.randomUUID()}`;
      localStorage.setItem('studyless-web-v1-device-id', localId);
      window.api.deviceId = localId;
      localStorage.removeItem(LAST_SYNC_KEY);
      localStorage.removeItem(SERVER_HOST_KEY);
      serverHost = '';
      updateSettingsSyncRow();
      postNative({
        action: 'syncStatus',
        state: 'local',
        text: isEn() ? 'Saved locally' : 'Lokal gespeichert',
        configured: false,
        deviceId: window.api?.deviceId || '',
        lastSyncAt: 0,
      });
    };
  }

  function dispatchEscape() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  function enhanceUI() {
    // Suche: provide a tappable Cancel button where Esc is hidden on touch.
    const palInput = document.querySelector('.pal-input');
    if (palInput && !palInput.querySelector('.ios-pal-cancel')) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'ios-pal-cancel no-i18n';
      cancelBtn.textContent = isEn() ? 'Cancel' : 'Abbrechen';
      cancelBtn.addEventListener('click', () => dispatchEscape());
      palInput.append(cancelBtn);
    }

    // Bottom sheet dialogs: support pulling the header downward to dismiss.
    const dialog = document.querySelector('.dialog');
    const head = dialog?.querySelector('.dlg-head');
    if (dialog && head && !head.dataset.iosSheetDrag) {
      head.dataset.iosSheetDrag = '1';
      let startY = 0;
      let dy = 0;
      head.addEventListener('touchstart', (e) => {
        if (e.target.closest('button') || e.touches.length !== 1) return;
        startY = e.touches[0].clientY;
        dy = 0;
        dialog.style.transition = 'none';
      }, { passive: true });
      head.addEventListener('touchmove', (e) => {
        if (!startY || e.touches.length !== 1) return;
        dy = Math.max(0, e.touches[0].clientY - startY);
        if (dy > 0) dialog.style.translate = `0 ${dy}px`;
      }, { passive: true });
      const endDrag = () => {
        if (!startY) return;
        dialog.style.transition = '';
        dialog.style.translate = '';
        if (dy > 80) dispatchEscape();
        startY = 0;
        dy = 0;
      };
      head.addEventListener('touchend', endDrag, { passive: true });
      head.addEventListener('touchcancel', endDrag, { passive: true });
    }

    // Statistik heatmap: scroll to the most recent month on first mount.
    const heatWrap = document.querySelector('.sx-page .heat-wrap');
    if (heatWrap && !heatWrap.dataset.iosScrolled) {
      heatWrap.dataset.iosScrolled = '1';
      requestAnimationFrame(() => {
        heatWrap.scrollLeft = heatWrap.scrollWidth;
      });
    }

  }

  function installInteractions() {
    // Tapping the dimmed backdrop scrim outside Mehr dismisses the sheet cleanly.
    document.addEventListener('click', (e) => {
      const more = document.querySelector('.mobile-more');
      if (more && !more.hidden && !e.target.closest('.mobile-more, .mobile-nav')) {
        e.preventDefault();
        e.stopPropagation();
        document.querySelector('[data-mobile-nav="more"]')?.click();
        return;
      }

      if (!e.isTrusted) return;
      const gradeBtn = e.target.closest('.grade-btn');
      if (gradeBtn) {
        lastGradeTapAt = Date.now();
        const isPerfekt = gradeBtn.classList.contains('g5') || gradeBtn.dataset.grade === '5';
        postNative({ action: 'haptic', kind: isPerfekt ? 'medium' : 'light' });
        return;
      }
      const revealBtn = e.target.closest('.reveal-btn');
      if (revealBtn) {
        postNative({ action: 'haptic', kind: 'selection' });
        return;
      }
      const flipBtn = e.target.closest('.flip-btn');
      if (flipBtn && /zeigen|show/i.test(flipBtn.textContent || '')) {
        postNative({ action: 'haptic', kind: 'selection' });
      }
    }, true);

    window.addEventListener('studyless-session-complete', (e) => {
      // the day-done celebration plays its own, longer pattern (src/renderer/lib/haptics.js)
      if (e.detail?.celebrate) { lastGradeTapAt = 0; return; }
      if (Date.now() - lastGradeTapAt < 1500) {
        lastGradeTapAt = 0;
        postNative({ action: 'haptic', kind: 'success' });
      }
    });
  }

  function installObservers() {
    updateSettingsSyncRow();
    enhanceUI();
    reportTheme();

    reportLanguage();
    const themeObserver = new MutationObserver(() => { reportTheme(); reportLanguage(); });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'lang'] });

    // The renderer rewrites large parts of the DOM; one pass per frame is enough.
    let pending = false;
    const bodyObserver = new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        updateSettingsSyncRow();
        enhanceUI();
        reportTheme();
      });
    });
    bodyObserver.observe(document.body, { childList: true, subtree: true });

    const watchStatusEl = () => {
      const el = document.getElementById('sync-status');
      if (!el || el.dataset.iosObserved) return;
      el.dataset.iosObserved = '1';
      const statusObserver = new MutationObserver(() => reportStatus());
      statusObserver.observe(el, { attributes: true, attributeFilter: ['data-state'], childList: true, characterData: true });
      reportStatus();
    };
    watchStatusEl();
    const waitEl = setInterval(() => {
      if (document.getElementById('sync-status')) {
        watchStatusEl();
        clearInterval(waitEl);
      }
    }, 100);
    setTimeout(() => clearInterval(waitEl), 15000);
  }

  window.__studylessIOS = {
    setServerHost(host) {
      serverHost = String(host || '');
      if (serverHost) localStorage.setItem(SERVER_HOST_KEY, serverHost);
      else localStorage.removeItem(SERVER_HOST_KEY);
      updateSettingsSyncRow();
      postNative({
        action: 'syncStatus',
        state: document.getElementById('sync-status')?.dataset?.state || 'local',
        text: document.getElementById('sync-status')?.textContent || '',
        configured: hasToken(),
        deviceId: window.api?.deviceId || '',
        lastSyncAt: readLastSyncAt(),
      });
    },
  };

  applyInitialTheme();
  wrapApi();
  installInteractions();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installObservers, { once: true });
  } else {
    installObservers();
  }
})();
