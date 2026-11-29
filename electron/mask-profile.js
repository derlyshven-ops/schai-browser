'use strict';

const crypto = require('crypto');
const { geoPreset, applyGeoToFingerprint, normalizeCountry } = require('./mask-geo');
const {
  chromeOsProfile,
  chromeBrandList,
  chromeFullVersionList,
} = require('./branding');

/** Domains that often block non-Chrome / Electron browsers. */
const DEFAULT_AUTO_DOMAINS = ['proxy.house'];

const DEFAULT_MASK = {
  chromeEmulation: true,
  fingerprint: {
    enabled: true,
    seed: '',
  },
  proxy: {
    enabled: false,
    type: 'socks5', // socks5 preferred (remote DNS) | http | https
    host: '',
    port: '',
    username: '',
    password: '',
    bypass: '<local>',
    /** auto | ISO country (RU, DE, …) — aligns TZ/lang/geo with exit */
    country: 'auto',
  },
  customUserAgent: '',
  /** Open matching domains directly in a Mask tab */
  autoOpen: true,
  /** After load, if page looks blocked — reopen in Mask */
  autoDetect: true,
  autoDomains: [...DEFAULT_AUTO_DOMAINS],
  /** Persist Mask browsing into shared history.json (off by default) */
  saveHistory: false,
};

const WEBGL_PAIRS_WIN = [
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Super Direct3D11 vs_5_0 ps_5_0)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0)'],
];

const WEBGL_PAIRS_MAC = [
  ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)'],
  ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'],
  ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)'],
  ['Google Inc. (Apple)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)'],
];

function webglPairsForOs() {
  return process.platform === 'darwin' ? WEBGL_PAIRS_MAC : WEBGL_PAIRS_WIN;
}

const LANGUAGE_SETS = [
  ['ru-RU', 'ru', 'en-US', 'en'],
  ['ru-RU', 'ru', 'en-US'],
  ['en-US', 'en', 'ru'],
  ['ru', 'en-US', 'en'],
];

/** Offset (Date.getTimezoneOffset) + matching IANA zone — keep consistent. */
const TIMEZONES = [
  { offset: -180, zone: 'Europe/Moscow' },
  { offset: -180, zone: 'Europe/Moscow' },
  { offset: -120, zone: 'Europe/Helsinki' },
  { offset: -60, zone: 'Europe/Berlin' },
  { offset: 0, zone: 'UTC' },
];

const SCREENS = [
  { width: 1920, height: 1080, availHeight: 1040, colorDepth: 24 },
  { width: 2560, height: 1440, availHeight: 1400, colorDepth: 24 },
  { width: 1366, height: 768, availHeight: 728, colorDepth: 24 },
  { width: 1536, height: 864, availHeight: 824, colorDepth: 24 },
  { width: 1440, height: 900, availHeight: 860, colorDepth: 24 },
];

function generateSeed() {
  return crypto.randomBytes(16).toString('hex');
}

function hashSeed(seed, salt = '') {
  return crypto.createHash('sha256').update(String(seed || '') + '|' + salt).digest();
}

function pick(seed, salt, list) {
  const buf = hashSeed(seed, salt);
  const idx = buf.readUInt32BE(0) % list.length;
  return list[idx];
}

function intInRange(seed, salt, min, max) {
  const buf = hashSeed(seed, salt);
  const span = max - min + 1;
  return min + (buf.readUInt32BE(4) % span);
}

function normalizeAutoDomains(raw, { allowEmpty = false } = {}) {
  const explicitEmpty =
    allowEmpty &&
    (raw === '' || (Array.isArray(raw) && raw.length === 0) || raw == null);
  const source = Array.isArray(raw)
    ? raw
    : String(raw || '')
        .split(/[\n,;]+/)
        .map((s) => s.trim());
  const out = [];
  const seen = new Set();
  for (const item of source) {
    let host = String(item || '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^www\./, '');
    if (!host || host.length > 200) continue;
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) continue;
    if (seen.has(host)) continue;
    seen.add(host);
    out.push(host);
  }
  if (out.length) return out;
  // Empty list is valid when the user cleared the field — do not resurrect defaults.
  if (explicitEmpty || allowEmpty) return [];
  return [...DEFAULT_AUTO_DOMAINS];
}

