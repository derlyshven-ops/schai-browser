'use strict';

const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  nativeImage,
  shell,
  dialog,
  Menu,
  Tray,
  Notification,
  net,
  clipboard,
  screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { handleUserMessage } = require('./agent/orchestrator');
const { loadConfig, saveConfig } = require('./agent/config');
const { PLUGINS, pluginSettings } = require('./agent/agent-plugins');
const { deleteTeamBoard } = require('./agent/team-review');
const { pickWorkspace } = require('./agent/permissions');
const { loadTokens, saveTokens, clearTokens } = require('./agent/auth');
const {
  startDesktopNotificationPoll,
  stopDesktopNotificationPoll,
} = require('./desktop-notify-poll');
const {
  syncSessionFromBrowser,
  loginWithSitePassword,
  getUsageSnapshot,
  migrateStaleProfileAvatar,
  userIdFromJwt,
  logoutDesktop,
  ensureFreshTokens,
  cursorEngineAvailable,
  delegatAvailable,
} = require('./agent/schai-session');
const { CHAT_MODELS, getModel } = require('./agent/models');
const delegat = require('./agent/delegat');
const { readAuditTail } = require('./agent/audit');
const {
  listHostsPublic,
  upsertHost,
  removeHost,
} = require('./agent/ssh-store');
const { registerIdeIpc, CHANNELS: IDE_CHANNELS } = require('./agent/ide-ipc');
const bgJobs = require('./agent/bg-jobs');
const {
  browserSelection,
  setAgentVisionLive,
  isAgentVisionLive,
  setAgentAttached,
  isAgentAttached,
  stopPageAgentWork,
  invalidatePageAgentRefs,
} = require('./browser/page-agent');
const pageControl = require('./browser/page-control');
const pageDrive = require('./browser/page-drive');
const {
  formatPageContextBlock,
  questionUsesPage,
  matchingPageHeading,
  wantsExternalSearch,
} = require('./browser/page-read-intent');
const { isAgentPanelOrigin } = require('./agent-panel-origin');
const { CHANNELS: DIRECTOR_CHANNELS, PAGE_URL: DIRECTOR_PAGE, findDirectorTab, isDirectorRoute, directorLaunchTarget, trustedDirectorSender } = require('./director/contract');
const { createDirectorService } = require('./director/service');
const directorChannelSet = new Set(Object.values(DIRECTOR_CHANNELS));
const {registerPortrait} = require('./director/portrait-window');
let portraitStudio;
let directorService = null;
const browserData = require('./browser-data');
const sessionTabs = require('./session-tabs');
const spellRu = require('./spell-ru');
const passwordVault = require('./password-vault');
const { fillLoginFieldsScript } = require('./page-fill');
const { explainPasswordOfferSkip } = require('./password-form');
const browserImport = require('./browser-import');
const { checkUrl, localHeuristics } = require('./safe-browsing');
const { createAdblock, isPaymentHost, hostOf: hostOfRequest } = require('./adblock');
const { fetchSearchSuggest } = require('./search-suggest');
const {
  translateUrlForPage,
  translateSelectedUrl,
  isTranslateHost,
  langName,
  isRussian,
  detectPageLanguage,
  hintFromUrl,
  isNeverTranslateHost,
  translateSiteKey,
  listHasTranslateDismiss,
  addTranslateDismiss,
  collectPageLangSignalsSource,
} = require('./page-lang');
const {
  shouldUpgradeToHttps,
  toHttps,
  isHttpsNavFailure,
  httpsFirstRedirectUrl,
} = require('./https-first');
const {
  isOfflineNetFailure,
  isHttp405Status,
  looksLikeCheckoutUrl,
} = require('./net-fail');
const externalProtocol = require('./external-protocol');
const {
  isChromeWebStoreUrl,
  parseExtensionIdFromUrl,
  chromeStoreInjectionSource,
  buildCrxDownloadUrl,
  crxDownloadRequest,
  withTimeout,
  CWS_INSTALL_TIMEOUT_MS,
} = require('./chrome-webstore');
const {
  hardenSession,
  attachCertificateErrorHandler,
  allowedInsecureOrigins,
  originOf,
} = require('./session-security');
const { deepFindInPage, clearDeepFind } = require('./browser/page-find');
const { createNotificationPermissions } = require('./notification-permissions');
const { createSitePermissions } = require('./site-permissions');
const browserVpn = require('./browser-vpn');
const { applyChromiumSecurityFlags } = require('./chromium-security');
const { loadGcmSender } = require('./gcm-sender');
const { installRussianTrustedCa } = require('./trusted-certificates');
const {
  isIncognitoShortcut,
  isDevToolsShortcut,
  usesNativePageFind,
  isFindShortcut,
  isFindNextShortcut,
  isFindPrevShortcut,
  isNewTabShortcut,
  isCloseTabShortcut,
  isReopenTabShortcut,
  isMessagesShortcut,
  isEscapeKey,
} = require('./browser-shortcuts');
const {
  REDIRECT_CHAIN_WINDOW_MS,
  shouldOpenClickNavigationInNewTab,
  shouldHijackRedirectToNewTab,
  shouldAdoptWindowOpenGuest,
  isLikelyAuthUrl,
  isSilentOAuthUrl,
  isYandexAccountSyncUrl,
  isSchaiCabinetAuthUrl,
  isGoogleAccountUrl,
  resolveWindowOpenPolicy,
} = require('./navigation-policy');
const conversations = require('./agent/conversations');
const projects = require('./agent/projects');
const { createAgentTabs } = require('./browser/agent-tabs');
const agentMemory = require('./agent/agent-memory');
const extensionsManager = require('./extensions-manager');
const extensionToolbar = require('./extension-toolbar');
const extensionSidePanel = require('./extension-sidepanel');
const extensionHostAccess = require('./extension-host-access');
const extensionExternalMessaging = require('./extension-external-messaging');
const {
  repairLegacyGoogleCookies,
  isGoogleAccountsUrl,
} = require('./google-cookie-repair');
const {
  applySessionBranding,
  buildUserAgent,
  buildChromeUserAgent,
  buildHonestElectronUserAgent,
  isAnthropicCloudflareUrl,
  applyChromeNetworkIdentity,
  isChromeCompatNetworkUrl,
  versionInfo,
} = require('./branding');

try {
  app.userAgentFallback = buildUserAgent();
} catch (_) {
  /* app not ready enough — session branding still applies */
}
const maskChromeInject = require('./mask-chrome-inject');
const {
  normalizeMaskConfig,
  generateSeed,
  buildProxyRules,
  buildRuntimeProfile,
  activeModules,
  urlNeedsAutoMask,
  pageLooksBlocked,
} = require('./mask-profile');
const {
  geoPreset,
  applyGeoToFingerprint,
  lookupExitGeo,
} = require('./mask-geo');
const updater = require('./updater');

// Site Isolation must be enabled before app is ready
applyChromiumSecurityFlags(app);

/** Browser chrome UI — no extensions (prevents extension XSS into Schai shell). */
function shellSession() {
  return session.fromPartition('persist:schai-shell');
}

/** Web pages + extensions (keeps existing defaultSession cookies). */
function webSession() {
  return session.defaultSession;
}

async function maybeRepairGoogleCookiesForUrl(url) {
  if (!isGoogleAccountsUrl(url)) return;
  try {
    await repairLegacyGoogleCookies(webSession());
  } catch (_) {
    /* ignore */
  }
}

/** In-memory session: no cookies, cache or site storage survive app exit. */
function incognitoSession() {
  return session.fromPartition('schai-incognito');
}

/**
 * Persistent Mask browser profile.
 * All Mask tabs share it so auth cookies survive new tabs and app restarts.
 */
function maskSession(partitionId) {
  return session.fromPartition(`persist:schai-mask-${partitionId}`);
}

const DEFAULT_MASK_PARTITION_ID = 'default';
const maskProxyAuthByPartition = new Map();
const maskSessionSignatures = new Map();
/** Last resolved exit geo per Mask partition (for TZ/lang after proxy apply). */
const maskExitGeoByPartition = new Map();
/** Set from app.whenReady once download safety hooks exist. */
let registerSafeDownloadHandler = null;

function encodeMaskProfileArg(profile) {
  return `--schai-mask=${Buffer.from(JSON.stringify(profile), 'utf8').toString('base64')}`;
}

async function flushMaskProxy(ses) {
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
}

async function alignMaskRuntimeGeo(ses, cfg, runtime, partitionId, { forceLookup = false } = {}) {
  if (!runtime?.fingerprint || !cfg.proxy?.enabled || !cfg.proxy?.host) return runtime;
  let geo = null;
  if (cfg.proxy.country && cfg.proxy.country !== 'auto') {
    geo = geoPreset(cfg.proxy.country);
  } else {
    geo = maskExitGeoByPartition.get(partitionId) || null;
    if (forceLookup || !geo) {
      geo = await lookupExitGeo(ses);
      if (geo) maskExitGeoByPartition.set(partitionId, geo);
    }
  }
  if (geo) {
    applyGeoToFingerprint(runtime.fingerprint, geo);
  } else {
    applyGeoToFingerprint(runtime.fingerprint, { deny: true });
  }
  return runtime;
}

async function configureMaskSession(ses, maskConfig, partitionId) {
  const cfg = normalizeMaskConfig(maskConfig);
  const signature = JSON.stringify(cfg);
  let runtime = buildRuntimeProfile(cfg, {
    tabId: partitionId,
    chromeVersion: process.versions.chrome || '',
  });

  const alreadyConfigured = maskSessionSignatures.get(partitionId) === signature;
  if (alreadyConfigured) {
    await alignMaskRuntimeGeo(ses, cfg, runtime, partitionId, { forceLookup: false });
    const acceptLanguage = (runtime.fingerprint?.languages || ['ru-RU', 'ru', 'en-US', 'en']).join(
      ','
    );
    const ua = cfg.customUserAgent || (cfg.chromeEmulation ? buildChromeUserAgent() : null);
    try {
      if (ua) ses.setUserAgent(ua, acceptLanguage);
    } catch (_) {
      /* ignore */
    }
    if (cfg.chromeEmulation) {
      void maskChromeInject.installOnSession(ses, userData(), {
        ...runtime,
        customUserAgent: ua || '',
      }).catch(() => {});
    }
    return runtime;
  }

  try {
    installRussianTrustedCa(ses, {
      onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
    });
  } catch (err) {
    pushChatEvent({
      type: 'status',
      content: `Маска: CA пропущен (${err.message || err})`,
    });
  }
  try {
    hardenSession(ses, {
      onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
      // Mask should look like Chrome for permission probes (antibot checks).
      chromeLikePermissions: true,
      notificationPermissions,
      sitePermissions,
      onNotificationGranted,
    });
  } catch (_) {
    /* ignore */
  }
  if (typeof registerSafeDownloadHandler === 'function') {
    try {
      registerSafeDownloadHandler(ses);
    } catch (_) {
      /* ignore */
    }
  }
  try {
    adblockCtl?.attach(ses);
  } catch (_) {
    /* ignore */
  }
  try {
    attachCheckoutGuard(ses);
  } catch (_) {
    /* ignore */
  }

  const proxy = buildProxyRules(cfg.proxy);
  if (proxy) {
    await ses.setProxy(proxy);
    await flushMaskProxy(ses);
    // Let Chromium apply the proxy before exit-IP lookup / first page.
    await new Promise((r) => setTimeout(r, 200));
    if (cfg.proxy.username || cfg.proxy.password) {
      maskProxyAuthByPartition.set(partitionId, {
        username: cfg.proxy.username || '',
        password: cfg.proxy.password || '',
      });
    } else {
      maskProxyAuthByPartition.delete(partitionId);
    }
    maskExitGeoByPartition.delete(partitionId);
    await alignMaskRuntimeGeo(ses, cfg, runtime, partitionId, { forceLookup: true });
  } else {
    await ses.setProxy({ mode: 'direct' });
    await flushMaskProxy(ses);
    maskProxyAuthByPartition.delete(partitionId);
    maskExitGeoByPartition.delete(partitionId);
  }

  const ua =
    cfg.customUserAgent ||
    (cfg.chromeEmulation ? buildChromeUserAgent() : null);
  const acceptLanguage = (runtime.fingerprint?.languages || ['ru-RU', 'ru', 'en-US', 'en']).join(',');
  if (ua) {
    try {
      ses.setUserAgent(ua, acceptLanguage);
    } catch (_) {
      try {
        ses.setUserAgent(ua);
      } catch (_) {
        /* ignore */
      }
    }
    try {
      ses.webRequest.onBeforeSendHeaders((details, callback) => {
        if (cfg.chromeEmulation && !cfg.customUserAgent) {
          callback({
            requestHeaders: applyChromeNetworkIdentity(details.requestHeaders, {
              userAgent: ua,
              acceptLanguage,
            }),
          });
          return;
        }
        const headers = { ...details.requestHeaders };
        headers['User-Agent'] = ua;
        if (acceptLanguage) headers['Accept-Language'] = acceptLanguage;
        callback({ requestHeaders: headers });
      });
    } catch (_) {
      /* ignore */
    }
  } else {
    applySessionBranding(ses);
  }
  installIdentityRedirectHook(ses);

  if (cfg.chromeEmulation) {
    try {
      const installed = await maskChromeInject.installOnSession(ses, userData(), {
        ...runtime,
        customUserAgent: ua || runtime.customUserAgent || '',
      });
      if (!installed.ok) {
        pushChatEvent({
          type: 'status',
          content: `Маска: Chrome identity (document-start) — ${installed.error || 'не загрузилась'}`,
        });
      }
    } catch (err) {
      pushChatEvent({
        type: 'status',
        content: `Маска: Chrome identity — ${err.message || err}`,
      });
    }
  }

  maskSessionSignatures.set(partitionId, signature);
  return runtime;
}

function maskCreateOptions(tab) {
  if (!tab?.isMask) return { isIncognito: !!tab?.isIncognito };
  return {
    isMask: true,
    maskPartitionId: tab.maskPartitionId,
  };
}

const LOGIN_URL = 'https://schai.ru/login';
const HOME_APP_URL = 'https://schai.ru/';
// Test-only override (e.g. https://dev.schai.ru/ staging) — honoured only for *.schai.ru origins.
const AGENT_PANEL_URL = (() => {
  const override = String(process.env.SCHAI_AGENT_PANEL_URL || '').trim();
  if (override.startsWith('https://') && isAgentPanelOrigin(override)) return override;
  return 'https://schai.ru/persona-gpt';
})();
const PROFILE_URL = 'https://schai.ru/profile';
const MESSAGES_URL = 'https://schai.ru/messages';
/** Empty start page for + / Incognito / Mask — never force schai.ru. */
const EMPTY_TAB_URL = 'about:blank';
const WINDOW_TITLE = 'Schai';
/** Unread count for chrome Messages badge (from tab title). */
let messagesUnread = 0;
/** Tab to restore when toggling Messages closed. */
let beforeMessagesTabId = null;
const CHROME_HEIGHT_BASE = 96;
const BOOKMARKS_BAR_HEIGHT = 36;
/** Chrome grows with update banner / password bars. HTML z-index cannot cover
 *  WebContentsView — layout() must start the page below the measured chrome.
 *  Cap is high enough for a wrapping banner, still bounded so a bad measurement
 *  cannot eat the whole window. */
const CHROME_HEIGHT_MIN = 80;
const CHROME_HEIGHT_MAX = 480;
const FIND_BAR_RESERVE = 52;
/** Immediate page inset so a prompt bar is never under WebContentsView. */
const PROMPT_BAR_RESERVE = 64;
let heightBeforePrompt = 0;
const AGENT_WIDTH_DEFAULT = 400;
const PANEL_WIDTH_DEFAULT = 420;
let agentWidth = AGENT_WIDTH_DEFAULT;
let panelWidth = PANEL_WIDTH_DEFAULT;
const DEVTOOLS_SPLITTER_HEIGHT = 8;
const DEVTOOLS_MIN_HEIGHT = 180;

/** Address-bar search engines (do not replace homepage / NTP). */
const SEARCH_ENGINES = {
  schai: null,
  google: 'https://www.google.com/search?q=%s',
  yandex: 'https://yandex.ru/search/?text=%s',
};

// Windows taskbar grouping + pinned icon association
try {
  app.setName(WINDOW_TITLE);
  app.setAppUserModelId('ru.schai.desktop');
} catch (_) {
  /* ignore */
}

/** Pending file/URL targets until the main window is ready. */
let pendingOpenTargets = [];
let sessionTabsReady = false;

function isLaunchTargetArg(arg) {
  const a = String(arg || '').trim();
  if (!a || a === '.' || a.startsWith('-')) return false;
  if (/electron(\.cmd|\.exe)?$/i.test(a)) return false;
  if (/Schai(\.exe)?$/i.test(a)) return false;
  if (/app\.asar$/i.test(a)) return false;
  if (/^https?:\/\//i.test(a) || /^file:/i.test(a) || /^schai:/i.test(a)) return true;
  if (/^[a-zA-Z]:[\\/]/.test(a) || a.startsWith('\\\\')) return true;
  return false;
}

function launchArgToUrl(arg) {
  const a = String(arg || '').trim();
  if (!a) return '';
  if (/^(https?|file|schai):/i.test(a)) return a;
  try {
    const resolved = path.resolve(a);
    if (fs.existsSync(resolved)) return pathToFileURL(resolved).href;
  } catch (_) {
    /* ignore */
  }
  return '';
}

function collectLaunchTargets(argv = process.argv) {
  const out = [];
  for (const arg of argv.slice(1)) {
    if (!isLaunchTargetArg(arg)) continue;
    const url = launchArgToUrl(arg);
    if (url) out.push(url);
  }
  return out;
}

// Only the trusted, regular Schai tab can request a local render.
let directorOpening = null;
let activationOrder = 0;
async function openDirectorTab() {
  if (directorOpening) return directorOpening;
  directorOpening = (async () => {
    const existing = findDirectorTab(tabs.values());
    if (existing) {
      switchTab(existing.id);
      return existing.id;
    }
    if (urlNeedsAutoMask(DIRECTOR_PAGE, loadConfig(userData()).mask)) {
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'question', buttons: ['Отмена', 'Открыть обычную вкладку'],
        defaultId: 0, cancelId: 0, noLink: true,
        message: 'Открыть «Blender» без «Маски»?',
        detail: 'Для schai.ru включена «Авто-Маска». Рендер доступен только в обычной вкладке с вашим основным профилем. Настройки других вкладок сохранятся.',
      });
      if (choice.response !== 1) return null;
    }
    return createTab(DIRECTOR_PAGE, { activate: true, skipAutoMask: true });
  })();
  try { return await directorOpening; } finally { directorOpening = null; }
}

function queueOrOpenTargets(targets) {
  const list = (Array.isArray(targets) ? targets : [targets])
    .map((t) => String(t || '').trim())
    .filter(Boolean);
  if (!list.length) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingOpenTargets.push(...list);
    return;
  }
  for (const url of list) {
    const target = directorLaunchTarget(url);
    if (target === DIRECTOR_PAGE) {
      if (!sessionTabsReady) {
        if (!pendingOpenTargets.includes(DIRECTOR_PAGE)) pendingOpenTargets.push(DIRECTOR_PAGE);
        continue;
      }
      void openDirectorTab().catch(() => pushChatEvent({ type: 'status', content: 'Не удалось открыть «Blender».' }));
    } else void createTab(target, { activate: true });
  }
  try {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } catch (_) {
    /* ignore */
  }
}

function displayUnderCursor() {
  try {
    const pt = screen.getCursorScreenPoint();
    return screen.getDisplayNearestPoint(pt) || screen.getPrimaryDisplay();
  } catch (_) {
    return screen.getPrimaryDisplay();
  }
}

function windowOnDisplay(bounds, area) {
  return (
    bounds.x + bounds.width > area.x + 80 &&
    bounds.x < area.x + area.width - 80 &&
    bounds.y + bounds.height > area.y + 80 &&
    bounds.y < area.y + area.height - 80
  );
}

function clampMainWindowOnScreen(opts = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const matching = screen.getDisplayMatching(mainWindow.getBounds()) || screen.getPrimaryDisplay();
    const display = opts.preferCursor ? displayUnderCursor() : matching;
    const area = display.workArea;
    const bounds = mainWindow.getBounds();
    if (opts.preferCursor && !windowOnDisplay(bounds, area)) {
      const width = Math.min(Math.max(bounds.width, 900), Math.max(640, area.width - 48));
      const height = Math.min(Math.max(bounds.height, 640), Math.max(480, area.height - 48));
      mainWindow.setBounds({
        x: Math.round(area.x + 24),
        y: Math.round(area.y + 24),
        width: Math.round(width),
        height: Math.round(height),
      });
      return;
    }
    let x = bounds.x;
    let y = bounds.y;
    if (y < area.y) y = area.y;
    if (x + 80 < area.x) x = area.x;
    if (x > area.x + area.width - 80) x = area.x + Math.max(0, area.width - bounds.width);
    if (y > area.y + area.height - 80) y = area.y + Math.max(0, area.height - bounds.height);
    if (x !== bounds.x || y !== bounds.y) mainWindow.setPosition(Math.round(x), Math.round(y));
  } catch (_) {
    /* ignore */
  }
}

// e2e runs (SCHAI_E2E=1) must not cover the owner's screen or steal focus:
// the window is shown inactive and fully transparent, clicks pass through it,
// and later show/focus calls become no-ops. Pages still render (opacity, not
// hide), so page_* tools and CDP work as usual.
const E2E_HIDDEN_WINDOW = process.env.SCHAI_E2E === '1';
// A transparent window counts as occluded: site tabs went "hidden" with ~900 ms
// timers (14.10), unlike a real visible window. Keep every page foreground-like.
if (E2E_HIDDEN_WINDOW) {
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.on('web-contents-created', (_e, wc) => {
    try {
      wc.setBackgroundThrottling(false);
    } catch (_) {
      /* ignore */
    }
  });
}

function hideWindowForE2E(win) {
  if (!E2E_HIDDEN_WINDOW || !win) return;
  try {
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.setSkipTaskbar(true);
  } catch (_) {
    /* ignore */
  }
  win.show = () => {
    try {
      if (!win.isDestroyed() && !win.isVisible()) win.showInactive();
    } catch (_) {
      /* ignore */
    }
  };
  win.focus = () => {};
  win.moveTop = () => {};
}

function revealMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (E2E_HIDDEN_WINDOW) {
    mainWindow.show();
    return;
  }
  try {
    if (mainWindow.isMinimized()) mainWindow.restore();
    clampMainWindowOnScreen({ preferCursor: true });
    mainWindow.show();
    mainWindow.moveTop();
    mainWindow.focus();
    try {
      app.focus({ steal: true });
    } catch (_) {
      /* ignore */
    }
  } catch (_) {
    /* ignore */
  }
}

function ensureAppTray() {
  if (appTray) return;
  const icon = loadAppIcon();
  if (!icon) return;
  try {
    appTray = new Tray(icon.resize({ width: 16, height: 16 }));
  } catch (_) {
    try {
      appTray = new Tray(icon);
    } catch (_) {
      return;
    }
  }
  appTray.setToolTip(WINDOW_TITLE);
  appTray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Открыть Schai', click: () => revealMainWindow() },
      { type: 'separator' },
      {
        label: 'Выход',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ])
  );
  appTray.on('click', () => revealMainWindow());
}

function hideMainWindowToBackground() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    hideSuggestOverlay();
    hideAutofillOverlay();
  } catch (_) {
    /* ignore */
  }
  try {
    mainWindow.hide();
  } catch (_) {
    /* ignore */
  }
  // Windows has no Dock — keep a tray so the process is reachable.
  if (process.platform === 'win32') ensureAppTray();
}

function findTabForNotification(url, tabId) {
  if (tabId && tabs.has(tabId)) return tabs.get(tabId);
  const origin = originOf(url);
  if (origin) {
    for (const tab of tabs.values()) {
      const candidate = tab.url || '';
      if (candidate === url || (origin && candidate.startsWith(origin))) return tab;
    }
  }
  return activeTab();
}

function attachNativeNotificationClick(n, { tabId, url } = {}) {
  if (!n || typeof n.on !== 'function') return n;
  n.on('click', () => {
    revealMainWindow();
    const tab = findTabForNotification(url, tabId);
    if (tab && tabs.has(tab.id)) switchTab(tab.id);
    else if (url) void createTab(url, { activate: true });
  });
  return n;
}

const grantedNotifyToastAt = new Map();

let lastPageNotifyKey = '';
let lastPageNotifyAt = 0;

function ingestPageNotification(payload = {}, senderUrl = '', opts = {}) {
  let title = String(payload.title || '').trim().slice(0, 180);
  const body = String(payload.body || payload.message || '').trim().slice(0, 400);
  if (!title && !body) return { ok: false, skipped: 'empty' };
  // Аудит 18.10.2026: с веб-страницы адрес берём ТОЛЬКО у отправителя (payload.url подставлял сам
  // сайт), сторонним сайтам нужен явный «Разрешить», заголовок помечаем сайтом, а тост внутри окна
  // браузера — только для schai.ru: иначе любой сайт рисовал «новое сообщение в Schai».
  const fromPage = opts.fromPage === true;
  const url = fromPage ? String(senderUrl || '') : String(payload.url || senderUrl || '');
  const host = (() => {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch (_) {
      return '';
    }
  })();
  const firstParty = host === 'schai.ru' || host.endsWith('.schai.ru');
  if (fromPage && !firstParty) {
    if (!host || notificationPermissions?.get?.(url) !== 'granted') {
      return { ok: false, skipped: 'not-granted' };
    }
    title = `${host} · ${title || 'Уведомление'}`.slice(0, 200);
  }
  if (url && notificationPermissions?.get?.(url) === 'denied') {
    return { ok: false, skipped: 'denied' };
  }
  const key = `${title}\n${body}\n${originOf(url) || ''}`;
  const now = Date.now();
  if (key === lastPageNotifyKey && now - lastPageNotifyAt < 1600) {
    return { ok: true, dedup: true };
  }
  lastPageNotifyKey = key;
  lastPageNotifyAt = now;
  const shown = showOriginNotification({
    title: title || 'Уведомление',
    body,
    url,
    silent: !!payload.silent,
  });
  const toast = [title, body].filter(Boolean).join(' — ');
  if (toast && (!fromPage || firstParty)) showChromeToast(toast, 8000);
  return shown;
}

function showOriginNotification({ title, body, url, tabId, silent } = {}) {
  try {
    if (!Notification.isSupported()) return { ok: false, error: 'unsupported' };
    const tab = findTabForNotification(url, tabId);
    const icon = (() => {
      try {
        const png = path.join(__dirname, '..', 'build', 'icon.png');
        return fs.existsSync(png) ? png : undefined;
      } catch (_) {
        return undefined;
      }
    })();
    const n = attachNativeNotificationClick(
      new Notification({
        title: title || 'Schai',
        body: body || '',
        silent: !!silent,
        icon,
      }),
      { tabId: tab?.id, url: url || tab?.url }
    );
    n.show();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

function primeOsNotifications() {
  try {
    const cfg = loadConfig(userData());
    if (cfg.osNotifyPrimed) return;
    if (!Notification.isSupported()) return;
    saveConfig(userData(), { osNotifyPrimed: true });
    showOriginNotification({
      title: 'Schai',
      body: 'Уведомления сайтов будут приходить, пока браузер запущен.',
      silent: false,
    });
  } catch (_) {
    /* ignore */
  }
}

function keepSitePushWorkersAlive(ses) {
  if (!ses?.serviceWorkers?.startWorkerForScope) return;
  const ping = async () => {
    const rows = notificationPermissions?.list?.() || [];
    const scopes = new Set(['https://schai.ru/', 'https://www.schai.ru/']);
    for (const row of rows) {
      if (row.permission === 'denied' || !row.origin) continue;
      scopes.add(String(row.origin).replace(/\/?$/, '/') );
    }
    for (const scope of scopes) {
      try {
        await ses.serviceWorkers.startWorkerForScope(scope);
      } catch (_) {
        /* no worker registered for this scope */
      }
    }
  };
  void ping();
  setInterval(() => void ping(), 20000);
}

function onNotificationGranted(url) {
  const origin = originOf(url) || String(url || '');
  const now = Date.now();
  const prev = grantedNotifyToastAt.get(origin) || 0;
  if (origin && now - prev < 8000) {
    showChromeToast('Уведомления включены');
    return;
  }
  if (origin) grantedNotifyToastAt.set(origin, now);
  showChromeToast('Уведомления включены');
  showOriginNotification({
    title: 'Schai',
    body: 'Уведомления включены. Тосты приходят, пока Schai запущен (окно можно закрыть). После «Выход» входящий web-push не доставляется: нет APNs.',
    url,
  });
}

function maybeAnnounceSchaiNotifications(tab) {
  const url = tab?.url || '';
  if (!/^https:\/\/(www\.)?schai\.ru/i.test(url)) return;
  if (notificationPermissions?.get?.(url) === 'denied') return;
  const origin = originOf(url) || 'https://schai.ru';
  if (grantedNotifyToastAt.has(origin)) return;
  try {
    notificationPermissions?.set?.(url, 'granted', { label: 'Schai', auto: true });
  } catch (_) {
    /* ignore */
  }
  onNotificationGranted(url);
}

function flushPendingOpenTargets() {
  if (!pendingOpenTargets.length) return;
  const batch = pendingOpenTargets.slice();
  pendingOpenTargets = [];
  queueOrOpenTargets(batch);
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock && process.env.SCHAI_TEST_CLAUDE_PANEL !== '1') {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    queueOrOpenTargets(collectLaunchTargets(argv));
  });
  app.on('web-contents-created', (_event, wc) => {
    const grab = (_e, url) => captureClaudeIdentity(url, wc);
    try {
      wc.on('will-navigate', (event, url) => {
        if (captureClaudeIdentity(url, wc)) {
          try {
            event.preventDefault();
          } catch (_) {
            /* ignore */
          }
        }
      });
      wc.on('will-redirect', (event, legacyUrl) => {
        const next = event.url || legacyUrl;
        if (captureClaudeIdentity(next, wc)) {
          try {
            event.preventDefault();
          } catch (_) {
            /* ignore */
          }
        }
      });
      wc.on('did-navigate', grab);
      wc.on('did-fail-load', (_e, _code, _desc, validatedURL) => {
        captureClaudeIdentity(validatedURL, wc);
      });
    } catch (_) {
      /* ignore */
    }
  });
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  queueOrOpenTargets([launchArgToUrl(filePath)]);
});

app.on('open-url', (event, url) => {
  event.preventDefault();
  queueOrOpenTargets([url]);
});

const WEB_PROTOCOL_SCHEMES = ['http', 'https'];

function protocolClientArgs() {
  if (process.defaultApp && process.argv.length >= 2) {
    return [process.execPath, [path.resolve(process.argv[1])]];
  }
  return [];
}

function claimProtocolClient(scheme) {
  try {
    return !!app.setAsDefaultProtocolClient(scheme, ...protocolClientArgs());
  } catch (_) {
    return false;
  }
}

function isProtocolClient(scheme) {
  try {
    return !!app.isDefaultProtocolClient(scheme, ...protocolClientArgs());
  } catch (_) {
    return false;
  }
}

function defaultBrowserSnapshot() {
  const http = isProtocolClient('http');
  const https = isProtocolClient('https');
  return {
    ok: true,
    platform: process.platform,
    http,
    https,
    isDefault: !!(http && https),
    needsDeveloperId: process.platform === 'darwin',
  };
}

function claimDefaultBrowser() {
  const claimed = { schai: claimProtocolClient('schai') };
  for (const scheme of WEB_PROTOCOL_SCHEMES) {
    claimed[scheme] = claimProtocolClient(scheme);
  }
  return { ...defaultBrowserSnapshot(), claimed };
}

function openDefaultBrowserSettings() {
  if (process.platform !== 'darwin') return false;
  try {
    void shell.openExternal('x-apple.systempreferences:com.apple.Desktop-Settings.extension');
    return true;
  } catch (_) {
    return false;
  }
}

let mainWindow = null;
/** @type {Map<string, any>} */
const tabs = new Map();
let activeTabId = null;
/** Last real website tab — used when the user chats from the home agent tab. */
let lastAgentPageTabId = null;
/** Page selected when a right-panel turn starts; keeps its actions on that page. */
let pinnedPanelPageTabId = null;
let pinnedPanelPageTabAt = 0;
let agentOpen = false;
/** WebContentsView that loads schai.ru (persona-gpt) in the agent slot. */
let agentPanelView = null;
let agentPanelFailure = '';
let agentPanelLoad = 0;
/** Visible log so the user can see / stop page-control actions. */
const agentPageActionLog = {
  count: 0,
  lastAction: '',
  lastUrl: '',
  lastAt: 0,
};
/** Chrome side panel occupying the right agent slot (replaces Schai Agent). */
/** Synthetic opener id so Claude/OAuth guests survive panel teardown. */
const EXTENSION_SLOT_OPENER_ID = 'extension-slot';
let extensionPanelView = null;
let extensionPanelExtId = null;
let extensionPanelUrl = '';
let extensionPanelVisible = false;
const extensionPanelLogs = [];
/** Keep Claude's MV3 service worker running while the agent slot is open. */
let extensionPanelSwTimer = null;
/** @type {{ end: Function } | null} */
let extensionPanelSwTask = null;
/** @type {Set<{ end: Function }>} */
const extensionPanelSwTasks = new Set();
let extensionPanelSwVersionId = null;
let extensionPanelHydrateRetryAt = 0;
let extensionPanelRecoverAt = 0;
let extensionPanelRemountAt = 0;
let claudeSwWatchInstalled = false;
let extensionReloadInProgress = false;
/** @type {import('electron').BrowserWindow | null} */
let claudeKeepAliveWin = null;
const CLAUDE_EXTENSION_ID = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
// Chrome-extensions feature removed by owner's request (2026-10-07): no bundled Claude extension,
// no auto-install, no extensions panel/toolbar. Flip to true to restore the whole subsystem.
const EXTENSIONS_ENABLED = false;
let tabSeq = 1;
let measuredChromeHeight = 0;
/** @type {null | 'menu' | 'panel' | 'prompt'} — HTML overlays sit under WebContentsView; shift/hide page */
let uiOverlay = null;
let welcomePending = false;
/** Omnibox list: child BrowserWindow. WebContentsView on macOS paints on top
 *  but gives clicks to the tab underneath — so pick also runs from the tab's
 *  before-mouse-event, not only from the popup's own HTML. */
let suggestWin = null;
let suggestOpen = false;
let suggestBounds = null;
let suggestItems = [];
let suggestPointerAt = 0;
/** Password dropdown: same native overlay class as omnibox (HTML cannot cover the page). */
let autofillWin = null;
let autofillOpen = false;
let autofillBounds = null;
let autofillItems = [];
/** Close-to-background: last window hide must not quit. Cmd+Q / «Выход» sets this. */
let isQuitting = false;
let appTray = null;
let pageContextMenu = null;
let browserMenu = null;
let devtoolsView = null;
let devtoolsTabId = null;
let devtoolsOpen = false;
let devtoolsHeight = 360;
/** Last applied dock geometry for the HTML splitter (window content coords). */
let devtoolsLayout = null;
let htmlFullscreenTabId = null;
const pendingDownloadOptions = new Map();
/** @type {Map<string, { item: any, filename: string, path: string, url: string, received: number, total: number, state: string, paused: boolean, dismissed: boolean, persist: boolean }>} */
const liveDownloads = new Map();
let downloadSeq = 1;
const DOWNLOAD_SHELF_HEIGHT = 56;
let downloadShelfHeight = 0;
let downloadShelfCollapsed = false;
let downloadProgressTimer = null;
const safeBrowsingOverrides = new Set();
const pendingDangerousDownloads = new Map();
/** @type {null | { attach: Function, setEnabled: Function, isEnabled: Function, updateLists: Function, stats: Function }} */
let adblockCtl = null;
let httpsFirstCfgCache = null;
let httpsFirstCfgAt = 0;

function peekConfig() {
  const now = Date.now();
  if (!httpsFirstCfgCache || now - httpsFirstCfgAt > 1500) {
    httpsFirstCfgCache = loadConfig(userData());
    httpsFirstCfgAt = now;
  }
  return httpsFirstCfgCache;
}
let searchSuggestAbort = null;
const chatHistories = { web: [], system: [] };
/** Pending password-save offer shown in chrome UI (plaintext kept only until user acts). */
let pendingPasswordOffer = null;
let pendingPasswordTimer = null;
/** Pending autofill offer (password kept in main until user confirms). */
let pendingAutofillOffer = null;
let pendingAutofillTimer = null;
let lastVaultLockedAt = 0;

function iconPath() {
  const mac = process.platform === 'darwin';
  const candidates = mac
    ? [
        process.resourcesPath && path.join(process.resourcesPath, 'icon.icns'),
        path.join(__dirname, '../build/icon.icns'),
        path.join(__dirname, '../build/icon-1024.png'),
        path.join(__dirname, '../build/icon.png'),
        path.join(__dirname, '../build/icon-512.png'),
      ]
    : [
        path.join(__dirname, '../build/icon.ico'),
        path.join(__dirname, '../Schai.ico'),
        path.join(__dirname, '../build/icon.png'),
        path.join(__dirname, '../renderer/assets/logo.png'),
      ];
  return candidates.filter(Boolean).find((p) => fs.existsSync(p));
}

function loadAppIcon() {
  const p = iconPath();
  if (!p) return undefined;
  try {
    const img = nativeImage.createFromPath(p);
    return img.isEmpty() ? undefined : img;
  } catch {
    return undefined;
  }
}

function applyMacDockIcon() {
  if (process.platform !== 'darwin' || !app.dock) return;
  const icon = loadAppIcon();
  if (!icon) return;
  try {
    app.dock.setIcon(icon);
  } catch (_) {
    /* ignore */
  }
}

/** PNG icons for native Windows menus (SVG data-URLs are ignored by Electron/Win). */
function menuIconPng(name) {
  try {
    const file = path.join(__dirname, 'assets', 'menu', `${name}.png`);
    if (!fs.existsSync(file)) return undefined;
    const img = nativeImage.createFromPath(file);
    return img.isEmpty() ? undefined : img.resize({ width: 16, height: 16 });
  } catch {
    return undefined;
  }
}

const BOOKMARK_MENU_ICONS = {
  tab: () => menuIconPng('tab'),
  incognito: () => menuIconPng('incognito'),
  mask: () => menuIconPng('mask'),
  remove: () => menuIconPng('remove'),
  rename: () => menuIconPng('rename'),
  agent: () => menuIconPng('agent'),
  chats: () => menuIconPng('chats'),
  settings: () => menuIconPng('settings'),
  history: () => menuIconPng('history'),
  passwords: () => menuIconPng('passwords'),
  downloads: () => menuIconPng('downloads'),
  extensions: () => menuIconPng('extensions'),
  clear: () => menuIconPng('clear'),
  update: () => menuIconPng('update'),
};

function shouldRecordHistory(tab) {
  if (!tab || tab.isNtp || tab.isSystemAgent || tab.isIncognito) return false;
  if (tab.isMask) {
    const mask = normalizeMaskConfig(loadConfig(userData()).mask);
    return mask.saveHistory === true;
  }
  return true;
}

function resolveSearchUrl(query, engineId) {
  const q = String(query || '').trim();
  if (!q) return '';
  const id = SEARCH_ENGINES[engineId] !== undefined ? engineId : 'yandex';
  const template = SEARCH_ENGINES[id];
  if (!template) return ''; // schai → agent
  return template.replace(/%s/g, encodeURIComponent(q));
}

function newTabPageUrl() {
  return pathToFileURL(path.join(__dirname, '../renderer/newtab.html')).href;
}

function userData() {
  return app.getPath('userData');
}

function popupChromeMenu(menu, popupOpts) {
  // Native Menu.popup is a top-level OS window. Never hide WebContentsView:
  // that blanks the page and looks like the whole site dimmed.
  menu.popup(popupOpts);
}

function closeBrowserMenu() {
  const menu = browserMenu;
  browserMenu = null;
  if (menu && mainWindow && !mainWindow.isDestroyed()) menu.closePopup(mainWindow);
}

function measuredOrFallbackChrome() {
  if (measuredChromeHeight >= CHROME_HEIGHT_MIN) return measuredChromeHeight;
  const cfg = loadConfig(userData());
  return CHROME_HEIGHT_BASE + (cfg.showBookmarksBar !== false ? BOOKMARKS_BAR_HEIGHT : 0);
}

function activePromptReserve() {
  const tab = activeTab();
  if (!tab || htmlFullscreenTabId === tab.id) return 0;
  if (pendingPasswordOffer && pendingPasswordOffer.tabId === tab.id) return PROMPT_BAR_RESERVE;
  if (pendingAutofillOffer && pendingAutofillOffer.tabId === tab.id) return PROMPT_BAR_RESERVE;
  const url = tab.url || '';
  if (
    tab.pageLang?.name &&
    !passwordPromptBlocksTranslate(tab) &&
    !isTranslateDismissed(url) &&
    !isNeverTranslateHost(url)
  ) {
    return PROMPT_BAR_RESERVE;
  }
  return 0;
}

function chromeHeight() {
  const measured = measuredOrFallbackChrome();
  const reserve = activePromptReserve() + (findBarOpen ? FIND_BAR_RESERVE : 0);
  if (reserve && !heightBeforePrompt) heightBeforePrompt = measured;
  if (!reserve) heightBeforePrompt = 0;
  const floor = reserve ? heightBeforePrompt + reserve : measured;
  return Math.min(CHROME_HEIGHT_MAX, Math.max(measured, floor, CHROME_HEIGHT_MIN));
}

function shouldReserveAgentSlot() {
  if (extensionPanelVisible) return true;
  if (activeTab()?.isSystemAgent) return false;
  return !!agentOpen;
}

function extensionPanelBounds() {
  const [width, height] = mainWindow.getContentSize();
  const w = Math.max(280, Math.min(720, agentWidth || AGENT_WIDTH_DEFAULT));
  const top = chromeHeight();
  const shelf = htmlFullscreenTabId === activeTabId ? 0 : downloadShelfHeight;
  const resizer = 5;
  return {
    x: Math.max(0, width - w + resizer),
    y: top,
    width: Math.max(120, w - resizer),
    height: Math.max(120, height - top - shelf),
  };
}

function shouldShowAgentPanelView() {
  return shouldReserveAgentSlot() && !extensionPanelVisible && !agentPanelFailure;
}

function isAgentPanelSender(event) {
  const wc = event?.sender;
  if (!wc || wc.isDestroyed?.()) return false;
  if (agentPanelView && agentPanelView.webContents === wc) return true;
  const tab = senderTab(event);
  if (tab?.isSystemAgent) return true;
  return false;
}

function senderFrameUrl(event) {
  try {
    if (event?.senderFrame?.url) return String(event.senderFrame.url);
  } catch (_) {
    /* ignore */
  }
  try {
    return String(event?.sender?.getURL?.() || '');
  } catch (_) {
    return '';
  }
}

function noteAgentPageAction(action, url) {
  agentPageActionLog.count += 1;
  agentPageActionLog.lastAction = String(action || '');
  agentPageActionLog.lastUrl = String(url || '');
  agentPageActionLog.lastAt = Date.now();
  showChromeToast(`Агент: ${agentPageActionLog.lastAction}`, 3200);
  emitState();
}

function agentPageControlUserOff() {
  const cfg = peekConfig();
  return cfg.agentPageControlUserSet === true && cfg.agentPageControl === false;
}

/** Open AI panel drives the active tab unless the user explicitly turned it off. */
function agentPageControlEnabled() {
  if (agentPageControlUserOff()) return false;
  return shouldShowAgentPanelView();
}

/** Read-only snapshot of the active site tab while the AI panel is open. */
function agentPageReadEnabled() {
  if (!shouldShowAgentPanelView()) return false;
  const wc = pageControlWebContents();
  if (!wc || wc.isDestroyed?.()) return false;
  try {
    const url = String(wc.getURL?.() || '');
    return /^https?:/i.test(url);
  } catch {
    return false;
  }
}

/** Trail of what the AI side panel asks of the page (page-agent.log in userData). */
function pageAgentLog(event, data = {}) {
  try {
    const file = path.join(userData(), 'page-agent.log');
    try {
      if (fs.statSync(file).size > 400000) fs.writeFileSync(file, '');
    } catch (_) {
      /* first write */
    }
    fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), event, ...data }).slice(0, 1500)}\n`);
  } catch (_) {
    /* ignore */
  }
}

async function pageContextForQuestion(question) {
  const tab = activeTab();
  if (!tab || tab.isNtp || tab.isSystemAgent || tab.isIncognito || tab.isMask) return null;
  const wc = liveWebContents(tab);
  if (!wc) return null;
  try {
    const navigation = tab.chatContextNavigation;
    const isCurrentTab = () => activeTab() === tab && !wc.isDestroyed() && liveWebContents(tab) === wc
      && tab.chatContextNavigation === navigation && !tab.isIncognito && !tab.isMask;
    const explicitlyUsesPage = questionUsesPage(question, '');
    // Explicit page questions can wait for a slow reload. Other messages keep the short deadline.
    const deadline = Date.now() + (explicitlyUsesPage ? 5000 : 900);
    const initial = wc.getURL();
    while (isCurrentTab() && wc.isLoadingMainFrame() && Date.now() < deadline) {
      await waitMs(50);
    }
    if (!isCurrentTab() || wc.isLoadingMainFrame()) return null;
    const current = wc.getURL();
    if (!/^https?:/i.test(current) || pageControl.denyReasonForUrl(current)) return null;
    if (/^https?:/i.test(initial) && initial !== current) return null;
    const snap = await pageControl.readChatContext(wc);
    if (!snap || !isCurrentTab() || wc.getURL() !== current) return null;
    const heading = matchingPageHeading(question, [snap.selection, ...snap.headings]);
    if (!heading && !questionUsesPage(question, snap.selection)) return null;
    const url = new URL(current);
    const block = formatPageContextBlock({ ...snap, heading, url: url.origin + url.pathname });
    return block ? { block, keepWebSearch: wantsExternalSearch(question) } : null;
  } catch {
    return null;
  }
}

const lastPageDrive = { at: 0, ok: false, label: '', url: '', text: '' };

function rememberPageDrive(result, url, text) {
  lastPageDrive.at = Date.now();
  lastPageDrive.ok = !!result?.ok;
  lastPageDrive.label = String(result?.label || result?.error || result?.skipped || '');
  lastPageDrive.url = String(url || '');
  lastPageDrive.text = String(text || '').slice(0, 200);
}

function isAuthMaskExemptUrl(url) {
  return (
    isChromeCompatNetworkUrl(url) ||
    isGoogleAccountUrl(url) ||
    isClaudeAuthHost(url) ||
    isLikelyAuthUrl(url)
  );
}

function syncAuthUserAgent(wc, url) {
  if (!wc || wc.isDestroyed?.()) return;
  try {
    // claude.ai / Anthropic behind Cloudflare: present the GENUINE Electron UA (no
    // spoofing) so Turnstile's human check passes instead of looping. Google still
    // needs a Chrome UA. Everything else keeps the Schai UA.
    const ua = isAnthropicCloudflareUrl(url)
      ? buildHonestElectronUserAgent()
      : isChromeCompatNetworkUrl(url)
        ? buildChromeUserAgent()
        : buildUserAgent();
    wc.setUserAgent(ua);
  } catch (_) {
    /* ignore */
  }
}

function attachSchaiPageHeaders(ses) {
  if (!ses || ses.__schaiPageHeaders) return;
  ses.__schaiPageHeaders = true;
  try {
    ses.webRequest.onBeforeSendHeaders(
      { urls: ['https://schai.ru/*', 'https://*.schai.ru/*'] },
      (details, callback) => {
        const headers = { ...(details.requestHeaders || {}) };
        try {
          if (isAgentPanelWebContentsId(details.webContentsId)) {
            headers['X-Schai-Desktop'] = '1';
            headers['X-Schai-Page-Control'] = agentPageControlEnabled() ? '1' : '0';
            const wc = pageControlWebContents();
            const url = String(wc?.getURL?.() || '');
            const title = String(wc?.getTitle?.() || '');
            // Без ?query и #hash: там бывают коды сброса пароля и OAuth (аудит 18.10.2026).
            let safeUrl = '';
            try {
              const u = new URL(url);
              safeUrl = /^https?:$/.test(u.protocol) ? `${u.origin}${u.pathname}` : '';
            } catch (_) {
              safeUrl = '';
            }
            if (safeUrl) headers['X-Schai-Tab-Url'] = safeUrl.slice(0, 500);
            if (title) headers['X-Schai-Tab-Title'] = title.slice(0, 160);
            if (lastPageDrive.at && Date.now() - lastPageDrive.at < 20000) {
              headers['X-Schai-Last-Drive'] = `${lastPageDrive.ok ? 'ok' : 'fail'}:${lastPageDrive.label}`.slice(
                0,
                180
              );
            }
          }
        } catch (_) {
          /* ignore */
        }
        callback({ requestHeaders: headers });
      }
    );
  } catch (_) {
    /* ignore */
  }
}

async function runPageDriveFromText(text) {
  const raw = String(text || '').trim();
  if (!agentPageControlEnabled()) return { ok: false, skipped: 'off' };
  const intent = pageDrive.parsePageDriveIntent(raw);
  if (!intent.kind) return { ok: false, skipped: 'not-page-intent' };
  let tab = resolvePageControlTab();
  const current = String(liveWebContents(tab)?.getURL?.() || tab?.url || '');
  if (intent.navigateHint === 'yandex' && !/ya\.ru|yandex\./i.test(current)) {
    if (tab) await loadUrlInTab(tab, 'https://ya.ru/');
    else {
      const id = await createTab('https://ya.ru/', { activate: true });
      tab = tabs.get(id) || resolvePageControlTab();
    }
    await waitTabQuiet(tab, 4500);
  } else if (intent.navigateHint === 'google' && !/google\./i.test(current)) {
    if (tab) await loadUrlInTab(tab, 'https://www.google.com/');
    else {
      const id = await createTab('https://www.google.com/', { activate: true });
      tab = tabs.get(id) || resolvePageControlTab();
    }
    await waitTabQuiet(tab, 4500);
  }
  const wc = liveWebContents(tab) || pageControlWebContents();
  if (!wc) return { ok: false, error: 'Нет открытой вкладки сайта' };
  const result = await pageDrive.drivePage(wc, raw, pageControl);
  const doneUrl = String(wc.getURL?.() || '');
  rememberPageDrive(result, doneUrl, raw);
  if (result?.ok) {
    noteAgentPageAction(result.label || 'действие на странице', doneUrl);
  }
  return result;
}

function maybeDriveFromPanelChat(details) {
  try {
    if (!agentPageControlEnabled()) return;
    if (!isAgentPanelWebContentsId(details?.webContentsId)) return;
    if (String(details?.method || '').toUpperCase() !== 'POST') return;
    if (!pageDrive.isPersonaGptChatUrl(details?.url)) return;
    pinCurrentPanelPageTab(true);
    const text = pageDrive.extractChatUserText(pageDrive.uploadDataText(details));
    if (!pageDrive.shouldDriveNow(text)) return;
    void runPageDriveFromText(text).catch(() => {});
  } catch (_) {
    /* ignore */
  }
}

function isAgentPanelWebContentsId(id) {
  try {
    const wc = agentPanelView?.webContents;
    return !!(wc && !wc.isDestroyed?.() && wc.id === id);
  } catch (_) {
    return false;
  }
}

function resolvePageControlTab() {
  return resolveAgentPageTab();
}

function pageControlWebContents() {
  if (pinnedPanelPageTabId && Date.now() - pinnedPanelPageTabAt < 90000) {
    const pinned = tabs.get(pinnedPanelPageTabId);
    const pinnedWebContents = pinned && !pinned.isIncognito && !pinned.isMask ? liveWebContents(pinned) : null;
    if (pinnedWebContents) return pinnedWebContents;
  }
  const tab = resolvePageControlTab();
  return liveWebContents(tab);
}

function pinCurrentPanelPageTab(force = false) {
  if (!force && pinnedPanelPageTabId && Date.now() - pinnedPanelPageTabAt < 90000) {
    const existing = tabs.get(pinnedPanelPageTabId);
    const existingWebContents = liveWebContents(existing);
    if (existingWebContents) return existingWebContents;
  }
  const tab = resolvePageControlTab();
  const wc = liveWebContents(tab);
  if (tab && wc) {
    pinnedPanelPageTabId = tab.id;
    pinnedPanelPageTabAt = Date.now();
  }
  return wc;
}

/**
 * Пользователь сам открыл или выбрал вкладку: панель должна смотреть на неё, а не на
 * закреплённую прошлую (закрепление ставит даже запрос статуса и держится 90 с — 16.10 вопрос
 * про кабинет ушёл к example.com прошлой задачи). Если агент только что кликал/вводил —
 * задача идёт, закрепление не трогаем.
 */
function releasePanelPageTabPinForUser(nextTabId) {
  if (!pinnedPanelPageTabId || pinnedPanelPageTabId === nextTabId) return;
  if (Date.now() - (agentPageActionLog.lastAt || 0) < 20000) return;
  pinnedPanelPageTabId = null;
  pinnedPanelPageTabAt = 0;
}

async function waitTabQuiet(tab, ms) {
  const wc = liveWebContents(tab);
  if (!wc) return;
  const deadline = Date.now() + Math.max(200, Number(ms) || 0);
  while (Date.now() < deadline) {
    try {
      if (!wc.isDestroyed?.() && !wc.isLoading?.() && !wc.isLoadingMainFrame?.()) return;
    } catch (_) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

function attachAgentPanelEvents(wc) {
  if (!wc || wc.__schaiAgentPanelBound) return;
  wc.__schaiAgentPanelBound = true;
  wc.setWindowOpenHandler((details) => {
    const target = String(details?.url || '').trim();
    if (/^https?:/i.test(target)) {
      if (isAgentPanelOrigin(target)) {
        try {
          wc.loadURL(target);
        } catch (_) {
          /* ignore */
        }
      } else {
        void createTab(target, { activate: true });
      }
    }
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    const target = String(url || '');
    if (isAgentPanelOrigin(target)) return;
    event.preventDefault();
    if (/^https?:/i.test(target)) void createTab(target, { activate: true });
  });
  wc.on('will-frame-navigate', (details) => {
    if (!details?.isMainFrame) return;
    const target = String(details.url || '');
    if (isAgentPanelOrigin(target)) return;
    details.preventDefault?.();
    if (/^https?:/i.test(target)) void createTab(target, { activate: true });
  });
  // Аудит 18.10.2026: серверный редирект (302) не проходит через will-navigate — чужой сайт мог
  // открыться прямо в панели с её API. Редирект наружу — в обычную вкладку; если панель всё же
  // оказалась не на schai.ru — возвращаем её на свою страницу.
  wc.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
    if (isMainFrame === false) return;
    const target = String(url || '');
    if (isAgentPanelOrigin(target)) return;
    event.preventDefault();
    if (/^https?:/i.test(target)) void createTab(target, { activate: true });
  });
  wc.on('did-navigate', (_event, url, status) => {
    if (status >= 400) {
      showNativeAgentPanel(wc, `Веб-панель вернула HTTP ${status}.`);
    } else if (url && !/^about:blank/i.test(url) && !isAgentPanelOrigin(url)) {
      showNativeAgentPanel(wc, 'Не удалось открыть веб-панель Schai.');
    }
  });
  wc.on('render-process-gone', () => showNativeAgentPanel(wc, 'Веб-панель завершила работу.'));
}

function showNativeAgentPanel(wc, reason) {
  if (wc !== agentPanelView?.webContents || agentPanelFailure) return;
  agentPanelFailure = reason;
  pageAgentLog('panel-fallback', { reason });
  layout();
  emitState();
}

function loadAgentPanel(wc) {
  const attempt = ++agentPanelLoad;
  const isCurrent = () => attempt === agentPanelLoad && !wc.isDestroyed();
  const watchdog = setTimeout(() => {
    if (isCurrent()) showNativeAgentPanel(wc, 'Веб-панель не загрузилась вовремя.');
  }, 15_000);
  watchdog.unref();
  void wc.loadURL(AGENT_PANEL_URL).then(async () => {
    if (!isCurrent() || agentPanelFailure) return;
    const url = new URL(wc.getURL());
    if (/^\/(?:login|signup|auth)(?:\/|$)/.test(url.pathname) && !loadTokens(userData())?.access_token) return;
    const ready = await waitAgentPanelComposer(wc, () => isCurrent() && !agentPanelFailure);
    if (!ready && isCurrent()) showNativeAgentPanel(wc, 'Веб-панель не открыла форму чата.');
  }).catch(() => {
    if (isCurrent()) showNativeAgentPanel(wc, 'Не удалось загрузить веб-панель.');
  }).finally(() => clearTimeout(watchdog));
}

function ensureAgentPanelView() {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  if (agentPanelView?.webContents && !agentPanelView.webContents.isDestroyed()) {
    return agentPanelView;
  }
  agentPanelView = new WebContentsView({
    webPreferences: {
      session: webSession(),
      preload: path.join(__dirname, 'agent-panel-preload.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
      additionalArguments: ['--schai-agent-panel'],
    },
  });
  try {
    agentPanelView.setBackgroundColor('#0e0f12');
  } catch (_) {
    /* ignore */
  }
  attachAgentPanelEvents(agentPanelView.webContents);
  try {
    agentPanelView.webContents.on('preload-error', (_e, preloadPath, err) => {
      pushChatEvent({
        type: 'status',
        content: `Панель ИИ: preload ${path.basename(String(preloadPath || ''))} (${err?.message || err})`,
      });
    });
  } catch (_) {
    /* ignore */
  }
  try {
    mainWindow.contentView.addChildView(agentPanelView);
  } catch (_) {
    /* already attached */
  }
  loadAgentPanel(agentPanelView.webContents);
  return agentPanelView;
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitAgentPanelComposer(wc, isCurrent = () => !agentPanelFailure) {
  for (let i = 0; i < 24 && isCurrent(); i++) {
    try {
      if (!wc || wc.isDestroyed?.()) return false;
      const ready = await wc.executeJavaScript(
        `!!document.querySelector('[data-composer-input="true"]')`,
        true
      );
      if (ready) return true;
    } catch (_) {
      /* panel still hydrating */
    }
    await waitMs(250);
  }
  return false;
}

async function injectAskIntoAgentPanel(wc, text) {
  const q = String(text || '').trim();
  if (!q || !wc || wc.isDestroyed?.()) return { ok: false, emptied: false };
  try {
    return await wc.executeJavaScript(
      `(async () => {
        const text = ${JSON.stringify(q)};
        // schai.ru handles «schai:desktop-ask» itself and sends the question. Until
        // 0.45.160 we ALSO typed it into the composer and pressed Enter — every
        // question from the new tab was answered twice. One path only: the event;
        // the composer is a fallback for a page that did not react to it.
        const countBefore = String(document.body?.innerText || '').split(text).length - 1;
        let handled = false;
        try {
          const ev = new CustomEvent('schai:desktop-ask', { detail: { text }, cancelable: true });
          handled = !window.dispatchEvent(ev);
        } catch (_) {}
        if (!handled) {
          await new Promise((r) => setTimeout(r, 500));
          const el = document.querySelector('[data-composer-input="true"]');
          const countAfter = String(document.body?.innerText || '').split(text).length - 1;
          const typedInComposer = !!(el && String(el.value || '').trim() === text);
          handled = countAfter > countBefore || !!(el && el.disabled && !typedInComposer);
        }
        if (handled) return { ok: true, emptied: true, via: 'event' };
        const el = document.querySelector('[data-composer-input="true"]');
        if (!el) return { ok: false, emptied: false, via: 'none' };
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )?.set;
        if (setter) setter.call(el, text);
        else el.value = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        try { el.focus(); } catch (_) {}
        el.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        }));
        return { ok: true, emptied: !String(el.value || '').trim(), via: 'composer' };
      })()`,
      true
    );
  } catch (_) {
    return { ok: false, emptied: false };
  }
}

async function askInAgentPanel(text) {
  const q = String(text || '').trim();
  if (!q) return { ok: false };
  agentOpen = true;
  layout();
  emitState();
  const view = ensureAgentPanelView();
  const wc = view?.webContents;
  if (!wc) return { ok: false };
  if (agentPanelFailure || !(await waitAgentPanelComposer(wc)) || agentPanelFailure) {
    showNativeAgentPanel(wc, 'Веб-панель не открыла форму чата.');
    return runChatMessage(q, { sidebarFallback: true });
  }
  const sent = await injectAskIntoAgentPanel(wc, q);
  if (sent?.via === 'none') {
    showNativeAgentPanel(wc, 'Веб-панель не открыла форму чата.');
    return runChatMessage(q, { sidebarFallback: true });
  }
  if (!sent?.ok) {
    showNativeAgentPanel(wc, 'Не удалось передать запрос в веб-панель.');
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('schai:restore-sidebar-draft', q);
  }
  return { ok: !!sent?.ok };
}

function layoutAgentPanelView() {
  if (!agentPanelView) return;
  const wc = agentPanelView.webContents;
  const alive = !!(wc && !wc.isDestroyed());
  const show =
    shouldShowAgentPanelView() &&
    alive &&
    htmlFullscreenTabId !== activeTabId &&
    uiOverlay !== 'prompt';
  try {
    if (show) {
      ensureAgentPanelView();
      if (mainWindow.contentView.children.at(-1) !== agentPanelView) {
        mainWindow.contentView.addChildView(agentPanelView);
      }
      const bounds = extensionPanelBounds();
      // Keep the browser-owned controls above the remote web chat.
      const headerHeight = 48;
      placeView(agentPanelView, true, { ...bounds, y: bounds.y + headerHeight, height: Math.max(1, bounds.height - headerHeight) });
    } else {
      placeView(agentPanelView, false);
    }
  } catch {
    /* view mid-destroy */
  }
}

function contentBounds() {
  const [width, height] = mainWindow.getContentSize();
  if (htmlFullscreenTabId === activeTabId) {
    return { x: 0, y: 0, width, height };
  }
  const agentW = shouldReserveAgentSlot()
    ? Math.max(280, Math.min(720, agentWidth || AGENT_WIDTH_DEFAULT))
    : 0;
  const top = chromeHeight();
  let x = 0;
  let w = Math.max(240, width - agentW);
  // Panels/menus are HTML under the native webview — carve space so clicks hit UI
  if (uiOverlay === 'panel') {
    const panelW = Math.min(
      Math.max(280, panelWidth || PANEL_WIDTH_DEFAULT),
      Math.max(280, w - 40)
    );
    x = panelW + 20;
    w = Math.max(200, w - panelW - 20);
  }
  const shelf = htmlFullscreenTabId === activeTabId ? 0 : downloadShelfHeight;
  return {
    x,
    y: top,
    width: w,
    height: Math.max(120, height - top - shelf),
  };
}

function suggestScreenBounds(bounds) {
  if (!mainWindow || mainWindow.isDestroyed() || !bounds) return bounds;
  const content = mainWindow.getContentBounds();
  return {
    x: Math.round(content.x + bounds.x),
    y: Math.round(content.y + bounds.y),
    width: Math.max(160, Math.round(bounds.width)),
    height: Math.max(48, Math.round(bounds.height)),
  };
}

function pointInRect(p, r) {
  return !!(
    p &&
    r &&
    p.x >= r.x &&
    p.x < r.x + r.width &&
    p.y >= r.y &&
    p.y < r.y + r.height
  );
}

function suggestHitRects() {
  const rects = [];
  if (suggestBounds) {
    try {
      rects.push(suggestScreenBounds(suggestBounds));
    } catch (_) {
      /* ignore */
    }
  }
  if (suggestWin && !suggestWin.isDestroyed() && suggestWin.isVisible()) {
    try {
      rects.push(suggestWin.getBounds());
    } catch (_) {
      /* ignore */
    }
  }
  return rects.filter((r) => r && r.width > 0 && r.height > 0);
}

function isPointOverSuggest(p) {
  return suggestHitRects().some((r) => pointInRect(p, r));
}

function isCursorOverSuggest() {
  if (!suggestOpen) return false;
  try {
    return isPointOverSuggest(screen.getCursorScreenPoint());
  } catch (_) {
    return false;
  }
}

function suggestNavigateTarget(item) {
  if (!item) return '';
  if (item.kind === 'query') return String(item.query || '').trim();
  return String(item.url || '').trim();
}

function suggestIndexAtPoint(p) {
  const rect = suggestHitRects().find((r) => pointInRect(p, r));
  if (!rect || !suggestItems.length) return -1;
  const pad = 6;
  const row = 50;
  return Math.max(
    0,
    Math.min(suggestItems.length - 1, Math.floor((p.y - rect.y - pad) / row))
  );
}

let lastSuggestPickAt = 0;
let lastSuggestPickValue = '';

function applySuggestPick(target) {
  const value = String(target || '').trim();
  suggestPointerAt = Date.now();
  hideSuggestOverlay();
  if (!value || !mainWindow || mainWindow.isDestroyed()) return false;
  if (value === lastSuggestPickValue && Date.now() - lastSuggestPickAt < 400) return true;
  lastSuggestPickAt = Date.now();
  lastSuggestPickValue = value;
  mainWindow.webContents.send('schai:suggest-picked', value);
  return true;
}

function suggestPointFromMouse(mouse, viewBounds) {
  const candidates = [];
  if (mouse && Number.isFinite(mouse.globalX) && Number.isFinite(mouse.globalY)) {
    candidates.push({ x: mouse.globalX, y: mouse.globalY });
  }
  try {
    const cursor = screen.getCursorScreenPoint();
    if (cursor) candidates.push(cursor);
  } catch (_) {
    /* ignore */
  }
  if (mouse && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)) {
    if (suggestWin && !suggestWin.isDestroyed()) {
      try {
        const b = suggestWin.getBounds();
        candidates.push({ x: b.x + mouse.x, y: b.y + mouse.y });
      } catch (_) {
        /* ignore */
      }
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        const content = mainWindow.getContentBounds();
        candidates.push({
          x: content.x + (viewBounds?.x || 0) + mouse.x,
          y: content.y + (viewBounds?.y || 0) + mouse.y,
        });
      } catch (_) {
        /* ignore */
      }
    }
  }
  return candidates.find((p) => isPointOverSuggest(p)) || candidates[0] || null;
}

/** Popup often never gets the click (child window / WebContentsView steal it). */
function tryPickSuggestAtCursor(event, mouse, viewBounds) {
  if (!suggestOpen || !suggestItems.length) return false;
  const p = suggestPointFromMouse(mouse, viewBounds);
  if (!p || !isPointOverSuggest(p)) return false;
  if (event && typeof event.preventDefault === 'function') {
    try {
      event.preventDefault();
    } catch (_) {
      /* ignore */
    }
  }
  suggestPointerAt = Date.now();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:suggest-pointer');
  }
  const item = suggestItems[suggestIndexAtPoint(p)];
  return applySuggestPick(suggestNavigateTarget(item));
}

function destroySuggestOverlay() {
  const win = suggestWin;
  suggestWin = null;
  suggestOpen = false;
  suggestBounds = null;
  suggestItems = [];
  if (!win || win.isDestroyed()) return;
  try {
    win.close();
  } catch (_) {
    /* ignore */
  }
}

function armSuggestClickThrough() {
  if (!suggestWin || suggestWin.isDestroyed()) return;
  // Child/panel windows on macOS often paint on top but swallow OS clicks
  // without delivering them to their own renderer. Make the popup visual-only;
  // the tab/chrome before-mouse-event path picks the row under the cursor.
  try {
    suggestWin.setIgnoreMouseEvents(true, { forward: true });
  } catch (_) {
    try {
      suggestWin.setIgnoreMouseEvents(true);
    } catch (_) {
      /* ignore */
    }
  }
}

function raiseSuggestOverlay() {
  if (!suggestOpen || !suggestWin || suggestWin.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (!suggestBounds) return;
  try {
    suggestWin.setBounds(suggestScreenBounds(suggestBounds), false);
    armSuggestClickThrough();
    if (!suggestWin.isVisible()) suggestWin.showInactive();
    armSuggestClickThrough();
  } catch (_) {
    /* window may be mid-destroy */
  }
}

function hideSuggestOverlay() {
  suggestOpen = false;
  suggestBounds = null;
  suggestItems = [];
  if (!suggestWin || suggestWin.isDestroyed()) return;
  try {
    suggestWin.hide();
  } catch (_) {
    /* ignore */
  }
}

function publicAutofillOffer(offer) {
  if (!offer) return null;
  const accounts = (offer.accounts || []).map((row) => ({
    id: row.id,
    username: row.username || '',
    origin: row.origin || offer.origin,
  }));
  return {
    id: offer.id,
    origin: offer.origin,
    username: offer.username,
    accounts: accounts.length
      ? accounts
      : [{ id: offer.id, username: offer.username || '', origin: offer.origin }],
  };
}

function sanitizeFieldBounds(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  const bottom = Number(raw.bottom);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return {
    x,
    y,
    width,
    height,
    bottom: Number.isFinite(bottom) ? bottom : y + height,
  };
}

function destroyAutofillOverlay() {
  const win = autofillWin;
  autofillWin = null;
  autofillOpen = false;
  autofillBounds = null;
  autofillItems = [];
  if (!win || win.isDestroyed()) return;
  try {
    win.close();
  } catch (_) {
    /* ignore */
  }
}

function armAutofillClickThrough() {
  if (!autofillWin || autofillWin.isDestroyed()) return;
  try {
    autofillWin.setIgnoreMouseEvents(true, { forward: true });
  } catch (_) {
    try {
      autofillWin.setIgnoreMouseEvents(true);
    } catch (_) {
      /* ignore */
    }
  }
}

function raiseAutofillOverlay() {
  const offer = pendingAutofillOffer;
  if (!offer || offer.tabId !== activeTabId) {
    hideAutofillOverlay();
    return;
  }
  if (!autofillOpen || !autofillWin || autofillWin.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (!autofillBounds) return;
  try {
    autofillWin.setBounds(suggestScreenBounds(autofillBounds), false);
    armAutofillClickThrough();
    if (!autofillWin.isVisible()) autofillWin.showInactive();
    armAutofillClickThrough();
  } catch (_) {
    /* window may be mid-destroy */
  }
}

function hideAutofillOverlay() {
  autofillOpen = false;
  autofillBounds = null;
  autofillItems = [];
  if (!autofillWin || autofillWin.isDestroyed()) return;
  try {
    autofillWin.hide();
  } catch (_) {
    /* ignore */
  }
}

function ensureAutofillView() {
  const existing = autofillWin?.webContents;
  if (autofillWin && !autofillWin.isDestroyed() && existing && !existing.isDestroyed()) {
    return autofillWin;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  autofillWin = new BrowserWindow({
    parent: mainWindow,
    modal: false,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: true,
    acceptFirstMouse: true,
    hasShadow: true,
    thickFrame: false,
    backgroundColor: '#0e1622',
    width: 280,
    height: 72,
    ...(process.platform === 'darwin'
      ? { type: 'panel', hiddenInMissionControl: true }
      : {}),
    webPreferences: {
      session: shellSession(),
      preload: path.join(__dirname, 'autofill-overlay-preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  try {
    autofillWin.setMenuBarVisibility(false);
  } catch (_) {
    /* ignore */
  }
  try {
    autofillWin.setAlwaysOnTop(true, 'pop-up-menu');
  } catch (_) {
    /* ignore */
  }
  armAutofillClickThrough();
  const wc = autofillWin.webContents;
  attachKeyboardShortcuts(wc);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('before-mouse-event', (event, mouse) => {
    if (mouse.type === 'mouseDown' && mouse.button === 'left') {
      tryPickAutofillAtCursor(event, mouse, { x: 0, y: 0 });
    }
  });
  autofillWin.on('closed', () => {
    autofillWin = null;
    autofillOpen = false;
    autofillBounds = null;
    autofillItems = [];
  });
  wc.loadFile(path.join(__dirname, '../renderer/password-autofill-overlay.html'));
  return autofillWin;
}

function autofillOverlayContentBounds(offer) {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const field = offer?.bounds;
  if (!field || !Number.isFinite(field.x) || !Number.isFinite(field.width)) return null;
  const page = contentBounds();
  const count = Math.max(1, (offer.accounts || []).length);
  const height = 12 + count * 48;
  const width = Math.max(240, Math.min(420, Math.round(field.width)));
  let x = page.x + Math.round(field.x);
  let y = page.y + Math.round(field.bottom != null ? field.bottom : field.y + field.height);
  const [winW, winH] = mainWindow.getContentSize();
  if (x + width > winW - 8) x = Math.max(8, winW - width - 8);
  if (x < 8) x = 8;
  if (y + height > winH - 8) y = page.y + Math.round(field.y) - height - 4;
  if (y < 8) y = 8;
  return { x, y, width, height };
}

function showAutofillOverlay(offer) {
  if (!mainWindow || mainWindow.isDestroyed() || !offer) {
    hideAutofillOverlay();
    return false;
  }
  hideSuggestOverlay();
  const bounds = autofillOverlayContentBounds(offer);
  if (!bounds) {
    hideAutofillOverlay();
    return false;
  }
  autofillBounds = bounds;
  autofillItems = (offer.accounts || []).map((row) => ({
    id: row.id,
    username: row.username || '',
    origin: row.origin || offer.origin,
  }));
  autofillOpen = true;
  const win = ensureAutofillView();
  if (!win) return false;
  raiseAutofillOverlay();
  const wc = win.webContents;
  const send = () => {
    if (wc.isDestroyed()) return;
    wc.send('schai:autofill-render', {
      items: autofillItems,
      theme: loadConfig(userData()).chromeTheme === 'light' ? 'light' : 'dark',
    });
    raiseAutofillOverlay();
  };
  if (wc.isLoadingMainFrame?.()) wc.once('did-finish-load', send);
  else send();
  return true;
}

function autofillHitRects() {
  const rects = [];
  if (autofillBounds) {
    try {
      rects.push(suggestScreenBounds(autofillBounds));
    } catch (_) {
      /* ignore */
    }
  }
  if (autofillWin && !autofillWin.isDestroyed() && autofillWin.isVisible()) {
    try {
      rects.push(autofillWin.getBounds());
    } catch (_) {
      /* ignore */
    }
  }
  return rects;
}

function isPointOverAutofill(p) {
  return autofillHitRects().some((r) => pointInRect(p, r));
}

function autofillIndexAtPoint(p) {
  const rect = autofillHitRects().find((r) => pointInRect(p, r));
  if (!rect || !autofillItems.length) return -1;
  const pad = 6;
  const row = 48;
  return Math.max(
    0,
    Math.min(autofillItems.length - 1, Math.floor((p.y - rect.y - pad) / row))
  );
}

function autofillPointFromMouse(mouse, viewBounds) {
  const candidates = [];
  if (mouse && Number.isFinite(mouse.globalX) && Number.isFinite(mouse.globalY)) {
    candidates.push({ x: mouse.globalX, y: mouse.globalY });
  }
  try {
    const cursor = screen.getCursorScreenPoint();
    if (cursor) candidates.push(cursor);
  } catch (_) {
    /* ignore */
  }
  if (mouse && Number.isFinite(mouse.x) && Number.isFinite(mouse.y)) {
    if (autofillWin && !autofillWin.isDestroyed()) {
      try {
        const b = autofillWin.getBounds();
        candidates.push({ x: b.x + mouse.x, y: b.y + mouse.y });
      } catch (_) {
        /* ignore */
      }
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        const content = mainWindow.getContentBounds();
        candidates.push({
          x: content.x + (viewBounds?.x || 0) + mouse.x,
          y: content.y + (viewBounds?.y || 0) + mouse.y,
        });
      } catch (_) {
        /* ignore */
      }
    }
  }
  return candidates.find((p) => isPointOverAutofill(p)) || candidates[0] || null;
}

function fillLoginFieldsInPage(wc, cred) {
  if (!wc || wc.isDestroyed?.()) return Promise.resolve({ ok: false });
  try {
    return wc.executeJavaScript(fillLoginFieldsScript(cred), true);
  } catch (_) {
    return Promise.resolve({ ok: false });
  }
}

/** Origin страницы, куда сейчас смотрит вкладка (для сверки перед вставкой пароля). */
function webContentsOrigin(wc) {
  try {
    return new URL(String(wc?.getURL?.() || '')).origin;
  } catch (_) {
    return '';
  }
}

function schedulePageFill(wc, cred, expectedOrigin = '') {
  const payload = {
    username: String(cred?.username || ''),
    password: String(cred?.password || ''),
  };
  // Streamlit remounts widgets after the first input event and clears .value.
  // Аудит 18.10.2026: повторы идут до 6,5 с — за это время страница могла уйти на другой сайт.
  // Перед КАЖДОЙ вставкой сверяем origin с тем, для которого пароль сохранён.
  for (const ms of [0, 200, 600, 1200, 2200, 4000, 6500]) {
    setTimeout(() => {
      if (expectedOrigin && webContentsOrigin(wc) !== expectedOrigin) return;
      void fillLoginFieldsInPage(wc, payload);
    }, ms);
  }
}

function applyAutofillPick(accountId) {
  const offer = pendingAutofillOffer;
  if (!offer) return false;
  if (offer.tabId !== activeTabId || !passwordVault.isUnlocked(userData())) return false;
  const acc = (offer.accounts || []).find((row) => row.id === accountId);
  if (!acc) return false;
  // Только та вкладка, для которой показали предложение (без отката на активную) и только если она
  // всё ещё на том же сайте, что и сохранённый пароль (аудит 18.10.2026).
  const tab = tabs.get(offer.tabId);
  const wc = tab?.view?.webContents;
  if (!wc || wc.isDestroyed?.()) {
    clearAutofillOffer(offer.id);
    return false;
  }
  const expectedOrigin = (() => {
    try {
      return new URL(String(offer.origin || '')).origin;
    } catch (_) {
      return '';
    }
  })();
  if (expectedOrigin && webContentsOrigin(wc) !== expectedOrigin) {
    clearAutofillOffer(offer.id);
    return false;
  }
  const cred = {
    username: acc.username || '',
    password: acc.password || offer.password || '',
  };
  try {
    wc.send('schai:pw-do-fill', cred);
  } catch (_) {
    /* page-world fill below is the Streamlit path */
  }
  schedulePageFill(wc, cred, expectedOrigin);
  markAutofillDismissed(offer);
  clearAutofillOffer(offer.id);
  pushChatEvent({
    type: 'status',
    content: `Пароль подставлен для ${acc.username || 'аккаунта'} · ${offer.origin}`,
  });
  return true;
}

function tryPickAutofillAtCursor(event, mouse, viewBounds) {
  if (!autofillOpen || !autofillItems.length) return false;
  const p = autofillPointFromMouse(mouse, viewBounds);
  if (!p || !isPointOverAutofill(p)) return false;
  if (event && typeof event.preventDefault === 'function') {
    try {
      event.preventDefault();
    } catch (_) {
      /* ignore */
    }
  }
  const item = autofillItems[autofillIndexAtPoint(p)];
  if (!item) return false;
  return applyAutofillPick(item.id);
}

function ensureSuggestView() {
  const existing = suggestWin?.webContents;
  if (suggestWin && !suggestWin.isDestroyed() && existing && !existing.isDestroyed()) {
    return suggestWin;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  suggestWin = new BrowserWindow({
    parent: mainWindow,
    modal: false,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: true,
    acceptFirstMouse: true,
    hasShadow: true,
    thickFrame: false,
    backgroundColor: '#101012',
    width: 320,
    height: 80,
    ...(process.platform === 'darwin'
      ? { type: 'panel', hiddenInMissionControl: true }
      : {}),
    webPreferences: {
      session: shellSession(),
      preload: path.join(__dirname, 'suggest-overlay-preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  try {
    suggestWin.setMenuBarVisibility(false);
  } catch (_) {
    /* ignore */
  }
  try {
    suggestWin.setAlwaysOnTop(true, 'pop-up-menu');
  } catch (_) {
    /* ignore */
  }
  armSuggestClickThrough();
  const wc = suggestWin.webContents;
  attachKeyboardShortcuts(wc);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('before-mouse-event', (event, mouse) => {
    if (mouse.type === 'mouseDown' && mouse.button === 'left') {
      tryPickSuggestAtCursor(event, mouse, { x: 0, y: 0 });
    }
  });
  suggestWin.on('closed', () => {
    suggestWin = null;
    suggestOpen = false;
    suggestBounds = null;
    suggestItems = [];
  });
  wc.loadFile(path.join(__dirname, '../renderer/url-suggest-overlay.html'));
  return suggestWin;
}

function sanitizeSuggestItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 10).map((item) => ({
    title: String(item?.title || '').slice(0, 240),
    url: String(item?.url || '').slice(0, 2000),
    query: String(item?.query || '').slice(0, 240),
    kind: item?.kind === 'query' || item?.kind === 'bookmark' ? item.kind : 'history',
  }));
}

function showSuggestOverlay(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const items = sanitizeSuggestItems(payload?.items);
  if (!items.length) {
    hideSuggestOverlay();
    return false;
  }
  hideAutofillOverlay();
  const [winW, winH] = mainWindow.getContentSize();
  const x = Math.max(0, Math.round(Number(payload?.bounds?.x) || 0));
  const y = Math.max(0, Math.round(Number(payload?.bounds?.y) || 0));
  const width = Math.max(160, Math.min(winW, Math.round(Number(payload?.bounds?.width) || 320)));
  let height = Math.max(48, Math.min(480, Math.round(Number(payload?.bounds?.height) || 120)));
  if (y + height > winH) height = Math.max(48, winH - y);
  suggestBounds = { x, y, width, height };
  suggestItems = items;
  suggestOpen = true;
  const win = ensureSuggestView();
  if (!win) return false;
  raiseSuggestOverlay();
  const wc = win.webContents;
  const send = () => {
    if (wc.isDestroyed()) return;
    wc.send('schai:suggest-render', {
      items,
      index: Number.isFinite(payload?.index) ? payload.index : -1,
      theme: payload?.theme === 'light' ? 'light' : 'dark',
    });
    raiseSuggestOverlay();
  };
  if (wc.isLoadingMainFrame?.()) wc.once('did-finish-load', send);
  else send();
  return true;
}

function isSuggestSender(event) {
  return !!(suggestWin && !suggestWin.isDestroyed() && event?.sender && event.sender === suggestWin.webContents);
}

function clampDevToolsHeight(height, availableHeight = contentBounds().height) {
  const max = Math.max(DEVTOOLS_MIN_HEIGHT, availableHeight - 160);
  return Math.round(Math.min(max, Math.max(DEVTOOLS_MIN_HEIGHT, Number(height) || 360)));
}

function ensureDevToolsView() {
  const existingWc = devtoolsView?.webContents;
  if (devtoolsView && existingWc && !existingWc.isDestroyed()) return devtoolsView;
  devtoolsView = new WebContentsView({
    webPreferences: {
      session: shellSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.contentView.addChildView(devtoolsView);
  devtoolsView.setVisible(false);
  // Paste/copy and F12 must work while focus is inside the docked DevTools view.
  attachKeyboardShortcuts(devtoolsView.webContents);
  return devtoolsView;
}

function resetDevToolsState() {
  devtoolsOpen = false;
  devtoolsTabId = null;
  const host = devtoolsView;
  devtoolsView = null;
  if (host) {
    mainWindow?.contentView.removeChildView(host);
    if (!host.webContents.isDestroyed()) host.webContents.close();
  }
  layout();
  emitState();
}

function closeDevTools() {
  const owner = tabs.get(devtoolsTabId)?.view?.webContents;
  devtoolsTabId = null;
  try {
    if (owner && !owner.isDestroyed()) owner.closeDevTools();
  } finally {
    resetDevToolsState();
  }
}

function refreshDevToolsHostBounds() {
  const wc = devtoolsView?.webContents;
  if (!devtoolsOpen || !devtoolsView || !wc || wc.isDestroyed()) return;
  layout();
  // Chromium often keeps an empty DevTools viewport until bounds are nudged
  // after setDevToolsWebContents / openDevTools.
  try {
    const b = devtoolsView.getBounds();
    if (b.width > 2 && b.height > 2) {
      devtoolsView.setBounds({ ...b, height: b.height - 1 });
      devtoolsView.setBounds(b);
    }
  } catch (_) {
    /* ignore */
  }
  emitState();
}

function openDevToolsForTab(tab, context = {}) {
  const wc = tab?.view?.webContents;
  if (!wc || wc.isDestroyed() || tab.isNtp || tab.isSystemAgent) return false;
  if (devtoolsOpen && devtoolsTabId !== tab.id) closeDevTools();
  try {
    const reopen = !devtoolsOpen || devtoolsTabId !== tab.id;
    if (reopen) {
      const host = ensureDevToolsView();
      wc.setDevToolsWebContents(host.webContents);
      devtoolsOpen = true;
      devtoolsTabId = tab.id;
      layout();
      wc.openDevTools({ mode: 'detach', activate: true });
    } else {
      devtoolsOpen = true;
      devtoolsTabId = tab.id;
      refreshDevToolsHostBounds();
    }
    const x = Number(context.clientX);
    const y = Number(context.clientY);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      setTimeout(() => {
        if (!wc.isDestroyed()) wc.inspectElement(Math.round(x), Math.round(y));
      }, 80);
    }
    emitState();
    return true;
  } catch (err) {
    resetDevToolsState();
    pushChatEvent({ type: 'status', content: `DevTools: ${err.message || err}` });
    return false;
  }
}

function toggleDevToolsForTab(tab) {
  if (devtoolsOpen && devtoolsTabId === tab?.id) {
    closeDevTools();
    return false;
  }
  return openDevToolsForTab(tab);
}

function broadcastBookmarks() {
  const items = browserData.listBookmarks(userData());
  if (mainWindow) mainWindow.webContents.send('schai:bookmarks-updated', items);
  for (const tab of tabs.values()) {
    if (tab.isNtp && tab.view?.webContents && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.send('schai:bookmarks-updated', items);
    }
  }
}

// Calling native view setters even with identical values can invalidate the
// macOS compositing surface during a live resize. Size before revealing a tab.
function placeView(view, visible, bounds) {
  if (visible) {
    const old = view.getBounds();
    if (old.x !== bounds.x || old.y !== bounds.y ||
        old.width !== bounds.width || old.height !== bounds.height) view.setBounds(bounds);
  }
  if (view.getVisible() !== visible) view.setVisible(visible);
}

function layout() {
  if (!mainWindow) return;
  const bounds = contentBounds();
  const owner = devtoolsOpen ? tabs.get(devtoolsTabId) : null;
  const devtoolsWc = devtoolsView?.webContents;
  const devtoolsAlive = !!(devtoolsWc && !devtoolsWc.isDestroyed());
  const showDevTools =
    !!owner &&
    owner.id === activeTabId &&
    htmlFullscreenTabId !== activeTabId &&
    uiOverlay !== 'menu' &&
    uiOverlay !== 'panel' &&
    devtoolsAlive;
  const dockHeight = showDevTools ? clampDevToolsHeight(devtoolsHeight, bounds.height) : 0;
  if (showDevTools && dockHeight !== devtoolsHeight) {
    // Keep stored height in sync with what actually fits the window.
    devtoolsHeight = dockHeight;
  }
  const pageBounds = showDevTools
    ? {
        ...bounds,
        height: Math.max(120, bounds.height - dockHeight - DEVTOOLS_SPLITTER_HEIGHT),
      }
    : bounds;
  const splitterY = bounds.y + pageBounds.height;
  for (const tab of tabs.values()) {
    if (!tab?.view) continue;
    const isActive = tab.id === activeTabId;
    // Settings/history panels: keep the page visible — contentBounds() already
    // shifts it to the right of the HTML panel (no full-window dim).
    // text-prompt modal still needs the page hidden so the dialog is clickable.
    // Native menus (⋮ / +) never use uiOverlay.
    const show =
      isActive &&
      uiOverlay !== 'menu' &&
      uiOverlay !== 'prompt';
    try {
      placeView(tab.view, show, pageBounds);
    } catch {
      /* tab view may be mid-destroy */
    }
  }
  if (extensionPanelView) {
    const wc = extensionPanelView.webContents;
    const alive = !!(wc && !wc.isDestroyed());
    const showExt =
      extensionPanelVisible &&
      alive &&
      htmlFullscreenTabId !== activeTabId &&
      uiOverlay !== 'prompt';
    try {
      placeView(extensionPanelView, !!showExt, showExt && extensionPanelBounds());
    } catch {
      /* view mid-destroy */
    }
  }
  layoutAgentPanelView();
  if (devtoolsAlive) {
    try {
      devtoolsView.setVisible(!!showDevTools);
      if (showDevTools) {
        devtoolsView.setBounds({
          x: bounds.x,
          y: splitterY + DEVTOOLS_SPLITTER_HEIGHT,
          width: bounds.width,
          height: dockHeight,
        });
        devtoolsLayout = {
          x: bounds.x,
          y: splitterY,
          width: bounds.width,
          height: dockHeight,
          splitter: DEVTOOLS_SPLITTER_HEIGHT,
        };
      } else {
        devtoolsLayout = null;
      }
    } catch {
      devtoolsLayout = null;
    }
  } else {
    devtoolsLayout = null;
  }
  raiseSuggestOverlay();
  hideAutofillOverlay();
}

function schaiTabIcon() {
  try {
    return pathToFileURL(path.join(__dirname, '../renderer/assets/logo.png')).href;
  } catch {
    return '';
  }
}

function messagesTabIcon() {
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#3cc8b4" d="M4 4h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-4 3v-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2 4v2h12V8H6zm0 4v2h8v-2H6z"/></svg>'
    )
  );
}

function parseUnreadFromTitle(title) {
  const t = String(title || '').trim();
  let m = t.match(/^\((\d{1,3})\)/);
  if (m) return Number(m[1]);
  m = t.match(/^(\d{1,3})\s*[·•|—\-]/);
  if (m) return Number(m[1]);
  m = t.match(/(\d{1,3})\s*(непрочит|unread|new|нов)/i);
  if (m) return Number(m[1]);
  return 0;
}

function syncMessagesUnreadFromTab(tab) {
  if (!tab?.isMessages) return;
  const raw = tab.view?.webContents?.getTitle?.() || tab.title || '';
  messagesUnread = parseUnreadFromTitle(raw);
}

function tabCollapseKey(tab) {
  if (!tab?.isHome) return '';
  return 'home';
}

function readCollapsedTabIds() {
  const raw = loadConfig(userData()).collapsedTabIds;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((id) => String(id || '').trim()).filter(Boolean))];
}

function tabIsCollapsed(tab) {
  if (!tab) return false;
  const ids = readCollapsedTabIds();
  const key = tabCollapseKey(tab);
  return !!(key && (ids.includes(key) || ids.includes(String(tab.id))));
}

function persistCollapsedTabIds() {
  const ids = [...tabs.values()]
    .filter((item) => item.collapsed)
    .map((item) => tabCollapseKey(item))
    .filter(Boolean);
  saveConfig(userData(), { collapsedTabIds: [...new Set(ids)] });
}

function setTabCollapsed(id, collapsed) {
  const tab = tabs.get(id);
  if (!tab || !tab.isHome) return false;
  tab.collapsed = !!collapsed;
  persistCollapsedTabIds();
  emitState();
  return tab.collapsed;
}

function toggleTabCollapsed(id) {
  const tab = tabs.get(id);
  if (!tab) return false;
  return setTabCollapsed(id, !tab.collapsed);
}

function listTabsPublic() {
  return [...tabs.values()].map((t) => ({
    id: t.id,
    title: t.customTitle || t.title,
    customTitle: t.customTitle || '',
    url: t.url,
    // Schai home / NTP icons are resolved in renderer (assets/logo.png)
    favicon: t.isNtp || t.isHome || t.isSystemAgent || t.isMessages ? '' : t.favicon || '',
    loading: !!t.loading,
    isHome: !!t.isHome,
    isNtp: !!t.isNtp,
    isSystemAgent: !!t.isSystemAgent,
    isMessages: !!t.isMessages,
    isIncognito: !!t.isIncognito,
    isMask: !!t.isMask,
    collapsed: !!(t.isHome && t.collapsed),
    active: t.id === activeTabId,
  }));
}

function publicStateExtras(cfg) {
  const tokens = loadTokens(userData());
  return {
    workspace: cfg.workspace,
    signedInToSchai: !!tokens?.access_token,
    authed: !!(tokens?.access_token || tokens?.api_key || cfg.profileAvatar || cfg.profileName),
    authEmail: tokens?.email || cfg.authEmail || '',
    model: cfg.model || 'schai-gpt',
    showBookmarksBar: cfg.showBookmarksBar !== false,
    tabsLayout: cfg.tabsLayout === 'full' ? 'full' : 'compact',
    bookmarks: browserData.listBookmarks(userData()),
    toolbarExtensions: (() => {
      const schaiVpnBtn = {
        id: 'schai-vpn',
        chromeId: 'schai-vpn',
        name: 'Schai VPN',
        icon:
          'data:image/svg+xml,' +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#3cc8b4" d="M12 2 4 5v6c0 5.25 3.4 10.15 8 11.35C16.6 21.15 20 16.25 20 11V5l-8-3zm0 2.2 6 2.25V11c0 4.1-2.55 7.9-6 9.05C8.55 18.9 6 15.1 6 11V6.45l6-2.25z"/><path fill="#3cc8b4" d="M11 14.5 8.5 12l-1.4 1.4L11 17.3l6-6-1.4-1.4z"/></svg>'
          ),
        hasPopup: true,
        pinned: true,
        isVpn: true,
      };
      try {
        const real = extensionToolbar
          .listToolbarExtensions(
            extensionsManager.listRegistryItems(userData()),
            webSession()
          )
          .filter((e) => !e.isVpn && !/browsec/i.test(String(e.name || '')));
        return [schaiVpnBtn, ...real];
      } catch {
        return [schaiVpnBtn];
      }
    })(),
    chromeHeight: chromeHeight(),
    searchEngine: SEARCH_ENGINES[cfg.searchEngine] !== undefined ? cfg.searchEngine : 'yandex',
    profileAvatar: cfg.profileAvatar || '',
    profileUrl: cfg.profileUrl || PROFILE_URL,
    profileName: cfg.profileName || tokens?.email || cfg.authEmail || '',
    vault: passwordVault.status(userData()),
    passwordsHttpsOnly: cfg.passwordsHttpsOnly !== false,
    safeBrowsing: cfg.safeBrowsing !== false,
    adblock: cfg.adblock === true,
    chromeTheme: cfg.chromeTheme === 'light' ? 'light' : 'dark',
    httpsFirst: cfg.httpsFirst !== false,
    siteException: isSiteExcepted(hostOfUrl(activeTab()?.url || ''), cfg),
    notificationsEnabled: (() => {
      const tab = activeTab();
      if (!tab || tab.isIncognito || tab.isNtp || tab.isSystemAgent) return false;
      const url = String(tab.url || '');
      if (!/^https?:/i.test(url)) return false;
      if (notificationPermissions?.get?.(url) === 'denied') return false;
      let host = '';
      try {
        host = new URL(url).hostname;
      } catch {
        host = '';
      }
      if (/schai\.ru$/i.test(host)) return true;
      const origin = originOf(url);
      return (notificationPermissions?.list?.() || []).some(
        (row) => row.origin === origin && row.permission !== 'denied'
      );
    })(),
    pageLang: (() => {
      const tab = activeTab();
      if (!tab?.pageLang) return null;
      if (pendingPasswordOffer && pendingPasswordOffer.tabId === tab.id) return null;
      if (pendingAutofillOffer && pendingAutofillOffer.tabId === tab.id) return null;
      if (isTranslateDismissed(tab.url || '')) return null;
      return tab.pageLang;
    })(),
    translateDismissed: isTranslateDismissed(activeTab()?.url || ''),
    passwordOffer: (() => {
      const offer = pendingPasswordOffer;
      const tab = activeTab();
      if (!offer || !tab || offer.tabId !== tab.id) return null;
      return {
        id: offer.id,
        origin: offer.origin,
        username: offer.username,
        mode: offer.mode,
        reason: offer.reason || '',
      };
    })(),
    autofillOffer: publicAutofillOffer(
      pendingAutofillOffer && pendingAutofillOffer.tabId === activeTab()?.id
        ? pendingAutofillOffer
        : null
    ),
    downloadShelf: listDownloadShelf(),
    downloadShelfCollapsed,
    isIncognito: !!activeTab()?.isIncognito,
    isMask: !!activeTab()?.isMask,
    maskModules: activeTab()?.isMask ? activeTab()?.maskModules || [] : [],
    isSystemAgent: !!activeTab()?.isSystemAgent,
    isMessages: !!activeTab()?.isMessages,
    messagesUnread: Math.max(0, Number(messagesUnread) || 0),
    agentWidth,
    panelWidth,
    agentPagePermission: !agentPageControlUserOff(),
    agentPageControl: agentPanelFailure && shouldReserveAgentSlot() && !extensionPanelVisible
      ? !agentPageControlUserOff() : agentPageControlEnabled(),
    agentActing: {
      count: agentPageActionLog.count,
      lastAction: agentPageActionLog.lastAction,
      lastUrl: agentPageActionLog.lastUrl,
      lastAt: agentPageActionLog.lastAt,
    },
    devtoolsOpen: devtoolsOpen && devtoolsTabId === activeTabId,
    devtoolsVisible:
      devtoolsOpen && devtoolsTabId === activeTabId && uiOverlay !== 'menu',
    devtoolsHeight,
    devtoolsLayout,
    zoomFactor: activeZoomFactor(),
    maximized: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
  };
}

function liveWebContents(tab) {
  const wc = tab?.view?.webContents;
  if (!wc || wc.isDestroyed?.()) return null;
  return wc;
}

function snapshotTabUrl(tab) {
  try {
    const wc = liveWebContents(tab);
    const live = String(wc?.getURL?.() || '').trim();
    if (live && live !== 'about:blank') return live;
  } catch (_) {
    /* ignore */
  }
  return String(tab?.pendingUrl || tab?.url || '').trim();
}

/** Guest views die with the opener. Rebuild an independent WebContents. */
function resurrectTabView(tab, url) {
  if (!tab || !mainWindow || mainWindow.isDestroyed()) return false;
  if (tab._closing || tab._resurrecting) return false;
  const target = String(url || snapshotTabUrl(tab) || '').trim();
  if (!target || !/^https?:/i.test(target)) {
    markTabLoadStopped(tab);
    return false;
  }
  tab._resurrecting = true;
  tab._replacing = true;
  try {
    try {
      if (tab.view) mainWindow.contentView.removeChildView(tab.view);
    } catch (_) {
      /* already detached */
    }
    try {
      const old = tab.view?.webContents;
      if (old && !old.isDestroyed?.()) old.close();
    } catch (_) {
      /* ignore */
    }
    const view = makeTabView({
      incognito: !!tab.isIncognito,
      mask: !!tab.isMask,
      maskPartitionId: tab.maskPartitionId,
      maskProfileArg: tab.maskProfileArg,
    });
    tab.view = view;
    tab.isPopup = false;
    tab.openerTabId = null;
    mainWindow.contentView.addChildView(view);
    attachTabEvents(tab);
    markTabLoadStopped(tab);
    try {
      void view.webContents.loadURL(target);
    } catch (_) {
      /* ignore */
    }
    layout();
    emitState();
    return true;
  } finally {
    tab._replacing = false;
    tab._resurrecting = false;
  }
}

function detachOpenerChildren(openerId) {
  const orphans = [];
  for (const child of tabs.values()) {
    if (!child || child.openerTabId !== openerId) continue;
    orphans.push({ child, url: snapshotTabUrl(child) });
    child.openerTabId = null;
  }
  return orphans;
}

let emitStateAt = 0;
let emitStateTimer = null;
function emitState() {
  const now = Date.now();
  if (now - emitStateAt >= 80) {
    emitStateAt = now;
    flushEmitState();
    return;
  }
  if (!emitStateTimer) {
    emitStateTimer = setTimeout(() => {
      emitStateTimer = null;
      emitStateAt = Date.now();
      flushEmitState();
    }, 80);
  }
}

function flushEmitState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const active = tabs.get(activeTabId);
  const cfg = peekConfig();
  const state = {
    tabs: listTabsPublic(),
    activeTabId,
    agentOpen,
    webAgentPanel: shouldShowAgentPanelView(),
    agentPanelFailure,
    extensionSlot: extensionPanelVisible,
    extensionSlotUrl: extensionPanelVisible ? extensionPanelUrl : '',
    activeUrl: active?.isNtp
      ? 'schai://newtab'
      : active?.isSystemAgent
        ? 'schai://agent'
        : active?.isMessages
          ? active?.url || MESSAGES_URL
          : active?.url || '',
    activeTitle: active?.title || '',
    canGoBack: false,
    canGoForward: false,
    ...publicStateExtras(cfg),
  };
  const wc = liveWebContents(active);
  if (wc && !active.isNtp && !active.isSystemAgent) {
    try {
      const history = wc.navigationHistory;
      if (history) {
        state.canGoBack = !!history.canGoBack?.();
        state.canGoForward = !!history.canGoForward?.();
      }
    } catch (_) {
      /* webContents mid-destroy */
    }
  }
  try {
    if (!mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('schai:state', state);
    }
  } catch (_) {
    /* ignore */
  }
  syncAgentPageHighlight();
}

/**
 * Подсветка страницы, с которой работает агент (16.10.2026, «как в Claude»): пока панель агента
 * открыта, вкладка, на которую он смотрит (закреплённая задачей или активная), светится по краю.
 */
let agentHighlightWc = null;
function agentHighlightTarget() {
  if (!agentOpen || !shouldShowAgentPanelView()) return null;
  const wc = pageControlWebContents();
  if (!wc || wc.isDestroyed?.()) return null;
  return /^https?:/i.test(String(wc.getURL?.() || '')) ? wc : null;
}
function syncAgentPageHighlight() {
  let next = null;
  try {
    next = agentHighlightTarget();
  } catch (_) {
    next = null;
  }
  if (next === agentHighlightWc) return;
  const prev = agentHighlightWc;
  agentHighlightWc = next;
  if (prev && !prev.isDestroyed?.()) void setAgentAttached(prev, false);
  if (next) void setAgentAttached(next, true);
}

/** Chrome "me" identity must never be taken from browsed page DOM/meta. */
let lastAuthProfileRefreshAt = 0;
const AUTH_PROFILE_REFRESH_MIN_MS = 15_000;

/**
 * Refresh desktop chrome avatar/name from authenticated session / API only.
 * Do not scrape og:image or profile page images — viewing /user/... must not
 * overwrite the logged-in user's chip.
 */
async function maybeRefreshProfileFromAuth(tab) {
  if (!tab || tab.isNtp || tab.isIncognito || tab.isMask || !tab.url) return;
  let host = '';
  try {
    host = new URL(tab.url).hostname;
  } catch {
    return;
  }
  if (!/(^|\.)schai\.ru$/i.test(host)) return;
  if (/\/login/i.test(tab.url) && !loadTokens(userData())?.access_token) {
    try {
      const cookies = await webSession().cookies.get({ url: 'https://schai.ru' });
      const hasSession = cookies.some(
        (c) => /session|token|auth|sid|jwt|login/i.test(c.name) && c.value
      );
      if (!hasSession) return;
    } catch {
      return;
    }
  }

  const before = loadConfig(userData());
  // Drop poisoned links from older scrape logic (public user pages as "my" profile).
  if (before.profileUrl && /\/(?:u|user)\//i.test(String(before.profileUrl))) {
    saveConfig(userData(), { profileUrl: PROFILE_URL });
  } else if (!before.profileUrl) {
    saveConfig(userData(), { profileUrl: PROFILE_URL });
  }

  const tokens = loadTokens(userData());
  const authUid = tokens?.user_id || userIdFromJwt(tokens?.access_token) || '';
  if (migrateStaleProfileAvatar(userData(), authUid)) {
    emitState();
  }
  if (!tokens?.access_token && !tokens?.api_key) return;

  const now = Date.now();
  const onOwnProfile = /schai\.ru\/profile\/?(\?|#|$)/i.test(String(tab.url || ''));
  const missingAvatar = !String(loadConfig(userData()).profileAvatar || '').trim();
  if (
    now - lastAuthProfileRefreshAt < AUTH_PROFILE_REFRESH_MIN_MS &&
    !(onOwnProfile && missingAvatar)
  ) {
    const cfg = loadConfig(userData());
    if ((cfg.profileUrl || '') !== (before.profileUrl || '')) emitState();
    return;
  }
  lastAuthProfileRefreshAt = now;

  try {
    await getUsageSnapshot(userData());
  } catch {
    /* keep last known auth identity */
  }

  const after = loadConfig(userData());
  if (
    (after.profileAvatar || '') !== (before.profileAvatar || '') ||
    (after.profileName || '') !== (before.profileName || '') ||
    (after.profileUrl || '') !== (before.profileUrl || '')
  ) {
    emitState();
  }
}

function senderTab(event) {
  const wc = event?.sender;
  if (!wc) return null;
  for (const tab of tabs.values()) {
    if (tab.view?.webContents === wc) return tab;
  }
  return null;
}

function translateDismissKey(url) {
  return translateSiteKey(url);
}

function isTranslateDismissed(url) {
  if (isNeverTranslateHost(url)) return true;
  const list = loadConfig(userData()).neverTranslateOrigins || [];
  return listHasTranslateDismiss(list, url);
}

function rememberNeverTranslate(url) {
  const cfg = loadConfig(userData());
  const { key, list } = addTranslateDismiss(cfg.neverTranslateOrigins || [], url);
  if (!key) return '';
  saveConfig(userData(), { neverTranslateOrigins: list });
  return key;
}

function passwordPromptBlocksTranslate(tab) {
  if (!tab) return false;
  if (pendingPasswordOffer && pendingPasswordOffer.tabId === tab.id) return true;
  if (pendingAutofillOffer && pendingAutofillOffer.tabId === tab.id) return true;
  return false;
}

function applyPageLangHint(tab, detected, pageUrl) {
  if (!tab || !detected?.foreign || !detected.lang) return false;
  const url = pageUrl || tab.url || '';
  if (passwordPromptBlocksTranslate(tab)) return false;
  if (isTranslateDismissed(url) || isNeverTranslateHost(url)) return false;
  if (detected.source === 'login' || detected.source === 'shell' || detected.source === 'ui') {
    return false;
  }
  tab.pageLang = {
    lang: detected.lang,
    name: detected.name || langName(detected.lang),
    source: detected.source || '',
  };
  emitState();
  layout();
  return true;
}

async function probeTabLanguage(tab) {
  const wc = liveWebContents(tab);
  if (!wc || tab.isNtp || tab.isSystemAgent || tab.isHome) return;
  const url = wc.getURL?.() || tab.url || '';
  if (!/^https?:/i.test(url) || isTranslateHost(url)) return;
  if (isTranslateDismissed(url)) {
    if (tab.pageLang) {
      tab.pageLang = null;
      emitState();
    }
    return;
  }
  const hostHint = hintFromUrl(url);
  if (hostHint.foreign && !tab.pageLang) applyPageLangHint(tab, hostHint, url);
  try {
    const signals = await wc.executeJavaScript(collectPageLangSignalsSource(), true);
    const detected = detectPageLanguage(signals || {});
    if (signals?.hasLoginForm) offerAutofillFromVault(tab);
    if (detected.foreign) applyPageLangHint(tab, detected, url);
    else if (tab.pageLang && (isRussian(detected.lang) || detected.source === 'ui' || detected.source === 'login' || detected.source === 'shell')) {
      tab.pageLang = null;
      emitState();
    }
  } catch (_) {
    /* page gone */
  }
}

function hostOfUrl(url) {
  try {
    return new URL(String(url || '')).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function siteKeyOfHost(host) {
  const h = String(host || '')
    .replace(/^www\./, '')
    .toLowerCase();
  if (!h) return '';
  try {
    return passwordVault.registrableDomain(h) || h;
  } catch {
    return h;
  }
}

function isSiteExcepted(host, cfg = loadConfig(userData())) {
  const h = String(host || '')
    .replace(/^www\./, '')
    .toLowerCase();
  if (!h) return false;
  const eTld = siteKeyOfHost(h);
  const lists = [...(cfg.adblockExceptions || []), ...(cfg.httpsFirstExceptions || [])];
  return lists.some((raw) => {
    const s = String(raw || '')
      .replace(/^www\./, '')
      .toLowerCase();
    return !!s && (h === s || eTld === s || h.endsWith('.' + s));
  });
}

function tabByWebContentsId(id) {
  if (id == null) return null;
  for (const tab of tabs.values()) {
    try {
      if (tab.view?.webContents?.id === id) return tab;
    } catch (_) {
      /* ignore */
    }
  }
  return null;
}

function persistSiteException(host) {
  const key = siteKeyOfHost(host);
  if (!key) return '';
  const cfg = loadConfig(userData());
  const adb = Array.isArray(cfg.adblockExceptions) ? [...cfg.adblockExceptions] : [];
  const https = Array.isArray(cfg.httpsFirstExceptions) ? [...cfg.httpsFirstExceptions] : [];
  if (!adb.includes(key)) adb.push(key);
  if (!https.includes(key)) https.push(key);
  saveConfig(userData(), { adblockExceptions: adb, httpsFirstExceptions: https });
  return key;
}

const checkoutOfferAsked = new Set();
const checkout405Sessions = new WeakSet();
let externalProtocolSeq = 0;
const pendingExternalProtocol = new Map();

const externalProtocolRecent = new Map();

/** Trail of app links (claude://, tg://…) in userData/external-protocol.log; e2e reads it. */
function externalProtocolLog(event, data = {}) {
  try {
    const file = path.join(userData(), 'external-protocol.log');
    try {
      if (fs.statSync(file).size > 200000) fs.writeFileSync(file, '');
    } catch (_) {
      /* first write */
    }
    fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), event, ...data }).slice(0, 1000)}\n`);
  } catch (_) {
    /* ignore */
  }
}

async function promptOpenExternalProtocol({ url, pageUrl, source = '' }) {
  const target = String(url || '').trim();
  if (!externalProtocol.isExternalAppProtocol(target)) return { ok: false };
  // will-navigate, will-frame-navigate and did-fail-load can all see the same link — once.
  const now = Date.now();
  for (const [k, t] of externalProtocolRecent) if (now - t > 5000) externalProtocolRecent.delete(k);
  if (externalProtocolRecent.has(target)) return { ok: true, deduped: true };
  externalProtocolRecent.set(target, now);
  const origin = safeHttpOrigin(pageUrl) || safeHttpOrigin(String(pageUrl || ''));
  const scheme = externalProtocol.schemeOf(target);
  if (process.env.SCHAI_E2E_EXTERNAL_PROTOCOL === 'allow') {
    // e2e: no dialog, nothing launched — only the trail.
    externalProtocolLog('would-open', { scheme, source, host: hostOfUrl(pageUrl) || '', url: target.slice(0, 200) });
    return { ok: true, opened: false, test: true };
  }
  if (externalProtocol.isAllowed(userData(), loadConfig, origin, target)) {
    externalProtocolLog('open', { scheme, source, host: hostOfUrl(pageUrl) || '', url: target.slice(0, 200), remembered: true });
    try {
      await shell.openExternal(target);
      return { ok: true, opened: true };
    } catch (err) {
      pushChatEvent({
        type: 'status',
        content: `Не удалось открыть приложение: ${err?.message || err}`,
      });
      return { ok: false, error: String(err?.message || err) };
    }
  }
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  const id = `ext-${++externalProtocolSeq}`;
  externalProtocolLog('ask', { scheme, source, host: hostOfUrl(pageUrl) || '', url: target.slice(0, 200) });
  return new Promise((resolve) => {
    pendingExternalProtocol.set(id, resolve);
    mainWindow.webContents.send('schai:external-protocol', {
      id,
      url: target,
      origin,
      scheme,
      appName: externalProtocol.appLabelForScheme(scheme),
      siteLabel: origin || hostOfUrl(pageUrl) || 'сайт',
    });
    setTimeout(() => {
      if (!pendingExternalProtocol.has(id)) return;
      pendingExternalProtocol.delete(id);
      resolve({ ok: false, timeout: true });
    }, 120000);
  });
}

function sendCheckoutDialog(host, url, reason) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('schai:checkout-exception', {
    host,
    url,
    reason: reason || '405',
  });
}

function sendCheckoutHint(host, url) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('schai:checkout-hint', { host, url });
}

function maybeOfferCheckout405(details) {
  if (!isHttp405Status(details?.statusCode)) return;
  const type = String(details.resourceType || '');
  const url = String(details.url || '');
  const host = hostOfUrl(url) || hostOfRequest(url);
  if (!host || checkoutOfferAsked.has(host)) return;
  if (isSiteExcepted(host)) return;
  const tab = tabByWebContentsId(details.webContentsId) || activeTab();
  if (!tab || tab.isNtp || tab.isSystemAgent || tab.isHome) return;
  const checkout = type === 'mainFrame' || looksLikeCheckoutUrl(url) || isPaymentHost(hostOfRequest(url));
  if (!checkout) return;
  if (type === 'mainFrame') {
    checkoutOfferAsked.add(host);
    sendCheckoutDialog(host, url, '405');
    return;
  }
  sendCheckoutHint(host, url);
}

function attachCheckoutGuard(ses) {
  if (!ses || checkout405Sessions.has(ses)) return;
  checkout405Sessions.add(ses);
  try {
    ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      try {
        maybeOfferCheckout405(details);
      } catch (_) {
        /* ignore */
      }
      callback({});
    });
  } catch (_) {
    checkout405Sessions.delete(ses);
  }
}

function offerOfflineDialog(tab, info = {}) {
  if (!tab || tab.isNtp || tab.isSystemAgent || tab.isHome) return;
  if (tab.id !== activeTabId) return;
  const url = String(info.url || tab.url || '');
  const key = url || String(info.errorCode || 'offline');
  if (tab.offlineDialogFor === key) return;
  tab.offlineDialogFor = key;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:offline', {
      url,
      host: hostOfUrl(url),
      errorCode: info.errorCode || 0,
      errorDescription: String(info.errorDescription || ''),
    });
  }
}

function loadYandexAccountSyncInTab(tab, url) {
  const wc = liveWebContents(tab);
  if (!wc || !isYandexAccountSyncUrl(url)) return false;
  try {
    void wc.loadURL(url);
    return true;
  } catch (_) {
    return false;
  }
}

function foldYandexAccountSyncIntoOpener(popupTab, url) {
  const opener = popupTab?.openerTabId ? tabs.get(popupTab.openerTabId) : null;
  if (loadYandexAccountSyncInTab(opener, url)) return true;
  const current = activeTab();
  if (current && current.id !== popupTab?.id) {
    return loadYandexAccountSyncInTab(current, url);
  }
  return false;
}

async function translateAndShowSelection(tab, text) {
  const result = await translateSelectionText(text);
  const wc = liveWebContents(tab);
  if (wc) {
    try {
      wc.send('schai:selection-translated', result);
    } catch (_) {
      /* ignore */
    }
  }
  if (!result.ok && result.fallbackUrl) {
    void createTab(result.fallbackUrl, { activate: true });
  }
  return result;
}

async function translateSelectionText(text) {
  const q = String(text || '').trim().slice(0, 4000);
  if (!q) return { ok: false };
  const endpoint =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t&q=' +
    encodeURIComponent(q);
  try {
    const res = await net.fetch(endpoint);
    if (!res.ok) throw new Error('http-' + res.status);
    const json = await res.json();
    const dst = (Array.isArray(json?.[0]) ? json[0] : []).map((row) => row?.[0] || '').join('');
    if (!dst) throw new Error('empty');
    return { ok: true, src: q, dst };
  } catch (err) {
    return {
      ok: false,
      src: q,
      error: 'Откройте переводчик — быстрый перевод недоступен',
      fallbackUrl: translateSelectedUrl(q, loadConfig(userData()).searchEngine === 'google' ? 'google' : 'yandex'),
    };
  }
}

function isMainFrameIpc(event) {
  try {
    const frame = event?.senderFrame;
    if (!frame) return true;
    const main = event.sender?.mainFrame;
    if (main) return frame === main;
    return !frame.parent;
  } catch {
    return true;
  }
}

function safeHttpOrigin(url, { httpsOnly = false } = {}) {
  try {
    const u = new URL(url);
    if (httpsOnly) {
      if (u.protocol !== 'https:') return '';
    } else if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return '';
    }
    return u.origin;
  } catch {
    return '';
  }
}

function passwordOrigin(url) {
  const cfg = loadConfig(userData());
  const origin = safeHttpOrigin(url, { httpsOnly: cfg.passwordsHttpsOnly !== false });
  if (origin && allowedInsecureOrigins.has(origin)) return '';
  return origin;
}

function blockedPageFile() {
  return path.join(__dirname, '../renderer/blocked.html');
}

function showBlockedInterstitial(tab, url, verdict) {
  if (!tab) return false;
  const target = String(url || '');
  tab.blockedTarget = target;
  tab.blockedVerdict = verdict || {};
  tab.pageLang = null;
  tab.url = `schai://blocked?u=${encodeURIComponent(target)}`;
  tab.title = 'Сайт заблокирован';
  const wc = liveWebContents(tab);
  if (!wc) return false;
  try {
    wc.loadFile(blockedPageFile(), {
      query: {
        u: target,
        reasons: (verdict?.reasons || []).filter(Boolean).join('|'),
        source: verdict?.source || 'local',
      },
    });
  } catch (_) {
    return false;
  }
  emitState();
  return true;
}

function listDownloadShelf() {
  const items = [];
  for (const [id, row] of liveDownloads) {
    if (row.dismissed) continue;
    items.push({
      id,
      filename: row.filename,
      url: row.url,
      path: row.path,
      received: row.received,
      total: row.total,
      state: row.state,
      paused: !!row.paused,
      finished: row.finished,
      canPause: row.state === 'progressing' && !row.finished,
    });
  }
  return items;
}

function emitDownloadShelf() {
  const items = listDownloadShelf();
  const height = items.length && !downloadShelfCollapsed ? DOWNLOAD_SHELF_HEIGHT : 0;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:downloads-shelf', items, downloadShelfCollapsed);
  }
  if (height !== downloadShelfHeight) {
    downloadShelfHeight = height;
    layout();
  }
}

function syncDownloadProgress(row) {
  try {
    const received = Math.max(0, Number(row.item.getReceivedBytes() || 0));
    const total = Math.max(0, Number(row.item.getTotalBytes() || 0));
    const paused = !row.finished && row.item.isPaused();
    const changed = received !== row.received || total !== row.total || paused !== row.paused;
    Object.assign(row, { received, total, paused });
    return changed;
  } catch {
    return false;
  }
}

function scheduleDownloadProgress() {
  if (downloadProgressTimer) return;
  downloadProgressTimer = setInterval(() => {
    let active = false;
    let changed = false;
    for (const row of liveDownloads.values()) {
      if (row.finished) continue;
      active = true;
      if (syncDownloadProgress(row)) changed = true;
    }
    if (changed) emitDownloadShelf();
    if (!active) {
      clearInterval(downloadProgressTimer);
      downloadProgressTimer = null;
    }
  }, 250);
  downloadProgressTimer.unref();
}

async function guardNavigation(url) {
  const requestedUrl = String(url || '');
  const isPageSource = requestedUrl.startsWith('view-source:');
  const networkUrl = isPageSource ? requestedUrl.slice('view-source:'.length) : requestedUrl;
  let parsed;
  try {
    parsed = new URL(networkUrl);
  } catch {
    return { ok: false, reason: 'invalid-url' };
  }
  if (parsed.protocol === 'about:' && parsed.pathname === 'blank') {
    return { ok: true };
  }
  // Local files from “Open with Schai” / file associations
  if (parsed.protocol === 'file:') {
    return { ok: true };
  }
  if (parsed.protocol === 'schai:') {
    return { ok: true };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    if (externalProtocol.isExternalAppProtocol(networkUrl)) {
      return { ok: false, reason: 'external-protocol', url: networkUrl };
    }
    pushChatEvent({
      type: 'status',
      content: `Переход заблокирован: схема ${parsed.protocol || 'неизвестна'} запрещена.`,
    });
    return { ok: false, reason: 'scheme' };
  }
  const cfg = loadConfig(userData());
  if (cfg.safeBrowsing === false) return { ok: true };
  const overrideKey = networkUrl.replace(/#.*$/, '');
  if (safeBrowsingOverrides.has(overrideKey)) {
    return { ok: true, overridden: true };
  }
  const verdict = await checkUrl(networkUrl, {
    apiKey: cfg.safeBrowsingApiKey || process.env.SCHAI_SAFE_BROWSING_KEY || '',
    enableGoogle: !!(cfg.safeBrowsingApiKey || process.env.SCHAI_SAFE_BROWSING_KEY),
  });
  const reasons = (verdict.reasons || []).filter(Boolean);

  // Real threat → full-page red interstitial (not a quiet dialog).
  if (verdict.dangerous && cfg.safeBrowsingBlock !== false) {
    pushChatEvent({ type: 'status', content: 'Переход заблокирован защитой Schai.' });
    return { ok: false, verdict, blocked: true };
  }

  // Soft / unclear → never block navigation. Only notify (real threats use the dialog above).
  if (verdict.warn || verdict.unknown) {
    pushChatEvent({
      type: 'status',
      content:
        (verdict.unknown ? 'Проверка неполная: ' : 'Предупреждение: ') +
        (reasons.join('; ') || 'будьте осторожны с паролями и картами'),
    });
  }
  return { ok: true, verdict };
}

function emitVaultStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:vault-status', passwordVault.status(userData()));
  }
  emitState();
}

function applyPasswordOfferClassification(offer) {
  if (!offer) return { skip: true, reason: 'none' };
  const result = passwordVault.classifyOffer(userData(), {
    origin: offer.origin,
    username: offer.username,
    password: offer.password,
  });
  if (result.action === 'pending') {
    return { skip: false, locked: true };
  }
  if (result.action === 'ignore' || result.action === 'same') {
    return { skip: true, reason: result.action === 'same' ? 'same' : result.reason || 'empty' };
  }
  offer.mode = result.action === 'update' ? 'update' : 'save';
  offer.reason = result.reason || '';
  offer.replaceId = result.existing?.id || null;
  if (result.useUsername) offer.username = result.useUsername;
  return { skip: false };
}

function refreshPendingPasswordOffer() {
  const offer = pendingPasswordOffer;
  if (!offer) return;
  const classified = applyPasswordOfferClassification(offer);
  if (classified.skip) {
    clearPasswordOffer(offer.id);
    return;
  }
  emitPasswordOffer(offer);
}

function emitPasswordOffer(offer) {
  if (pendingPasswordTimer) clearTimeout(pendingPasswordTimer);
  pendingPasswordOffer = offer;
  const tab = tabs.get(offer.tabId);
  if (tab?.pageLang) tab.pageLang = null;
  pendingPasswordTimer = setTimeout(() => clearPasswordOffer(offer.id), 180_000);
  pendingPasswordTimer.unref?.();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:password-save-offer', {
      id: offer.id,
      origin: offer.origin,
      username: offer.username,
      mode: offer.mode,
      reason: offer.reason || '',
    });
  }
  emitState();
  layout();
}

function clearPasswordOffer(id) {
  if (!pendingPasswordOffer) return;
  if (id && pendingPasswordOffer.id !== id) return;
  if (pendingPasswordTimer) clearTimeout(pendingPasswordTimer);
  pendingPasswordTimer = null;
  // JS strings cannot be securely zeroed; drop every reference promptly.
  pendingPasswordOffer.password = '';
  pendingPasswordOffer = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:password-save-offer', null);
  }
  emitState();
  layout();
}

/**
 * «Не сейчас» запоминается на вкладке до следующей полной навигации: иначе страница,
 * которая постоянно перерисовывает форму входа (schai.ru, 15.10.2026), снова и снова
 * просила подставить пароль — плашка мигала, работать было нельзя.
 */
function markAutofillDismissed(offer) {
  const tab = offer ? tabs.get(offer.tabId) : null;
  if (tab) tab.autofillDismissedOrigin = String(offer.origin || '');
}

function clearAutofillOffer(id) {
  if (!pendingAutofillOffer) return;
  if (id && pendingAutofillOffer.id !== id) return;
  if (pendingAutofillTimer) clearTimeout(pendingAutofillTimer);
  pendingAutofillTimer = null;
  pendingAutofillOffer.password = '';
  if (Array.isArray(pendingAutofillOffer.accounts)) {
    for (const row of pendingAutofillOffer.accounts) row.password = '';
  }
  pendingAutofillOffer = null;
  hideAutofillOverlay();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:password-autofill-offer', null);
  }
  emitState();
  layout();
}

function emitAutofillOffer(offer) {
  if (pendingAutofillTimer) clearTimeout(pendingAutofillTimer);
  pendingAutofillOffer = offer;
  const tab = tabs.get(offer.tabId);
  if (tab?.pageLang) tab.pageLang = null;
  pendingAutofillTimer = setTimeout(() => clearAutofillOffer(offer.id), 60_000);
  pendingAutofillTimer.unref?.();
  const pub = publicAutofillOffer(offer);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('schai:password-autofill-offer', pub);
  }
  emitState();
  layout();
  hideAutofillOverlay();
}

function requestTabAutofill(tab = activeTab()) {
  const wc = tab?.view?.webContents;
  // Autofill works in normal, Mask, and Incognito tabs (vault is still gated).
  if (!wc || wc.isDestroyed?.() || tab.isNtp || tab.isSystemAgent) return;
  if (pendingAutofillOffer && pendingAutofillOffer.tabId === tab.id) {
    const origin = passwordOrigin(tab.url || wc.getURL?.() || '');
    if (pendingAutofillOffer.origin !== origin) clearAutofillOffer();
  }
  try {
    wc.send('schai:pw-retry-autofill');
  } catch (_) {
    /* ignore */
  }
}

/** Chrome bar from vault + login form. Does not depend on isolated-world probe IPC. */
function offerAutofillFromVault(tab, { username = '' } = {}) {
  if (!tab || tab.id !== activeTabId || tab.isNtp || tab.isSystemAgent) {
    return { ok: false, skipped: 'inactive' };
  }
  const url = tab.view?.webContents?.getURL?.() || tab.url || '';
  const origin = passwordOrigin(url);
  if (!origin) return { ok: false, skipped: 'origin' };
  if (tab.autofillDismissedOrigin && tab.autofillDismissedOrigin === origin) {
    return { ok: false, skipped: 'dismissed' };
  }
  if (!passwordVault.isUnlocked(userData())) {
    const now = Date.now();
    if (now - lastVaultLockedAt > 4000) {
      lastVaultLockedAt = now;
      if (mainWindow) mainWindow.webContents.send('schai:vault-locked', { reason: 'autofill' });
    }
    console.log('[schai-pw] autofill-skip locked', origin);
    return { ok: false, locked: true };
  }
  const matches = passwordVault.findPasswordForOrigin(userData(), origin);
  if (!matches.length) {
    if (pendingAutofillOffer?.tabId === tab.id) clearAutofillOffer();
    return { ok: false, skipped: 'none' };
  }
  const typedUser = String(username || '').trim();
  const ordered = typedUser
    ? [...matches].sort((a, b) => {
        if (a.username === typedUser) return -1;
        if (b.username === typedUser) return 1;
        return 0;
      })
    : matches;
  const accounts = ordered.map((cred) => ({
    id: cred.id,
    username: cred.username || '',
    origin: cred.origin || origin,
    password: cred.password || '',
  }));
  const first = accounts[0];
  if (
    pendingAutofillOffer &&
    pendingAutofillOffer.tabId === tab.id &&
    pendingAutofillOffer.origin === origin &&
    pendingAutofillOffer.accounts?.length === accounts.length &&
    accounts.every((account) => pendingAutofillOffer.accounts.some((row) =>
      row.id === account.id && row.username === account.username && row.password === account.password
    ))
  ) {
    return { ok: true, pending: true, username: first.username, origin };
  }
  // Always ask — silent fill was invisible on Streamlit remounts.
  // Chrome bar only: do not pin a dropdown to the focused field.
  emitAutofillOffer({
    id: `af-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    tabId: tab.id,
    origin,
    username: first.username,
    password: first.password,
    accounts,
    bounds: null,
  });
  console.log('[schai-pw] autofill-offer', origin);
  return { ok: true, pending: true, username: first.username, origin };
}

async function maybeOfferAutofillIfLoginForm(tab) {
  const wc = liveWebContents(tab);
  if (!wc || wc.isDestroyed?.() || tab?.isNtp || tab?.isSystemAgent) return;
  let hasLoginForm = false;
  try {
    hasLoginForm = !!(await wc.executeJavaScript(
      `!!(
        document.querySelector('input[type="password"]') ||
        document.querySelector('#text_input_2') ||
        document.querySelector('[data-testid="stForm"] input') ||
        document.querySelector('input[aria-label="Пароль"], input[aria-label="Логин"]')
      )`,
      true
    ));
  } catch (_) {
    return;
  }
  if (hasLoginForm) offerAutofillFromVault(tab);
}

function attachEditShortcuts(webContents) {
  // Frameless + WebContentsView: app Edit-menu roles often miss the focused
  // child view (page / DevTools). Drive cut/copy/paste/select-all explicitly.
  webContents.on('before-input-event', (event, input) => {
    if (input?.type !== 'keyDown' || input.isAutoRepeat) return;
    if (!(input.control || input.meta) || input.alt) return;
    const key = String(input.key || '').toLowerCase();
    const code = String(input.code || '').toLowerCase();
    const isKey = (letter, keyCode) => key === letter || code === keyCode;
    try {
      if (isKey('v', 'keyv')) {
        event.preventDefault();
        if (!webContents.isDestroyed()) {
          if (!webContents.isFocused()) webContents.focus();
          if (input.shift && typeof webContents.pasteAndMatchStyle === 'function') {
            webContents.pasteAndMatchStyle();
          } else {
            webContents.paste();
          }
        }
        return;
      }
      if (isKey('c', 'keyc')) {
        event.preventDefault();
        if (!webContents.isDestroyed()) webContents.copy();
        return;
      }
      if (isKey('x', 'keyx')) {
        event.preventDefault();
        if (!webContents.isDestroyed()) webContents.cut();
        return;
      }
      if (isKey('a', 'keya')) {
        event.preventDefault();
        if (!webContents.isDestroyed()) webContents.selectAll();
      }
    } catch (_) {
      /* ignore */
    }
  });
}

let findBarOpen = false;
/** @type {WeakMap<object, { text: string, forward: boolean, findNext: boolean, matchCase: boolean }>} */
const lastFindQuery = new WeakMap();
const closedTabs = [];
const CLOSED_TABS_MAX = 25;
let shortcutGuardAt = 0;

function runChromeShortcut(fn) {
  const now = Date.now();
  if (now - shortcutGuardAt < 40) return;
  shortcutGuardAt = now;
  try {
    fn();
  } catch (_) {
    /* ignore */
  }
}

function sendChrome(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function livePageWebContents(tab = activeTab()) {
  const wc = tab?.view?.webContents;
  if (!wc || wc.isDestroyed()) return null;
  return wc;
}

function findInActivePage(options = {}) {
  const wc = livePageWebContents();
  if (!wc) return { ok: false };
  const text = String(options.text || '');
  const query = {
    text,
    forward: options.forward !== false,
    findNext: options.findNext === true,
    matchCase: options.matchCase === true,
  };
  lastFindQuery.set(wc, query);
  if (!text) {
    clearDeepFind(wc);
    try {
      wc.stopFindInPage('clearSelection');
    } catch (_) {
      /* ignore */
    }
    return { ok: true, matches: 0 };
  }
  try {
    wc.findInPage(text, {
      forward: query.forward,
      findNext: query.findNext,
      matchCase: query.matchCase,
    });
    return { ok: true };
  } catch (_) {
    return { ok: false };
  }
}

async function finishFindIfEmpty(wc, result) {
  if (!wc || wc.isDestroyed?.()) return result;
  if (!findBarOpen) return result;
  if (result?.finalUpdate === false) return result;
  if (Number(result?.matches || 0) > 0) {
    clearDeepFind(wc);
    return result;
  }
  const query = lastFindQuery.get(wc);
  if (!query?.text) return result;
  try {
    const deep = await deepFindInPage(wc, query);
    if (deep?.matches) return deep;
  } catch (_) {
    /* keep chromium empty result */
  }
  return result;
}

function stopFindInActivePage() {
  const wc = livePageWebContents();
  if (!wc) return { ok: true };
  clearDeepFind(wc);
  lastFindQuery.delete(wc);
  try {
    wc.stopFindInPage('clearSelection');
  } catch (_) {
    /* ignore */
  }
  return { ok: true };
}

function activePageWantsNativeFind() {
  const page = livePageWebContents();
  if (!page || page.isDestroyed?.()) return false;
  return usesNativePageFind(page.getURL?.() || '');
}

function shouldPassFindToPage(webContents) {
  const page = livePageWebContents();
  if (!page || page.isDestroyed?.()) return false;
  if (!usesNativePageFind(page.getURL?.() || '')) return false;
  if (webContents === page) return true;
  // WebContentsView can deliver Cmd/Ctrl+F to the chrome shell while the
  // document still has focus. Don't let that copy open the empty DOM search.
  try {
    if (mainWindow && webContents === mainWindow.webContents && page.isFocused()) return true;
  } catch (_) {
    /* ignore */
  }
  return false;
}

function modifierList(input) {
  const mods = [];
  if (input?.shift) mods.push('shift');
  if (input?.control) mods.push('control');
  if (input?.meta) mods.push('meta');
  if (input?.alt) mods.push('alt');
  return mods;
}

function releaseChromeFindForNativePage() {
  if (!findBarOpen) return;
  requestFindBar('close');
}

function forwardFindToPage(input) {
  const page = livePageWebContents();
  if (!page || page.isDestroyed?.()) return;
  releaseChromeFindForNativePage();
  try {
    if (!page.isFocused()) page.focus();
  } catch (_) {
    /* ignore */
  }
  const keyCode = String(input?.code || input?.key || 'KeyF');
  const modifiers = modifierList(input);
  try {
    page.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    page.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  } catch (_) {
    /* ignore */
  }
}

function focusFindChrome() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const page = livePageWebContents();
  try {
    page?.blur?.();
  } catch (_) {
    /* ignore */
  }
  try {
    mainWindow.webContents.focus();
  } catch (_) {
    /* ignore */
  }
  sendChrome('schai:find-focus-input');
}

function requestFindBar(action) {
  if (htmlFullscreenTabId === activeTabId) return;
  hideSuggestOverlay();
  hideAutofillOverlay();
  if (action === 'close') {
    findBarOpen = false;
    stopFindInActivePage();
    layout();
    sendChrome('schai:find-shortcut', { action });
    return;
  }
  findBarOpen = true;
  layout();
  sendChrome('schai:find-shortcut', { action });
  focusFindChrome();
  setTimeout(focusFindChrome, 40);
}

function rememberClosedTab(tab) {
  if (!tab || tab.isHome) return;
  closedTabs.unshift({
    url: tab.url || '',
    title: tab.title || '',
    customTitle: tab.customTitle || '',
    isNtp: !!tab.isNtp,
    isIncognito: !!tab.isIncognito,
    isMask: !!tab.isMask,
    isMessages: !!tab.isMessages,
    isSystemAgent: !!tab.isSystemAgent,
  });
  if (closedTabs.length > CLOSED_TABS_MAX) closedTabs.length = CLOSED_TABS_MAX;
}

function reopenClosedTab() {
  const row = closedTabs.shift();
  if (!row) return null;
  if (row.isMessages) return openMessagesTab();
  if (row.isSystemAgent) return openSystemAgentTab('');
  if (row.isNtp) return createTab(null, { isNtp: true, openAgent: false });
  if (row.isIncognito) return createTab(row.url || EMPTY_TAB_URL, { isIncognito: true });
  if (row.isMask) return createTab(row.url || EMPTY_TAB_URL, { isMask: true });
  if (row.url) return createTab(row.url);
  return createTab(null, { isNtp: true, openAgent: false });
}

function attachKeyboardShortcuts(webContents) {
  webContents.on('before-input-event', (event, input) => {
    if (isDevToolsShortcut(input)) {
      event.preventDefault();
      runChromeShortcut(() => {
        const tab =
          [...tabs.values()].find((item) => item.view?.webContents === webContents) || activeTab();
        toggleDevToolsForTab(tab);
      });
      return;
    }
    if (isIncognitoShortcut(input)) {
      event.preventDefault();
      runChromeShortcut(() => void openIncognitoTab());
      return;
    }
    if (isNewTabShortcut(input)) {
      event.preventDefault();
      runChromeShortcut(() => void openAgentNewTab());
      return;
    }
    if (isReopenTabShortcut(input)) {
      event.preventDefault();
      runChromeShortcut(() => void reopenClosedTab());
      return;
    }
    if (isCloseTabShortcut(input)) {
      event.preventDefault();
      runChromeShortcut(() => {
        if (activeTabId) closeTab(activeTabId);
      });
      return;
    }
    if (isFindShortcut(input)) {
      if (shouldPassFindToPage(webContents)) {
        releaseChromeFindForNativePage();
        return;
      }
      if (activePageWantsNativeFind() && webContents !== livePageWebContents()) {
        event.preventDefault();
        forwardFindToPage(input);
        return;
      }
      event.preventDefault();
      runChromeShortcut(() => requestFindBar('open'));
      return;
    }
    if (findBarOpen && input?.type === 'keyDown' && !input.control && !input.meta && !input.alt) {
      const key = String(input.key || '');
      if (key === 'Escape') {
        event.preventDefault();
        runChromeShortcut(() => requestFindBar('close'));
        return;
      }
      if (key && key.length === 1) {
        event.preventDefault();
        sendChrome('schai:find-type', { key });
        focusFindChrome();
        return;
      }
    }
    if (isFindNextShortcut(input)) {
      if (shouldPassFindToPage(webContents)) {
        releaseChromeFindForNativePage();
        return;
      }
      if (activePageWantsNativeFind() && webContents !== livePageWebContents()) {
        event.preventDefault();
        forwardFindToPage(input);
        return;
      }
      event.preventDefault();
      runChromeShortcut(() => requestFindBar(findBarOpen ? 'next' : 'open'));
      return;
    }
    if (isFindPrevShortcut(input)) {
      if (shouldPassFindToPage(webContents)) {
        releaseChromeFindForNativePage();
        return;
      }
      if (activePageWantsNativeFind() && webContents !== livePageWebContents()) {
        event.preventDefault();
        forwardFindToPage(input);
        return;
      }
      event.preventDefault();
      runChromeShortcut(() => requestFindBar(findBarOpen ? 'prev' : 'open'));
      return;
    }
    if (isEscapeKey(input) && findBarOpen && uiOverlay !== 'prompt') {
      event.preventDefault();
      runChromeShortcut(() => requestFindBar('close'));
      return;
    }
    if (isMessagesShortcut(input)) {
      event.preventDefault();
      runChromeShortcut(() => void toggleMessagesTab());
    }
  });
  attachEditShortcuts(webContents);
}

function pageUrlForSource(tab) {
  const url = tab?.view?.webContents?.getURL?.() || tab?.url || '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function safePageFilename(title) {
  const cleaned = String(title || 'webpage')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[.\s]+$/g, '')
    .slice(0, 120);
  return (cleaned || 'webpage') + '.html';
}

async function savePageAs(tab) {
  const wc = tab?.view?.webContents;
  if (!wc || wc.isDestroyed()) return;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Сохранить веб-страницу',
    defaultPath: path.join(app.getPath('downloads'), safePageFilename(tab.title)),
    filters: [{ name: 'Веб-страница, полностью', extensions: ['html', 'htm'] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  });
  if (result.canceled || !result.filePath) return;
  try {
    await wc.savePage(result.filePath, 'HTMLComplete');
    pushChatEvent({
      type: 'status',
      content: `Страница сохранена: ${path.basename(result.filePath)}`,
    });
  } catch (err) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Не удалось сохранить страницу',
      message: 'Не удалось сохранить веб-страницу',
      detail: String(err?.message || err),
    });
  }
}

function imageFilename(imageUrl, altText, defaultExtension = 'png') {
  let name = '';
  try {
    name = decodeURIComponent(path.basename(new URL(imageUrl).pathname));
  } catch (_) {
    /* fallback */
  }
  if (!name || !/\.[a-z0-9]{2,5}$/i.test(name)) {
    name = String(altText || 'image').trim() || 'image';
    if (!/\.[a-z0-9]{2,5}$/i.test(name) && defaultExtension) {
      name += `.${defaultExtension}`;
    }
  }
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 160) || 'image.png'
  );
}

function queueDownloadOptions(url, options) {
  const items = pendingDownloadOptions.get(url) || [];
  items.push(options);
  pendingDownloadOptions.set(url, items);
  const timer = setTimeout(() => {
    const pending = pendingDownloadOptions.get(url) || [];
    const index = pending.indexOf(options);
    if (index >= 0) pending.splice(index, 1);
    if (pending.length) pendingDownloadOptions.set(url, pending);
    else pendingDownloadOptions.delete(url);
  }, 30_000);
  timer.unref?.();
}

function takeDownloadOptions(url) {
  const items = pendingDownloadOptions.get(url) || [];
  const next = items.shift() || null;
  if (items.length) pendingDownloadOptions.set(url, items);
  else pendingDownloadOptions.delete(url);
  return next;
}

function saveResourceAs(tab, context, kind) {
  const wc = tab?.view?.webContents;
  const resourceUrl = String(
    kind === 'image'
      ? context?.imageUrl
      : kind === 'video' || kind === 'audio'
        ? context?.mediaUrl
        : context?.linkUrl
  );
  if (!wc || wc.isDestroyed() || !/^(https?:|blob:|data:)/i.test(resourceUrl)) return;
  const fallback =
    kind === 'image'
      ? context?.imageAlt
      : kind === 'video'
        ? 'video.mp4'
        : kind === 'audio'
          ? 'audio.mp3'
          : 'download';
  const defaultExtension =
    kind === 'image' ? 'png' : kind === 'video' ? 'mp4' : kind === 'audio' ? 'mp3' : '';
  const filename = imageFilename(resourceUrl, fallback, defaultExtension);
  const title =
    kind === 'image'
      ? 'Сохранить изображение'
      : kind === 'video'
        ? 'Сохранить видео'
        : kind === 'audio'
          ? 'Сохранить аудио'
          : 'Сохранить объект по ссылке';
  const savePath = dialog.showSaveDialogSync(mainWindow, {
    title,
    defaultPath: path.join(app.getPath('downloads'), filename),
    filters:
      kind === 'image'
        ? [
            {
              name: 'Изображения',
              extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'],
            },
            { name: 'Все файлы', extensions: ['*'] },
          ]
        : [{ name: 'Все файлы', extensions: ['*'] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  });
  if (!savePath) return;
  queueDownloadOptions(resourceUrl, {
    savePath,
    previewUrl: kind === 'image' ? resourceUrl : '',
    origin: {
      x: Math.round(Number(context?.clientX) || 0),
      y: Math.round((Number(context?.clientY) || 0) + chromeHeight()),
    },
  });
  wc.downloadURL(resourceUrl);
}

function openUrlPreservingMode(tab, url) {
  if (tab?.isMask) return openMaskTab(url);
  if (tab?.isIncognito) return createTab(url, { isIncognito: true });
  return createTab(url);
}

function showPageContextMenu(tab, context = {}) {
  const sourceUrl = pageUrlForSource(tab);
  const imageUrl = String(context?.imageUrl || '');
  const mediaUrl = String(context?.mediaUrl || '');
  const linkUrl = String(context?.linkUrl || '');
  const mediaType = String(context?.mediaType || '');
  const wc = tab?.view?.webContents;
  const pageHttpUrl = /^(https?:)/i.test(sourceUrl)
    ? sourceUrl
    : /^(https?:)/i.test(String(tab?.url || ''))
      ? String(tab.url)
      : '';
  const hasHttpMedia = /^(https?:)/i.test(mediaUrl);
  const hasLink = /^(https?:)/i.test(linkUrl);
  const isVideo = mediaType === 'video' || /\.(mp4|webm|mkv|mov|m3u8)(\?|$)/i.test(mediaUrl);
  const isAudio = mediaType === 'audio';
  // Prefer media/link under the cursor; otherwise current page.
  const openTargetUrl = hasHttpMedia ? mediaUrl : hasLink ? linkUrl : pageHttpUrl;
  const openPrefix = hasHttpMedia
    ? isAudio
      ? 'Открыть аудио'
      : isVideo
        ? 'Открыть видео'
        : 'Открыть медиа'
    : hasLink
      ? 'Открыть ссылку'
      : 'Открыть';
  const misspelled = String(context?.misspelledWord || '').trim();
  const selectedWord = String(context?.selectionText || '')
    .trim()
    .replace(/\s+/g, ' ');
  const suggestions = (Array.isArray(context?.dictionarySuggestions) ? context.dictionarySuggestions : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const fallbackWord = misspelled || (selectedWord && !/\s/.test(selectedWord) ? selectedWord : '');
  if (fallbackWord && suggestions.length < 3) {
    for (const word of spellRu.suggest(fallbackWord)) {
      if (!suggestions.includes(word) && word !== fallbackWord) suggestions.push(word);
    }
  }
  const shown = suggestions.slice(0, 5);
  const template = [];
  if (shown.length) {
    for (const word of shown) {
      template.push({
        label: context?.isEditable ? `Заменить на «${word}»` : `Верно: «${word}»`,
        click: () => {
          if (context?.isEditable) {
            try {
              if (misspelled) wc?.replaceMisspelling(word);
              else wc?.insertText(word);
            } catch (_) {
              try {
                wc?.insertText(word);
              } catch (_) {
                /* ignore */
              }
            }
          } else {
            try {
              clipboard.writeText(word);
            } catch (_) {
              /* ignore */
            }
          }
        },
      });
    }
    if ((misspelled || fallbackWord) && wc?.session) {
      template.push({
        label: `Добавить «${misspelled || fallbackWord}» в словарь`,
        click: () => {
          try {
            wc.session.addWordToSpellCheckerDictionary(misspelled || fallbackWord);
          } catch (_) {
            /* ignore */
          }
        },
      });
    }
    template.push({ type: 'separator' });
  } else if (selectedWord && selectedWord.length <= 40 && !/\s/.test(selectedWord)) {
    template.push({
      label: `Выделено: «${selectedWord}»`,
      enabled: false,
    });
    template.push({ type: 'separator' });
  }
  if (context?.hasSelection && selectedWord) {
    template.push({
      label: 'Перевести',
      click: () => void translateAndShowSelection(tab, selectedWord),
    });
  }
  template.push(
    {
      label: 'Копировать',
      accelerator: 'CmdOrCtrl+C',
      enabled: !!context?.hasSelection,
      click: () => wc?.copy(),
    },
    {
      label: 'Вставить',
      accelerator: 'CmdOrCtrl+V',
      enabled: !!context?.isEditable,
      click: () => wc?.paste(),
    },
    { type: 'separator' },
  );
  if (openTargetUrl) {
    template.push(
      {
        label: `${openPrefix} в новой вкладке`,
        icon: BOOKMARK_MENU_ICONS.tab(),
        click: () => void openUrlPreservingMode(tab, openTargetUrl),
      },
      {
        label: `${openPrefix} в инкогнито`,
        icon: BOOKMARK_MENU_ICONS.incognito(),
        click: () => void createTab(openTargetUrl, { isIncognito: true }),
      },
      {
        label: `${openPrefix} в Маске`,
        icon: BOOKMARK_MENU_ICONS.mask(),
        click: () => void openMaskTab(openTargetUrl),
      },
      { type: 'separator' }
    );
  }
  if (/^(https?:|blob:|data:image\/)/i.test(imageUrl)) {
    template.push({
      label: 'Сохранить изображение как…',
      click: () => saveResourceAs(tab, context, 'image'),
    });
    template.push({ type: 'separator' });
  } else if (/^(https?:|blob:|data:)/i.test(mediaUrl)) {
    const kind = isAudio ? 'audio' : 'video';
    template.push({
      label: kind === 'audio' ? 'Сохранить аудио как…' : 'Сохранить видео как…',
      click: () => saveResourceAs(tab, context, kind),
    });
    template.push({ type: 'separator' });
  } else if (/^(https?:|blob:|data:)/i.test(linkUrl)) {
    template.push({
      label: 'Сохранить объект по ссылке как…',
      click: () => saveResourceAs(tab, context, 'link'),
    });
    template.push({ type: 'separator' });
  }
  template.push(
    {
      label: 'Сохранить страницу как…',
      click: () => void savePageAs(tab),
    },
    {
      label: 'Просмотреть код',
      enabled: !!sourceUrl,
      click: () => openDevToolsForTab(tab, context),
    },
    {
      label: 'Исходный код страницы',
      enabled: !!sourceUrl,
      click: () =>
        void createTab(`view-source:${sourceUrl}`, maskCreateOptions(tab)),
    }
  );
  pageContextMenu?.closePopup?.(mainWindow);
  pageContextMenu = Menu.buildFromTemplate(template);
  pageContextMenu.once('menu-will-close', () => {
    pageContextMenu = null;
  });
  const x = Number(context?.clientX);
  const y = Number(context?.clientY);
  // params from webContents are relative to the page view, not the BrowserWindow.
  const menuX = Number.isFinite(x) ? Math.round(x) : undefined;
  const menuY = Number.isFinite(y) ? Math.round(y + chromeHeight()) : undefined;
  pageContextMenu.popup({
    window: mainWindow,
    ...(menuX != null && menuY != null ? { x: menuX, y: menuY } : {}),
  });
}

function tabWindowShouldActivate(details, tab, target) {
  const disposition = String(details?.disposition || 'default');
  const mods = tab.lastClickMods || {};
  const authPopup = isLikelyAuthUrl(target);
  const isNewWindow = disposition === 'new-window' || disposition === 'foreground-tab';
  const preferBackground =
    !authPopup &&
    !isNewWindow &&
    (disposition === 'background-tab' ||
      mods.middle ||
      ((mods.ctrl || mods.meta) && !mods.shift));
  return !preferBackground;
}

function popupWindowOpenResult(parentTab, target, { activate = true } = {}) {
  let protocol = 'about:';
  try {
    protocol = new URL(target).protocol;
  } catch (_) {
    /* ignore */
  }
  return {
    action: 'allow',
    outlivesOpener: true,
    overrideBrowserWindowOptions: { show: false },
    createWindow: (options) => {
      const child = createPopupTab(parentTab, target, options, { activate });
      if (protocol === 'http:' || protocol === 'https:') {
        void guardNavigation(target).then((gate) => {
          if (gate.ok) return;
          const opened = [...tabs.values()].find((item) => liveWebContents(item) === child);
          if (!opened) return;
          if (gate.blocked) showBlockedInterstitial(opened, target, gate.verdict);
          else closeTab(opened.id);
        });
      }
      return child;
    },
  };
}

function handleWebsiteWindowOpen(details, tab) {
  const target = String(details?.url || '').trim() || 'about:blank';
  if (externalProtocol.isExternalAppProtocol(target)) {
    void promptOpenExternalProtocol({ url: target, pageUrl: tab?.url || '', source: 'window-open' });
    return { action: 'deny' };
  }
  const policy = resolveWindowOpenPolicy(details);
  if (/claude\.ai|anthropic\.com|claude\.com/i.test(target)) {
    claudeAuthLog('window-open', { target: target.slice(0, 140), policy, disposition: details?.disposition, from: String(tab?.url || '').slice(0, 100) });
  }

  if (policy === 'yandex-sync') {
    loadYandexAccountSyncInTab(tab, target);
    return { action: 'deny' };
  }
  if (policy === 'same-tab') {
    void loadUrlInTab(tab, target);
    return { action: 'deny' };
  }
  if ((tab.isSystemAgent || tab.isNtp || tab.isHome) && /^https?:/i.test(target)) {
    void createTab(target, { activate: true });
    return { action: 'deny' };
  }
  if (policy === 'new-tab') {
    void createTab(target, {
      ...maskCreateOptions(tab),
      activate: tabWindowShouldActivate(details, tab, target),
    });
    return { action: 'deny' };
  }
  if (policy === 'popup') {
    return popupWindowOpenResult(tab, target, {
      activate: tabWindowShouldActivate(details, tab, target) || isLikelyAuthUrl(target),
    });
  }
  return { action: 'deny' };
}

function handleExtensionWindowOpen(details) {
  const target = String(details?.url || '').trim() || 'about:blank';
  let policy = resolveWindowOpenPolicy(details);
  if (policy === 'same-tab' || policy === 'yandex-sync') policy = 'new-tab';
  const parent = { id: EXTENSION_SLOT_OPENER_ID, isIncognito: false, isMask: false };
  if (policy === 'popup') {
    return popupWindowOpenResult(parent, target, { activate: true });
  }
  if (policy === 'new-tab' && /^https?:/i.test(target)) {
    void openExtensionAuthTab(target);
  }
  return { action: 'deny' };
}

function createPopupTab(parentTab, url, windowOptions = null, { activate = true } = {}) {
  if (/claude\.ai|anthropic\.com|claude\.com/i.test(String(url || ''))) {
    claudeAuthLog('tab.popup', { url: String(url).slice(0, 140), parent: String(parentTab?.url || parentTab?.id || '').slice(0, 100), guest: !!windowOptions?.webContents });
  }
  if (isYandexAccountSyncUrl(url)) {
    loadYandexAccountSyncInTab(parentTab, url);
    return liveWebContents(parentTab);
  }
  if (isSilentOAuthUrl(url)) {
    return adoptSilentAuthWindow(url, windowOptions);
  }
  const id = `tab-${tabSeq++}`;
  const authDefault = isAuthMaskExemptUrl(url);
  const isMask = authDefault ? false : !!parentTab?.isMask;
  const isIncognito = authDefault ? false : !!parentTab?.isIncognito;
  const maskPartitionId = isMask
    ? parentTab.maskPartitionId || DEFAULT_MASK_PARTITION_ID
    : null;
  let maskProfileArg = null;
  let maskModules = [];
  if (isMask) {
    const maskCfg = normalizeMaskConfig(loadConfig(userData()).mask);
    const runtime = buildRuntimeProfile(maskCfg, {
      tabId: maskPartitionId,
      chromeVersion: process.versions.chrome || '',
    });
    maskProfileArg = encodeMaskProfileArg(runtime);
    maskModules = runtime.modules || activeModules(maskCfg);
  }

  // Electron passes a pre-created guest webContents in options — must adopt it
  // or we throw "Invalid webContents. Created window should be connected…".
  // Guest inherits the opener session (cookies / OAuth).
  let view;
  const guest = windowOptions?.webContents;
  if (guest && !guest.isDestroyed?.()) {
    view = new WebContentsView({ webContents: guest });
  } else {
    view = makeTabView({
      incognito: isIncognito,
      mask: isMask,
      maskPartitionId,
      maskProfileArg,
    });
  }
  const tab = {
    id,
    title: isMask ? 'Маска' : isIncognito ? 'Инкогнито' : 'Новая вкладка',
    customTitle: '',
    url: String(url || EMPTY_TAB_URL),
    favicon: '',
    loading: false,
    view,
    isHome: false,
    isNtp: false,
    isSystemAgent: false,
    isIncognito,
    isMask,
    isPopup: true,
    openerTabId: parentTab?.id || null,
    maskPartitionId,
    maskModules,
    collapsed: false,
  };
  tab.collapsed = tabIsCollapsed(tab);
  tabs.set(id, tab);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.addChildView(view);
  }
  attachTabEvents(tab);
  // OAuth / window.open must be visible — never leave a 0-size hidden view.
  if (activate || (isLikelyAuthUrl(url) && !isSilentOAuthUrl(url))) switchTab(id);
  else {
    try {
      view.setVisible(false);
    } catch (_) {
      /* ignore */
    }
    layout();
    emitState();
  }
  const target = String(url || '').trim();
  const wc = liveWebContents(tab);
  if (!wc) return guest || null;
  if (target && target !== 'about:blank' && /^https?:|^about:/i.test(target) && !guest) {
    try {
      void wc.loadURL(target);
    } catch (_) {
      /* ignore */
    }
  } else if (guest && target && /^https?:/i.test(target)) {
    try {
      const cur = wc.getURL?.() || '';
      if (!cur || cur === 'about:blank') void wc.loadURL(target);
    } catch (_) {
      /* ignore */
    }
  }
  return wc;
}

const TAB_SPINNER_DELAY_MS = 80;

function isInstantSchemeUrl(url) {
  return /^(about:|schai:|chrome:|chrome-extension:|devtools:)/i.test(String(url || ''));
}

function tabUsesBrandedFavicon(tab) {
  return !!(tab?.isNtp || tab?.isSystemAgent || tab?.isHome);
}

function clearTabLoadSpinTimer(tab) {
  if (!tab?._loadSpinTimer) return;
  clearTimeout(tab._loadSpinTimer);
  tab._loadSpinTimer = null;
}

function notifyTabLoading(tab) {
  if (!mainWindow || mainWindow.isDestroyed() || !tab) return;
  try {
    mainWindow.webContents.send('schai:tab-loading', { id: tab.id, loading: !!tab.loading });
  } catch (_) {
    /* ignore */
  }
}

function setTabLoading(tab, loading) {
  if (!tab) return;
  clearTabLoadSpinTimer(tab);
  const next = !!loading;
  if (tab.loading === next) return;
  tab.loading = next;
  notifyTabLoading(tab);
}

function markTabLoadStarted(tab, wc) {
  if (!tab || tabUsesBrandedFavicon(tab)) return;
  let dest = String(tab.pendingUrl || tab.url || '');
  try {
    if (wc && !wc.isDestroyed?.()) {
      dest = String(tab.pendingUrl || wc.getURL?.() || dest);
    }
  } catch (_) {
    /* ignore */
  }
  if (isInstantSchemeUrl(dest)) return;
  if (tab.loading) return;
  clearTabLoadSpinTimer(tab);
  tab._loadSpinTimer = setTimeout(() => {
    tab._loadSpinTimer = null;
    if (tab.loading) return;
    tab.loading = true;
    notifyTabLoading(tab);
  }, TAB_SPINNER_DELAY_MS);
}

function markTabLoadStopped(tab) {
  if (!tab) return;
  tab.pendingUrl = '';
  setTabLoading(tab, false);
}

function attachTabEvents(tab) {
  const wc = liveWebContents(tab);
  if (!wc) return;
  attachKeyboardShortcuts(wc);
  require('./browser/profile-recovery').watchProfile(wc);
  wc.on('found-in-page', (_event, result) => {
    void finishFindIfEmpty(wc, result || {}).then((out) => {
      sendChrome('schai:found-in-page', out || {});
    });
  });
  attachCertificateErrorHandler(wc, {
    onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
    getPageUrl: () => tab.url || wc.getURL() || '',
  });
  wc.on('devtools-opened', () => {
    if (devtoolsTabId === tab.id) refreshDevToolsHostBounds();
  });
  wc.on('devtools-closed', () => {
    if (devtoolsTabId === tab.id) resetDevToolsState();
  });
  wc.on('enter-html-full-screen', () => {
    if (tab.id !== activeTabId) return;
    htmlFullscreenTabId = tab.id;
    if (devtoolsOpen) closeDevTools();
    uiOverlay = null;
    findBarOpen = false;
    hideSuggestOverlay();
    hideAutofillOverlay();
    sendChrome('schai:find-shortcut', { action: 'close' });
    layout();
  });
  wc.on('leave-html-full-screen', () => {
    if (htmlFullscreenTabId !== tab.id) return;
    htmlFullscreenTabId = null;
    layout();
  });
  wc.on('before-mouse-event', (event, mouse) => {
    let viewBounds = { x: 0, y: 0 };
    try {
      viewBounds = tab.view?.getBounds?.() || viewBounds;
    } catch (_) {
      /* ignore */
    }
    if (mouse.type === 'mouseDown' && mouse.button === 'left' && tryPickSuggestAtCursor(event, mouse, viewBounds)) {
      return;
    }
    if (mouse.type === 'mouseDown' && mouse.button === 'left' && tryPickAutofillAtCursor(event, mouse, viewBounds)) {
      return;
    }
    if (mouse.type === 'mouseDown' && (mouse.button === 'left' || mouse.button === 'middle')) {
      tab.lastUserGestureAt = Date.now();
      const mods = Array.isArray(mouse.modifiers) ? mouse.modifiers.map(String) : [];
      tab.lastClickMods = {
        ctrl: mods.some((m) => /control|ctrl/i.test(m)),
        meta: mods.some((m) => /meta|command/i.test(m)),
        shift: mods.some((m) => /shift/i.test(m)),
        middle: mouse.button === 'middle',
      };
      // WebContentsView can lose keyboard focus to the shell chrome; restore it
      // on click so the text caret stays visible in agent/page inputs.
      try {
        if (!wc.isDestroyed() && !wc.isFocused()) wc.focus();
      } catch (_) {
        /* ignore */
      }
    }
  });
  wc.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      revealMainWindow();
      if (tab?.id) switchTab(tab.id);
    }
  });
  // Chromium context-menu works for videos/iframes (preload DOM listener often misses them).
  wc.on('context-menu', (_event, params) => {
    if (tab.isNtp || tab.isSystemAgent) return;
    const mediaType = String(params?.mediaType || '');
    const srcURL = String(params?.srcURL || '');
    const linkURL = String(params?.linkURL || '');
    const isImage = mediaType === 'image' || (!mediaType && /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(srcURL));
    const isVideo = mediaType === 'video';
    const isAudio = mediaType === 'audio';
    showPageContextMenu(tab, {
      imageUrl: isImage ? srcURL : '',
      imageAlt: String(params?.titleText || params?.altText || '').slice(0, 160),
      mediaUrl: isVideo || isAudio ? srcURL : '',
      mediaType: isAudio ? 'audio' : isVideo ? 'video' : '',
      linkUrl: linkURL,
      hasSelection: !!String(params?.selectionText || '').trim(),
      selectionText: String(params?.selectionText || ''),
      misspelledWord: String(params?.misspelledWord || ''),
      dictionarySuggestions: Array.isArray(params?.dictionarySuggestions)
        ? params.dictionarySuggestions
        : [],
      isEditable: !!params?.isEditable,
      clientX: Number(params?.x) || 0,
      clientY: Number(params?.y) || 0,
    });
  });
  wc.on('page-title-updated', (_e, title) => {
    if (tab.customTitle) {
      // User renamed the tab — keep their label.
      tab.title = tab.customTitle;
    } else if (tab.isNtp) {
      tab.title = 'Schai GPT';
    } else if (tab.isMessages) {
      syncMessagesUnreadFromTab(tab);
      tab.title = 'Чаты';
    } else {
      tab.title = title || tab.url;
    }
    emitState();
  });
  wc.on('page-favicon-updated', (_e, favicons) => {
    if (tab.isNtp || tab.isHome) {
      tab.favicon = schaiTabIcon();
    } else if (Array.isArray(favicons) && favicons[0]) {
      tab.favicon = String(favicons[0]);
    }
    emitState();
  });
  // Sub-frame navigations (iframe src = "claude://…") raise neither will-navigate
  // nor did-fail-load: catch them here.
  wc.on('will-frame-navigate', (event) => {
    try {
      if (event.isMainFrame || !externalProtocol.isExternalAppProtocol(event.url)) return;
      event.preventDefault();
      void promptOpenExternalProtocol({ url: event.url, pageUrl: tab.url || wc.getURL(), source: 'frame-navigate' });
    } catch (_) {
      /* ignore */
    }
  });
  wc.on('will-navigate', (event, legacyUrl) => {
    const url = event.url || legacyUrl;
    if (interceptClaudeOauthCallback(event, url, wc, 'will-navigate')) return;
    syncAuthUserAgent(wc, url);
    if (captureClaudeIdentity(url, wc)) {
      try {
        event.preventDefault();
      } catch (_) {
        /* ignore */
      }
      return;
    }
    if (tab.isPopup && isYandexAccountSyncUrl(url)) {
      try {
        event.preventDefault();
      } catch (_) {
        /* ignore */
      }
      foldYandexAccountSyncIntoOpener(tab, url);
      closeTab(tab.id);
      return;
    }
    if (externalProtocol.isExternalAppProtocol(url)) {
      try {
        event.preventDefault();
      } catch (_) {
        /* ignore */
      }
      void promptOpenExternalProtocol({ url, pageUrl: tab.url || wc.getURL(), source: 'will-navigate' });
      return;
    }
    const now = Date.now();
    // Agent / NTP chrome lives in shellSession — never navigate it to schai.ru
    // (or any site). Cabinet login must be a normal tab with web cookies.
    if (
      (tab.isSystemAgent || tab.isNtp || tab.isHome) &&
      /^https?:/i.test(url)
    ) {
      event.preventDefault();
      void createTab(url, { activate: true });
      return;
    }
    // Only cancel when we truly take over navigation. Always calling
    // preventDefault()+loadURL() turns form POST logins into GET and
    // drops Set-Cookie on auth redirects — sites like proxy.house never log in.
    if (
      !tab.isMask &&
      !tab.isIncognito &&
      urlNeedsAutoMask(url, loadConfig(userData()).mask)
    ) {
      event.preventDefault();
      void openMaskTab(url);
      return;
    }
    // Mask/Incognito/OAuth popups must keep native same-tab navigations
    // (form POST + IdP 302). Hijacking those into a new tab leaves about:blank.
    if (
      !tab.isPopup &&
      !tab.isMask &&
      !tab.isIncognito &&
      shouldOpenClickNavigationInNewTab(tab.url || wc.getURL(), url, tab.lastUserGestureAt, now)
    ) {
      event.preventDefault();
      const mods = tab.lastClickMods || {};
      const activate = !((mods.ctrl || mods.meta) && !mods.shift) && !mods.middle;
      tab.lastUserGestureAt = 0;
      tab.redirectChainUntil = 0;
      void createTab(url, { ...maskCreateOptions(tab), activate });
      return;
    }
    if (
      !tab.isPopup &&
      !tab.isMask &&
      !tab.isIncognito &&
      !isLikelyAuthUrl(url) &&
      tab.lastUserGestureAt &&
      now - tab.lastUserGestureAt <= 2500
    ) {
      tab.redirectChainUntil = now + REDIRECT_CHAIN_WINDOW_MS;
    }
    // Same-tab navigations (links, form POST, SPA) proceed natively.
    // HTTPS-First is a webRequest redirectURL (keeps POST). preventDefault
    // + loadURL here used to turn payment POST into GET → 405.
    // Sync local danger → preventDefault + red interstitial (no quiet dialog).
    const cfgSb = loadConfig(userData());
    if (cfgSb.safeBrowsing !== false && cfgSb.safeBrowsingBlock !== false) {
      const overrideKey = String(url || '').replace(/#.*$/, '');
      if (!safeBrowsingOverrides.has(overrideKey)) {
        const local = localHeuristics(url);
        if (local.dangerous) {
          event.preventDefault();
          showBlockedInterstitial(tab, url, local);
          return;
        }
      }
    }
    // Never call wc.stop() asynchronously for Mask/Incognito auth POST.
    if (tab.isMask || tab.isIncognito) return;
    void guardNavigation(url).then((gate) => {
      if (gate.ok || wc.isDestroyed()) return;
      if (gate.reason === 'external-protocol') {
        void promptOpenExternalProtocol({ url, pageUrl: tab.url || wc.getURL(), source: 'will-navigate' });
        return;
      }
      try {
        wc.stop();
      } catch (_) {
        /* ignore */
      }
      if (gate.blocked) {
        showBlockedInterstitial(tab, url, gate.verdict);
        return;
      }
      pushChatEvent({
        type: 'status',
        content: `Переход заблокирован: ${url}`,
      });
    });
  });
  wc.on('will-redirect', (event, legacyUrl) => {
    const url = event.url || legacyUrl;
    if (interceptClaudeOauthCallback(event, url, wc, 'will-redirect')) return;
    if (captureClaudeIdentity(url, wc)) {
      try {
        event.preventDefault();
      } catch (_) {
        /* ignore */
      }
      return;
    }
    // Never rewrite Mask/Incognito/OAuth redirects — auth/antibot chains need
    // the original webContents + cookie jar. preventDefault() leaves about:blank.
    if (tab.isPopup && isYandexAccountSyncUrl(url)) {
      try {
        event.preventDefault();
      } catch (_) {
        /* ignore */
      }
      foldYandexAccountSyncIntoOpener(tab, url);
      closeTab(tab.id);
      return;
    }
    if (tab.isPopup || tab.isMask || tab.isIncognito) return;
    if (shouldHijackRedirectToNewTab(tab.url || wc.getURL(), url, tab.redirectChainUntil)) {
      event.preventDefault();
      const mods = tab.lastClickMods || {};
      const activate = !((mods.ctrl || mods.meta) && !mods.shift) && !mods.middle;
      tab.lastUserGestureAt = 0;
      tab.redirectChainUntil = 0;
      void createTab(url, { ...maskCreateOptions(tab), activate });
    }
  });
  wc.on('did-start-navigation', (event, url, _isInPlace, isMainFrame) => {
    const main = typeof isMainFrame === 'boolean' ? isMainFrame : event?.isMainFrame !== false;
    if (main) {
      tab.chatContextNavigation = (tab.chatContextNavigation || 0) + 1;
      tab.offlineDialogFor = '';
      tab.pendingUrl = String(event?.url || url || '');
      if (tab.pendingUrl !== DIRECTOR_PAGE) tab.directorStarting = false;
      syncAuthUserAgent(wc, tab.pendingUrl);
    }
    if (!main || tab.isNtp || tab.isSystemAgent) return;
    const next = String(event?.url || url || '').replace(/#.*$/, '');
    const prev = String(tab.url || '').replace(/#.*$/, '');
    if (next && prev && next === prev) return;
    if (tab.pageLang) {
      tab.pageLang = null;
      emitState();
    }
  });
  wc.on('did-start-loading', () => {
    try {
      if (wc.isDestroyed?.()) return;
      if (typeof wc.isLoadingMainFrame === 'function' && !wc.isLoadingMainFrame()) return;
    } catch (_) {
      /* ignore */
    }
    markTabLoadStarted(tab, wc);
  });
  wc.on('did-stop-loading', () => {
    markTabLoadStopped(tab);
  });
  wc.on('destroyed', () => {
    if (tab._closing || tab._replacing || tab._resurrecting) return;
    if (!tabs.has(tab.id)) return;
    if (tab.view?.webContents && tab.view.webContents !== wc) return;
    const url = snapshotTabUrl(tab);
    if (url && /^https?:/i.test(url)) {
      resurrectTabView(tab, url);
      return;
    }
    markTabLoadStopped(tab);
  });
  wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame !== false) {
      if (validatedURL === DIRECTOR_PAGE && Number(errorCode) !== -3) {
        tab.directorStarting = false;
        tab.directorFailed = true;
      }
      markTabLoadStopped(tab);
    }
    if (captureClaudeIdentity(validatedURL, wc)) return;
    // ERR_UNKNOWN_URL_SCHEME: app link from an iframe or without will-navigate.
    if (Number(errorCode) === -302 && externalProtocol.isExternalAppProtocol(validatedURL)) {
      void promptOpenExternalProtocol({ url: validatedURL, pageUrl: tab.url || '', source: 'fail-load' });
      return;
    }
    if (isMainFrame === false) return;
    const from = tab.httpsUpgradeFrom;
    if (from && isHttpsNavFailure(errorCode, errorDescription)) {
      tab.httpsUpgradeFrom = '';
      tab.httpsFirstFallback = true;
      try {
        wc.loadURL(from);
      } catch (_) {
        tab.httpsFirstFallback = false;
      }
      return;
    }
    if (isOfflineNetFailure(errorCode, errorDescription)) {
      offerOfflineDialog(tab, {
        url: validatedURL,
        errorCode,
        errorDescription,
      });
      return;
    }
    const code = Number(errorCode || 0);
    if (code !== -20 && code !== -3 && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('schai:nav-fail', {
        url: validatedURL,
        errorCode: code,
        errorDescription: String(errorDescription || ''),
      });
    }
  });
  wc.on('did-navigate', (event, url, status) => {
    // Only a successful full document load can supply the editor's preload.
    // HTTP error pages can commit at the same URL. Never reuse them as scenes.
    const director = isDirectorRoute(url ?? event?.url);
    const responseCode = Number(status ?? event?.httpResponseCode);
    tab.directorFailed = director && responseCode >= 400;
    tab.directorDocumentId = director && !tab.directorFailed ? wc.id : null;
    tab.directorStarting = false;
    try {
      pageControl.invalidateRefs(wc);
      void invalidatePageAgentRefs(wc);
    } catch (_) {
      /* ignore */
    }
    // Новая страница — отказ «Не сейчас» от подстановки пароля больше не действует.
    tab.autofillDismissedOrigin = '';
    if (captureClaudeIdentity(url, wc)) return;
    tab.passwordOfferEpoch = (tab.passwordOfferEpoch || 0) + 1;
    if (tab.blockedTarget && /blocked\.html/i.test(String(url || ''))) {
      tab.url = `schai://blocked?u=${encodeURIComponent(tab.blockedTarget)}`;
      if (!tab.customTitle) tab.title = 'Сайт заблокирован';
      emitState();
      persistOpenTabs();
      return;
    }
    if (!tab.isNtp && !tab.isSystemAgent) {
      tab.httpsFirstFallback = false;
      tab.httpsUpgradeFrom = '';
      tab.url = url;
      if (isClaudeAuthHost(url) || /claude\.ai/i.test(String(url || ''))) {
        const claude = findLoadedExtension(CLAUDE_EXTENSION_ID);
        if (claude) keepExtensionServiceWorkerAlive(claude.id);
        dismissClaudeCookieWall(wc);
      } else {
        maybeStopExtensionServiceWorkerKeepAlive();
      }
      const hostHint = hintFromUrl(url);
      if (hostHint.foreign) applyPageLangHint(tab, hostHint);
      if (tab.isMessages) {
        syncMessagesUnreadFromTab(tab);
        if (!tab.customTitle) tab.title = 'Чаты';
      } else if (!tab.isHome) {
        tab.favicon = '';
      }
      // Incognito never writes history / search-query suggest index.
      if (!tab.isIncognito && !tab.isMessages && shouldRecordHistory(tab)) {
        browserData.pushHistory(userData(), { title: tab.title, url });
      }
    }
    emitState();
    persistOpenTabs();
    if (pendingPasswordOffer && pendingPasswordOffer.tabId === tab.id) {
      setTimeout(() => {
        if (pendingPasswordOffer && pendingPasswordOffer.tabId === tab.id) {
          emitPasswordOffer(pendingPasswordOffer);
        }
      }, 250);
    }
  });
  wc.on('did-navigate-in-page', (_e, url) => {
    try {
      pageControl.invalidateRefs(wc);
      void invalidatePageAgentRefs(wc);
    } catch (_) {
      /* ignore */
    }
    if (!tab.isNtp && !tab.isSystemAgent) tab.url = url;
    if (tab.isMessages) syncMessagesUnreadFromTab(tab);
    bindChromeWebStorePage(wc, url);
    emitState();
    persistOpenTabs();
    if (!tab.isNtp && !tab.isSystemAgent) {
      setTimeout(() => requestTabAutofill(tab), 400);
      setTimeout(() => void maybeOfferAutofillIfLoginForm(tab), 200);
      setTimeout(() => void maybeOfferAutofillIfLoginForm(tab), 1600);
    }
  });
  wc.on('did-finish-load', async () => {
    if (tab.isNtp) {
      tab.favicon = schaiTabIcon();
      try {
        wc.send('schai:bookmarks-updated', browserData.listBookmarks(userData()));
      } catch (_) {
        /* ignore */
      }
    } else if (tab.isMessages) {
      syncMessagesUnreadFromTab(tab);
      if (!tab.customTitle) tab.title = 'Чаты';
      emitState();
    } else if (!tab.isSystemAgent) {
      if (tab.isHome) tab.favicon = schaiTabIcon();
      if (!tab.isIncognito && shouldRecordHistory(tab)) {
        browserData.pushHistory(userData(), { title: tab.title, url: tab.url });
      }
      if (!tab.isIncognito && !tab.isMask) {
        // Sync auth tokens from browser storage first, then refresh chrome
        // identity from session/API only (never from browsed profile DOM).
        if (/schai\.ru/i.test(tab.url || '') && !/\/login/i.test(tab.url || '')) {
          await trySyncSiteSession({ quiet: true });
        }
        if (/^https:\/\/(www\.)?schai\.ru/i.test(tab.url || '') && !tab.isIncognito) {
          maybeAnnounceSchaiNotifications(tab);
        }
        await maybeRefreshProfileFromAuth(tab);
        await maybeSuggestMaskAfterFailedLogin(tab);
        await maybeAutoMaskBlockedPage(tab);
      } else if (tab.isMask) {
        await maybeRecoverMaskFailedLogin(tab);
      }
      // Re-probe password autofill after load (Mask / Incognito / normal).
      setTimeout(() => requestTabAutofill(tab), 700);
      setTimeout(() => requestTabAutofill(tab), 1800);
      setTimeout(() => requestTabAutofill(tab), 4500);
      setTimeout(() => void maybeOfferAutofillIfLoginForm(tab), 400);
      setTimeout(() => void maybeOfferAutofillIfLoginForm(tab), 1400);
      setTimeout(() => void maybeOfferAutofillIfLoginForm(tab), 2800);
      setTimeout(() => void maybeOfferAutofillIfLoginForm(tab), 5000);
      setTimeout(() => void maybeOfferAutofillIfLoginForm(tab), 8000);
      if (isAgentVisionLive(wc)) {
        void setAgentVisionLive(wc, true);
      }
      if (isAgentAttached(wc) && wc === agentHighlightWc) {
        void setAgentAttached(wc, true);
      }
      try {
        wc.send('schai:reprobe-page-lang');
      } catch (_) {
        /* ignore */
      }
      void probeTabLanguage(tab);
      if (!tab.customTitle) {
        const loadedTitle = String(wc.getTitle?.() || '').trim();
        if (loadedTitle && loadedTitle !== 'Новая вкладка') tab.title = loadedTitle;
      }
      layout();
      if (pendingPasswordOffer && pendingPasswordOffer.tabId === tab.id) {
        emitPasswordOffer(pendingPasswordOffer);
      }
      setTimeout(() => void probeTabLanguage(tab), 1600);
      bindChromeWebStorePage(wc, tab.url || wc.getURL?.() || '');
    }
    emitState();
  });
  wc.setWindowOpenHandler((details) => handleWebsiteWindowOpen(details, tab));
}

function makeTabView({
  ntp = false,
  incognito = false,
  systemAgent = false,
  mask = false,
  maskPartitionId = null,
  maskProfileArg = null,
  claudeOauth = false,
} = {}) {
  const prefs = {
    // Internal pages are local UI — keep off the extensions-enabled session.
    session:
      ntp || systemAgent
        ? shellSession()
        : mask && maskPartitionId
          ? maskSession(maskPartitionId)
          : incognito
            ? incognitoSession()
            : webSession(),
    // Mask uses the same web-preload (passwords + context menu + fingerprint via --schai-mask).
    preload: systemAgent
      ? path.join(__dirname, 'system-agent-preload.js')
      : ntp
        ? path.join(__dirname, 'newtab-preload.js')
        : claudeOauth
          ? path.join(__dirname, 'claude-oauth-preload.js')
          : path.join(__dirname, 'web-preload.js'),
    // web-preload imports local modules (passwords, branding, language).
    // Electron's sandboxed preload rejects those imports and aborts before
    // Chrome identity is installed, which makes Google reject the browser.
    sandbox: false,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: true,
  };
  if (mask && maskProfileArg) {
    prefs.additionalArguments = [maskProfileArg];
  }
  return new WebContentsView({ webPreferences: prefs });
}

/** Preload is fixed at WebContents creation — swap view when leaving/entering NTP. */
function replaceTabView(tab, { ntp, url }) {
  if (!tab || !mainWindow) return;
  if (devtoolsTabId === tab.id) closeDevTools();
  tab._replacing = true;
  try {
    mainWindow.contentView.removeChildView(tab.view);
  } catch (_) {
    /* ignore */
  }
  try {
    tab.view.webContents.close();
  } catch (_) {
    /* ignore */
  }
  tab._replacing = false;
  const view = makeTabView({ ntp: !!ntp, incognito: !!tab.isIncognito });
  tab.view = view;
  tab.isNtp = !!ntp;
  tab.isSystemAgent = false;
  tab.isMessages = false;
  mainWindow.contentView.addChildView(view);
  attachTabEvents(tab);
  if (ntp) {
    tab.title = 'Schai GPT';
    tab.url = 'schai://newtab';
    tab.favicon = schaiTabIcon();
    view.webContents.loadFile(path.join(__dirname, '../renderer/newtab.html'), {
      query: { v: '20260806' },
    });
  } else {
    tab.url = url;
    tab.favicon = tab.isHome ? schaiTabIcon() : '';
    view.webContents.loadURL(url);
  }
  layout();
}

function isReusableEmptyTab(tab) {
  if (!tab) return false;
  if (tab.isNtp) return true;
  if (tab.isSystemAgent) return false;
  const url = String(tab.url || '').trim().toLowerCase();
  if (!url || url === 'about:blank' || url === 'about:newtab' || url === 'schai://newtab') {
    return true;
  }
  return url.includes('newtab.html');
}

async function openUrlInEmptyTabOrNew(url, tab = activeTab()) {
  const target = String(url || '').trim();
  if (!target) return null;
  if (isReusableEmptyTab(tab)) {
    await loadUrlInTab(tab, target);
    emitState();
    return tab.id;
  }
  return createTab(target);
}

async function loadUrlInTab(tab, url) {
  if (!tab) return false;
  await maybeRepairGoogleCookiesForUrl(url);
  const gate = await guardNavigation(url);
  if (!gate.ok) {
    if (gate.reason === 'external-protocol') {
      await promptOpenExternalProtocol({ url, pageUrl: tab.url || '' });
      return true;
    }
    if (gate.blocked) {
      showBlockedInterstitial(tab, url, gate.verdict);
      return true;
    }
    return false;
  }
  if (
    tab &&
    !tab.isMask &&
    !tab.isIncognito &&
    !tab.isSystemAgent &&
    urlNeedsAutoMask(url, loadConfig(userData()).mask)
  ) {
    pushChatEvent({
      type: 'status',
      content: `Сайт в списке Маски — открываю в Маске: ${url}`,
    });
    await openMaskTab(url);
    return true;
  }
  if (tab.isSystemAgent && tab.isHome) {
    await createTab(url);
    return true;
  }
  if (tab.isNtp || tab.isSystemAgent) {
    replaceTabView(tab, { ntp: false, url });
    return true;
  }
  tab.isNtp = false;
  tab.url = url;
  if (!tab.isHome) tab.favicon = '';
  if (tab.isMask && tab.maskPartitionId) {
    await clearStaleMaskLoginCookies(maskSession(tab.maskPartitionId), url);
  }
  const wc = liveWebContents(tab);
  if (!wc) return false;
  wc.loadURL(url);
  return true;
}

async function createTab(
  url,
  {
    isHome = false,
    isNtp = false,
    openAgent = false,
    isIncognito = false,
    isSystemAgent = false,
    isMessages = false,
    isMask = false,
    maskPartitionId = null,
    activate = true,
    skipAutoMask = false,
    skipGuard = false,
    deferLoad = false,
    claudeOauth = false,
  } = {}
) {
  const id = `tab-${tabSeq++}`;
  if (/claude\.ai|anthropic\.com|claude\.com/i.test(String(url || ''))) {
    // Who opens claude.ai tabs? (double-tab investigation; top frames only, no args)
    const stack = String(new Error().stack || '')
      .split('\n')
      .slice(2, 7)
      .map((l) => l.trim().replace(/^at\s+/, '').replace(/\s*\(.*$/, ''))
      .join(' < ');
    claudeAuthLog('tab.create', { id, url: String(url).slice(0, 140), claudeOauth: !!claudeOauth, activate: !!activate, stack });
  }
  let maskMode = !!isMask && !isIncognito && !isSystemAgent && !isMessages;
  const ntp = !isSystemAgent && !isMessages && !maskMode && (isNtp || (!url && !isHome));
  const targetUrl = isSystemAgent
    ? 'schai://agent'
    : isMessages
      ? MESSAGES_URL
      : ntp
        ? newTabPageUrl()
        : url;

  if (!isSystemAgent && !isMessages && !ntp && isYandexAccountSyncUrl(targetUrl)) {
    const current = tabs.get(activeTabId);
    if (loadYandexAccountSyncInTab(current, targetUrl)) return current.id;
  }
  if (!isSystemAgent && !isMessages && !ntp && isSilentOAuthUrl(targetUrl)) {
    adoptSilentAuthWindow(targetUrl, null);
    return null;
  }
  if (isAuthMaskExemptUrl(targetUrl)) skipAutoMask = true;
  if (!claudeOauth && extensionHostAccess.isClaudeOAuthUrl(targetUrl)) claudeOauth = true;

  if (
    !skipAutoMask &&
    !maskMode &&
    !isIncognito &&
    !isSystemAgent &&
    !isMessages &&
    !ntp &&
    targetUrl &&
    urlNeedsAutoMask(targetUrl, loadConfig(userData()).mask)
  ) {
    maskMode = true;
    pushChatEvent({
      type: 'status',
      content: `Авто-Маска: ${targetUrl}`,
    });
  }

  let blockedGate = null;
  if (!ntp && !isSystemAgent && !isMessages && targetUrl && !deferLoad) {
    await maybeRepairGoogleCookiesForUrl(targetUrl);
  }
  if (!ntp && !isSystemAgent && !isMessages && targetUrl && !deferLoad) {
    if (skipGuard) {
      const local = localHeuristics(targetUrl);
      if (local.dangerous) blockedGate = { ok: false, blocked: true, verdict: local };
    } else {
      const gate = await guardNavigation(targetUrl);
      if (!gate.ok && !gate.blocked) {
        if (gate.reason === 'external-protocol') {
          void promptOpenExternalProtocol({ url: targetUrl, pageUrl: '' });
        }
        return null;
      }
      if (gate.blocked) blockedGate = gate;
    }
  }

  let maskPartition = null;
  let maskProfileArg = null;
  let maskModules = [];
  if (maskMode) {
    maskPartition = maskPartitionId || DEFAULT_MASK_PARTITION_ID;
    const maskCfg = normalizeMaskConfig(loadConfig(userData()).mask);
    // Persist generated seed back into settings when missing.
    const stored = loadConfig(userData()).mask;
    if (!stored?.fingerprint?.seed || String(stored.fingerprint.seed).length < 8) {
      saveConfig(userData(), { mask: maskCfg });
    }
    let runtime;
    try {
      runtime = await configureMaskSession(
        maskSession(maskPartition),
        maskCfg,
        maskPartition
      );
    } catch (err) {
      // Still open the Mask tab with UA/fingerprint profile even if session
      // hardening partially fails (e.g. broken CA files in an old install).
      pushChatEvent({
        type: 'status',
        content: `Маска: частичная инициализация (${err.message || err})`,
      });
      runtime = buildRuntimeProfile(maskCfg, {
        tabId: maskPartition,
        chromeVersion: process.versions.chrome || '',
      });
      try {
        const ses = maskSession(maskPartition);
        const ua =
          maskCfg.customUserAgent ||
          (maskCfg.chromeEmulation ? buildChromeUserAgent() : null);
        if (ua) ses.setUserAgent(ua);
      } catch (_) {
        /* ignore */
      }
    }
    maskProfileArg = encodeMaskProfileArg(runtime);
    maskModules = runtime.modules || activeModules(maskCfg);
    if (targetUrl) {
      await clearStaleMaskLoginCookies(maskSession(maskPartition), targetUrl);
    }
  }

  const deferredUrl = deferLoad && targetUrl && !ntp && !isSystemAgent && !isMessages ? targetUrl : '';
  const view = deferredUrl
    ? null
    : makeTabView({
        ntp,
        incognito: isIncognito,
        systemAgent: isSystemAgent,
        mask: maskMode,
        maskPartitionId: maskPartition,
        maskProfileArg,
        claudeOauth,
      });

  const tab = {
    id,
    title: isSystemAgent
      ? 'Schai'
      : isMessages
        ? 'Чаты'
        : maskMode
          ? 'Маска'
          : isIncognito
            ? 'Инкогнито'
            : isHome
              ? 'Schai'
              : ntp
                ? 'Schai GPT'
                : 'Новая вкладка',
    customTitle: '',
    url: isSystemAgent ? 'schai://agent' : isMessages ? MESSAGES_URL : ntp ? 'schai://newtab' : targetUrl,
    favicon: isHome || ntp || isSystemAgent ? schaiTabIcon() : isMessages ? messagesTabIcon() : '',
    loading: false,
    deferredUrl,
    maskProfileArg,
    view,
    isHome,
    isNtp: ntp,
    isSystemAgent: !!isSystemAgent,
    isMessages: !!isMessages,
    isIncognito: !!isIncognito,
    isMask: maskMode,
    maskPartitionId: maskPartition,
    maskModules,
    collapsed: false,
  };
  tab.collapsed = tabIsCollapsed(tab);

  tabs.set(id, tab);
  if (view) {
    mainWindow.contentView.addChildView(view);
    try {
      view.setBackgroundColor(ntp || isSystemAgent || isHome ? '#0e0f12' : '#ffffff');
    } catch (_) {
      /* ignore */
    }
    try {
      const firstBounds = contentBounds();
      view.setBounds(firstBounds);
      if (activate !== false) view.setVisible(true);
    } catch (_) {
      /* window may not have a size yet */
    }
    attachTabEvents(tab);

    if (isSystemAgent) {
      view.webContents.loadFile(path.join(__dirname, '../renderer/system-agent.html'));
    } else if (ntp) {
      view.webContents.loadFile(path.join(__dirname, '../renderer/newtab.html'), {
        query: { v: '20260806' },
      });
    } else if (blockedGate) {
      showBlockedInterstitial(tab, targetUrl, blockedGate.verdict);
    } else {
      syncAuthUserAgent(view.webContents, targetUrl);
      if (targetUrl === DIRECTOR_PAGE) void loadDirectorPage(tab, view.webContents);
      else view.webContents.loadURL(targetUrl);
    }
  }

  if (openAgent) {
    agentOpen = true;
    if (mainWindow) mainWindow.webContents.send('schai:focus-agent');
  }

  if (activate !== false) {
    switchTab(id);
    setTimeout(() => layout(), 80);
    setTimeout(() => layout(), 400);
  }
  else {
    try {
      view?.setVisible(false);
    } catch (_) {
      /* ignore */
    }
    layout();
    emitState();
  }
  persistOpenTabs();
  return id;
}

async function refreshMaskTabs(maskConfig) {
  const cfg = normalizeMaskConfig(maskConfig);
  const maskTabs = [...tabs.values()].filter((tab) => tab.isMask);
  const partitionIds = new Set([
    DEFAULT_MASK_PARTITION_ID,
    ...maskTabs.map((tab) => tab.maskPartitionId).filter(Boolean),
  ]);
  const runtimeByPartition = new Map();

  for (const partitionId of partitionIds) {
    const runtime = await configureMaskSession(
      maskSession(partitionId),
      cfg,
      partitionId
    );
    runtimeByPartition.set(partitionId, runtime);
  }

  for (const tab of maskTabs) {
    const partitionId = tab.maskPartitionId || DEFAULT_MASK_PARTITION_ID;
    const runtime =
      runtimeByPartition.get(partitionId) ||
      buildRuntimeProfile(cfg, {
        tabId: partitionId,
        chromeVersion: process.versions.chrome || '',
      });
    const currentUrl = tab.view?.webContents?.getURL?.() || tab.url || HOME_APP_URL;
    const oldView = tab.view;
    const view = makeTabView({
      mask: true,
      maskPartitionId: partitionId,
      maskProfileArg: encodeMaskProfileArg(runtime),
    });
    try {
      mainWindow.contentView.removeChildView(oldView);
    } catch (_) {
      /* ignore */
    }
    try {
      oldView?.webContents?.close();
    } catch (_) {
      /* ignore */
    }
    tab.view = view;
    tab.maskPartitionId = partitionId;
    tab.maskModules = runtime.modules || activeModules(cfg);
    mainWindow.contentView.addChildView(view);
    attachTabEvents(tab);
    view.webContents.loadURL(currentUrl);
  }

  layout();
  emitState();
  const active = activeTab();
  try {
    active?.view?.webContents?.focus();
  } catch (_) {
    /* ignore */
  }
}

function openAgentNewTab() {
  // Regular new tab. Sidebar stays closed unless the user opens «Агент» or asks it.
  return createTab(null, { isNtp: true, openAgent: false });
}

async function openSystemAgentTab(query = '', pane = '') {
  let tab = [...tabs.values()].find((item) => item.isSystemAgent);
  if (!tab) {
    const id = await createTab(null, { isSystemAgent: true });
    tab = tabs.get(id);
  } else {
    switchTab(tab.id);
  }
  const text = String(query || '').trim();
  if ((text || pane) && tab?.view?.webContents) {
    const wc = tab.view.webContents;
    if (wc.isLoadingMainFrame?.()) {
      await new Promise((resolve) => wc.once('did-finish-load', resolve));
    }
    // Let the agent UI own the ask flow so local chat state stays consistent.
    if (pane) wc.send('schai:system-settings-pane', pane);
    else wc.send('schai:system-seed-query', text);
  }
  return tab?.id || null;
}

function findMessagesTab() {
  return [...tabs.values()].find((item) => item.isMessages) || null;
}

async function openMessagesTab() {
  let tab = findMessagesTab();
  const active = activeTab();
  if (active && !active.isMessages) beforeMessagesTabId = active.id;

  if (!tab) {
    const id = await createTab(MESSAGES_URL, { isMessages: true });
    tab = tabs.get(id);
  } else {
    switchTab(tab.id);
    // Soft-pin: return to /messages if user navigated away inside the tab
    const current = String(tab.view?.webContents?.getURL?.() || tab.url || '');
    if (!/schai\.ru\/messages/i.test(current)) {
      try {
        await tab.view.webContents.loadURL(MESSAGES_URL);
        tab.url = MESSAGES_URL;
      } catch (_) {
        /* ignore */
      }
    }
  }
  if (tab && !tab.customTitle) tab.title = 'Чаты';
  syncMessagesUnreadFromTab(tab);
  emitState();
  return tab?.id || null;
}

async function toggleMessagesTab() {
  const active = activeTab();
  if (active?.isMessages) {
    const fallback =
      (beforeMessagesTabId && tabs.get(beforeMessagesTabId) && beforeMessagesTabId) ||
      [...tabs.values()].find((t) => !t.isMessages)?.id ||
      null;
    beforeMessagesTabId = null;
    if (fallback) switchTab(fallback);
    else await createTab(null, { isNtp: true });
    return null;
  }
  return openMessagesTab();
}

function openIncognitoTab() {
  return createTab(EMPTY_TAB_URL, { isIncognito: true });
}

/**
 * Fresh login jar for Mask. Partial clears (PHPSESSID without __ddg*) leave a
 * mismatched DDoS-Guard/Yii session and proxy.house rejects login intermittently.
 */
async function clearStaleMaskLoginCookies(ses, pageUrl) {
  try {
    const parsed = new URL(String(pageUrl || ''));
    if (!/^https?:$/i.test(parsed.protocol)) return;
    if (!/enter|login|signin|auth|lostpassword/i.test(parsed.pathname)) return;
    await ses.clearStorageData({
      origin: parsed.origin,
      storages: ['cookies', 'localstorage', 'sessionstorage', 'indexdb', 'cachestorage'],
    });
  } catch (_) {
    try {
      const parsed = new URL(String(pageUrl || ''));
      const cookies = await ses.cookies.get({ url: parsed.origin });
      await Promise.all(
        cookies.map((cookie) => ses.cookies.remove(parsed.origin, cookie.name))
      );
    } catch (_) {
      /* ignore */
    }
  }
}

function openMaskTab(url) {
  const raw = String(url || '').trim();
  let target = EMPTY_TAB_URL;
  if (raw && /^https?:\/\//i.test(raw)) target = raw;
  else if (raw && /^[\w.-]+\.[a-z]{2,}/i.test(raw)) target = `https://${raw}`;
  return createTab(target, { isMask: true });
}

function activeHttpUrlForMask() {
  const tab = tabs.get(activeTabId);
  const u = String(tab?.url || '').trim();
  if (/^https?:\/\//i.test(u) && !/^schai:/i.test(u)) return u;
  return '';
}

/** CLI: --schai-live-verify — Daily Mail translate hint + Mask Chrome UA on Google. */
async function runLiveVerify() {
  const outFile = path.join(app.getPath('userData'), 'live-verify.json');
  const report = {
    at: new Date().toISOString(),
    version: app.getVersion(),
    platform: process.platform,
    chrome: process.versions.chrome || '',
    dailyMail: { ok: false },
    maskGoogle: { ok: false },
  };
  const write = () => {
    try {
      fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
    } catch (_) {
      /* ignore */
    }
  };
  try {
    const dm =
      'https://www.dailymail.com/news/article-16070591/Meghan-Markle-talks-star-hit-Netflix-filmed-Britain-Harry-return-UK-six-years.html';
    const dmId = await createTab(dm, { activate: true });
    const dmTab = tabs.get(dmId);
    await new Promise((r) => setTimeout(r, 7000));
    await probeTabLanguage(dmTab);
    await new Promise((r) => setTimeout(r, 800));
    const lang = dmTab?.pageLang || null;
    let barVisible = false;
    try {
      barVisible = await mainWindow.webContents.executeJavaScript(
        `(() => {
          const el = document.getElementById('langBar');
          if (!el || el.classList.contains('hidden')) return false;
          const r = el.getBoundingClientRect();
          return r.width > 40 && r.height > 12;
        })()`,
        true
      );
    } catch (_) {
      barVisible = false;
    }
    report.dailyMail = {
      ok: !!(lang && lang.name && barVisible),
      pageLang: lang,
      barVisible,
      url: dmTab?.url || '',
    };
    write();

    const maskId = await openMaskTab('https://www.google.com/');
    const maskTab = tabs.get(maskId);
    const wc = liveWebContents(maskTab);
    await new Promise((r) => {
      if (!wc) return r();
      const done = () => r();
      wc.once('did-finish-load', done);
      setTimeout(done, 12000);
    });
    await new Promise((r) => setTimeout(r, 1500));
    let page = {};
    try {
      page = await wc.executeJavaScript(
        `(() => {
          const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
          return {
            ua: navigator.userAgent,
            vendor: navigator.vendor,
            platform: navigator.platform,
            brands: brands.map((b) => b.brand),
            uaPlatform: navigator.userAgentData && navigator.userAgentData.platform,
            chrome: !!(window.chrome && window.chrome.runtime),
            leak: /Electron|SchaiBrowser|Schai\\//i.test(navigator.userAgent),
          };
        })()`,
        true
      );
    } catch (err) {
      page = { error: String(err.message || err) };
    }
    const brands = Array.isArray(page.brands) ? page.brands : [];
    report.maskGoogle = {
      ok:
        !!page.chrome &&
        !page.leak &&
        brands.includes('Google Chrome') &&
        !brands.some((b) => /Electron|Schai/i.test(String(b))) &&
        (process.platform !== 'darwin' || /Macintosh|MacIntel/i.test(String(page.ua || '') + String(page.platform || ''))),
      page,
      sessionUa: wc?.getUserAgent?.() || '',
    };
    write();
  } catch (err) {
    report.error = String(err.message || err);
    write();
  }
}

/** CLI: --schai-ua-probe — default-session UA / Client Hints / Metrika allow */
async function runUaProbe() {
  const { createAdblock, isMetrikaCollectHost } = require('./adblock');
  const outFile = path.join(app.getPath('userData'), 'ua-probe.json');
  const headersSeen = [];
  const report = {
    at: new Date().toISOString(),
    version: app.getVersion(),
    platform: process.platform,
    chrome: process.versions.chrome || '',
    sessionUa: '',
    page: {},
    headers: [],
    metrikaRequest: null,
    adblockWouldAllowMetrikaOnSchai: null,
    adblockWouldAllowMetrikaOnOtherSite: null,
    adblockBlocksYandexAdsOnOtherSite: null,
  };
  const write = () => {
    try {
      fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
    } catch (_) {
      /* ignore */
    }
  };
  try {
    const ses = webSession();
    report.sessionUa = ses.getUserAgent?.() || '';
    try {
      const probeBlock = createAdblock({ persistUpdates: false });
      report.adblockWouldAllowMetrikaOnSchai = probeBlock.shouldAllow({
        url: 'https://mc.yandex.ru/metrika/tag.js',
        referrer: 'https://schai.ru/',
        resourceType: 'script',
        method: 'GET',
      });
      report.adblockWouldAllowMetrikaOnOtherSite = probeBlock.shouldAllow({
        url: 'https://mc.yandex.ru/metrika/tag.js',
        referrer: 'https://example.com/',
        resourceType: 'script',
        method: 'GET',
      });
      report.adblockBlocksYandexAdsOnOtherSite = !probeBlock.shouldAllow({
        url: 'https://an.yandex.ru/system/context.js',
        referrer: 'https://example.com/',
        resourceType: 'script',
        method: 'GET',
      });
    } catch (err) {
      report.adblockError = String(err.message || err);
    }
    const onSend = (details) => {
      const h = details.requestHeaders || {};
      const pick = (name) => {
        const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
        return key ? h[key] : '';
      };
      const row = {
        url: String(details.url || '').slice(0, 180),
        type: details.resourceType || '',
        userAgent: pick('User-Agent'),
        secChUa: pick('sec-ch-ua'),
        secChUaFull: pick('sec-ch-ua-full-version-list'),
        secChUaMobile: pick('sec-ch-ua-mobile'),
        secChUaPlatform: pick('sec-ch-ua-platform'),
      };
      headersSeen.push(row);
      if (isMetrikaCollectHost(require('./adblock').hostOf(details.url))) {
        report.metrikaRequest = row;
      }
    };
    try {
      ses.webRequest.onSendHeaders({ urls: ['https://*/*', 'http://*/*'] }, onSend);
    } catch (_) {
      /* ignore */
    }
    const tabId = await createTab('https://schai.ru/', { activate: true });
    const tab = tabs.get(tabId);
    const wc = liveWebContents(tab);
    await new Promise((r) => {
      if (!wc) return r();
      const done = () => r();
      wc.once('did-finish-load', done);
      setTimeout(done, 12000);
    });
    await new Promise((r) => setTimeout(r, 2500));
    try {
      report.page = await wc.executeJavaScript(
        `(() => {
          const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
          return {
            ua: navigator.userAgent,
            appVersion: navigator.appVersion,
            vendor: navigator.vendor,
            platform: navigator.platform,
            brands: brands.map((b) => ({ brand: b.brand, version: b.version })),
            uaPlatform: navigator.userAgentData && navigator.userAgentData.platform,
            chrome: !!(window.chrome && window.chrome.runtime),
            electronToken: /Electron\\//i.test(navigator.userAgent),
            schaiToken: /Schai\\//i.test(navigator.userAgent),
          };
        })()`,
        true
      );
    } catch (err) {
      report.page = { error: String(err.message || err) };
    }
    report.headers = headersSeen.filter((row) => /schai\.ru|mc\.yandex/i.test(row.url)).slice(0, 12);
    if (!report.headers.length) report.headers = headersSeen.slice(0, 8);
    write();
  } catch (err) {
    report.error = String(err.message || err);
    write();
  }
}

/** CLI: Schai.exe --schai-selftest-mask-login — real Mask tab login against proxy.house */
/**
 * CLI: --schai-claude-login-probe — verify claude.ai Cloudflare Turnstile passes with the
 * honest Electron identity, exercising the REAL web pipeline (session branding + web-preload
 * + syncAuthUserAgent) and driven in-process (no external CDP on the page, like a real user).
 */
async function runClaudeLoginProbe() {
  const outFile = path.join(app.getPath('userData'), 'claude-login-probe.json');
  const report = { at: new Date().toISOString(), version: app.getVersion(), results: {} };
  const write = () => {
    try { fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8'); } catch (_) {}
  };
  // Record the loaded Claude extension's content-script exclusions (did the CF patch apply?).
  try {
    const api = webSession().extensions || webSession();
    const all = api.getAllExtensions?.() || [];
    const claude = all.find((e) => /claude/i.test(String(e.name || '')));
    if (claude) {
      const mf = require('fs').readFileSync(require('path').join(claude.path, 'manifest.json'), 'utf8');
      const m = JSON.parse(mf);
      report.claudeExtension = {
        version: claude.version,
        content_scripts: (m.content_scripts || []).map((cs) => ({
          matches: cs.matches, all_frames: cs.all_frames, run_at: cs.run_at,
          exclude_matches: cs.exclude_matches || [],
        })),
      };
    }
  } catch (err) { report.claudeExtensionError = String(err && err.message || err); }
  write();

  const probeSession = async (label, ses) => {
    const res = { passed: false, steps: [] };
    report.results[label] = res;
    const win = new BrowserWindow({
      width: 1100, height: 850, show: true,
      webPreferences: { session: ses, preload: path.join(__dirname, 'web-preload.js'), sandbox: false, contextIsolation: true, nodeIntegration: false },
    });
    const wc = win.webContents;
    wc.on('will-navigate', (_e, u) => syncAuthUserAgent(wc, u));
    wc.on('did-start-navigation', (e, u, _ip, isMain) => { if (isMain !== false) syncAuthUserAgent(wc, e?.url || u); });
    syncAuthUserAgent(wc, 'https://claude.ai/login');
    try { await wc.loadURL('https://claude.ai/login'); } catch (_) {}
    const t0 = Date.now();
    await new Promise((resolve) => {
      const timer = setInterval(async () => {
        let info = {};
        try { info = await wc.executeJavaScript(`({t:document.title, ua:navigator.userAgent, hasLogin:!!document.querySelector('input[type=email],input[name=email]')||/continue with|sign in with|log in with|войти через/i.test(document.body?document.body.innerText:'')})`, true); } catch (_) {}
        const challenging = /момент|just a moment|проверя|security check|verif/i.test(String(info.t || ''));
        res.navUserAgent = info.ua;
        res.steps.push({ t: Number(((Date.now() - t0) / 1000).toFixed(0)), title: info.t, hasLogin: info.hasLogin, challenging });
        write();
        if (!challenging && (info.hasLogin || /sign in|log in/i.test(String(info.t || '')))) {
          res.passed = true; res.secondsToPass = Number(((Date.now() - t0) / 1000).toFixed(1));
          clearInterval(timer); resolve();
        } else if (Date.now() - t0 > 55000) { clearInterval(timer); resolve(); }
      }, 2500);
    });
    try { win.destroy(); } catch (_) {}
  };

  try {
    await probeSession('webSession', webSession());
    const { session } = require('electron');
    await probeSession('cleanPartition', session.fromPartition('schai-cf-probe-' + Date.now()));
  } catch (err) { report.error = String((err && err.message) || err); }
  write();
  setTimeout(() => { try { app.quit(); } catch (_) {} }, 500);
}

/**
 * CLI: --schai-claude-oauth-selftest — drives the REAL login flow up to the point a human is needed:
 *   open Claude panel → click «Log in» → capture the authorize URL the extension opens →
 *   hand the extension a synthetic oauth redirect (fake code, real state) through the same
 *   delivery path the page bridge uses → report what each stage did.
 * No credentials are used. The external harness (scripts/e2e-claude-oauth.js) additionally
 * attaches to the extension service worker over CDP to see the token-exchange request.
 */
async function runClaudeOauthSelftest() {
  const outFile = path.join(app.getPath('userData'), 'claude-oauth-selftest.json');
  const t0 = Date.now();
  const report = { at: new Date().toISOString(), version: app.getVersion(), steps: [] };
  const write = () => {
    try { fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8'); } catch (_) {}
  };
  const step = (name, data = {}) => {
    report.steps.push({ t: Number(((Date.now() - t0) / 1000).toFixed(1)), name, ...data });
    claudeAuthLog('selftest.' + name, data);
    write();
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const snap = await ensureClaudeExtensionLoaded((msg) => step('status', { msg }));
    step('extension', { ok: !!snap?.ok, id: snap?.id, workerRunning: claudeServiceWorkerRunning() });
    const opened = await openExtensionPopup(CLAUDE_EXTENSION_ID, {});
    step('panel-open', { result: JSON.stringify(opened).slice(0, 200) });

    const findPanel = () =>
      require("electron").webContents.getAllWebContents().find((w) => /^chrome-extension:\/\/fcoeoabgfenejglbffodgkkbkcdhcgfn\/sidepanel/i.test(String(w.getURL?.() || '')));
    let panel = null;
    for (let i = 0; i < 40 && !panel; i += 1) {
      panel = findPanel();
      if (!panel) await sleep(500);
    }
    if (!panel) throw new Error('side panel webContents not found');
    await sleep(2500);
    const before = await panel.executeJavaScript('document.body.innerText.slice(0,200)', true).catch(() => '');
    step('panel-before', { text: String(before).replace(/\s+/g, ' ') });

    const clicked = await panel.executeJavaScript(
      `(() => { const b=[...document.querySelectorAll('button,a,[role=button]')].find(e=>/log ?in|sign ?in|войти/i.test(e.textContent||'')); if(!b) return false; b.click(); return (b.textContent||'').trim(); })()`,
      true
    ).catch(() => false);
    step('click-login', { clicked });
    if (!clicked) throw new Error('Log in button not found');

    // watch every tab the extension opens
    const seen = new Set();
    let authUrl = '';
    let authWc = null;
    for (let i = 0; i < 40; i += 1) {
      for (const tab of tabs.values()) {
        const u = String(tab.url || '');
        if (/claude\.ai|anthropic|claude\.com/i.test(u) && !seen.has(u)) {
          seen.add(u);
          step('tab', { url: u.slice(0, 400) });
          if (!authUrl || /oauth\/authorize/.test(u)) {
            authUrl = u;
            authWc = liveWebContents(tab);
          }
        }
      }
      if (/oauth\/authorize/.test(authUrl)) break;
      await sleep(750);
    }
    if (!authUrl) throw new Error('extension did not open a claude.ai tab');

    // extract state / redirect_uri (may be nested inside returnTo)
    const params = {};
    let cur = authUrl;
    for (let depth = 0; depth < 4 && cur; depth += 1) {
      let u;
      try { u = new URL(cur, 'https://claude.ai'); } catch (_) { break; }
      for (const k of ['state', 'redirect_uri', 'client_id', 'code_challenge']) if (u.searchParams.get(k) && !params[k]) params[k] = u.searchParams.get(k);
      cur = u.searchParams.get('returnTo') || u.searchParams.get('return_to') || '';
    }
    step('authorize-params', {
      hasState: !!params.state,
      redirect_uri: params.redirect_uri || null,
      client_id: params.client_id ? params.client_id.slice(0, 8) + '…' : null,
      hasPkce: !!params.code_challenge,
    });
    const base = params.redirect_uri || `chrome-extension://${CLAUDE_EXTENSION_ID}/oauth_callback.html`;
    const fake = `${base}?code=SCHAI_SELFTEST_FAKE_CODE&state=${encodeURIComponent(params.state || 'unknown-state')}`;
    const delaySec = Number(((process.argv.find((a) => a.startsWith('--oauth-delay=')) || '').split('=')[1]) || 0);
    if (delaySec > 0) {
      step('waiting', { seconds: delaySec, note: 'emulates the user typing credentials' });
      await sleep(delaySec * 1000);
      step('worker-after-wait', { running: claudeServiceWorkerRunning() });
    }
    const route = ((process.argv.find((a) => a.startsWith('--oauth-route=')) || '').split('=')[1]) || 'direct';
    step('route', { route });
    if (route === 'postMessage') {
      // through the real preload bridge + IPC gate, exactly like the authorize page does
      await authWc.executeJavaScript(`window.postMessage({ type: 'schai:claude-oauth-redirect', url: ${JSON.stringify(fake)} }, location.origin)`, true);
      step('delivered', { via: 'page postMessage → preload → IPC' });
    } else if (route === 'navigate') {
      // the page tries to navigate to the extension URL (what claude.ai does after authorize)
      await authWc.executeJavaScript(`setTimeout(() => { location.href = ${JSON.stringify(fake)}; }, 50); true`, true).catch(() => {});
      step('delivered', { via: 'location.href = chrome-extension://… → will-navigate intercept' });
    } else {
      const delivered = await deliverClaudeOauthRedirect(fake, authWc);
      step('delivered', { result: JSON.stringify(delivered).slice(0, 600) });
    }
    let lastPanel = '';
    for (let i = 0; i < 12; i += 1) {
      await sleep(2500);
      const cur = findPanel() || panel;
      const txt = String(await cur.executeJavaScript('document.body.innerText.slice(0,300)', true).catch(() => '')).replace(/\s+/g, ' ');
      if (txt !== lastPanel) {
        step('panel-after', { text: txt, url: String(cur.getURL?.() || '').slice(0, 100) });
        lastPanel = txt;
      }
    }
    // what did the extension store?
    step('tabs-final', { urls: [...tabs.values()].map((t) => String(t.url || '').slice(0, 120)) });
  } catch (err) {
    step('error', { message: String((err && err.message) || err) });
  }
  report.done = true;
  write();
}

async function runSchaiMaskLoginSelftest() {
  const outFile = path.join(userData(), 'selftest-mask-login.json');
  const target = 'https://proxy.house/enter97';
  const report = {
    at: new Date().toISOString(),
    target,
    ok: false,
    loggedIn: false,
    steps: [],
  };
  const write = () => {
    try {
      fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
    } catch (_) {
      /* ignore */
    }
  };
  try {
    report.steps.push('openMaskTab');
    write();
    const tabId = await openMaskTab(target);
    const tab = tabs.get(tabId);
    if (!tab?.isMask || !tab.view?.webContents) {
      report.error = 'mask tab not created';
      write();
      app.quit();
      return;
    }
    const wc = tab.view.webContents;
    await new Promise((resolve) => {
      if (!wc.isLoadingMainFrame?.()) return resolve();
      wc.once('did-finish-load', resolve);
      setTimeout(resolve, 15000);
    });
    await new Promise((r) => setTimeout(r, 2000));
    report.finalUrl = wc.getURL();
    report.title = wc.getTitle();
    report.ua = wc.getUserAgent?.() || '';

    const page = await wc.executeJavaScript(
      `(() => {
        const text = (document.body && document.body.innerText || '').slice(0, 1800);
        const title = document.title || '';
        const email = document.querySelector('input[type="email"], input[placeholder="Email"], input[name*="email" i]');
        const pass = document.querySelector('input[type="password"]');
        const blocked = /cloudflare|attention required|access denied|just a moment|checking your browser|captcha|hcaptcha|turnstile|подозрительн|доступ запрещ/i.test(title + ' ' + text);
        const brands = navigator.userAgentData && navigator.userAgentData.brands
          ? navigator.userAgentData.brands.map((b) => b.brand).join(',')
          : '';
        return {
          title,
          hasEmail: !!email,
          hasPass: !!pass,
          blocked,
          chromeObj: !!(window.chrome && window.chrome.runtime),
          brands,
          pageUa: navigator.userAgent,
          sample: text.slice(0, 220),
        };
      })()`,
      true
    );
    report.page = page;
    report.ok = !!(page && page.hasEmail && page.hasPass && !page.blocked);
    report.steps.push(report.ok ? 'login-form-ok' : 'login-form-fail');
    write();

    if (!report.ok) {
      app.quit();
      return;
    }

    const matches = passwordVault.findPasswordForOrigin(userData(), 'https://proxy.house');
    const cred = matches[0];
    if (!cred?.username || !cred?.password) {
      report.error = 'no saved password for proxy.house';
      write();
      app.quit();
      return;
    }
    report.username = cred.username;
    report.steps.push('fill-submit');
    write();

    const navigated = new Promise((resolve) => {
      const done = () => {
        wc.removeListener('did-navigate', done);
        wc.removeListener('did-finish-load', done);
        resolve();
      };
      wc.on('did-navigate', done);
      wc.on('did-finish-load', done);
      setTimeout(done, 12000);
    });

    try {
      await Promise.race([
        wc.executeJavaScript(
          `(() => {
            const email = document.querySelector('input[type="email"], input[placeholder="Email"], input[name*="email" i]');
            const pass = document.querySelector('input[type="password"]');
            const set = (el, v) => {
              const proto = HTMLInputElement.prototype;
              const desc = Object.getOwnPropertyDescriptor(proto, 'value');
              if (desc && desc.set) desc.set.call(el, v); else el.value = v;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            if (email) set(email, ${JSON.stringify(cred.username)});
            if (pass) set(pass, ${JSON.stringify(cred.password)});
            const btn = [...document.querySelectorAll('button')].find((b) => /log\\s*in|войти/i.test(b.textContent || ''))
              || document.querySelector('button[type="submit"]');
            if (btn) { btn.disabled = false; btn.click(); }
            else if (pass && pass.form) pass.form.requestSubmit();
            return true;
          })()`,
          true
        ),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
    } catch (err) {
      report.submitError = String(err && err.message ? err.message : err);
    }

    await navigated;
    await new Promise((r) => setTimeout(r, 1500));
    report.finalUrl = wc.getURL();
    report.title = wc.getTitle();
    let after = null;
    try {
      after = await wc.executeJavaScript(
        `(() => ({
          url: location.href,
          title: document.title,
          text: (document.body && document.body.innerText || '').slice(0, 300),
          stillLogin: /enter97|\\/login|вход в систему/i.test(location.href + ' ' + document.title),
        }))()`,
        true
      );
    } catch (err) {
      report.afterError = String(err && err.message ? err.message : err);
    }
    report.afterLogin = after;
    report.loggedIn = !!(
      after &&
      !after.stillLogin &&
      /profile|proxies|my proxy/i.test(String(after.url || '') + ' ' + String(after.title || ''))
    );
    if (!report.loggedIn && /profile|proxies/i.test(String(report.finalUrl || ''))) {
      report.loggedIn = true;
    }
    report.steps.push(report.loggedIn ? 'logged-in' : 'login-failed');
    report.ok = report.loggedIn;
  } catch (err) {
    report.error = String(err && err.message ? err.message : err);
  }
  write();
  // --schai-mask-login-keep: leave window open on My Proxy after login (manual check).
  if (!process.argv.some((a) => a === '--schai-mask-login-keep')) {
    app.quit();
  }
}

async function maybeAutoMaskBlockedPage(tab) {
  if (!tab || tab.isMask || tab.isIncognito || tab.isNtp || tab.isSystemAgent) return;
  if (isAuthMaskExemptUrl(tab.url || tab.view?.webContents?.getURL?.() || '')) return;
  if (tab.maskAutoTried) return;
  const maskCfg = normalizeMaskConfig(loadConfig(userData()).mask);
  if (!maskCfg.autoDetect) return;
  const wc = tab.view?.webContents;
  if (!wc || wc.isDestroyed()) return;
  const pageUrl = tab.url || wc.getURL() || '';
  if (!/^https?:\/\//i.test(pageUrl)) return;
  let blocked = false;
  try {
    const sample = await wc.executeJavaScript(
      `(() => ({
        title: document.title || '',
        body: (document.body && (document.body.innerText || document.body.textContent) || '').slice(0, 2500)
      }))()`,
      true
    );
    blocked = pageLooksBlocked(sample?.title, sample?.body);
  } catch (_) {
    return;
  }
  if (!blocked) return;
  tab.maskAutoTried = true;
  showMaskSuggestion(tab, 'blocked');
}

function showMaskSuggestion(tab, reason) {
  if (!mainWindow || mainWindow.isDestroyed() || !tab) return;
  const now = Date.now();
  if (now - Number(tab.maskSuggestionAt || 0) < 60000) return;
  tab.maskSuggestionAt = now;
  const url = tab.url || tab.view?.webContents?.getURL?.() || '';
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch (_) {
    /* ignore */
  }
  mainWindow.webContents.send('schai:mask-suggestion', {
    tabId: tab.id,
    url,
    host,
    reason,
  });
}

async function pageStillShowsLoginForm(wc) {
  try {
    return await wc.executeJavaScript(
      `(() => {
        const pass = document.querySelector('input[type="password"]');
        if (!pass) return false;
        const style = getComputedStyle(pass);
        const rect = pass.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          rect.width > 0 && rect.height > 0;
      })()`,
      true
    );
  } catch (_) {
    return false;
  }
}

async function maybeSuggestMaskAfterFailedLogin(tab) {
  if (isAuthMaskExemptUrl(tab?.url || tab?.view?.webContents?.getURL?.() || '')) return;
  const attemptedAt = Number(tab?.loginAttemptAt || 0);
  if (!attemptedAt || Date.now() - attemptedAt > 30000) return;
  tab.loginAttemptAt = 0;
  const wc = tab.view?.webContents;
  if (!wc || wc.isDestroyed()) return;
  if (await pageStillShowsLoginForm(wc)) showMaskSuggestion(tab, 'login');
}

/** After a rejected Mask login, wipe jar + reload once so the next submit is clean. */
async function maybeRecoverMaskFailedLogin(tab) {
  const attemptedAt = Number(tab?.loginAttemptAt || 0);
  if (!attemptedAt || Date.now() - attemptedAt > 30000) return;
  if (tab.maskLoginRecoveredAt && Date.now() - tab.maskLoginRecoveredAt < 20000) {
    tab.loginAttemptAt = 0;
    return;
  }
  const wc = tab.view?.webContents;
  if (!wc || wc.isDestroyed() || !tab.maskPartitionId) return;
  if (!(await pageStillShowsLoginForm(wc))) {
    tab.loginAttemptAt = 0;
    return;
  }
  tab.loginAttemptAt = 0;
  tab.maskLoginRecoveredAt = Date.now();
  const pageUrl = tab.url || wc.getURL() || '';
  await clearStaleMaskLoginCookies(maskSession(tab.maskPartitionId), pageUrl);
  pushChatEvent({
    type: 'status',
    content: 'Маска: сайт отклонил вход — обновил сессию, попробуйте ещё раз.',
  });
  try {
    wc.reload();
  } catch (_) {
    /* ignore */
  }
}

function reorderTabs(fromId, toId, place = 'before') {
  const ids = [...tabs.keys()];
  const from = ids.indexOf(fromId);
  let to = ids.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return listTabsPublic();
  const [moved] = ids.splice(from, 1);
  to = ids.indexOf(toId);
  if (to < 0) return listTabsPublic();
  const insertAt = place === 'after' ? to + 1 : to;
  ids.splice(insertAt, 0, moved);
  const next = new Map();
  for (const id of ids) next.set(id, tabs.get(id));
  tabs.clear();
  for (const [id, tab] of next) tabs.set(id, tab);
  emitState();
  layout();
  return listTabsPublic();
}

let extensionPopupWin = null;
let vpnPanelWin = null;
/** @type {ReturnType<typeof createNotificationPermissions> | null} */
let notificationPermissions = null;
/** @type {ReturnType<typeof createSitePermissions> | null} */
let sitePermissions = null;

function openVpnPanel(anchor = {}) {
  if (vpnPanelWin && !vpnPanelWin.isDestroyed()) {
    vpnPanelWin.focus();
    return { ok: true, native: true };
  }
  const ax = Math.round(Number(anchor.x) || 0);
  const ay = Math.round(Number(anchor.y) || 0);
  const width = 340;
  const height = 390;
  const [winX, winY] = mainWindow?.getPosition?.() || [100, 100];
  vpnPanelWin = new BrowserWindow({
    width,
    height,
    x: ax ? Math.max(0, winX + ax - width + 20) : undefined,
    y: ay ? Math.max(0, winY + ay + 6) : undefined,
    title: 'Schai VPN',
    parent: mainWindow || undefined,
    modal: false,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    thickFrame: false,
    autoHideMenuBar: true,
    backgroundColor: '#141018',
    webPreferences: {
      preload: path.join(__dirname, 'vpn-panel-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  vpnPanelWin.on('closed', () => {
    vpnPanelWin = null;
  });
  // Menu-like: close when focus leaves (delay so <select> dropdowns don't kill it).
  vpnPanelWin.on('blur', () => {
    setTimeout(() => {
      if (!vpnPanelWin || vpnPanelWin.isDestroyed()) return;
      if (vpnPanelWin.isFocused()) return;
      try {
        vpnPanelWin.close();
      } catch (_) {
        /* ignore */
      }
    }, 200);
  });
  vpnPanelWin.once('ready-to-show', () => {
    if (vpnPanelWin && !vpnPanelWin.isDestroyed()) vpnPanelWin.show();
  });
  void vpnPanelWin.loadFile(path.join(__dirname, 'vpn-panel.html'));
  return { ok: true, native: true };
}

function findLoadedExtension(chromeId) {
  const ses = webSession();
  const api = ses.extensions || ses;
  return (
    api.getExtension?.(chromeId) ||
    (api.getAllExtensions?.() || []).find((e) => e.id === chromeId) ||
    null
  );
}

function activeChromeTabId() {
  const wc = liveWebContents(activeTab());
  if (!wc) return 0;
  try {
    return Number(wc.id) || 0;
  } catch {
    return 0;
  }
}

function chromeTabFromSchai(tab, index = 0) {
  const wc = liveWebContents(tab);
  const chromeId = wc ? Number(wc.id) || 0 : 0;
  const url = String(tab?.url || (wc && !wc.isDestroyed?.() && wc.getURL()) || '');
  const active = tab?.id === activeTabId;
  return {
    id: chromeId,
    index,
    windowId: 1,
    highlighted: active,
    active,
    pinned: false,
    discarded: false,
    autoDiscardable: true,
    incognito: !!tab?.isIncognito,
    selected: active,
    url,
    pendingUrl: url,
    title: String(tab?.customTitle || tab?.title || ''),
    status: wc?.isLoadingMainFrame?.() ? 'loading' : 'complete',
    favIconUrl: String(tab?.favicon || ''),
    groupId: -1,
  };
}

function chromeTabsSnapshot() {
  return [...tabs.values()].map((tab, index) => chromeTabFromSchai(tab, index));
}

function chromeTabById(tabId) {
  const id = Number(tabId);
  if (!id) return null;
  for (const tab of tabs.values()) {
    const row = chromeTabFromSchai(tab);
    if (Number(row.id) === id) return row;
  }
  return null;
}

const silentAuthWindows = [];

function adoptSilentAuthWindow(url, windowOptions = null) {
  const opts = { ...(windowOptions || {}) };
  const win = new BrowserWindow({
    ...opts,
    width: Math.max(420, Number(opts.width) || 480),
    height: Math.max(560, Number(opts.height) || 720),
    show: false,
    paintWhenInitiallyHidden: true,
    parent: undefined,
    modal: false,
    title: 'Schai auth',
  });
  silentAuthWindows.push(win);
  win.on('closed', () => {
    const idx = silentAuthWindows.indexOf(win);
    if (idx >= 0) silentAuthWindows.splice(idx, 1);
  });
  const wc = win.webContents;
  const closeSilent = () => {
    setTimeout(() => {
      try {
        if (!win.isDestroyed()) win.close();
      } catch (_) {
        /* ignore */
      }
    }, 80);
  };
  const grab = (_e, navUrl) => {
    const target = String(navUrl || (wc && !wc.isDestroyed?.() && wc.getURL()) || '');
    if (captureClaudeIdentity(target, wc)) {
      closeSilent();
      return;
    }
    if (!isYandexAccountSyncUrl(url) && !isYandexAccountSyncUrl(target)) return;
    if (target && /^https?:/i.test(target) && !isYandexAccountSyncUrl(target)) {
      closeSilent();
    }
  };
  try {
    wc.on('did-navigate', grab);
    wc.on('did-navigate-in-page', grab);
    wc.on('will-redirect', (event, navUrl) => grab(event, navUrl));
    wc.on('did-redirect-navigation', (event, navUrl) => grab(event, navUrl));
  } catch (_) {
    /* ignore */
  }
  const target = String(url || '').trim();
  const guest = opts.webContents;
  if (target && /^https?:/i.test(target) && !guest) {
    try {
      void wc.loadURL(target);
    } catch (_) {
      /* ignore */
    }
  }
  return wc;
}

function isSilentAuthContents(wc) {
  if (!wc) return false;
  return silentAuthWindows.some((win) => {
    try {
      return !win.isDestroyed() && win.webContents === wc;
    } catch {
      return false;
    }
  });
}

function captureClaudeIdentity(url, wc) {
  const silent = isSilentAuthContents(wc) || isSilentOAuthUrl(url);
  if (!extensionHostAccess.isClaudeIdentityRedirect(url, { silent })) return false;
  if (!extensionHostAccess.resolveIdentityRedirect(url, { silent })) return false;
  try {
    if (wc && !wc.isDestroyed?.()) {
      const current = String(wc.getURL() || '');
      const captured = extensionHostAccess.isClaudeIdentityRedirect(current, { silent });
      if (captured || extensionHostAccess.isIdentityRedirectUrl(url)) {
        setTimeout(() => {
          try {
            if (!wc.isDestroyed?.()) wc.close();
          } catch (_) {
            /* ignore */
          }
        }, 50);
      }
    }
  } catch (_) {
    /* ignore */
  }
  try {
    void extensionHostAccess.persistClaudeSessionCookies(webSession());
  } catch (_) {
    /* ignore */
  }
  const ext = findLoadedExtension(CLAUDE_EXTENSION_ID);
  if (ext) {
    setTimeout(() => {
      void wakeExtensionServiceWorker(ext);
    }, 200);
  }
  return true;
}

const lastClaudeOauthRedirect = { url: '', at: 0 };

/** Persistent trail of the Claude login flow (claude-auth.log in userData). Secrets are masked. */
function claudeAuthLog(event, data = {}) {
  try {
    const file = path.join(userData(), 'claude-auth.log');
    try {
      if (fs.statSync(file).size > 300000) fs.writeFileSync(file, '');
    } catch (_) {
      /* first write */
    }
    const safe = JSON.stringify({ ts: new Date().toISOString(), event, ...data })
      .replace(/([?&](?:code|state)=)[^&"\s]+/g, '$1***')
      .slice(0, 2500);
    fs.appendFileSync(file, `${safe}\n`);
  } catch (_) {
    /* ignore */
  }
}

function chromeTabForWebContents(wc) {
  for (const tab of tabs.values()) {
    if (liveWebContents(tab) === wc) return chromeTabFromSchai(tab);
  }
  return null;
}

async function deliverClaudeOauthRedirect(rawUrl, wc) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_) {
    return { ok: false, reason: 'bad_url' };
  }
  if (parsed.protocol !== 'chrome-extension:') return { ok: false, reason: 'scheme' };
  if (parsed.hostname !== CLAUDE_EXTENSION_ID) return { ok: false, reason: 'ext' };
  if (parsed.pathname !== '/oauth_callback.html') return { ok: false, reason: 'path' };
  if (!parsed.searchParams.has('code') || !parsed.searchParams.has('state')) {
    return { ok: false, reason: 'params' };
  }
  claudeAuthLog('oauth.redirect.received', { from: String(wc?.getURL?.() || '').slice(0, 160), hasCode: true });
  if (lastClaudeOauthRedirect.url === parsed.href && Date.now() - lastClaudeOauthRedirect.at < 8000) {
    claudeAuthLog('oauth.redirect.deduped');
    return { ok: true, deduped: true };
  }
  lastClaudeOauthRedirect.url = parsed.href;
  lastClaudeOauthRedirect.at = Date.now();
  const sourceUrl = String(wc && !wc.isDestroyed?.() ? wc.getURL() : '') || 'https://claude.ai/oauth/authorize';
  const result = await extensionExternalMessaging.deliverExternalMessage(webSession(), {
    extensionId: CLAUDE_EXTENSION_ID,
    origin: 'https://claude.ai',
    url: sourceUrl,
    message: { type: 'oauth_redirect', redirect_uri: parsed.href },
    tab: chromeTabForWebContents(wc),
  });
  claudeAuthLog('oauth.redirect.delivered', { result: JSON.stringify(result).slice(0, 400) });
  return { ok: true, result };
}

/**
 * Second, page-script-independent route: when claude.ai tries to navigate (or is redirected) to
 * chrome-extension://<claude>/oauth_callback.html?code&state, Chromium would show an error page.
 * Cancel that navigation and hand the redirect to the extension ourselves.
 */
function interceptClaudeOauthCallback(event, url, wc, via) {
  if (!/^chrome-extension:\/\/fcoeoabgfenejglbffodgkkbkcdhcgfn\/oauth_callback\.html\?/i.test(String(url || ''))) {
    return false;
  }
  try {
    event.preventDefault();
  } catch (_) {
    /* ignore */
  }
  claudeAuthLog('oauth.navigation.intercepted', { via, from: String(wc?.getURL?.() || '').slice(0, 120) });
  void deliverClaudeOauthRedirect(url, wc);
  return true;
}

ipcMain.on('schai:claude-oauth-redirect', (event, rawUrl) => {
  const wc = event.sender;
  const sourceUrl = String(wc?.getURL?.() || '');
  claudeAuthLog('oauth.ipc.claude-oauth-redirect', { from: sourceUrl.slice(0, 160), accepted: extensionHostAccess.isClaudeAuthorizeUrl(sourceUrl) });
  if (!extensionHostAccess.isClaudeAuthorizeUrl(sourceUrl)) return;
  void deliverClaudeOauthRedirect(rawUrl, wc);
});

function loadExtensionPanelUrl(wc, url) {
  if (!wc || wc.isDestroyed?.()) return { ok: false, reason: 'no_view' };
  const target = String(url || '').trim();
  if (!target || extensionSidePanel.isOptionsHtml(target)) {
    return { ok: false, reason: 'options_blocked' };
  }
  const go = () => {
    try {
      void wc.loadURL(target);
      return { ok: true, url: target };
    } catch (_) {
      try {
        if (typeof wc.reloadIgnoringCache === 'function') wc.reloadIgnoringCache();
        else wc.reload();
        return { ok: true, url: target, reloaded: true };
      } catch {
        return { ok: false, reason: 'reload_failed' };
      }
    }
  };
  const current = String((!wc.isDestroyed?.() && wc.getURL()) || '');
  // Same chrome-extension:// URL is often a no-op — React keeps a dead #root.
  if (current && target === current && !/^about:blank/i.test(current)) {
    try {
      void Promise.resolve(wc.loadURL('about:blank'))
        .catch(() => {})
        .finally(() => {
          setTimeout(() => {
            try {
              if (!wc.isDestroyed?.()) void wc.loadURL(target);
            } catch (_) {
              try {
                if (!wc.isDestroyed?.()) wc.reload();
              } catch {
                /* ignore */
              }
            }
          }, 40);
        });
      return { ok: true, url: target, remount: true };
    } catch (_) {
      return go();
    }
  }
  return go();
}

function reloadExtensionAgentSlot() {
  const wc = extensionPanelView?.webContents;
  if (!wc || wc.isDestroyed?.()) return { ok: false, reason: 'no_view' };
  const url = extensionPanelUrl || wc.getURL();
  if (!url || extensionSidePanel.isOptionsHtml(url)) {
    return { ok: false, reason: 'options_blocked' };
  }
  return loadExtensionPanelUrl(wc, url);
}

const extensionFetchDebug = [];

async function fetchClaudeWithSession(details = {}) {
  const url = String(details.url || '').trim();
  if (!url || !/^https:\/\//i.test(url)) return null;
  if (!extensionHostAccess.isClaudeFamilyUrl(url)) return null;
  const method = String(details.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    return { status: 0, ok: false, body: '', error: 'unsupported method' };
  }
  const requestBody = typeof details.body === 'string' ? details.body : '';
  if (process.env.SCHAI_TEST_CLAUDE_PANEL === '1') {
    extensionFetchDebug.push({
      at: Date.now(),
      method,
      url: url.split('?')[0],
      bodyLength: requestBody.length,
      headerNames: Object.keys(details.headers || {}).map((name) => String(name).toLowerCase()),
    });
  }
  if (requestBody.length > 1024 * 1024) {
    return { status: 0, ok: false, body: '', error: 'request body too large' };
  }
  const ses = webSession();
  await extensionHostAccess.refreshClaudeCookieCache(ses);
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    origin = 'https://claude.ai';
  }
  const cookie = extensionHostAccess.cookieHeaderByOrigin.get(origin) || '';
  try {
    const requestHeaders = {
      Accept: 'application/json, text/html;q=0.9,*/*;q=0.8',
      Cookie: cookie,
      Referer: 'https://claude.ai/',
    };
    const allowedHeaders = new Set([
      'accept',
      'authorization',
      'content-type',
      'anthropic-version',
      'x-api-key',
      'x-app',
    ]);
    for (const [name, value] of Object.entries(details.headers || {})) {
      if (!allowedHeaders.has(String(name).toLowerCase())) continue;
      requestHeaders[name] = String(value);
    }
    const request = { method, headers: requestHeaders };
    if (method === 'POST') request.body = requestBody;
    const res = await net.fetch(url, {
      ...request,
    });
    if (process.env.SCHAI_TEST_CLAUDE_PANEL === '1') {
      extensionFetchDebug.push({
        at: Date.now(),
        response: res.status,
        method,
        url: url.split('?')[0],
      });
    }
    const responseBody = await res.text();
    const responseHeaders = {};
    try {
      res.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });
    } catch (_) {
      /* ignore */
    }
    return { status: res.status, ok: res.ok, body: responseBody, headers: responseHeaders };
  } catch (err) {
    return { status: 0, ok: false, body: '', error: String(err.message || err) };
  }
}

function hideExtensionAgentSlot() {
  extensionPanelVisible = false;
  maybeStopExtensionServiceWorkerKeepAlive();
  if (extensionPanelView) {
    try {
      extensionPanelView.setVisible(false);
    } catch (_) {
      /* ignore */
    }
  }
}

function destroyExtensionAgentSlot() {
  hideExtensionAgentSlot();
  const orphans = detachOpenerChildren(EXTENSION_SLOT_OPENER_ID);
  if (extensionPanelView && mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.contentView.removeChildView(extensionPanelView);
    } catch (_) {
      /* ignore */
    }
  }
  try {
    extensionPanelView?.webContents?.close();
  } catch (_) {
    /* ignore */
  }
  extensionPanelView = null;
  extensionPanelExtId = null;
  extensionPanelUrl = '';
  for (const { child, url } of orphans) {
    if (!tabs.has(child.id)) continue;
    if (liveWebContents(child)) continue;
    resurrectTabView(child, url);
  }
}

function attachExtensionPanelConsole(wc) {
  if (!wc || wc.__schaiPanelConsole) return;
  wc.__schaiPanelConsole = true;
  wc.on('will-redirect', (event, legacyUrl) => {
    const next = event.url || legacyUrl;
    if (captureClaudeIdentity(next, wc)) return;
    bounceSlotAwayFromClaudeSite(wc, next, event);
  });
  wc.on('will-navigate', (event, url) => {
    if (captureClaudeIdentity(url, wc)) {
      try {
        event.preventDefault();
      } catch (_) {
        /* ignore */
      }
      return;
    }
    bounceSlotAwayFromClaudeSite(wc, url, event);
  });
  wc.on('did-navigate', (_e, url) => {
    captureClaudeIdentity(url, wc);
    bounceSlotAwayFromClaudeSite(wc, url, null);
  });
  wc.on('did-frame-navigate', (_e, url, _http, _ok, isMain) => {
    if (!isMain) return;
    bounceSlotAwayFromClaudeSite(wc, url, null);
  });
  wc.on('dom-ready', () => {
    try {
      void wc.insertCSS(
        'html,body,#root{background:#14120f!important;color:#f5f0eb;min-height:100vh;margin:0}'
      );
    } catch (_) {
      /* ignore */
    }
    dismissClaudeCookieWall(wc);
  });
  wc.on('did-finish-load', () => {
    dismissClaudeCookieWall(wc);
    schedulePanelHydrateCheck(wc);
  });
  wc.on('console-message', (_e, level, message, line, sourceId) => {
    extensionPanelLogs.push({
      at: Date.now(),
      level,
      message: String(message || ''),
      line,
      source: String(sourceId || ''),
    });
    if (extensionPanelLogs.length > 80) extensionPanelLogs.splice(0, extensionPanelLogs.length - 80);
    if (level >= 2) {
      pushChatEvent({
        type: 'status',
        content: `Claude: ${String(message || '').slice(0, 180)}`,
      });
    }
  });
  const noteFail = (kind, code, desc, url) => {
    extensionPanelLogs.push({
      at: Date.now(),
      level: 3,
      message: `${kind} ${code} ${desc || ''} ${url || ''}`.trim(),
    });
    pushChatEvent({
      type: 'status',
      content: `Claude не загрузился (${code}): ${desc || url || ''}`,
    });
  };
  wc.on('did-fail-load', (_e, code, desc, url) => noteFail('fail-load', code, desc, url));
  wc.on('did-fail-provisional-load', (_e, code, desc, url) =>
    noteFail('fail-provisional', code, desc, url)
  );
  try {
    const ses = wc.session;
    if (ses?.webRequest && !ses.__schaiPanelRequestHook) {
      ses.__schaiPanelRequestHook = true;
      ses.webRequest.onErrorOccurred((details) => {
        if (!extensionPanelView || details.webContentsId !== extensionPanelView.webContents?.id) {
          return;
        }
        extensionPanelLogs.push({
          at: Date.now(),
          level: 3,
          message: `request-fail ${details.error || ''} ${details.url || ''}`.trim(),
        });
        if (extensionPanelLogs.length > 80) extensionPanelLogs.splice(0, extensionPanelLogs.length - 80);
      });
    }
  } catch (_) {
    /* ignore */
  }
}

function bounceSlotAwayFromClaudeSite(wc, url, event) {
  const target = String(url || '');
  if (!wc || wc.isDestroyed?.()) return false;
  if (!/^https?:/i.test(target)) return false;
  if (extensionHostAccess.isIdentityRedirectUrl(target)) return false;
  if (!isClaudeAuthHost(target) && !/claude\.ai/i.test(target)) return false;
  try {
    event?.preventDefault?.();
  } catch (_) {
    /* ignore */
  }
  const stay = extensionPanelUrl;
  if (stay && /^chrome-extension:\/\//i.test(stay) && /sidepanel\.html/i.test(stay)) {
    const current = String((!wc.isDestroyed?.() && wc.getURL()) || '');
    if (current !== stay) {
      setTimeout(() => {
        try {
          if (!wc.isDestroyed?.()) void wc.loadURL(stay);
        } catch (_) {
          /* ignore */
        }
      }, 0);
    }
  }
  return true;
}

function dismissClaudeCookieWall(wc) {
  if (!wc || wc.isDestroyed?.()) return;
  const script = `
    (function(){
      const clickAccept = (root) => {
        const nodes = [...(root || document).querySelectorAll('button,[role="button"],a')];
        const btn = nodes.find((el) => {
          const id = String(el.id || '');
          const text = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
          return /onetrust-accept-btn-handler/i.test(id) ||
            /^(Accept|Accept all|Accept All|I agree|Agree|Принять|Принять все)$/i.test(text);
        });
        if (btn) { btn.click(); return true; }
        const banner = (root || document).querySelector('#onetrust-banner-sdk,#onetrust-consent-sdk');
        if (banner) {
          banner.style.setProperty('display','none','important');
          return true;
        }
        return false;
      };
      clickAccept(document);
      try {
        for (const frame of document.querySelectorAll('iframe')) {
          try { clickAccept(frame.contentDocument); } catch (_) {}
        }
      } catch (_) {}
      return true;
    })()
  `;
  void wc.executeJavaScript(script).catch(() => {});
}

function findClaudeWorker() {
  const ses = session.defaultSession;
  try {
    return extensionExternalMessaging.findWorker(ses, CLAUDE_EXTENSION_ID);
  } catch {
    return null;
  }
}

async function wakeExtensionServiceWorker(ext) {
  const ses = session.defaultSession;
  const id = String(ext?.id || CLAUDE_EXTENSION_ID);
  if (!id) return { ok: false, reason: 'no_id' };
  const scope = `chrome-extension://${id}/`;
  const existing = findClaudeWorker();
  if (existing) {
    holdExtensionServiceWorkerTask(existing);
    return { ok: true, already: true, scope, versionId: existing.versionId };
  }
  if (claudeServiceWorkerRunning()) {
    return { ok: true, already: true, scope };
  }
  if (typeof ses.serviceWorkers?.startWorkerForScope !== 'function') {
    return { ok: false, reason: 'no_api', scope };
  }
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const live = findClaudeWorker();
    if (live) {
      holdExtensionServiceWorkerTask(live);
      return { ok: true, already: true, scope, versionId: live.versionId };
    }
    try {
      const worker = await Promise.race([
        ses.serviceWorkers.startWorkerForScope(scope),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('startWorkerForScope timeout')), 2500)
        ),
      ]);
      holdExtensionServiceWorkerTask(worker);
      if (worker || claudeServiceWorkerRunning()) {
        return { ok: true, scope, versionId: worker?.versionId, attempt };
      }
    } catch (err) {
      lastErr = String(err.message || err);
    }
    await new Promise((resolve) => setTimeout(resolve, 160 * (attempt + 1)));
  }
  return { ok: claudeServiceWorkerRunning(), error: lastErr, scope };
}

async function recoverClaudeWorker(reason = 'wake') {
  if (extensionReloadInProgress) return { ok: false, reason: 'reload' };
  if (Date.now() - extensionPanelRecoverAt < 4000) return { ok: false, reason: 'throttled' };
  extensionPanelRecoverAt = Date.now();
  const ext = findLoadedExtension(CLAUDE_EXTENSION_ID) || { id: CLAUDE_EXTENSION_ID };
  if (!findLoadedExtension(CLAUDE_EXTENSION_ID) && registeredClaudeExtension()) {
    await ensureClaudeExtensionLoaded((msg) => pushChatEvent({ type: 'status', content: msg }));
  }
  const woke = await wakeExtensionServiceWorker(ext);
  keepExtensionServiceWorkerAlive(ext.id || CLAUDE_EXTENSION_ID);
  ensureClaudeKeepAliveClient(ext.id || CLAUDE_EXTENSION_ID);
  return { ok: !!(woke && woke.ok) || claudeServiceWorkerRunning(), reason, woke };
}

async function recoverClaudePanel(reason = 'unreachable') {
  const worker = await recoverClaudeWorker(reason);
  if (worker.ok) return { ok: true, reason, remount: false };
  if (Date.now() - extensionPanelRemountAt < 20000) return { ok: false, reason: 'remount_throttled' };
  const wc = extensionPanelView?.webContents;
  const stay = String(extensionPanelUrl || '');
  if (!extensionPanelVisible || !wc || wc.isDestroyed?.() || !/sidepanel\.html/i.test(stay)) {
    return { ok: !!worker.ok, reason, remount: false };
  }
  extensionPanelRemountAt = Date.now();
  pushChatEvent({
    type: 'status',
    content: `Claude: воркер молчит (${reason}), пересобираю панель`,
  });
  loadExtensionPanelUrl(wc, stay);
  return { ok: true, reason, remount: true };
}

function registerClaudeOffscreenIpc() {
  const bind = ipcMain.handle.bind(ipcMain);
  for (const channel of [
    'schai:ext-offscreen-create',
    'schai:ext-offscreen-has',
    'schai:ext-offscreen-close',
  ]) {
    try {
      ipcMain.removeHandler(channel);
    } catch (_) {
      /* ignore */
    }
  }
  bind('schai:ext-offscreen-create', async () => {
    ensureClaudeKeepAliveClient(CLAUDE_EXTENSION_ID);
    return { ok: true };
  });
  bind('schai:ext-offscreen-has', async () =>
    !!(claudeKeepAliveWin && !claudeKeepAliveWin.isDestroyed())
  );
  bind('schai:ext-offscreen-close', async () => {
    if (claudeKeepAliveWin && !claudeKeepAliveWin.isDestroyed()) {
      try {
        claudeKeepAliveWin.close();
      } catch (_) {
        /* ignore */
      }
    }
    return { ok: true };
  });
}

function ensureClaudeKeepAliveClient(extId) {
  const id = String(extId || CLAUDE_EXTENSION_ID);
  if (!id) return;
  if (claudeKeepAliveWin && !claudeKeepAliveWin.isDestroyed()) return;
  try {
    claudeKeepAliveWin = new BrowserWindow({
      show: false,
      width: 8,
      height: 8,
      skipTaskbar: true,
      frame: false,
      focusable: false,
      webPreferences: {
        session: session.defaultSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    claudeKeepAliveWin.on('closed', () => {
      claudeKeepAliveWin = null;
    });
    void claudeKeepAliveWin.loadURL(`chrome-extension://${id}/offscreen.html`);
  } catch (_) {
    claudeKeepAliveWin = null;
  }
}

function attachClaudeServiceWorkerWatch(ses) {
  if (claudeSwWatchInstalled || !ses?.serviceWorkers?.on) return;
  claudeSwWatchInstalled = true;
  try {
    ses.serviceWorkers.on('running-status-changed', (details) => {
      const scope = String(details?.scope || '');
      if (!scope.includes(CLAUDE_EXTENSION_ID)) return;
      if (details.runningStatus === 'running') {
        try {
          const worker = ses.serviceWorkers.getWorkerFromVersionID(details.versionId);
          holdExtensionServiceWorkerTask(worker);
        } catch (_) {
          /* ignore */
        }
        return;
      }
      if (details.runningStatus === 'stopping' || details.runningStatus === 'stopped') {
        // Wake only — remounting a live panel is what paints “Can't reach”.
        void recoverClaudeWorker(`sw-${details.runningStatus}`);
      }
    });
  } catch (_) {
    /* ignore */
  }
}

function schedulePanelHydrateCheck(wc) {
  const run = async () => {
    if (!wc || wc.isDestroyed?.() || !extensionPanelVisible) return;
    const stay = String(extensionPanelUrl || '');
    const href = String(wc.getURL() || '');
    if (!stay || !/sidepanel\.html/i.test(stay)) return;
    try {
      const snap = await wc.executeJavaScript(`
        (function(){
          const root = document.getElementById('root');
          const html = String(root && root.innerHTML || '');
          const text = String(document.body && document.body.innerText || '');
          let frames = '';
          let iframeCount = 0;
          try {
            const nodes = [...document.querySelectorAll('iframe')];
            iframeCount = nodes.length;
            frames = nodes.map((f) => {
              try {
                return String(f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerText || '');
              } catch (_) {
                return '';
              }
            }).join('\\n');
          } catch (_) {}
          const blob = text + '\\n' + frames + '\\n' + html;
          const unreachable = /Can't reach the Claude extension|didn['’]t respond|check that the extension is enabled/i.test(blob);
          const fallback = !!(root && root.dataset && root.dataset.schaiFallback === '1');
          const empty = !html.trim() || (/animate-spin/.test(html) && html.length < 400);
          return { fallback, empty, rootLen: html.length, unreachable, iframeCount, href: String(location.href || '') };
        })()
      `);
      if (snap && snap.unreachable) {
        await recoverClaudeWorker('panel-unreachable');
        return;
      }
      if (/^https?:/i.test(href) && /claude\.ai/i.test(href)) {
        bounceSlotAwayFromClaudeSite(wc, href, null);
      }
      if (!/sidepanel\.html/i.test(href)) return;
      if (snap && snap.iframeCount > 0) return;
      if (!snap || snap.rootLen > 800) return;
      if (!snap.fallback && !snap.empty) return;
      if (Date.now() - extensionPanelHydrateRetryAt < 12000) return;
      extensionPanelHydrateRetryAt = Date.now();
      loadExtensionPanelUrl(wc, stay);
    } catch (_) {
      /* ignore */
    }
  };
  setTimeout(() => void run(), 4000);
}

function holdExtensionServiceWorkerTask(worker) {
  if (!worker || typeof worker.startTask !== 'function') return;
  try {
    const versionId = worker.versionId;
    if (
      extensionPanelSwTask &&
      extensionPanelSwVersionId != null &&
      extensionPanelSwVersionId === versionId
    ) {
      return;
    }
    for (const old of extensionPanelSwTasks) {
      try {
        old?.end?.();
      } catch (_) {
        /* ignore */
      }
    }
    extensionPanelSwTasks.clear();
    const task = worker.startTask();
    if (task) extensionPanelSwTasks.add(task);
    extensionPanelSwTask = task || extensionPanelSwTask;
    extensionPanelSwVersionId = versionId;
  } catch (_) {
    /* ignore */
  }
}

function keepExtensionServiceWorkerAlive(extId) {
  clearInterval(extensionPanelSwTimer);
  const id = String(extId || CLAUDE_EXTENSION_ID);
  if (!id) return;
  ensureClaudeKeepAliveClient(id);
  const ping = () => {
    void (async () => {
      if (claudeServiceWorkerRunning()) {
        const live = findClaudeWorker();
        if (live) holdExtensionServiceWorkerTask(live);
        return;
      }
      await recoverClaudeWorker('sw-ping-dead');
    })();
  };
  ping();
  extensionPanelSwTimer = setInterval(ping, 10000);
}

function stopExtensionServiceWorkerKeepAlive() {
  clearInterval(extensionPanelSwTimer);
  extensionPanelSwTimer = null;
  for (const task of extensionPanelSwTasks) {
    try {
      task?.end?.();
    } catch (_) {
      /* ignore */
    }
  }
  extensionPanelSwTasks.clear();
  extensionPanelSwTask = null;
  extensionPanelSwVersionId = null;
  if (claudeKeepAliveWin && !claudeKeepAliveWin.isDestroyed()) {
    try {
      claudeKeepAliveWin.close();
    } catch (_) {
      /* ignore */
    }
  }
  claudeKeepAliveWin = null;
}

function claudeTabIsOpen() {
  return [...tabs.values()].some((tab) => /claude\.ai/i.test(String(tab?.url || '')));
}

function maybeStopExtensionServiceWorkerKeepAlive() {
  if (extensionPanelVisible || claudeTabIsOpen()) return;
  if (findLoadedExtension(CLAUDE_EXTENSION_ID) || registeredClaudeExtension()) {
    keepExtensionServiceWorkerAlive(CLAUDE_EXTENSION_ID);
    return;
  }
  stopExtensionServiceWorkerKeepAlive();
}

function claudeServiceWorkerRunning() {
  try {
    const running = session.defaultSession.serviceWorkers.getAllRunning?.() || {};
    return Object.values(running).some((info) =>
      String(info?.scope || '').includes(CLAUDE_EXTENSION_ID)
    );
  } catch {
    return false;
  }
}

function registeredClaudeExtension() {
  const items = extensionsManager.listRegistryItems(userData());
  return (
    items.find((x) => /claude/i.test(String(x.name || '')) || x.storeId === CLAUDE_EXTENSION_ID) ||
    null
  );
}

function confirmClaudeExtensionLoaded(onStatus) {
  const ses = webSession();
  const api = ses.extensions || ses;
  const all = api.getAllExtensions?.() || [];
  const loaded =
    findLoadedExtension(CLAUDE_EXTENSION_ID) ||
    all.find((e) => /claude/i.test(String(e.name || ''))) ||
    null;
  const registered = registeredClaudeExtension();
  if (loaded) {
    void wakeExtensionServiceWorker(loaded);
    onStatus?.(`Claude: расширение загружено (${loaded.id})`);
    return { ok: true, id: loaded.id, name: loaded.name, registered: !!registered };
  }
  if (registered) {
    onStatus?.(`Claude: установлено, но session.extensions не видит ${registered.name}`);
    return { ok: false, registered: true, path: registered.path };
  }
  return { ok: false, registered: false };
}

async function reloadClaudeExtension(onStatus) {
  const registered = registeredClaudeExtension();
  if (!registered || !registered.enabled) return { ok: false, registered: !!registered };
  const ses = webSession();
  try {
    if (typeof extensionsManager.unloadOne === 'function') {
      await extensionsManager.unloadOne(ses, registered.chromeId || CLAUDE_EXTENSION_ID);
    }
  } catch (_) {
    /* ignore */
  }
  try {
    const loaded = await extensionsManager.loadOne(ses, registered);
    if (loaded?.id) {
      void wakeExtensionServiceWorker(loaded);
      onStatus?.(`Claude: расширение загружено (${loaded.id})`);
      return { ok: true, id: loaded.id, name: loaded.name || registered.name };
    }
  } catch (err) {
    onStatus?.(`Claude: повторная загрузка: ${err.message || err}`);
    return { ok: false, error: String(err.message || err), registered: true };
  }
  return { ok: false, registered: true };
}

async function ensureClaudeExtensionLoaded(onStatus) {
  let snap = confirmClaudeExtensionLoaded(onStatus);
  if (snap.ok) {
    const woke = await wakeExtensionServiceWorker({ id: snap.id });
    if (woke.ok || claudeServiceWorkerRunning()) return snap;
    onStatus?.('Claude: сервис-воркер не отвечает, перезагружаю расширение');
  }
  const registered = registeredClaudeExtension();
  if (!registered || !registered.enabled) return snap;
  let reloaded = await reloadClaudeExtension(onStatus);
  if (!reloaded.ok) {
    try {
      const loaded = await extensionsManager.reloadAll(userData(), webSession());
      const failed = (loaded || []).filter((r) => !r.ok);
      if (failed.length) {
        onStatus?.(`Claude: повторная загрузка не удалась (${failed[0].error || 'error'})`);
      }
    } catch (err) {
      onStatus?.(`Claude: повторная загрузка: ${err.message || err}`);
    }
  }
  snap = confirmClaudeExtensionLoaded(onStatus);
  if (snap.ok) void wakeExtensionServiceWorker({ id: snap.id });
  return snap;
}

function isClaudeAuthHost(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return /(^|\.)(claude\.ai|anthropic\.com|claude\.com)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function installIdentityRedirectHook(ses) {
  if (!ses || ses.__schaiIdentityRedirectHook) return;
  ses.__schaiIdentityRedirectHook = true;
  try {
    ses.webRequest.onBeforeRequest(
      { urls: ['chrome-extension://*/oauth_callback.html*'] },
      (details, callback) => {
        try {
          if (extensionHostAccess.isChromeExtensionOAuthCallback(details.url)) {
            let wc = null;
            try {
              wc = require('electron').webContents.fromId(details.webContentsId);
            } catch (_) {
              wc = null;
            }
            try {
              const parsed = new URL(String(details.url || ''));
              if (parsed.searchParams.has('code') && parsed.searchParams.has('state')) {
                void deliverClaudeOauthRedirect(parsed.href, wc);
              }
            } catch (_) {
              /* ignore */
            }
            captureClaudeIdentity(details.url, wc);
            callback({ cancel: true });
            return;
          }
        } catch (_) {
          /* ignore */
        }
        callback({});
      }
    );
  } catch (_) {
    /* ignore */
  }
}

const lastClaudeOauthTab = { id: '', at: 0 };

function isPlainClaudeLoginUrl(value) {
  try {
    const u = new URL(String(value || ''));
    return /(^|\.)claude\.ai$/i.test(u.hostname) && /^\/login\/?$/i.test(u.pathname) && !u.searchParams.has('returnTo');
  } catch (_) {
    return false;
  }
}

async function openExtensionAuthTab(url) {
  const target = String(url || '').trim();
  if (!target) return { ok: false, reason: 'empty' };
  if (!/^https?:/i.test(target) && !/^about:blank\b/i.test(target)) {
    return { ok: false, reason: 'scheme' };
  }
  const skipAutoMask = isClaudeAuthHost(target) || isLikelyAuthUrl(target);
  const oauth = extensionHostAccess.isClaudeOAuthUrl(target);
  // The Claude extension opens BOTH «/oauth/authorize» and a bare «/login» tab on «Log in».
  // One flow needs one tab: claude.ai itself redirects authorize → login → authorize. Fold the
  // bare /login request into the live authorize tab instead of opening a second one.
  if (!oauth && isPlainClaudeLoginUrl(target) && lastClaudeOauthTab.id && Date.now() - lastClaudeOauthTab.at < 30000) {
    const existing = tabs.get(lastClaudeOauthTab.id);
    if (existing && liveWebContents(existing)) {
      claudeAuthLog('tab.dedupe-login', { into: existing.id, url: target.slice(0, 120) });
      try {
        switchTab(existing.id);
      } catch (_) {
        /* ignore */
      }
      const seq = Number(String(existing.id).replace(/^tab-/, '')) || 0;
      return { ok: true, tabId: existing.id, tabSeq: seq, deduped: true };
    }
  }
  const ses = webSession();
  if (oauth) {
    extensionHostAccess.suspendClaudeAuthFramePreloads(ses);
  }
  let tabId;
  try {
    tabId = await createTab(target, {
      activate: true,
      isIncognito: false,
      isMask: false,
      skipAutoMask,
      claudeOauth: oauth,
    });
    if (oauth && tabId) {
      lastClaudeOauthTab.id = tabId;
      lastClaudeOauthTab.at = Date.now();
    }
    if (oauth && tabId) {
      const tab = tabs.get(tabId);
      const wc = tab && liveWebContents(tab);
      if (wc) {
        await extensionHostAccess.waitForWebContentsLoad(wc, { timeoutMs: 45000 });
        await extensionHostAccess.waitForClaudePagePastCloudflare(wc, { timeoutMs: 120000 });
      }
    }
  } finally {
    if (oauth) {
      extensionHostAccess.resumeClaudeAuthFramePreloads(ses);
    }
  }
  const tabSeq = Number(String(tabId || '').replace(/^tab-/, '')) || 0;
  return { ok: !!tabId, tabId, tabSeq };
}

async function showExtensionAgentSlot(ext, url) {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, reason: 'no_window' };
  const ses = session.defaultSession;
  void extensionHostAccess.refreshClaudeCookieCache(ses);
  const crashed = !!extensionPanelView?.webContents?.isCrashed?.();
  const reuse =
    extensionPanelView &&
    !extensionPanelView.webContents?.isDestroyed?.() &&
    extensionPanelExtId === ext.id &&
    !crashed;
  await wakeExtensionServiceWorker(ext);
  if (!reuse) {
    if (extensionPanelView) destroyExtensionAgentSlot();
    extensionPanelView = new WebContentsView({
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
        backgroundThrottling: false,
      },
    });
    try {
      extensionPanelView.setBackgroundColor('#14120f');
    } catch (_) {
      /* ignore */
    }
    attachExtensionPanelConsole(extensionPanelView.webContents);
    extensionPanelView.webContents.setWindowOpenHandler((details) =>
      handleExtensionWindowOpen(details)
    );
    mainWindow.contentView.addChildView(extensionPanelView);
  } else {
    try {
      mainWindow.contentView.addChildView(extensionPanelView);
    } catch (_) {
      /* already attached */
    }
    try {
      extensionPanelView.setBackgroundColor('#14120f');
    } catch (_) {
      /* ignore */
    }
  }
  extensionPanelExtId = ext.id;
  extensionPanelUrl = url;
  extensionPanelVisible = true;
  agentOpen = false;
  keepExtensionServiceWorkerAlive(ext.id);
  extensionPanelHydrateRetryAt = 0;
  const liveUrl =
    reuse && extensionPanelView?.webContents && !extensionPanelView.webContents.isDestroyed?.()
      ? String(extensionPanelView.webContents.getURL() || '')
      : '';
  const alreadyLive =
    reuse &&
    /sidepanel\.html/i.test(liveUrl) &&
    /sidepanel\.html/i.test(String(url || '')) &&
    !crashed;
  try {
    // First open remounts (same chrome-extension URL is a no-op). Hide/show
    // must keep the live iframe — remounting paints “Can't reach”.
    if (!alreadyLive) loadExtensionPanelUrl(extensionPanelView.webContents, url);
  } catch (_) {
    try {
      extensionPanelView.webContents.reloadIgnoringCache?.() ||
        extensionPanelView.webContents.reload();
    } catch {
      /* ignore */
    }
  }
  extensionSidePanel.markOpened(ext.id, url, url.replace(/^chrome-extension:\/\/[^/]+\//, ''));
  layout();
  emitState();
  return { ok: true, url, slot: 'agent' };
}

async function openExtensionAgentSlot(ext, details = {}) {
  if (extensionPanelVisible && extensionPanelExtId === ext.id && !details.force) {
    hideExtensionAgentSlot();
    agentOpen = false;
    layout();
    emitState();
    return { ok: true, toggled: 'closed', url: extensionPanelUrl };
  }
  const tabId = details.tabId || activeChromeTabId();
  const stored = extensionSidePanel.getStoredPath(ext.id, tabId);
  let rel = extensionSidePanel.resolvePanelPath(ext.manifest, ext.path, details.path || stored);
  if (!rel || extensionSidePanel.isOptionsHtml(rel)) {
    rel = 'sidepanel.html';
  }
  if (tabId && !/[?&]tabId=/.test(rel)) {
    rel += `${rel.includes('?') ? '&' : '?'}tabId=${encodeURIComponent(tabId)}`;
  }
  const fileRel = rel.split('?')[0].split('#')[0];
  if (ext.path && !fs.existsSync(path.join(ext.path, fileRel))) {
    pushChatEvent({
      type: 'status',
      content: `${ext.name}: нет ${fileRel}. Боковая панель не открылась.`,
    });
    return { ok: false, reason: 'missing_html', rel };
  }
  const url = extensionToolbar.extensionPageUrl(ext, rel);
  if (!url || extensionSidePanel.isOptionsHtml(url)) {
    return { ok: false, reason: 'options_blocked' };
  }
  return showExtensionAgentSlot(ext, url);
}

async function openExtensionPopup(chromeId, anchor = {}) {
  // Chrome VPN extensions (Browsec) cannot run in Electron — no chrome.proxy/webRequest.
  if (
    chromeId === 'schai-vpn' ||
    /browsec|vpn/i.test(String(chromeId || ''))
  ) {
    return openVpnPanel(anchor);
  }

  let ext = findLoadedExtension(chromeId);
  if (
    !ext &&
    (chromeId === CLAUDE_EXTENSION_ID || /claude/i.test(String(chromeId || '')))
  ) {
    try {
      await Promise.race([
        ensureClaudeExtensionLoaded((msg) => pushChatEvent({ type: 'status', content: msg })),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('claude load timeout')), 8000)
        ),
      ]);
    } catch (_) {
      /* slot / toolbar still usable if the worker is slow */
    }
    ext = findLoadedExtension(CLAUDE_EXTENSION_ID) || findLoadedExtension(chromeId);
  }
  if (!ext) {
    if (/vpn|browsec/i.test(String(chromeId || ''))) return openVpnPanel(anchor);
    pushChatEvent({ type: 'status', content: 'Расширение не загружено. Включите его в «Расширения».' });
    return { ok: false, reason: 'not_loaded' };
  }
  if (/browsec|vpn/i.test(String(ext.name || ''))) {
    return openVpnPanel(anchor);
  }

  if (extensionSidePanel.isSidePanelExtension(ext.manifest, ext.path)) {
    return openExtensionAgentSlot(ext, {});
  }

  const popupRel =
    ext.manifest?.action?.default_popup ||
    ext.manifest?.browser_action?.default_popup ||
    '';
  const targetRel = popupRel || extensionSidePanel.resolvePanelPath(ext.manifest, ext.path, '');
  if (!targetRel) {
    pushChatEvent({
      type: 'status',
      content: `${ext.name}: нет всплывающего окна. Откройте настройки расширения в панели «Расширения».`,
    });
    return { ok: false, reason: 'no_popup' };
  }
  const url = extensionToolbar.extensionPageUrl(ext, targetRel);
  if (!url) return { ok: false, reason: 'bad_url' };

  if (extensionPopupWin && !extensionPopupWin.isDestroyed()) {
    try {
      extensionPopupWin.close();
    } catch (_) {
      /* ignore */
    }
  }
  const ax = Math.round(Number(anchor.x) || 0);
  const ay = Math.round(Number(anchor.y) || 0);
  const width = popupRel ? 402 : 720;
  const height = popupRel ? 480 : 640;
  const [winX, winY] = mainWindow?.getPosition?.() || [100, 100];
  extensionPopupWin = new BrowserWindow({
    width,
    height,
    x: ax ? Math.max(0, winX + ax - width + 40) : undefined,
    y: ay ? Math.max(0, winY + ay + 8) : undefined,
    title: ext.name,
    parent: mainWindow || undefined,
    modal: false,
    show: true,
    autoHideMenuBar: true,
    webPreferences: {
      session: webSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  extensionPopupWin.on('closed', () => {
    extensionPopupWin = null;
  });
  void extensionPopupWin.loadURL(url);
  return { ok: true, url };
}

let claudeAutoOpenStarted = false;
function maybeAutoOpenClaudePanel() {
  if (process.env.SCHAI_TEST_CLAUDE_PANEL !== '1') return;
  if (claudeAutoOpenStarted) return;
  claudeAutoOpenStarted = true;
  const CLAUDE_ID = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
  setTimeout(async () => {
    const outDir =
      process.env.SCHAI_TEST_OUTPUT_DIR ||
      path.join(__dirname, '../output/playwright');
    try {
      fs.mkdirSync(outDir, { recursive: true });
    } catch (_) {
      /* ignore */
    }
    const dump = { at: Date.now(), started: true };
    try {
      fs.writeFileSync(path.join(outDir, 'claude-sidepanel.json'), JSON.stringify(dump, null, 2));
    } catch (_) {
      /* ignore */
    }
    try {
      const ses = session.defaultSession;
      dump.oauthNetwork = [];
      try {
        ses.webRequest.onCompleted({ urls: ['https://claude.ai/*'] }, (details) => {
          if (!/oauth|authorize|api\//i.test(String(details.url || ''))) return;
          dump.oauthNetwork.push({
            phase: 'completed',
            method: details.method,
            status: details.statusCode,
            url: String(details.url || '').slice(0, 500),
          });
        });
        ses.webRequest.onErrorOccurred({ urls: ['https://claude.ai/*'] }, (details) => {
          if (!/oauth|authorize|api\//i.test(String(details.url || ''))) return;
          dump.oauthNetwork.push({
            phase: 'error',
            method: details.method,
            error: details.error,
            url: String(details.url || '').slice(0, 500),
          });
        });
      } catch (_) {
        /* diagnostic only */
      }
      try {
        const existing = await ses.cookies.get({ url: 'https://claude.ai/' });
        dump.claudeCookies = (existing || []).map((c) => c.name);
        dump.claudeCookieCount = (existing || []).length;
        if (!(existing || []).some((c) => c.name === 'schai_panel_probe')) {
          await ses.cookies.set({
            url: 'https://claude.ai/',
            name: 'schai_panel_probe',
            value: '1',
            path: '/',
            secure: true,
          });
        }
        await extensionHostAccess.refreshClaudeCookieCache(ses, { persist: true });
        dump.cachedCookieHeader = !!extensionHostAccess.cookieHeaderByOrigin.get('https://claude.ai');
      } catch (err) {
        dump.cookieSeedErr = String(err.message || err);
      }
      dump.sessionIsDefault = ses === session.defaultSession;
      const writeDump = () => {
        try {
          fs.writeFileSync(path.join(outDir, 'claude-sidepanel.json'), JSON.stringify(dump, null, 2));
        } catch (_) {
          /* ignore */
        }
      };
      dump.phase = 'open';
      writeDump();
      dump.result = await Promise.race([
        openExtensionPopup(CLAUDE_ID, {}),
        new Promise((resolve) =>
          setTimeout(() => resolve({ ok: false, reason: 'open_timeout' }), 12000)
        ),
      ]);
      if (dump.result && dump.result.reason === 'not_loaded') {
        for (let i = 0; i < 6 && dump.result && dump.result.reason === 'not_loaded'; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 700));
          dump.result = await openExtensionPopup(CLAUDE_ID, {});
        }
      }
      dump.phase = 'opened';
      writeDump();
      dump.slotUrl = extensionPanelUrl;
      dump.visible = extensionPanelVisible;
      const wc = extensionPanelView?.webContents;
      if (wc && !wc.isDestroyed()) {
        await new Promise((resolve) => {
          const done = () => setTimeout(resolve, 6000);
          if (wc.getURL() && /sidepanel\.html/i.test(wc.getURL()) && wc.isLoadingMainFrame?.() === false) {
            done();
            return;
          }
          wc.once('did-finish-load', done);
          wc.once('did-fail-load', () => setTimeout(resolve, 800));
          setTimeout(resolve, 8000);
        });
        dump.title = wc.getTitle();
        dump.loadedUrl = wc.getURL();
        dump.slotIsSidepanel = /chrome-extension:\/\/[^/]+\/sidepanel\.html/i.test(String(dump.loadedUrl || ''));
        dump.slotIsClaudeSite = /^https:\/\/([^/]+\.)?claude\.ai\//i.test(String(dump.loadedUrl || ''));
        dump.extensionLoaded = !!findLoadedExtension(CLAUDE_ID);
        try {
          const running = ses.serviceWorkers.getAllRunning?.() || {};
          dump.swRunning = Object.values(running).some((info) =>
            String(info?.scope || '').includes(CLAUDE_ID)
          );
        } catch (err) {
          dump.swErr = String(err.message || err);
        }
        dump.logs = extensionPanelLogs.slice(-40);
        try {
          dump.bodyText = await wc.executeJavaScript(
            `(function(){const r=document.getElementById('root');const text=(document.body&&document.body.innerText||'');const html=(r&&r.innerHTML||'');const bg=getComputedStyle(document.body||document.documentElement).backgroundColor;return {title:document.title,text:text.slice(0,2500),rootHtml:html.slice(0,1500),rootLen:html.length,bg,white:!text.trim()&&html.trim().length<20,chrome:!!(window.chrome&&window.chrome.runtime),dnr:!!(window.chrome&&window.chrome.declarativeNetRequest),sidePanel:!!(window.chrome&&window.chrome.sidePanel),tabsCreate:!!(window.chrome&&window.chrome.tabs&&window.chrome.tabs.create),tabsQuery:!!(window.chrome&&window.chrome.tabs&&window.chrome.tabs.query),cookies:!!(window.chrome&&window.chrome.cookies&&window.chrome.cookies.getAll),identity:!!(window.chrome&&window.chrome.identity),hostBridge:!!window.__schaiExtHostBridge};})()`
          );
        } catch (err) {
          dump.bodyErr = String(err.message || err);
        }
        try {
          dump.extApis = await wc.executeJavaScript(`
            (async function(){
              const out = {};
              try {
                out.hostAccess = await chrome.permissions.contains({ origins: ['https://claude.ai/*'] });
              } catch (e) { out.hostAccessErr = String(e && e.message || e); }
              try {
                out.permAll = await chrome.permissions.getAll();
              } catch (e) { out.permAllErr = String(e && e.message || e); }
              try {
                const cookies = await chrome.cookies.getAll({ url: 'https://claude.ai/' });
                out.cookieNames = (cookies || []).map((c) => c.name).slice(0, 24);
                out.cookieCount = (cookies || []).length;
                out.sawProbe = (cookies || []).some((c) => c.name === 'schai_panel_probe');
              } catch (e) { out.cookiesErr = String(e && e.message || e); }
              try {
                const tabs = await chrome.tabs.query({});
                out.tabCount = (tabs || []).length;
                out.tabs = (tabs || []).slice(0, 12).map((t) => ({ id: t.id, url: t.url, active: t.active }));
                out.hasClaudeTab = (tabs || []).some((t) => /claude\\.ai/i.test(String(t.url || '')));
              } catch (e) { out.tabsErr = String(e && e.message || e); }
              return out;
            })()
          `);
        } catch (err) {
          dump.extApisErr = String(err.message || err);
        }
        try {
          const img = await wc.capturePage();
          fs.writeFileSync(path.join(outDir, 'claude-sidepanel.png'), img.toPNG());
          dump.screenshot = 'output/playwright/claude-sidepanel.png';
        } catch (err) {
          dump.shotErr = String(err.message || err);
        }
        try {
          dump.loginClick = await wc.executeJavaScript(`
            (function(){
              const btns=[...document.querySelectorAll('button')];
              const btn=btns.find((b)=>/^(Log in|Sign in on claude\\.ai)$/i.test(String(b.innerText||'').replace(/\\s+/g,' ').trim()));
              if(!btn) return {clicked:false,texts:btns.map((b)=>String(b.innerText||'').slice(0,40)).slice(0,12)};
              btn.click();
              return {clicked:true,text:String(btn.innerText||'').trim()};
            })()
          `);
          await new Promise((resolve) => setTimeout(resolve, 2800));
          dump.tabsAfterLogin = [...tabs.values()].map((tab) => ({
            id: tab.id,
            url: tab.url,
            title: tab.title,
            incognito: !!tab.isIncognito,
            mask: !!tab.isMask,
          }));
          const authTabs = [...tabs.values()].filter((tab) =>
            /claude\.ai|anthropic\.com/i.test(String(tab.url || ''))
          );
          const authTab =
            authTabs.find((tab) => /\/oauth\/authorize/i.test(String(tab.url || ''))) ||
            authTabs[0];
          dump.authTab = authTab
            ? { id: authTab.id, url: authTab.url, title: authTab.title }
            : null;
          if (authTab?.view?.webContents && !authTab.view.webContents.isDestroyed()) {
            const authWc = authTab.view.webContents;
            try {
              await extensionHostAccess.waitForWebContentsLoad(authWc, { timeoutMs: 45000 });
              dump.cloudflareWait = await extensionHostAccess.waitForClaudePagePastCloudflare(
                authWc,
                { timeoutMs: 120000 }
              );
              if (!dump.cloudflareWait?.ok && /\/oauth\//i.test(String(authTab.url || ''))) {
                try {
                  await authWc.loadURL('https://claude.ai/new');
                  await extensionHostAccess.waitForWebContentsLoad(authWc, { timeoutMs: 45000 });
                  dump.cloudflareWarmup = await extensionHostAccess.waitForClaudePagePastCloudflare(
                    authWc,
                    { timeoutMs: 90000 }
                  );
                  await authWc.loadURL(String(authTab.url || ''));
                  await extensionHostAccess.waitForWebContentsLoad(authWc, { timeoutMs: 45000 });
                  dump.cloudflareRetry = await extensionHostAccess.waitForClaudePagePastCloudflare(
                    authWc,
                    { timeoutMs: 90000 }
                  );
                } catch (err) {
                  dump.cloudflareRetryErr = String(err.message || err);
                }
              }
            } catch (_) {
              /* ignore */
            }
            try {
              dump.authBody = await authWc.executeJavaScript(
                `(function(){return {url:location.href,title:document.title,text:(document.body&&document.body.innerText||'').slice(0,2500)};})()`
              );
            } catch (err) {
              dump.authBodyErr = String(err.message || err);
            }
            try {
              await authWc.executeJavaScript(`
                (function(){
                  if(window.__schaiOauthFetchWrapped) return;
                  window.__schaiOauthFetchWrapped=true;
                  window.__schaiOauthResponses=[];
                  const originalFetch=window.fetch;
                  window.fetch=async function(...args){
                    const response=await originalFetch.apply(this,args);
                    try {
                      const url=String(response.url||args[0]||'');
                      if(/\\/v1\\/oauth\\/.+\\/authorize/i.test(url)){
                        const text=await response.clone().text();
                        let data=null;
                        try { data=JSON.parse(text); } catch (_) {}
                        const redirect=String(data?.redirect_uri||data?.redirect_url||data?.url||'');
                        let redirectSummary='';
                        try {
                          const parsed=new URL(redirect);
                          redirectSummary=parsed.protocol+'//'+parsed.host+parsed.pathname+
                            '?'+[...parsed.searchParams.keys()].join(',');
                        } catch (_) {}
                        window.__schaiOauthResponses.push({
                          status:response.status,
                          keys:data&&typeof data==='object'?Object.keys(data):[],
                          redirect,
                          redirectSummary,
                          textLength:text.length
                        });
                      }
                    } catch (_) {}
                    return response;
                  };
                })()
              `);
              const authorizeButton = await authWc.executeJavaScript(`
                (function(){
                  const controls=[...document.querySelectorAll('button,a,[role="button"]')];
                  const btn=controls.find((node)=>/^Authorize$/i.test(
                    String(node.innerText||node.textContent||'').replace(/\\s+/g,' ').trim()
                  ));
                  if(!btn) return null;
                  const rect=btn.getBoundingClientRect();
                  return {
                    x:Math.round(rect.left+rect.width/2),
                    y:Math.round(rect.top+rect.height/2),
                    text:String(btn.innerText||btn.textContent||'').trim()
                  };
                })()
              `);
              if (authorizeButton) {
                authWc.focus();
                authWc.sendInputEvent({
                  type: 'mouseDown',
                  x: authorizeButton.x,
                  y: authorizeButton.y,
                  button: 'left',
                  clickCount: 1,
                });
                authWc.sendInputEvent({
                  type: 'mouseUp',
                  x: authorizeButton.x,
                  y: authorizeButton.y,
                  button: 'left',
                  clickCount: 1,
                });
                dump.authorizeClick = { clicked: true, text: authorizeButton.text };
                await new Promise((resolve) => setTimeout(resolve, 2500));
                const stillAuthorize = await authWc.executeJavaScript(`
                  (function(){
                    const text=String(document.body&&document.body.innerText||'');
                    return /Authorize/i.test(text) && !/spinner|loading/i.test(text);
                  })()
                `).catch(() => false);
                if (stillAuthorize) {
                  authWc.sendInputEvent({
                    type: 'mouseDown',
                    x: authorizeButton.x,
                    y: authorizeButton.y,
                    button: 'left',
                    clickCount: 1,
                  });
                  authWc.sendInputEvent({
                    type: 'mouseUp',
                    x: authorizeButton.x,
                    y: authorizeButton.y,
                    button: 'left',
                    clickCount: 1,
                  });
                  dump.authorizeClick.retry = true;
                }
                await new Promise((resolve) => setTimeout(resolve, 10000));
              } else {
                dump.authorizeClick = { clicked: false };
              }
              dump.authAfterAuthorize = authWc.isDestroyed()
                ? { destroyed: true }
                : await authWc.executeJavaScript(
                    `(function(){return {destroyed:false,url:location.href,title:document.title,text:(document.body&&document.body.innerText||'').slice(0,1200),oauthResponses:window.__schaiOauthResponses||[]};})()`
                  );
              dump.identityState = extensionHostAccess.identityDebugState();
              const redirect = dump.authAfterAuthorize?.oauthResponses?.find(
                (row) => row && row.redirect
              )?.redirect;
              if (redirect) {
                dump.oauthExternal = await deliverClaudeOauthRedirect(redirect, authWc);
                await new Promise((resolve) => setTimeout(resolve, 8000));
              }
            } catch (err) {
              dump.authorizeClickErr = String(err.message || err);
            }
            try {
              const authImg = await authWc.capturePage();
              fs.writeFileSync(path.join(outDir, 'claude-login.png'), authImg.toPNG());
              dump.loginScreenshot = 'output/playwright/claude-login.png';
            } catch (err) {
              dump.loginShotErr = String(err.message || err);
            }
          }
        } catch (err) {
          dump.loginErr = String(err.message || err);
        }
        try {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          try {
            dump.bodyAfterOAuth = await wc.executeJavaScript(
              `(function(){const text=(document.body&&document.body.innerText||'');const html=(document.getElementById('root')&&document.getElementById('root').innerHTML||'');return {text:text.slice(0,2500),signIn:/Sign in to Claude|Already signed in|The side panel uses your claude\\.ai session|^Log in$/im.test(text),hasComposer:/textarea|contenteditable|Ask Claude|New chat|Start a chat|Type \\/ for commands|Ask before acting|composer/i.test(text+html)};})()`
            );
          } catch (err) {
            dump.bodyAfterOAuthErr = String(err.message || err);
          }
          const stillSignIn = await wc.executeJavaScript(`
            (function(){
              const text = String(document.body && document.body.innerText || '');
              return /Sign in to Claude|Already signed in|^Log in$/im.test(text);
            })()
          `);
          dump.stillSignInBeforeReload = stillSignIn;
          if (stillSignIn) {
            dump.reloadClick = await wc.executeJavaScript(`
              (function(){
                const btns=[...document.querySelectorAll('button')];
                const btn=btns.find((b)=>/Already signed in|I.ve signed in|Reload/i.test(String(b.innerText||'')));
                if(!btn) return {clicked:false,texts:btns.map((b)=>String(b.innerText||'').slice(0,48)).slice(0,12)};
                btn.click();
                return {clicked:true,text:String(btn.innerText||'').trim()};
              })()
            `);
            dump.hostReload = reloadExtensionAgentSlot();
            await new Promise((resolve) => {
              const done = () => setTimeout(resolve, 4000);
              wc.once('did-finish-load', done);
              setTimeout(resolve, 8000);
            });
            dump.bodyAfterReload = await wc.executeJavaScript(
              `(function(){const r=document.getElementById('root');const text=(document.body&&document.body.innerText||'');return {text:text.slice(0,2500),rootLen:(r&&r.innerHTML||'').length,hasComposer:/textarea|contenteditable|Ask Claude|New chat|Start a chat|composer/i.test(text+ (r&&r.innerHTML||'')),signIn:/Sign in to Claude|Already signed in|The side panel uses your claude\\.ai session/i.test(text)};})()`
            );
          } else {
            dump.bodyAfterReload = dump.bodyText;
          }
          dump.logsAfterOAuth = extensionPanelLogs.slice(-60);
          dump.extensionFetchDebug = extensionFetchDebug.slice(-30);
          try {
            dump.storageAfterOAuth = await wc.executeJavaScript(`
              (async function(){
                const data=await chrome.storage.local.get(null);
                return Object.fromEntries(Object.entries(data||{}).map(([key,value])=>[
                  key,
                  typeof value==='string'
                    ? {type:'string',length:value.length}
                    : {type:Array.isArray(value)?'array':typeof value}
                ]));
              })()
            `);
          } catch (err) {
            dump.storageAfterOAuthErr = String(err.message || err);
          }
        } catch (err) {
          dump.reloadErr = String(err.message || err);
        }
        try {
          const img2 = await wc.capturePage();
          fs.writeFileSync(path.join(outDir, 'claude-sidepanel.png'), img2.toPNG());
          dump.screenshot = 'output/playwright/claude-sidepanel.png';
        } catch (err) {
          dump.shotErr2 = String(err.message || err);
        }
        const looksRealUi = (body) => {
          const text = String(body && (body.text || '') || '');
          return /Sign in to Claude|Sign in on claude\.ai|^Log in$|Already signed in|Type \/ for commands|Ask before acting|Ask Claude|New chat/im.test(
            text
          );
        };
        const allText = [
          dump.bodyText && dump.bodyText.text,
          dump.bodyAfterOAuth && dump.bodyAfterOAuth.text,
          dump.bodyAfterReload && dump.bodyAfterReload.text,
        ]
          .filter(Boolean)
          .join('\n');
        dump.schaiFallback = /The side panel uses your claude\.ai session/i.test(allText);
        dump.showsChat =
          !!(dump.bodyAfterOAuth && dump.bodyAfterOAuth.hasComposer && !dump.bodyAfterOAuth.signIn) ||
          !!(dump.bodyAfterReload && dump.bodyAfterReload.hasComposer && !dump.bodyAfterReload.signIn) ||
          ((looksRealUi(dump.bodyAfterOAuth) || looksRealUi(dump.bodyText)) &&
            !dump.schaiFallback);
        dump.cantReachExtension = /Can'?t reach the Claude extension|didn'?t respond|Reload the side panel/i.test(
          allText
        );
        dump.cookieBanner = /Cookie settings|onetrust|Customize|Reject all/i.test(allText);
        dump.whiteSheet = !!(
          dump.bodyText &&
          dump.bodyText.white &&
          !looksRealUi(dump.bodyText) &&
          !looksRealUi(dump.bodyAfterOAuth)
        );
      } else {
        dump.noView = true;
      }
    } catch (err) {
      dump.error = String(err && err.stack ? err.stack : err);
    }
    try {
      fs.writeFileSync(path.join(outDir, 'claude-sidepanel.json'), JSON.stringify(dump, null, 2));
    } catch (_) {
      /* ignore */
    }
    if (process.env.SCHAI_CLAUDE_WATCH === '1') {
      void watchClaudePanelAlive(outDir);
    }
  }, 1200);
}

async function snapshotClaudePanel(label) {
  const ses = session.defaultSession;
  const wc = extensionPanelView?.webContents;
  const snap = {
    at: Date.now(),
    label,
    url: wc && !wc.isDestroyed?.() ? wc.getURL() : '',
    visible: extensionPanelVisible,
    swRunning: claudeServiceWorkerRunning(),
    extensionLoaded: !!findLoadedExtension(CLAUDE_EXTENSION_ID),
    logs: extensionPanelLogs.slice(-12),
  };
  try {
    const ping = await extensionExternalMessaging.deliverExternalMessage(ses, {
      extensionId: CLAUDE_EXTENSION_ID,
      origin: 'https://claude.ai',
      url: 'https://claude.ai/',
      message: { type: 'ping' },
      fromPanel: true,
    });
    snap.ping = ping;
  } catch (err) {
    snap.pingErr = String(err.message || err);
  }
  if (wc && !wc.isDestroyed?.()) {
    try {
      snap.body = await wc.executeJavaScript(`
        (function(){
          const text = String(document.body && document.body.innerText || '');
          let frames = '';
          try {
            frames = [...document.querySelectorAll('iframe')].map((f) => {
              try { return String(f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerText || ''); }
              catch (_) { return f.src || ''; }
            }).join('\\n');
          } catch (_) {}
          const blob = text + '\\n' + frames;
          return {
            text: text.slice(0, 1200),
            frames: frames.slice(0, 400),
            unreachable: /Can't reach the Claude extension|didn['’]t respond|check that the extension is enabled/i.test(blob),
            login: /Log in|Sign in/i.test(text),
            composer: /How can I help|Ask Claude|New chat|Type \\//i.test(text),
          };
        })()
      `);
    } catch (err) {
      snap.bodyErr = String(err.message || err);
    }
  }
  return snap;
}

async function watchClaudePanelAlive(outDir) {
  const watch = { startedAt: Date.now(), samples: [] };
  const delays = [3000, 15000, 30000, 45000, 60000, 90000, 120000];
  const write = () => {
    try {
      fs.writeFileSync(path.join(outDir, 'claude-watch.json'), JSON.stringify(watch, null, 2));
    } catch (_) {
      /* ignore */
    }
  };
  for (const delay of delays) {
    const wait = delay - (Date.now() - watch.startedAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const sample = await snapshotClaudePanel(`${Math.round(delay / 1000)}s`);
    watch.samples.push(sample);
    write();
    try {
      const wc = extensionPanelView?.webContents;
      if (wc && !wc.isDestroyed?.()) {
        const img = await wc.capturePage();
        fs.writeFileSync(path.join(outDir, `claude-watch-${sample.label}.png`), img.toPNG());
      }
    } catch (_) {
      /* ignore */
    }
  }
  watch.done = true;
  write();
  if (process.env.SCHAI_CLAUDE_WATCH_QUIT === '1') {
    setTimeout(() => app.quit(), 400);
  }
}

function activeZoomFactor() {
  const tab = activeTab();
  if (!tab?.view?.webContents || tab.isNtp || tab.isSystemAgent) return 1;
  try {
    return tab.view.webContents.getZoomFactor();
  } catch {
    return 1;
  }
}

function setActiveZoom(factor) {
  const tab = activeTab();
  if (!tab?.view?.webContents || tab.isNtp || tab.isSystemAgent) return 1;
  const z = Math.min(3, Math.max(0.3, Number(factor) || 1));
  try {
    tab.view.webContents.setZoomFactor(z);
  } catch (_) {
    /* ignore */
  }
  emitState();
  return z;
}

let persistTabsTimer = null;
let restoringTabs = false;
function persistOpenTabs() {
  if (restoringTabs) return;
  clearTimeout(persistTabsTimer);
  persistTabsTimer = setTimeout(() => {
    try {
      sessionTabs.saveSession(userData(), [...tabs.values()], activeTab());
    } catch (_) {
      /* ignore */
    }
  }, 400);
}

function isEphemeralRestoreUrl(url) {
  const raw = String(url || '');
  if (!raw) return true;
  if (/claude\.ai\/oauth|chromiumapp\.org|\/oauth\/authorize|accounts\.google\.com\/o\/oauth/i.test(raw)) {
    return true;
  }
  try {
    return !!extensionHostAccess.isIdentityRedirectUrl(raw);
  } catch {
    return false;
  }
}

async function restoreOneTab(factory) {
  try {
    return await Promise.race([
      factory(),
      new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
  } catch (_) {
    return null;
  }
}

async function restoreSessionTabs() {
  restoringTabs = true;
  try {
  const saved = sessionTabs.loadSession(userData());
  const rows = Array.isArray(saved.tabs) && saved.tabs.length
    ? saved.tabs
    : [{ kind: 'home', title: 'Schai', url: 'schai://agent' }];
  if (!rows.some((r) => r.kind === 'home')) {
    rows.unshift({ kind: 'home', title: 'Schai', url: 'schai://agent' });
  }
  let firstId = null;
  let preferredId = null;
  for (const row of rows) {
    const activate = false;
    let id = null;
    if (row.kind === 'web' && isEphemeralRestoreUrl(row.url)) {
      continue;
    }
    if (row.kind === 'home') {
      const existingHome = [...tabs.values()].find((t) => t.isHome || t.isSystemAgent);
      id = existingHome
        ? existingHome.id
        : await restoreOneTab(() => createTab(null, { isHome: true, isSystemAgent: true, activate }));
    } else if (row.kind === 'messages') {
      id = await restoreOneTab(() => createTab(null, { isMessages: true, activate }));
    } else if (row.kind === 'ntp') {
      id = await restoreOneTab(() => createTab(null, { isNtp: true, activate }));
    } else if (row.kind === 'mask' && row.url && !isEphemeralRestoreUrl(row.url)) {
      id = await restoreOneTab(() => createTab(row.url, { isMask: true, activate, deferLoad: true }));
    } else if (row.url && !isEphemeralRestoreUrl(row.url)) {
      id = await restoreOneTab(() => createTab(row.url, { activate, deferLoad: true }));
    }
    if (!id) continue;
    const tab = tabs.get(id);
    if (tab && row.customTitle) {
      tab.customTitle = String(row.customTitle).slice(0, 80);
      tab.title = tab.customTitle;
    } else if (tab && row.title && !tab.isHome && !tab.isSystemAgent && !tab.isNtp) {
      tab.title = String(row.title).slice(0, 120);
    }
    if (row.kind === 'home' && row.collapsed) {
      try {
        setTabCollapsed(id, true);
      } catch (_) {
        /* ignore */
      }
    }
    if (!firstId) firstId = id;
    if (saved.activeIsHome && row.kind === 'home') preferredId = id;
    if (!saved.activeIsHome && row.url && row.url === saved.activeUrl) preferredId = id;
  }
  const pick = preferredId || firstId;
  if (pick) switchTab(pick);
  else await restoreOneTab(() => createTab(null, { isHome: true, isSystemAgent: true }));
  } catch (_) {
    if (![...tabs.values()].some((t) => t.isHome || t.isSystemAgent)) {
      await restoreOneTab(() => createTab(null, { isHome: true, isSystemAgent: true }));
    }
  } finally {
    restoringTabs = false;
    sessionTabsReady = true;
    flushPendingOpenTargets();
    persistOpenTabs();
  }
}

function rememberAgentPageTab(tab) {
  if (!tab || tab.isNtp || tab.isSystemAgent || tab.isHome) return;
  const wc = tab.view?.webContents;
  if (!wc || wc.isDestroyed?.()) return;
  lastAgentPageTabId = tab.id;
}

function ensureTabView(tab) {
  if (!tab || tab.view) return tab?.view || null;
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const view = makeTabView({
    ntp: !!tab.isNtp,
    incognito: !!tab.isIncognito,
    systemAgent: !!tab.isSystemAgent,
    mask: !!tab.isMask,
    maskPartitionId: tab.maskPartitionId,
    maskProfileArg: tab.maskProfileArg,
  });
  tab.view = view;
  try {
    mainWindow.contentView.addChildView(view);
    view.setBackgroundColor('#ffffff');
    view.setBounds(contentBounds());
    view.setVisible(tab.id === activeTabId);
  } catch (_) {
    /* window may not have a size yet */
  }
  attachTabEvents(tab);
  return view;
}

async function loadDirectorPage(tab, wc, restored = false) {
  tab.directorStarting = true;
  try {
    if (restored) {
      const gate = await guardNavigation(DIRECTOR_PAGE);
      if (liveWebContents(tab) !== wc || !tab.directorStarting || tab._closing) return;
      if (!gate.ok || gate.blocked) {
        tab.directorFailed = true;
        if (gate.blocked) showBlockedInterstitial(tab, DIRECTOR_PAGE, gate.verdict);
        return;
      }
    }
    await wc.loadURL(DIRECTOR_PAGE);
  } catch (_) {
    if (tab.directorStarting) tab.directorFailed = true;
  } finally {
    tab.directorStarting = false;
  }
}

function hydrateDeferredTab(tab) {
  if (!tab?.deferredUrl) return;
  const next = String(tab.deferredUrl || '');
  tab.deferredUrl = '';
  if (!next) return;
  const view = ensureTabView(tab);
  const wc = view?.webContents;
  if (!wc) return;
  if (next === DIRECTOR_PAGE) return loadDirectorPage(tab, wc, true);
  return (async () => {
    try {
      const gate = await guardNavigation(next);
      if (!gate.ok && !gate.blocked) {
        if (gate.reason === 'external-protocol') {
          void promptOpenExternalProtocol({ url: next, pageUrl: tab.url || '' });
        }
        return;
      }
      if (gate.blocked) {
        showBlockedInterstitial(tab, next, gate.verdict);
        return;
      }
      if (liveWebContents(tab) === wc) void wc.loadURL(next).catch(() => {});
    } catch (_) {
      try {
        if (liveWebContents(tab) === wc) void wc.loadURL(next).catch(() => {});
      } catch (_) {
        /* ignore */
      }
    }
  })();
}

function switchTab(id) {
  if (!tabs.has(id)) return;
  if (htmlFullscreenTabId && htmlFullscreenTabId !== id) {
    const owner = tabs.get(htmlFullscreenTabId);
    htmlFullscreenTabId = null;
    void owner?.view?.webContents
      ?.executeJavaScript('document.fullscreenElement && document.exitFullscreen()')
      .catch(() => {});
  }
  if (activeTabId !== id && devtoolsOpen) closeDevTools();
  if (activeTabId && activeTabId !== id) {
    try {
      tabs.get(activeTabId)?.view?.webContents?.stopFindInPage?.('clearSelection');
    } catch (_) {
      /* ignore */
    }
  }
  activeTabId = id;
  tabs.get(id).lastActivation = ++activationOrder;
  layout();
  emitState();
  const tab = tabs.get(id);
  hydrateDeferredTab(tab);
  rememberAgentPageTab(tab);
  persistOpenTabs();
  try {
    tab?.view?.webContents?.focus();
  } catch (_) {
    /* ignore */
  }
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab || tab.isHome) return { ok: true, skipped: true };
  tab._closing = true;
  const orphans = detachOpenerChildren(id);
  rememberClosedTab(tab);
  try {
    tab.view?.webContents?.stopFindInPage?.('clearSelection');
  } catch (_) {
    /* ignore */
  }
  if (htmlFullscreenTabId === id) htmlFullscreenTabId = null;
  if (devtoolsTabId === id) {
    try {
      closeDevTools();
    } catch (_) {
      /* ignore */
    }
  }
  try {
    if (tab.view && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.contentView.removeChildView(tab.view);
    }
  } catch (_) {
    /* view already detached */
  }
  try {
    const wc = liveWebContents(tab);
    if (wc) wc.close();
  } catch (_) {
    /* ignore */
  }
  for (const { child, url } of orphans) {
    if (!tabs.has(child.id)) continue;
    if (liveWebContents(child)) continue;
    resurrectTabView(child, url);
  }
  if (lastAgentPageTabId === id) lastAgentPageTabId = null;
  tabs.delete(id);
  persistOpenTabs();
  try {
    persistCollapsedTabIds();
  } catch (_) {
    /* ignore */
  }
  if (tab.isIncognito && ![...tabs.values()].some((item) => item.isIncognito)) {
    const privateSession = incognitoSession();
    void Promise.allSettled([
      privateSession.clearCache(),
      privateSession.clearStorageData(),
    ]);
  }
  // Mask is a persistent browser profile: closing its last tab must not erase
  // cookies/localStorage, otherwise every new Mask tab is logged out.
  if (activeTabId === id) {
    const fallback = [...tabs.keys()].at(-1);
    if (fallback) {
      try {
        switchTab(fallback);
      } catch (_) {
        activeTabId = fallback;
      }
    } else {
      activeTabId = null;
    }
  }
  try {
    layout();
  } catch (_) {
    /* ignore */
  }
  try {
    emitState();
  } catch (_) {
    /* ignore */
  }
  return { ok: true };
}

function activeTab() {
  return tabs.get(activeTabId) || null;
}

async function resolveStartupUrl() {
  if (loadTokens(userData())?.access_token) return HOME_APP_URL;
  try {
    const cookies = await webSession().cookies.get({ url: 'https://schai.ru' });
    const hasSession = cookies.some(
      (c) => /session|token|auth|sid|jwt|login/i.test(c.name) && c.value
    );
    if (hasSession) return HOME_APP_URL;
  } catch (_) {
    /* login */
  }
  return LOGIN_URL;
}

function ideBridgeFromTool(tool, args = {}, result = {}) {
  const name = String(tool || '');
  if (name === 'read_file' && result?.path) {
    return {
      type: 'open',
      root: 'local',
      path: result.path,
      content: result.content,
    };
  }
  if (name === 'write_file' && result?.path) {
    return {
      type: 'updated',
      root: 'local',
      path: result.path,
      content: args?.content != null ? String(args.content) : undefined,
    };
  }
  if (name === 'apply_patch' && Array.isArray(result?.contents) && result.contents.length) {
    const last = result.contents[result.contents.length - 1];
    return { type: 'updated', root: 'local', path: last.path, content: last.content };
  }
  if (name === 'edit_file' && result?.path) {
    return {
      type: 'updated',
      root: 'local',
      path: result.path,
      content: typeof result.content === 'string' ? result.content : undefined,
    };
  }
  if (name === 'sftp_read' && result?.path) {
    return {
      type: 'open',
      root: 'ssh',
      hostId: args?.hostId || result.hostId || null,
      path: result.path,
      content: result.content,
    };
  }
  if (name === 'sftp_write' && (result?.path || args?.path)) {
    return {
      type: 'updated',
      root: 'ssh',
      hostId: args?.hostId || result.hostId || null,
      path: result.path || args.path,
      content: args?.content != null ? String(args.content) : undefined,
    };
  }
  if (name === 'apply_composer' && Array.isArray(result?.preview) && result.preview[0]) {
    const first = result.preview[0];
    return {
      type: 'updated',
      root: 'local',
      path: first.path,
      content: first.after,
    };
  }
  return null;
}

const activeChatRuns = new Set();
let cloudChats;
function cloudOwner(tokens) {
  const id = userIdFromJwt(tokens?.access_token);
  return id && (!tokens.user_id || id === tokens.user_id) ? id : null;
}
function cloudService() {
  return cloudChats ??= require('./agent/cloud-chats').createCloudChats({
    dir: userData(),
    currentOwner: () => cloudOwner(loadTokens(userData())),
    freshSession: async () => {
      const tokens = await ensureFreshTokens(userData());
      return { accessToken: tokens?.access_token, userId: cloudOwner(tokens) };
    },
  });
}
function clearCloudViews() {
  for (const tab of tabs.values()) {
    if (tab.isSystemAgent) liveWebContents(tab)?.send('schai:cloud-reset');
  }
}

function beginChatRun() {
  const ac = new AbortController();
  activeChatRuns.add(ac);
  return ac;
}

function finishChatRun(ac) {
  if (ac) activeChatRuns.delete(ac);
}

function listAllTabWebContents() {
  const list = [];
  for (const tab of tabs.values()) {
    const wc = tab.view?.webContents;
    if (wc && !wc.isDestroyed?.()) list.push(wc);
  }
  return list;
}

function emitAgentAborted() {
  const end = { type: 'thinking_end' };
  const aborted = { type: 'aborted', content: 'Остановлено' };
  pushChatEvent(end);
  pushChatEvent(aborted);
  for (const item of tabs.values()) {
    if (item.isSystemAgent && item.view?.webContents && !item.view.webContents.isDestroyed()) {
      item.view.webContents.send('schai:system-chat-event', end);
      item.view.webContents.send('schai:system-chat-event', aborted);
    }
  }
}

async function abortAllAgentWork() {
  for (const ac of [...activeChatRuns]) {
    try {
      ac.abort();
    } catch (_) {
      /* ignore */
    }
  }
  try {
    await stopPageAgentWork(listAllTabWebContents());
  } catch (_) {
    /* overlay stop is best-effort */
  }
  emitAgentAborted();
  return { ok: true, aborted: true };
}

async function runChatMessage(
  message,
  {
    profile = 'web',
    eventTarget = null,
    focusSidebar = profile === 'web',
    sidebarFallback = false,
    attachments = null,
    ideContext = null,
  } = {}
) {
  const payload = message && typeof message === 'object' ? message : null;
  const text = String(payload?.text ?? message ?? '').trim();
  const attachList = payload?.attachments || attachments || null;
  const ideCtx = payload?.ideContext || ideContext || null;
  if (!text && !(Array.isArray(attachList) && attachList.length)) return { ok: false };

  if (focusSidebar) {
    agentOpen = true;
    layout();
    emitState();
    if (mainWindow) mainWindow.webContents.send('schai:focus-agent');
  }

  const isSystem = profile === 'system';
  const helpers = agentHelpers();
  if (isSystem && payload?.tabId) await helpers.switchTab(String(payload.tabId));
  const attachmentsForChat = (Array.isArray(attachList) ? attachList : [])
    .filter((a) => a && a.path)
    .slice(0, 8)
    .map((a) => ({ name: String(a.name || path.basename(String(a.path))), kind: String(a.kind || ''), path: String(a.path) }));
  let conversationId = null;
  let history;
  let activeProject = null;
  let cloudChat = null;
  if (isSystem && payload?.cloud) {
    const service = cloudService();
    const loading = beginChatRun();
    try {
      cloudChat = await service.open(payload.cloud);
      if (loading.signal.aborted) return { ok: false, aborted: true };
      if (!cloudChat.messages.length && !payload.cloud.draft) throw new Error('Чат очищен на Schai.ru. Обновите список чатов.');
      activeProject = projects.getActiveProject(userData());
      conversationId = 'cloud:' + cloudChat.tag + ':' + cloudChat.id;
      history = require('./agent/cloud-format').cloudHistory(cloudChat.messages);
      service.append(cloudChat, 'user', payload.cloud.text);
      void service.flush(cloudChat.tag).catch(() => {}); // encrypted outbox retries on next sync
    } finally { finishChatRun(loading); }
  } else if (isSystem) {
    activeProject = projects.getActiveProject(userData());
    const active = conversations.ensureActiveConversation(userData(), {
      projectId: activeProject?.id || null,
    });
    conversationId = active.id;
    // Prior turns only — current user text is appended by the orchestrator.
    history = conversations.historyForModel(userData(), conversationId, 24);
    conversations.appendMessage(userData(), conversationId, {
      role: 'user',
      type: 'user',
      content: text,
      // Вложения видны в сообщении и после перезапуска (раньше фото «пропадало» из чата).
      ...(attachmentsForChat.length ? { attachments: attachmentsForChat } : {}),
    });
  } else {
    const live = chatHistories[profile] || chatHistories.web;
    history = live.slice();
    live.push({ role: 'user', content: text });
  }

  const emitChat = (event) => {
    if (cloudChat) {
      try { cloudService().check(cloudChat.tag); } catch { return; }
    }
    if (eventTarget && !eventTarget.isDestroyed?.()) {
      eventTarget.send('schai:system-chat-event', event);
    } else {
      pushChatEvent(event);
    }
  };
  const emitIdeBridge = (payload) => {
    if (!payload) return;
    const send = (wc) => {
      if (wc && !wc.isDestroyed?.()) wc.send('schai:ide-file-event', payload);
    };
    if (eventTarget) send(eventTarget);
    else {
      for (const item of tabs.values()) {
        if (item.isSystemAgent && item.view?.webContents) send(item.view.webContents);
      }
    }
  };
  emitChat({ type: 'user', content: text, conversationId, attachments: attachmentsForChat });
  emitChat({ type: 'run_start', conversationId });

  // Page context and browser tools must resolve through the same tab selector.
  let selection = '';
  try {
    const wc = helpers.getActiveWebContents();
    if (wc) {
      const sel = await Promise.race([browserSelection(wc),
        new Promise(resolve => setTimeout(() => resolve({}), 400))]);
      selection = sel.selection || '';
    }
  } catch {
    selection = '';
  }

  const cfg = loadConfig(userData());
  const liveHistory = isSystem ? null : chatHistories[profile] || chatHistories.web;
  const workspaceForAgent =
    activeProject?.type === 'local' && activeProject.path
      ? activeProject.path
      : cfg.workspace;
  const ac = beginChatRun();
  try {
  if (cloudChat) cloudService().check(cloudChat.tag);
  const localTask = isSystem && !cloudChat && activeProject?.type!=='ssh';
  const steps=[];
  let completed=false;
  await handleUserMessage({
    text,
    conversationId: isSystem ? conversationId : null,
    history,
    toolProfile: profile,
    visibleModel: isSystem ? payload?.visibleModel : null,
    explicitTabId: isSystem && payload?.tabId ? String(payload.tabId) : null,
    userDataPath: userData(),
    workspace: workspaceForAgent,
    project: activeProject,
    attachments: attachList,
    ideContext: ideCtx,
    win: mainWindow,
    sidebarFallback,
    pageContext: sidebarFallback ? await pageContextForQuestion(text) : null,
    canControlPage: () => !agentPageControlUserOff(),
    helpers,
    tabContext: helpers.getActiveTab() ? { ...helpers.getActiveTab(), selection } : null,
    signal: ac.signal,
    onEvent: (event) => {
      if (ac.signal.aborted && event.type !== 'thinking_end' && event.type !== 'aborted') {
        return;
      }
      if (localTask && event.type==='tool_result') steps.push({tool:event.tool,ok:event.ok});
      if (event.type==='assistant' && event.content?.trim()) completed=true;
      if (event.type === 'assistant_delta') {
        emitChat({ ...event, conversationId });
        return;
      }
      if (cloudChat) {
        if (event.type === 'assistant' && event.content?.trim()) {
          for (const chunk of event.content.match(/[\s\S]{1,10000}/gu) || []) {
            cloudService().append(cloudChat, 'assistant', chunk);
          }
        }
      } else if (isSystem && conversationId) {
        if (event.type === 'assistant') {
          conversations.appendMessage(userData(), conversationId, {
            role: 'assistant',
            type: 'assistant',
            content: event.content,
          });
        } else if (event.type === 'tool_start') {
          conversations.appendMessage(userData(), conversationId, {
            role: 'assistant',
            type: 'tool_start',
            content: event.label || event.tool || '',
            tool: event.tool || '',
            label: event.label || '',
          });
        } else if (event.type === 'tool_result') {
          conversations.appendMessage(userData(), conversationId, {
            role: 'assistant',
            type: 'tool_result',
            content: event.summary || event.tool || '',
            tool: event.tool || '',
            summary: event.summary || '',
            ok: !!event.ok,
          });
          if (event.ok) {
            const bridge = ideBridgeFromTool(event.tool, event.args, event.result);
            if (bridge) emitIdeBridge(bridge);
          }
        } else if (event.type === 'status') {
          conversations.appendMessage(userData(), conversationId, {
            role: 'assistant',
            type: 'status',
            content: event.content || '',
          });
        } else if (event.type === 'intent') {
          // Абзац «что делаю» — сохраняем, чтобы при открытии чата ход работы читался как у Claude.
          conversations.appendMessage(userData(), conversationId, {
            role: 'assistant',
            type: 'intent',
            content: event.content || '',
          });
        } else if (event.type === 'todo') {
          conversations.appendMessage(userData(), conversationId, {
            role: 'assistant',
            type: 'todo',
            content: JSON.stringify(Array.isArray(event.todos) ? event.todos : []),
          });
        } else if (event.type === 'result') {
          conversations.appendMessage(userData(), conversationId, {
            role: 'assistant',
            type: 'result',
            content: event.summary || event.title || 'Результат',
            summary: [
              event.summary || '',
              ...(Array.isArray(event.paths) ? event.paths.map((p) => `📄 ${p}`) : []),
              event.url ? `🌐 ${event.url}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
          });
        }
      } else if (event.type === 'assistant' && liveHistory) {
        liveHistory.push({ role: 'assistant', content: event.content });
      }
      if (event.type === 'tool_result') {
        const { result: _result, args: _args, ...chatEvent } = event;
        if (isSystem && event.ok && /^browser_(snapshot|switch|click|type|fill|navigate|page_text|control)$/.test(event.tool)) {
          const page = helpers.getActiveTab?.();
          if (page) chatEvent.page = { id: page.id, host: new URL(page.url).hostname };
        }
        emitChat({ ...chatEvent, conversationId });
        // Готовый документ (Word/Excel/PDF) — карточкой в чате: открыть здесь, в программе, показать в Finder.
        if (event.ok && event.result?.path && (event.tool === 'office_edit' || (/^(sheet_(write|tabs|format|undo|structure)|doc_(edit|export|undo))$/.test(event.tool) && event.result.changed))) {
          const fileEvent = {
            type: 'file',
            path: String(event.result.path),
            source: String(event.args?.path || ''),
            created: !!event.result.created,
            kind: String(event.result.kind || ''),
            note: String(event.result.note || ''),
          };
          if (!cloudChat && isSystem && conversationId) {
            conversations.appendMessage(userData(), conversationId, { role: 'assistant', content: fileEvent.path, ...fileEvent });
          }
          emitChat({ ...fileEvent, conversationId });
        }
        return;
      }
      emitChat({ ...event, conversationId });
    },
  });
  if (completed && !ac.signal.aborted && steps.length>=2) {
    try { require('./agent/automation').get(userData()).learn(workspaceForAgent,text,steps); } catch {}
  }
  } catch (err) {
    if (ac.signal.aborted) return { ok: true, aborted: true, conversationId };
    throw err;
  } finally {
    finishChatRun(ac);
    if (cloudChat) {
      try { await cloudService().flush(cloudChat.tag); }
      catch { emitChat({ type: 'status', content: 'Текст сохранён в очереди. Повторим при обновлении чатов Schai.ru.', conversationId }); }
    }
  }
  if (ac.signal.aborted) return { ok: true, aborted: true, conversationId };
  emitChat({ type: 'run_end', conversationId });
  // External provider requests have no Schai balance to refresh.
  if (cfg.model === require('./agent/external-provider').MODEL_ID || require('./agent/subscription-model').isSubscription(cfg.model)) return { ok: true, conversationId };
  // Billing is server-side per API call; refresh displayed balance after the turn.
  try {
    const usage = await getUsageSnapshot(userData());
    if (usage?.label) {
      emitChat({ type: 'status', content: usage.label.startsWith('Токены:') ? usage.label : 'Токены: ' + usage.label, conversationId });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('schai:usage', usage);
      }
    }
  } catch (_) {
    /* ignore */
  }
  return { ok: true, conversationId };
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return;
  sessionTabsReady = false;
  try {
    const cfg = loadConfig(userData());
    if (cfg.agentWidth) agentWidth = Math.max(280, Math.min(720, Number(cfg.agentWidth) || AGENT_WIDTH_DEFAULT));
    if (cfg.panelWidth) panelWidth = Math.max(280, Math.min(640, Number(cfg.panelWidth) || PANEL_WIDTH_DEFAULT));
  } catch (_) {
    /* ignore */
  }
  const icon = process.platform === 'darwin' ? undefined : loadAppIcon();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    title: WINDOW_TITLE,
    backgroundColor: '#0a0a0c',
    show: false,
    autoHideMenuBar: true,
    // No native purple/system title bar — tabs sit at the very top; window
    // controls live in the nav row below (custom HTML buttons).
    frame: false,
    titleBarStyle: 'hidden',
    // macOS keeps its native traffic lights (Windows-style custom buttons are
    // hidden by CSS there). Line them up with the tab row so they don't sit on
    // top of the first tab; the renderer reserves the matching space.
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 18, y: 17 } }
      : {}),
    icon,
    webPreferences: {
      // Isolated from web/extensions session — extensions cannot inject into chrome UI
      session: shellSession(),
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
    },
  });
  hideWindowForE2E(mainWindow);

  if (process.platform === 'darwin') {
    applyMacDockIcon();
  } else if (icon) {
    try {
      mainWindow.setIcon(icon);
    } catch (_) {
      /* ignore */
    }
  }

  // Windows taskbar / Jump List: show "Schai", not the default Electron label
  // when the user pins the running window.
  if (process.platform === 'win32') {
    try {
      const icoPath = path.join(__dirname, '../build/icon.ico');
      mainWindow.setAppDetails({
        appId: 'ru.schai.desktop',
        appIconPath: fs.existsSync(icoPath) ? icoPath : process.execPath,
        appIconIndex: 0,
        relaunchDisplayName: WINDOW_TITLE,
        relaunchCommand: `"${process.execPath}"`,
      });
    } catch (_) {
      /* ignore */
    }
  }

  // macOS hides the traffic lights in full screen — drop the reserved gutter
  // so the first tab reclaims the space.
  if (process.platform === 'darwin') {
    const setFullScreenFlag = (on) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents
        .executeJavaScript(
          `document.body && document.body.classList.toggle('is-fullscreen', ${on ? 'true' : 'false'})`
        )
        .catch(() => {});
    };
    mainWindow.on('enter-full-screen', () => setFullScreenFlag(true));
    mainWindow.on('leave-full-screen', () => setFullScreenFlag(false));
  }

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  setTimeout(() => {
    try {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        mainWindow.show();
      }
    } catch (_) {
      /* ignore */
    }
  }, 2500);
  mainWindow.webContents.once('did-finish-load', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    clampMainWindowOnScreen();
    if (!mainWindow.isVisible()) mainWindow.show();
    if (![...tabs.values()].some((t) => t.isHome || t.isSystemAgent)) {
      void createTab(null, { isHome: true, isSystemAgent: true, activate: true });
    }
  });
  attachKeyboardShortcuts(mainWindow.webContents);
  mainWindow.webContents.on('before-mouse-event', (event, mouse) => {
    if (mouse.type === 'mouseDown' && mouse.button === 'left') {
      if (tryPickSuggestAtCursor(event, mouse, { x: 0, y: 0 })) return;
      tryPickAutofillAtCursor(event, mouse, { x: 0, y: 0 });
    }
  });
  mainWindow.webContents.setWindowOpenHandler((details) => {
    const target = String(details?.url || '').trim();
    if (/^https?:/i.test(target)) {
      void createTab(target, { activate: true });
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-finish-load', () => {
    try {
      mainWindow.setTitle(WINDOW_TITLE);
    } catch (_) {
      /* ignore */
    }
    emitState();
    try {
      const st = updater.getUpdateStatus();
      if (st && st.state && st.state !== 'idle') {
        mainWindow.webContents.send('schai:update-status', { type: 'update', ...st });
      }
    } catch (_) {
      /* ignore */
    }
  });
  mainWindow.webContents.on('page-title-updated', (e) => {
    e.preventDefault();
    try {
      mainWindow.setTitle(WINDOW_TITLE);
    } catch (_) {
      /* ignore */
    }
  });
  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level < 2) return; // 0 log, 1 warning, 2 error
    const src = String(sourceId || '').split(/[/\\]/).pop();
    pushChatEvent({
      type: 'status',
      content: `JS-ошибка: ${message}${src ? ` (${src}:${line})` : ''}`,
    });
  });
  mainWindow.on('resize', layout);
  mainWindow.on('blur', closeBrowserMenu);
  mainWindow.on('hide', closeBrowserMenu);
  mainWindow.on('move', () => {
    if (suggestOpen) raiseSuggestOverlay();
    if (autofillOpen) raiseAutofillOverlay();
  });
  mainWindow.on('maximize', () => emitState());
  mainWindow.on('unmaximize', () => emitState());
  mainWindow.once('ready-to-show', () => {
    if (process.env.SCHAI_TEST_CLAUDE_PANEL === '1') {
      try {
        mainWindow.setPosition(48, 48);
      } catch (_) {
        /* ignore */
      }
    }
    clampMainWindowOnScreen();
    mainWindow.show();
    layout();
    setTimeout(() => layout(), 120);
    setTimeout(() => layout(), 500);
    void restoreSessionTabs().then(() => {
      layout();
      maybeAutoOpenClaudePanel();
    });
    if (process.env.SCHAI_TEST_CLAUDE_PANEL === '1') {
      setTimeout(() => maybeAutoOpenClaudePanel(), 2800);
    }
    ensureSuggestView();
    hideSuggestOverlay();
    layout();
  });
  mainWindow.on('close', (event) => {
    try {
      clearTimeout(persistTabsTimer);
      sessionTabs.saveSession(userData(), [...tabs.values()], activeTab());
    } catch (_) {
      /* ignore */
    }
    // Chrome-like: red traffic-light / X hides the window. Tabs and
    // Notification / web Notification stay alive. Incoming web-push after a
    // real quit still needs APNs (we have no Apple Developer ID) — do not fake it.
    if (!isQuitting && (process.platform === 'darwin' || process.platform === 'win32')) {
      event.preventDefault();
      hideMainWindowToBackground();
    }
  });
  mainWindow.on('closed', () => {
    destroyExtensionAgentSlot();
    destroySuggestOverlay();
    destroyAutofillOverlay();
    devtoolsView = null;
    devtoolsOpen = false;
    devtoolsTabId = null;
    htmlFullscreenTabId = null;
    mainWindow = null;
    tabs.clear();
  });
}

function pushChatEvent(event) {
  if (mainWindow) mainWindow.webContents.send('schai:chat-event', event);
}

function listSchaiWebContents() {
  const list = [];
  for (const tab of tabs.values()) {
    if (tab.isIncognito || tab.isMask) continue;
    const wc = tab.view?.webContents;
    if (!wc || wc.isDestroyed?.()) continue;
    const url = wc.getURL?.() || tab.url || '';
    if (isAgentPanelOrigin(url)) list.push(wc);
  }
  const panel = agentPanelView?.webContents;
  if (panel && !panel.isDestroyed() && isAgentPanelOrigin(panel.getURL())) list.unshift(panel);
  // Prefer home / logged-in tabs first
  list.sort((a, b) => {
    const au = a.getURL?.() || '';
    const bu = b.getURL?.() || '';
    const as = /login|signup/i.test(au) ? 1 : 0;
    const bs = /login|signup/i.test(bu) ? 1 : 0;
    return as - bs;
  });
  return list;
}

/** Prefer a real http(s) page tab for agent page tools (skip NTP / system-agent). */
function resolveAgentPageTab() {
  // Аудит 18.10.2026: инкогнито и «Маска» — приватные вкладки, агенту (и сайту в панели) недоступны.
  const hasWc = (t) =>
    t && !t.isIncognito && !t.isMask && t.view?.webContents && !t.view.webContents.isDestroyed();
  const isHttp = (t) => /^https?:\/\//i.test(String(t?.url || ''));
  // Messages (schai.ru/messages) is a real http page — include it when active/context.
  const isUsable = (t) =>
    hasWc(t) && !t.isNtp && !t.isSystemAgent && isHttp(t);

  const active = activeTab();
  // Always prefer the active content tab (including Messages) when the user is looking at it.
  if (isUsable(active)) return active;
  const last = lastAgentPageTabId ? tabs.get(lastAgentPageTabId) : null;
  if (isUsable(last)) return last;
  // A local/error/blank active tab must not steal page tools from the last real site.
  if (hasWc(active) && !active.isNtp && !active.isSystemAgent) return active;

  const candidates = [...tabs.values()].filter(isUsable);
  if (!candidates.length) {
    // Fallback: any non-NTP content tab (file:, chrome-error, Messages, etc.)
    const soft = [...tabs.values()].find(
      (t) => hasWc(t) && !t.isNtp && !t.isSystemAgent
    );
    return soft || null;
  }
  // Prefer Messages only when it is (or recently was) the focused context;
  // otherwise prefer the http tab closest to the active id.
  const activeId = activeTabId;
  const ordered = candidates.slice().sort((a, b) => {
    const score = (t) => {
      let s = 0;
      if (t.id === activeId) s += 100;
      if (t.isMessages && (active?.isMessages || /messages/i.test(String(active?.url || '')))) {
        s += 50;
      }
      s -= Math.abs((t.id || 0) - (activeId || 0));
      return s;
    };
    return score(b) - score(a);
  });
  return ordered[0];
}

function agentHelpers() {
  const tab = resolveAgentPageTab();
  return {
    ...createAgentTabs({
      initial: tab && /^https?:/i.test(tab.url) && !pageControl.denyReasonForUrl(tab.url) ? tab : null,
      list: () => [...tabs.values()],
      find: (id) => tabs.get(id),
      webContents: liveWebContents,
      open: (url) => createTab(url, { activate: !activeTab()?.isSystemAgent }),
      navigate: async (target, url) => {
        if (urlNeedsAutoMask(url, peekConfig().mask)) {
          throw new Error('Этот адрес открывается в режиме «Маска» и недоступен агенту.');
        }
        return loadUrlInTab(target, url);
      },
      ready: async (target) => {
        await hydrateDeferredTab(target);
        await waitTabQuiet(target, 8000);
      },
      leave: async (previous) => {
        const wc = liveWebContents(previous);
        if (wc) await invalidatePageAgentRefs(wc);
        if (wc && isAgentVisionLive(wc)) await setAgentVisionLive(wc, false);
      },
      denyReason: pageControl.denyReasonForUrl,
    }),
    listWebContents: listSchaiWebContents,
  };
}

async function trySyncSiteSession({ quiet } = {}) {
  try {
    const previousOwner = cloudOwner(loadTokens(userData()));
    const result = await syncSessionFromBrowser({
      userDataPath: userData(),
      listWebContents: listSchaiWebContents,
    });
    if (result.ok) {
      if (previousOwner && previousOwner !== cloudOwner(loadTokens(userData()))) clearCloudViews();
      const cfg = loadConfig(userData());
      if (result.tokens?.email && !cfg.profileName) {
        saveConfig(userData(), { profileName: result.tokens.email, authEmail: result.tokens.email });
      }
      try {
        lastAuthProfileRefreshAt = 0;
        await getUsageSnapshot(userData());
      } catch (_) {
        /* keep tokens; avatar retries on next schai.ru navigation */
      }
      emitState();
      if (!quiet) {
        pushChatEvent({
          type: 'status',
          content: `Сессия Schai: ${result.tokens.email || 'OK'}`,
        });
      }
    }
    return result;
  } catch (err) {
    if (!quiet) {
      pushChatEvent({ type: 'status', content: `Синхронизация входа: ${err.message || err}` });
    }
    return { ok: false, error: String(err.message || err) };
  }
}

function setupAutoUpdater() {
  updater.initUpdater({
    userDataPath: userData(),
    onEvent: (ev) => {
      if (ev.message) pushChatEvent({ type: 'status', content: ev.message });
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('schai:update-status', ev);
      }
    },
  });
}

function parseChromeExtensionId(value) {
  const match = String(value || '')
    .trim()
    .toLowerCase()
    .match(/(?:^|[^a-p])([a-p]{32})(?:$|[^a-p])/);
  return match?.[1] || '';
}

function showChromeToast(text, timeout = 4500) {
  const message = String(text || '').trim();
  if (!message || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send('schai:chrome-toast', { text: message, timeout });
  } catch (_) {
    /* ignore */
  }
}

function findExtensionByStoreId(storeId) {
  const id = String(storeId || '').toLowerCase();
  if (!/^[a-p]{32}$/.test(id)) return null;
  return (
    extensionsManager
      .listExtensions(userData(), webSession())
      .find((x) => String(x.storeId || '').toLowerCase() === id) || null
  );
}

async function finishCwsInstall(installed) {
  if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'extensions');
  emitState();
  const name = installed?.item?.name || 'Расширение';
  if (installed?.ok) {
    const chromeId = installed.item?.chromeId;
    const loaded = chromeId ? findLoadedExtension(chromeId) : null;
    if (!loaded) {
      await ensureClaudeExtensionLoaded((msg) => pushChatEvent({ type: 'status', content: msg }));
    } else {
      void wakeExtensionServiceWorker(loaded);
      if (/claude/i.test(String(loaded.name || name))) {
        pushChatEvent({
          type: 'status',
          content: `Claude: расширение загружено (${loaded.id})`,
        });
      }
    }
    showChromeToast(`${name} установлено`);
    if (chromeId) {
      try {
        await Promise.race([
          openExtensionPopup(chromeId, {}),
          new Promise((resolve) => setTimeout(resolve, 8000)),
        ]);
      } catch (_) {
        /* side panel / no popup — icon still on toolbar */
      }
    }
  } else if (installed?.error) {
    showChromeToast(`${name}: ${installed.error}`);
  }
  return { ok: !!installed?.ok, item: installed?.item || null, error: installed?.error || null };
}

async function runCwsInstall(url) {
  const id = parseExtensionIdFromUrl(url || '');
  if (!id) return { ok: false, error: 'Нет ID расширения' };
  try {
    const installed = await withTimeout(
      (async () => {
        const tempPath = await downloadChromeExtensionCrx(id);
        try {
          return await extensionsManager.installFromPath(userData(), webSession(), tempPath, {
            enable: true,
            storeId: id,
          });
        } finally {
          fs.rmSync(tempPath, { force: true });
        }
      })(),
      CWS_INSTALL_TIMEOUT_MS,
      'Установка зависла (скачивание или загрузка расширения)'
    );
    return await finishCwsInstall(installed);
  } catch (err) {
    const error = String(err.message || err);
    showChromeToast(error);
    return { ok: false, error };
  }
}

async function runCwsStatus(url) {
  const id = parseExtensionIdFromUrl(url || '');
  if (!id) return { ok: true, installed: false, present: false };
  const item = findExtensionByStoreId(id);
  return {
    ok: true,
    installed: !!(item && (item.loaded || item.enabled)),
    present: !!item,
    item,
  };
}

async function runCwsOpen(url) {
  const id = parseExtensionIdFromUrl(url || '');
  const item = findExtensionByStoreId(id);
  if (!item) return { ok: false, error: 'Расширение не установлено' };
  const opened = await openExtensionPopup(item.chromeId || item.id, {});
  return { ok: !!opened?.ok, item, error: opened?.ok ? null : opened?.reason || 'Не удалось открыть' };
}

async function runCwsRemove(url) {
  const id = parseExtensionIdFromUrl(url || '');
  const item = findExtensionByStoreId(id);
  if (!item) return { ok: true, removed: true };
  try {
    await extensionsManager.removeExtension(userData(), webSession(), item.id);
    if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'extensions');
    emitState();
    showChromeToast(`${item.name || 'Расширение'} удалено`);
    return { ok: true, removed: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

async function dispatchCwsPageAction(action, url) {
  const act = String(action || 'install');
  if (act === 'status') return { action: 'status', ...(await runCwsStatus(url)) };
  if (act === 'open') return { action: 'open', ...(await runCwsOpen(url)) };
  if (act === 'remove') return { action: 'remove', ...(await runCwsRemove(url)) };
  return { action: 'install', ...(await runCwsInstall(url)) };
}

const cwsPageWatchers = new WeakMap();
const cwsBusSeen = new Set();

function deliverCwsPageResult(wc, result) {
  if (!wc || wc.isDestroyed()) return;
  const payload = {
    __schaiCwsResult: true,
    __schaiCwsInstallResult: true,
    ...(result || {}),
  };
  const src =
    '(() => { const data = ' +
    JSON.stringify(payload) +
    '; try { if (typeof window.__schaiCwsOnResult === "function") window.__schaiCwsOnResult(data); } catch (e) {} })();';
  try {
    wc.executeJavaScript(src, true).catch(() => {});
  } catch (_) {
    /* ignore */
  }
}

function watchChromeWebStorePage(wc) {
  if (!wc || wc.isDestroyed() || cwsPageWatchers.has(wc)) return;
  const timer = setInterval(async () => {
    if (wc.isDestroyed()) {
      clearInterval(timer);
      cwsPageWatchers.delete(wc);
      return;
    }
    const href = String(wc.getURL?.() || '');
    if (!isChromeWebStoreUrl(href)) return;
    let raw = '';
    try {
      raw = await wc.executeJavaScript(
        '(function(){try{return document.documentElement.getAttribute("data-schai-cws")||""}catch(e){return ""}})()',
        true
      );
    } catch (_) {
      return;
    }
    if (!raw) return;
    let data;
    try {
      data = JSON.parse(String(raw));
    } catch (_) {
      return;
    }
    if (!data || typeof data !== 'object') return;
    const key = `${data.action || ''}:${data.t || ''}:${data.url || href}`;
    if (cwsBusSeen.has(key)) return;
    cwsBusSeen.add(key);
    if (cwsBusSeen.size > 40) {
      cwsBusSeen.delete(cwsBusSeen.values().next().value);
    }
    try {
      const result = await dispatchCwsPageAction(data.action || 'install', data.url || href);
      deliverCwsPageResult(wc, result);
    } catch (err) {
      deliverCwsPageResult(wc, {
        action: data.action || 'install',
        ok: false,
        error: String((err && err.message) || err || 'Ошибка установки'),
      });
    }
  }, 120);
  cwsPageWatchers.set(wc, timer);
  try {
    wc.once('destroyed', () => {
      clearInterval(timer);
      cwsPageWatchers.delete(wc);
    });
  } catch (_) {
    /* ignore */
  }
}

function bindChromeWebStorePage(wc, url) {
  if (!isChromeWebStoreUrl(url || wc?.getURL?.() || '')) return;
  try {
    wc.executeJavaScript(chromeStoreInjectionSource(), true).catch(() => {});
  } catch (_) {
    /* ignore */
  }
  watchChromeWebStorePage(wc);
}

async function confirmPackagedExtension(sourcePath, sourceLabel, extra = {}) {
  const win = mainWindow || BrowserWindow.getFocusedWindow();
  const installed = await extensionsManager.installFromPath(
    userData(),
    webSession(),
    sourcePath,
    { enable: false, ...extra }
  );
  const ext = installed.item;
  const confirm = await dialog.showMessageBox(win, {
    type: ext.risk === 'high' ? 'warning' : 'question',
    buttons: ['Удалить', 'Установить выключенным', 'Установить и включить'],
    defaultId: ext.risk === 'high' ? 0 : 1,
    cancelId: 0,
    title: `Проверка расширения${sourceLabel ? ` — ${sourceLabel}` : ''}`,
    message: `${ext.name} v${ext.version}`,
    detail:
      `Риск: ${ext.risk}\nРазрешения:\n${(ext.permissions || []).slice(0, 30).join('\n') || '—'}` +
      (ext.dangerous?.length ? `\n\n⚠ Опасные:\n${ext.dangerous.join('\n')}` : ''),
    noLink: true,
  });
  if (confirm.response === 0) {
    await extensionsManager.removeExtension(userData(), webSession(), ext.id);
    return { ok: false, cancelled: true };
  }
  if (confirm.response === 2) {
    await extensionsManager.setEnabled(userData(), webSession(), ext.id, true);
    installed.item.enabled = true;
  }
  if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'extensions');
  return installed;
}

/** Browsec VPN — популярный бесплатный VPN для Chrome (не P2P). */
const BUNDLED_VPN_EXTENSION_ID = 'omghfjlpggmjjaagoclmmobgdodcjboh';

async function downloadChromeExtensionCrx(extensionId) {
  const id = parseChromeExtensionId(extensionId);
  if (!id) throw new Error('Некорректный ID расширения');
  const chromeVersion = process.versions.chrome || '120.0.0.0';
  const req = crxDownloadRequest(id, chromeVersion);
  if (!req.url) throw new Error('Некорректный ID расширения');
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const abortTimer = controller
    ? setTimeout(() => controller.abort(), req.timeoutMs)
    : null;
  let response;
  try {
    response = await withTimeout(
      net.fetch(req.url, {
        redirect: 'follow',
        headers: req.headers,
        ...(controller ? { signal: controller.signal } : {}),
      }),
      req.timeoutMs,
      'Сервер Google не отдал CRX за 30 секунд'
    );
  } catch (err) {
    const aborted = controller && err && (err.name === 'AbortError' || /aborted/i.test(String(err.message || err)));
    throw new Error(
      aborted || /таймаут|timeout/i.test(String(err.message || err))
        ? 'Сервер Google не отдал CRX за 30 секунд'
        : String(err.message || err)
    );
  } finally {
    if (abortTimer) clearTimeout(abortTimer);
  }
  if (!response.ok) {
    throw new Error(`Официальный сервер CRX вернул HTTP ${response.status}`);
  }
  const data = Buffer.from(await withTimeout(response.arrayBuffer(), req.timeoutMs, 'Загрузка CRX зависла'));
  if (!data.length || data.length > 100 * 1024 * 1024) {
    throw new Error('Некорректный размер CRX-файла');
  }
  const magic = data.subarray(0, 4).toString('ascii');
  if (magic !== 'Cr24') {
    throw new Error(`Ответ Google не CRX (начало «${magic || 'пусто'}», HTTP ${response.status})`);
  }
  const tempPath = path.join(app.getPath('temp'), `schai-extension-${id}-${Date.now()}.crx`);
  fs.writeFileSync(tempPath, data);
  return tempPath;
}

async function installExtensionFromStoreLink(value) {
  const id = parseChromeExtensionId(value);
  if (!id) {
    throw new Error('Вставьте ссылку Chrome Web Store или ID расширения из 32 символов');
  }
  const tempPath = await downloadChromeExtensionCrx(id);
  try {
    return await confirmPackagedExtension(tempPath, 'официальный CRX', { storeId: id });
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

/**
 * Chrome VPN extensions cannot work in Electron (no chrome.proxy / broken webRequest).
 * Disable legacy Browsec if present and point users to the native Schai VPN panel.
 */
async function ensureBundledVpnExtension() {
  const existing = extensionsManager.listRegistryItems(userData());
  const browsec = existing.filter(
    (ext) =>
      String(ext.chromeId || '').toLowerCase() === BUNDLED_VPN_EXTENSION_ID ||
      /browsec/i.test(String(ext.name || ''))
  );
  for (const item of browsec) {
    if (item.enabled) {
      try {
        await extensionsManager.setEnabled(userData(), webSession(), item.id, false);
      } catch (_) {
        /* ignore */
      }
    }
  }
  const cfg = loadConfig(userData());
  if (!cfg.bundledVpnSeeded || browsec.some((b) => b.enabled)) {
    saveConfig(userData(), { bundledVpnSeeded: true });
    if (browsec.length) {
      pushChatEvent({
        type: 'status',
        content:
          'Browsec отключён: в Electron нет chrome.proxy. Используйте иконку Schai VPN справа от ★.',
      });
    }
  }
  emitState();
}

let ipcRegistered = false;

function registerIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;
  // Default-deny IPC: privileged channels are callable only by the trusted
  // shell renderer. Website and NTP channels get narrow, explicit access.
  const rawHandle = ipcMain.handle.bind(ipcMain);
  portraitStudio = registerPortrait({
    handle:rawHandle, isAgent:e=>!!senderTab(e)?.isSystemAgent, openCharacter:openDirectorTab,
    getMain:()=>mainWindow, e2e:E2E_HIDDEN_WINDOW,
  });
  const pageChannels = new Set([
    'schai:pw-offer',
    'schai:pw-autofill',
    'schai:login-attempt',
    'schai:page-context-menu',
    'schai:page-new-incognito',
    'schai:page-find',
    'schai:page-lang',
    'schai:page-notification',
    'schai:blocked-back',
    'schai:blocked-proceed',
    'schai:translate-selection',
    'schai:cws-install',
    'schai:cws-status',
    'schai:cws-open',
    'schai:cws-remove',
  ]);
  const ntpChannels = new Set(['schai:ntp-ask', 'schai:ntp-open', 'schai:ntp-system', 'schai:ntp-theme']);
  const systemAgentChannels = new Set([
    'schai:system-ask',
    'schai:system-tabs',
    'schai:system-show-page',
    'schai:system-cloud',
    'schai:system-automation',
    'schai:system-bots',
    'schai:system-bot-history',
    'schai:system-bot-send',
    'schai:system-ask-cancel',
    'schai:system-config',
    'schai:system-set-agent-plugin',
    'schai:usage',
    'schai:system-set-model',
    'schai:system-router-models',
    'schai:system-cloudru-models',
    'schai:system-external-provider-save',
    'schai:system-external-provider-change',
    'schai:system-set-approval',
    'schai:system-set-api-key',
    'schai:system-clear-api-key',
    'schai:system-open-browser',
    'schai:system-conversations',
    'schai:system-conversation-get',
    'schai:system-conversation-new',
    'schai:system-conversation-open',
    'schai:system-conversation-rename',
    'schai:system-conversation-delete',
    'schai:system-projects',
    'schai:system-project-open',
    'schai:system-project-open-folder',
    'schai:system-project-create-folder',
    'schai:system-project-create-worktree',
    'schai:system-project-add-ssh',
    'schai:system-project-rename',
    'schai:system-project-remove',
    'schai:system-pick-workspace',
    'schai:system-ssh-list',
    'schai:system-ssh-upsert',
    'schai:system-ssh-test',
    'schai:system-ssh-remove',
    'schai:system-memory-get',
    'schai:system-memory-save',
    'schai:system-clipboard-read',
    'schai:system-pick-files',
    'schai:system-describe-files',
    'schai:system-read-document',
    'schai:system-preview-file',
    'schai:system-open-path',
    ...IDE_CHANNELS,
  ]);
  const sharedChannels = new Set([
    'schai:bookmarks-list',
    'schai:bookmarks-add',
    'schai:bookmarks-remove',
    'schai:bookmarks-rename',
    'schai:bookmarks-reorder',
    'schai:open-bookmarks-modal',
  ]);
  const vpnChannels = new Set(['schai:vpn-get', 'schai:vpn-set', 'schai:vpn-check-ip']);
  const agentPanelChannels = new Set([
    'schai:page-open',
    'schai:page-read',
    'schai:page-chat-context',
    'schai:page-click',
    'schai:page-type',
    'schai:page-fill',
    'schai:page-wait',
    'schai:page-url',
    'schai:page-status',
    'schai:page-drive',
    'schai:set-agent-page-control',
  ]);
  const extHostChannels = new Set([
    'schai:ext-cookies-get',
    'schai:ext-cookies-get-all',
    'schai:ext-tabs-query',
    'schai:ext-tabs-get',
    'schai:ext-permissions-contains',
    'schai:ext-permissions-get-all',
    'schai:ext-permissions-request',
    'schai:ext-panel-reload',
    'schai:ext-fetch-session',
    'schai:ext-identity-wait',
    'schai:ext-external-send',
    'schai:ext-external-ids',
    'schai:ext-notification-create',
    'schai:ext-sidepanel-set',
    'schai:ext-sidepanel-get',
    'schai:ext-sidepanel-open',
    'schai:ext-open-tab',
    'schai:ext-sidepanel-behavior-set',
    'schai:ext-sidepanel-behavior-get',
    'schai:ext-offscreen-create',
    'schai:ext-offscreen-has',
    'schai:ext-offscreen-close',
  ]);
  const senderUrl = (event) => {
    try {
      if (event?.senderFrame?.url) return String(event.senderFrame.url);
    } catch (_) {
      /* ignore */
    }
    try {
      return String(event?.sender?.getURL?.() || '');
    } catch (_) {
      return '';
    }
  };
  const fromExtFamily = (event) => {
    const url = senderUrl(event);
    if (/^chrome-extension:\/\//i.test(url)) return true;
    if (/claude\.ai/i.test(url)) return true;
    return !url;
  };
  const authorizeDirector = (event, active = false) => trustedDirectorSender(event, senderTab(event), activeTabId, active);
  directorService = createDirectorService({
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    scriptPath: app.isPackaged ? path.join(process.resourcesPath, 'director', 'director-scene.py')
      : path.join(__dirname, 'director', 'director-scene.py'),
    authorize: authorizeDirector,
    confirm: async (seconds, signal) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'question', title: 'Локальный рендер Schai', signal,
        buttons: ['Отмена', 'Создать видео'], defaultId: 0, cancelId: 0, noLink: true,
        message: 'Разрешить Blender создать MP4 на этом компьютере?',
        detail: `Сцена ${seconds} с. Blender использует ресурсы вашего компьютера. Фотографии и аудио не передаются, видео можно скачать локально.`,
      });
      return answer.response === 1;
    },
  });
  ipcMain.handle = (channel, listener) =>
    rawHandle(channel, async (event, ...args) => {
      // The Director bridge is separate and always denied outside its exact top-level route.
      if (directorChannelSet.has(channel)) {
        if (!authorizeDirector(event, channel === DIRECTOR_CHANNELS.render)) throw new Error('Forbidden Director IPC');
        return listener(event, ...args);
      }
      const fromShell = !!mainWindow && event.sender === mainWindow.webContents;
      const fromVpnPanel =
        !!vpnPanelWin &&
        !vpnPanelWin.isDestroyed() &&
        event.sender === vpnPanelWin.webContents;
      const tab = senderTab(event);
      const fromNtp = !!tab?.isNtp;
      const fromSystemAgent = !!tab?.isSystemAgent;
      const fromWebPage = !!tab && !tab.isNtp && !tab.isSystemAgent;

      const panelFrame = senderFrameUrl(event) || senderUrl(event);
      const fromAgentPanel =
        agentPanelChannels.has(channel) &&
        isAgentPanelSender(event) &&
        (isAgentPanelOrigin(panelFrame) ||
          ((!panelFrame || /^about:blank/i.test(panelFrame)) && isAgentPanelOrigin(senderUrl(event))));
      const allowed =
        fromAgentPanel ||
        ((channel === 'schai:set-agent-page-control' || channel === 'schai:usage') && fromShell) ||
        (pageChannels.has(channel) && fromWebPage) ||
        (ntpChannels.has(channel) && fromNtp) ||
        (systemAgentChannels.has(channel) && fromSystemAgent) ||
        (sharedChannels.has(channel) && (fromShell || fromNtp)) ||
        (vpnChannels.has(channel) && (fromShell || fromVpnPanel)) ||
        (extHostChannels.has(channel) && fromExtFamily(event)) ||
        (!pageChannels.has(channel) &&
          !ntpChannels.has(channel) &&
          !systemAgentChannels.has(channel) &&
          !sharedChannels.has(channel) &&
          !vpnChannels.has(channel) &&
          !extHostChannels.has(channel) &&
          !agentPanelChannels.has(channel) &&
          fromShell);
      if (!allowed) throw new Error(`Forbidden IPC channel: ${channel}`);
      return listener(event, ...args);
    });

  ipcMain.handle(DIRECTOR_CHANNELS.capability, () => directorService.capability());
  ipcMain.handle(DIRECTOR_CHANNELS.render, (event, project) => directorService.render(event, project));
  ipcMain.handle(DIRECTOR_CHANNELS.cancel, (event) => directorService.cancel(event));

  ipcMain.handle('schai:claim-welcome', (event) => {
    if (!welcomePending || event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return false;
    welcomePending = false;
    // An API key, saved display name or avatar isn't a Schai.ru login.
    return !loadTokens(userData())?.access_token && !activeTab()?.isIncognito;
  });

  ipcMain.handle('schai:get-state', async () => {
    const active = activeTab();
    const cfg = loadConfig(userData());
    return {
      tabs: listTabsPublic(),
      activeTabId,
      agentOpen,
      webAgentPanel: shouldShowAgentPanelView(),
      agentPanelFailure,
      extensionSlot: extensionPanelVisible,
      extensionSlotUrl: extensionPanelVisible ? extensionPanelUrl : '',
      activeUrl: active?.isNtp
        ? 'schai://newtab'
        : active?.isSystemAgent
          ? 'schai://agent'
          : active?.url || '',
      activeTitle: active?.title || '',
      ...publicStateExtras(cfg),
    };
  });

  ipcMain.handle('schai:create-tab', async (_e, url) => {
    if (url === 'schai://browser-newtab') {
      return createTab(null, { isNtp: true });
    }
    if (!url || url === 'schai://newtab' || url === 'about:newtab') {
      return createTab(null, { isNtp: true, openAgent: false });
    }
    releasePanelPageTabPinForUser(null);
    return createTab(url);
  });
  ipcMain.handle('schai:new-agent-tab', async () => openAgentNewTab());
  ipcMain.handle('schai:open-system-agent', async (_e, query, pane) =>
    openSystemAgentTab(query, ['models', 'bots'].includes(pane) ? pane : ''));
  ipcMain.handle('schai:open-messages', async () => openMessagesTab());
  ipcMain.handle('schai:toggle-messages', async () => toggleMessagesTab());
  ipcMain.handle('schai:new-incognito-tab', async () => openIncognitoTab());
  ipcMain.handle('schai:new-mask-tab', async (_e, url) => openMaskTab(url));
  ipcMain.handle('schai:new-tab-context-menu', async () => {
    const menu = Menu.buildFromTemplate([
      {
        label: 'Новая вкладка',
        icon: BOOKMARK_MENU_ICONS.tab(),
        click: () => void openAgentNewTab(),
      },
      {
        label: 'Вкладка инкогнито',
        icon: BOOKMARK_MENU_ICONS.incognito(),
        click: () => void openIncognitoTab(),
      },
      {
        label: 'Вкладка Маска',
        icon: BOOKMARK_MENU_ICONS.mask(),
        click: () => void openMaskTab(activeHttpUrlForMask()),
      },
    ]);
    popupChromeMenu(menu, { window: mainWindow });
    return true;
  });
  ipcMain.handle('schai:browser-menu', async (_e, opts = null) => {
    if (!mainWindow || mainWindow.isDestroyed() || uiOverlay === 'prompt') return false;
    hideSuggestOverlay();
    hideAutofillOverlay();
    closeBrowserMenu();
    // Native menu sits above WebContentsView — no darkening / clipping.
    const menu = Menu.buildFromTemplate([
      {
        label: 'Новая вкладка инкогнито',
        accelerator: 'CmdOrCtrl+Shift+N',
        icon: BOOKMARK_MENU_ICONS.incognito(),
        click: () => void openIncognitoTab(),
      },
      {
        label: 'Новая вкладка Маска',
        icon: BOOKMARK_MENU_ICONS.mask(),
        click: () => void openMaskTab(activeHttpUrlForMask()),
      },
      { type: 'separator' },
      {
        label: 'Настройки',
        icon: BOOKMARK_MENU_ICONS.settings(),
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('schai:open-browser-panel', 'settings');
          }
        },
      },
      {
        label: 'История',
        icon: BOOKMARK_MENU_ICONS.history(),
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('schai:open-browser-panel', 'history');
          }
        },
      },
      {
        label: 'Пароли',
        icon: BOOKMARK_MENU_ICONS.passwords(),
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('schai:open-browser-panel', 'passwords');
          }
        },
      },
      {
        label: 'Чаты',
        accelerator: 'CmdOrCtrl+Shift+M',
        icon: BOOKMARK_MENU_ICONS.chats(),
        click: () => void toggleMessagesTab(),
      },
      {
        label: 'Загрузки',
        icon: BOOKMARK_MENU_ICONS.downloads(),
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('schai:open-browser-panel', 'downloads');
          }
        },
      },
      // 'Расширения' menu item removed — extensions feature disabled (EXTENSIONS_ENABLED=false).
      { type: 'separator' },
      {
        label: 'Очистить cookies',
        icon: BOOKMARK_MENU_ICONS.clear(),
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('schai:menu-clear-data');
          }
        },
      },
      {
        label: 'Проверить обновление',
        icon: BOOKMARK_MENU_ICONS.update(),
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('schai:menu-check-update');
          }
        },
      },
    ]);
    browserMenu = menu;
    const popup = {
      window: mainWindow,
      callback: () => {
        if (browserMenu === menu) browserMenu = null;
      },
    };
    const x = Number(opts?.x);
    const y = Number(opts?.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      popup.x = Math.round(x);
      popup.y = Math.round(y);
    }
    try {
      popupChromeMenu(menu, popup);
    } catch (error) {
      if (browserMenu === menu) browserMenu = null;
      throw error;
    }
    return true;
  });
  ipcMain.handle('schai:login-attempt', async (event, payload = {}) => {
    const tab = senderTab(event);
    if (!tab || tab.isIncognito || tab.isNtp || tab.isSystemAgent) {
      return { ok: false };
    }
    tab.loginAttemptAt = Date.now();
    tab.loginAttemptUrl = String(payload.url || tab.url || '').slice(0, 2048);
    return { ok: true };
  });
  ipcMain.handle('schai:mask-config', async () => {
    const next = normalizeMaskConfig(loadConfig(userData()).mask);
    const stored = loadConfig(userData()).mask;
    if (!stored?.fingerprint?.seed || String(stored.fingerprint.seed).length < 8) {
      saveConfig(userData(), { mask: next });
    }
    return next;
  });
  ipcMain.handle('schai:mask-config-set', async (_e, patch) => {
    const current = normalizeMaskConfig(loadConfig(userData()).mask);
    const incoming = patch && typeof patch === 'object' ? patch : {};
    const nextMask = normalizeMaskConfig({
      ...current,
      ...incoming,
      fingerprint: {
        ...current.fingerprint,
        ...(incoming.fingerprint && typeof incoming.fingerprint === 'object'
          ? incoming.fingerprint
          : {}),
      },
      proxy: {
        ...current.proxy,
        ...(incoming.proxy && typeof incoming.proxy === 'object' ? incoming.proxy : {}),
      },
    });
    saveConfig(userData(), { mask: nextMask });
    await refreshMaskTabs(nextMask);
    return nextMask;
  });
  ipcMain.handle('schai:mask-new-seed', async () => {
    const current = normalizeMaskConfig(loadConfig(userData()).mask);
    const nextMask = normalizeMaskConfig({
      ...current,
      fingerprint: { ...current.fingerprint, seed: generateSeed() },
    });
    saveConfig(userData(), { mask: nextMask });
    await refreshMaskTabs(nextMask);
    return nextMask;
  });
  ipcMain.handle('schai:page-context-menu', async (event, context) => {
    const tab = senderTab(event);
    if (!tab || tab.isNtp) return false;
    showPageContextMenu(tab, context);
    return true;
  });
  ipcMain.handle('schai:page-new-incognito', async () => openIncognitoTab());
  ipcMain.handle('schai:page-find', async (_e, action) => {
    requestFindBar(action === 'next' || action === 'prev' || action === 'close' ? action : 'open');
    return true;
  });
  ipcMain.handle('schai:system-automation', async (event,input={})=>{
    if (!senderTab(event)?.isSystemAgent || event.senderFrame !== event.sender.mainFrame) throw Error('Откройте локального агента.');
    const service = require('./agent/automation').get(userData());
    if (input.action !== 'phoneOn') return service.dispatch(input);
    const {kind,user,tabId} = input;
    if (!['telegram','max'].includes(kind)) throw Error('Выберите мессенджер.');
    const permissions = {
      documents: app.getPath('documents'),
      changed: id => {
        for (const tab of tabs.values()) {
          if (tab.isSystemAgent) liveWebContents(tab)?.send('schai:phone-chat', id);
        }
      },
    };
    if (tabId) {
      const selected = agentHelpers().listTabs().find(row => row.id === tabId);
      const wc = selected && liveWebContents(tabs.get(tabId));
      if (!wc || wc.getURL() !== input.url || selected.url !== input.url) throw Error('Страница изменилась. Выберите вкладку заново.');
      // Capture once at the local user's request. The phone never receives live tab access.
      const text = await wc.executeJavaScriptInIsolatedWorld(1001, [{
        code: "document.querySelector('input[type=password]') ? '' : (document.body?.innerText || '').slice(0, 16000)",
      }]);
      if (!text || wc.isDestroyed() || wc.getURL() !== input.url) throw Error('Страница недоступна, изменилась или содержит форму входа.');
      permissions.page = {title:selected.title.slice(0,100) || new URL(input.url).hostname, text};
    }
    if (input.pickFile === true) {
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title:'Выберите материал для работы с телефона', properties:['openFile'],
        filters:[{name:'Текст UTF-8',extensions:['txt','md','csv']}],
      });
      if (canceled || !filePaths.length) return;
      const file = filePaths[0];
      const stat = await fs.promises.lstat(file);
      if (!stat.isFile() || !/\.(txt|md|csv)$/i.test(file) || stat.size > 64000)
        throw Error('Выберите текстовый файл TXT, MD или CSV до 64 КБ.');
      const text = await fs.promises.readFile(file, 'utf8');
      if (!text.trim() || text.includes('\0') || text.length > 16000) throw Error('Нужен текст UTF-8 до 16 000 символов.');
      permissions.file = {title:path.basename(file),text};
    }
    return service.enablePhone(kind,user,permissions);
  });
  ipcMain.handle('schai:system-cloud', async (event, input = {}) => {
    if (!senderTab(event)?.isSystemAgent) throw new Error('Откройте локального агента.');
    const service = cloudService();
    if (input.action === 'copy') {
      const tag = service.check();
      const local = conversations.getConversation(userData(), input.id);
      if (!local?.messages.some(m => m.type === m.role && m.content?.trim())) throw new Error('Нет сообщений для переноса.');
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'question', title: 'Перенести чат в Schai.ru',
        message: 'Скопировать «' + local.title + '» на Schai.ru?',
        detail: 'Аккаунт ' + (loadTokens(userData())?.email || 'Schai.ru') +
          '. Текст вопросов и ответов может содержать личные данные и фрагменты кода. Файлы и журнал действий не копируются. Локальный оригинал сохранится отдельно.',
        buttons: ['Отмена', 'Скопировать и открыть'], defaultId: 0, cancelId: 0,
      });
      if (answer.response !== 1) return null;
      return service.copy(tag, local);
    }
    if (input.action === 'list') return service.list(input.tag);
    if (input.action === 'open') return require('./agent/cloud-format').displayChat(await service.open(input));
    if (input.action === 'new') return service.create(input.tag);
    throw new Error('Неизвестная операция.');
  });
  ipcMain.handle('schai:system-tabs', () => agentHelpers().listTabs());
  ipcMain.handle('schai:system-show-page', (event, id) => {
    if (!senderTab(event)?.isSystemAgent || !agentHelpers().listTabs().some(t=>t.id===id)) return false;
    releasePanelPageTabPinForUser(id);
    switchTab(id);
    return true;
  });
  ipcMain.handle('schai:system-ask', async (event, payload) => {
    const tab = senderTab(event);
    if (!tab?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    return runChatMessage(payload, {
      profile: 'system',
      eventTarget: event.sender,
      focusSidebar: false,
    });
  });
  // ── Боты мессенджера schai.ru в окне агента: Делегат корпоративного портала и другие боты ──
  // Сообщение уходит тем же путём, что из мессенджера (agent/delegat.js), переписка общая.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  async function botSession() {
    const tokens = await ensureFreshTokens(userData());
    if (!tokens?.access_token) throw new Error('Войдите в Schai, чтобы писать ботам: https://schai.ru/login');
    return { accessToken: tokens.access_token, userId: String(tokens.user_id || userIdFromJwt(tokens.access_token) || '') };
  }
  ipcMain.handle('schai:system-bots', async (event) => {
    if (!senderTab(event)?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    try {
      const { accessToken, userId } = await botSession();
      return { ok: true, bots: await delegat.listBotChats({ accessToken, userId }) };
    } catch (err) {
      return { ok: false, bots: [], error: String(err?.message || err) };
    }
  });
  ipcMain.handle('schai:system-bot-history', async (event, payload = {}) => {
    if (!senderTab(event)?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    const conversationId = String(payload.conversationId || '');
    if (!UUID_RE.test(conversationId)) throw new Error('Нет такого чата');
    const { accessToken, userId } = await botSession();
    return delegat.botHistory({ accessToken, userId, conversationId, afterId: Number(payload.afterId) || 0 });
  });
  ipcMain.handle('schai:system-bot-send', async (event, payload = {}) => {
    if (!senderTab(event)?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    const botId = String(payload.botId || '');
    const conversationId = String(payload.conversationId || '');
    const text = String(payload.text || '').trim().slice(0, 8000);
    if (!UUID_RE.test(botId) || !UUID_RE.test(conversationId)) throw new Error('Нет такого бота');
    if (!text) throw new Error('Пустое сообщение');
    const { accessToken, userId } = await botSession();
    const ac = beginChatRun();
    try {
      return await delegat.askBot({
        getToken: async () => (await ensureFreshTokens(userData()))?.access_token || accessToken,
        userId,
        botId,
        conversationId,
        text,
        signal: ac.signal,
      });
    } catch (err) {
      // «Стоп» у Делегата — останавливаем и задачу в портале.
      if (ac.signal.aborted && botId === delegat.DELEGAT_ACCOUNT_ID) void delegat.stopDelegatTask({ accessToken, userId });
      throw err;
    } finally {
      finishChatRun(ac);
    }
  });
  /** Описание файлов для вложения в чат: то же, что даёт диалог выбора (перетаскивание, 14.10.2026). */
  async function describeFilesForChat(paths) {
    const docReader = require('./agent/document-reader');
    const files = [];
    for (const filePath of (Array.isArray(paths) ? paths : []).map((p) => String(p || '')).filter(Boolean).slice(0, 6)) {
      const name = path.basename(filePath);
      if (docReader.isImagePath(filePath)) {
        files.push({ path: filePath, name, kind: 'image', preview: 'Фото: модель увидит изображение и опишет содержимое.' });
        continue;
      }
      let preview = '';
      try {
        if (docReader.isDocumentPath(filePath)) {
          const doc = await docReader.readDocumentFile(filePath, { maxRows: 80 });
          preview = doc.preview || doc.text || '';
          if (!preview) preview = 'Текст из файла не извлёкся (возможен скан без текстового слоя).';
        } else {
          const raw = fs.readFileSync(filePath);
          if (!docReader.looksBinary(raw)) preview = raw.toString('utf8').slice(0, 8000);
          else preview = 'Бинарный файл — текст не извлечён.';
        }
      } catch (err) {
        preview = `Не удалось прочитать: ${err?.message || err}`;
      }
      files.push({ path: filePath, name, kind: 'document', preview });
    }
    return files;
  }
  ipcMain.handle('schai:system-describe-files', async (event, paths) => {
    const tab = senderTab(event);
    if (!tab?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    return { ok: true, files: await describeFilesForChat(paths) };
  });
  /** Содержимое для просмотра в окне агента: картинка (data:), документ (текст), иначе текст файла. */
  ipcMain.handle('schai:system-read-document', async (event, filePath) => {
    const tab = senderTab(event);
    if (!tab?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    const docReader = require('./agent/document-reader');
    const target = path.resolve(String(filePath || ''));
    if (!target || !fs.existsSync(target)) throw new Error('Файл не найден');
    const name = path.basename(target);
    if (docReader.isImagePath(target)) {
      const img = await docReader.readImageBase64(target, 12 * 1024 * 1024);
      if (!img?.base64) throw new Error(img?.error || 'не удалось прочитать фото');
      const ext = path.extname(target).toLowerCase().replace('.', '');
      const mime = img.mime || (ext === 'jpg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext || 'png'}`);
      return { ok: true, kind: 'image', name, path: target, dataUrl: `data:${mime};base64,${img.base64}` };
    }
    if (docReader.isDocumentPath(target)) {
      const doc = await docReader.readDocumentFile(target, { maxRows: 400 });
      return { ok: true, kind: doc.kind || 'document', name, path: target, text: String(doc.text || doc.preview || '').slice(0, 200000) };
    }
    const raw = fs.readFileSync(target);
    if (docReader.looksBinary(raw)) return { ok: true, kind: 'binary', name, path: target, text: '', size: raw.length };
    return { ok: true, kind: 'text', name, path: target, text: raw.toString('utf8').slice(0, 400000) };
  });
  /** Просмотр любого файла в окне агента: фото/PDF/видео как в браузере, офис — через Quick Look. */
  ipcMain.handle('schai:system-preview-file', async (event, payload) => {
    const tab = senderTab(event);
    if (!tab?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    const preview = require('./agent/file-preview');
    if (payload && typeof payload === 'object' && payload.hostId) {
      const ideFs = require('./agent/ide-fs');
      const remote = await ideFs.sftpReadBinary(userData(), payload.hostId, payload.path, { win: mainWindow });
      return { ok: true, ...(await preview.previewRemoteBuffer(remote.path, remote.buffer)) };
    }
    const filePath = payload && typeof payload === 'object' ? payload.path : payload;
    return { ok: true, ...(await preview.previewFile(String(filePath || ''))) };
  });
  ipcMain.handle('schai:system-open-path', async (event, filePath) => {
    const tab = senderTab(event);
    if (!tab?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    const target = path.resolve(String(filePath || ''));
    if (!target || !fs.existsSync(target)) throw new Error('Файл не найден');
    const err = await shell.openPath(target);
    if (err) throw new Error(err);
    return { ok: true };
  });
  ipcMain.handle('schai:system-pick-files', async (event) => {
    const tab = senderTab(event);
    if (!tab?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const docReader = require('./agent/document-reader');
    const result = await dialog.showOpenDialog(win, {
      title: 'Прикрепить файлы к сообщению',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Документы и фото',
          extensions: [
            'xlsx', 'xls', 'xlsm', 'csv', 'tsv', 'docx', 'doc', 'pdf', 'txt', 'md', 'json',
            'pptx', 'ppt', 'key', 'pages', 'numbers', 'rtf', 'odt', 'ods', 'odp', 'epub',
            'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'heif', 'tif', 'tiff',
          ],
        },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths?.length) return { ok: false, cancelled: true, files: [] };
    const files = [];
    for (const filePath of result.filePaths.slice(0, 6)) {
      const name = path.basename(filePath);
      if (docReader.isImagePath(filePath)) {
        files.push({
          path: filePath,
          name,
          kind: 'image',
          preview: 'Фото: модель увидит изображение и опишет содержимое.',
        });
        continue;
      }
      let preview = '';
      try {
        if (docReader.isDocumentPath(filePath)) {
          const doc = await docReader.readDocumentFile(filePath, { maxRows: 80 });
          preview = doc.preview || doc.text || '';
          if (!preview) preview = 'Текст из файла не извлёкся (возможен скан без текстового слоя).';
        } else {
          const raw = fs.readFileSync(filePath);
          if (!docReader.looksBinary(raw)) preview = raw.toString('utf8').slice(0, 8000);
          else preview = 'Бинарный файл — текст не извлечён.';
        }
      } catch (err) {
        preview = `Не удалось прочитать: ${err?.message || err}`;
      }
      files.push({ path: filePath, name, kind: 'document', preview });
    }
    return { ok: true, files };
  });
  ipcMain.handle('schai:system-ask-cancel', async (event) => {
    const tab = senderTab(event);
    if (!tab?.isSystemAgent) throw new Error('Запрос не из системной вкладки');
    return abortAllAgentWork();
  });
  const subscriptions = require('./agent/subscription-model');
  const externalProvider = require('./agent/external-provider');
  ipcMain.handle('schai:system-cloudru-models', async (event) => {
    if (!senderTab(event)?.isSystemAgent || event.senderFrame !== event.sender.mainFrame) throw Error('Откройте Schai GPT');
    return externalProvider.cloudRuModels();
  });
  ipcMain.handle('schai:system-router-models', async (event) => {
    if (!senderTab(event)?.isSystemAgent || event.senderFrame !== event.sender.mainFrame) throw Error('Откройте Schai GPT');
    // Public endpoint only. No API keys, cookies or custom provider URLs.
    const res = await fetch('https://openrouter.ai/api/v1/models', { redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw Error('Каталог недоступен');
    const { data } = await res.json();
    const ids = data.filter(m => m?.architecture?.output_modalities?.includes('text'))
      .map(m => m.id).filter(id => typeof id === 'string' && /^[a-zA-Z0-9._:/-]{1,160}$/.test(id));
    if (!ids.length) throw Error('Пустой каталог');
    return [...new Set(['openrouter/auto', ...ids])].slice(0, 3000);
  });
  ipcMain.handle('schai:system-external-provider-save', async (_event, form = {}) => {
    const dataPath = userData();
    const provider = await externalProvider.testAndSaveExternalProvider(dataPath, form);
    saveConfig(dataPath, { model: externalProvider.MODEL_ID });
    emitState();
    return provider;
  });
  ipcMain.handle('schai:system-external-provider-change', (_event, payload = {}) => {
    const dataPath = userData();
    const settings = externalProvider.changeExternalProvider(dataPath, payload);
    if (payload.action === 'select' && payload.activate === true) {
      saveConfig(dataPath, { model: externalProvider.MODEL_ID });
      emitState();
    } else if (!settings.active && loadConfig(dataPath).model === externalProvider.MODEL_ID) {
      saveConfig(dataPath, { model: 'schai-gpt' });
      emitState();
    }
    return settings;
  });
  ipcMain.handle('schai:system-config', async () => {
    const cfg = loadConfig(userData());
    const mem = agentMemory.loadMemory(userData());
    const tokens = loadTokens(userData());
    const hasKey = Boolean(tokens?.api_key);
    // «Schai Cursor» — только аккаунту с подключённым движком (у остальных его нет).
    const hasCursor = await cursorEngineAvailable(userData()).catch(() => false);
    // «Делегат» — только если на аккаунте schai.ru подключён бот-делегат корпоративного портала.
    const hasDelegat = await delegatAvailable(userData()).catch(() => false);
    const models = CHAT_MODELS.filter((m) => (!m.cursorOnly || hasCursor) && (!m.delegatOnly || hasDelegat));
    models.push(...await subscriptions.models(userData(),cfg.model));
    const external = externalProvider.getExternalProviderSettings(userData());
    if (external.active) models.push({
      ...externalProvider.externalModel,
      label: 'Свой API · ' + external.active.name,
      priceLabel: 'оплата у провайдера',
      description: external.active.model,
    });
    const hidden = (cfg.model === externalProvider.MODEL_ID && !external.active) || (cfg.model === 'schai-cursor' && !hasCursor) || (cfg.model === 'delegat' && !hasDelegat);
    return {
      model: hidden ? 'schai-gpt' : cfg.model || 'schai-gpt',
      delegat: hasDelegat,
      externalProvider: external.active,
      externalProviders: external.providers,
      models,
      workspace: cfg.workspace || '',
      profileName: cfg.profileName || mem.displayName || '',
      authEmail: tokens?.email || cfg.authEmail || '',
      memory: mem,
      mode: 'agent',
      localOnly: true,
      ideLayout: cfg.ideLayout || {},
      hasApiKey: hasKey,
      apiKey: hasKey ? '••••••••' : '',
      authed: Boolean(tokens?.access_token || tokens?.api_key),
      theme: cfg.chromeTheme === 'light' ? 'light' : 'dark',
      appVersion: app.getVersion(),
      approval: cfg.agentApproval === 'auto' ? 'auto' : 'manual',
      agentPlugins: pluginSettings(cfg),
    };
  });
  // Режим подтверждений агента: «Ручной» (каждое действие) или «Авто» (только опасные).
  ipcMain.handle('schai:system-set-agent-plugin', (_event, id, enabled) => {
    if (!Object.hasOwn(PLUGINS, id) || typeof enabled !== 'boolean') throw new Error('Неизвестная настройка плагина.');
    const agentPlugins = { ...pluginSettings(loadConfig(userData())), [id]: enabled };
    saveConfig(userData(), { agentPlugins });
    return agentPlugins;
  });
  ipcMain.handle('schai:system-set-approval', async (_event, mode) => {
    const value = String(mode || '') === 'auto' ? 'auto' : 'manual';
    saveConfig(userData(), { agentApproval: value });
    return value;
  });
  ipcMain.handle('schai:system-set-model', async (_event, model) => {
    const key = String(model || '').trim();
    if (key === 'schai-cursor' && !(await cursorEngineAvailable(userData()))) throw new Error('Schai Cursor недоступен');
    if (subscriptions.isSubscription(key)) {
      if (!(await subscriptions.models(userData())).some(m=>m.id===key)) throw Error('Модель отсутствует в списке клиента.');
      saveConfig(userData(), { model:key });
      emitState();
      return key;
    }
    if (key === externalProvider.MODEL_ID && externalProvider.loadExternalProvider(userData())) {
      saveConfig(userData(), { model: key });
      emitState();
      return key;
    }
    const known =
      CHAT_MODELS.some((item) => item.id === key) || key === 'banana' || key === 'nano-banana';
    if (!known) throw new Error('Неизвестная модель');
    const resolved = getModel(key);
    saveConfig(userData(), { model: resolved.id });
    emitState();
    return resolved.id;
  });
  ipcMain.handle('schai:system-set-api-key', async (_event, apiKey) => {
    const raw = String(apiKey || '').trim();
    if (!raw || raw === '••••••••') {
      throw new Error('Вставьте новый API-ключ');
    }
    const tokens = loadTokens(userData()) || {};
    saveTokens(userData(), { ...tokens, api_key: raw });
    emitState();
    return { ok: true, hasApiKey: true };
  });
  ipcMain.handle('schai:system-clear-api-key', async () => {
    const tokens = loadTokens(userData()) || {};
    delete tokens.api_key;
    if (tokens.access_token || tokens.refresh_token) {
      saveTokens(userData(), tokens);
    } else {
      clearCloudViews();
      clearTokens(userData());
    }
    saveConfig(userData(), { apiKey: '' });
    emitState();
    return { ok: true, hasApiKey: false };
  });
  ipcMain.handle('schai:system-open-browser', async (_event, payload = {}) => {
    const url = String(payload.url || '').trim();
    if (!url) throw new Error('Нужен URL');
    if (!/^(https?:|file:)/i.test(url)) throw new Error('Только http(s) или file://');
    if (url === DIRECTOR_PAGE && !payload.devtools) {
      const tabId = await openDirectorTab();
      return { ok: !!tabId, tabId, url };
    }
    const id = await createTab(url);
    const tab = tabs.get(id);
    if (payload.devtools && tab) openDevToolsForTab(tab);
    emitState();
    return { ok: true, tabId: id, url };
  });
  ipcMain.handle('schai:system-conversations', async (_e, payload) => {
    const projectId =
      payload?.projectId || projects.getActiveProject(userData())?.id || null;
    return conversations.listConversations(userData(), { projectId });
  });
  ipcMain.handle('schai:system-conversation-get', async (_e, id) => {
    if (id) return conversations.getConversation(userData(), id);
    const projectId = projects.getActiveProject(userData())?.id || null;
    return conversations.ensureActiveConversation(userData(), { projectId });
  });
  ipcMain.handle('schai:system-conversation-new', async () => {
    const projectId = projects.getActiveProject(userData())?.id || null;
    return conversations.createConversation(userData(), 'Новый чат', { projectId });
  });
  ipcMain.handle('schai:system-conversation-open', async (_e, id) =>
    conversations.setActiveConversation(userData(), id)
  );
  ipcMain.handle('schai:system-conversation-rename', async (_e, payload) =>
    conversations.renameConversation(userData(), payload?.id, payload?.title)
  );
  ipcMain.handle('schai:system-conversation-delete', async (_e, id) => {
    await deleteTeamBoard({ userDataPath: userData(), conversationId: id });
    return conversations.deleteConversation(userData(), id);
  });
  ipcMain.handle('schai:system-projects', async () => projects.listProjects(userData()));
  ipcMain.handle('schai:system-project-open', async (_e, id) => {
    const proj = projects.setActiveProject(userData(), id);
    emitState();
    return proj;
  });
  ipcMain.handle('schai:system-project-open-folder', async () => {
    const dir = await pickWorkspace(mainWindow);
    if (!dir) return projects.getActiveProject(userData());
    const proj = projects.addLocalProject(userData(), dir);
    emitState();
    return proj;
  });
  ipcMain.handle('schai:system-project-create-folder', async (_e, payload) => {
    let parentPath = payload?.parentPath || '';
    if (!parentPath) {
      parentPath = (await pickWorkspace(mainWindow)) || '';
    }
    const proj = projects.createLocalFolderProject(userData(), {
      name: payload?.name || 'schai-project',
      parentPath: parentPath || undefined,
    });
    emitState();
    return proj;
  });
  ipcMain.handle('schai:system-project-create-worktree', async (_e, { name } = {}) => {
    const dataPath = userData();
    const source = projects.getActiveProject(dataPath);
    if (source?.type !== 'local' || !source.path) throw new Error('Откройте локальный Git-проект.');
    const { createProjectWorktree } = require('./agent/git-worktree');
    const copy = await createProjectWorktree({ sourcePath: source.path, userDataPath: dataPath, name });
    const project = projects.addLocalProject(dataPath, copy.path, `${source.name} · ${name.trim()}`);
    emitState();
    return { project, branch: copy.branch };
  });
  ipcMain.handle('schai:system-project-add-ssh', async (_e, payload) => {
    const { listHostsPublic: listHosts } = require('./agent/ssh-store');
    const hosts = listHosts(userData());
    const hostId = payload?.hostId;
    const host = hosts.find(h => h.id === hostId);
    if (!host) throw new Error('Выберите сохранённый SSH-сервер');
    const proj = projects.addSshProject(userData(), {
      hostId,
      name: payload?.name || host?.name || host?.host || `SSH ${hostId}`,
      remotePath: payload?.remotePath || '.',
    });
    emitState();
    return proj;
  });
  ipcMain.handle('schai:system-project-rename', async (_e, payload) =>
    projects.renameProject(userData(), payload?.id, payload?.title || payload?.name)
  );
  ipcMain.handle('schai:system-project-remove', async (_e, id) => {
    const list = projects.removeProject(userData(), id);
    emitState();
    return list;
  });
  ipcMain.handle('schai:system-pick-workspace', async () => {
    const dir = await pickWorkspace(mainWindow);
    if (dir) {
      projects.addLocalProject(userData(), dir);
      emitState();
    }
    return loadConfig(userData()).workspace || '';
  });
  ipcMain.handle('schai:system-ssh-list', async () => listHostsPublic(userData()));
  ipcMain.handle('schai:system-ssh-upsert', async (_e, host) =>
    upsertHost(userData(), host || {})
  );
  ipcMain.handle('schai:system-ssh-test', async (_e, payload) => {
    const ideFs = require('./agent/ide-fs');
    const hostId = payload && typeof payload === 'object' ? payload.hostId : payload;
    return ideFs.sshTest(userData(), String(hostId || ''), { win: mainWindow, noPrompt: !!payload?.quiet });
  });
  ipcMain.handle('schai:system-ssh-remove', async (_e, id) => {
    removeHost(userData(), id);
    return listHostsPublic(userData());
  });
  ipcMain.handle('schai:system-memory-get', async () => agentMemory.loadMemory(userData()));
  ipcMain.handle('schai:system-memory-save', async (_e, patch) =>
    agentMemory.saveMemory(userData(), patch || {})
  );
  ipcMain.handle('schai:system-clipboard-read', async () => clipboard.readText());
  // Буфер обмена из панели «Пароли»: navigator.clipboard требует фокус окна, этот путь — нет.
  ipcMain.handle('schai:clipboard-write', async (_e, text) => { clipboard.writeText(String(text ?? '')); return true; });
  global.__schaiEmitTerm = (payload) => {
    for (const item of tabs.values()) {
      if (item.isSystemAgent && item.view?.webContents && !item.view.webContents.isDestroyed()) {
        item.view.webContents.send('schai:ide-term-event', payload);
      }
    }
  };
  bgJobs.onUpdate((job) => {
    for (const item of tabs.values()) {
      if (item.isSystemAgent && item.view?.webContents && !item.view.webContents.isDestroyed()) {
        item.view.webContents.send('schai:ide-bg-event', job);
      }
    }
  });
  registerIdeIpc({
    userData,
    syncSiteSession: () => trySyncSiteSession({quiet:true}),
    mainWindow: () => mainWindow,
    runBackgroundAgent: async (prompt, { onLog } = {}) => {
      onLog?.('Агент выполняет задачу…');
      const result = await runChatMessage(prompt, {
        profile: 'system',
        focusSidebar: false,
      });
      onLog?.('Агент завершил шаг');
      return { summary: result?.ok ? 'Фоновая задача завершена' : 'Ошибка фоновой задачи' };
    },
  });
  ipcMain.handle('schai:close-tab', async (_e, id) => {
    try {
      return closeTab(id);
    } catch (err) {
      return { ok: true, skipped: true, error: String(err?.message || err) };
    }
  });
  ipcMain.handle('schai:switch-tab', async (_e, id) => {
    releasePanelPageTabPinForUser(id);
    return switchTab(id);
  });
  ipcMain.handle('schai:toggle-tab-collapsed', async (_e, id) => toggleTabCollapsed(id));
  ipcMain.handle('schai:tab-context-menu', async (_e, id) => {
    const tab = tabs.get(id);
    if (!tab) return false;
    const menu = Menu.buildFromTemplate([
      {
        label: tab.collapsed ? 'Развернуть вкладку' : 'Свернуть вкладку',
        visible: !!tab.isHome,
        click: () => toggleTabCollapsed(tab.id),
      },
      { type: 'separator', visible: !!tab.isHome },
      {
        label: 'Закрыть вкладку',
        visible: !tab.isHome,
        enabled: !tab.isHome,
        click: () => closeTab(tab.id),
      },
      {
        label: 'Переименовать…',
        icon: BOOKMARK_MENU_ICONS.rename(),
        visible: !tab.isHome,
        click: () => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          const current =
            tab.customTitle ||
            (tab.isMessages
              ? 'Чаты'
              : tab.isNtp
                ? 'Schai GPT'
                : tab.isMask
                  ? `Маска · ${tab.title || 'Новая вкладка'}`
                  : tab.title || 'Вкладка');
          mainWindow.webContents.send('schai:text-prompt', {
            kind: 'tab-rename',
            title: 'Переименовать вкладку',
            message: 'Новое название вкладки',
            value: String(current).replace(/^Маска · |^Инкогнито · /, ''),
            tabId: tab.id,
          });
        },
      },
    ]);
    popupChromeMenu(menu, { window: mainWindow });
    return true;
  });
  ipcMain.handle('schai:rename-tab', async (_e, payload = {}) => {
    const id = String(payload.id || '');
    const title = String(payload.title || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    const tab = tabs.get(id);
    if (!tab || tab.isHome || !title) return { ok: false };
    tab.customTitle = title;
    tab.title = title;
    emitState();
    return { ok: true, title };
  });
  ipcMain.handle('schai:reorder-tabs', async (_e, { fromId, toId, place } = {}) =>
    reorderTabs(fromId, toId, place === 'after' ? 'after' : 'before')
  );
  ipcMain.handle('schai:extension-open', async (_e, payload = {}) =>
    openExtensionPopup(payload.chromeId || payload.id, {
      x: payload.x,
      y: payload.y,
    })
  );

  ipcMain.handle('schai:window', async (_e, action) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    if (action === 'min') mainWindow.minimize();
    else if (action === 'max') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else if (action === 'close') mainWindow.close();
    emitState();
    return { ok: true, maximized: mainWindow.isMaximized() };
  });

  ipcMain.handle('schai:zoom', async (_e, action) => {
    let z = activeZoomFactor();
    if (action === 'in') z = setActiveZoom(z + 0.1);
    else if (action === 'out') z = setActiveZoom(z - 0.1);
    else if (action === 'reset') z = setActiveZoom(1);
    else if (typeof action === 'number') z = setActiveZoom(action);
    return { zoomFactor: z, percent: Math.round(z * 100) };
  });

  ipcMain.handle('schai:nav', async (_e, action) => {
    const tab = activeTab();
    if (!tab || tab.isNtp || tab.isSystemAgent) return;
    const wc = liveWebContents(tab);
    if (!wc) return;
    try {
      const history = wc.navigationHistory;
      if (action === 'back' && history?.canGoBack?.()) history.goBack();
      if (action === 'forward' && history?.canGoForward?.()) history.goForward();
      if (action === 'reload') wc.reload();
    } catch (_) {
      /* webContents mid-destroy */
    }
    emitState();
  });

  ipcMain.handle('schai:navigate', async (_e, raw) => {
    const tab = activeTab();
    if (!tab) return;
    let url = String(raw || '').trim();
    if (!url) return;
    if (url === 'schai://newtab') {
      if (!tab.isNtp) replaceTabView(tab, { ntp: true });
      else {
        tab.isNtp = true;
        tab.title = 'Schai GPT';
        tab.url = 'schai://newtab';
        tab.view.webContents.loadFile(path.join(__dirname, '../renderer/newtab.html'));
      }
      layout();
      emitState();
      return;
    }
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
      if (url.includes('.') && !url.includes(' ')) {
        url = 'https://' + url;
      } else {
        const cfg = loadConfig(userData());
        const engine = cfg.searchEngine || 'yandex';
        const searchUrl = resolveSearchUrl(url, engine);
        if (searchUrl) {
          // External engine — only address bar search; homepage/NTP stay Schai
          url = searchUrl;
        } else {
          if (tab.isSystemAgent) await openAgentNewTab();
          await askInAgentPanel(url);
          return;
        }
      }
    }
    await loadUrlInTab(tab, url);
    emitState();
  });

  ipcMain.handle('schai:open-profile', async () => {
    const cfg = loadConfig(userData());
    const tokens = loadTokens(userData());
    const url = tokens?.access_token
      ? cfg.profileUrl || PROFILE_URL
      : LOGIN_URL;
    return createTab(url);
  });

  ipcMain.handle('schai:toggle-agent', async () => {
    if (extensionPanelVisible) {
      hideExtensionAgentSlot();
      agentOpen = !activeTab()?.isSystemAgent;
    } else {
      agentOpen = !agentOpen;
    }
    if (agentOpen) ensureAgentPanelView();
    layout();
    emitState();
    return agentOpen;
  });

  ipcMain.handle('schai:set-agent-open', async (_e, open) => {
    if (open) {
      if (!agentOpen) {
        pinnedPanelPageTabId = null;
        pinnedPanelPageTabAt = 0;
      }
      hideExtensionAgentSlot();
      agentOpen = true;
      ensureAgentPanelView();
    } else {
      hideExtensionAgentSlot();
      agentOpen = false;
      pinnedPanelPageTabId = null;
      pinnedPanelPageTabAt = 0;
    }
    layout();
    emitState();
    return agentOpen;
  });

  async function runAgentPageOp(op, label, { readOnly = false } = {}) {
    const t0 = Date.now();
    try {
      if (!readOnly && !agentPageControlEnabled()) {
        throw new Error('Управление страницей выключено пользователем. Разрешение можно изменить в настройках браузера в разделе «Безопасность».');
      }
      if (readOnly && !agentPageReadEnabled()) {
        throw new Error('Нет открытой вкладки сайта для чтения.');
      }
      pinCurrentPanelPageTab(true);
      const wc = pageControlWebContents();
      if (!wc) throw new Error('Нет открытой вкладки сайта');
      const url = String(wc.getURL?.() || '');
      const result = await op(wc);
      if (!readOnly) noteAgentPageAction(label, url);
      pageAgentLog('op', {
        label,
        url: url.slice(0, 160),
        ms: Date.now() - t0,
        ok: true,
        textLen: typeof result?.text === 'string' ? result.text.length : undefined,
        elements: Array.isArray(result?.elements) ? result.elements.length : undefined,
        results: Array.isArray(result?.results) ? result.results.slice(0, 20) : undefined,
      });
      return result;
    } catch (err) {
      pageAgentLog('op', { label, ms: Date.now() - t0, ok: false, error: String(err?.message || err).slice(0, 300) });
      throw err;
    }
  }

  ipcMain.handle('schai:page-read', async (_e, opts) =>
    runAgentPageOp(
      (wc) => pageControl.readPage(wc),
      opts && opts.reason === 'after-action' ? 'снимок после действия' : 'чтение страницы',
      { readOnly: true }
    )
  );
  ipcMain.handle('schai:page-chat-context', async (event, question) => {
    if (!isMainFrameIpc(event) || !shouldShowAgentPanelView() || typeof question !== 'string' || !question.trim()) return null;
    return pageContextForQuestion(question.slice(0, 4000));
  });
  // page_open: по просьбе пользователя открыть сайт в новой вкладке рядом с панелью
  // (из новой вкладки сайта нет — иначе агенту нечем начать), дождаться загрузки и
  // вернуть страницу как page_read. Вкладка закрепляется за агентом.
  ipcMain.handle('schai:page-open', async (_e, payload) => {
    let url = String(payload?.url || payload || '').trim();
    if (!url) throw new Error('Не указан адрес сайта');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url.replace(/^\/+/, '')}`;
    if (!/^https?:\/\//i.test(url)) throw new Error('Открывать можно только адреса http(s)');
    // Аудит 18.10.2026: панель (сайт) не открывает localhost и адреса домашней сети — роутер,
    // NAS, локальные dev-серверы. Пользователь по-прежнему открывает их сам.
    {
      let host = '';
      try {
        host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
      } catch (_) {
        host = '';
      }
      const privateHost =
        !host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host.endsWith('.lan') ||
        /^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
        /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
        host === '::1' ||
        /^f[cd][0-9a-f]{2}:/.test(host) ||
        /^fe80:/.test(host) ||
        /^\d+$/.test(host);
      if (privateHost) throw new Error('Агент не открывает локальные и внутренние адреса (localhost, домашняя сеть). Откройте такой адрес сами.');
    }
    if (!agentPageControlEnabled()) {
      throw new Error('Управление страницей выключено пользователем. Разрешение можно изменить в настройках браузера в разделе «Безопасность».');
    }
    const t0 = Date.now();
    const id = await createTab(url, { activate: true });
    const tab = tabs.get(id);
    const wc = liveWebContents(tab);
    if (!tab || !wc) throw new Error('Вкладка не открылась');
    pinnedPanelPageTabId = tab.id;
    pinnedPanelPageTabAt = Date.now();
    lastAgentPageTabId = tab.id;
    // Ждём конца загрузки главного кадра (до 20 с), затем даём странице дорисоваться.
    for (let i = 0; i < 100; i += 1) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        if (wc.isDestroyed()) break;
        const cur = String(wc.getURL?.() || '');
        if (/^https?:/i.test(cur) && !wc.isLoadingMainFrame?.() && !wc.isLoading?.()) break;
      } catch (_) {
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 900));
    pageAgentLog('op', { label: `открыл сайт ${url.slice(0, 120)}`, url: String(wc.getURL?.() || '').slice(0, 160), ms: Date.now() - t0, ok: true });
    noteAgentPageAction(`открыл сайт ${url.slice(0, 80)}`, url);
    return runAgentPageOp((w) => pageControl.readPage(w), 'снимок после действия', { readOnly: true });
  });
  ipcMain.handle('schai:page-click', async (_e, payload) => {
    const ref = String(payload?.ref || payload || '');
    return runAgentPageOp((wc) => pageControl.clickRef(wc, ref), `клик ${ref}`);
  });
  ipcMain.handle('schai:page-type', async (_e, payload) => {
    const ref = String(payload?.ref || '');
    const text = payload?.text;
    const submit = payload?.submit === true;
    return runAgentPageOp(
      (wc) => pageControl.typeRef(wc, ref, text, { submit }),
      `ввод в ${ref}`
    );
  });
  ipcMain.handle('schai:page-fill', async (_e, payload) => {
    const fields = Array.isArray(payload?.fields) ? payload.fields : Array.isArray(payload) ? payload : [];
    return runAgentPageOp((wc) => pageControl.fillRefs(wc, fields), `заполнение формы (${fields.length})`);
  });
  ipcMain.handle('schai:page-wait', async (_e, payload) => {
    const opts = payload && typeof payload === 'object' ? payload : {};
    const hint = opts.ref ? `ожидание ${opts.ref}` : opts.text ? 'ожидание текста' : 'ожидание';
    return runAgentPageOp((wc) => pageControl.waitFor(wc, opts), hint);
  });
  ipcMain.handle('schai:page-url', async () =>
    runAgentPageOp((wc) => pageControl.currentUrl(wc), 'адрес вкладки')
  );
  ipcMain.handle('schai:page-status', async () => {
    const wc = pinCurrentPanelPageTab();
    const url = String(wc?.getURL?.() || '');
    const readable = agentPageReadEnabled();
    const status = {
      enabled: agentPageControlEnabled() || readable,
      pageControl: agentPageControlEnabled(),
      readable,
      url,
      title: String(wc?.getTitle?.() || ''),
    };
    pageAgentLog('status', { enabled: status.enabled, readable, url: url.slice(0, 160) });
    return status;
  });
  ipcMain.handle('schai:page-drive', async (_e, payload) => {
    const text = String(payload?.text || payload || '');
    if (!pageDrive.shouldDriveNow(text)) {
      return {
        ok: false,
        skipped: pageDrive.parsePageDriveIntent(text).kind ? 'deduped' : 'empty',
      };
    }
    return runPageDriveFromText(text);
  });

  ipcMain.handle('schai:set-agent-page-control', async (event, enabled) => {
    const on = !!enabled;
    // Аудит 18.10.2026: панель (страница schai.ru) могла сама включить себе управление вкладками —
    // при XSS на сайте это чтение и клики во вкладках почты/соцсетей. Выключить панель может,
    // включить — только пользователь: переключатель в окне браузера или системный диалог.
    const fromShell = !!(mainWindow && !mainWindow.isDestroyed() && event?.sender === mainWindow.webContents);
    if (on && !fromShell) {
      const answer = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
        type: 'question',
        buttons: ['Разрешить', 'Не разрешать'],
        defaultId: 1,
        cancelId: 1,
        title: 'Агент просит управлять вкладками',
        message: 'Разрешить агенту читать открытые сайты и нажимать на них?',
        detail: 'Агент сможет видеть содержимое открытой вкладки, нажимать кнопки и вводить текст. Банки и платёжные страницы закрыты всегда. Выключить можно в любой момент.',
      });
      if (answer.response !== 0) return { ok: false, agentPageControl: agentPageControlEnabled(), error: 'Пользователь не разрешил' };
    }
    const next = saveConfig(userData(), {
      agentPageControl: on,
      agentPageControlUserSet: true,
    });
    httpsFirstCfgCache = next;
    httpsFirstCfgAt = Date.now();
    if (!on) {
      pinnedPanelPageTabId = null;
      pinnedPanelPageTabAt = 0;
      try {
        await stopPageAgentWork(listAllTabWebContents());
      } catch (_) {
        /* best-effort */
      }
    }
    emitState();
    showChromeToast(
      on ? 'Агент может управлять открытой страницей' : 'Управление страницей выключено',
      2800
    );
    return { ok: true, agentPageControl: on };
  });
  ipcMain.handle('schai:set-agent-width', async (_e, width) => {
    const n = Math.round(Number(width) || AGENT_WIDTH_DEFAULT);
    agentWidth = Math.max(280, Math.min(720, n));
    try {
      saveConfig(userData(), { agentWidth });
    } catch (_) {
      /* ignore */
    }
    layout();
    emitState();
    return agentWidth;
  });
  ipcMain.handle('schai:set-panel-width', async (_e, width) => {
    const n = Math.round(Number(width) || PANEL_WIDTH_DEFAULT);
    panelWidth = Math.max(280, Math.min(640, n));
    try {
      saveConfig(userData(), { panelWidth });
    } catch (_) {
      /* ignore */
    }
    layout();
    emitState();
    return panelWidth;
  });

  ipcMain.handle('schai:ntp-ask', async (_e, text) => askInAgentPanel(text));
  ipcMain.handle('schai:ntp-open', async (e, url) =>
    openUrlInEmptyTabOrNew(url, senderTab(e) || activeTab())
  );
  ipcMain.handle('schai:ntp-system', async (_e, text) => openSystemAgentTab(text));
  ipcMain.handle('schai:ntp-theme', async () => {
    const theme = loadConfig(userData()).chromeTheme === 'light' ? 'light' : 'dark';
    return theme;
  });

  ipcMain.handle('schai:get-config', async () => {
    const cfg = loadConfig(userData());
    const tokens = loadTokens(userData());
    const hasKey = Boolean(cfg.apiKey || tokens?.api_key);
    return {
      ...cfg,
      apiKey: hasKey ? '••••••••' : '',
      hasApiKey: hasKey,
      authed: Boolean(tokens?.access_token || tokens?.api_key),
      authEmail: tokens?.email || cfg.authEmail || '',
      models: CHAT_MODELS.filter((m) => !m.cursorOnly && !m.delegatOnly), // «Schai Cursor» и «Делегат» — только в окне агента
    };
  });

  ipcMain.handle('schai:save-config', async (_e, patch) => {
    const ALLOWED = new Set([
      'stream',
      'showBookmarksBar',
      'attachPageVision',
      'webSearch',
      'skillId',
      'useSiteSkills',
      'useSiteOrchestrator',
      'devtoolsHeight',
      'searchEngine',
      'tabsLayout',
      'model',
      'authEmail',
      'profileName',
      'profileAvatar',
      'profileUrl',
      'passwordsHttpsOnly',
      'safeBrowsing',
      'safeBrowsingBlock',
      'adblock',
      'adblockExceptions',
      'agentPageControl',
      'httpsFirst',
      'httpsFirstExceptions',
      'chromeTheme',
      'autoUpdate',
      'workspace',
      'mask',
      'importOnboardingSeen',
    ]);
    const clean = {};
    for (const [key, value] of Object.entries(patch || {})) {
      if (ALLOWED.has(key)) clean[key] = value;
    }
    if (clean.mask && typeof clean.mask === 'object') {
      const current = normalizeMaskConfig(loadConfig(userData()).mask);
      clean.mask = normalizeMaskConfig({
        ...current,
        ...clean.mask,
        fingerprint: {
          ...current.fingerprint,
          ...(clean.mask.fingerprint && typeof clean.mask.fingerprint === 'object'
            ? clean.mask.fingerprint
            : {}),
        },
        proxy: {
          ...current.proxy,
          ...(clean.mask.proxy && typeof clean.mask.proxy === 'object' ? clean.mask.proxy : {}),
        },
      });
    }
    if (Object.prototype.hasOwnProperty.call(clean, 'adblock')) {
      clean.adblock = false;
      clean.adblockUserSet = true;
      clean.adblockDefaultsRev = 2;
    }
    if (Object.prototype.hasOwnProperty.call(clean, 'agentPageControl')) {
      clean.agentPageControl = !!clean.agentPageControl;
      clean.agentPageControlUserSet = true;
    }
    // Secrets / update feed / API URL are never writable from the renderer.
    const next = saveConfig(userData(), clean);
    httpsFirstCfgCache = next;
    httpsFirstCfgAt = Date.now();
    if (Object.prototype.hasOwnProperty.call(clean, 'adblock')) {
      adblockCtl?.setEnabled(false);
    }
    if (Object.prototype.hasOwnProperty.call(clean, 'chromeTheme')) {
      const theme = next.chromeTheme === 'light' ? 'light' : 'dark';
      for (const item of tabs.values()) {
        if ((item.isNtp || item.isSystemAgent) && item.view?.webContents && !item.view.webContents.isDestroyed()) {
          try {
            item.view.webContents.send('schai:chrome-theme', theme);
          } catch (_) {
            /* ignore */
          }
        }
      }
    }
    const tokens = loadTokens(userData());
    const hasKey = Boolean(tokens?.api_key);
    emitState();
    return {
      ...next,
      apiKey: hasKey ? '••••••••' : '',
      hasApiKey: hasKey,
      models: CHAT_MODELS.filter((m) => !m.cursorOnly && !m.delegatOnly), // «Schai Cursor» и «Делегат» — только в окне агента
    };
  });

  ipcMain.handle('schai:pick-workspace', async () => {
    const dir = await pickWorkspace(mainWindow);
    if (!dir) return loadConfig(userData()).workspace;
    saveConfig(userData(), { workspace: dir });
    const ignoreFile = path.join(dir, '.schaiignore');
    if (!fs.existsSync(ignoreFile)) {
      fs.writeFileSync(
        ignoreFile,
        '# Schai ignore\nnode_modules\n.git\n.env\n.env.*\n*.exe\n',
        'utf8'
      );
    }
    emitState();
    return dir;
  });

  ipcMain.handle('schai:login', async (_e, { email, password }) => {
    const tokens = await loginWithSitePassword(userData(), email, password);
    lastAuthProfileRefreshAt = 0;
    saveConfig(userData(), {
      authEmail: tokens.email || email,
      profileName: tokens.email || email,
    });
    try {
      await getUsageSnapshot(userData());
    } catch {
      /* avatar may arrive later from session sync */
    }
    notificationPermissions?.refreshAuthDefaults?.();
    startDesktopNotificationPoll({
      userDataPath: userData(),
      getAccessToken: () => loadTokens(userData())?.access_token || '',
      onNotification: (payload) => ingestPageNotification(payload, payload.url || ''),
    });
    emitState();
    createTab(HOME_APP_URL);
    return { ok: true, email: tokens.email || email };
  });

  ipcMain.handle('schai:logout', async () => {
    stopDesktopNotificationPoll();
    clearCloudViews();
    logoutDesktop(userData());
    clearTokens(userData());
    lastAuthProfileRefreshAt = 0;
    saveConfig(userData(), {
      profileAvatar: '',
      profileName: '',
      profileUserId: '',
      profileUrl: PROFILE_URL,
      apiKey: '',
    });
    emitState();
    return { ok: true };
  });

  ipcMain.handle('schai:sync-auth', async () => {
    lastAuthProfileRefreshAt = 0;
    const result = await trySyncSiteSession({ quiet: false });
    const usage = await getUsageSnapshot(userData()).catch(() => null);
    return { ...result, usage };
  });

  ipcMain.handle('schai:usage', async () => {
    await trySyncSiteSession({ quiet: true });
    await ensureFreshTokens(userData());
    return getUsageSnapshot(userData());
  });

  ipcMain.handle('schai:models', async () => CHAT_MODELS);

  ipcMain.handle('schai:ssh-list', async () => listHostsPublic(userData()));
  ipcMain.handle('schai:ssh-upsert', async (_e, host) => upsertHost(userData(), host || {}));
  ipcMain.handle('schai:ssh-remove', async (_e, id) => {
    removeHost(userData(), id);
    return listHostsPublic(userData());
  });
  ipcMain.handle('schai:audit-tail', async () => readAuditTail(userData(), 80));

  // Browser data APIs
  ipcMain.handle('schai:bookmarks-list', async () => browserData.listBookmarks(userData()));
  ipcMain.handle('schai:bookmarks-add', async (_e, payload) => {
    let title = payload?.title;
    let url = payload?.url;
    if (!url) {
      const t = activeTab();
      if (!t || t.isNtp || !t.url || String(t.url).startsWith('schai://')) {
        return browserData.listBookmarks(userData());
      }
      title = title || t.title;
      url = t.url;
    }
    const items = browserData.addBookmark(userData(), {
      title: title || url,
      url: String(url).trim(),
    });
    broadcastBookmarks();
    emitState();
    return items;
  });
  ipcMain.handle('schai:bookmarks-remove', async (_e, id) => {
    const items = browserData.removeBookmark(userData(), id);
    broadcastBookmarks();
    emitState();
    return items;
  });
  ipcMain.handle('schai:bookmarks-rename', async (_e, payload) => {
    const items = browserData.renameBookmark(userData(), payload?.id, payload?.title);
    broadcastBookmarks();
    emitState();
    return items;
  });
  ipcMain.handle('schai:bookmarks-reorder', async (_e, payload) => {
    const items = browserData.reorderBookmarks(userData(), payload?.fromId, payload?.toId);
    broadcastBookmarks();
    emitState();
    return items;
  });
  ipcMain.handle('schai:bookmark-context-menu', async (_e, bookmark = {}) => {
    const url = String(bookmark.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return false;
    const id = String(bookmark.id || '');
    const menu = Menu.buildFromTemplate([
      {
        label: 'Открыть в новой вкладке',
        icon: BOOKMARK_MENU_ICONS.tab(),
        click: () => void createTab(url),
      },
      {
        label: 'Открыть в инкогнито',
        icon: BOOKMARK_MENU_ICONS.incognito(),
        click: () => void createTab(url, { isIncognito: true }),
      },
      {
        label: 'Открыть в Маске',
        icon: BOOKMARK_MENU_ICONS.mask(),
        click: () => void openMaskTab(url),
      },
      { type: 'separator' },
      {
        label: 'Переименовать…',
        icon: BOOKMARK_MENU_ICONS.rename(),
        enabled: !!id,
        click: () => {
          // Shell has no window.prompt() — use HTML modal via IPC.
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('schai:text-prompt', {
              kind: 'bookmark-rename',
              title: 'Переименовать закладку',
              message: 'Новое название',
              value: bookmark.title || url || '',
              bookmarkId: id,
            });
          }
        },
      },
      {
        label: 'Удалить закладку',
        icon: BOOKMARK_MENU_ICONS.remove(),
        enabled: !!id,
        click: () => {
          browserData.removeBookmark(userData(), id);
          broadcastBookmarks();
          emitState();
        },
      },
    ]);
    popupChromeMenu(menu, { window: mainWindow });
    return true;
  });
  ipcMain.handle('schai:set-bookmarks-bar', async (_e, show) => {
    saveConfig(userData(), { showBookmarksBar: !!show });
    layout();
    emitState();
    return !!show;
  });
  ipcMain.handle('schai:set-chrome-height', async (_e, height) => {
    const h = Math.round(Number(height) || 0);
    if (h !== measuredChromeHeight && h >= CHROME_HEIGHT_MIN && h <= CHROME_HEIGHT_MAX) {
      measuredChromeHeight = h;
      layout();
    }
    return measuredChromeHeight;
  });
  ipcMain.handle('schai:set-devtools-height', async (_e, height) => {
    devtoolsHeight = clampDevToolsHeight(height);
    saveConfig(userData(), { devtoolsHeight });
    layout();
    emitState();
    return { height: devtoolsHeight, layout: devtoolsLayout };
  });
  ipcMain.handle('schai:find-in-page', async (_e, options) => findInActivePage(options || {}));
  ipcMain.handle('schai:stop-find-in-page', async () => stopFindInActivePage());
  ipcMain.handle('schai:set-find-bar-open', async (_e, open) => {
    findBarOpen = !!open;
    if (!findBarOpen) stopFindInActivePage();
    layout();
    if (findBarOpen) focusFindChrome();
    return findBarOpen;
  });
  ipcMain.handle('schai:open-bookmarks-modal', async () => {
    sendChrome('schai:open-bookmarks-modal');
    return true;
  });
  ipcMain.handle('schai:set-ui-overlay', async (_e, mode) => {
    const next = mode === 'panel' || mode === 'prompt' ? mode : null;
    if (uiOverlay === next) return uiOverlay;
    uiOverlay = next;
    if (next === 'prompt') {
      closeBrowserMenu();
      hideSuggestOverlay();
      hideAutofillOverlay();
    }
    layout();
    if (next === 'prompt') mainWindow?.webContents.focus();
    emitState();
    return uiOverlay;
  });
  ipcMain.handle('schai:suggest-overlay-show', async (_e, payload) => showSuggestOverlay(payload));
  ipcMain.handle('schai:suggest-overlay-hide', async () => {
    hideSuggestOverlay();
    return false;
  });
  ipcMain.handle('schai:suggest-overlay-highlight', async (_e, index) => {
    if (!suggestOpen || !suggestWin || suggestWin.isDestroyed()) return false;
    const wc = suggestWin.webContents;
    if (!wc || wc.isDestroyed()) return false;
    wc.send('schai:suggest-highlight', { index: Number(index) });
    return true;
  });
  ipcMain.handle('schai:suggest-overlay-height', async (event, height) => {
    if (!isSuggestSender(event) || !suggestOpen || !suggestBounds || !suggestWin) return 0;
    const [winW, winH] = mainWindow ? mainWindow.getContentSize() : [0, 0];
    let h = Math.max(40, Math.min(480, Math.round(Number(height) || 0)));
    if (suggestBounds.y + h > winH) h = Math.max(40, winH - suggestBounds.y);
    suggestBounds = {
      ...suggestBounds,
      width: Math.min(suggestBounds.width, winW || suggestBounds.width),
      height: h,
    };
    raiseSuggestOverlay();
    return h;
  });
  ipcMain.handle('schai:suggest-keep-alive', async () => {
    if (Date.now() - suggestPointerAt < 800) return true;
    return !!(suggestOpen && isCursorOverSuggest());
  });
  ipcMain.handle('schai:suggest-pointer', async (event) => {
    if (!isSuggestSender(event)) return false;
    suggestPointerAt = Date.now();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('schai:suggest-pointer');
    }
    return true;
  });
  ipcMain.handle('schai:suggest-pick', async (event, target) => {
    if (!isSuggestSender(event)) return false;
    return applySuggestPick(target);
  });
  ipcMain.handle('schai:suggest-close', async (event) => {
    if (!isSuggestSender(event)) return false;
    hideSuggestOverlay();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('schai:suggest-closed');
    }
    return true;
  });
  ipcMain.handle('schai:import-detect', async () => browserImport.detectSources());
  ipcMain.handle('schai:import-onboarding-seen', async () => {
    saveConfig(userData(), { importOnboardingSeen: true });
    return { ok: true };
  });
  ipcMain.handle('schai:import-from-browser', async (_e, payload) => {
    const result = browserImport.importFromProfile(userData(), {
      profileId: String(payload?.profileId || ''),
      bookmarks: payload?.bookmarks !== false,
      history: !!payload?.history,
      passwords: !!payload?.passwords,
    });
    if (result?.ok) {
      broadcastBookmarks();
      emitState();
      if (mainWindow) {
        mainWindow.webContents.send('schai:browser-data-changed', 'import');
      }
    }
    return result;
  });
  ipcMain.handle('schai:import-passwords-csv', async () => {
    const win = mainWindow;
    const picked = await dialog.showOpenDialog(win || undefined, {
      title: 'Импорт паролей (CSV из Chrome)',
      filters: [
        { name: 'CSV', extensions: ['csv'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    if (picked.canceled || !picked.filePaths?.[0]) {
      return { ok: false, cancelled: true };
    }
    const result = browserImport.importPasswordsCsv(userData(), picked.filePaths[0]);
    if (result?.ok && mainWindow) {
      mainWindow.webContents.send('schai:browser-data-changed', 'passwords');
    }
    return result;
  });

  ipcMain.handle('schai:history-list', async () => browserData.listHistory(userData()));
  ipcMain.handle('schai:history-clear', async () => {
    browserData.clearHistory(userData());
    return [];
  });
  ipcMain.handle('schai:passwords-list', async () => passwordVault.listPasswordsPublic(userData()));
  ipcMain.handle('schai:passwords-search', async (_e, query) =>
    passwordVault.searchPasswords(userData(), query)
  );
  ipcMain.handle('schai:passwords-upsert', async (_e, row) => {
    if (!passwordVault.isUnlocked(userData())) throw new Error('Хранилище паролей заблокировано');
    const origin = passwordOrigin(row?.origin || '');
    if (!origin || origin !== row?.origin) {
      throw new Error('Пароли можно сохранять только для точного HTTPS origin');
    }
    const username = String(row?.username || '').trim().slice(0, 320);
    const password = String(row?.password || '').slice(0, 512);
    if (!username || !password) throw new Error('Нужны логин и пароль');
    return passwordVault.upsertPassword(userData(), { origin, username, password });
  });
  ipcMain.handle('schai:passwords-remove', async (_e, id) => {
    if (!passwordVault.isUnlocked(userData())) throw new Error('Хранилище паролей заблокировано');
    return passwordVault.removePassword(userData(), id);
  });

  ipcMain.handle('schai:vault-status', async () => passwordVault.status(userData()));
  ipcMain.handle('schai:vault-unlock', async (_e, password) => {
    const res = passwordVault.unlock(userData(), password);
    emitVaultStatus();
    if (res.ok && pendingPasswordOffer) refreshPendingPasswordOffer();
    if (res.ok) {
      // Page may have probed while locked — ask it to offer fill again.
      if (activeTab()) activeTab().autofillDismissedOrigin = '';
      requestTabAutofill(activeTab());
      void maybeOfferAutofillIfLoginForm(activeTab());
    }
    return res;
  });
  ipcMain.handle('schai:vault-lock', async () => {
    const res = passwordVault.lock(userData());
    clearPasswordOffer();
    clearAutofillOffer();
    emitVaultStatus();
    return res;
  });
  ipcMain.handle('schai:vault-set-master', async (_e, { password, lockMinutes } = {}) => {
    const res = passwordVault.setMasterPassword(userData(), password, { lockMinutes });
    emitVaultStatus();
    return res;
  });
  ipcMain.handle(
    'schai:vault-change-master',
    async (_e, { currentPassword, newPassword, lockMinutes } = {}) => {
      const res = passwordVault.changeMasterPassword(
        userData(),
        currentPassword,
        newPassword,
        { lockMinutes }
      );
      emitVaultStatus();
      return res;
    }
  );
  ipcMain.handle('schai:vault-remove-master', async (_e, password) => {
    const res = passwordVault.removeMasterPassword(userData(), password);
    emitVaultStatus();
    return res;
  });
  ipcMain.handle('schai:vault-set-lock-minutes', async (_e, minutes) => {
    const res = passwordVault.setLockMinutes(userData(), minutes);
    emitVaultStatus();
    return res;
  });

  // Auto password manager: page preload → main (origin from webContents URL only)
  function ingestPasswordOffer(event, payload) {
    const tab = senderTab(event);
    const url = tab?.view?.webContents?.getURL?.() || tab?.url || '';
    const origin = passwordOrigin(url);
    const username = String(payload?.username || '').trim().slice(0, 320);
    const password = String(payload?.password || '').slice(0, 512);
    const neverSave = !!(origin && browserData.isNeverSave(userData(), origin));
    const unlocked = passwordVault.isUnlocked(userData());
    const offerKey = origin ? `${origin}\0${username}\0${password}` : '';
    const epoch = tab?.passwordOfferEpoch || 0;
    const duplicate = !!(tab && offerKey && tab.passwordOfferKey === offerKey && tab.passwordOfferSeenEpoch === epoch);
    const classified = origin && password && unlocked
      ? passwordVault.classifyOffer(userData(), {
          origin,
          username: username || 'аккаунт',
          password,
        })
      : null;
    const skipped = explainPasswordOfferSkip({
      isInternal: !tab || tab.isNtp || tab.isSystemAgent,
      incognito: !!tab?.isIncognito,
      url,
      origin,
      username,
      password,
      neverSave,
      unlocked,
      duplicate,
      classified,
    });
    if (skipped && skipped !== 'dup' && skipped !== 'locked') {
      console.log('[schai-pw] skip', skipped, origin || url || '');
      if (skipped === 'insecure' && String(url).startsWith('http:')) {
        pushChatEvent({
          type: 'status',
          content: 'Пароль не сохранён: на HTTP (без HTTPS) автосохранение отключено.',
        });
      }
      return { ok: false, skipped };
    }
    if (!tab) return { ok: false, skipped: 'internal' };

    const offer = {
      id:
        pendingPasswordOffer && pendingPasswordOffer.tabId === tab.id && duplicate
          ? pendingPasswordOffer.id
          : `pw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      origin,
      username: username || 'аккаунт',
      password,
      mode: 'save',
      reason: '',
      replaceId: null,
      tabId: tab.id,
    };

    if (!unlocked) {
      if (mainWindow) mainWindow.webContents.send('schai:vault-locked', { reason: 'save' });
      pendingPasswordOffer = offer;
      tab.passwordOfferKey = offerKey;
      tab.passwordOfferSeenEpoch = epoch;
      console.log('[schai-pw] skip locked', origin);
      return { ok: false, skipped: 'locked' };
    }

    const classifiedOffer = applyPasswordOfferClassification(offer);
    if (classifiedOffer.skip) {
      console.log('[schai-pw] skip', classifiedOffer.reason || 'same', origin);
      return { ok: false, skipped: classifiedOffer.reason || 'same' };
    }

    tab.passwordOfferKey = offerKey;
    tab.passwordOfferSeenEpoch = epoch;
    emitPasswordOffer(offer);
    console.log('[schai-pw] offer', offer.mode, origin, offer.username);
    return { ok: true, mode: offer.mode, reason: offer.reason || '', resent: !!duplicate };
  }
  ipcMain.on('schai:pw-offer', (event, payload) => {
    ingestPasswordOffer(event, payload);
  });
  ipcMain.handle('schai:pw-offer', async (event, payload) => ingestPasswordOffer(event, payload));

  const ingestAutofillProbe = (event, payload = {}) => {
    const tab = senderTab(event);
    return offerAutofillFromVault(tab, {
      username: payload?.username,
    });
  };
  ipcMain.on('schai:pw-autofill', (event, payload) => {
    ingestAutofillProbe(event, payload);
  });
  ipcMain.handle('schai:pw-autofill', async (event, payload) => ingestAutofillProbe(event, payload));

  ipcMain.handle('schai:pw-autofill-decision', async (_e, { id, action, accountId } = {}) => {
    const offer = pendingAutofillOffer;
    if (!offer || offer.id !== id || offer.tabId !== activeTabId) return { ok: false };
    if (action === 'fill') {
      const ok = applyAutofillPick(accountId || offer.accounts?.[0]?.id || offer.id);
      return { ok, filled: ok };
    }
    markAutofillDismissed(offer);
    clearAutofillOffer(offer.id);
    return { ok: true, dismissed: true };
  });

  ipcMain.handle('schai:autofill-overlay-height', async (event, height) => {
    const wc = autofillWin?.webContents;
    if (!wc || event.sender !== wc || !autofillOpen || !autofillBounds) return 0;
    const [winW, winH] = mainWindow ? mainWindow.getContentSize() : [0, 0];
    let h = Math.max(40, Math.min(280, Math.round(Number(height) || 0)));
    if (autofillBounds.y + h > winH) h = Math.max(40, winH - autofillBounds.y);
    autofillBounds = {
      ...autofillBounds,
      width: Math.min(autofillBounds.width, winW || autofillBounds.width),
      height: h,
    };
    raiseAutofillOverlay();
    return h;
  });
  ipcMain.handle('schai:autofill-overlay-pick', async (event, payload = {}) => {
    const wc = autofillWin?.webContents;
    if (!wc || event.sender !== wc) return false;
    return applyAutofillPick(payload.id);
  });
  ipcMain.handle('schai:autofill-overlay-close', async (event) => {
    const wc = autofillWin?.webContents;
    if (!wc || event.sender !== wc) return false;
    if (pendingAutofillOffer) {
      markAutofillDismissed(pendingAutofillOffer);
      clearAutofillOffer(pendingAutofillOffer.id);
    } else hideAutofillOverlay();
    return true;
  });

  ipcMain.handle('schai:pw-save-decision', async (_e, { id, action } = {}) => {
    const offer = pendingPasswordOffer;
    if (!offer || (id && offer.id !== id)) return { ok: false };
    if (action === 'save' || action === 'update') {
      if (!passwordVault.isUnlocked(userData())) {
        if (mainWindow) mainWindow.webContents.send('schai:vault-locked', { reason: 'save' });
        return { ok: false, locked: true };
      }
      passwordVault.upsertPassword(userData(), {
        origin: offer.origin,
        username: offer.username,
        password: offer.password,
        replaceId: offer.replaceId || undefined,
      });
      const mode = offer.mode || 'save';
      clearPasswordOffer(offer.id);
      if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'passwords');
      return { ok: true, saved: true, mode };
    }
    if (action === 'never') {
      browserData.addNeverSave(userData(), offer.origin);
      clearPasswordOffer(offer.id);
      return { ok: true, never: true };
    }
    const tab = tabs.get(offer.tabId);
    if (tab) {
      tab.passwordOfferKey = '';
      tab.passwordOfferSeenEpoch = -1;
    }
    clearPasswordOffer(offer.id);
    return { ok: true, dismissed: true };
  });
  ipcMain.handle('schai:downloads-list', async () => browserData.listDownloads(userData()));
  ipcMain.handle('schai:downloads-shelf', async () => listDownloadShelf());
  ipcMain.handle('schai:download-shelf-collapse', (_e, collapsed) => {
    downloadShelfCollapsed = collapsed === true;
    emitDownloadShelf();
    return { ok: true };
  });
  ipcMain.handle('schai:download-shelf-action', async (_e, payload = {}) => {
    const id = String(payload.id || '');
    const action = String(payload.action || '');
    const row = liveDownloads.get(id);
    if (!row) return { ok: false };
    const item = row.item;
    try {
      if (action === 'pause' && item?.pause) item.pause();
      else if (action === 'resume' && item?.resume) item.resume();
      else if (action === 'cancel' && item?.cancel) item.cancel();
      else if (action === 'open' && row.finished && row.state === 'completed' && fs.existsSync(row.path)) {
        await shell.openPath(row.path);
      } else if (action === 'show' && row.finished && row.state === 'completed' && fs.existsSync(row.path)) {
        shell.showItemInFolder(row.path);
      } else if (action === 'show') {
        const folder = path.dirname(row.path);
        const stat = await fs.promises.stat(folder).catch(() => null);
        if (!stat?.isDirectory() || await shell.openPath(folder)) return { ok: false };
      } else if (action === 'dismiss' && row.finished) {
        liveDownloads.delete(id);
      } else if (action === 'keep') {
        pendingDangerousDownloads.delete(id);
        if (item?.isPaused?.() && item.resume) item.resume();
      } else if (action === 'reject') {
        pendingDangerousDownloads.delete(id);
        if (item?.cancel) item.cancel();
        row.dismissed = true;
        try {
          if (row.path && fs.existsSync(row.path)) fs.unlinkSync(row.path);
        } catch (_) {
          /* ignore */
        }
      }
    } catch (_) {
      /* ignore */
    }
    if (!row.finished) syncDownloadProgress(row);
    emitDownloadShelf();
    return { ok: true };
  });
  ipcMain.handle('schai:search-suggest', async (_e, query) => {
    if (activeTab()?.isIncognito) return { engine: 'yandex', queries: [] };
    if (searchSuggestAbort) {
      try {
        searchSuggestAbort.abort();
      } catch (_) {
        /* ignore */
      }
    }
    const ac = new AbortController();
    searchSuggestAbort = ac;
    const cfg = loadConfig(userData());
    const engineId = cfg.searchEngine === 'google' ? 'google' : 'yandex';
    try {
      return await fetchSearchSuggest(query, { engineId, signal: ac.signal });
    } catch (err) {
      return { engine: engineId, queries: [], aborted: !!err?.aborted };
    }
  });
  ipcMain.handle('schai:page-lang', async (event, payload = {}) => {
    const tab = senderTab(event);
    if (!tab || tab.isNtp || tab.isSystemAgent) return false;
    if (!isMainFrameIpc(event)) return false;
    const url = tab.view?.webContents?.getURL?.() || tab.url || '';
    const lang = String(payload.lang || '').trim();
    const source = String(payload.source || '');
    const loginLike = source === 'ui' || source === 'login' || source === 'shell';
    if (payload.hasLoginForm) offerAutofillFromVault(tab);
    if (passwordPromptBlocksTranslate(tab) || isTranslateDismissed(url) || isNeverTranslateHost(url) || loginLike) {
      if (tab.pageLang) {
        tab.pageLang = null;
        emitState();
        layout();
      }
      return true;
    }
    const foreign = !!payload.foreign && !!lang;
    if (!foreign) {
      // Empty cookie-wall / iframe noise must not hide a good English detect.
      // A later Russian / Streamlit UI sample must be allowed to clear it.
      if (tab.pageLang && !isRussian(lang) && source !== 'ui' && source !== 'login') return true;
      tab.pageLang = null;
    } else {
      tab.pageLang = {
        lang,
        name: payload.name || langName(lang),
        source,
      };
    }
    emitState();
    layout();
    return true;
  });
  ipcMain.handle('schai:page-translate-dismiss', async (event, payload = {}) => {
    const tab = senderTab(event) || activeTab();
    const url = String(
      payload?.url || tab?.view?.webContents?.getURL?.() || tab?.url || ''
    );
    const origin = rememberNeverTranslate(url);
    if (tab?.pageLang) tab.pageLang = null;
    emitState();
    layout();
    return { ok: true, origin };
  });
  ipcMain.handle('schai:page-ask-agent', async () => {
    const tab = activeTab();
    if (!tab || tab.isNtp || tab.isSystemAgent) return false;
    const url = String(tab.url || '');
    if (!/^https?:/i.test(url)) return false;
    const name = tab.pageLang?.name || '';
    const title = tab.title || url;
    await askInAgentPanel(
      `Страница${name ? ` на ${name}` : ''}: «${title}»\n${url}\nОбъясни содержание простыми словами по-русски.`
    );
    return true;
  });
  ipcMain.handle('schai:translate-selection', async (event, payload = {}) => {
    const tab = senderTab(event) || activeTab();
    const text = String(payload.text || '').trim();
    if (!tab || !text) return { ok: false };
    return translateAndShowSelection(tab, text);
  });
  // Аудит 18.10.2026: мост CWS был открыт ЛЮБОЙ странице — сайт мог молча поставить/удалить
  // расширение. Теперь: только при включённых расширениях и только со страницы самого Chrome Web Store.
  const cwsSenderAllowed = (event) => {
    if (!EXTENSIONS_ENABLED) return false;
    try {
      const url = String(event?.senderFrame?.url || '');
      return isChromeWebStoreUrl(url) && event?.senderFrame === event?.sender?.mainFrame;
    } catch (_) {
      return false;
    }
  };
  const cwsDenied = { ok: false, error: 'Расширения из Chrome Web Store отключены' };
  ipcMain.handle('schai:cws-install', async (event, payload = {}) =>
    cwsSenderAllowed(event) ? runCwsInstall(payload.url || payload.id || '') : cwsDenied
  );
  ipcMain.handle('schai:cws-status', async (event, payload = {}) =>
    cwsSenderAllowed(event) ? runCwsStatus(payload.url || payload.id || '') : cwsDenied
  );
  ipcMain.handle('schai:cws-open', async (event, payload = {}) =>
    cwsSenderAllowed(event) ? runCwsOpen(payload.url || payload.id || '') : cwsDenied
  );
  ipcMain.handle('schai:cws-remove', async (event, payload = {}) =>
    cwsSenderAllowed(event) ? runCwsRemove(payload.url || payload.id || '') : cwsDenied
  );
  ipcMain.handle('schai:blank-page-decision', async (_e, payload = {}) => {
    const yes = payload.yes === true;
    const host = String(payload.host || hostOfUrl(activeTab()?.url || '')).toLowerCase();
    if (!yes || !host) return { ok: true, reloaded: false };
    const cfg = loadConfig(userData());
    const list = Array.isArray(cfg.adblockExceptions) ? [...cfg.adblockExceptions] : [];
    if (!list.includes(host)) list.push(host);
    saveConfig(userData(), { adblockExceptions: list });
    const tab = activeTab();
    const wc = liveWebContents(tab);
    if (wc) {
      try {
        wc.reload();
      } catch (_) {
        /* ignore */
      }
    }
    emitState();
    return { ok: true, reloaded: true, host };
  });
  ipcMain.handle('schai:checkout-exception-decision', async (_e, payload = {}) => {
    const yes = payload.yes === true;
    const host = String(payload.host || hostOfUrl(activeTab()?.url || '')).toLowerCase();
    if (!yes || !host) return { ok: true, reloaded: false };
    const saved = persistSiteException(host);
    const tab = activeTab();
    const wc = liveWebContents(tab);
    if (wc) {
      try {
        wc.reload();
      } catch (_) {
        /* ignore */
      }
    }
    emitState();
    return { ok: true, reloaded: true, host: saved || host };
  });
  ipcMain.handle('schai:external-protocol-decision', async (_e, payload = {}) => {
    const id = String(payload.id || '');
    const resolve = pendingExternalProtocol.get(id);
    if (!resolve) return { ok: false };
    pendingExternalProtocol.delete(id);
    const url = String(payload.url || '');
    const origin = String(payload.origin || '');
    if (payload.allow !== true) {
      externalProtocolLog('declined', { url: url.slice(0, 200) });
      resolve({ ok: false, cancelled: true });
      return { ok: true, opened: false };
    }
    externalProtocolLog('open', { url: url.slice(0, 200), remember: payload.remember === true });
    if (payload.remember === true) {
      externalProtocol.rememberAllow(userData(), loadConfig, saveConfig, origin, url);
    }
    try {
      await shell.openExternal(url);
      resolve({ ok: true, opened: true });
      return { ok: true, opened: true };
    } catch (err) {
      const message = String(err?.message || err);
      resolve({ ok: false, error: message });
      return { ok: false, error: message };
    }
  });
  ipcMain.handle('schai:page-translate', async () => {
    const tab = activeTab();
    if (!tab) return false;
    const url = String(tab.url || '');
    if (!/^https?:/i.test(url) || isTranslateHost(url)) return false;
    const cfg = loadConfig(userData());
    const target = translateUrlForPage(url, cfg.searchEngine === 'google' ? 'google' : 'yandex');
    if (!target) return false;
    const wc = liveWebContents(tab);
    if (!wc) return false;
    tab.pageLang = null;
    wc.loadURL(target);
    return true;
  });
  ipcMain.handle('schai:blocked-back', async (event) => {
    const tab = senderTab(event) || activeTab();
    const wc = liveWebContents(tab);
    if (!wc) return false;
    try {
      const history = wc.navigationHistory;
      if (history?.canGoBack?.()) {
        history.goBack();
        return true;
      }
    } catch (_) {
      /* ignore */
    }
    await loadUrlInTab(tab, newTabPageUrl());
    return true;
  });
  ipcMain.handle('schai:blocked-proceed', async (event) => {
    const tab = senderTab(event) || activeTab();
    const url = String(tab?.blockedTarget || '');
    if (!url) return false;
    safeBrowsingOverrides.add(url.replace(/#.*$/, ''));
    const wc = liveWebContents(tab);
    if (!wc) return false;
    wc.loadURL(url);
    return true;
  });
  ipcMain.handle('schai:set-adblock', async () => {
    saveConfig(userData(), { adblock: false, adblockUserSet: true, adblockDefaultsRev: 2 });
    adblockCtl?.setEnabled(false);
    emitState();
    return { ok: true, adblock: false };
  });
  ipcMain.handle('schai:download-show-location', async (_event, id) => {
    const download = typeof id === 'string' && browserData.listDownloads(userData()).find((row) => row.id === id);
    if (typeof download?.path !== 'string' || !path.isAbsolute(download.path)) {
      return { ok: false, error: 'Путь загрузки недоступен.' };
    }
    const file = path.normalize(download.path);
    if (download.state === 'completed') {
      const stat = await fs.promises.stat(file).catch(() => null);
      if (stat?.isFile()) {
        shell.showItemInFolder(file);
        return { ok: true };
      }
    }
    const folder = path.dirname(file);
    const stat = await fs.promises.stat(folder).catch(() => null);
    if (!stat?.isDirectory()) return { ok: false, error: 'Папка загрузки не найдена.' };
    const error = await shell.openPath(folder);
    return error ? { ok: false, error: 'Не удалось открыть папку загрузки.' } : { ok: true };
  });
  ipcMain.handle('schai:clear-browsing-data', async () => {
    await webSession().clearCache();
    await webSession().clearStorageData();
    browserData.clearHistory(userData());
    return { ok: true };
  });

  // Extensions (unpacked / zip) — loaded only into web session
  ipcMain.handle('schai:extensions-list', async () =>
    extensionsManager.listExtensions(userData(), webSession())
  );
  ipcMain.handle('schai:vpn-get', async () => browserVpn.getVpnConfig(userData()));
  ipcMain.handle('schai:vpn-set', async (_e, patch = {}) => {
    const vpn = browserVpn.saveVpnConfig(userData(), patch);
    try {
      await browserVpn.applyBrowserVpn(webSession(), userData(), {
        onStatus: (msg) => pushChatEvent({ type: 'status', content: msg }),
      });
      emitState();
      return { ok: true, vpn };
    } catch (err) {
      return { ok: false, error: err.message || String(err), vpn };
    }
  });
  ipcMain.handle('schai:vpn-check-ip', async () =>
    browserVpn.checkPublicIp(webSession())
  );
  ipcMain.handle('schai:notifications-list', async () => {
    notificationPermissions?.refreshAuthDefaults?.();
    return {
      defaultAllow: notificationPermissions?.getDefaultAllow?.() !== false,
      sites: notificationPermissions?.list?.() || [],
    };
  });
  ipcMain.handle('schai:notifications-set-default', async (_e, allow) => {
    notificationPermissions?.setDefaultAllow?.(!!allow);
    return {
      defaultAllow: notificationPermissions?.getDefaultAllow?.() !== false,
      sites: notificationPermissions?.list?.() || [],
    };
  });
  ipcMain.handle('schai:notifications-set', async (_e, payload = {}) => {
    const origin = String(payload.origin || '').trim();
    const permission = payload.permission === 'denied' ? 'denied' : 'granted';
    if (origin) notificationPermissions?.set?.(origin, permission);
    return {
      defaultAllow: notificationPermissions?.getDefaultAllow?.() !== false,
      sites: notificationPermissions?.list?.() || [],
    };
  });
  ipcMain.handle('schai:notifications-remove', async (_e, origin) => {
    notificationPermissions?.remove?.(String(origin || ''));
    return {
      defaultAllow: notificationPermissions?.getDefaultAllow?.() !== false,
      sites: notificationPermissions?.list?.() || [],
    };
  });
  const senderNotificationUrl = (event) => {
    try {
      return String(event?.senderFrame?.url || event?.sender?.getURL?.() || '');
    } catch {
      return '';
    }
  };
  ipcMain.on('schai:page-notification', (event, payload) => {
    ingestPageNotification(payload || {}, senderNotificationUrl(event), { fromPage: true });
  });
  ipcMain.handle('schai:page-notification', async (event, payload) =>
    ingestPageNotification(payload || {}, senderNotificationUrl(event), { fromPage: true })
  );
  ipcMain.handle('schai:ext-notification-create', async (event, payload = {}) =>
    ingestPageNotification(
      {
        title: payload.title,
        body: payload.message || payload.body,
        silent: payload.silent,
        url: senderNotificationUrl(event),
      },
      senderNotificationUrl(event)
    )
  );
  ipcMain.handle('schai:notifications-test', async () => {
    if (!Notification.isSupported()) {
      return { ok: false, error: 'Системные уведомления недоступны в этой среде' };
    }
    showChromeToast('Уведомления включены');
    return showOriginNotification({
      title: 'Schai',
      body: 'Тост работает, пока процесс Schai жив (окно можно закрыть — приложение останется в Dock/трее). Полный «Выход» входящий web-push не принимает: нет APNs.',
      url: activeTab()?.url,
      tabId: activeTab()?.id,
    });
  });
  ipcMain.handle('schai:extensions-install-dir', async () => {
    const win = mainWindow || BrowserWindow.getFocusedWindow();
    const result = await dialog.showOpenDialog(win, {
      title: 'Выберите папку распакованного расширения',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths?.[0]) return { ok: false, cancelled: true };
    const preview = extensionsManager.previewPath(result.filePaths[0]);
    const confirm = await dialog.showMessageBox(win, {
      type: preview.risk === 'high' ? 'warning' : 'question',
      buttons: ['Отмена', 'Установить'],
      defaultId: preview.risk === 'high' ? 0 : 1,
      cancelId: 0,
      title: 'Установка расширения',
      message: `${preview.name} v${preview.version}`,
      detail:
        (preview.description || '') +
        `\n\nManifest V${preview.manifestVersion}` +
        `\nРазрешения:\n${(preview.permissions || []).slice(0, 20).join('\n') || '—'}` +
        (preview.dangerous?.length
          ? `\n\n⚠ Опасные:\n${preview.dangerous.join('\n')}`
          : '') +
        '\n\nУстанавливайте расширения только от доверенных разработчиков.',
      noLink: true,
    });
    if (confirm.response !== 1) return { ok: false, cancelled: true };
    const installed = await extensionsManager.installFromPath(
      userData(),
      webSession(),
      result.filePaths[0]
    );
    if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'extensions');
    return installed;
  });
  ipcMain.handle('schai:extensions-install-zip', async () => {
    const win = mainWindow || BrowserWindow.getFocusedWindow();
    const result = await dialog.showOpenDialog(win, {
      title: 'Выберите ZIP или CRX с расширением',
      properties: ['openFile'],
      filters: [{ name: 'Расширение Chrome', extensions: ['zip', 'crx'] }],
    });
    if (result.canceled || !result.filePaths?.[0]) return { ok: false, cancelled: true };
    return confirmPackagedExtension(result.filePaths[0], 'локальный файл');
  });
  ipcMain.handle('schai:extensions-install-link', async (_e, value) =>
    installExtensionFromStoreLink(value)
  );
  ipcMain.handle('schai:extensions-set-enabled', async (_e, { id, enabled } = {}) => {
    const list = await extensionsManager.setEnabled(userData(), webSession(), id, !!enabled);
    if (!enabled && extensionPanelExtId) {
      const item = (list || []).find((x) => x.id === id);
      if (item && (item.chromeId === extensionPanelExtId || item.id === extensionPanelExtId)) {
        destroyExtensionAgentSlot();
        layout();
        emitState();
      }
    }
    if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'extensions');
    return list;
  });
  ipcMain.handle('schai:extensions-remove', async (_e, id) => {
    if (extensionPanelExtId) {
      destroyExtensionAgentSlot();
      layout();
      emitState();
    }
    const list = await extensionsManager.removeExtension(userData(), webSession(), id);
    if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'extensions');
    return list;
  });
  ipcMain.handle('schai:chat', async (_e, text) => askInAgentPanel(text));
  ipcMain.handle('schai:agent-panel-retry', () => {
    if (!shouldReserveAgentSlot() || extensionPanelVisible) return false;
    const previous = agentPanelView?.webContents;
    agentPanelFailure = '';
    const wc = ensureAgentPanelView()?.webContents;
    if (wc && wc === previous) loadAgentPanel(wc);
    layout();
    emitState();
    return !!wc;
  });
  ipcMain.handle('schai:chat-cancel', async () => abortAllAgentWork());

  ipcMain.handle('schai:default-browser-status', async () => defaultBrowserSnapshot());
  ipcMain.handle('schai:set-default-browser', async () => {
    const result = claimDefaultBrowser();
    result.openedSettings = openDefaultBrowserSettings();
    return result;
  });
  ipcMain.handle('schai:version-info', async () => versionInfo());
  ipcMain.handle('schai:update-status', async () => updater.getUpdateStatus());
  ipcMain.handle('schai:update-snooze', async (_e, version) => {
    updater.snoozeUpdate(userData(), version);
    return updater.getUpdateStatus();
  });
  ipcMain.handle('schai:check-updates', async (_e, opts) =>
    opts?.force===false ? updater.checkIfDue(userData()) : updater.checkForUpdates(userData(), { force:true })
  );
  ipcMain.handle('schai:install-update', async () => updater.downloadAndInstall());
  ipcMain.handle('schai:set-update-feed', async (_e, url) =>
    updater.setUpdateFeed(userData(), url)
  );
}

function installEditMenu() {
  // Frameless windows still need Edit roles so Ctrl+C / Ctrl+V / Ctrl+A work
  // in agent inputs and web pages on Windows.
  const isMac = process.platform === 'darwin';
  const template = [
    {
      label: 'Файл',
      submenu: [
        {
          label: 'Новая вкладка',
          accelerator: 'CmdOrCtrl+T',
          click: () => runChromeShortcut(() => void openAgentNewTab()),
        },
        {
          label: 'Новая вкладка инкогнито',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => runChromeShortcut(() => void openIncognitoTab()),
        },
        {
          label: 'Закрыть вкладку',
          accelerator: 'CmdOrCtrl+W',
          click: () => runChromeShortcut(() => {
            if (activeTabId) closeTab(activeTabId);
          }),
        },
        {
          label: 'Открыть закрытую вкладку',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => runChromeShortcut(() => void reopenClosedTab()),
        },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [{ role: 'pasteAndMatchStyle' }] : []),
        { role: 'delete' },
        { type: 'separator' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Найти',
          accelerator: 'CmdOrCtrl+F',
          registerAccelerator: false,
          click: () => runChromeShortcut(() => requestFindBar('open')),
        },
        {
          label: 'Найти далее',
          accelerator: 'CmdOrCtrl+G',
          registerAccelerator: false,
          click: () => runChromeShortcut(() => requestFindBar(findBarOpen ? 'next' : 'open')),
        },
        {
          label: 'Найти ранее',
          accelerator: 'CmdOrCtrl+Shift+G',
          registerAccelerator: false,
          click: () => runChromeShortcut(() => requestFindBar(findBarOpen ? 'prev' : 'open')),
        },
      ],
    },
  ];

  // macOS needs the app menu (Cmd+Q / Hide / Services) and a Window menu —
  // without them the standard shortcuts simply do not exist.
  if (isMac) {
    template.unshift({
      label: WINDOW_TITLE,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Проверить обновление',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
              mainWindow.webContents.send('schai:menu-check-update');
            }
          },
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: 'Выход',
          accelerator: 'Command+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    });
    template.push(
      {
        label: 'Вид',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      {
        label: 'Окно',
        role: 'window',
        submenu: [
          { role: 'minimize' },
          { role: 'zoom' },
          { type: 'separator' },
          { role: 'front' },
        ],
      }
    );
  }

  if (!isMac) {
    template.unshift({
      label: WINDOW_TITLE,
      submenu: [
        {
          label: 'Выход',
          accelerator: 'Ctrl+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    });
  }

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

if (gotTheLock) app.whenReady().then(async () => {
  try {
    app.setName(WINDOW_TITLE);
    app.setAppUserModelId('ru.schai.desktop');
  } catch (_) {
    /* ignore */
  }

  installEditMenu();

  try {
    const secretStore = require('./secret-store');
    const seen = new Set();
    for (const dir of [userData(), ...secretStore.userDataCandidates(app)]) {
      if (!dir || seen.has(dir)) continue;
      seen.add(dir);
      const migrated = secretStore.migrateLegacyKeychainFiles(dir);
      if (migrated.length) {
        pushChatEvent({
          type: 'status',
          content: 'Сейф паролей восстановлен из связки ключей macOS',
        });
      }
    }
  } catch (_) {
    /* Keychain deny — files stay; next launch can retry */
  }

  // Startup persists a config even for a brand-new profile. Check before that write
  // so updates and subsequent launches (including after logout) never restart the tour.
  welcomePending = !fs.existsSync(path.join(userData(), 'schai-config.json'));

  // One-time migration: remove legacy plaintext API keys from config JSON.
  const legacyConfig = loadConfig(userData());
  devtoolsHeight = Math.max(
    DEVTOOLS_MIN_HEIGHT,
    Math.round(Number(legacyConfig.devtoolsHeight) || 360)
  );
  if (legacyConfig.apiKey) {
    const tokens = loadTokens(userData()) || {};
    saveTokens(userData(), { ...tokens, api_key: tokens.api_key || legacyConfig.apiKey });
  }
  saveConfig(userData(), {});
  try {
    const cfg = loadConfig(userData());
    if (Number(cfg.clearedSchaiStoreNeverSaveRev || 0) < 1) {
      browserData.removeNeverSave(userData(), 'schai.store');
      saveConfig(userData(), { clearedSchaiStoreNeverSaveRev: 1 });
    }
    const neverTr = Array.isArray(cfg.neverTranslateOrigins) ? [...cfg.neverTranslateOrigins] : [];
    if (!neverTr.includes('schai.store')) {
      neverTr.push('schai.store');
      saveConfig(userData(), { neverTranslateOrigins: neverTr });
    }
  } catch (_) {
    /* ignore */
  }

  // Drop poisoned chrome avatar (wrong-user scrape) before first paint; refill from auth.
  try {
    const bootTokens = loadTokens(userData());
    const bootUid =
      bootTokens?.user_id || userIdFromJwt(bootTokens?.access_token) || '';
    migrateStaleProfileAvatar(userData(), bootUid);
    if (bootTokens?.access_token || bootTokens?.api_key) {
      lastAuthProfileRefreshAt = 0;
      getUsageSnapshot(userData())
        .then(() => {
          if (mainWindow && !mainWindow.isDestroyed()) emitState();
        })
        .catch(() => {});
    }
  } catch (_) {
    /* ignore */
  }

  const web = webSession();
  const shell = shellSession();
  const incognito = incognitoSession();
  notificationPermissions = createNotificationPermissions(userData(), {
    isAuthenticated: () => !!loadTokens(userData())?.access_token,
  });
  sitePermissions = createSitePermissions(userData());
  try {
    browserData.ensureDefaultSchaiBookmark(userData());
  } catch (_) {
    /* ignore */
  }
  applySessionBranding(web, {
    isChromeWebStoreUrl,
    attachCookies: extensionHostAccess.applyCachedCookies,
  });
  try {
    const result = await repairLegacyGoogleCookies(web);
    if (result.repaired) {
      pushChatEvent({
        type: 'status',
        content: 'Google: исправлены конфликтующие cookies старой auth-сессии',
      });
    }
  } catch (err) {
    pushChatEvent({
      type: 'status',
      content: `Google cookies: ${err.message || err}`,
    });
  }
  applySessionBranding(shell);
  applySessionBranding(incognito);
  installIdentityRedirectHook(web);
  installIdentityRedirectHook(incognito);
  installIdentityRedirectHook(shell);
  attachSchaiPageHeaders(web);
  attachSchaiPageHeaders(incognito);
  void extensionHostAccess.refreshClaudeCookieCache(web);
  installRussianTrustedCa(web, {
    onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
  });
  installRussianTrustedCa(incognito, {
    onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
  });
  // IPC must exist before the chrome window loads — otherwise every button
  // invoke fails and the renderer never recovers.
  registerIpc();
  try { require('./agent/automation').get(userData()).start(); } catch { console.warn('Automation storage unavailable'); }
  // Show the window before proxy / adblock / extensions. session.setProxy can
  // hang on Windows — if we await it first, the app looks dead.
  createWindow();
  setupAutoUpdater();
  if (process.platform === 'win32') ensureAppTray();
  try {
    await browserVpn.applyBrowserVpn(web, userData(), {
      onStatus: (msg) => pushChatEvent({ type: 'status', content: msg }),
    });
  } catch (err) {
    pushChatEvent({
      type: 'status',
      content: `VPN: ${err.message || err}`,
    });
  }
  hardenSession(web, {
    onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
    chromeLikePermissions: true,
    notificationPermissions,
    sitePermissions,
    onNotificationGranted,
  });
  hardenSession(shell, {
    onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
    notificationPermissions,
    sitePermissions,
    onNotificationGranted,
  });
  hardenSession(incognito, {
    blockGeolocation: true,
    onSecurityEvent: (msg) => pushChatEvent({ type: 'status', content: msg }),
    chromeLikePermissions: true,
    // Session-only — do not write notification-permissions.json / site-permissions.json.
    notificationPermissions: createNotificationPermissions(null),
    sitePermissions: createSitePermissions(null),
    persist: false,
    onNotificationGranted,
  });

  const DANGEROUS_DOWNLOAD_EXT = new Set([
    '.exe',
    '.msi',
    '.msix',
    '.appx',
    '.bat',
    '.cmd',
    '.ps1',
    '.vbs',
    '.js',
    '.jse',
    '.wsf',
    '.wsh',
    '.scr',
    '.com',
    '.dll',
    '.hta',
    '.jar',
    '.pif',
    '.reg',
    '.apk',
    '.action',
    '.command',
    '.lnk',
    '.iso',
  ]);

  function attachSafeDownloadHandler(ses, { persist = true } = {}) {
    ses.on('will-download', (_e, item) => {
      const requestedUrl = item.getURL();
      const requestedOptions = takeDownloadOptions(requestedUrl);
      const rawName = String(item.getFilename() || 'download');
      const filename =
        path
          .basename(rawName)
          .replace(/[<>:"|?*\x00-\x1f]/g, '_')
          .replace(/^\.+/, '')
          .slice(0, 180) || 'download';
      const ext = path.extname(filename).toLowerCase();
      const downloadsRoot = app.getPath('downloads');
      let savePath = requestedOptions?.savePath || path.join(downloadsRoot, filename);
      if (!requestedOptions?.savePath && fs.existsSync(savePath)) {
        const stem = path.basename(filename, ext);
        savePath = path.join(downloadsRoot, `${stem}-${Date.now()}${ext}`);
      }
      item.setSavePath(savePath);
      const id = `dl-${downloadSeq++}`;
      const row = {
        item,
        finished: false,
        filename: path.basename(savePath),
        path: savePath,
        url: requestedUrl,
        received: 0,
        total: Number(item.getTotalBytes?.() || 0),
        state: 'progressing',
        paused: false,
        dismissed: false,
        persist,
        dangerous: DANGEROUS_DOWNLOAD_EXT.has(ext),
      };
      liveDownloads.set(id, row);
      scheduleDownloadProgress();
      item.on('updated', (_ev, state) => {
        if (row.finished || row.state === state) return;
        row.state = state || 'progressing';
        syncDownloadProgress(row);
        emitDownloadShelf();
      });
      item.once('done', (_ev, state) => {
        row.state = state || 'completed';
        row.finished = true;
        row.paused = false;
        syncDownloadProgress(row);
        row.item = null;
        pendingDangerousDownloads.delete(id);
        emitDownloadShelf();
        if (persist) {
          browserData.pushDownload(userData(), {
            filename: path.basename(savePath),
            path: savePath,
            state,
            url: requestedUrl,
          });
        }
        pushChatEvent({
          type: 'status',
          content:
            state === 'completed'
              ? `Скачано: ${path.basename(savePath)}`
              : `Загрузка «${path.basename(savePath)}»: ${state}`,
        });
        if (mainWindow) mainWindow.webContents.send('schai:browser-data-changed', 'downloads');
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('schai:download-started', {
          id,
          filename: path.basename(savePath),
          url: requestedUrl,
          previewUrl: requestedOptions?.previewUrl || '',
          origin: requestedOptions?.origin || null,
        });
      }
      emitDownloadShelf();
      if (DANGEROUS_DOWNLOAD_EXT.has(ext)) {
        try {
          item.pause();
          row.paused = true;
        } catch (_) {
          /* ignore */
        }
        pendingDangerousDownloads.set(id, row);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('schai:download-danger', {
            id,
            filename: path.basename(savePath),
            url: requestedUrl,
            ext,
          });
        }
      }
    });
  }
  attachSafeDownloadHandler(web, { persist: true });
  attachSafeDownloadHandler(incognito, { persist: false });
  registerSafeDownloadHandler = (ses) => attachSafeDownloadHandler(ses, { persist: true });
  adblockCtl = createAdblock({
    userDataPath: userData(),
    loadEnabled: () => false,
    loadExceptions: () => peekConfig().adblockExceptions || [],
    persistUpdates: false,
    rewriteRequest: (details) => {
      maybeDriveFromPanelChat(details);
      const cfg = peekConfig();
      if (cfg.httpsFirst === false) return null;
      const tab = tabByWebContentsId(details.webContentsId);
      if (tab?.httpsFirstFallback) return null;
      const next = httpsFirstRedirectUrl(details.url, {
        exceptions: cfg.httpsFirstExceptions || [],
      });
      if (!next || next === details.url) return null;
      if (tab && String(details.resourceType || '') === 'mainFrame') {
        tab.httpsUpgradeFrom = details.url;
      }
      return { redirectURL: next };
    },
  });
  adblockCtl.attach(web);
  adblockCtl.attach(incognito);
  attachCheckoutGuard(web);
  attachCheckoutGuard(incognito);

  extensionSidePanel.installExtensionSidePanel(web, {
    onOpen: (extId, details) => {
      const ext = findLoadedExtension(extId);
      if (!ext) return { ok: false, reason: 'not_loaded' };
      return openExtensionAgentSlot(ext, { ...details, force: true });
    },
    onOpenTab: (url) => openExtensionAuthTab(url),
    onStatus: (msg) => pushChatEvent({ type: 'status', content: msg }),
  });
  const offscreenIpc = {
    onOffscreenCreate: () => {
      ensureClaudeKeepAliveClient(CLAUDE_EXTENSION_ID);
      return { ok: true };
    },
    onOffscreenHas: () => !!(claudeKeepAliveWin && !claudeKeepAliveWin.isDestroyed()),
    onOffscreenClose: () => {
      if (claudeKeepAliveWin && !claudeKeepAliveWin.isDestroyed()) {
        try {
          claudeKeepAliveWin.close();
        } catch (_) {
          /* ignore */
        }
      }
      return { ok: true };
    },
  };
  extensionHostAccess.installExtensionHostAccess(web, {
    getTabs: chromeTabsSnapshot,
    getTabById: chromeTabById,
    onReloadPanel: reloadExtensionAgentSlot,
    onFetchSession: fetchClaudeWithSession,
    onStatus: (msg) => pushChatEvent({ type: 'status', content: msg }),
    ...offscreenIpc,
  });
  registerClaudeOffscreenIpc();
  extensionExternalMessaging.installExtensionExternalMessaging(web, {
    wakeSw: wakeExtensionServiceWorker,
    findExtension: findLoadedExtension,
    getTabs: chromeTabsSnapshot,
    isPanelWebContents: (wc) =>
      !!(extensionPanelView && wc && extensionPanelView.webContents?.id === wc.id),
    onUnreachable: () => {
      void recoverClaudeWorker('external-timeout');
    },
    onStatus: (msg) => pushChatEvent({ type: 'status', content: msg }),
    log: claudeAuthLog,
  });

  registerIpc();
  extensionHostAccess.installExtensionHostAccess(web, {
    getTabs: chromeTabsSnapshot,
    getTabById: chromeTabById,
    onReloadPanel: reloadExtensionAgentSlot,
    onFetchSession: fetchClaudeWithSession,
    onStatus: (msg) => pushChatEvent({ type: 'status', content: msg }),
    rebind: true,
  });
  extensionExternalMessaging.installExtensionExternalMessaging(web, {
    wakeSw: wakeExtensionServiceWorker,
    findExtension: findLoadedExtension,
    getTabs: chromeTabsSnapshot,
    isPanelWebContents: (wc) =>
      !!(extensionPanelView && wc && extensionPanelView.webContents?.id === wc.id),
    onUnreachable: () => {
      void recoverClaudeWorker('external-timeout');
    },
    onStatus: (msg) => pushChatEvent({ type: 'status', content: msg }),
    rebind: true,
    log: claudeAuthLog,
  });
  registerClaudeOffscreenIpc();
  // Isolated packaged E2E fixtures must not change the owner's OS browser choices.
  if (!E2E_HIDDEN_WINDOW) try {
    claimProtocolClient('schai');
    if (process.platform === 'darwin') {
      for (const scheme of WEB_PROTOCOL_SCHEMES) claimProtocolClient(scheme);
    }
  } catch (_) {
    /* ignore */
  }
  try {
    await loadGcmSender(web, userData());
  } catch (_) {
    /* incoming FCM is best-effort without Chrome's Google keys */
  }
  createWindow();
  setupAutoUpdater();
  primeOsNotifications();
  keepSitePushWorkersAlive(web);
  startDesktopNotificationPoll({
    userDataPath: userData(),
    getAccessToken: () => loadTokens(userData())?.access_token || '',
    onNotification: (payload) => ingestPageNotification(payload, payload.url || ''),
  });

  if (EXTENSIONS_ENABLED) {
    try {
      extensionReloadInProgress = true;
      const loadResults = await extensionsManager.reloadAll(userData(), web);
      const failed = loadResults.filter((r) => !r.ok);
      if (failed.length) {
        pushChatEvent({
          type: 'status',
          content: `Расширения: ${failed.length} не загрузились. Проверьте их в разделе расширений.`,
        });
      }
      await ensureClaudeExtensionLoaded((msg) => pushChatEvent({ type: 'status', content: msg }));
      attachClaudeServiceWorkerWatch(web);
      if (findLoadedExtension(CLAUDE_EXTENSION_ID) || registeredClaudeExtension()) {
        keepExtensionServiceWorkerAlive(CLAUDE_EXTENSION_ID);
      }
      void extensionHostAccess.refreshClaudeCookieCache(web);
    } catch (err) {
      pushChatEvent({
        type: 'status',
        content: `Расширения: ${err.message || err}`,
      });
    } finally {
      extensionReloadInProgress = false;
    }
  } else {
    // Feature removed: unload + purge any extensions a previous version installed (incl. Claude).
    try {
      const items = extensionsManager.listRegistryItems(userData()) || [];
      for (const it of items) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await extensionsManager.removeExtension(userData(), web, it.id);
        } catch (_) {
          /* ignore individual failures */
        }
      }
    } catch (_) {
      /* extensions already absent */
    }
  }
  if (process.env.SCHAI_TEST_CLAUDE_PANEL === '1') {
    setTimeout(() => maybeAutoOpenClaudePanel(), 4000);
  }
  // Cold start: files/URLs from “Open with” / protocol / CLI
  pendingOpenTargets.push(...collectLaunchTargets(process.argv));
  flushPendingOpenTargets();
  setTimeout(() => {
    void ensureBundledVpnExtension();
  }, 2500);

  if (process.argv.some((a) => a === '--schai-selftest-mask-login')) {
    setTimeout(() => {
      void runSchaiMaskLoginSelftest();
    }, 1800);
  }
  if (process.argv.some((a) => a === '--schai-live-verify')) {
    setTimeout(() => {
      void runLiveVerify();
    }, 2200);
  }
  if (process.argv.some((a) => a === '--schai-ua-probe')) {
    setTimeout(() => {
      void runUaProbe();
    }, 2200);
  }
  if (process.argv.some((a) => a === '--schai-claude-oauth-selftest')) {
    setTimeout(() => {
      void runClaudeOauthSelftest();
    }, 4500);
  }
  if (process.argv.some((a) => a === '--schai-claude-login-probe')) {
    setTimeout(() => {
      void runClaudeLoginProbe();
    }, 2500);
  }
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else revealMainWindow();
    updater.checkIfDue(userData());
  });
}).catch(() => {
  try {
    registerIpc();
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    setupAutoUpdater();
  } catch (_) {
    /* last resort — keep process alive with a window */
  }
});

app.on('will-quit', () => { void updater.installStagedOnQuit(); });

let closingTerminals = false;
let closingDirector = false;
app.on('before-quit', event => {
  if (closingDirector) return event.preventDefault();
  if (portraitStudio?.active()) {
    event.preventDefault();
    closingDirector = true;
    void portraitStudio.shutdown().catch(()=>{}).finally(() => { closingDirector = false; setImmediate(() => app.quit()); });
    return;
  }
  if (directorService?.hasActive()) {
    event.preventDefault();
    closingDirector = true;
    void directorService.shutdown().finally(() => { closingDirector = false; setImmediate(() => app.quit()); });
    return;
  }
  try { require('./agent/automation').get(userData()).stop(); } catch {}
  isQuitting = true;
  const terminals = require('./agent/terminal-sessions');
  if (closingTerminals) return event.preventDefault();
  if (!terminals.listSessions().length) return;
  event.preventDefault();
  closingTerminals = true;
  void terminals.closeAllSessions().finally(() => {
    closingTerminals = false;
    setImmediate(() => app.quit());
  });
});

app.on('login', (event, webContents, _request, authInfo, callback) => {
  if (!authInfo?.isProxy) return;
  for (const tab of tabs.values()) {
    if (!tab.isMask || !tab.maskPartitionId) continue;
    if (tab.view?.webContents !== webContents) continue;
    const creds = maskProxyAuthByPartition.get(tab.maskPartitionId);
    if (!creds) return;
    event.preventDefault();
    callback(creds.username || '', creds.password || '');
    return;
  }
  const browserCreds = browserVpn.proxyAuthFor(userData());
  if (browserCreds) {
    event.preventDefault();
    callback(browserCreds.username || '', browserCreds.password || '');
  }
});

app.on('window-all-closed', () => {
  try {
    clearTimeout(persistTabsTimer);
    sessionTabs.saveSession(userData(), [...tabs.values()], activeTab());
  } catch (_) {
    /* ignore */
  }
  if (process.platform !== 'darwin') app.quit();
});
