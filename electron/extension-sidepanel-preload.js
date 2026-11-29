'use strict';

/**
 * Service-worker preload: expose chrome.sidePanel without replacing chrome.
 * (Assigning globalThis.chrome = … wipes Electron's extension APIs.)
 */

const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL_SET = 'schai:ext-sidepanel-set';
const CHANNEL_GET = 'schai:ext-sidepanel-get';
const CHANNEL_OPEN = 'schai:ext-sidepanel-open';
const CHANNEL_OPEN_TAB = 'schai:ext-open-tab';
const CHANNEL_BEHAVIOR_SET = 'schai:ext-sidepanel-behavior-set';
const CHANNEL_BEHAVIOR_GET = 'schai:ext-sidepanel-behavior-get';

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
  // SW isolated world has no setInterval — never probe here.
  inject();
}

function inject() {
  try {
    contextBridge.exposeInMainWorld('__schaiSidePanelBridge', {
      set: (details) => ipcRenderer.invoke(CHANNEL_SET, details || {}),
      get: (details) => ipcRenderer.invoke(CHANNEL_GET, details || {}),
      open: (details) => ipcRenderer.invoke(CHANNEL_OPEN, details || {}),
      openTab: (details) => ipcRenderer.invoke(CHANNEL_OPEN_TAB, details || {}),
      setBehavior: (details) => ipcRenderer.invoke(CHANNEL_BEHAVIOR_SET, details || {}),
      getBehavior: (details) => ipcRenderer.invoke(CHANNEL_BEHAVIOR_GET, details || {}),
    });
  } catch (_) {
    /* already exposed */
  }

  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const bridge = globalThis.__schaiSidePanelBridge;
        if (!bridge) return;

        const withExtId = (details) => {
          let extId = '';
          try {
            extId = String(globalThis.chrome?.runtime?.id || '');
          } catch (_) {
            /* ignore */
          }
          return { ...(details || {}), extId };
        };

        const asPromise = (run, callback) => {
          const p = Promise.resolve(run());
          if (typeof callback === 'function') {
            p.then((v) => {
              try {
                callback(v);
              } catch (_) {
                /* ignore */
              }
            }).catch((err) => {
              try {
                if (globalThis.chrome?.runtime) {
                  globalThis.chrome.runtime.lastError = {
                    message: String(err && err.message ? err.message : err || 'sidePanel failed'),
                  };
                }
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

        const api = {
          setOptions(details, callback) {
            return asPromise(() => bridge.set(withExtId(details)), callback);
          },
          getOptions(details, callback) {
            return asPromise(() => bridge.get(withExtId(details || {})), callback);
          },
          open(details, callback) {
            return asPromise(() => bridge.open(withExtId(details || {})), callback);
          },
          setPanelBehavior(behavior, callback) {
            return asPromise(() => bridge.setBehavior(withExtId(behavior || {})), callback);
          },
          getPanelBehavior(callback) {
            return asPromise(() => bridge.getBehavior(withExtId({})), callback);
          },
        };

        const apply = () => {
          if (typeof globalThis.chrome === 'undefined' || !globalThis.chrome) return false;
          try {
            Object.defineProperty(globalThis.chrome, 'sidePanel', {
              configurable: true,
              enumerable: true,
              writable: true,
              value: api,
            });
          } catch (_) {
            try {
              globalThis.chrome.sidePanel = api;
            } catch {
              return false;
            }
          }
          try {
            if (globalThis.chrome.runtime && typeof globalThis.chrome.runtime.getContexts !== 'function') {
              globalThis.chrome.runtime.getContexts = async () => [];
            }
            if (globalThis.chrome.runtime && !globalThis.chrome.runtime.ContextType) {
              globalThis.chrome.runtime.ContextType = {
                TAB: 'TAB',
                POPUP: 'POPUP',
                BACKGROUND: 'BACKGROUND',
                OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT',
                SIDE_PANEL: 'SIDE_PANEL',
              };
            }
            if (globalThis.chrome.runtime && !globalThis.chrome.runtime.OnInstalledReason) {
              globalThis.chrome.runtime.OnInstalledReason = {
                INSTALL: 'install',
                UPDATE: 'update',
                CHROME_UPDATE: 'chrome_update',
                SHARED_MODULE_UPDATE: 'shared_module_update',
              };
            }
            if (globalThis.chrome.runtime && !globalThis.chrome.runtime.onMessageExternal) {
              globalThis.chrome.runtime.onMessageExternal = {
                addListener() {},
                removeListener() {},
                hasListener() {
                  return false;
                },
              };
            }
          } catch (_) {
            /* ignore */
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
    console.warn('[schai] chrome.sidePanel inject failed', err && err.message ? err.message : err);
  }
}

install();
