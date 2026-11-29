'use strict';

const { app } = require('electron');

/**
 * Default session: brand as Schai (own product on Chromium).
 * Mask / Chrome Web Store: real Chrome identity for this OS — no Schai / Electron.
 *
 * Client Hint keys must be lowercase so they overwrite Chromium's native
 * sec-ch-ua* (HTTP/2). Mixed-case duplicates leave Electron/Chrome brands
 * as the ones sites and Metrika actually read.
 */

const BRAND = 'Schai';
const BRAND_TOKEN = 'Schai';

function chromeMajor(chromeVersion) {
  const m = String(chromeVersion || '').match(/^(\d+)/);
  return m ? m[1] : '0';
}

function chromeVersion() {
  return process.versions.chrome || '0.0.0.0';
}

function schaiVersion() {
  try {
    return app.getVersion() || '0.0.0';
  } catch (_) {
    return '0.0.0';
  }
}

/**
 * Frozen Chrome desktop OS tokens + UA-CH platform.
 * Chrome on Apple Silicon still reports MacIntel + 10_15_7 in the UA string.
 */
function chromeOsProfile({ platform = process.platform, arch = process.arch } = {}) {
  const chrome = chromeVersion();
  const major = chromeMajor(chrome);
  if (platform === 'darwin') {
    return {
      platform,
      uaOs: 'Macintosh; Intel Mac OS X 10_15_7',
      navigatorPlatform: 'MacIntel',
      uaChPlatform: 'macOS',
      platformVersion: '15.3.1',
      architecture: arch === 'arm64' ? 'arm' : 'x86',
      bitness: '64',
      wow64: false,
      chrome,
      major,
    };
  }
  if (platform === 'linux') {
    return {
      platform,
      uaOs: arch === 'arm64' ? 'X11; Linux aarch64' : 'X11; Linux x86_64',
      navigatorPlatform: arch === 'arm64' ? 'Linux aarch64' : 'Linux x86_64',
      uaChPlatform: 'Linux',
      platformVersion: '6.8.0',
      architecture: arch === 'arm64' ? 'arm' : 'x86',
      bitness: '64',
      wow64: false,
      chrome,
      major,
    };
  }
  return {
    platform: 'win32',
    uaOs: 'Windows NT 10.0; Win64; x64',
    navigatorPlatform: 'Win32',
    uaChPlatform: 'Windows',
    platformVersion: '15.0.0',
    architecture: 'x86',
    bitness: '64',
    wow64: false,
    chrome,
    major,
  };
}

function ensureSchaiToken(ua, version = schaiVersion()) {
  let next = String(ua || '')
    .replace(/\sElectron\/[\d.]+/gi, '')
    .replace(/\sSchaiBrowser\/[\d.]+/gi, ` ${BRAND_TOKEN}/${version}`)
    .replace(/\sSchai\/[\d.]+/gi, ` ${BRAND_TOKEN}/${version}`)
    .replace(/\s+/g, ' ')
    .trim();
  if (!new RegExp(`(?:^|\\s)${BRAND_TOKEN}/`, 'i').test(next)) {
    next = `${next} ${BRAND_TOKEN}/${version}`.trim();
  }
  return next;
}

function buildUserAgent() {
  const chrome = chromeVersion();
  const os = chromeOsProfile();
  return ensureSchaiToken(
    `Mozilla/5.0 (${os.uaOs}) ` +
      `AppleWebKit/537.36 (KHTML, like Gecko) ` +
      `Chrome/${chrome} Safari/537.36`
  );
}

/** Plain Chrome UA for Mask / CWS (no Schai / Electron tokens). */
function buildChromeUserAgent(overrides = {}) {
  const os = chromeOsProfile(overrides);
  return (
    `Mozilla/5.0 (${os.uaOs}) ` +
    `AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/${os.chrome} Safari/537.36`
  );
}

/**
 * HONEST Electron UA (keeps the real `Electron/<ver>` token), for Anthropic
 * Cloudflare domains. Turnstile on claude.ai probes the runtime, sees Electron,
 * and loops forever when the UA/brands claim pure Chrome. The genuine Electron
 * identity (no spoofing) passes the human challenge in seconds. Do NOT fake Chrome here.
 */
function buildHonestElectronUserAgent(overrides = {}) {
  const os = chromeOsProfile(overrides);
  const electron = process.versions.electron || '';
  const electronToken = electron ? ` Electron/${electron}` : '';
  return (
    `Mozilla/5.0 (${os.uaOs}) ` +
    `AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/${os.chrome}${electronToken} Safari/537.36`
  );
}

