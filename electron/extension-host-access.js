'use strict';

/**
 * Claude (and similar) extensions need Chrome "Site access" plus first-party
 * cookies. Electron never shows chrome://extensions → Site access, and a
 * chrome-extension:// document is third-party to claude.ai (SameSite / CHIPS),
 * so the side panel thinks the user is logged out.
 *
 * This module:
 *  - always grants claude.ai / anthropic.com host access
 *  - serves chrome.cookies / chrome.tabs / chrome.permissions over IPC
 *  - caches defaultSession cookies and attaches them to Claude-bound requests
 */

const CLAUDE_HOST_RE = /(^|\.)(claude\.ai|anthropic\.com|claude\.com|platform\.claude\.com)$/i;
const ALWAYS_ORIGINS = [
  'https://claude.ai/*',
  'https://*.claude.ai/*',
  'https://anthropic.com/*',
  'https://*.anthropic.com/*',
  'https://claude.com/*',
  'https://*.claude.com/*',
  'https://preview.claude.ai/*',
  '<all_urls>',
];
const ALWAYS_PERMISSIONS = [
  'sidePanel',
  'storage',
  'activeTab',
  'scripting',
  'debugger',
  'tabGroups',
  'tabs',
  'alarms',
  'notifications',
  'webNavigation',
  'offscreen',
  'unlimitedStorage',
  'downloads',
  'identity',
  'cookies',
];

const CHANNEL_COOKIES_GET = 'schai:ext-cookies-get';
const CHANNEL_COOKIES_GET_ALL = 'schai:ext-cookies-get-all';
const CHANNEL_TABS_QUERY = 'schai:ext-tabs-query';
const CHANNEL_TABS_GET = 'schai:ext-tabs-get';
const CHANNEL_PERM_CONTAINS = 'schai:ext-permissions-contains';
const CHANNEL_PERM_GET_ALL = 'schai:ext-permissions-get-all';
const CHANNEL_PERM_REQUEST = 'schai:ext-permissions-request';
const CHANNEL_PANEL_RELOAD = 'schai:ext-panel-reload';
const CHANNEL_FETCH_SESSION = 'schai:ext-fetch-session';
const CHANNEL_IDENTITY_WAIT = 'schai:ext-identity-wait';
const CHANNEL_OFFSCREEN_CREATE = 'schai:ext-offscreen-create';
const CHANNEL_OFFSCREEN_HAS = 'schai:ext-offscreen-has';
const CHANNEL_OFFSCREEN_CLOSE = 'schai:ext-offscreen-close';

/** @type {Map<string, string>} origin → Cookie header from defaultSession */
const cookieHeaderByOrigin = new Map();

let installed = false;
let cookieSes = null;
let tabsProvider = null;
let reloadHandler = null;
let fetchHandler = null;
let offscreenCreateHandler = null;
let offscreenHasHandler = null;
let offscreenCloseHandler = null;
let lastIdentityUrl = '';
let lastIdentityAt = 0;
let lastIdentityWaitAt = 0;
let lastIdentityResolvedWaiters = 0;
/** @type {{ resolve: (url: string) => void }[]} */
const identityWaiters = [];

function hostOf(value) {
  try {
    return new URL(String(value || '')).hostname;
  } catch {
    return '';
  }
}

function originOf(value) {
  try {
    return new URL(String(value || '')).origin;
  } catch {
    return '';
  }
}

function isClaudeFamilyHost(hostname) {
  return CLAUDE_HOST_RE.test(String(hostname || ''));
}

function isClaudeFamilyUrl(value) {
  return isClaudeFamilyHost(hostOf(value));
}

function isAlwaysGrantedOrigin(pattern) {
  const raw = String(pattern || '').trim();
  if (!raw) return false;
  if (raw === '<all_urls>' || raw === '*://*/*' || raw === '*://*') return true;
  if (ALWAYS_ORIGINS.includes(raw)) return true;
  const hostMatch = raw.match(/^https?:\/\/([^/]+)/i);
  if (!hostMatch) return false;
  const host = hostMatch[1].replace(/^\*\./, '').replace(/:\d+$/, '');
  return isClaudeFamilyHost(host);
}

function permissionsContains(details = {}) {
  const perms = [].concat(details.permissions || []);
  const origins = [].concat(details.origins || []);
  if (perms.length === 1 && perms[0] === 'nativeMessaging') return false;
  if (perms.includes('nativeMessaging') && !origins.length && perms.every((p) => p === 'nativeMessaging')) {
    return false;
  }
  if (origins.length && !origins.every(isAlwaysGrantedOrigin)) return false;
  if (perms.length && perms.some((p) => p === 'nativeMessaging')) return false;
  return true;
}

