'use strict';

const { looksLikeCheckoutUrl } = require('./net-fail');
const { isPaymentHost, hostOf: paymentHostOf } = require('./adblock');

const USER_GESTURE_WINDOW_MS = 2500;
const REDIRECT_CHAIN_WINDOW_MS = 8000;

/** Digiseller + acquirers must stay in one tab (POST + cookie chain). */
const DIGISELLER_HOST_RE = /(^|\.)digiseller\.(me|ru|com|market|net)$/i;

function isDigisellerHost(host) {
  return DIGISELLER_HOST_RE.test(String(host || ''));
}

function isPaymentFlowUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  if (looksLikeCheckoutUrl(raw)) return true;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (isDigisellerHost(url.hostname)) return true;
    if (isPaymentHost(paymentHostOf(raw))) return true;
    if (/pay\.asp/i.test(url.pathname)) return true;
  } catch {
    if (/pay\.asp/i.test(raw)) return true;
  }
  return false;
}

function originOf(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}

function isCrossOriginNavigation(fromUrl, toUrl) {
  const from = originOf(fromUrl);
  const to = originOf(toUrl);
  return !!from && !!to && from !== to;
}

function hasRecentUserGesture(timestamp, now = Date.now()) {
  const age = now - Number(timestamp || 0);
  return age >= 0 && age <= USER_GESTURE_WINDOW_MS;
}

function shouldOpenClickNavigationInNewTab(fromUrl, toUrl, gestureAt, now = Date.now()) {
  if (isLikelyAuthUrl(fromUrl) || isLikelyAuthUrl(toUrl)) return false;
  if (isYandexAccountSyncUrl(fromUrl) || isYandexAccountSyncUrl(toUrl)) return false;
  if (isPaymentFlowUrl(fromUrl) || isPaymentFlowUrl(toUrl)) return false;
  return hasRecentUserGesture(gestureAt, now) && isCrossOriginNavigation(fromUrl, toUrl);
}

const AUTH_HOST_RE =
  /(^|\.)(accounts\.google\.com|accounts\.youtube\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|login\.vk\.com|id\.vk\.com|oauth\.vk\.com|id\.yandex\.(ru|com)|passport\.yandex\.(ru|com)|oauth\.yandex\.(ru|com)|auth\.yandex\.(ru|com)|sso\.ya\.ru|sso\.yandex\.(ru|com|by|kz|ua)|oauth\.telegram\.org|id\.sber\.ru|login\.sber\.ru|github\.com|gitlab\.com|facebook\.com|id\.mail\.ru|account\.mail\.ru|auth\.mail\.ru|claude\.ai|anthropic\.com|claude\.com|platform\.claude\.com)$/i;
const AUTH_PATH_RE =
  /\/(oauth2?|authorize|signin|sign-in|login|log-in|auth|sso|connect|openid|callback|saml)(\/|$)/i;

function isSchaiCabinetAuthUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!/(^|\.)schai\.ru$/i.test(url.hostname)) return false;
    return /^\/(login|signup|register|auth)(\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

function isYandexAccountSyncUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!/(^|\.)(sso\.ya\.ru|sso\.yandex\.(ru|com|by|kz|ua))$/i.test(url.hostname)) {
      return false;
    }
    return /^\/(sync|push|broadcast|sessions)(\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

function isSilentOAuthUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  if (isYandexAccountSyncUrl(raw)) return true;
  if (/https?:\/\/[a-p]{32}\.chromiumapp\.org(?:[/?#]|$)/i.test(raw)) return true;
  if (/chrome-extension:\/\/[a-p]{32}\/oauth_callback\.html/i.test(raw)) return true;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!/\/oauth\/authorize/i.test(url.pathname)) return false;
    return url.searchParams.get('prompt') === 'none';
  } catch {
    return /[?&]prompt=none(?:&|$)/i.test(raw) && /oauth\/authorize/i.test(raw);
  }
}

function isLikelyAuthUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  // Cabinet login is a normal tab, not an OAuth popup.
  if (isSchaiCabinetAuthUrl(raw)) return false;
  // window.open('') / about:blank then navigate — keep the popup visible.
  if (/^about:blank\b/i.test(raw)) return true;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (AUTH_HOST_RE.test(url.hostname)) return true;
    if (AUTH_PATH_RE.test(url.pathname)) return true;
    return /[?&](client_id|response_type|redirect_uri|code_challenge|samlrequest)=/i.test(
      url.search
    );
  } catch {
    return false;
  }
}

