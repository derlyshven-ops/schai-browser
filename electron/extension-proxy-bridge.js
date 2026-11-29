'use strict';

/**
 * Bridge chrome.proxy (VPN extensions like Browsec) → Electron session.setProxy.
 * Electron does not implement chrome.proxy; without this, MV3 VPN popups stay blank.
 */

const path = require('path');
const { ipcMain } = require('electron');

const PRELOAD = path.join(__dirname, 'extension-proxy-preload.js');
const CHANNEL_SET = 'schai:ext-proxy-set';
const CHANNEL_CLEAR = 'schai:ext-proxy-clear';
const CHANNEL_GET = 'schai:ext-proxy-get';

let installed = false;
let currentValue = {
  mode: 'system',
  pacScript: '',
  proxyRules: '',
  proxyBypassRules: '',
};

function pacDataUrl(data) {
  const body = String(data || '');
  return `data:application/x-ns-proxy-autoconfig;charset=utf-8;base64,${Buffer.from(
    body,
    'utf8'
  ).toString('base64')}`;
}

function chromeValueToElectron(value = {}) {
  const mode = String(value.mode || 'direct');
  if (mode === 'direct') {
    return { mode: 'direct' };
  }
  if (mode === 'system') {
    return { mode: 'system' };
  }
  if (mode === 'auto_detect') {
    return { mode: 'auto_detect' };
  }
  if (mode === 'pac_script') {
    const pac = value.pacScript || {};
    if (pac.url) {
      return {
        mode: 'pac_script',
        pacScript: String(pac.url),
        proxyBypassRules: String(value.bypassList || '').replace(/,/g, ';'),
      };
    }
    if (pac.data) {
      return {
        mode: 'pac_script',
        pacScript: pacDataUrl(pac.data),
        proxyBypassRules: String(value.bypassList || '').replace(/,/g, ';'),
      };
    }
    return { mode: 'direct' };
  }
  if (mode === 'fixed_servers') {
    const rules = value.rules || {};
    const parts = [];
    const mapScheme = (key, scheme) => {
      const r = rules[key];
      if (!r?.host) return;
      const port = r.port ? `:${r.port}` : '';
      const host = `${r.host}${port}`;
      parts.push(`${scheme}=${host}`);
    };
    mapScheme('proxyForHttp', 'http');
    mapScheme('proxyForHttps', 'https');
    mapScheme('proxyForFtp', 'ftp');
    if (rules.fallbackProxy?.host) {
      const port = rules.fallbackProxy.port ? `:${rules.fallbackProxy.port}` : '';
      parts.push(`${rules.fallbackProxy.host}${port}`);
    } else if (rules.singleProxy?.host) {
      const scheme = rules.singleProxy.scheme || 'http';
      const port = rules.singleProxy.port ? `:${rules.singleProxy.port}` : '';
      parts.push(`${scheme}=${rules.singleProxy.host}${port}`);
    }
    const bypass = Array.isArray(rules.bypassList)
      ? rules.bypassList.join(';')
      : String(value.bypassList || '');
    return {
      mode: 'fixed_servers',
      proxyRules: parts.join(';'),
      proxyBypassRules: bypass,
    };
  }
  return { mode: 'system' };
}

async function applyProxy(ses, chromeDetails) {
  const value = chromeDetails?.value || { mode: 'direct' };
  const config = chromeValueToElectron(value);
  currentValue = value;
  await ses.setProxy(config);
  try {
    await ses.closeAllConnections?.();
  } catch (_) {
    /* ignore */
  }
  try {
    await ses.forceReloadProxyConfig?.();
  } catch (_) {
    /* ignore */
  }
  return { value, levelOfControl: 'controlled_by_this_extension' };
}

function installExtensionProxyBridge(ses, { onStatus } = {}) {
  if (!ses) return;

  // Only service-worker — frame preload was wiping/breaking chrome.* in popups.
  try {
    ses.registerPreloadScript({
      id: 'schai-ext-proxy-sw',
      type: 'service-worker',
      filePath: PRELOAD,
    });
  } catch (err) {
    onStatus?.(`VPN bridge SW: ${err.message || err}`);
  }
  try {
    ses.unregisterPreloadScript?.('schai-ext-proxy-frame');
  } catch (_) {
    /* ignore */
  }

  if (installed) return;
  installed = true;

  const handleSet = async (_e, details) => {
    try {
      return await applyProxy(ses, details || {});
    } catch (err) {
      onStatus?.(`VPN proxy set: ${err.message || err}`);
      throw err;
    }
  };
  const handleClear = async () => {
    currentValue = { mode: 'system' };
    await ses.setProxy({ mode: 'system' });
    try {
      await ses.closeAllConnections?.();
    } catch (_) {
      /* ignore */
    }
    return { value: currentValue, levelOfControl: 'controllable_by_this_extension' };
  };
  const handleGet = async () => ({
    value: currentValue,
    levelOfControl: 'controllable_by_this_extension',
  });

  try {
    ses.serviceWorkers?.on?.('console-message', (_e, details) => {
      const msg = String(details?.message || '');
      if (/proxy|PAC|VPN|browsec/i.test(msg)) onStatus?.(msg.slice(0, 200));
    });
  } catch (_) {
    /* ignore */
  }

  const attachSwIpc = (worker) => {
    if (!worker?.ipc) return;
    try {
      worker.ipc.removeHandler?.(CHANNEL_SET);
      worker.ipc.removeHandler?.(CHANNEL_CLEAR);
      worker.ipc.removeHandler?.(CHANNEL_GET);
      worker.ipc.handle(CHANNEL_SET, handleSet);
      worker.ipc.handle(CHANNEL_CLEAR, handleClear);
      worker.ipc.handle(CHANNEL_GET, handleGet);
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
  } catch (_) {
    /* ignore */
  }

  ipcMain.removeHandler(CHANNEL_SET);
  ipcMain.removeHandler(CHANNEL_CLEAR);
  ipcMain.removeHandler(CHANNEL_GET);
  ipcMain.handle(CHANNEL_SET, handleSet);
  ipcMain.handle(CHANNEL_CLEAR, handleClear);
  ipcMain.handle(CHANNEL_GET, handleGet);

  onStatus?.('VPN: chrome.proxy → Electron bridge активен');
}

module.exports = {
  installExtensionProxyBridge,
  chromeValueToElectron,
};