function permissionsGetAll() {
  return {
    permissions: ALWAYS_PERMISSIONS.slice(),
    origins: ALWAYS_ORIGINS.slice(),
  };
}

function matchUrlPattern(pattern, url) {
  const pat = String(pattern || '');
  const target = String(url || '');
  if (!pat) return true;
  if (pat === '<all_urls>' || pat === '*://*/*') return /^(https?|file|ftp):/i.test(target);
  if (pat === target) return true;
  if (!pat.includes('*')) return target.startsWith(pat);
  const escaped = pat
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  try {
    return new RegExp(`^${escaped}$`, 'i').test(target);
  } catch {
    return false;
  }
}

function filterChromeTabs(tabs, queryInfo = {}) {
  const q = queryInfo || {};
  return (tabs || []).filter((tab) => {
    if (q.active != null && !!tab.active !== !!q.active) return false;
    if (q.currentWindow != null && q.currentWindow && tab.windowId !== 1) return false;
    if (q.windowId != null && Number(tab.windowId) !== Number(q.windowId)) return false;
    if (q.highlighted != null && !!tab.highlighted !== !!q.highlighted) return false;
    if (q.pinned != null && !!tab.pinned !== !!q.pinned) return false;
    if (q.incognito != null && !!tab.incognito !== !!q.incognito) return false;
    if (q.status && tab.status !== q.status) return false;
    if (q.title && String(tab.title || '') !== String(q.title)) return false;
    if (q.index != null && Number(tab.index) !== Number(q.index)) return false;
    if (q.url) {
      const patterns = [].concat(q.url);
      if (!patterns.some((p) => matchUrlPattern(p, tab.url))) return false;
    }
    return true;
  });
}

function toChromeCookie(cookie) {
  const sameSite = String(cookie?.sameSite || 'unspecified');
  return {
    name: String(cookie?.name || ''),
    value: String(cookie?.value || ''),
    domain: String(cookie?.domain || ''),
    hostOnly: !!cookie?.hostOnly,
    path: String(cookie?.path || '/'),
    secure: !!cookie?.secure,
    httpOnly: !!cookie?.httpOnly,
    session: !!cookie?.session,
    expirationDate: cookie?.expirationDate,
    sameSite: sameSite === 'no_restriction' ? 'no_restriction' : sameSite,
    storeId: '0',
  };
}

