'use strict';

/**
 * Runs in every frame. On claude.ai (tab or iframe inside the Claude
 * side panel) it:
 *  1. Implements chrome.runtime.sendMessage / connect for
 *     externally_connectable → the Claude service worker.
 *  2. Clicks OneTrust Accept so the cookie wall does not hide the panel.
 */

const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL_SEND = 'schai:ext-external-send';
const CHANNEL_IDS = 'schai:ext-external-ids';
const CLAUDE_ID = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';

function pageHost() {
  try {
    return String(globalThis.location?.hostname || '');
  } catch {
    return '';
  }
}

function isClaudePage() {
  const host = pageHost();
  return /(^|\.)claude\.ai$/i.test(host);
}

function isClaudeSensitivePath() {
  try {
    const path = String(globalThis.location?.pathname || '');
    return (
      /^\/oauth\//i.test(path) ||
      /^\/cdn-cgi\//i.test(path) ||
      /^\/login\b/i.test(path)
    );
  } catch {
    return false;
  }
}

function isCloudflareHost() {
  const host = pageHost();
  return /(^|\.)cloudflare\.com$/i.test(host);
}

function shouldInstallExternalBridge() {
  if (isCloudflareHost()) return false;
  if (!isClaudePage()) return false;
  if (isClaudeSensitivePath()) return false;
  return true;
}

if (shouldInstallExternalBridge()) {
  try {
    contextBridge.exposeInMainWorld('__schaiExtExternal', {
      send: (details) => ipcRenderer.invoke(CHANNEL_SEND, details || {}),
      ids: () => ipcRenderer.invoke(CHANNEL_IDS).catch(() => [CLAUDE_ID]),
    });
  } catch (_) {
    /* already exposed */
  }
}

function runPageInject(fn) {
  try {
    contextBridge.executeInMainWorld({ func: fn });
  } catch (_) {
    try {
      fn();
    } catch (err) {
      console.warn('[schai] claude external runtime failed', err && err.message ? err.message : err);
    }
  }
}

