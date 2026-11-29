'use strict';

const INTERNAL_SCHEMES = new Set([
  'http:',
  'https:',
  'about:',
  'file:',
  'schai:',
  'chrome:',
  'chrome-extension:',
  'chrome-devtools:',
  'data:',
  'blob:',
  'javascript:',
  'view-source:',
  'ws:',
  'wss:',
]);

const APP_LABELS = {
  claude: 'Claude',
  slack: 'Slack',
  spotify: 'Spotify',
  steam: 'Steam',
  zoom: 'Zoom',
  zoommtg: 'Zoom',
  telegram: 'Telegram',
  tg: 'Telegram',
  vscode: 'Visual Studio Code',
  cursor: 'Cursor',
  mailto: 'Почта',
  tel: 'Телефон',
  'ms-outlook': 'Outlook',
  msteams: 'Microsoft Teams',
  discord: 'Discord',
};

function schemeOf(url) {
  try {
    return new URL(String(url || '').trim()).protocol.replace(':', '').toLowerCase();
  } catch {
    return '';
  }
}

function isExternalAppProtocol(url) {
  try {
    const u = new URL(String(url || '').trim());
    if (!u.protocol || !u.protocol.includes(':')) return false;
    return !INTERNAL_SCHEMES.has(u.protocol);
  } catch {
    return false;
  }
}

function appLabelForScheme(scheme) {
  const key = String(scheme || '').replace(':', '').toLowerCase();
  if (APP_LABELS[key]) return APP_LABELS[key];
  if (!key) return 'приложение';
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function allowKey(origin, scheme) {
  return `${String(origin || '').toLowerCase()}|${String(scheme || '').toLowerCase()}`;
}

function isAllowed(userDataPath, loadConfig, origin, url) {
  const scheme = schemeOf(url);
  if (!scheme) return false;
  const cfg = loadConfig(userDataPath);
  const map = cfg.externalProtocolAllow || {};
  return !!map[allowKey(origin, scheme)];
}

function rememberAllow(userDataPath, loadConfig, saveConfig, origin, url) {
  const scheme = schemeOf(url);
  if (!scheme) return;
  const cfg = loadConfig(userDataPath);
  const map = { ...(cfg.externalProtocolAllow || {}) };
  map[allowKey(origin, scheme)] = true;
  saveConfig(userDataPath, { externalProtocolAllow: map });
}

module.exports = {
  isExternalAppProtocol,
  schemeOf,
  appLabelForScheme,
  allowKey,
  isAllowed,
  rememberAllow,
};
