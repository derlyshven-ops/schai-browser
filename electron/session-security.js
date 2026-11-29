'use strict';

const { app, dialog, BrowserWindow } = require('electron');
const { createSitePermissions, originOf } = require('./site-permissions');

/** Always allow — Chromium still requires a user gesture where applicable. */
const ALLOW_BY_DEFAULT = new Set([
  'fullscreen',
  // Safe write path used by copy/paste UX; does not grant clipboard read.
  'clipboard-sanitized-write',
  // reCAPTCHA / embedded widgets (Google, Yandex) — Chrome allows quietly.
  'storage-access',
  'top-level-storage-access',
  'background-sync',
  'periodic-background-sync',
  'accessibility-events',
  'window-management',
  'speaker-selection',
  'keyboard-lock',
  'pointerLock',
  'idle-detection',
  // Keep-screen-awake: low risk, but VK composer/music re-requests constantly.
  'screen-wake-lock',
  'system-wake-lock',
  'wake-lock',
  // Turnstile / Cloudflare Private Access Tokens. A hidden "ask" dialog
  // leaves the checkbox spinning forever.
  'local-fonts',
  'private-state-token-issuance',
  'private-state-token-redemption',
  'privateNetworkAccess',
  'local-network-access',
]);

const DENY_BY_DEFAULT = new Set([
  'midi',
  'midiSysex',
  'openExternal',
  'serial',
  'hid',
  'usb',
  // Silent clipboard read by sites stays blocked (privacy).
  'clipboard-read',
  'clipboardRead',
]);

const ASK = new Set(['media', 'geolocation', 'display-capture']);

/** Chromium / Electron may send these instead of `media`. */
const MEDIA_ALIASES = new Set(['media', 'audioCapture', 'videoCapture']);

function normalizePermission(permission) {
  const raw = String(permission || '');
  if (MEDIA_ALIASES.has(raw)) return 'media';
  if (raw === 'desktopCapture') return 'display-capture';
  // Permissions API `push` is the same user-facing grant as notifications.
  if (raw === 'push') return 'notifications';
  return raw;
}

function mediaKindsFromDetails(details) {
  const kinds = new Set();
  const listed = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
  for (const item of listed) {
    if (item === 'video') kinds.add('camera');
    if (item === 'audio') kinds.add('microphone');
  }
  if (details?.mediaType === 'video') kinds.add('camera');
  if (details?.mediaType === 'audio') kinds.add('microphone');
  return kinds;
}

function mediaPromptTitle(details) {
  const kinds = mediaKindsFromDetails(details);
  const video = kinds.has('camera');
  const audio = kinds.has('microphone');
  if (video && audio) return 'Сайт запрашивает камеру и микрофон';
  if (video) return 'Сайт запрашивает камеру';
  if (audio) return 'Сайт запрашивает микрофон';
  return 'Сайт запрашивает камеру или микрофон';
}

/**
 * macOS TCC: Chromium getUserMedia still fails unless the app identity
 * has Camera/Microphone consent. Already-granted status returns immediately.
 */
async function ensureOsMediaAccess(details = {}) {
  if (process.platform !== 'darwin') return true;
  let prefs;
  try {
    prefs = require('electron').systemPreferences;
  } catch {
    return true;
  }
  if (!prefs || typeof prefs.askForMediaAccess !== 'function') return true;

  const kinds = mediaKindsFromDetails(details);
  if (!kinds.size) {
    kinds.add('camera');
    kinds.add('microphone');
  }

  for (const kind of kinds) {
    try {
      const status =
        typeof prefs.getMediaAccessStatus === 'function' ? prefs.getMediaAccessStatus(kind) : 'not-determined';
      if (status === 'granted') continue;
      if (status === 'denied' || status === 'restricted') return false;
      const ok = await prefs.askForMediaAccess(kind);
      if (!ok) return false;
    } catch {
      return true;
    }
  }
  return true;
}

/**
 * Permission *check* (enumerateDevices, permissions.query, getUserMedia preflight).
 * Electron only allows true/false — there is no "prompt". Returning false here
 * makes Chromium hide devices and deny getUserMedia without calling the request handler.
 */
function checkPermission(
  permission,
  requestingOrigin,
  {
    store = null,
    notificationPermissions = null,
    chromeLikePermissions = false,
    blockGeolocation = false,
    details = {},
  } = {}
) {
  const perm = normalizePermission(permission);
  if (blockGeolocation && perm === 'geolocation') return false;
  if (perm === 'clipboard-read' || permission === 'clipboardRead') return false;
  if (ALLOW_BY_DEFAULT.has(perm) || ALLOW_BY_DEFAULT.has(permission)) return true;
  // Same class of bug as camera/mic: a false check is a silent deny —
  // Chromium never calls the request handler, Notification.permission
  // becomes "denied", and the page never prompts.
  if (perm === 'notifications') {
    if (notificationPermissions) {
      const state = notificationPermissions.get(requestingOrigin || details?.securityOrigin || '');
      return state !== 'denied';
    }
    return true;
  }
  if (DENY_BY_DEFAULT.has(perm) || DENY_BY_DEFAULT.has(permission)) return false;

  const origin =
    originOf(requestingOrigin) ||
    originOf(details?.securityOrigin) ||
    originOf(details?.requestingUrl) ||
    String(requestingOrigin || '');
  const remembered = store?.get(origin, perm);
  if (remembered === 'granted') return true;
  if (remembered === 'denied') return false;
  // Chrome "prompt": check succeeds so the page can see devices / fire the request.
  if (ASK.has(perm) || perm === 'notifications' || chromeLikePermissions) return true;
  return false;
}

