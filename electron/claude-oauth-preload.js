'use strict';

/**
 * Minimal preload for claude.ai/oauth/* auth tabs.
 * Full web-preload (autofill, MutationObservers, chrome.runtime stubs)
 * triggers Cloudflare Turnstile; this file only applies Chrome network
 * identity and the oauth redirect bridge.
 */
const { ipcRenderer, webFrame, contextBridge } = require('electron');

function applyBrandInMainWorld(variants) {
  const host = String(location.hostname || '');
  const chromeCompat =
    /(^|\.)(google\.com|googleusercontent\.com|gstatic\.com|youtube\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|claude\.ai|anthropic\.com|claude\.com|cloudflare\.com|cloudflareinsights\.com|cf-assets\.com)$/i.test(
      host
    );
  const cfg = variants?.chrome
    ? chromeCompat
      ? variants.chrome
      : variants.schai
    : variants;
  const hide = (obj, prop, value) => {
    try {
      Object.defineProperty(obj, prop, {
        configurable: true,
        enumerable: true,
        get: () => value,
      });
      return true;
    } catch (_) {
      return false;
    }
  };
  try {
    hide(Navigator.prototype, 'userAgent', cfg.ua);
    hide(Navigator.prototype, 'appVersion', cfg.appVersion);
    hide(Navigator.prototype, 'vendor', 'Google Inc.');
    hide(Navigator.prototype, 'vendorSub', '');
    hide(Navigator.prototype, 'productSub', '20030107');
    hide(Navigator.prototype, 'platform', cfg.navigatorPlatform);
    hide(Navigator.prototype, 'webdriver', false);
    hide(navigator, 'userAgent', cfg.ua);
    hide(navigator, 'appVersion', cfg.appVersion);
    hide(navigator, 'platform', cfg.navigatorPlatform);
  } catch (_) {}
  try {
    const brands = cfg.brands;
    const fullVersionList = cfg.fullVersionList;
    const uaData = {
      brands,
      mobile: false,
      platform: cfg.platform,
      getHighEntropyValues: function (hints) {
        const values = {
          brands,
          mobile: false,
          platform: cfg.platform,
          platformVersion: cfg.platformVersion,
          architecture: cfg.architecture,
          bitness: cfg.bitness,
          model: '',
          uaFullVersion: cfg.schaiVersion,
          fullVersionList,
          wow64: false,
          formFactors: ['Desktop'],
        };
        const out = {};
        for (const hint of hints || []) {
          if (hint in values) out[hint] = values[hint];
        }
        return Promise.resolve(out);
      },
      toJSON: function () {
        return { brands, mobile: false, platform: cfg.platform };
      },
    };
    hide(Navigator.prototype, 'userAgentData', uaData);
    hide(navigator, 'userAgentData', uaData);
  } catch (_) {}
  try {
    if (
      /(^|\.)claude\.ai$/i.test(host) &&
      !window.__schaiClaudeOauthFetch
    ) {
      window.__schaiClaudeOauthFetch = true;
      const originalFetch = window.fetch;
      window.fetch = async function (...args) {
        const response = await originalFetch.apply(this, args);
        try {
          if (/\/v1\/oauth\/.+\/authorize/i.test(String(response.url || args[0] || ''))) {
            const data = await response.clone().json();
            const redirect = String(data?.redirect_uri || '');
            if (
              /^chrome-extension:\/\/fcoeoabgfenejglbffodgkkbkcdhcgfn\/oauth_callback\.html\?/i.test(
                redirect
              )
            ) {
              window.postMessage(
                { type: 'schai:claude-oauth-redirect', url: redirect },
                location.origin
              );
            }
          }
        } catch (_) {}
        return response;
      };
    }
  } catch (_) {}
}

/**
 * Capture the Claude OAuth redirect_uri WITHOUT touching navigator identity.
 * claude.ai is behind Cloudflare Turnstile — spoofing Chrome here makes the human
 * check loop forever, so we keep the genuine Electron identity and only hook fetch.
 */
