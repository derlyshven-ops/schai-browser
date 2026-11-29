'use strict';

/**
 * chrome.sidePanel for Electron (Chromium does not expose it to extensions).
 *
 * Persist setOptions / getOptions / open in the extension session. The host
 * (Schai) opens the panel HTML in the right agent slot.
 *
 * Claude 1.0.85 has no manifest.side_panel.default_path — the SW calls
 * sidePanel.setOptions({ path: 'sidepanel.html?tabId=…' }). If the SW never
 * registers, we still load chrome-extension://<id>/sidepanel.html from disk.
 */

const fs = require('fs');
const path = require('path');

const PRELOAD = path.join(__dirname, 'extension-sidepanel-preload.js');
const CHROME_PRELOAD = path.join(__dirname, 'extension-chrome-preload.js');
const CHROME_FRAME_PRELOAD_ID = 'schai-ext-chrome-frame';
const CHANNEL_SET = 'schai:ext-sidepanel-set';
const CHANNEL_GET = 'schai:ext-sidepanel-get';
const CHANNEL_OPEN = 'schai:ext-sidepanel-open';
const CHANNEL_OPEN_TAB = 'schai:ext-open-tab';
const CHANNEL_BEHAVIOR_SET = 'schai:ext-sidepanel-behavior-set';
const CHANNEL_BEHAVIOR_GET = 'schai:ext-sidepanel-behavior-get';

const SIDE_PANEL_FILES = ['sidepanel.html', 'side_panel.html', 'side-panel.html'];

/** @type {Map<string, { default: { path: string, enabled: boolean }, tabs: Map<string, { path: string, enabled: boolean }> }>} */
const optionsByExt = new Map();
/** @type {Map<string, { openPanelOnActionClick: boolean }>} */
const behaviorByExt = new Map();

let installed = false;
let openHandler = null;
let openTabHandler = null;
let lastOpened = { extId: '', url: '', path: '' };

