'use strict';

/**
 * chrome.runtime externally_connectable for Electron.
 *
 * claude.ai (tab or iframe) calls chrome.runtime.sendMessage(extensionId, msg).
 * Chromium does this natively; Electron does not. Without a reply the site
 * paints “Can't reach the Claude extension”.
 *
 * Webpage preload → IPC → wake SW → worker.send → SW onMessageExternal.
 */

const path = require('path');

const PRELOAD = path.join(__dirname, 'extension-external-preload.js');
const CHANNEL_SEND = 'schai:ext-external-send';
const CHANNEL_IN = 'schai:ext-external-in';
const CHANNEL_OUT = 'schai:ext-external-out';
const CHANNEL_IDS = 'schai:ext-external-ids';
const CLAUDE_ID = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
const CLAUDE_ORIGINS = new Set(['https://claude.ai', 'https://www.claude.ai', 'https://preview.claude.ai']);

let installed = false;
let wakeFn = null;
let findExtFn = null;
let tabsFn = null;
let isPanelFn = null;
let onUnreachableFn = null;
let logFn = null;
let seq = 1;
/** @type {Map<string, Promise<any>>} */
const inflightOauthRedirects = new Map();
/** @type {Map<number, { resolve: Function, timer: NodeJS.Timeout }>} */
const pending = new Map();

function originOf(value) {
  try {
    return new URL(String(value || '')).origin;
  } catch {
    return '';
  }
}

function isConnectableOrigin(origin) {
  const raw = String(origin || '');
  if (CLAUDE_ORIGINS.has(raw)) return true;
  try {
    const host = new URL(raw).hostname;
    return /(^|\.)claude\.ai$/i.test(host);
  } catch {
    return false;
  }
}

/**
 * All live worker handles for the extension, newest version first. After an MV3 worker
 * restarts, Chromium can briefly report two versions; the stale handle is not
 * `isDestroyed()` yet, but `send()` on it throws «No SW». Callers try each in order.
 */
function findWorkers(ses, extensionId) {
  const id = String(extensionId || '');
  if (!ses?.serviceWorkers?.getAllRunning || !id) return [];
  const running = ses.serviceWorkers.getAllRunning() || {};
  const out = [];
  for (const versionId of Object.keys(running)) {
    const info = running[versionId] || {};
    const scope = String(info.scope || info.scriptUrl || '');
    if (!scope.includes(id)) continue;
    try {
      const worker = ses.serviceWorkers.getWorkerFromVersionID(Number(versionId));
      if (worker && !worker.isDestroyed?.()) out.push({ worker, versionId: Number(versionId) });
    } catch (_) {
      /* ignore */
    }
  }
  out.sort((a, b) => b.versionId - a.versionId);
  return out.map((x) => x.worker);
}

function findWorker(ses, extensionId) {
  return findWorkers(ses, extensionId)[0] || null;
}

function settle(id, result) {
  const wait = pending.get(id);
  if (!wait) return;
  pending.delete(id);
  clearTimeout(wait.timer);
  wait.resolve(result);
}

function waitOnce(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendToWorker(ses, extensionId, message, sender) {
  const workers = findWorkers(ses, extensionId).filter((w) => typeof w.send === 'function');
  if (!workers.length) {
    return { success: false, error: 'extension_not_responding' };
  }
  let lastErr = '';
  for (const worker of workers) {
    attachWorkerReply(worker);
    const id = seq++;
    // eslint-disable-next-line no-await-in-loop
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ success: false, error: 'extension_not_responding' });
      }, 15000);
      pending.set(id, { resolve, timer });
      try {
        worker.send(CHANNEL_IN, { id, message, sender });
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        resolve({ success: false, error: String(err && err.message ? err.message : err), sendFailed: true });
      }
    });
    if (!result.sendFailed) return result;
    lastErr = result.error; // dead handle («No SW») — try the next (older) live version
  }
  return { success: false, error: lastErr || 'extension_not_responding' };
}

function isNoListenerResult(result) {
  if (!result || result.success !== false) return false;
  const err = String(result.error || result.reason || '');
  return /no_listeners|no_deliver|no_response|extension_not_responding/i.test(err);
}

/**
 * The MV3 service worker sleeps while the user types a password / picks a Google account, so the
 * OAuth redirect often arrives when the worker handle is dead («Error: No SW»). That is transient:
 * wake the worker and send again. Real answers from the extension («Token exchange failed»,
 * «No sign-in in progress») must NOT be retried.
 */
