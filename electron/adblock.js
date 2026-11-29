'use strict';

/**
 * Built-in Schai ad/tracker blocker.
 * session.webRequest.onBeforeRequest — not a CSS hide.
 * Bundled host list + periodic EasyList / EasyPrivacy / RU AdList refresh.
 */

const fs = require('fs');
const path = require('path');
const { net } = require('electron');

const FILTER_URLS = [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
  'https://easylist-downloads.adblockplus.org/ruadlist.txt',
];

const UPDATE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
const attached = new WeakSet();

const { registrableDomain } = require('./password-vault');
const { isMutatingMethod } = require('./https-first');

const ALLOW_SUFFIXES = [
  'schai.ru',
  'browser.schai.ru',
  'supabase.schai.ru',
  'accounts.google.com',
  'accounts.youtube.com',
  'oauth2.googleapis.com',
  'login.yandex.ru',
  'passport.yandex.ru',
  'id.yandex.ru',
  'oauth.yandex.ru',
  'login.live.com',
  'login.microsoftonline.com',
  'appleid.apple.com',
];

/**
 * Cloudflare Turnstile / bot-check + Claude login. EasyPrivacy often
 * cancels challenges.cloudflare.com and the page spins forever.
 */
const CHALLENGE_ALLOW_SUFFIXES = [
  'cloudflare.com',
  'cloudflareinsights.com',
  'cf-assets.com',
  'claude.ai',
  'anthropic.com',
  'claude.com',
];

/**
 * Yandex eTLD+1 family. EasyList / RU AdList host rules (and $third-party
 * lines we store as bare hosts) cancel metrika / yastatic / even yandex.ru
 * itself → blank tab. Never block first-party on these; third-party Yandex
 * ads on other sites still match the host list.
 */
/**
 * Google Search / home first-party. EasyList host rules cancel www.google.com
 * / gstatic / googleapis and white the tab. Ads (doubleclick, googlesyndication)
 * stay on the host list.
 */
const GOOGLE_ALLOW_SUFFIXES = [
  'google.com',
  'google.ru',
  'google.by',
  'google.kz',
  'google.ua',
  'google.com.ua',
  'google.com.tr',
  'google.de',
  'google.fr',
  'google.co.uk',
  'google.com.br',
  'gstatic.com',
  'googleapis.com',
  'googleusercontent.com',
  'ggpht.com',
  'gvt1.com',
  'gvt2.com',
  'recaptcha.net',
];

/**
 * Payment / acquiring hosts. EasyList and RU AdList sometimes list
 * checkout pixels and bank widgets; cancelling first-party POST there
 * breaks pay (or the site then hits a GET-only URL → 405).
 */
const PAYMENT_ALLOW_SUFFIXES = [
  'digiseller.me',
  'digiseller.ru',
  'digiseller.com',
  'digiseller.market',
  'digiseller.net',
  'stripe.com',
  'stripe.network',
  'paypal.com',
  'paypalobjects.com',
  'braintreegateway.com',
  'checkout.com',
  'adyen.com',
  'cloudpayments.ru',
  'cloudpayments.com',
  'yookassa.ru',
  'yoomoney.ru',
  'tinkoff.ru',
  'tinkoffbank.ru',
  'tcsbank.ru',
  'tbank.ru',
  'sberbank.ru',
  'sber.ru',
  'sbbol.ru',
  'sberbank-online.ru',
  'nspk.ru',
  'sbp.ru',
  'mirconnect.ru',
  'mironline.ru',
  'alfabank.ru',
  'vtb.ru',
  'gazprombank.ru',
  'qiwi.com',
  'qiwi.ru',
  'robokassa.ru',
  'paykeeper.ru',
  'unitpay.ru',
  'payu.ru',
  'payu.com',
  'payselection.com',
  'best2pay.net',
  'paymo.ru',
  'moneta.ru',
  'assist.ru',
  'platron.ru',
  'payture.com',
  'walletone.com',
  'visa.com',
  'mastercard.com',
];

const YANDEX_ALLOW_SUFFIXES = [
  'yandex.ru',
  'yandex.com',
  'yandex.net',
  'yandex.by',
  'yandex.kz',
  'yandex.uz',
  'yandex.ua',
  'yandex.com.tr',
  'yandex.fr',
  'yandex.de',
  'yandex.eu',
  'ya.ru',
  'yastatic.net',
  'dzen.ru',
  'dzen.com',
];