function buildCookieHeader(cookies) {
  return (cookies || [])
    .filter((c) => c && c.name)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

function parseMaybeUrl(value) {
  try {
    return new URL(String(value || ''));
  } catch {
    return null;
  }
}

function isChromeExtensionOAuthCallback(url) {
  const parsed = parseMaybeUrl(url);
  if (!parsed) return false;
  return (
    parsed.protocol === 'chrome-extension:' && /\/oauth_callback\.html$/i.test(parsed.pathname)
  );
}

function isChromiumAppRedirect(url) {
  const parsed = parseMaybeUrl(url);
  if (parsed) {
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      /^[a-p]{32}\.chromiumapp\.org$/i.test(parsed.hostname)
    );
  }
  return /https?:\/\/[a-p]{32}\.chromiumapp\.org(?:[/?#]|$)/i.test(String(url || ''));
}

function isClaudeAuthorizeUrl(url) {
  const parsed = parseMaybeUrl(url);
  if (!parsed) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (!/(^|\.)claude\.ai$/i.test(parsed.hostname)) return false;
  return /\/oauth\/authorize$/i.test(parsed.pathname);
}

function isClaudeOAuthUrl(url) {
  const parsed = parseMaybeUrl(url);
  if (!parsed) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (!/(^|\.)claude\.ai$/i.test(parsed.hostname)) return false;
  return /\/oauth\//i.test(parsed.pathname);
}

function isClaudeCloudflareChallengeText(text) {
  return /проверки безопасности|человек ли вы|вы не бот|сервис безопасности|just a moment|checking your browser|verify you are human|are you a human|security verification|cf-chl|turnstile|enable javascript|one more moment|one moment|один момент/i.test(
    String(text || '')
  );
}

function suspendClaudeAuthFramePreloads(ses) {
  if (!ses) return;
  try {
    const external = require('./extension-external-messaging');
    external.unregisterExternalFramePreload(ses);
  } catch (_) {
    /* ignore */
  }
  try {
    const sidepanel = require('./extension-sidepanel');
    sidepanel.unregisterChromeFramePreload(ses);
  } catch (_) {
    /* ignore */
  }
}

function resumeClaudeAuthFramePreloads(ses) {
  if (!ses) return;
  try {
    const external = require('./extension-external-messaging');
    external.registerExternalFramePreload(ses);
  } catch (_) {
    /* ignore */
  }
  try {
    const sidepanel = require('./extension-sidepanel');
    sidepanel.registerChromeFramePreload(ses);
  } catch (_) {
    /* ignore */
  }
}

async function clearClaudeCloudflareCookies(ses) {
  if (!ses?.cookies?.get) return { cleared: 0 };
  const urls = ['https://claude.ai/', 'https://www.claude.ai/', 'https://preview.claude.ai/'];
  let cleared = 0;
  for (const url of urls) {
    let rows = [];
    try {
      rows = await ses.cookies.get({ url });
    } catch (_) {
      rows = [];
    }
    for (const row of rows || []) {
      if (!/^cf_|__cf_/i.test(String(row.name || ''))) continue;
      try {
        await ses.cookies.remove(url, row.name);
        cleared += 1;
      } catch (_) {
        /* ignore */
      }
    }
  }
  return { cleared };
}

async function waitForClaudePagePastCloudflare(wc, { timeoutMs = 90000, pollMs = 1500 } = {}) {
  if (!wc || wc.isDestroyed?.()) return { ok: false, reason: 'no_view' };
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (wc.isDestroyed?.()) return { ok: false, reason: 'destroyed' };
    let sample = '';
    try {
      sample = await wc.executeJavaScript(
        `(function(){return String(document.body&&document.body.innerText||document.title||'').slice(0,2500);})()`
      );
    } catch (_) {
      sample = '';
    }
    if (sample && !isClaudeCloudflareChallengeText(sample)) {
      return { ok: true, elapsed: Date.now() - started, sample: sample.slice(0, 200) };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { ok: false, reason: 'cloudflare_timeout', elapsed: Date.now() - started };
}

async function waitForWebContentsLoad(wc, { timeoutMs = 30000 } = {}) {
  if (!wc || wc.isDestroyed?.()) return { ok: false, reason: 'no_view' };
  if (wc.isLoadingMainFrame?.() === false) return { ok: true, already: true };
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve({ ok: false, reason: 'load_timeout' });
    }, timeoutMs);
    const done = () => {
      cleanup();
      resolve({ ok: true });
    };
    const cleanup = () => {
      clearTimeout(timer);
      try {
        wc.removeListener('did-finish-load', done);
        wc.removeListener('did-fail-load', done);
      } catch (_) {
        /* ignore */
      }
    };
    wc.once('did-finish-load', done);
    wc.once('did-fail-load', done);
  });
}

/**
 * Identity SUCCESS for Claude / chrome.identity.
 * Do not treat the first interactive /oauth/authorize load as success — its
 * redirect_uri query contains chrome-extension://…/oauth_callback.html and a
 * substring match would steal the page before Google login.
 */
function isClaudeIdentityRedirect(url, { silent = false } = {}) {
  const raw = String(url || '');
  if (isChromeExtensionOAuthCallback(raw) || isChromiumAppRedirect(raw)) return true;
  if (!isClaudeAuthorizeUrl(raw)) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.searchParams.has('code')) return true;
    return !!silent;
  } catch {
    return !!silent;
  }
}

function isIdentityRedirectUrl(url) {
  return isClaudeIdentityRedirect(url, { silent: false });
}

function resolveIdentityRedirect(url, opts) {
  if (!isClaudeIdentityRedirect(url, opts)) return false;
  lastIdentityUrl = String(url);
  lastIdentityAt = Date.now();
  const waiters = identityWaiters.splice(0, identityWaiters.length);
  lastIdentityResolvedWaiters = waiters.length;
  for (const waiter of waiters) {
    try {
      waiter.resolve(lastIdentityUrl);
    } catch (_) {
      /* ignore */
    }
  }
  return true;
}