function hostMatchesAutoDomain(hostname, domains) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^www\./, '');
  if (!host) return false;
  return (domains || []).some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function urlNeedsAutoMask(url, config) {
  const cfg = normalizeMaskConfig(config);
  if (!cfg.autoOpen) return false;
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return hostMatchesAutoDomain(parsed.hostname, cfg.autoDomains);
  } catch {
    return false;
  }
}

/** Heuristic: page text looks like an antibot / access wall. */
function pageLooksBlocked(title, bodyText) {
  const sample = `${title || ''} ${String(bodyText || '').slice(0, 2500)}`;
  return /cloudflare|attention required|access denied|just a moment|cf-challenge|checking your browser|enable javascript and cookies|sorry,\s*you have been blocked|доступ запрещ|проверьте.?что вы не робот|подозрительн\w+ активност|captcha|hcaptcha|recaptcha/i.test(
    sample
  );
}

function normalizeMaskConfig(raw) {
  const incoming = raw && typeof raw === 'object' ? raw : {};
  const base = {
    ...DEFAULT_MASK,
    ...incoming,
  };
  const fingerprint = {
    ...DEFAULT_MASK.fingerprint,
    ...(base.fingerprint && typeof base.fingerprint === 'object' ? base.fingerprint : {}),
  };
  if (!fingerprint.seed || String(fingerprint.seed).length < 8) {
    fingerprint.seed = generateSeed();
  }
  fingerprint.enabled = fingerprint.enabled !== false;
  fingerprint.seed = String(fingerprint.seed).slice(0, 128);

  const proxy = {
    ...DEFAULT_MASK.proxy,
    ...(base.proxy && typeof base.proxy === 'object' ? base.proxy : {}),
  };
  proxy.enabled = !!proxy.enabled;
  proxy.type = ['http', 'https', 'socks5'].includes(proxy.type) ? proxy.type : 'socks5';
  proxy.host = String(proxy.host || '').trim();
  proxy.port = String(proxy.port || '').trim();
  proxy.username = String(proxy.username || '');
  proxy.password = String(proxy.password || '');
  proxy.bypass = String(proxy.bypass || '<local>');
  const countryRaw = String(proxy.country || 'auto').trim().toLowerCase();
  proxy.country =
    countryRaw === 'auto' || countryRaw === ''
      ? 'auto'
      : normalizeCountry(proxy.country) || 'auto';

  const domainsProvided = Object.prototype.hasOwnProperty.call(incoming, 'autoDomains');
  return {
    chromeEmulation: base.chromeEmulation !== false,
    fingerprint,
    proxy,
    customUserAgent: String(base.customUserAgent || '').trim().slice(0, 512),
    autoOpen: base.autoOpen !== false,
    autoDetect: base.autoDetect !== false,
    saveHistory: base.saveHistory === true,
    autoDomains: normalizeAutoDomains(
      domainsProvided ? incoming.autoDomains : DEFAULT_AUTO_DOMAINS,
      { allowEmpty: domainsProvided }
    ),
  };
}

function fingerprintFromSeed(seed) {
  const s = String(seed || generateSeed());
  const cores = pick(s, 'cores', [4, 6, 8, 12, 16]);
  const memory = pick(s, 'mem', [4, 8, 8, 16, 32]);
  const screen = pick(s, 'screen', SCREENS);
  const languages = pick(s, 'lang', LANGUAGE_SETS);
  const webgl = pick(s, 'webgl', webglPairsForOs());
  const tz = pick(s, 'tz', TIMEZONES);
  const noise = intInRange(s, 'noise', 1, 9);
  const os = chromeOsProfile();
  return {
    seed: s,
    hardwareConcurrency: cores,
    deviceMemory: memory,
    platform: os.navigatorPlatform,
    userAgentDataPlatform: os.uaChPlatform,
    languages,
    language: languages[0],
    timezoneOffset: tz.offset,
    timeZone: tz.zone,
    screen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.width,
      availHeight: screen.availHeight,
      colorDepth: screen.colorDepth,
      pixelDepth: screen.colorDepth,
    },
    webglVendor: webgl[0],
    webglRenderer: webgl[1],
    canvasNoise: noise,
    maxTouchPoints: 0,
  };
}

