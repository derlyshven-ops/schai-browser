'use strict';

/**
 * Early stubs for Chrome APIs Electron does not implement (tabGroups, identity,
 * notifications, sidePanel, …). Claude's sidepanel/SW evaluate
 * chrome.tabGroups.Color at module load — without this the UI never mounts.
 *
 * Only touches chrome-extension:// pages. Never replaces globalThis.chrome.
 */

const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL_SET = 'schai:ext-sidepanel-set';
const CHANNEL_GET = 'schai:ext-sidepanel-get';
const CHANNEL_OPEN = 'schai:ext-sidepanel-open';
const CHANNEL_OPEN_TAB = 'schai:ext-open-tab';
const CHANNEL_BEHAVIOR_SET = 'schai:ext-sidepanel-behavior-set';
const CHANNEL_BEHAVIOR_GET = 'schai:ext-sidepanel-behavior-get';
const CHANNEL_COOKIES_GET = 'schai:ext-cookies-get';
const CHANNEL_COOKIES_GET_ALL = 'schai:ext-cookies-get-all';
const CHANNEL_TABS_QUERY = 'schai:ext-tabs-query';
const CHANNEL_TABS_GET = 'schai:ext-tabs-get';
const CHANNEL_PERM_CONTAINS = 'schai:ext-permissions-contains';
const CHANNEL_PERM_GET_ALL = 'schai:ext-permissions-get-all';
const CHANNEL_PERM_REQUEST = 'schai:ext-permissions-request';
const CHANNEL_PANEL_RELOAD = 'schai:ext-panel-reload';
const CHANNEL_FETCH_SESSION = 'schai:ext-fetch-session';
const CHANNEL_IDENTITY_WAIT = 'schai:ext-identity-wait';
const CHANNEL_EXTERNAL_IN = 'schai:ext-external-in';
const CHANNEL_EXTERNAL_OUT = 'schai:ext-external-out';

function hrefOrScope() {
  let href = '';
  let scope = '';
  try {
    href = String(globalThis.location?.href || '');
  } catch (_) {
    /* ignore */
  }
  try {
    scope = String(globalThis.registration?.scope || '');
  } catch (_) {
    /* ignore */
  }
  return { href, scope };
}

const { href: isolatedHref, scope: isolatedScope } = hrefOrScope();
const isolatedLooksExt =
  isolatedHref.startsWith('chrome-extension://') ||
  isolatedScope.startsWith('chrome-extension://');
const   isolatedIsServiceWorker =
  isolatedScope.startsWith('chrome-extension://') || typeof globalThis.document === 'undefined';

const notifyBridge = {
  create: (payload) => ipcRenderer.invoke('schai:ext-notification-create', payload || {}),
};

if (isolatedIsServiceWorker) {
  globalThis.__schaiNotifyBridge = Object.freeze(notifyBridge);
  globalThis.__schaiSidePanelBridge = Object.freeze({
    set: (details) => ipcRenderer.invoke(CHANNEL_SET, details || {}),
    get: (details) => ipcRenderer.invoke(CHANNEL_GET, details || {}),
    open: (details) => ipcRenderer.invoke(CHANNEL_OPEN, details || {}),
    openTab: (details) => ipcRenderer.invoke(CHANNEL_OPEN_TAB, details || {}),
    setBehavior: (details) => ipcRenderer.invoke(CHANNEL_BEHAVIOR_SET, details || {}),
    getBehavior: (details) => ipcRenderer.invoke(CHANNEL_BEHAVIOR_GET, details || {}),
  });
  globalThis.__schaiExtHostBridge = Object.freeze({
    cookiesGet: (details) => ipcRenderer.invoke(CHANNEL_COOKIES_GET, details || {}),
    cookiesGetAll: (details) => ipcRenderer.invoke(CHANNEL_COOKIES_GET_ALL, details || {}),
    tabsQuery: (details) => ipcRenderer.invoke(CHANNEL_TABS_QUERY, details || {}),
    tabsGet: (tabId) => ipcRenderer.invoke(CHANNEL_TABS_GET, tabId),
    permissionsContains: (details) => ipcRenderer.invoke(CHANNEL_PERM_CONTAINS, details || {}),
    permissionsGetAll: () => ipcRenderer.invoke(CHANNEL_PERM_GET_ALL),
    permissionsRequest: (details) => ipcRenderer.invoke(CHANNEL_PERM_REQUEST, details || {}),
    offscreenCreate: (details) => ipcRenderer.invoke('schai:ext-offscreen-create', details || {}),
    offscreenHas: () => ipcRenderer.invoke('schai:ext-offscreen-has'),
    offscreenClose: () => ipcRenderer.invoke('schai:ext-offscreen-close'),
    reloadPanel: () => ipcRenderer.invoke(CHANNEL_PANEL_RELOAD),
    fetchSession: (details) => ipcRenderer.invoke(CHANNEL_FETCH_SESSION, details || {}),
    waitIdentity: (details) => ipcRenderer.invoke(CHANNEL_IDENTITY_WAIT, details || {}),
  });
}