/** Tainted origins where the user bypassed an invalid TLS certificate. */
const allowedInsecureOrigins = new Set();

let defaultSitePermissions = null;

function parentWin() {
  return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
}

async function askUser(title, detail) {
  const result = await dialog.showMessageBox(parentWin(), {
    type: 'warning',
    buttons: ['Запретить', 'Разрешить'],
    defaultId: 0,
    cancelId: 0,
    title: 'Schai — безопасность',
    message: title,
    detail,
    noLink: true,
  });
  return result.response === 1;
}

function getDefaultSitePermissions() {
  if (defaultSitePermissions) return defaultSitePermissions;
  let userDataPath = '';
  try {
    userDataPath = typeof app?.getPath === 'function' ? app.getPath('userData') : '';
  } catch {
    userDataPath = '';
  }
  defaultSitePermissions = createSitePermissions(userDataPath || null);
  return defaultSitePermissions;
}

function permissionPolicy(permission) {
  const perm = normalizePermission(permission);
  if (ALLOW_BY_DEFAULT.has(perm)) return 'allow';
  if (DENY_BY_DEFAULT.has(perm)) return 'deny';
  if (perm === 'notifications') return 'notifications';
  return 'ask';
}

/**
 * Shared resolver: silent allow/deny, persist prompted decisions, dedupe in-flight dialogs.
 */
function createPermissionResolver({
    ask = askUser,
    sitePermissions = null,
    notificationPermissions = null,
    persist = true,
    chromeLikePermissions = false,
    blockGeolocation = false,
    emit = () => {},
    onNotificationGranted = () => {},
  } = {}) {
  const store = sitePermissions || getDefaultSitePermissions();
  const pending = new Map();

  async function resolve(permission, url, details) {
    const perm = normalizePermission(permission);
    if (blockGeolocation && perm === 'geolocation') return false;
    if (ALLOW_BY_DEFAULT.has(perm)) return true;

    if (perm === 'notifications') {
      if (notificationPermissions) {
        const decision = notificationPermissions.decideRequest(url);
        if (decision === true) {
          emit(`Уведомления разрешены: ${url || 'origin'}`);
          try {
            onNotificationGranted(url);
          } catch (_) {
            /* ignore */
          }
          return true;
        }
        if (decision === false) {
          emit(`Уведомления запрещены: ${url || 'origin'}`);
          return false;
        }
      }
      const ok = await ask(
        'Сайт хочет показывать уведомления',
        `${url}\n\nРазрешить уведомления? Они приходят, пока процесс Schai жив (окно можно закрыть — приложение останется в Dock/трее). После «Выход» входящий web-push не доставляется: нет APNs.`
      );
      if (notificationPermissions && url) {
        notificationPermissions.set(url, ok ? 'granted' : 'denied');
      }
      emit(ok ? `Уведомления разрешены: ${url}` : `Уведомления отклонены: ${url}`);
      if (ok) {
        try {
          onNotificationGranted(url);
        } catch (_) {
          /* ignore */
        }
      }
      return ok;
    }

    if (DENY_BY_DEFAULT.has(perm)) {
      emit(`Заблокировано разрешение: ${perm}`);
      return false;
    }

    // Chrome does not pop a modal for fonts / tokens / unknown low-risk APIs.
    // A frameless window can hide that dialog and freeze Turnstile.
    if (chromeLikePermissions && !ASK.has(perm)) return true;

    const origin = originOf(url) || originOf(details?.securityOrigin) || String(url || '');
    const remembered = store?.get(origin, perm);
    if (remembered === 'granted') return true;
    if (remembered === 'denied') return false;

    const key = `${origin}::${perm}`;
    const inflight = pending.get(key);
    if (inflight) return inflight;

    const promise = (async () => {
      const isAsk = ASK.has(perm);
      const title =
        perm === 'media'
          ? mediaPromptTitle(details)
          : isAsk
            ? `Сайт запрашивает: ${perm}`
            : `Разрешение «${perm}»`;
      const ok = await ask(
        title,
        isAsk
          ? `${url}\n\nРазрешить доступ? Решение запоминается для этого сайта.`
          : url || 'Неизвестный сайт'
      );
      if (origin && store && persist) {
        store.set(origin, perm, ok ? 'granted' : 'denied');
      }
      emit(ok ? `Разрешено: ${perm}` : `Отклонено: ${perm}`);
      return ok;
    })();

    pending.set(key, promise);
    try {
      return await promise;
    } finally {
      if (pending.get(key) === promise) pending.delete(key);
    }
  }

  return { resolve, pending };
}