function waitForIdentityRedirect({ timeoutMs = 90000 } = {}) {
  lastIdentityWaitAt = Date.now();
  if (lastIdentityUrl && Date.now() - lastIdentityAt < 20000) {
    const url = lastIdentityUrl;
    lastIdentityUrl = '';
    return Promise.resolve(url);
  }
  return new Promise((resolve, reject) => {
    const entry = {
      resolve: (url) => {
        clearTimeout(timer);
        resolve(url);
      },
    };
    const timer = setTimeout(() => {
      const idx = identityWaiters.indexOf(entry);
      if (idx >= 0) identityWaiters.splice(idx, 1);
      reject(new Error('identity.launchWebAuthFlow timed out'));
    }, timeoutMs);
    identityWaiters.push(entry);
  });
}

function identityDebugState() {
  return {
    pending: identityWaiters.length,
    lastIdentityAt,
    lastIdentityWaitAt,
    lastIdentityResolvedWaiters,
    hasLastIdentityUrl: !!lastIdentityUrl,
  };
}

function looksExtensionInitiator(details = {}) {
  const referrer = String(details.referrer || details.requestHeaders?.Referer || '');
  if (referrer.startsWith('chrome-extension://')) return true;
  const headers = details.requestHeaders || {};
  const origin = String(headers.Origin || headers.origin || '');
  if (origin.startsWith('chrome-extension://')) return true;
  return false;
}

function applyCachedCookies(details, headers) {
  const next = { ...(headers || {}) };
  if (!isClaudeFamilyUrl(details?.url)) return next;
  const existing = next.Cookie || next.cookie;
  if (existing) return next;
  const origin = originOf(details.url);
  const cached = cookieHeaderByOrigin.get(origin);
  if (!cached) return next;
  if (!looksExtensionInitiator(details) && details?.resourceType && details.resourceType !== 'mainFrame') {
    // Still attach for iframe / xhr / fetch onto Claude from the extension panel
    // (resourceType is often `subFrame` or `xhr` with an extension referrer).
  }
  next.Cookie = cached;
  return next;
}

async function refreshOriginCookies(ses, url) {
  if (!ses?.cookies?.get) return '';
  const target = String(url || 'https://claude.ai/');
  try {
    const cookies = await ses.cookies.get({ url: target });
    const header = buildCookieHeader(cookies);
    const origin = originOf(target) || 'https://claude.ai';
    cookieHeaderByOrigin.set(origin, header);
    return header;
  } catch (_) {
    return cookieHeaderByOrigin.get(originOf(target)) || '';
  }
}

const PERSIST_COOKIE_NAMES = /^(sessionKey|sessionKeyLC|sessionKeyV3|sessionKeyV3LC|lastActiveOrg|activitySessionId)$/i;

async function persistClaudeSessionCookies(ses) {
  if (!ses?.cookies?.get || !ses.cookies.set) return 0;
  const urls = ['https://claude.ai/', 'https://www.claude.ai/', 'https://preview.claude.ai/'];
  let wrote = 0;
  for (const url of urls) {
    let cookies = [];
    try {
      cookies = await ses.cookies.get({ url });
    } catch (_) {
      continue;
    }
    for (const cookie of cookies || []) {
      if (!cookie || !PERSIST_COOKIE_NAMES.test(String(cookie.name || ''))) continue;
      if (cookie.expirationDate && cookie.expirationDate > Date.now() / 1000 + 86400) continue;
      try {
        const payload = {
          url,
          name: cookie.name,
          value: cookie.value,
          path: cookie.path || '/',
          secure: cookie.secure !== false,
          httpOnly: !!cookie.httpOnly,
          expirationDate: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
        };
        if (cookie.domain) payload.domain = cookie.domain;
        const sameSite = String(cookie.sameSite || '');
        if (sameSite && sameSite !== 'unspecified') payload.sameSite = sameSite;
        await ses.cookies.set(payload);
        wrote += 1;
      } catch (_) {
        /* ignore */
      }
    }
  }
  return wrote;
}

let cookieListenerInstalled = false;
let cookieRefreshBusy = false;
let cookiePersistQuiet = false;
let cookieRefreshTimer = null;

async function refreshClaudeCookieCache(ses, { persist = false } = {}) {
  if (!ses || cookieRefreshBusy) return;
  cookieRefreshBusy = true;
  try {
    await Promise.all([
      refreshOriginCookies(ses, 'https://claude.ai/'),
      refreshOriginCookies(ses, 'https://www.claude.ai/'),
      refreshOriginCookies(ses, 'https://anthropic.com/'),
      refreshOriginCookies(ses, 'https://api.anthropic.com/'),
      refreshOriginCookies(ses, 'https://preview.claude.ai/'),
    ]);
    if (persist) {
      cookiePersistQuiet = true;
      try {
        await persistClaudeSessionCookies(ses);
      } finally {
        cookiePersistQuiet = false;
      }
    }
  } finally {
    cookieRefreshBusy = false;
  }
}

