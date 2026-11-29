'use strict';

/**
 * Service-worker preload for extension SWs.
 * Expose chrome.proxy into the SW main world without replacing chrome itself
 * (replacing chrome blanks Browsec / other extension UIs).
 */

const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL_SET = 'schai:ext-proxy-set';
const CHANNEL_CLEAR = 'schai:ext-proxy-clear';
const CHANNEL_GET = 'schai:ext-proxy-get';

function looksLikeExtensionSw() {
  try {
    const href = String(globalThis.location?.href || '');
    if (href.startsWith('chrome-extension://')) return true;
  } catch (_) {
    /* ignore */
  }
  try {
    const scope = String(globalThis.registration?.scope || '');
    if (scope.startsWith('chrome-extension://')) return true;
  } catch (_) {
    /* ignore */
  }
  return false;
}

function install() {
  // This preload is session-wide for all SWs; skip ordinary site workers when possible.
  // Extension SW location/scope is often available; if not, still try (harmless if chrome missing).
  if (!looksLikeExtensionSw()) {
    // Site SW: bail unless chrome.runtime.id appears (extension).
    let probes = 0;
    const probe = setInterval(() => {
      probes += 1;
      let ext = looksLikeExtensionSw();
      try {
        ext = ext || !!(typeof chrome !== 'undefined' && chrome?.runtime?.id);
      } catch (_) {
        /* ignore */
      }
      if (ext) {
        clearInterval(probe);
        inject();
      } else if (probes > 30) {
        clearInterval(probe);
      }
    }, 30);
    return;
  }
  inject();
}

function inject() {
  try {
    contextBridge.exposeInMainWorld('__schaiProxyBridge', {
      set: (details) => ipcRenderer.invoke(CHANNEL_SET, details || {}),
      clear: (details) => ipcRenderer.invoke(CHANNEL_CLEAR, details || {}),
      get: (details) => ipcRenderer.invoke(CHANNEL_GET, details || {}),
    });
  } catch (_) {
    /* already exposed */
  }

  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const bridge = globalThis.__schaiProxyBridge;
        if (!bridge) return;

        const buildApi = () => {
          const changeListeners = [];
          const errorListeners = [];
          return {
            settings: {
              set(details, callback) {
                Promise.resolve(bridge.set(details))
                  .then((result) => {
                    for (const fn of changeListeners) {
                      try {
                        fn(result);
                      } catch (_) {
                        /* ignore */
                      }
                    }
                    if (typeof callback === 'function') callback();
                  })
                  .catch((err) => {
                    try {
                      if (globalThis.chrome && globalThis.chrome.runtime) {
                        globalThis.chrome.runtime.lastError = {
                          message: String(err && err.message ? err.message : err || 'proxy set failed'),
                        };
                      }
                    } catch (_) {
                      /* ignore */
                    }
                    if (typeof callback === 'function') callback();
                  });
              },
              clear(details, callback) {
                Promise.resolve(bridge.clear(details))
                  .then((result) => {
                    for (const fn of changeListeners) {
                      try {
                        fn(result);
                      } catch (_) {
                        /* ignore */
                      }
                    }
                    if (typeof callback === 'function') callback();
                  })
                  .catch(() => {
                    if (typeof callback === 'function') callback();
                  });
              },
              get(_details, callback) {
                Promise.resolve(bridge.get({}))
                  .then((result) => {
                    if (typeof callback === 'function') {
                      callback(result || { value: { mode: 'system' } });
                    }
                  })
                  .catch(() => {
                    if (typeof callback === 'function') {
                      callback({
                        value: { mode: 'system' },
                        levelOfControl: 'controllable_by_this_extension',
                      });
                    }
                  });
              },
              onChange: {
                addListener(fn) {
                  if (typeof fn === 'function') changeListeners.push(fn);
                },
                removeListener(fn) {
                  const i = changeListeners.indexOf(fn);
                  if (i >= 0) changeListeners.splice(i, 1);
                },
                hasListener(fn) {
                  return changeListeners.includes(fn);
                },
              },
            },
            onProxyError: {
              addListener(fn) {
                if (typeof fn === 'function') errorListeners.push(fn);
              },
              removeListener(fn) {
                const i = errorListeners.indexOf(fn);
                if (i >= 0) errorListeners.splice(i, 1);
              },
              hasListener(fn) {
                return errorListeners.includes(fn);
              },
            },
          };
        };

        const apply = () => {
          // CRITICAL: never assign globalThis.chrome = … — that wipes extension APIs.
          if (typeof globalThis.chrome === 'undefined' || !globalThis.chrome) return false;
          const api = buildApi();
          try {
            Object.defineProperty(globalThis.chrome, 'proxy', {
              configurable: true,
              enumerable: true,
              writable: true,
              value: api,
            });
          } catch (_) {
            try {
              globalThis.chrome.proxy = api;
            } catch {
              return false;
            }
          }
          return true;
        };

        if (apply()) return;
        let n = 0;
        const t = setInterval(() => {
          n += 1;
          if (apply() || n > 50) clearInterval(t);
        }, 20);
      },
    });
  } catch (err) {
    console.warn('[schai] chrome.proxy inject failed', err && err.message ? err.message : err);
  }
}

install();
