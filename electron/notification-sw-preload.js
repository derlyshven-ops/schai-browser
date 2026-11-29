'use strict';

/**
 * Website / extension service workers call registration.showNotification().
 * Electron WebContentsView often never paints that toast — forward to main.
 */
const { contextBridge, ipcRenderer } = require('electron');

function scopeUrl() {
  try {
    return String(globalThis.registration?.scope || globalThis.location?.href || '');
  } catch {
    return '';
  }
}

function send(title, options) {
  try {
    ipcRenderer.send('schai:page-notification', {
      title: String(title || ''),
      body: String((options && (options.body || options.message)) || ''),
      tag: String((options && options.tag) || ''),
      silent: !!(options && options.silent),
      url: scopeUrl(),
    });
  } catch (_) {
    /* ignore */
  }
}

try {
  contextBridge.exposeInMainWorld('__schaiSwNotify', {
    show: (title, options) => send(title, options || {}),
  });
} catch (_) {
  /* SW / already exposed */
}

function patchPrototype() {
  const proto = globalThis.ServiceWorkerRegistration && globalThis.ServiceWorkerRegistration.prototype;
  if (!proto || proto.__schaiNotifyPatched) return;
  const orig = proto.showNotification;
  if (typeof orig !== 'function') return;
  proto.showNotification = function schaiShowNotification(title, options) {
    try {
      if (typeof globalThis.__schaiSwNotify?.show === 'function') {
        globalThis.__schaiSwNotify.show(title, options || {});
      } else {
        send(title, options || {});
      }
    } catch (_) {
      /* ignore */
    }
    return orig.call(this, title, options);
  };
  proto.__schaiNotifyPatched = true;
}

function patchPushHandler() {
  if (globalThis.__schaiPushPatched) return;
  globalThis.__schaiPushPatched = true;
  globalThis.addEventListener('push', (event) => {
    let title = 'Schai';
    let body = '';
    try {
      const raw = event.data?.text?.() || '';
      if (raw) {
        try {
          const json = JSON.parse(raw);
          title = String(json.title || json.notification?.title || title);
          body = String(json.body || json.message || json.notification?.body || '');
        } catch {
          body = raw.slice(0, 400);
        }
      }
    } catch (_) {
      /* ignore */
    }
    try {
      if (typeof globalThis.__schaiSwNotify?.show === 'function') {
        globalThis.__schaiSwNotify.show(title, { body });
      } else {
        send(title, { body });
      }
    } catch (_) {
      /* ignore */
    }
  });
}

try {
  contextBridge.executeInMainWorld({
    func: () => {
      patchPrototype();
      patchPushHandler();
    },
  });
} catch (_) {
  try {
    patchPrototype();
    patchPushHandler();
  } catch (_) {
    /* ignore */
  }
}
