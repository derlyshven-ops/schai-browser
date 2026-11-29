'use strict';

/**
 * Classify tab failures so chrome can offer the right dialog.
 * 405 (wrong HTTP method) is not “no internet”.
 * Adblock ERR_BLOCKED_BY_CLIENT is not “no internet”.
 */

// Chromium net_error_list.h — explicit “no network” class.
const OFFLINE_NET_CODES = new Set([
  -21, // ERR_NETWORK_CHANGED
  -104, // ERR_CONNECTION_FAILED
  -105, // ERR_NAME_NOT_RESOLVED
  -106, // ERR_INTERNET_DISCONNECTED
  -109, // ERR_ADDRESS_UNREACHABLE
  -137, // ERR_NAME_RESOLUTION_FAILED
  -138, // ERR_NETWORK_ACCESS_DENIED
]);

function isOfflineNetFailure(errorCode, errorDescription) {
  const code = Number(errorCode || 0);
  const desc = String(errorDescription || '').toLowerCase();
  // Adblock cancel / user abort — not offline.
  if (code === -20 || code === -3) return false;
  if (/blocked_by_client|err_blocked|method not allowed|405/.test(desc)) return false;
  if (OFFLINE_NET_CODES.has(code)) return true;
  return /internet.?disconnected|name.?not.?resolved|connection.?failed|network.?changed|err_internet_disconnected|err_name_not_resolved|err_network_changed|err_connection_failed|err_address_unreachable|err_name_resolution|err_network_access_denied/.test(
    desc
  );
}

function isHttp405Status(statusCode) {
  return Number(statusCode) === 405;
}

function pageLooksLike405(title, text) {
  const blob = `${title || ''} ${text || ''}`;
  return /405|method not allowed|метод не разреш|http method not allowed/i.test(blob);
}

function looksLikeCheckoutUrl(url) {
  const u = String(url || '');
  return /\/(pay|checkout|payment|order|kassa|sbp|3ds|acquir|invoice|billing|donate|purchase)(\/|\?|$)/i.test(u)
    || /(?:^|[./_-])(pay|checkout|payment|kassa|sbp|3ds)[./_-]/i.test(u);
}

module.exports = {
  OFFLINE_NET_CODES,
  isOfflineNetFailure,
  isHttp405Status,
  pageLooksLike405,
  looksLikeCheckoutUrl,
};