/**
 * Yandex Metrika / counters. EasyList, EasyPrivacy and RU AdList list these
 * as trackers. Stock Chrome has no EasyList; Ya.Browser adblock does not
 * kill Metrika — counters must work on every first-party page, not only
 * schai.ru. Yandex ads (an.yandex, adfox, yandexadexchange) stay blocked.
 */
const METRIKA_COLLECT_HOSTS = [
  'mc.yandex.ru',
  'mc.yandex.com',
  'mc.yandex.md',
  'metrika.yandex.ru',
  'metrika.yandex.com',
  'mc.webvisor.org',
  'mc.webvisor.com',
  'informer.yandex.ru',
  'informer.yandex.net',
];

const SCHAI_OWNED_SUFFIXES = ['schai.ru'];

const topHostByWc = new Map();

const BUNDLED_FILE = path.join(__dirname, 'filters', 'bundled-hosts.txt');

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/\.$/, '').toLowerCase();
  } catch {
    return '';
  }
}

function suffixMatch(host, suffixes) {
  if (!host) return false;
  for (const s of suffixes) {
    if (host === s || host.endsWith('.' + s)) return true;
  }
  return false;
}

/** O(labels) lookup for the EasyList host set (tens of thousands). */
function hostInBlocklist(host, hostSet) {
  if (!host || !hostSet || !hostSet.size) return false;
  if (hostSet.has(host)) return true;
  let start = 0;
  while (true) {
    const dot = host.indexOf('.', start);
    if (dot < 0) return false;
    if (hostSet.has(host.slice(dot + 1))) return true;
    start = dot + 1;
  }
}

function isGoogleFamilyHost(host) {
  return suffixMatch(host, GOOGLE_ALLOW_SUFFIXES);
}

function isPaymentHost(host) {
  return suffixMatch(host, PAYMENT_ALLOW_SUFFIXES);
}

function sameSiteHost(a, b) {
  if (!a || !b) return false;
  if (a === b || a.endsWith('.' + b) || b.endsWith('.' + a)) return true;
  const ra = registrableDomain(a);
  const rb = registrableDomain(b);
  return !!ra && ra === rb;
}

function isSchaiOwnedHost(host) {
  return suffixMatch(host, SCHAI_OWNED_SUFFIXES);
}

function isMetrikaCollectHost(host) {
  if (!host) return false;
  return suffixMatch(host, METRIKA_COLLECT_HOSTS);
}

function isYandexFamilyHost(host) {
  if (!host) return false;
  if (suffixMatch(host, YANDEX_ALLOW_SUFFIXES)) return true;
  const parts = host.split('.');
  if (
    parts.length >= 3 &&
    parts[parts.length - 3] === 'yandex' &&
    parts[parts.length - 2] === 'com' &&
    parts[parts.length - 1] === 'tr'
  ) {
    return true;
  }
  if (parts.length >= 2 && parts[parts.length - 2] === 'yandex') return true;
  return false;
}

function rememberTopHost(details) {
  const type = String(details?.resourceType || '');
  const wcId = details?.webContentsId;
  if (type === 'mainFrame' && wcId != null) {
    const h = hostOf(details.url || '');
    if (h) topHostByWc.set(wcId, h);
  }
}

function pageHostOf(details) {
  const wcId = details?.webContentsId;
  if (wcId != null && topHostByWc.has(wcId)) return topHostByWc.get(wcId);
  return hostOf(details?.referrer || '');
}

function parseFilterText(text) {
  const hosts = new Set();
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line[0] === '!' || line[0] === '[' || line[0] === '#') continue;
    if (line.startsWith('@@')) continue;
    const m = /^\|\|([a-z0-9._-]+)(?:\^|\/|$)/i.exec(line);
    if (!m) continue;
    const host = m[1].toLowerCase().replace(/^\*\./, '');
    if (!host.includes('.') || host.length < 4 || host.length > 80) continue;
    if (/[#*\s]/.test(host)) continue;
    hosts.add(host);
  }
  return hosts;
}