function hardenSession(
  ses,
  {
    onSecurityEvent,
    chromeLikePermissions = false,
    blockGeolocation = false,
    notificationPermissions = null,
    sitePermissions = null,
    persist = true,
    onNotificationGranted = () => {},
  } = {}
) {
  const emit = (msg) => {
    try {
      onSecurityEvent?.(msg);
    } catch (_) {
      /* ignore */
    }
  };

  const store = sitePermissions || getDefaultSitePermissions();
  const { resolve } = createPermissionResolver({
    sitePermissions: store,
    notificationPermissions,
    persist,
    chromeLikePermissions,
    blockGeolocation,
    emit,
    onNotificationGranted,
  });

  ses.setPermissionRequestHandler(async (webContents, permission, callback, details) => {
    const url =
      details?.requestingUrl || details?.securityOrigin || webContents?.getURL?.() || '';
    try {
      const ok = await resolve(permission, url, details);
      if (ok && normalizePermission(permission) === 'media') {
        const osOk = await ensureOsMediaAccess(details);
        if (!osOk) {
          emit('ОС отклонила камеру или микрофон — проверьте Системные настройки');
          callback(false);
          return;
        }
      }
      callback(ok);
    } catch (_) {
      callback(false);
    }
  });

  try {
    ses.setSpellCheckerEnabled(true);
    const rawLangs = ses.availableSpellCheckerLanguages;
    const langs = Array.isArray(rawLangs)
      ? rawLangs
      : typeof rawLangs === 'function'
        ? rawLangs.call(ses) || []
        : [];
    const pick = ['ru', 'en-US'].filter((l) => !langs.length || langs.includes(l));
    ses.setSpellCheckerLanguages(pick.length ? pick : ['ru']);
  } catch (_) {
    try {
      ses.setSpellCheckerEnabled(true);
    } catch (_) {
      /* older Electron */
    }
  }

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    return checkPermission(permission, requestingOrigin, {
      store,
      notificationPermissions,
      chromeLikePermissions,
      blockGeolocation,
      details,
    });
  });
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * Only ask about TLS for main-frame navigations.
 * Subresource/CDN cert failures (e.g. hdrc.yandex.net on yandex.ru) fail quietly
 * like Chrome — no dialog spam, page keeps working.
 */
function attachCertificateErrorHandler(webContents, { onSecurityEvent, getPageUrl } = {}) {
  webContents.on('certificate-error', async (event, url, error, _cert, callback, isMainFrame) => {
    event.preventDefault();

    const origin = originOf(url);

    const pageUrl =
      (typeof getPageUrl === 'function' ? getPageUrl() : '') || webContents.getURL?.() || '';
    let mainFrame = isMainFrame;
    if (typeof mainFrame !== 'boolean') {
      const pageHost = hostOf(pageUrl);
      const certHost = hostOf(url);
      // Unknown frame flag: treat different host as subresource
      mainFrame = !pageHost || !certHost || pageHost === certHost;
    }

    if (!mainFrame) {
      // Quiet deny — same as Chrome for third-party/CDN cert failures
      callback(false);
      return;
    }

    // Never await a modal here. If the dialog is off-screen / behind the
    // frameless window, Chromium holds the navigation forever → black tab.
    const err = String(error || '');
    const localProxy =
      /CERT_AUTHORITY_INVALID|CERT_COMMON_NAME_INVALID|CERT_DATE_INVALID|ERR_CERT_AUTHORITY_INVALID/i.test(
        err
      );
    // Аудит 18.10.2026: раньше самоподписанный / чужой / просроченный сертификат главной страницы
    // принимался молча — подмена сайта в чужом Wi-Fi проходила незаметно. Теперь как в Chrome:
    // такая страница не открывается. Антивирусы и корпоративные прокси ставят свой корневой
    // сертификат в систему — тогда ошибки нет и сюда мы не попадаем.
    onSecurityEvent?.(
      localProxy
        ? `Сайт ${origin || url} предъявил недоверенный сертификат (${err}) — открытие заблокировано: возможна подмена сайта. Если это ваш VPN или антивирус, установите его корневой сертификат в систему.`
        : `Ошибка сертификата: ${err} — ${url}. Открытие заблокировано.`
    );
    callback(false);
  });
}

module.exports = {
  hardenSession,
  attachCertificateErrorHandler,
  allowedInsecureOrigins,
  ALLOW_BY_DEFAULT,
  DENY_BY_DEFAULT,
  ASK,
  MEDIA_ALIASES,
  permissionPolicy,
  createPermissionResolver,
  checkPermission,
  normalizePermission,
  ensureOsMediaAccess,
  originOf,
};
