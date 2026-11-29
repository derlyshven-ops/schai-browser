'use strict';

/**
 * Browser-wide VPN/proxy for Schai (Electron has no chrome.proxy for extensions).
 */

const { net } = require('electron');
const { loadConfig, saveConfig } = require('./agent/config');

function normalizeVpn(raw = {}) {
  return {
    enabled: !!raw.enabled,
    type: ['http', 'https', 'socks5'].includes(raw.type) ? raw.type : 'socks5',
    host: String(raw.host || '').trim(),
    port: String(raw.port || '').trim(),
    username: String(raw.username || ''),
    password: String(raw.password || ''),
    bypass: String(raw.bypass || '<local>;*.schai.ru;schai.ru'),
  };
}

function getVpnConfig(userDataPath) {
  const cfg = loadConfig(userDataPath);
  return normalizeVpn(cfg.browserVpn || {});
}

function saveVpnConfig(userDataPath, patch = {}) {
  const prev = getVpnConfig(userDataPath);
  const next = normalizeVpn({ ...prev, ...patch });
  saveConfig(userDataPath, { browserVpn: next });
  return next;
}

function proxyRulesFrom(vpn) {
  const host = vpn.host;
  const port = vpn.port;
  if (!host || !port) return '';
  const type = vpn.type || 'socks5';
  if (type === 'socks5') return `socks5://${host}:${port}`;
  if (type === 'https') return `https=${host}:${port};http=${host}:${port}`;
  return `http=${host}:${port};https=${host}:${port}`;
}

function withProxyTimeout(promise, ms = 2500) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('setProxy timeout')), ms);
    }),
  ]);
}

async function applyBrowserVpn(ses, userDataPath, { onStatus } = {}) {
  const vpn = getVpnConfig(userDataPath);
  if (!vpn.enabled || !vpn.host || !vpn.port) {
    await withProxyTimeout(ses.setProxy({ mode: 'system' }));
    try {
      await ses.closeAllConnections?.();
    } catch (_) {
      /* ignore */
    }
    return { ok: true, enabled: false, vpn };
  }
  const rules = proxyRulesFrom(vpn);
  await withProxyTimeout(ses.setProxy({
    mode: 'fixed_servers',
    proxyRules: rules,
    proxyBypassRules: vpn.bypass || '<local>',
  }));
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
  onStatus?.(`VPN: прокси ${vpn.type}://${vpn.host}:${vpn.port}`);
  return { ok: true, enabled: true, vpn, rules };
}

function proxyAuthFor(userDataPath) {
  const vpn = getVpnConfig(userDataPath);
  if (!vpn.enabled || !vpn.username) return null;
  return { username: vpn.username, password: vpn.password || '' };
}

async function checkPublicIp(ses) {
  return new Promise((resolve) => {
    try {
      const req = net.request({
        method: 'GET',
        url: 'https://api.ipify.org?format=json',
        session: ses,
      });
      let body = '';
      const timer = setTimeout(() => {
        try {
          req.abort();
        } catch (_) {
          /* ignore */
        }
        resolve({ ok: false, error: 'Таймаут проверки IP' });
      }, 12000);
      req.on('response', (res) => {
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => {
          clearTimeout(timer);
          try {
            const json = JSON.parse(body);
            resolve({ ok: true, ip: json.ip || body });
          } catch {
            resolve({ ok: !!body, ip: body.trim() });
          }
        });
      });
      req.on('error', (err) => {
        clearTimeout(timer);
        resolve({ ok: false, error: err.message || String(err) });
      });
      req.end();
    } catch (err) {
      resolve({ ok: false, error: err.message || String(err) });
    }
  });
}

module.exports = {
  getVpnConfig,
  saveVpnConfig,
  applyBrowserVpn,
  proxyAuthFor,
  checkPublicIp,
  normalizeVpn,
};