function loadBundledHosts() {
  try {
    if (fs.existsSync(BUNDLED_FILE)) {
      return parseFilterText(fs.readFileSync(BUNDLED_FILE, 'utf8'));
    }
  } catch (_) {
    /* empty */
  }
  return new Set();
}

function cachePath(userDataPath) {
  return path.join(userDataPath, 'adblock-hosts.txt');
}

function metaPath(userDataPath) {
  return path.join(userDataPath, 'adblock-meta.json');
}

function loadCachedHosts(userDataPath) {
  try {
    const p = cachePath(userDataPath);
    if (fs.existsSync(p)) return parseFilterText(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    /* ignore */
  }
  return new Set();
}

function cacheAgeMs(userDataPath) {
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath(userDataPath), 'utf8'));
    const at = Number(meta.updatedAt || 0);
    return at ? Date.now() - at : Infinity;
  } catch {
    return Infinity;
  }
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const request = net.request({ method: 'GET', url });
    request.setHeader('Accept', 'text/plain,*/*');
    let data = '';
    const timer = setTimeout(() => {
      try {
        request.abort();
      } catch (_) {
        /* ignore */
      }
      reject(new Error('timeout'));
    }, 20000);
    request.on('response', (response) => {
      response.on('data', (chunk) => {
        data += chunk;
        if (data.length > 8_000_000) {
          try {
            request.abort();
          } catch (_) {
            /* ignore */
          }
        }
      });
      response.on('end', () => {
        clearTimeout(timer);
        if (response.statusCode !== 200) {
          reject(new Error('http-' + response.statusCode));
          return;
        }
        resolve(data);
      });
    });
    request.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    request.end();
  });
}