function honestElectronClientHintHeaders() {
  const os = chromeOsProfile();
  const brands = [
    { brand: 'Not.A/Brand', version: '24' },
    { brand: 'Chromium', version: os.major },
  ];
  const fullVersionList = [
    { brand: 'Not.A/Brand', version: '24.0.0.0' },
    { brand: 'Chromium', version: os.chrome },
  ];
  return {
    'sec-ch-ua': formatBrandList(brands),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${os.uaChPlatform}"`,
    'sec-ch-ua-full-version-list': formatBrandList(fullVersionList),
    'sec-ch-ua-platform-version': `"${os.platformVersion}"`,
    'sec-ch-ua-arch': `"${os.architecture}"`,
    'sec-ch-ua-bitness': `"${os.bitness}"`,
    'sec-ch-ua-full-version': `"${os.chrome}"`,
  };
}

function chromeBrandList(os = chromeOsProfile()) {
  return [
    { brand: 'Not(A:Brand', version: '8' },
    { brand: 'Chromium', version: os.major },
    { brand: 'Google Chrome', version: os.major },
  ];
}

function chromeFullVersionList(os = chromeOsProfile()) {
  return [
    { brand: 'Not(A:Brand', version: '10.0.0.0' },
    { brand: 'Chromium', version: os.chrome },
    { brand: 'Google Chrome', version: os.chrome },
  ];
}

/** Significant brand last (Chromium convention). No "Google Chrome" on default session. */
function schaiBrandList(os = chromeOsProfile()) {
  return [
    { brand: 'Not.A/Brand', version: '24' },
    { brand: 'Chromium', version: os.major },
    { brand: BRAND, version: chromeMajor(schaiVersion()) || '0' },
  ];
}

function schaiFullVersionList(os = chromeOsProfile()) {
  return [
    { brand: 'Not.A/Brand', version: '10.0.0.0' },
    { brand: 'Chromium', version: os.chrome },
    { brand: BRAND, version: schaiVersion() },
  ];
}

function formatBrandList(list) {
  return list.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
}

function clientHintHeaders() {
  const os = chromeOsProfile();
  const schai = schaiVersion();
  return {
    'sec-ch-ua': formatBrandList(schaiBrandList(os)),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${os.uaChPlatform}"`,
    'sec-ch-ua-full-version-list': formatBrandList(schaiFullVersionList(os)),
    'sec-ch-ua-platform-version': `"${os.platformVersion}"`,
    'sec-ch-ua-arch': `"${os.architecture}"`,
    'sec-ch-ua-bitness': `"${os.bitness}"`,
    'sec-ch-ua-model': '""',
    'sec-ch-ua-wow64': os.wow64 ? '?1' : '?0',
    'sec-ch-ua-form-factors': '"Desktop"',
    'sec-ch-ua-full-version': `"${schai}"`,
  };
}

/**
 * Chrome-like Client Hints. Keys are lowercase so they overwrite Chromium's
 * native sec-ch-ua* (HTTP/2 style). Mixed-case duplicates leave Electron's
 * brands visible to Cloudflare / Google.
 */
function chromeClientHintHeaders(overrides = {}) {
  const os = chromeOsProfile(overrides);
  return {
    'sec-ch-ua': formatBrandList(chromeBrandList(os)),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${os.uaChPlatform}"`,
    'sec-ch-ua-full-version-list': formatBrandList(chromeFullVersionList(os)),
    'sec-ch-ua-platform-version': `"${os.platformVersion}"`,
    'sec-ch-ua-arch': `"${os.architecture}"`,
    'sec-ch-ua-bitness': `"${os.bitness}"`,
    'sec-ch-ua-model': '""',
    'sec-ch-ua-wow64': os.wow64 ? '?1' : '?0',
    'sec-ch-ua-form-factors': '"Desktop"',
    'sec-ch-ua-full-version': `"${os.chrome}"`,
  };
}

function stripHeaderKeys(headers, predicate) {
  for (const key of Object.keys(headers || {})) {
    if (predicate(key)) delete headers[key];
  }
}

function applyNetworkIdentity(requestHeaders, hintHeaders, { userAgent, acceptLanguage } = {}) {
  const headers = { ...(requestHeaders || {}) };
  stripHeaderKeys(headers, (key) => /^sec-ch-ua/i.test(key));
  stripHeaderKeys(headers, (key) => /^x-client-data$/i.test(key));
  Object.assign(headers, hintHeaders);
  if (userAgent) {
    stripHeaderKeys(headers, (key) => /^user-agent$/i.test(key));
    headers['User-Agent'] = userAgent;
  }
  if (acceptLanguage) {
    stripHeaderKeys(headers, (key) => /^accept-language$/i.test(key));
    headers['Accept-Language'] = acceptLanguage;
  }
  return headers;
}