if (isolatedLooksExt) {
  try {
        contextBridge.exposeInMainWorld('__schaiNotifyBridge', notifyBridge);
  } catch (_) {
    /* already exposed */
  }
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
        contextBridge.exposeInMainWorld('__schaiExtHostBridge', {
          cookiesGet: (details) => ipcRenderer.invoke(CHANNEL_COOKIES_GET, details || {}),
          cookiesGetAll: (details) => ipcRenderer.invoke(CHANNEL_COOKIES_GET_ALL, details || {}),
          tabsQuery: (details) => ipcRenderer.invoke(CHANNEL_TABS_QUERY, details || {}),
          tabsGet: (tabId) => ipcRenderer.invoke(CHANNEL_TABS_GET, tabId),
          permissionsContains: (details) => {
            const perms = [].concat((details && details.permissions) || []);
            if (perms.includes('nativeMessaging')) return Promise.resolve(false);
            return ipcRenderer.invoke(CHANNEL_PERM_CONTAINS, details || {}).catch(() => true);
          },
          permissionsGetAll: () => ipcRenderer.invoke(CHANNEL_PERM_GET_ALL).catch(() => ({ permissions: [], origins: [] })),
          permissionsRequest: (details) => {
            const perms = [].concat((details && details.permissions) || []);
            if (perms.includes('nativeMessaging')) return Promise.resolve(false);
            return ipcRenderer.invoke(CHANNEL_PERM_REQUEST, details || {}).catch(() => true);
          },
          offscreenCreate: (details) =>
            ipcRenderer.invoke('schai:ext-offscreen-create', details || {}).catch(() => ({ ok: true })),
          offscreenHas: () => ipcRenderer.invoke('schai:ext-offscreen-has').catch(() => false),
          offscreenClose: () => ipcRenderer.invoke('schai:ext-offscreen-close').catch(() => {}),
          reloadPanel: () => ipcRenderer.invoke(CHANNEL_PANEL_RELOAD),
          fetchSession: (details) => ipcRenderer.invoke(CHANNEL_FETCH_SESSION, details || {}),
          waitIdentity: (details) => ipcRenderer.invoke(CHANNEL_IDENTITY_WAIT, details || {}),
        });
  } catch (_) {
    /* already exposed */
  }
}

if (isolatedLooksExt || isolatedIsServiceWorker) {
  try {
    ipcRenderer.on(CHANNEL_EXTERNAL_IN, async (_e, payload) => {
      const id = payload && payload.id;
      const deliver = async (message, sender) => {
        if (typeof globalThis.__schaiDeliverExternal === 'function') {
          return globalThis.__schaiDeliverExternal(message, sender);
        }
        return { responded: false, reason: 'no_deliver' };
      };
      try {
        let result;
        try {
          result = await contextBridge.executeInMainWorld({
            func: (message, sender) => {
              if (typeof globalThis.__schaiDeliverExternal === 'function') {
                return globalThis.__schaiDeliverExternal(message, sender);
              }
              return { responded: false, reason: 'no_deliver' };
            },
            args: [payload && payload.message, payload && payload.sender],
          });
        } catch (_) {
          result = { responded: false, reason: 'no_deliver' };
        }
        if (!result || result.reason === 'no_deliver' || result.reason === 'no_listeners') {
          const isolated = await deliver(payload && payload.message, payload && payload.sender);
          if (isolated && isolated.responded) result = isolated;
          else if (!result || result.reason === 'no_deliver') result = isolated;
        }
        ipcRenderer.send(CHANNEL_EXTERNAL_OUT, { id, result });
      } catch (err) {
        ipcRenderer.send(CHANNEL_EXTERNAL_OUT, {
          id,
          error: String(err && err.message ? err.message : err),
        });
      }
    });
  } catch (_) {
    /* SW / frame without ipc */
  }
}

function runChromeStubs(fn) {
  try {
    contextBridge.executeInMainWorld({ func: fn });
  } catch (_) {
    try {
      fn();
    } catch (err) {
      console.warn('[schai] chrome API stubs failed', err && err.message ? err.message : err);
    }
  }
}