function buildProxyRules(proxy) {
  if (!proxy?.enabled || !proxy.host || !proxy.port) return null;
  const port = Number(proxy.port);
  if (!Number.isFinite(port) || port < 1 || port > 65535) return null;
  const host = proxy.host;
  // Chromium: SOCKS5 resolves DNS via the proxy (fewer DNS leaks than HTTP).
  // Auth is supplied from app.on('login') for this Mask partition — not in the URL.
  let proxyRules;
  if (proxy.type === 'socks5') {
    proxyRules = `socks5://${host}:${port}`;
  } else if (proxy.type === 'https') {
    proxyRules = `https=${host}:${port};http=${host}:${port}`;
  } else {
    proxyRules = `http=${host}:${port};https=${host}:${port}`;
  }
  return {
    mode: 'fixed_servers',
    proxyRules,
    proxyBypassRules: proxy.bypass || '<local>',
  };
}

function activeModules(config) {
  const cfg = normalizeMaskConfig(config);
  const list = [];
  if (cfg.chromeEmulation || cfg.customUserAgent) list.push('chrome');
  if (cfg.proxy.enabled && cfg.proxy.host && cfg.proxy.port) list.push('proxy');
  if (cfg.fingerprint.enabled) list.push('fingerprint');
  return list;
}

function buildRuntimeProfile(config, { tabId, chromeVersion } = {}) {
  const cfg = normalizeMaskConfig(config);
  const fp = cfg.fingerprint.enabled
    ? fingerprintFromSeed(cfg.fingerprint.seed)
    : null;
  // Align TZ/lang with proxy country when known. "auto" is filled later from exit IP.
  if (fp && cfg.proxy?.enabled && cfg.proxy?.host) {
    if (cfg.proxy.country && cfg.proxy.country !== 'auto') {
      const preset = geoPreset(cfg.proxy.country);
      if (preset) applyGeoToFingerprint(fp, preset);
    } else {
      // Safer default until exit geo resolves: deny real GPS, keep seed TZ.
      fp.geo = { deny: true };
    }
  }
  const os = chromeOsProfile();
  const chrome = String(chromeVersion || os.chrome || process.versions.chrome || '0.0.0.0');
  const major = (chrome.match(/^(\d+)/) || ['0', os.major || '0'])[1];
  const osForChrome = { ...os, chrome, major };
  if (fp && cfg.chromeEmulation) {
    fp.platform = os.navigatorPlatform;
    fp.userAgentDataPlatform = os.uaChPlatform;
  }
  return {
    tabId: tabId || '',
    chromeEmulation: cfg.chromeEmulation,
    customUserAgent: cfg.customUserAgent,
    fingerprintEnabled: !!cfg.fingerprint.enabled,
    fingerprint: fp,
    proxy: cfg.proxy,
    chromeVersion: chrome,
    chromeMajor: major,
    chromeBrands: chromeBrandList(osForChrome),
    chromeFullVersionList: chromeFullVersionList(osForChrome),
    userAgentDataPlatform: os.uaChPlatform,
    navigatorPlatform: os.navigatorPlatform,
    platformVersion: os.platformVersion,
    architecture: os.architecture,
    modules: activeModules(cfg),
  };
}

module.exports = {
  DEFAULT_MASK,
  DEFAULT_AUTO_DOMAINS,
  generateSeed,
  normalizeMaskConfig,
  normalizeAutoDomains,
  hostMatchesAutoDomain,
  urlNeedsAutoMask,
  pageLooksBlocked,
  fingerprintFromSeed,
  buildProxyRules,
  activeModules,
  buildRuntimeProfile,
};