function isOptionsHtml(rel) {
  const file = String(rel || '')
    .split('?')[0]
    .split('#')[0]
    .replace(/^\//, '')
    .toLowerCase();
  return file === 'options.html' || file.endsWith('/options.html');
}

function fileExists(extPath, rel) {
  if (!extPath || !rel) return false;
  const file = String(rel)
    .split('?')[0]
    .split('#')[0]
    .replace(/^\//, '');
  if (!file || file.includes('..')) return false;
  return fs.existsSync(path.join(extPath, file));
}

function sidePanelFileOnDisk(extPath) {
  if (!extPath) return '';
  for (const name of SIDE_PANEL_FILES) {
    if (fs.existsSync(path.join(extPath, name))) return name;
  }
  return '';
}

function permissionList(manifest) {
  return [
    ...(manifest?.permissions || []),
    ...(manifest?.optional_permissions || []),
  ].map((p) => String(p));
}

function isSidePanelExtension(manifest, extPath) {
  if (manifest?.side_panel?.default_path) return true;
  if (permissionList(manifest).includes('sidePanel')) return true;
  return !!sidePanelFileOnDisk(extPath);
}

/**
 * Resolve the HTML to load. Side-panel extensions never fall back to options.html.
 */
function resolvePanelPath(manifest, extPath, storedPath) {
  const stored = String(storedPath || '').replace(/^\//, '');
  if (stored && !isOptionsHtml(stored) && (!extPath || fileExists(extPath, stored))) {
    return stored;
  }
  const manifestSide = String(manifest?.side_panel?.default_path || '').replace(/^\//, '');
  if (manifestSide && !isOptionsHtml(manifestSide)) return manifestSide;

  const onDisk = sidePanelFileOnDisk(extPath);
  if (onDisk) return onDisk;

  const popup = String(
    manifest?.action?.default_popup || manifest?.browser_action?.default_popup || ''
  ).replace(/^\//, '');
  if (popup && !isOptionsHtml(popup)) return popup;

  if (isSidePanelExtension(manifest, extPath)) {
    return onDisk || 'sidepanel.html';
  }

  return String(manifest?.options_ui?.page || manifest?.options_page || '').replace(/^\//, '');
}

function ensureExt(extId) {
  const id = String(extId || '');
  if (!optionsByExt.has(id)) {
    optionsByExt.set(id, { default: { path: '', enabled: true }, tabs: new Map() });
  }
  return optionsByExt.get(id);
}

function setOptions(extId, details = {}) {
  const store = ensureExt(extId);
  const next = {
    path: details.path != null ? String(details.path) : undefined,
    enabled: details.enabled != null ? !!details.enabled : undefined,
  };
  const tabId = details.tabId != null ? String(details.tabId) : '';
  const target = tabId ? store.tabs.get(tabId) || { ...store.default } : store.default;
  if (next.path !== undefined) target.path = next.path;
  if (next.enabled !== undefined) target.enabled = next.enabled;
  if (tabId) store.tabs.set(tabId, target);
  else store.default = target;
  return { path: target.path || '', enabled: target.enabled !== false };
}

function getOptions(extId, details = {}) {
  const store = ensureExt(extId);
  const tabId = details.tabId != null ? String(details.tabId) : '';
  const target = (tabId && store.tabs.get(tabId)) || store.default;
  return { path: target.path || '', enabled: target.enabled !== false };
}

function getStoredPath(extId, tabId) {
  const opts = getOptions(extId, tabId != null ? { tabId } : {});
  return opts.path || '';
}

function setPanelBehavior(extId, behavior = {}) {
  const id = String(extId || '');
  const prev = behaviorByExt.get(id) || { openPanelOnActionClick: true };
  const next = {
    openPanelOnActionClick:
      behavior.openPanelOnActionClick != null
        ? !!behavior.openPanelOnActionClick
        : prev.openPanelOnActionClick,
  };
  behaviorByExt.set(id, next);
  return next;
}

function getPanelBehavior(extId) {
  return behaviorByExt.get(String(extId || '')) || { openPanelOnActionClick: true };
}

function markOpened(extId, url, relPath) {
  lastOpened = { extId: String(extId || ''), url: String(url || ''), path: String(relPath || '') };
}

function getLastOpened() {
  return { ...lastOpened };
}

function registerChromeFramePreload(ses, onStatus) {
  if (!ses?.registerPreloadScript) return;
  try {
    ses.registerPreloadScript({
      id: CHROME_FRAME_PRELOAD_ID,
      type: 'frame',
      filePath: CHROME_PRELOAD,
    });
  } catch (err) {
    onStatus?.(`chrome stubs frame: ${err.message || err}`);
  }
}

function unregisterChromeFramePreload(ses) {
  try {
    ses?.unregisterPreloadScript?.(CHROME_FRAME_PRELOAD_ID);
  } catch (_) {
    /* ignore */
  }
}

function installExtensionSidePanel(ses, { onOpen, onOpenTab, onStatus } = {}) {
  openHandler = typeof onOpen === 'function' ? onOpen : null;
  openTabHandler = typeof onOpenTab === 'function' ? onOpenTab : null;
  if (!ses) return;

  try {
    ses.registerPreloadScript({
      id: 'schai-page-notify-sw',
      type: 'service-worker',
      filePath: path.join(__dirname, 'notification-sw-preload.js'),
    });
  } catch (err) {
    onStatus?.(`notify SW: ${err.message || err}`);
  }
  try {
    ses.registerPreloadScript({
      id: 'schai-ext-chrome-sw',
      type: 'service-worker',
      filePath: CHROME_PRELOAD,
    });
  } catch (err) {
    onStatus?.(`chrome stubs SW: ${err.message || err}`);
  }
  registerChromeFramePreload(ses, onStatus);
  try {
    ses.registerPreloadScript({
      id: 'schai-ext-sidepanel-sw',
      type: 'service-worker',
      filePath: PRELOAD,
    });
  } catch (err) {
    onStatus?.(`sidePanel SW: ${err.message || err}`);
  }

  try {
    ses.serviceWorkers?.on?.('console-message', (_e, details) => {
      const msg = String(details?.message || '');
      if (/sidePanel|sidepanel|unsupported_browser|SIDE_PANEL/i.test(msg)) {
        onStatus?.(`Claude SW: ${msg.slice(0, 240)}`);
      }
    });
    ses.serviceWorkers?.on?.('registration-completed', (_e, details) => {
      const scope = String(details?.scope || '');
      if (/chrome-extension:\/\//i.test(scope)) {
        onStatus?.(`SW зарегистрирован: ${scope.slice(0, 120)}`);
      }
    });
  } catch (_) {
    /* ignore */
  }

  if (installed) return;
  installed = true;

  let ipcMain;
  try {
    ({ ipcMain } = require('electron'));
  } catch {
    return;
  }

  const handleSet = async (e, details) => {
    const extId = String(details?.extId || '');
    const result = setOptions(extId, details || {});
    return result;
  };
  const handleGet = async (_e, details) => getOptions(String(details?.extId || ''), details || {});
  const handleOpen = async (_e, details) => {
    const extId = String(details?.extId || '');
    const opts = getOptions(extId, details || {});
    if (opts.enabled === false) return { ok: false, reason: 'disabled' };
    if (typeof openHandler === 'function') {
      return openHandler(extId, { ...details, path: details?.path || opts.path });
    }
    return { ok: false, reason: 'no_handler' };
  };
  const handleBehaviorSet = async (_e, details) =>
    setPanelBehavior(String(details?.extId || ''), details || {});
  const handleBehaviorGet = async (_e, details) => getPanelBehavior(String(details?.extId || ''));
  const handleOpenTab = async (_e, details) => {
    const url = String(details?.url || '').trim();
    if (!url) return { ok: false, reason: 'empty' };
    if (typeof openTabHandler === 'function') {
      return openTabHandler(url, details || {});
    }
    return { ok: false, reason: 'no_handler' };
  };

  const attachSwIpc = (worker) => {
    if (!worker?.ipc) return;
    try {
      worker.ipc.removeHandler?.(CHANNEL_SET);
      worker.ipc.removeHandler?.(CHANNEL_GET);
      worker.ipc.removeHandler?.(CHANNEL_OPEN);
      worker.ipc.removeHandler?.(CHANNEL_OPEN_TAB);
      worker.ipc.removeHandler?.(CHANNEL_BEHAVIOR_SET);
      worker.ipc.removeHandler?.(CHANNEL_BEHAVIOR_GET);
      worker.ipc.handle(CHANNEL_SET, handleSet);
      worker.ipc.handle(CHANNEL_GET, handleGet);
      worker.ipc.handle(CHANNEL_OPEN, handleOpen);
      worker.ipc.handle(CHANNEL_OPEN_TAB, handleOpenTab);
      worker.ipc.handle(CHANNEL_BEHAVIOR_SET, handleBehaviorSet);
      worker.ipc.handle(CHANNEL_BEHAVIOR_GET, handleBehaviorGet);
    } catch (_) {
      /* ignore */
    }
  };

  try {
    ses.serviceWorkers?.on?.('running-status-changed', (details) => {
      if (details?.runningStatus !== 'running') return;
      const versionId = details?.versionId;
      if (versionId == null) return;
      try {
        const worker = ses.serviceWorkers.getWorkerFromVersionID(versionId);
        attachSwIpc(worker);
      } catch (_) {
        /* ignore */
      }
    });
    const running = ses.serviceWorkers.getAllRunning?.() || {};
    for (const versionId of Object.keys(running)) {
      try {
        attachSwIpc(ses.serviceWorkers.getWorkerFromVersionID(Number(versionId)));
      } catch (_) {
        /* ignore */
      }
    }
  } catch (_) {
    /* ignore */
  }

  ipcMain.removeHandler(CHANNEL_SET);
  ipcMain.removeHandler(CHANNEL_GET);
  ipcMain.removeHandler(CHANNEL_OPEN);
  ipcMain.removeHandler(CHANNEL_OPEN_TAB);
  ipcMain.removeHandler(CHANNEL_BEHAVIOR_SET);
  ipcMain.removeHandler(CHANNEL_BEHAVIOR_GET);
  ipcMain.handle(CHANNEL_SET, handleSet);
  ipcMain.handle(CHANNEL_GET, handleGet);
  ipcMain.handle(CHANNEL_OPEN, handleOpen);
  ipcMain.handle(CHANNEL_OPEN_TAB, handleOpenTab);
  ipcMain.handle(CHANNEL_BEHAVIOR_SET, handleBehaviorSet);
  ipcMain.handle(CHANNEL_BEHAVIOR_GET, handleBehaviorGet);

  onStatus?.('sidePanel: chrome.sidePanel → слот агента');
}

module.exports = {
  PRELOAD,
  SIDE_PANEL_FILES,
  isOptionsHtml,
  isSidePanelExtension,
  resolvePanelPath,
  setOptions,
  getOptions,
  getStoredPath,
  setPanelBehavior,
  getPanelBehavior,
  markOpened,
  getLastOpened,
  installExtensionSidePanel,
  registerChromeFramePreload,
  unregisterChromeFramePreload,
  CHROME_FRAME_PRELOAD_ID,
  CHANNEL_OPEN_TAB,
};