function installOauthFetchHook() {
  const hook = function () {
    try {
      if (!/(^|\.)claude\.ai$/i.test(String(location.hostname || ''))) return;
      // Any claude.ai path: after login the SPA may reach /oauth/authorize WITHOUT a reload,
      // so gating on the load-time path would leave the hook uninstalled.
      if (window.__schaiClaudeOauthFetch) return;
      window.__schaiClaudeOauthFetch = true;
      const originalFetch = window.fetch;
      window.fetch = async function (...args) {
        const response = await originalFetch.apply(this, args);
        try {
          if (/\/v1\/oauth\/.+\/authorize/i.test(String(response.url || args[0] || ''))) {
            const data = await response.clone().json();
            const redirect = String(data?.redirect_uri || '');
            if (/^chrome-extension:\/\/fcoeoabgfenejglbffodgkkbkcdhcgfn\/oauth_callback\.html\?/i.test(redirect)) {
              window.postMessage({ type: 'schai:claude-oauth-redirect', url: redirect }, location.origin);
            }
          }
        } catch (_) {}
        return response;
      };
    } catch (_) {}
  };
  try {
    if (typeof contextBridge.executeInMainWorld === 'function') {
      contextBridge.executeInMainWorld({ func: hook, args: [] });
      return;
    }
  } catch (_) {}
  try {
    webFrame.executeJavaScript(`(${hook.toString()})();`, true).catch(() => {});
  } catch (_) {}
}

function injectSchaiBrand() {
  let branding;
  try {
    branding = require('./branding');
  } catch (_) {
    return;
  }
  const os = branding.chromeOsProfile();
  const makePayload = (chromeCompat) => {
    const ua = chromeCompat ? branding.buildChromeUserAgent() : branding.buildUserAgent();
    const brands = chromeCompat ? branding.chromeBrandList(os) : branding.schaiBrandList(os);
    const fullVersionList = chromeCompat
      ? branding.chromeFullVersionList(os)
      : branding.schaiFullVersionList(os);
    const schaiVer = chromeCompat
      ? os.chrome
      : String((fullVersionList.find((brand) => brand.brand === 'Schai') || {}).version || '') ||
        String(ua.match(/Schai\/([\d.]+)/i)?.[1] || '');
    return {
      ua,
      appVersion: ua.replace(/^Mozilla\//, ''),
      brands,
      fullVersionList,
      platform: os.uaChPlatform,
      navigatorPlatform: os.navigatorPlatform,
      platformVersion: os.platformVersion,
      architecture: os.architecture,
      bitness: os.bitness,
      schaiVersion: schaiVer,
    };
  };
  const payload = {
    chrome: makePayload(true),
    schai: makePayload(false),
  };
  try {
    if (typeof contextBridge.executeInMainWorld === 'function') {
      contextBridge.executeInMainWorld({
        func: applyBrandInMainWorld,
        args: [payload],
      });
      return;
    }
  } catch (_) {}
  try {
    const source = `(${applyBrandInMainWorld.toString()})(${JSON.stringify(payload)});`;
    webFrame.executeJavaScript(source, true).catch(() => {});
  } catch (_) {}
}

function installClaudeOauthRedirectBridge() {
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type !== 'schai:claude-oauth-redirect') return;
    if (!/(^|\.)claude\.ai$/i.test(location.hostname)) return;
    const url = String(event.data.url || '');
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'chrome-extension:') return;
      if (parsed.hostname !== 'fcoeoabgfenejglbffodgkkbkcdhcgfn') return;
      if (parsed.pathname !== '/oauth_callback.html') return;
      if (!parsed.searchParams.has('code') || !parsed.searchParams.has('state')) return;
    } catch (_) {
      return;
    }
    ipcRenderer
      .invoke('schai:ext-external-send', {
        extensionId: 'fcoeoabgfenejglbffodgkkbkcdhcgfn',
        message: { type: 'oauth_redirect', redirect_uri: url },
        origin: location.origin,
        url: location.href,
      })
      .catch(() => {});
  });
}

function boot() {
  // claude.ai is behind Cloudflare Turnstile. Redefining navigator/UA to fake Chrome
  // makes the human check loop forever (proven). Keep the genuine Electron identity
  // (the webContents already sets an honest Electron UA) and only hook the OAuth fetch.
  installOauthFetchHook();
  installClaudeOauthRedirectBridge();
}

boot();