function createAdblock({
  userDataPath,
  loadEnabled,
  loadExceptions,
  persistUpdates = true,
  rewriteRequest,
} = {}) {
  const hosts = loadBundledHosts();
  const cached = userDataPath ? loadCachedHosts(userDataPath) : new Set();
  for (const h of cached) hosts.add(h);

  const state = {
    enabled: typeof loadEnabled === 'function' ? !!loadEnabled() : false,
    hosts,
    blocked: 0,
    updating: false,
    lastUpdateAt: 0,
    exceptions: null,
    exceptionsAt: 0,
    enabledAt: 0,
  };

  function exceptionHosts() {
    const now = Date.now();
    if (state.exceptions && now - state.exceptionsAt < 2000) return state.exceptions;
    let list = [];
    if (typeof loadExceptions === 'function') {
      try {
        const raw = loadExceptions();
        list = Array.isArray(raw)
          ? raw.map((h) => String(h || '').toLowerCase()).filter(Boolean)
          : [];
      } catch {
        list = [];
      }
    }
    state.exceptions = list;
    state.exceptionsAt = now;
    return list;
  }

  function isExceptionHost(host) {
    if (!host) return false;
    return suffixMatch(host, exceptionHosts());
  }

  function isEnabled() {
    if (typeof loadEnabled !== 'function') return state.enabled;
    const now = Date.now();
    if (now - state.enabledAt < 1500) return state.enabled;
    state.enabled = !!loadEnabled();
    state.enabledAt = now;
    return state.enabled;
  }

  function setEnabled(on) {
    state.enabled = !!on;
    state.enabledAt = Date.now();
    state.exceptions = null;
  }

  function shouldAllow(details) {
    const url = String(details?.url || '');
    if (!/^https?:/i.test(url)) return true;
    const host = hostOf(url);
    if (!host) return true;
    rememberTopHost(details);
    if (suffixMatch(host, ALLOW_SUFFIXES)) return true;
    if (suffixMatch(host, CHALLENGE_ALLOW_SUFFIXES)) return true;
    const type = String(details.resourceType || '');
    const page = pageHostOf(details);
    const ref = hostOf(details?.referrer || '');
    if (isExceptionHost(host) || isExceptionHost(page) || isExceptionHost(ref)) return true;
    // Ya.Browser: Metrika / counters (tag.js, watch, webvisor) on any site.
    if (isMetrikaCollectHost(host)) return true;
    // Banks / SBP / Stripe etc. — never cancel checkout widgets.
    if (isPaymentHost(host)) return true;
    // First-party POST/PUT on the page (pay form). Cancelling or the old
    // HTTPS-First loadURL path turns POST into GET → server 405.
    if (isMutatingMethod(details.method)) {
      if (type === 'mainFrame' || type === 'subFrame') return true;
      if (sameSiteHost(host, page) || sameSiteHost(host, ref)) return true;
    }
    if (isGoogleFamilyHost(host)) {
      if (type === 'mainFrame' || type === 'subFrame') return true;
      if (isGoogleFamilyHost(page) || isGoogleFamilyHost(ref)) return true;
      if (!page && !ref) return true;
    }
    if (isYandexFamilyHost(host)) {
      // Tab to yandex.ru / ya.ru / dzen must open even if lists contain the eTLD.
      if (type === 'mainFrame' || type === 'subFrame') return true;
      // Same-site / first-party on Yandex properties (search, static, metrika).
      if (isYandexFamilyHost(page) || isYandexFamilyHost(ref)) return true;
      // No initiator yet (SW / prefetch): fail-open so anti-adblock cannot white the tab.
      if (!page && !ref) return true;
      // Third-party Yandex ads on other sites stay blocked.
    }
    return !hostInBlocklist(host, state.hosts);
  }

  /** webRequest consults the shield: off → never cancel (stock Chrome). */
  function allowRequest(details) {
    return !isEnabled() || shouldAllow(details);
  }

  function attach(ses) {
    if (!ses || attached.has(ses)) return;
    attached.add(ses);
    try {
      ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        const allowed = allowRequest(details);
        if (allowed) {
          // redirectURL keeps POST body. will-navigate+loadURL would make GET.
          const rewritten = typeof rewriteRequest === 'function' ? rewriteRequest(details) : null;
          if (rewritten && rewritten.redirectURL) {
            callback({ redirectURL: rewritten.redirectURL });
            return;
          }
          callback({});
          return;
        }
        state.blocked += 1;
        callback({ cancel: true });
      });
    } catch (_) {
      attached.delete(ses);
    }
  }

  async function updateLists({ force = false } = {}) {
    if (!persistUpdates || !userDataPath) return { ok: false, skipped: true };
    if (state.updating) return { ok: false, busy: true };
    if (!force && cacheAgeMs(userDataPath) < UPDATE_EVERY_MS) {
      return { ok: true, cached: true, hosts: state.hosts.size };
    }
    state.updating = true;
    try {
      const texts = [];
      for (const url of FILTER_URLS) {
        try {
          texts.push(await fetchText(url));
        } catch (_) {
          /* keep others */
        }
      }
      if (!texts.length) return { ok: false, error: 'fetch' };
      const next = loadBundledHosts();
      const rawParts = [];
      for (const text of texts) {
        rawParts.push(text);
        for (const h of parseFilterText(text)) next.add(h);
      }
      state.hosts = next;
      try {
        fs.mkdirSync(userDataPath, { recursive: true });
        fs.writeFileSync(cachePath(userDataPath), rawParts.join('\n'), 'utf8');
        fs.writeFileSync(
          metaPath(userDataPath),
          JSON.stringify(
            { updatedAt: Date.now(), hosts: next.size, sources: FILTER_URLS },
            null,
            2
          ),
          'utf8'
        );
      } catch (_) {
        /* disk */
      }
      state.lastUpdateAt = Date.now();
      return { ok: true, hosts: next.size };
    } finally {
      state.updating = false;
    }
  }

  return {
    attach,
    setEnabled,
    isEnabled,
    updateLists,
    shouldAllow,
    allowRequest,
    parseFilterText,
    isExceptionHost,
    exceptionHosts,
    stats: () => ({ enabled: isEnabled(), hosts: state.hosts.size, blocked: state.blocked }),
  };
}

module.exports = {
  createAdblock,
  parseFilterText,
  hostInBlocklist,
  hostOf,
  suffixMatch,
  isYandexFamilyHost,
  isGoogleFamilyHost,
  isPaymentHost,
  isSchaiOwnedHost,
  isMetrikaCollectHost,
  PAYMENT_ALLOW_SUFFIXES,
  ALLOW_SUFFIXES,
  YANDEX_ALLOW_SUFFIXES,
  GOOGLE_ALLOW_SUFFIXES,
  CHALLENGE_ALLOW_SUFFIXES,
  METRIKA_COLLECT_HOSTS,
  SCHAI_OWNED_SUFFIXES,
  FILTER_URLS,
};