if (shouldInstallExternalBridge()) {
runPageInject(() => {
      const host = String(globalThis.location?.hostname || '');
      if (!/(^|\.)claude\.ai$/i.test(host)) return;
      if (isClaudeSensitivePath()) return;

      const emptyEvent = () => ({
        addListener() {},
        removeListener() {},
        hasListener() {
          return false;
        },
      });

      if (!globalThis.chrome) {
        try {
          globalThis.chrome = {};
        } catch (_) {
          /* ignore */
        }
      }
      if (!globalThis.chrome) return;
      if (!globalThis.chrome.runtime) {
        try {
          globalThis.chrome.runtime = {};
        } catch (_) {
          /* ignore */
        }
      }
      const runtime = globalThis.chrome.runtime;
      if (!runtime) return;

      const bridge = globalThis.__schaiExtExternal;
      const asPromise = (run, callback) => {
        const p = Promise.resolve().then(run);
        if (typeof callback === 'function') {
          p.then((value) => {
            try {
              callback(value);
            } catch (_) {
              /* ignore */
            }
          }).catch((err) => {
            try {
              runtime.lastError = { message: String(err && err.message ? err.message : err) };
            } catch (_) {
              /* ignore */
            }
            try {
              callback();
            } catch (_) {
              /* ignore */
            }
          });
        }
        return p;
      };

      runtime.sendMessage = function sendMessage(extensionId, message, options, callback) {
        let extId = extensionId;
        let msg = message;
        let cb = callback;
        if (typeof options === 'function') cb = options;
        if (typeof extId === 'object' && extId != null && typeof message !== 'object') {
          cb = typeof message === 'function' ? message : cb;
          msg = extId;
          extId = '';
        }
        if (typeof message === 'function') {
          cb = message;
          msg = extId;
          extId = '';
        }
        return asPromise(async () => {
          const ids = bridge && typeof bridge.ids === 'function' ? await bridge.ids() : [];
          const target = String(extId || (ids && ids[0]) || 'fcoeoabgfenejglbffodgkkbkcdhcgfn');
          if (!bridge || typeof bridge.send !== 'function') {
            throw new Error("Couldn't establish connection. Receiving end does not exist.");
          }
          const payload = {
            extensionId: target,
            message: msg,
            origin: String(globalThis.location?.origin || 'https://claude.ai'),
            url: String(globalThis.location?.href || 'https://claude.ai/'),
          };
          let result = await bridge.send(payload);
          if (result && result.success === false && /extension_not_responding|no_listeners|no_deliver/i.test(String(result.error || ''))) {
            await new Promise((resolve) => globalThis.setTimeout(resolve, 250));
            result = await bridge.send(payload);
          }
          if (result && result.success === false && result.error) {
            throw new Error(result.error === 'extension_not_responding'
              ? "Could not establish connection. Receiving end does not exist."
              : String(result.error));
          }
          return result;
        }, cb);
      };

      runtime.connect = function connect(extensionId, connectInfo) {
        const extId =
          typeof extensionId === 'string'
            ? extensionId
            : 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
        const listeners = [];
        const disconnectListeners = [];
        const port = {
          name: String((connectInfo && connectInfo.name) || ''),
          sender: { id: extId },
          onMessage: {
            addListener(fn) {
              if (typeof fn === 'function') listeners.push(fn);
            },
            removeListener(fn) {
              const i = listeners.indexOf(fn);
              if (i >= 0) listeners.splice(i, 1);
            },
            hasListener(fn) {
              return listeners.includes(fn);
            },
          },
          onDisconnect: {
            addListener(fn) {
              if (typeof fn === 'function') disconnectListeners.push(fn);
            },
            removeListener(fn) {
              const i = disconnectListeners.indexOf(fn);
              if (i >= 0) disconnectListeners.splice(i, 1);
            },
            hasListener(fn) {
              return disconnectListeners.includes(fn);
            },
          },
          postMessage(message) {
            void runtime.sendMessage(extId, message, (reply) => {
              for (const fn of listeners.slice()) {
                try {
                  fn(reply, port);
                } catch (_) {
                  /* ignore */
                }
              }
            });
          },
          disconnect() {
            for (const fn of disconnectListeners.slice()) {
              try {
                fn(port);
              } catch (_) {
                /* ignore */
              }
            }
          },
        };
        const beat = globalThis.setInterval(() => {
          void runtime.sendMessage(extId, { type: 'ping' }, (reply) => {
            if (reply == null) return;
            for (const fn of listeners.slice()) {
              try {
                fn(reply, port);
              } catch (_) {
                /* ignore */
              }
            }
          });
        }, 10000);
        const origDisconnect = port.disconnect;
        port.disconnect = function disconnect() {
          try {
            globalThis.clearInterval(beat);
          } catch (_) {
            /* ignore */
          }
          origDisconnect();
        };
        void runtime.sendMessage(extId, { type: 'ping' }, () => {});
        return port;
      };

      if (!runtime.onMessage) runtime.onMessage = emptyEvent();
      if (!runtime.onConnect) runtime.onConnect = emptyEvent();

      const dismissCookieWall = () => {
        try {
          const root = globalThis.document;
          if (!root) return false;
          const nodes = [
            ...root.querySelectorAll(
              'button, [role="button"], a, input[type="button"], input[type="submit"]'
            ),
          ];
          const accept = nodes.find((el) => {
            const id = String(el.id || '');
            const cls = String(el.className || '');
            const text = String(el.innerText || el.textContent || el.value || '')
              .replace(/\s+/g, ' ')
              .trim();
            if (/onetrust-accept-btn-handler/i.test(id) || /onetrust-accept/i.test(cls)) {
              return true;
            }
            return /^(Accept|Accept all|Accept All|I agree|Agree|Принять|Принять все)$/i.test(text);
          });
          if (accept) {
            accept.click();
            return true;
          }
          const banner = root.querySelector('#onetrust-banner-sdk, #onetrust-consent-sdk, [id*="onetrust"]');
          if (banner) {
            banner.style.setProperty('display', 'none', 'important');
            banner.style.setProperty('visibility', 'hidden', 'important');
          }
        } catch (_) {
          /* ignore */
        }
        return false;
      };

      const watchCookies = () => {
        if (globalThis.document?.__schaiCookieDismiss) return;
        if (globalThis.document) globalThis.document.__schaiCookieDismiss = true;
        dismissCookieWall();
        try {
          const mo = new MutationObserver(() => dismissCookieWall());
          mo.observe(globalThis.document.documentElement || globalThis.document.body, {
            childList: true,
            subtree: true,
          });
        } catch (_) {
          /* ignore */
        }
        globalThis.setTimeout(dismissCookieWall, 400);
        globalThis.setTimeout(dismissCookieWall, 1500);
        globalThis.setTimeout(dismissCookieWall, 4000);
      };

      if (!globalThis.document || globalThis.document.readyState === 'loading') {
        globalThis.document?.addEventListener('DOMContentLoaded', watchCookies, { once: true });
      } else {
        watchCookies();
      }
});
}

if (shouldInstallExternalBridge()) {
  const tick = () => {
    try {
      ipcRenderer.invoke(CHANNEL_IDS).catch(() => {});
    } catch (_) {
      /* ignore */
    }
  };
  tick();
}