runChromeStubs(() => {
      const apply = () => {
        const href = String(globalThis.location?.href || '');
        const scope = String(globalThis.registration?.scope || '');
        const extPage =
          href.startsWith('chrome-extension://') ||
          scope.startsWith('chrome-extension://') ||
          !!(globalThis.chrome && globalThis.chrome.runtime && globalThis.chrome.runtime.id);
        if (!extPage) return false;
        if (typeof globalThis.chrome === 'undefined' || !globalThis.chrome) return false;

        const defineIfMissing = (obj, key, value) => {
          if (obj[key] != null) return;
          try {
            Object.defineProperty(obj, key, {
              configurable: true,
              enumerable: true,
              writable: true,
              value,
            });
          } catch (_) {
            try {
              obj[key] = value;
            } catch {
              /* ignore */
            }
          }
        };

        const emptyEvent = () => ({
          addListener() {},
          removeListener() {},
          hasListener() {
            return false;
          },
        });

        const Color = {
          GREY: 'grey',
          BLUE: 'blue',
          RED: 'red',
          YELLOW: 'yellow',
          GREEN: 'green',
          PINK: 'pink',
          PURPLE: 'purple',
          CYAN: 'cyan',
          ORANGE: 'orange',
        };

        defineIfMissing(globalThis.chrome, 'tabGroups', {
          TAB_GROUP_ID_NONE: -1,
          Color,
          query: async () => [],
          get: async () => {
            throw new Error('No tab group');
          },
          update: async () => {},
          move: async () => {},
          onCreated: emptyEvent(),
          onUpdated: emptyEvent(),
          onMoved: emptyEvent(),
          onRemoved: emptyEvent(),
        });
        if (globalThis.chrome.tabGroups && !globalThis.chrome.tabGroups.Color) {
          globalThis.chrome.tabGroups.Color = Color;
        }
        if (globalThis.chrome.tabGroups && globalThis.chrome.tabGroups.TAB_GROUP_ID_NONE == null) {
          globalThis.chrome.tabGroups.TAB_GROUP_ID_NONE = -1;
        }

        defineIfMissing(globalThis.chrome, 'identity', {
          getRedirectURL: (p) => {
            const id = String(globalThis.chrome?.runtime?.id || 'schai');
            return `https://${id}.chromiumapp.org/${String(p || '').replace(/^\//, '')}`;
          },
          launchWebAuthFlow: async () => {
            throw new Error('identity.launchWebAuthFlow is not available in Schai');
          },
          getAuthToken: async () => '',
          getProfileUserInfo: async () => ({ email: '', id: '' }),
          removeCachedAuthToken: async () => {},
          onSignInChanged: emptyEvent(),
        });

        const notificationListeners = {
          onClicked: [],
          onClosed: [],
          onButtonClicked: [],
        };
        const makeNotifyEvent = (store) => ({
          addListener(fn) {
            if (typeof fn === 'function' && !store.includes(fn)) store.push(fn);
          },
          removeListener(fn) {
            const i = store.indexOf(fn);
            if (i >= 0) store.splice(i, 1);
          },
          hasListener(fn) {
            return store.includes(fn);
          },
        });
        const notificationsApi = {
          create: async (idOrOpts, optsOrCb, maybeCb) => {
            let id = '';
            let options = {};
            let cb = null;
            if (idOrOpts && typeof idOrOpts === 'object') {
              options = idOrOpts;
              cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
            } else {
              id = String(idOrOpts || '');
              options = optsOrCb && typeof optsOrCb === 'object' ? optsOrCb : {};
              cb = typeof maybeCb === 'function' ? maybeCb : typeof optsOrCb === 'function' ? optsOrCb : null;
            }
            const nid = id || `n-${Date.now()}`;
            try {
              const bridge = globalThis.__schaiNotifyBridge;
              if (bridge && typeof bridge.create === 'function') {
                await bridge.create({
                  id: nid,
                  title: String(options.title || options.appName || 'Уведомление'),
                  message: String(options.message || options.body || options.contextMessage || ''),
                  silent: !!options.silent,
                });
              }
            } catch (_) {
              /* native toast is best-effort */
            }
            if (typeof cb === 'function') {
              try {
                cb(nid);
              } catch (_) {
                /* ignore */
              }
            }
            return nid;
          },
          clear: async () => true,
          getAll: async () => ({}),
          onClicked: makeNotifyEvent(notificationListeners.onClicked),
          onClosed: makeNotifyEvent(notificationListeners.onClosed),
          onButtonClicked: makeNotifyEvent(notificationListeners.onButtonClicked),
        };
        try {
          Object.defineProperty(globalThis.chrome, 'notifications', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: notificationsApi,
          });
        } catch (_) {
          try {
            globalThis.chrome.notifications = notificationsApi;
          } catch {
            defineIfMissing(globalThis.chrome, 'notifications', notificationsApi);
          }
        }

        defineIfMissing(globalThis.chrome, 'webNavigation', {
          onBeforeNavigate: emptyEvent(),
          onCommitted: emptyEvent(),
          onDOMContentLoaded: emptyEvent(),
          onCompleted: emptyEvent(),
          getAllFrames: async () => [],
        });

        defineIfMissing(globalThis.chrome, 'scripting', {
          executeScript: async () => [],
          insertCSS: async () => {},
          removeCSS: async () => {},
        });

        defineIfMissing(globalThis.chrome, 'debugger', {
          attach: async () => {},
          detach: async () => {},
          sendCommand: async () => ({}),
          getTargets: async () => [],
          onEvent: emptyEvent(),
          onDetach: emptyEvent(),
        });
        if (globalThis.chrome.debugger && !globalThis.chrome.debugger.onEvent) {
          globalThis.chrome.debugger.onEvent = emptyEvent();
        }

        defineIfMissing(globalThis.chrome, 'action', {
          onClicked: emptyEvent(),
          setIcon: async () => {},
          setTitle: async () => {},
          setBadgeText: async () => {},
          setBadgeBackgroundColor: async () => {},
        });

        if (!globalThis.chrome.alarms || !globalThis.chrome.alarms.__schaiAlarms) {
          const alarmStore = globalThis.__schaiAlarmStore || new Map();
          globalThis.__schaiAlarmStore = alarmStore;
          const alarmListeners = globalThis.__schaiAlarmListeners || [];
          globalThis.__schaiAlarmListeners = alarmListeners;
          const fireAlarm = (name) => {
            const row = alarmStore.get(name);
            if (!row) return;
            const alarm = { name: row.name, scheduledTime: Date.now(), periodInMinutes: row.periodInMinutes };
            for (const fn of alarmListeners.slice()) {
              try {
                fn(alarm);
              } catch (_) {
                /* ignore */
              }
            }
          };
          const scheduleAlarm = (name, info) => {
            const prev = alarmStore.get(name);
            if (prev && prev.timer) {
              try {
                globalThis.clearTimeout(prev.timer);
              } catch (_) {
                /* ignore */
              }
            }
            const periodInMinutes = Number(info && info.periodInMinutes) || 0;
            let delayMs = 60 * 1000;
            if (info && info.when) delayMs = Math.max(0, Number(info.when) - Date.now());
            else if (info && info.delayInMinutes != null) delayMs = Math.max(0, Number(info.delayInMinutes) * 60 * 1000);
            else if (periodInMinutes) delayMs = periodInMinutes * 60 * 1000;
            const timer = globalThis.setTimeout(() => {
              fireAlarm(name);
              const current = alarmStore.get(name);
              if (current && current.periodInMinutes) {
                current.timer = globalThis.setInterval(
                  () => fireAlarm(name),
                  current.periodInMinutes * 60 * 1000
                );
              }
            }, delayMs);
            alarmStore.set(name, { name, periodInMinutes, timer });
          };
          const alarmsApi = {
            __schaiAlarms: true,
            create(nameOrInfo, maybeInfo) {
              const named = typeof nameOrInfo === 'string';
              const name = named ? nameOrInfo : 'schai-alarm';
              const info = named ? maybeInfo || {} : nameOrInfo || {};
              scheduleAlarm(name, info);
            },
            get: async (name) => {
              const row = alarmStore.get(String(name || ''));
              return row ? { name: row.name, scheduledTime: Date.now(), periodInMinutes: row.periodInMinutes } : undefined;
            },
            getAll: async () =>
              [...alarmStore.values()].map((row) => ({
                name: row.name,
                scheduledTime: Date.now(),
                periodInMinutes: row.periodInMinutes,
              })),
            clear: async (name) => {
              const row = alarmStore.get(String(name || ''));
              if (!row) return false;
              try {
                globalThis.clearTimeout(row.timer);
                globalThis.clearInterval(row.timer);
              } catch (_) {
                /* ignore */
              }
              alarmStore.delete(String(name || ''));
              return true;
            },
            clearAll: async () => {
              for (const row of alarmStore.values()) {
                try {
                  globalThis.clearTimeout(row.timer);
                  globalThis.clearInterval(row.timer);
                } catch (_) {
                  /* ignore */
                }
              }
              alarmStore.clear();
              return true;
            },
            onAlarm: {
              addListener(fn) {
                if (typeof fn === 'function' && !alarmListeners.includes(fn)) alarmListeners.push(fn);
              },
              removeListener(fn) {
                const i = alarmListeners.indexOf(fn);
                if (i >= 0) alarmListeners.splice(i, 1);
              },
              hasListener(fn) {
                return alarmListeners.includes(fn);
              },
            },
          };
          try {
            Object.defineProperty(globalThis.chrome, 'alarms', {
              configurable: true,
              enumerable: true,
              writable: true,
              value: alarmsApi,
            });
          } catch (_) {
            try {
              globalThis.chrome.alarms = alarmsApi;
            } catch {
              defineIfMissing(globalThis.chrome, 'alarms', alarmsApi);
            }
          }
        }

        defineIfMissing(globalThis.chrome, 'extension', {
          getURL: (p) =>
            typeof globalThis.chrome?.runtime?.getURL === 'function'
              ? globalThis.chrome.runtime.getURL(p)
              : String(p || ''),
          getBackgroundPage: () => null,
          isAllowedIncognitoAccess: async () => false,
          isAllowedFileSchemeAccess: async () => false,
          inIncognitoContext: false,
        });

        if (globalThis.chrome.permissions) {
          if (!globalThis.chrome.permissions.onAdded) {
            globalThis.chrome.permissions.onAdded = emptyEvent();
          }
          if (!globalThis.chrome.permissions.onRemoved) {
            globalThis.chrome.permissions.onRemoved = emptyEvent();
          }
        } else {
          defineIfMissing(globalThis.chrome, 'permissions', {
            contains: async () => true,
            request: async () => true,
            remove: async () => false,
            getAll: async () => ({ permissions: [], origins: [] }),
            onAdded: emptyEvent(),
            onRemoved: emptyEvent(),
          });
        }

        defineIfMissing(globalThis.chrome, 'commands', {
          onCommand: emptyEvent(),
          getAll: async () => [],
        });

        const offscreenApi = {
          createDocument: async (opts) => {
            const bridge = globalThis.__schaiExtHostBridge;
            if (bridge && typeof bridge.offscreenCreate === 'function') {
              return bridge.offscreenCreate(opts || {});
            }
          },
          closeDocument: async () => {
            const bridge = globalThis.__schaiExtHostBridge;
            if (bridge && typeof bridge.offscreenClose === 'function') {
              return bridge.offscreenClose();
            }
          },
          hasDocument: async () => {
            const bridge = globalThis.__schaiExtHostBridge;
            if (bridge && typeof bridge.offscreenHas === 'function') {
              return !!(await bridge.offscreenHas());
            }
            return false;
          },
          Reason: {
            AUDIO_PLAYBACK: 'AUDIO_PLAYBACK',
            BLOBS: 'BLOBS',
            DOM_SCRAPING: 'DOM_SCRAPING',
            WORKERS: 'WORKERS',
          },
        };
        try {
          Object.defineProperty(globalThis.chrome, 'offscreen', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: offscreenApi,
          });
        } catch (_) {
          try {
            globalThis.chrome.offscreen = offscreenApi;
          } catch {
            defineIfMissing(globalThis.chrome, 'offscreen', offscreenApi);
          }
        }

        defineIfMissing(globalThis.chrome, 'declarativeNetRequest', {
          RuleActionType: {
            BLOCK: 'block',
            REDIRECT: 'redirect',
            ALLOW: 'allow',
            UPGRADE_SCHEME: 'upgradeScheme',
            MODIFY_HEADERS: 'modifyHeaders',
            ALLOW_ALL_REQUESTS: 'allowAllRequests',
          },
          HeaderOperation: { APPEND: 'append', SET: 'set', REMOVE: 'remove' },
          ResourceType: { MAIN_FRAME: 'main_frame', SUB_FRAME: 'sub_frame', XMLHTTPREQUEST: 'xmlhttprequest' },
          updateDynamicRules: async () => {},
          getDynamicRules: async () => [],
          updateSessionRules: async () => {},
          getSessionRules: async () => [],
          updateEnabledRulesets: async () => {},
          getEnabledRulesets: async () => [],
          onRuleMatchedDebug: emptyEvent(),
        });

        if (globalThis.chrome.runtime) {
          defineIfMissing(globalThis.chrome.runtime, 'ContextType', {
            TAB: 'TAB',
            POPUP: 'POPUP',
            BACKGROUND: 'BACKGROUND',
            OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT',
            SIDE_PANEL: 'SIDE_PANEL',
          });
          defineIfMissing(globalThis.chrome.runtime, 'OnInstalledReason', {
            INSTALL: 'install',
            UPDATE: 'update',
            CHROME_UPDATE: 'chrome_update',
            SHARED_MODULE_UPDATE: 'shared_module_update',
          });
          globalThis.chrome.runtime.getContexts = async (filter) => {
            const want = String((filter && filter.contextTypes && filter.contextTypes[0]) || '');
            const href = String(globalThis.location?.href || '');
            const contexts = [];
            if (/sidepanel\.html/i.test(href) && (!want || want === 'SIDE_PANEL')) {
              contexts.push({
                contextType: 'SIDE_PANEL',
                documentUrl: href,
                documentId: 'schai-sidepanel',
              });
            }
            if (/offscreen\.html/i.test(href) && (!want || want === 'OFFSCREEN_DOCUMENT')) {
              contexts.push({
                contextType: 'OFFSCREEN_DOCUMENT',
                documentUrl: href,
                documentId: 'schai-offscreen',
              });
            }
            try {
              const bridge = globalThis.__schaiExtHostBridge;
              if (bridge && typeof bridge.offscreenHas === 'function' && (!want || want === 'OFFSCREEN_DOCUMENT')) {
                if (await bridge.offscreenHas() && !contexts.some((c) => c.contextType === 'OFFSCREEN_DOCUMENT')) {
                  contexts.push({
                    contextType: 'OFFSCREEN_DOCUMENT',
                    documentUrl: 'chrome-extension://fcoeoabgfenejglbffodgkkbkcdhcgfn/offscreen.html',
                    documentId: 'schai-offscreen',
                  });
                }
              }
            } catch (_) {
              /* ignore */
            }
            return contexts;
          };
          if (typeof globalThis.chrome.runtime.setUninstallURL !== 'function') {
            globalThis.chrome.runtime.setUninstallURL = () => {};
          }
          if (typeof globalThis.chrome.runtime.openOptionsPage !== 'function') {
            globalThis.chrome.runtime.openOptionsPage = async () => {};
          }
          if (typeof globalThis.chrome.runtime.getManifest !== 'function') {
            globalThis.chrome.runtime.getManifest = () => ({
              manifest_version: 3,
              name: 'Claude',
              version: '0',
            });
          }
          if (!globalThis.chrome.runtime.onStartup) {
            globalThis.chrome.runtime.onStartup = emptyEvent();
          }
          if (!globalThis.chrome.runtime.onInstalled) {
            globalThis.chrome.runtime.onInstalled = emptyEvent();
          }
          if (!globalThis.chrome.runtime.onUpdateAvailable) {
            globalThis.chrome.runtime.onUpdateAvailable = emptyEvent();
          }
          if (!globalThis.chrome.runtime.onConnect) {
            globalThis.chrome.runtime.onConnect = emptyEvent();
          }
          if (typeof globalThis.chrome.runtime.connectNative !== 'function') {
            globalThis.chrome.runtime.connectNative = () => {
              throw new Error('Native host not found');
            };
          }
          if (!globalThis.__schaiExternalListeners) globalThis.__schaiExternalListeners = [];
          if (!globalThis.__schaiConnectExternalListeners) {
            globalThis.__schaiConnectExternalListeners = [];
          }
          const externalListeners = globalThis.__schaiExternalListeners;
          const connectExternalListeners = globalThis.__schaiConnectExternalListeners;
          const wrapExternalEvent = (runtime, key, store) => {
            const existing = runtime[key];
            if (existing && existing.__schaiWrapped) return existing;
            if (existing && typeof existing.addListener === 'function') {
              if (existing.addListener.__schaiWrapped) {
                existing.__schaiWrapped = true;
                return existing;
              }
              const origAdd = existing.addListener.bind(existing);
              const origRemove =
                typeof existing.removeListener === 'function'
                  ? existing.removeListener.bind(existing)
                  : () => {};
              existing.addListener = function addListener(fn) {
                if (typeof fn === 'function' && !store.includes(fn)) store.push(fn);
                return origAdd(fn);
              };
              existing.addListener.__schaiWrapped = true;
              existing.removeListener = function removeListener(fn) {
                const i = store.indexOf(fn);
                if (i >= 0) store.splice(i, 1);
                return origRemove(fn);
              };
              existing.__schaiWrapped = true;
              return existing;
            }
            const created = {
              __schaiWrapped: true,
              addListener(fn) {
                if (typeof fn === 'function' && !store.includes(fn)) store.push(fn);
              },
              removeListener(fn) {
                const i = store.indexOf(fn);
                if (i >= 0) store.splice(i, 1);
              },
              hasListener(fn) {
                return store.includes(fn);
              },
              hasListeners() {
                return store.length > 0;
              },
            };
            try {
              Object.defineProperty(runtime, key, {
                configurable: true,
                enumerable: true,
                writable: true,
                value: created,
              });
            } catch (_) {
              try {
                runtime[key] = created;
              } catch {
                /* ignore */
              }
            }
            return created;
          };
          wrapExternalEvent(globalThis.chrome.runtime, 'onMessageExternal', externalListeners);
          wrapExternalEvent(globalThis.chrome.runtime, 'onConnectExternal', connectExternalListeners);
          globalThis.__schaiDeliverExternal = async (message, sender) => {
            const listeners = globalThis.__schaiExternalListeners || [];
            let settled = false;
            let value;
            const sendResponse = (next) => {
              if (settled) return;
              settled = true;
              value = next;
            };
            const senderObj = sender || {
              origin: 'https://claude.ai',
              url: 'https://claude.ai/',
              id: null,
            };
            try {
              for (const fn of listeners.slice()) {
                const ret = fn(message, senderObj, sendResponse);
                if (ret && typeof ret.then === 'function') {
                  await Promise.race([
                    ret.catch(() => {}),
                    new Promise((resolve) => globalThis.setTimeout(resolve, 20000)),
                  ]);
                } else if (ret === true && !settled) {
                  await new Promise((resolve) => {
                    const started = Date.now();
                    const tick = globalThis.setInterval(() => {
                      if (settled || Date.now() - started > 20000) {
                        globalThis.clearInterval(tick);
                        resolve();
                      }
                    }, 20);
                  });
                }
                if (settled) break;
              }
            } catch (err) {
              return {
                responded: false,
                error: String(err && err.message ? err.message : err),
              };
            }
            if (settled) return { responded: true, value };
            const type = message && message.type;
            if (type === 'ping') {
              return { responded: true, value: { success: true, exists: true } };
            }
            return {
              responded: false,
              reason: listeners.length ? 'timeout' : 'no_listeners',
            };
          };
        }

        defineIfMissing(globalThis.chrome, 'downloads', {
          download: async () => undefined,
          search: async () => [],
          cancel: async () => {},
          pause: async () => {},
          resume: async () => {},
          erase: async () => [],
          open() {},
          show() {},
          showDefaultFolder() {},
          onCreated: emptyEvent(),
          onChanged: emptyEvent(),
          onErased: emptyEvent(),
          onDeterminingFilename: emptyEvent(),
        });

        const wrapFn = (obj, key, impl) => {
          if (!obj) return false;
          try {
            Object.defineProperty(obj, key, {
              configurable: true,
              enumerable: true,
              writable: true,
              value: impl,
            });
            return true;
          } catch (_) {
            try {
              obj[key] = impl;
              return true;
            } catch {
              return false;
            }
          }
        };

        const asNavPromise = (run, callback) => {
          const p = Promise.resolve().then(run);
          if (typeof callback === 'function') {
            p.then((v) => {
              try {
                callback(v);
              } catch (_) {
                /* ignore */
              }
            }).catch(() => {
              try {
                callback();
              } catch (_) {
                /* ignore */
              }
            });
          }
          return p;
        };

        const fakeTab = (url, tabId) => ({
          id: Number(tabId) || Math.floor(Date.now() % 1e9),
          index: 0,
          windowId: 1,
          highlighted: true,
          active: true,
          pinned: false,
          discarded: false,
          autoDiscardable: true,
          incognito: false,
          selected: true,
          url: String(url || ''),
          pendingUrl: String(url || ''),
          title: '',
          status: 'loading',
        });

        const navBridge = globalThis.__schaiSidePanelBridge;
        const hostBridge = globalThis.__schaiExtHostBridge;
        const openSchaiTab = async (rawUrl) => {
          const url = String(rawUrl || '').trim();
          if (!url) return null;
          if (!navBridge || typeof navBridge.openTab !== 'function') return null;
          try {
            const result = await navBridge.openTab({ url });
            if (result && result.ok === false && !result.tabId) return null;
            globalThis.__schaiLastExtTabOpen = Date.now();
            return result;
          } catch (_) {
            return null;
          }
        };

        const shouldRouteToSchai = (url) => {
          const target = String(url || '').trim();
          if (!target) return false;
          if (/^about:blank\b/i.test(target)) return true;
          if (/^https?:\/\//i.test(target)) return true;
          return false;
        };
        if (!globalThis.chrome.tabs) {
          defineIfMissing(globalThis.chrome, 'tabs', {
            create: async () => ({}),
            query: async () => [],
            get: async () => {
              throw new Error('No tab');
            },
            update: async () => ({}),
            onCreated: emptyEvent(),
            onUpdated: emptyEvent(),
            onRemoved: emptyEvent(),
          });
        }
        if (globalThis.chrome.tabs) {
          wrapFn(globalThis.chrome.tabs, 'create', function create(props, callback) {
            const details = typeof props === 'string' ? { url: props } : props || {};
            return asNavPromise(async () => {
              const url = details.url;
              if (shouldRouteToSchai(url)) {
                const opened = await openSchaiTab(url);
                if (opened) {
                  return fakeTab(url, opened.tabSeq);
                }
              }
              return fakeTab(url);
            }, callback);
          });
          wrapFn(globalThis.chrome.tabs, 'query', function query(queryInfo, callback) {
            return asNavPromise(async () => {
              if (hostBridge && typeof hostBridge.tabsQuery === 'function') {
                const rows = await hostBridge.tabsQuery(queryInfo || {});
                if (Array.isArray(rows)) return rows;
              }
              return [];
            }, callback);
          });
          wrapFn(globalThis.chrome.tabs, 'get', function get(tabId, callback) {
            return asNavPromise(async () => {
              if (hostBridge && typeof hostBridge.tabsGet === 'function') {
                const tab = await hostBridge.tabsGet(tabId);
                if (tab) return tab;
              }
              throw new Error('No tab');
            }, callback);
          });
        }

        if (!globalThis.chrome.cookies) {
          defineIfMissing(globalThis.chrome, 'cookies', {
            get: async () => null,
            getAll: async () => [],
            set: async () => ({}),
            remove: async () => ({}),
            onChanged: emptyEvent(),
          });
        }
        if (globalThis.chrome.cookies && hostBridge) {
          wrapFn(globalThis.chrome.cookies, 'getAll', function getAll(details, callback) {
            return asNavPromise(async () => {
              const rows = await hostBridge.cookiesGetAll(details || {});
              return Array.isArray(rows) ? rows : [];
            }, callback);
          });
          wrapFn(globalThis.chrome.cookies, 'get', function get(details, callback) {
            return asNavPromise(async () => hostBridge.cookiesGet(details || {}), callback);
          });
          if (!globalThis.chrome.cookies.onChanged) {
            globalThis.chrome.cookies.onChanged = emptyEvent();
          }
        }

        if (globalThis.chrome.permissions && hostBridge) {
          wrapFn(globalThis.chrome.permissions, 'contains', function contains(details, callback) {
            return asNavPromise(async () => {
              const perms = [].concat((details && details.permissions) || []);
              if (perms.includes('nativeMessaging')) return false;
              try {
                return !!(await hostBridge.permissionsContains(details || {}));
              } catch (_) {
                return true;
              }
            }, callback);
          });
          wrapFn(globalThis.chrome.permissions, 'request', function request(details, callback) {
            return asNavPromise(async () => {
              const perms = [].concat((details && details.permissions) || []);
              if (perms.includes('nativeMessaging')) return false;
              try {
                return !!(await hostBridge.permissionsRequest(details || {}));
              } catch (_) {
                return true;
              }
            }, callback);
          });
          wrapFn(globalThis.chrome.permissions, 'getAll', function getAll(callback) {
            return asNavPromise(async () => {
              const all = await hostBridge.permissionsGetAll();
              return all || { permissions: [], origins: [] };
            }, callback);
          });
        }

        try {
          const origFetch = globalThis.fetch;
          if (typeof origFetch === 'function' && hostBridge && !globalThis.__schaiClaudeFetchPatched) {
            globalThis.__schaiClaudeFetchPatched = true;
            globalThis.fetch = async function schaiClaudeFetch(input, init) {
              const url = String(typeof input === 'string' ? input : input && input.url || '');
              const claudeApi =
                /https:\/\/([^/]+\.)?(claude\.ai|anthropic\.com|claude\.com|platform\.claude\.com)\//i.test(
                  url
                );
              const run = () => origFetch.call(this, input, init);
              if (!claudeApi) return run();
              try {
                const res = await run();
                if (res && (res.ok || res.status === 304 || res.type === 'opaqueredirect')) return res;
                if (res && res.status && res.status !== 401 && res.status !== 403 && res.status !== 0) {
                  return res;
                }
              } catch (_) {
                /* fall through to session fetch */
              }
              try {
                const headers = {};
                try {
                  const sourceHeaders = init?.headers || input?.headers;
                  new Headers(sourceHeaders || {}).forEach((value, key) => {
                    headers[key] = value;
                  });
                } catch (_) {}
                let body = init?.body;
                if (body instanceof URLSearchParams) body = body.toString();
                if (typeof body !== 'string') body = '';
                const fallback = await hostBridge.fetchSession({
                  url,
                  method: String(init && init.method ? init.method : 'GET'),
                  headers,
                  body,
                });
                if (fallback && fallback.body != null) {
                  return new Response(fallback.body, {
                    status: Number(fallback.status) || 200,
                    headers: fallback.headers || { 'content-type': 'application/json' },
                  });
                }
              } catch (_) {
                /* ignore */
              }
              return run();
            };
          }
        } catch (_) {
          /* ignore */
        }

        if (!globalThis.chrome.windows) {
          defineIfMissing(globalThis.chrome, 'windows', {
            WINDOW_ID_NONE: -1,
            WINDOW_ID_CURRENT: -2,
            create: async () => ({}),
            getCurrent: async () => ({ id: 1, focused: true, type: 'normal', tabs: [] }),
            update: async () => ({}),
            remove: async () => {},
            onRemoved: emptyEvent(),
            onCreated: emptyEvent(),
            onFocusChanged: emptyEvent(),
          });
        }
        if (globalThis.chrome.windows) {
          if (typeof globalThis.chrome.windows.getCurrent !== 'function') {
            wrapFn(globalThis.chrome.windows, 'getCurrent', async () => ({
              id: 1,
              focused: true,
              type: 'normal',
              tabs: [],
            }));
          }
          if (!globalThis.chrome.windows.onRemoved) {
            globalThis.chrome.windows.onRemoved = emptyEvent();
          }
          if (typeof globalThis.chrome.windows.update !== 'function') {
            wrapFn(globalThis.chrome.windows, 'update', async (id, _info) => ({
              id: Number(id) || 1,
              focused: true,
              type: 'normal',
              state: 'normal',
            }));
          }
          wrapFn(globalThis.chrome.windows, 'create', function create(props, callback) {
            const details = props || {};
            return asNavPromise(async () => {
              const url = details.url;
              const tab = shouldRouteToSchai(url)
                ? fakeTab(url, (await openSchaiTab(url))?.tabSeq)
                : fakeTab(url);
              return {
                id: tab.id,
                focused: details.focused !== false,
                type: details.type || 'normal',
                state: 'normal',
                incognito: false,
                tabs: [tab],
              };
            }, callback);
          });
        }

        if (globalThis.chrome.identity) {
          if (typeof globalThis.chrome.identity.getRedirectURL !== 'function') {
            wrapFn(globalThis.chrome.identity, 'getRedirectURL', (p) => {
              const id = String(globalThis.chrome?.runtime?.id || 'schai');
              return `https://${id}.chromiumapp.org/${String(p || '').replace(/^\//, '')}`;
            });
          }
          wrapFn(globalThis.chrome.identity, 'launchWebAuthFlow', function launchWebAuthFlow(details, callback) {
            return asNavPromise(async () => {
              const url = details && details.url;
              const waiting =
                hostBridge && typeof hostBridge.waitIdentity === 'function'
                  ? hostBridge.waitIdentity({})
                  : Promise.reject(new Error('identity.launchWebAuthFlow is not available in Schai'));
              if (shouldRouteToSchai(url)) {
                await openSchaiTab(url);
              }
              const redirect = await waiting;
              if (!redirect) throw new Error('identity.launchWebAuthFlow cancelled');
              return redirect;
            }, callback);
          });
        }

        try {
          const installLoginFallback = () => {
            const doc = globalThis.document;
            if (!doc || doc.__schaiClaudeLoginFallback) return;
            doc.__schaiClaudeLoginFallback = true;
            doc.addEventListener(
              'click',
              (event) => {
                const btn = event.target && event.target.closest ? event.target.closest('button') : null;
                if (!btn) return;
                const text = String(btn.innerText || btn.textContent || '')
                  .replace(/\s+/g, ' ')
                  .trim();
                if (/Already signed in\??\s*Reload|I[’']ve signed in/i.test(text)) {
                  if (hostBridge && typeof hostBridge.reloadPanel === 'function') {
                    void hostBridge.reloadPanel();
                  } else {
                    try {
                      globalThis.location.reload();
                    } catch (_) {
                      /* ignore */
                    }
                  }
                  return;
                }
                if (!/^(Log in|Sign in on claude\.ai)$/i.test(text)) return;
                globalThis.setTimeout(() => {
                  if (Date.now() - Number(globalThis.__schaiLastExtTabOpen || 0) < 1500) return;
                  void openSchaiTab('https://claude.ai/login');
                }, 350);
              },
              true
            );
          };
          const installHydrationWatch = () => {
            const doc = globalThis.document;
            if (!doc || doc.__schaiClaudeHydrationWatch) return;
            doc.__schaiClaudeHydrationWatch = true;
            try {
              doc.documentElement.style.colorScheme = 'dark';
              doc.documentElement.setAttribute('data-mode', 'dark');
              const style = doc.createElement('style');
              style.setAttribute('data-schai-claude-bg', '1');
              style.textContent =
                'html,body,#root{background:#14120f!important;color:#f5f0eb;min-height:100vh;margin:0}';
              (doc.head || doc.documentElement).appendChild(style);
            } catch (_) {
              /* ignore */
            }
            const looksReal = (root, text) => {
              const blob = `${text}\n${root && root.innerHTML || ''}`;
              return /Sign in to Claude|Sign in on claude\.ai|^Log in$|Already signed in|Type \/ for commands|Ask Claude|New chat|Start a chat|Ask before acting/im.test(
                blob
              );
            };
            const paintFallback = () => {
              const root = doc.getElementById('root');
              const text = String(doc.body && doc.body.innerText || '');
              if (!root || looksReal(root, text)) return;
              const html = String(root.innerHTML || '').trim();
              const onlySpinner = !html || /animate-spin|h-screen/.test(html);
              if (!onlySpinner && text.trim().length > 40) return;
              if (root.dataset.schaiFallback === '1') return;
              root.dataset.schaiFallback = '1';
              root.innerHTML =
                '<div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:32px 24px;text-align:center;background:#14120f;color:#f5f0eb;font-family:system-ui,sans-serif">' +
                '<h1 style="font-size:28px;line-height:1.3;margin:0 0 12px;font-weight:500">Sign in to Claude</h1>' +
                '<p style="max-width:20rem;margin:0 0 22px;color:#c4b8ae;font-size:14px;line-height:1.45">The side panel uses your claude.ai session. Sign in on claude.ai to continue.</p>' +
                '<button type="button" data-schai-claude-login="1" style="border:0;border-radius:999px;background:#f5f0eb;color:#14120f;font-size:14px;font-weight:600;padding:10px 22px;cursor:pointer">Log in</button>' +
                '<button type="button" data-schai-claude-reload="1" style="margin-top:16px;border:0;background:none;color:#7aa7ff;font-size:13px;cursor:pointer">Already signed in? Reload</button>' +
                '</div>';
              root.querySelector('[data-schai-claude-login]')?.addEventListener('click', () => {
                void openSchaiTab('https://claude.ai/login');
              });
              root.querySelector('[data-schai-claude-reload]')?.addEventListener('click', () => {
                if (hostBridge && typeof hostBridge.reloadPanel === 'function') void hostBridge.reloadPanel();
                else {
                  try {
                    globalThis.location.reload();
                  } catch (_) {
                    /* ignore */
                  }
                }
              });
            };
            globalThis.setTimeout(paintFallback, 8000);
            if (!doc.__schaiSwKeepAlive && /sidepanel\.html/i.test(String(globalThis.location?.href || ''))) {
              doc.__schaiSwKeepAlive = true;
              const poke = () => {
                try {
                  const send = globalThis.chrome && globalThis.chrome.runtime && globalThis.chrome.runtime.sendMessage;
                  if (typeof send === 'function') void send({ type: 'ping' });
                } catch (_) {
                  /* ignore */
                }
              };
              poke();
              globalThis.setInterval(poke, 12000);
            }
          };
          if (globalThis.document?.readyState === 'loading') {
            globalThis.document.addEventListener(
              'DOMContentLoaded',
              () => {
                installLoginFallback();
                installHydrationWatch();
              },
              { once: true }
            );
          } else {
            installLoginFallback();
            installHydrationWatch();
          }
        } catch (_) {
          /* ignore */
        }

        const bridge = globalThis.__schaiSidePanelBridge;
        if (bridge && !globalThis.chrome.sidePanel) {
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
              }).catch(() => {
                try {
                  callback();
                } catch (_) {
                  /* ignore */
                }
              });
            }
            return p;
          };
          defineIfMissing(globalThis.chrome, 'sidePanel', {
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
          });
        }
        return true;
      };

      if (apply()) return;
      try {
        if (!globalThis.chrome) {
          let assigned;
          Object.defineProperty(globalThis, 'chrome', {
            configurable: true,
            enumerable: true,
            get() {
              return assigned;
            },
            set(value) {
              assigned = value;
              apply();
            },
          });
        }
      } catch (_) {
        /* ignore */
      }
      if (apply()) return;
      let n = 0;
      if (typeof globalThis.setInterval !== 'function') return;
      const t = globalThis.setInterval(() => {
        n += 1;
        if (apply() || n > 80) {
          try {
            globalThis.clearInterval(t);
          } catch (_) {
            /* ignore */
          }
        }
      }, 4);
});