function isRetryableResult(result) {
  if (!result || result.success !== false) return false;
  const err = String(result.error || result.reason || '');
  if (/Token exchange|sign-in in progress/i.test(err)) return false;
  return (
    isNoListenerResult(result) ||
    /no sw|worker|terminated|destroyed|not running|stopped|failed to send|disconnected|target closed/i.test(err)
  );
}

async function deliverExternalMessage(ses, details = {}) {
  const extensionId = String(details.extensionId || CLAUDE_ID);
  const origin = String(details.origin || '');
  if (!isConnectableOrigin(origin) && !String(details.url || '').includes('claude.ai')) {
    return { success: false, error: 'origin_not_connectable' };
  }
  const ext = typeof findExtFn === 'function' ? findExtFn(extensionId) : null;
  if (!ext) {
    return { success: false, error: 'extension_not_loaded' };
  }

  const oauthUri =
    details.message && details.message.type === 'oauth_redirect'
      ? String(details.message.redirect_uri || '')
      : '';
  const note = (event, data) => {
    if (!oauthUri || !logFn) return;
    try {
      logFn(event, data);
    } catch (_) {
      /* logging must never break auth */
    }
  };
  const run = async () => {
  const sender = {
    id: null,
    origin: origin || 'https://claude.ai',
    url: String(details.url || `${origin || 'https://claude.ai'}/`),
  };
  const fromPanel = !!details.fromPanel;
  if (details.tab && typeof details.tab === 'object') {
    sender.tab = details.tab;
  } else if (!fromPanel && details.fromTab && typeof tabsFn === 'function') {
    try {
      const tab = (tabsFn() || []).find((t) => /claude\.ai/i.test(String(t.url || '')));
      if (tab) sender.tab = tab;
    } catch (_) {
      /* ignore */
    }
  }

  let last = { success: false, error: 'extension_not_responding' };
  const maxAttempts = oauthUri ? 7 : 3;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (typeof wakeFn === 'function') {
      try {
        const woke = await wakeFn({ id: extensionId });
        if (attempt > 0 || (woke && woke.ok === false)) {
          note('oauth.wake', { attempt, ok: woke && woke.ok, already: woke && woke.already, error: woke && woke.error });
        }
      } catch (_) {
        /* ignore */
      }
    }
    if (attempt > 0) await waitOnce(Math.min(250 * attempt, 1500));
    last = await sendToWorker(ses, extensionId, details.message, sender);
    note('oauth.sendToWorker', { attempt, success: last && last.success, responded: last && last.responded, error: last && last.error, value: last && last.value !== undefined ? String(JSON.stringify(last.value)).slice(0, 200) : undefined });
    if (last && last.success !== false && !last.error) return last;
    if (last && last.responded) return last.value != null ? last.value : last;
    if (!isRetryableResult(last)) return last;
  }
  if (typeof onUnreachableFn === 'function') {
    try {
      onUnreachableFn({ extensionId, origin, error: last && last.error });
    } catch (_) {
      /* ignore */
    }
  }
  return last;
  };
  if (!oauthUri) return run();
  const existing = inflightOauthRedirects.get(oauthUri);
  if (existing) return existing;
  let oauthGateResolve;
  let oauthGateReject;
  const oauthGate = new Promise((resolve, reject) => {
    oauthGateResolve = resolve;
    oauthGateReject = reject;
  });
  inflightOauthRedirects.set(oauthUri, oauthGate);
  run()
    .then(oauthGateResolve, oauthGateReject)
    .finally(() => {
      setTimeout(() => {
        if (inflightOauthRedirects.get(oauthUri) === oauthGate) {
          inflightOauthRedirects.delete(oauthUri);
        }
      }, 60000);
    });
  return oauthGate;
}

function attachWorkerReply(worker) {
  if (!worker?.ipc) return;
  try {
    worker.ipc.removeAllListeners?.(CHANNEL_OUT);
    worker.ipc.on(CHANNEL_OUT, (_e, payload) => {
      const id = Number(payload && payload.id);
      if (!id) return;
      if (payload && payload.error && !payload.result) {
        settle(id, { success: false, error: String(payload.error) });
        return;
      }
      const result = payload && payload.result;
      if (result && result.responded) {
        settle(id, result.value);
        return;
      }
      settle(id, { success: false, error: (result && result.reason) || 'extension_not_responding' });
    });
  } catch (_) {
    /* ignore */
  }
}

