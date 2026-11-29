'use strict';

/**
 * Document-start Chrome identity for Mask tabs (main world).
 * Loaded as a tiny MV3 content_script so Google reads brands before first JS.
 */

const fs = require('fs');
const path = require('path');
const {
  buildChromeUserAgent,
  chromeOsProfile,
  chromeBrandList,
  chromeFullVersionList,
} = require('./branding');

const EXT_NAME = 'Schai Mask Chrome';

function buildMainWorldSource(runtime = {}) {
  const os = chromeOsProfile();
  const ua = String(runtime.customUserAgent || buildChromeUserAgent());
  const brands = Array.isArray(runtime.chromeBrands) && runtime.chromeBrands.length
    ? runtime.chromeBrands
    : chromeBrandList(os);
  const fullVersionList =
    Array.isArray(runtime.chromeFullVersionList) && runtime.chromeFullVersionList.length
      ? runtime.chromeFullVersionList
      : chromeFullVersionList(os);
  const platform = runtime.userAgentDataPlatform || os.uaChPlatform;
  const navigatorPlatform = runtime.navigatorPlatform || os.navigatorPlatform;
  const platformVersion = runtime.platformVersion || os.platformVersion;
  const architecture = runtime.architecture || os.architecture;
  const chromeVer = runtime.chromeVersion || os.chrome;
  const payload = {
    ua,
    brands,
    fullVersionList,
    platform,
    navigatorPlatform,
    platformVersion,
    architecture,
    bitness: os.bitness,
    chromeVersion: chromeVer,
    appVersion: ua.replace(/^Mozilla\//, ''),
  };
  return `(() => {
    const cfg = ${JSON.stringify(payload)};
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
      try { hide(navigator, 'userAgent', cfg.ua); } catch (_) {}
      try { hide(navigator, 'appVersion', cfg.appVersion); } catch (_) {}
      try { hide(navigator, 'vendor', 'Google Inc.'); } catch (_) {}
      try { hide(navigator, 'platform', cfg.navigatorPlatform); } catch (_) {}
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
            brands: brands,
            mobile: false,
            platform: cfg.platform,
            platformVersion: cfg.platformVersion,
            architecture: cfg.architecture,
            bitness: cfg.bitness,
            model: '',
            uaFullVersion: cfg.chromeVersion,
            fullVersionList: fullVersionList,
            wow64: false,
            formFactors: ['Desktop'],
          };
          const out = {};
          for (const h of hints || []) {
            if (h in values) out[h] = values[h];
          }
          return Promise.resolve(out);
        },
        toJSON: function () {
          return { brands: brands, mobile: false, platform: cfg.platform };
        },
      };
      hide(Navigator.prototype, 'userAgentData', uaData);
      try { hide(navigator, 'userAgentData', uaData); } catch (_) {}
    } catch (_) {}
    try {
      if (!window.chrome) window.chrome = {};
      if (!window.chrome.runtime) window.chrome.runtime = {};
      if (typeof window.chrome.csi !== 'function') window.chrome.csi = function () { return {}; };
      if (typeof window.chrome.loadTimes !== 'function') window.chrome.loadTimes = function () { return {}; };
      if (!window.chrome.app) {
        window.chrome.app = {
          isInstalled: false,
          InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
          RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
        };
      }
    } catch (_) {}
  })();`;
}

function extensionDir(userDataPath) {
  return path.join(userDataPath, 'mask-chrome-ext');
}

function writeExtensionFiles(userDataPath, runtime) {
  const dir = extensionDir(userDataPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify(
      {
        manifest_version: 3,
        name: EXT_NAME,
        version: '1.0.0',
        description: 'Internal Mask Chrome identity',
        content_scripts: [
          {
            matches: ['http://*/*', 'https://*/*'],
            js: ['inject.js'],
            run_at: 'document_start',
            all_frames: true,
            world: 'MAIN',
          },
        ],
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(path.join(dir, 'inject.js'), buildMainWorldSource(runtime), 'utf8');
  return dir;
}

async function installOnSession(ses, userDataPath, runtime) {
  if (!ses) return { ok: false, error: 'no-session' };
  const dir = writeExtensionFiles(userDataPath, runtime);
  const api = ses.extensions || ses;
  try {
    for (const ext of api.getAllExtensions?.() || []) {
      if (ext.path === dir || ext.name === EXT_NAME) {
        try {
          api.removeExtension(ext.id);
        } catch (_) {
          /* ignore */
        }
      }
    }
  } catch (_) {
    /* ignore */
  }
  try {
    const loaded = await api.loadExtension(dir, { allowFileAccess: false });
    return { ok: true, id: loaded?.id || '', path: dir };
  } catch (err) {
    return { ok: false, error: String(err.message || err), path: dir };
  }
}

module.exports = {
  EXT_NAME,
  buildMainWorldSource,
  writeExtensionFiles,
  installOnSession,
};