/** Rewrite UA + Client Hints for the default / incognito Schai session. */
function applySchaiNetworkIdentity(requestHeaders, { userAgent, acceptLanguage } = {}) {
  return applyNetworkIdentity(requestHeaders, clientHintHeaders(), {
    userAgent: ensureSchaiToken(userAgent || buildUserAgent()),
    acceptLanguage,
  });
}

/** Rewrite UA + Client Hints for Mask / CWS (case-safe). */
function applyChromeNetworkIdentity(requestHeaders, { userAgent, acceptLanguage } = {}) {
  return applyNetworkIdentity(requestHeaders, chromeClientHintHeaders(), {
    userAgent,
    acceptLanguage,
  });
}

/** Honest Electron UA + truthful Chromium Client Hints for Anthropic Cloudflare hosts. */
function applyHonestElectronNetworkIdentity(requestHeaders, { userAgent, acceptLanguage } = {}) {
  return applyNetworkIdentity(requestHeaders, honestElectronClientHintHeaders(), {
    userAgent: userAgent || buildHonestElectronUserAgent(),
    acceptLanguage,
  });
}

function isAnthropicCloudflareUrl(_value) {
  // Disabled by owner's request: claude.ai now follows the normal Chrome identity path
  // (isChromeCompatNetworkUrl). Kept as a no-op so existing imports/call sites stay valid.
  return false;
}

function versionInfo() {
  return {
    schai: schaiVersion(),
    brand: BRAND,
    electron: process.versions.electron || '',
    chrome: chromeVersion(),
    node: process.versions.node || '',
    userAgent: buildUserAgent(),
    packaged: app.isPackaged,
  };
}

/**
 * Google / Claude / Apple / Microsoft login break on a custom Schai UA.
 * Use real Chrome identity for those hosts so the user does not need Mask.
 */
function isChromeCompatNetworkUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    // Owner's request (2026-10-06): the browser identifies as Schai. The ONLY exception is the
    // sign-in domains of Google / Apple / Microsoft, which reject a non-Chrome UA with
    // "this browser may not be secure" — their login genuinely breaks otherwise. claude.ai and
    // everything else now get the honest Schai identity.
    return /(^|\.)(google\.com|googleusercontent\.com|gstatic\.com|youtube\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com)$/i.test(
      url.hostname
    );
  } catch {
    return false;
  }
}

function applySessionBranding(session, { isChromeWebStoreUrl, attachCookies } = {}) {
  const ua = buildUserAgent();
  const chromeUa = buildChromeUserAgent();
  try {
    session.setUserAgent(ua);
  } catch (_) {
    /* older electron */
  }

  session.webRequest.onBeforeSendHeaders((details, callback) => {
    const attach = (headers) => {
      try {
        return typeof attachCookies === 'function' ? attachCookies(details, headers) || headers : headers;
      } catch (_) {
        return headers;
      }
    };
    const anthropic =
      isAnthropicCloudflareUrl(details.url) ||
      isAnthropicCloudflareUrl(details.referrer) ||
      isAnthropicCloudflareUrl(details.initiator);
    if (anthropic) {
      callback({
        requestHeaders: attach(
          applyHonestElectronNetworkIdentity(details.requestHeaders, {
            userAgent: buildHonestElectronUserAgent(),
          })
        ),
      });
      return;
    }
    const chromeCompat =
      (typeof isChromeWebStoreUrl === 'function' && isChromeWebStoreUrl(details.url)) ||
      isChromeCompatNetworkUrl(details.url) ||
      isChromeCompatNetworkUrl(details.referrer) ||
      isChromeCompatNetworkUrl(details.initiator);
    if (chromeCompat) {
      callback({
        requestHeaders: attach(
          applyChromeNetworkIdentity(details.requestHeaders, {
            userAgent: chromeUa,
          })
        ),
      });
      return;
    }
    callback({
      requestHeaders: attach(
        applySchaiNetworkIdentity(details.requestHeaders, {
          userAgent: ua,
        })
      ),
    });
  });

  return ua;
}

module.exports = {
  BRAND,
  BRAND_TOKEN,
  chromeMajor,
  chromeOsProfile,
  chromeBrandList,
  chromeFullVersionList,
  schaiBrandList,
  schaiFullVersionList,
  schaiVersion,
  buildUserAgent,
  buildChromeUserAgent,
  buildHonestElectronUserAgent,
  isAnthropicCloudflareUrl,
  applyHonestElectronNetworkIdentity,
  honestElectronClientHintHeaders,
  ensureSchaiToken,
  clientHintHeaders,
  chromeClientHintHeaders,
  applyChromeNetworkIdentity,
  applySchaiNetworkIdentity,
  isChromeCompatNetworkUrl,
  versionInfo,
  applySessionBranding,
};
