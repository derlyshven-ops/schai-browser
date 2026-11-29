'use strict';

/**
 * Chrome Web Store identity + Schai install control.
 *
 * Google hard-disables the official «Установить» / «Add to Chrome» button
 * outside real Chrome (chrome.webstorePrivate / install-source / guest checks).
 * UA-CH spoof is not enough. We inject our own always-enabled button that
 * downloads the official CRX via update2 and loads it unpacked.
 */

const CWS_HOSTS = new Set([
  'chromewebstore.google.com',
  'chrome.google.com',
]);

const CRX_DOWNLOAD_TIMEOUT_MS = 30000;
const CWS_INSTALL_TIMEOUT_MS = 50000;

function hostOf(url) {
  try {
    return new URL(String(url || '')).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function isChromeWebStoreUrl(url) {
  const host = hostOf(url);
  if (!host) return false;
  if (CWS_HOSTS.has(host)) return true;
  if (host.endsWith('.chrome.google.com')) return true;
  if (host === 'clients2.google.com' || host === 'clients2.googleusercontent.com') return true;
  return false;
}

function parseExtensionIdFromUrl(url) {
  const raw = String(url || '');
  const fromPath = /\/(?:detail|webstore\/detail)\/(?:[^/]+\/)?([a-p]{32})/i.exec(raw);
  if (fromPath) return fromPath[1].toLowerCase();
  const any = /(?:^|[^a-p])([a-p]{32})(?:$|[^a-p])/i.exec(raw);
  return any ? any[1].toLowerCase() : '';
}

/**
 * Official Google update2 CRX URL (crx3, ondemand).
 * https://clients2.google.com/service/update2/crx?response=redirect&prodversion=<ver>&acceptformat=crx3&x=id%3D<id>%26installsource%3Dondemand%26uc
 */
function buildCrxDownloadUrl(extensionId, chromeVersion) {
  const id = parseExtensionIdFromUrl(extensionId) || String(extensionId || '').toLowerCase();
  if (!/^[a-p]{32}$/.test(id)) return '';
  const ver = String(chromeVersion || '120.0.0.0');
  const x = `id=${id}&installsource=ondemand&uc`;
  return (
    'https://clients2.google.com/service/update2/crx?' +
    `response=redirect&prodversion=${encodeURIComponent(ver)}` +
    `&acceptformat=crx3&x=${encodeURIComponent(x)}`
  );
}

function crxDownloadHeaders(chromeVersion) {
  const ver = String(chromeVersion || '120.0.0.0');
  return {
    'User-Agent':
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ` +
      `(KHTML, like Gecko) Chrome/${ver} Safari/537.36`,
    Referer: 'https://chromewebstore.google.com/',
    Accept: '*/*',
  };
}

function crxDownloadRequest(extensionId, chromeVersion) {
  return {
    url: buildCrxDownloadUrl(extensionId, chromeVersion),
    timeoutMs: CRX_DOWNLOAD_TIMEOUT_MS,
    headers: crxDownloadHeaders(chromeVersion),
  };
}

function withTimeout(promise, ms, message) {
  const timeoutMs = Math.max(1000, Number(ms) || CRX_DOWNLOAD_TIMEOUT_MS);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(message || `Таймаут ${Math.round(timeoutMs / 1000)} с`)),
      timeoutMs
    );
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

function chromeStorePageScript() {
  if (window.__schaiCwsPage) return;
  window.__schaiCwsPage = true;

  try {
    if (!window.chrome) window.chrome = {};
    if (!window.chrome.app) {
      window.chrome.app = {
        isInstalled: false,
        InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
        RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
      };
    }
    if (!window.chrome.csi) window.chrome.csi = function () { return {}; };
    if (!window.chrome.loadTimes) window.chrome.loadTimes = function () { return {}; };
    if (!window.chrome.runtime) window.chrome.runtime = {};
    window.chrome.webstore = window.chrome.webstore || {};
    window.chrome.webstore.install = function (url, onSuccess) {
      window.postMessage({ __schaiCws: true, action: 'install', id: String(url || location.href || '') }, '*');
      if (typeof onSuccess === 'function') setTimeout(onSuccess, 50);
    };
    if (!window.chrome.webstorePrivate) {
      const firePrivate = function () {
        window.postMessage({ __schaiCws: true, action: 'install', id: location.href }, '*');
      };
      window.chrome.webstorePrivate = {
        beginInstallWithManifest3: function (_details, cb) {
          firePrivate();
          if (typeof cb === 'function') setTimeout(cb, 50);
        },
        completeInstall: function (_id, cb) {
          if (typeof cb === 'function') setTimeout(cb, 50);
        },
        getBrowserLogin: function (cb) {
          if (typeof cb === 'function') cb('');
        },
        getStoreLogin: function (cb) {
          if (typeof cb === 'function') cb('');
        },
        getIsLauncherEnabled: function (cb) {
          if (typeof cb === 'function') cb(false);
        },
        isInIncognitoMode: function (cb) {
          if (typeof cb === 'function') cb(false);
        },
        getInstallStatus: function (_id, cb) {
          if (typeof cb === 'function') cb('not_installed');
        },
        getReferrerChain: function (cb) {
          if (typeof cb === 'function') cb('');
        },
      };
    }
  } catch (_) {
    /* ignore */
  }

  const WRAP_ID = 'schai-cws-wrap';
  const BTN_ID = 'schai-cws-install';
  const REMOVE_ID = 'schai-cws-remove';
  const STYLE_ID = 'schai-cws-style';
  const WATCHDOG_MS = 45000;

  const ui = {
    state: '',
    name: '',
    error: '',
    lastPath: '',
  };
  let watchdog = 0;
  let statusAskedFor = '';

  const nameFromUrl = () => {
    try {
      const m = /\/detail\/([^/]+)\//i.exec(location.pathname || '');
      if (!m) return 'расширение';
      const slug = decodeURIComponent(m[1]).replace(/[-_]+/g, ' ').trim();
      if (!slug || /^[a-p]{32}$/i.test(slug)) return 'расширение';
      return slug.replace(/(^|\s)\S/g, (c) => c.toUpperCase());
    } catch {
      return 'расширение';
    }
  };

  const displayName = () => ui.name || nameFromUrl();

  const looksInstall = (el) => {
    if (!el || el.nodeType !== 1 || el.id === BTN_ID || el.id === REMOVE_ID) return false;
    if (el.closest && el.closest('#' + WRAP_ID)) return false;
    const t = (
      (el.textContent || '') +
      ' ' +
      (el.getAttribute('aria-label') || '') +
      ' ' +
      (el.getAttribute('title') || '')
    ).replace(/\s+/g, ' ');
    return /add to chrome|добавить в chrome|установить|install extension|добавить расширение/i.test(t);
  };

  const postAction = (action) => {
    const act = action || 'install';
    const url = location.href;
    try {
      const api = window.schaiCws;
      if (api && typeof api.request === 'function') {
        Promise.resolve(api.request(act, url))
          .then((result) => onResult({ action: act, ...(result || {}) }))
          .catch((err) =>
            onResult({
              action: act,
              ok: false,
              error: String((err && err.message) || err || 'Ошибка установки'),
            })
          );
      }
    } catch (_) {
      /* still write the DOM bus below */
    }
    // Isolated-world preload cannot hear page postMessage or page-world
    // click(). A data attribute is shared DOM — that is the live click path.
    try {
      document.documentElement.setAttribute(
        'data-schai-cws',
        JSON.stringify({ action: act, url, t: Date.now() })
      );
    } catch (_) {
      /* ignore */
    }
    try {
      window.postMessage(
        {
          __schaiCws: true,
          __schaiCwsInstall: act === 'install',
          action: act,
          id: url,
        },
        '*'
      );
    } catch (_) {
      /* ignore */
    }
  };

  const clearWatchdog = () => {
    if (watchdog) {
      window.clearTimeout(watchdog);
      watchdog = 0;
    }
  };

  const armWatchdog = () => {
    clearWatchdog();
    watchdog = window.setTimeout(() => {
      watchdog = 0;
      if (ui.state === 'busy') {
        applyState('err', 'Установка зависла (нет ответа). Проверьте сеть и нажмите ещё раз.');
      }
    }, WATCHDOG_MS);
  };

  const applyState = (state, error, name) => {
    if (state) ui.state = state;
    if (error !== undefined) ui.error = String(error || '');
    if (name) ui.name = String(name);
    const btn = document.getElementById(BTN_ID);
    const remove = document.getElementById(REMOVE_ID);
    if (!btn) return;
    btn.setAttribute('data-state', ui.state || '');
    btn.disabled = ui.state === 'busy';
    btn.removeAttribute('title');
    if (remove) {
      remove.hidden = ui.state !== 'ok';
      remove.disabled = ui.state === 'busy';
    }
    if (ui.state === 'busy') btn.textContent = 'Устанавливается…';
    else if (ui.state === 'ok') {
      btn.textContent = 'Открыть ' + displayName();
      btn.title = 'Открыть окно расширения';
    } else if (ui.state === 'err') {
      btn.textContent = 'Ошибка — повторить';
      btn.title = ui.error || 'Ошибка установки';
      setTimeout(() => {
        if (ui.state === 'err') {
          ui.state = '';
          ui.error = '';
          applyState('');
        }
      }, 8000);
    } else {
      btn.textContent = 'Установить в Schai';
      btn.disabled = false;
    }
  };

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent =
      '#' + WRAP_ID + '{display:inline-flex;align-items:center;gap:8px;margin-right:8px;vertical-align:middle}' +
      '#' + BTN_ID + ',#' + REMOVE_ID + '{' +
        'appearance:none;border:0;cursor:pointer;' +
        'font:500 14px/20px "Google Sans",Roboto,Arial,sans-serif;' +
        'padding:8px 18px;border-radius:20px;' +
      '}' +
      '#' + BTN_ID + '{background:#1a73e8;color:#fff}' +
      '#' + BTN_ID + ':hover{background:#1765cc}' +
      '#' + BTN_ID + '[data-state="busy"]{opacity:.72;cursor:wait}' +
      '#' + BTN_ID + '[data-state="ok"]{background:#188038}' +
      '#' + BTN_ID + '[data-state="ok"]:hover{background:#137333}' +
      '#' + BTN_ID + '[data-state="err"]{background:#c5221f}' +
      '#' + REMOVE_ID + '{background:#fff;color:#c5221f;border:1px solid #dadce0}' +
      '#' + REMOVE_ID + ':hover{background:#fce8e6}' +
      '#' + WRAP_ID + '[data-fallback="1"]{position:fixed;z-index:2147483646;right:18px;bottom:18px;box-shadow:0 8px 24px rgba(0,0,0,.28);padding:4px;border-radius:24px;background:#fff}' +
      '[data-schai-cws-hide="1"]{display:none!important}';
    (document.head || document.documentElement).appendChild(s);
  };

  const collectButtons = (root, acc) => {
    if (!root || !root.querySelectorAll) return acc;
    const nodes = root.querySelectorAll('button, [role="button"], a, cr-button, material-button');
    for (const el of nodes) acc.push(el);
    const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const el of all) {
      if (el.shadowRoot) collectButtons(el.shadowRoot, acc);
    }
    return acc;
  };

  const findOfficial = () => {
    const nodes = collectButtons(document, []);
    let fuzzy = null;
    for (const el of nodes) {
      if (!el || el.id === BTN_ID || el.id === REMOVE_ID) continue;
      const t = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^(add to chrome|добавить в chrome|установить)$/i.test(t)) return el;
      if (!fuzzy && looksInstall(el)) fuzzy = el;
    }
    return fuzzy;
  };

  const startInstall = () => {
    if (ui.state === 'busy') return;
    if (ui.state === 'ok') {
      postAction('open');
      return;
    }
    applyState('busy');
    armWatchdog();
    postAction('install');
  };

  const ensureButtons = () => {
    let wrap = document.getElementById(WRAP_ID);
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = WRAP_ID;
      wrap.setAttribute('data-schai-cws', 'wrap');
    }
    let btn = document.getElementById(BTN_ID);
    if (!btn) {
      btn = document.createElement('button');
      btn.id = BTN_ID;
      btn.type = 'button';
      btn.textContent = 'Установить в Schai';
      btn.setAttribute('data-schai-cws', 'install');
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        startInstall();
      });
      wrap.appendChild(btn);
    }
    let remove = document.getElementById(REMOVE_ID);
    if (!remove) {
      remove = document.createElement('button');
      remove.id = REMOVE_ID;
      remove.type = 'button';
      remove.textContent = 'Удалить';
      remove.hidden = true;
      remove.setAttribute('data-schai-cws', 'remove');
      remove.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (ui.state === 'busy') return;
        applyState('busy');
        armWatchdog();
        postAction('remove');
      });
      wrap.appendChild(remove);
    }
    return wrap;
  };

  const hideGuestNoise = () => {
    try {
      const nodes = document.querySelectorAll('body *');
      for (const el of nodes) {
        if (!el || el.childElementCount > 3) continue;
        const t = String(el.textContent || '').trim();
        if (t.length < 12 || t.length > 180) continue;
        if (/needs chrome|нужен chrome|только в chrome|available on chrome|инкогнито|incognito|гостев|guest mode/i.test(t)) {
          el.setAttribute('data-schai-cws-hide', '1');
        }
      }
    } catch (_) {
      /* ignore */
    }
  };

  const askStatus = () => {
    const path = String(location.pathname || '');
    if (statusAskedFor === path) return;
    statusAskedFor = path;
    postAction('status');
  };

  const mount = () => {
    if (!/\/(?:detail|webstore\/detail)\//i.test(location.pathname || '')) {
      const leftover = document.getElementById(WRAP_ID);
      if (leftover) leftover.remove();
      return;
    }
    if (ui.lastPath && ui.lastPath !== location.pathname) {
      ui.state = '';
      ui.name = '';
      ui.error = '';
      statusAskedFor = '';
    }
    ui.lastPath = location.pathname;
    ensureStyle();
    hideGuestNoise();
    const wrap = ensureButtons();
    applyState(ui.state, ui.error, ui.name);
    const official = findOfficial();
    if (official && official.parentNode) {
      wrap.removeAttribute('data-fallback');
      if (wrap.parentNode !== official.parentNode) {
        official.parentNode.insertBefore(wrap, official);
      }
    } else if (!wrap.parentNode || wrap.getAttribute('data-fallback') === '1') {
      wrap.setAttribute('data-fallback', '1');
      if (wrap.parentNode !== document.documentElement && wrap.parentNode !== document.body) {
        (document.body || document.documentElement).appendChild(wrap);
      }
    }
    askStatus();
  };

  document.addEventListener(
    'click',
    (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('#' + WRAP_ID)) return;
      const btn = t.closest('button, [role="button"], a, cr-button, material-button');
      if (!looksInstall(btn)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      startInstall();
    },
    true
  );

  const onResult = (data) => {
    if (!data || typeof data !== 'object') return;
    const action = data.action || (data.__schaiCwsInstallResult ? 'install' : '');
    const name = data.item && data.item.name;
    if (action === 'status') {
      if (data.installed || data.present) applyState('ok', '', name);
      else if (ui.state === 'ok') applyState('', '', '');
      return;
    }
    clearWatchdog();
    if (action === 'remove') {
      if (data.ok) applyState('', '', '');
      else applyState('err', data.error || 'Не удалось удалить');
      return;
    }
    if (action === 'open') {
      if (!data.ok) applyState('err', data.error || 'Не удалось открыть');
      else applyState('ok', '', name);
      return;
    }
    if (data.ok) applyState('ok', '', name);
    else applyState('err', data.error || 'Ошибка установки', name);
  };

  window.__schaiCwsOnResult = onResult;

  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (!data || typeof data !== 'object') return;
    if (data.__schaiCwsInstallResult || data.__schaiCwsResult) onResult(data);
  });

  let scheduled = 0;
  const schedule = () => {
    if (scheduled) return;
    scheduled = window.setTimeout(() => {
      scheduled = 0;
      mount();
    }, 160);
  };

  try {
    const mo = new MutationObserver(schedule);
    if (document.documentElement) {
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  } catch (_) {
    /* ignore */
  }
  ['pushState', 'replaceState'].forEach((key) => {
    try {
      const orig = history[key];
      if (typeof orig !== 'function') return;
      history[key] = function () {
        const result = orig.apply(this, arguments);
        schedule();
        return result;
      };
    } catch (_) {
      /* ignore */
    }
  });
  window.addEventListener('popstate', schedule);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
  window.addEventListener('load', mount, { once: true });
  setInterval(mount, 2000);
}

function chromeStoreInjectionSource() {
  return `(${chromeStorePageScript.toString()})();`;
}

module.exports = {
  isChromeWebStoreUrl,
  parseExtensionIdFromUrl,
  buildCrxDownloadUrl,
  crxDownloadHeaders,
  crxDownloadRequest,
  withTimeout,
  chromeStoreInjectionSource,
  chromeStorePageScript,
  CWS_HOSTS,
  CRX_DOWNLOAD_TIMEOUT_MS,
  CWS_INSTALL_TIMEOUT_MS,
};