function watchClaudeCookies(ses) {
  if (!ses || cookieListenerInstalled) return;
  cookieListenerInstalled = true;
  try {
    ses.cookies.on('changed', () => {
      if (cookiePersistQuiet) return;
      clearTimeout(cookieRefreshTimer);
      cookieRefreshTimer = setTimeout(() => {
        void refreshClaudeCookieCache(ses, { persist: false });
      }, 400);
    });
  } catch (_) {
    cookieListenerInstalled = false;
  }
}

async function cookiesGetAll(ses, details = {}) {
  if (!ses?.cookies?.get) return [];
  const query = {};
  if (details.url) query.url = String(details.url);
  if (details.name) query.name = String(details.name);
  if (details.domain) query.domain = String(details.domain);
  if (details.path) query.path = String(details.path);
  if (details.secure != null) query.secure = !!details.secure;
  if (!query.url && !query.domain && !query.name) {
    query.url = 'https://claude.ai/';
  }
  try {
    const list = await ses.cookies.get(query);
    if ((!list || !list.length) && query.domain && !query.url) {
      const fallback = await ses.cookies.get({ url: `https://${String(query.domain).replace(/^\./, '')}/` });
      return (fallback || []).map(toChromeCookie);
    }
    return (list || []).map(toChromeCookie);
  } catch (_) {
    return [];
  }
}

async function cookiesGet(ses, details = {}) {
  const all = await cookiesGetAll(ses, details);
  if (details.name) return all.find((c) => c.name === details.name) || null;
  return all[0] || null;
}

function attachSwIpc(worker, handlers) {
  if (!worker?.ipc) return;
  for (const [channel, handler] of Object.entries(handlers)) {
    try {
      worker.ipc.removeHandler?.(channel);
      worker.ipc.handle(channel, handler);
    } catch (_) {
      /* ignore */
    }
  }
}

