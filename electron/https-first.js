'use strict';

/**
 * HTTPS-First: typed / followed http:// URLs try https:// first.
 * Localhost, LAN IPs and .local stay on HTTP.
 */

function isLoopbackOrLan(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1' || host === '[::1]') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

function isMutatingMethod(method) {
  return /^(POST|PUT|PATCH|DELETE)$/i.test(String(method || ''));
}

function hostOfHttpsUrl(url) {
  try {
    return new URL(String(url || '')).hostname.replace(/\.$/, '').toLowerCase();
  } catch {
    return '';
  }
}

function isHttpsFirstException(host, list) {
  const h = String(host || '')
    .replace(/^www\./, '')
    .toLowerCase();
  if (!h) return false;
  const items = Array.isArray(list) ? list : [];
  for (const raw of items) {
    const s = String(raw || '')
      .replace(/^www\./, '')
      .toLowerCase();
    if (!s) continue;
    if (h === s || h.endsWith('.' + s)) return true;
  }
  return false;
}

function shouldUpgradeToHttps(url, opts = {}) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'http:') return false;
    if (isLoopbackOrLan(u.hostname)) return false;
    if (isHttpsFirstException(u.hostname, opts.exceptions)) return false;
    // loadURL() is always GET. Upgrading a payment POST that way → 405.
    if (opts.loadURL && isMutatingMethod(opts.method)) return false;
    return true;
  } catch {
    return false;
  }
}

/** webRequest redirectURL keeps POST/PUT body; never use loadURL for that. */
function httpsFirstRedirectUrl(url, opts = {}) {
  if (!shouldUpgradeToHttps(url, { ...opts, loadURL: false })) return '';
  return toHttps(url);
}

function toHttps(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'http:') return String(url || '');
    u.protocol = 'https:';
    return u.toString();
  } catch {
    return String(url || '');
  }
}

function isHttpsNavFailure(errorCode, errorDescription) {
  const code = Number(errorCode || 0);
  const desc = String(errorDescription || '').toLowerCase();
  // Chromium net errors: cert / connect / name / timed out / blocked
  if (code <= -200 && code >= -220) return true;
  if (code === -105 || code === -106 || code === -109 || code === -118) return true;
  return /cert|ssl|tls|connection|name.?not.?resolved|timed.?out|err_/.test(desc);
}

module.exports = {
  isLoopbackOrLan,
  isMutatingMethod,
  hostOfHttpsUrl,
  isHttpsFirstException,
  shouldUpgradeToHttps,
  httpsFirstRedirectUrl,
  toHttps,
  isHttpsNavFailure,
};