function shouldHijackRedirectToNewTab(fromUrl, toUrl, redirectChainUntil, now = Date.now()) {
  if (!redirectChainUntil || now > Number(redirectChainUntil)) return false;
  if (isLikelyAuthUrl(fromUrl) || isLikelyAuthUrl(toUrl)) return false;
  if (isYandexAccountSyncUrl(fromUrl) || isYandexAccountSyncUrl(toUrl)) return false;
  if (isPaymentFlowUrl(fromUrl) || isPaymentFlowUrl(toUrl)) return false;
  return isCrossOriginNavigation(fromUrl, toUrl);
}

function windowOpenLooksLikeSizedPopup(details) {
  return /\b(width|height|left|top)=/i.test(String(details?.features || ''));
}

const OAUTH_WINDOW_PATH_RE = /\/(oauth2?|authorize|sso|openid|saml|callback|gsi)(\/|$)/i;
const GOOGLE_GSI_PATH_RE = /^\/gsi\//i;
const OAUTH_WINDOW_QUERY_RE =
  /[?&](client_id|response_type|redirect_uri|code_challenge|samlrequest)=/i;

/**
 * Narrower than isLikelyAuthUrl. github.com / facebook.com / /login pages are
 * normal sites when opened from search (target=_blank). Treating the whole
 * AUTH_HOST list as "must adopt guest" made those tabs die with the search tab.
 */
function isOAuthWindowOpenUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  if (isSchaiCabinetAuthUrl(raw)) return false;
  if (isSilentOAuthUrl(raw)) return true;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (OAUTH_WINDOW_QUERY_RE.test(url.search)) return true;
    if (AUTH_HOST_RE.test(url.hostname) && OAUTH_WINDOW_PATH_RE.test(url.pathname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Guest WebContents from window.open die with the opener in Electron.
 * Adopt the guest only when the site needs a real popup (OAuth authorize,
 * about:blank then navigate, sized window.open). Search results / target=_blank
 * / github.com and other AUTH_HOST pages must become an independent tab.
 */
function isGoogleGsiPopupUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!/(^|\.)accounts\.google\.com$/i.test(url.hostname)) return false;
    return GOOGLE_GSI_PATH_RE.test(url.pathname);
  } catch {
    return false;
  }
}

function shouldAdoptWindowOpenGuest(details) {
  const target = String(details?.url || '').trim() || 'about:blank';
  // Account switch on music.yandex.ru / mail / disk must stay in the opener tab.
  if (isYandexAccountSyncUrl(target)) return false;
  if (isGoogleGsiPopupUrl(target)) return true;
  if (/^about:blank\b/i.test(target)) return true;
  if (windowOpenLooksLikeSizedPopup(details)) return true;
  return isOAuthWindowOpenUrl(target);
}

function isGoogleAccountUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return /(^|\.)(accounts\.google\.com|accounts\.youtube\.com)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Unified window.open policy for checkout + OAuth.
 *
 * - same-tab: payment POST/redirect chains (Digiseller, acquirers)
 * - popup: OAuth / GSI / sized 3DS wallet popups (needs window.opener)
 * - new-tab: ordinary target=_blank links
 * - yandex-sync: fold into opener tab
 * - deny: unsupported schemes
 */
function resolveWindowOpenPolicy(details) {
  const target = String(details?.url || '').trim() || 'about:blank';

  if (isYandexAccountSyncUrl(target)) return 'yandex-sync';
  if (isSchaiCabinetAuthUrl(target)) return 'new-tab';

  if (isPaymentFlowUrl(target)) {
    if (windowOpenLooksLikeSizedPopup(details)) return 'popup';
    return 'same-tab';
  }

  if (shouldAdoptWindowOpenGuest(details)) return 'popup';
  if (isGoogleAccountUrl(target)) return 'popup';

  let protocol = 'about:';
  try {
    protocol = new URL(target).protocol;
  } catch {
    return /^about:blank\b/i.test(target) ? 'popup' : 'deny';
  }

  if (!['http:', 'https:', 'about:'].includes(protocol)) return 'deny';
  if (protocol === 'about:') return 'popup';
  return 'new-tab';
}

module.exports = {
  USER_GESTURE_WINDOW_MS,
  REDIRECT_CHAIN_WINDOW_MS,
  originOf,
  isCrossOriginNavigation,
  hasRecentUserGesture,
  shouldOpenClickNavigationInNewTab,
  shouldHijackRedirectToNewTab,
  shouldAdoptWindowOpenGuest,
  windowOpenLooksLikeSizedPopup,
  isOAuthWindowOpenUrl,
  isLikelyAuthUrl,
  isSilentOAuthUrl,
  isYandexAccountSyncUrl,
  isSchaiCabinetAuthUrl,
  isDigisellerHost,
  isPaymentFlowUrl,
  isGoogleGsiPopupUrl,
  isGoogleAccountUrl,
  resolveWindowOpenPolicy,
};