function installExtensionHostAccess(
  ses,
  { getTabs, getTabById, onReloadPanel, onFetchSession, onStatus, rebind, onOffscreenCreate, onOffscreenHas, onOffscreenClose } = {}
) {
  cookieSes = ses || cookieSes;
  tabsProvider = typeof getTabs === 'function' ? getTabs : tabsProvider;
  reloadHandler = typeof onReloadPanel === 'function' ? onReloadPanel : reloadHandler;
  fetchHandler = typeof onFetchSession === 'function' ? onFetchSession : fetchHandler;
  offscreenCreateHandler = typeof onOffscreenCreate === 'function' ? onOffscreenCreate : offscreenCreateHandler;
  offscreenHasHandler = typeof onOffscreenHas === 'function' ? onOffscreenHas : offscreenHasHandler;
  offscreenCloseHandler = typeof onOffscreenClose === 'function' ? onOffscreenClose : offscreenCloseHandler;

  if (ses) {
    watchClaudeCookies(ses);
    void refreshClaudeCookieCache(ses, { persist: true });
  }

  if (installed && !rebind) return;
  installed = true;

  let ipcMain;
  try {
    ({ ipcMain } = require('electron'));
  } catch {
    return;
  }

  const handleCookiesGet = async (_e, details) => cookiesGet(cookieSes, details || {});
  const handleCookiesGetAll = async (_e, details) => cookiesGetAll(cookieSes, details || {});
  const handleTabsQuery = async (_e, queryInfo) => {
    const list = typeof tabsProvider === 'function' ? tabsProvider() : [];
    return filterChromeTabs(list, queryInfo || {});
  };
  const handleTabsGet = async (_e, tabId) => {
    const id = Number(tabId);
    if (typeof getTabById === 'function') {
      const found = getTabById(id);
      if (found) return found;
    }
    const list = typeof tabsProvider === 'function' ? tabsProvider() : [];
    return list.find((t) => Number(t.id) === id) || null;
  };
  const handlePermContains = async (_e, details) => permissionsContains(details || {});
  const handlePermGetAll = async () => permissionsGetAll();
  const handlePermRequest = async (_e, details) => {
    const ok = permissionsContains(details || {}) || !!(details?.origins || []).every(isAlwaysGrantedOrigin);
    return ok || !details?.origins?.length;
  };
  const handleReload = async () => {
    if (typeof reloadHandler === 'function') return reloadHandler();
    return { ok: false, reason: 'no_handler' };
  };
  const handleFetch = async (_e, details) => {
    if (typeof fetchHandler === 'function') return fetchHandler(details || {});
    return null;
  };
  const handleIdentityWait = async (_e, details) => waitForIdentityRedirect(details || {});
  const handleOffscreenCreate = async (_e, details) => {
    if (typeof offscreenCreateHandler === 'function') return offscreenCreateHandler(details || {});
    return { ok: false };
  };
  const handleOffscreenHas = async () =>
    typeof offscreenHasHandler === 'function' ? !!(await offscreenHasHandler()) : false;
  const handleOffscreenClose = async () => {
    if (typeof offscreenCloseHandler === 'function') return offscreenCloseHandler();
    return { ok: true };
  };

  const handlers = {
    [CHANNEL_COOKIES_GET]: handleCookiesGet,
    [CHANNEL_COOKIES_GET_ALL]: handleCookiesGetAll,
    [CHANNEL_TABS_QUERY]: handleTabsQuery,
    [CHANNEL_TABS_GET]: handleTabsGet,
    [CHANNEL_PERM_CONTAINS]: handlePermContains,
    [CHANNEL_PERM_GET_ALL]: handlePermGetAll,
    [CHANNEL_PERM_REQUEST]: handlePermRequest,
    [CHANNEL_PANEL_RELOAD]: handleReload,
    [CHANNEL_FETCH_SESSION]: handleFetch,
    [CHANNEL_IDENTITY_WAIT]: handleIdentityWait,
    [CHANNEL_OFFSCREEN_CREATE]: handleOffscreenCreate,
    [CHANNEL_OFFSCREEN_HAS]: handleOffscreenHas,
    [CHANNEL_OFFSCREEN_CLOSE]: handleOffscreenClose,
  };

  for (const [channel, handler] of Object.entries(handlers)) {
    try {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    } catch (_) {
      /* ignore */
    }
  }

  if (ses?.serviceWorkers?.on) {
    try {
      ses.serviceWorkers.on('running-status-changed', (details) => {
        if (details?.runningStatus !== 'running') return;
        try {
          const worker = ses.serviceWorkers.getWorkerFromVersionID(details.versionId);
          attachSwIpc(worker, handlers);
        } catch (_) {
          /* ignore */
        }
      });
    } catch (_) {
      /* ignore */
    }
    try {
      const running = ses.serviceWorkers.getAllRunning?.() || {};
      for (const versionId of Object.keys(running)) {
        try {
          attachSwIpc(ses.serviceWorkers.getWorkerFromVersionID(Number(versionId)), handlers);
        } catch (_) {
          /* ignore */
        }
      }
    } catch (_) {
      /* ignore */
    }
  }

  onStatus?.('Claude: доступ к claude.ai и cookies вкладки');
}

module.exports = {
  CLAUDE_HOST_RE,
  ALWAYS_ORIGINS,
  CHANNEL_COOKIES_GET,
  CHANNEL_COOKIES_GET_ALL,
  CHANNEL_TABS_QUERY,
  CHANNEL_TABS_GET,
  CHANNEL_PERM_CONTAINS,
  CHANNEL_PERM_GET_ALL,
  CHANNEL_PERM_REQUEST,
  CHANNEL_PANEL_RELOAD,
  CHANNEL_FETCH_SESSION,
  CHANNEL_IDENTITY_WAIT,
  isIdentityRedirectUrl,
  isClaudeIdentityRedirect,
  isChromeExtensionOAuthCallback,
  isClaudeAuthorizeUrl,
  isClaudeOAuthUrl,
  isClaudeCloudflareChallengeText,
  clearClaudeCloudflareCookies,
  suspendClaudeAuthFramePreloads,
  resumeClaudeAuthFramePreloads,
  waitForClaudePagePastCloudflare,
  waitForWebContentsLoad,
  resolveIdentityRedirect,
  waitForIdentityRedirect,
  identityDebugState,
  isClaudeFamilyHost,
  isClaudeFamilyUrl,
  isAlwaysGrantedOrigin,
  permissionsContains,
  permissionsGetAll,
  matchUrlPattern,
  filterChromeTabs,
  toChromeCookie,
  buildCookieHeader,
  applyCachedCookies,
  refreshClaudeCookieCache,
  persistClaudeSessionCookies,
  cookiesGetAll,
  cookiesGet,
  installExtensionHostAccess,
  cookieHeaderByOrigin,
};
