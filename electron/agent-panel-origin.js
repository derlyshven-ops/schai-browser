'use strict';

/**
 * Origins allowed to see window.schaiBrowser.
 * Agent panel (schai.ru / *.schai.ru) and the local schai://agent page.
 * Regular site tabs — including schai.store and schai.ru as a normal tab —
 * must never get this API (preload is attached only to the panel view).
 */

function parseUrl(value) {
  try {
    return new URL(String(value || '').trim());
  } catch {
    return null;
  }
}

function hostOf(value) {
  const url = parseUrl(value);
  return url ? String(url.hostname || '').replace(/\.$/, '').toLowerCase() : '';
}

function isSchaiRuHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'schai.ru' || h.endsWith('.schai.ru');
}

/**
 * Аудит 18.10.2026: раньше доверялись ЛЮБОЙ поддомен *.schai.ru и даже http: — подменённый ответ
 * по http или контент любого поддомена получал API панели (чтение и управление вкладками).
 * Теперь только https и точные хосты; тестовый поддомен — только если панель явно запущена на него
 * (SCHAI_AGENT_PANEL_URL, для разработки).
 */
function trustedPanelHosts() {
  const hosts = new Set(['schai.ru', 'www.schai.ru']);
  const dev = parseUrl(process.env.SCHAI_AGENT_PANEL_URL || '');
  if (dev && dev.protocol === 'https:' && isSchaiRuHost(dev.hostname)) hosts.add(dev.hostname.toLowerCase());
  return hosts;
}

function isAgentPanelOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  if (/^schai:\/\//i.test(raw)) {
    const path = raw.slice('schai://'.length).split(/[?#]/)[0].toLowerCase();
    return path === 'agent' || path.startsWith('agent/');
  }
  const url = parseUrl(raw);
  if (!url) return false;
  if (url.protocol !== 'https:') return false;
  if (url.port && url.port !== '443') return false;
  return trustedPanelHosts().has(String(url.hostname || '').replace(/\.$/, '').toLowerCase());
}

function isDeniedPageScheme(value) {
  const raw = String(value || '').trim().toLowerCase();
  return (
    raw.startsWith('file:') ||
    raw.startsWith('chrome:') ||
    raw.startsWith('chrome-extension:') ||
    raw.startsWith('devtools:') ||
    raw.startsWith('schai:') ||
    raw.startsWith('about:') ||
    raw.startsWith('data:') ||
    raw.startsWith('javascript:')
  );
}

module.exports = {
  parseUrl,
  hostOf,
  isSchaiRuHost,
  isAgentPanelOrigin,
  isDeniedPageScheme,
};