function listConnectableIds(ses) {
  const ids = new Set([CLAUDE_ID]);
  try {
    const api = ses?.extensions || ses;
    for (const ext of api?.getAllExtensions?.() || []) {
      const matches = ext?.manifest?.externally_connectable?.matches || [];
      if (matches.some((m) => /claude\.ai/i.test(String(m)))) ids.add(ext.id);
      if (/claude/i.test(String(ext.name || ''))) ids.add(ext.id);
    }
  } catch (_) {
    /* ignore */
  }
  return [...ids];
}

const EXTERNAL_FRAME_PRELOAD_ID = 'schai-ext-external-frame';

function registerExternalFramePreload(ses, onStatus) {
  if (!ses?.registerPreloadScript) return;
  try {
    ses.registerPreloadScript({
      id: EXTERNAL_FRAME_PRELOAD_ID,
      type: 'frame',
      filePath: PRELOAD,
    });
  } catch (err) {
    onStatus?.(`externally_connectable: ${err.message || err}`);
  }
}

function unregisterExternalFramePreload(ses) {
  try {
    ses?.unregisterPreloadScript?.(EXTERNAL_FRAME_PRELOAD_ID);
  } catch (_) {
    /* ignore */
  }
}

function installExtensionExternalMessaging(
  ses,
  { wakeSw, findExtension, getTabs, isPanelWebContents, onUnreachable, onStatus, rebind, log } = {}
) {
  logFn = typeof log === 'function' ? log : null;
  wakeFn = typeof wakeSw === 'function' ? wakeSw : null;
  findExtFn = typeof findExtension === 'function' ? findExtension : null;
  tabsFn = typeof getTabs === 'function' ? getTabs : null;
  isPanelFn = typeof isPanelWebContents === 'function' ? isPanelWebContents : null;
  onUnreachableFn = typeof onUnreachable === 'function' ? onUnreachable : null;
  if (!ses) return;

  registerExternalFramePreload(ses, onStatus);

  try {
    ses.serviceWorkers?.on?.('running-status-changed', (details) => {
      if (details?.runningStatus !== 'running') return;
      try {
        attachWorkerReply(ses.serviceWorkers.getWorkerFromVersionID(details.versionId));
      } catch (_) {
        /* ignore */
      }
    });
    const running = ses.serviceWorkers.getAllRunning?.() || {};
    for (const versionId of Object.keys(running)) {
      try {
        attachWorkerReply(ses.serviceWorkers.getWorkerFromVersionID(Number(versionId)));
      } catch (_) {
        /* ignore */
      }
    }
  } catch (_) {
    /* ignore */
  }

  if (installed && !rebind) return;
  installed = true;

  let ipcMain;
  try {
    ({ ipcMain } = require('electron'));
  } catch {
    return;
  }

  const handleSend = async (e, details) => {
    const wc = e?.sender;
    const url = String((details && details.url) || (wc && !wc.isDestroyed?.() && wc.getURL()) || '');
    const origin = String((details && details.origin) || originOf(url));
    const fromPanel = typeof isPanelFn === 'function' ? !!isPanelFn(wc) : false;
    return deliverExternalMessage(ses, {
      ...(details || {}),
      url,
      origin,
      fromPanel,
      fromTab: !fromPanel && !/chrome-extension:/i.test(url),
    });
  };
  const handleIds = async () => listConnectableIds(ses);

  ipcMain.removeHandler(CHANNEL_SEND);
  ipcMain.removeHandler(CHANNEL_IDS);
  ipcMain.handle(CHANNEL_SEND, handleSend);
  ipcMain.handle(CHANNEL_IDS, handleIds);
  ipcMain.removeAllListeners?.(CHANNEL_OUT);
  ipcMain.on(CHANNEL_OUT, (_e, payload) => {
    const id = Number(payload && payload.id);
    if (!id) return;
    if (payload && payload.error && !payload.result) {
      settle(id, { success: false, error: String(payload.error) });
      return;
    }
    const result = payload && payload.result;
    if (result && result.responded) {
      settle(id, result.value);
      return;
    }
    settle(id, { success: false, error: (result && result.reason) || 'extension_not_responding' });
  });

  onStatus?.('Claude: claude.ai → chrome.runtime (externally_connectable)');
}

module.exports = {
  PRELOAD,
  EXTERNAL_FRAME_PRELOAD_ID,
  CHANNEL_SEND,
  CHANNEL_IN,
  CHANNEL_OUT,
  CHANNEL_IDS,
  CLAUDE_ID,
  isConnectableOrigin,
  findWorker,
  findWorkers,
  listConnectableIds,
  deliverExternalMessage,
  registerExternalFramePreload,
  unregisterExternalFramePreload,
  installExtensionExternalMessaging,
};
