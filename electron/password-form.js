'use strict';

/**
 * Login vs change-password vs signup — shared by page preload and smoke.
 * A single password field is always a login, even if autocomplete="new-password"
 * (sites use that to suppress the browser manager). Prefer new-password only
 * when the same form has 2+ password fields.
 *
 * Streamlit (schai.store) wraps login in a DIV[data-testid=stForm] with no
 * <form>, empty name/id (text_input_N), and autocomplete=new-password on the
 * only password field. SPA submit remounts widgets and clears .value — callers
 * must snapshot credentials at the event, then mergeCapturedCredentials() if
 * a later read comes back empty.
 */

const FORM_ROOT_SELECTOR = 'form, [role="form"], [data-testid="stForm"]';

const USERNAME_HINT =
  /user|login|email|e-?mail|логин|почт|телефон|phone|account|signin|username|ник/i;

const SEARCH_HINT =
  /search|query|\bq\b|find|suggest|smartbox|поиск|найти|запрос|искать|найдётся/i;

function normalizeAutocomplete(value) {
  const parts = String(value || '')
    .toLowerCase()
    .trim()
    .split(/\s+/);
  return parts[parts.length - 1] || '';
}

function fieldRoleFromMeta({ autocomplete, name, id } = {}) {
  const ac = normalizeAutocomplete(autocomplete);
  if (ac === 'new-password') return 'new';
  if (ac === 'current-password') return 'current';
  const nid = `${name || ''} ${id || ''}`;
  if (/\bconfirm/i.test(nid)) return 'confirm';
  if (
    /new-password|(?:^|[^a-z0-9])new[_-]?pass|(?:^|[^a-z0-9])new[_-]?pwd|password[_-]?new/i.test(
      nid
    )
  ) {
    return 'new';
  }
  if (
    /current-password|old[_-]?pass|current[_-]?pass|old[_-]?pwd|password[_-]?(?:old|current)/i.test(
      nid
    )
  ) {
    return 'current';
  }
  return 'password';
}

function classifyPasswordFields(metas) {
  const list = Array.isArray(metas) ? metas : [];
  if (!list.length) return { index: -1, formType: 'login' };
  const roles = list.map((m) => fieldRoleFromMeta(m));
  const news = [];
  const currents = [];
  const confirms = [];
  roles.forEach((role, i) => {
    if (role === 'new') news.push(i);
    else if (role === 'current') currents.push(i);
    else if (role === 'confirm') confirms.push(i);
  });

  if (list.length >= 2 && (news.length || currents.length)) {
    const fallback = roles.findIndex((r) => r !== 'current' && r !== 'confirm');
    return {
      index: news.length ? news[0] : fallback >= 0 ? fallback : list.length - 1,
      formType: 'change',
    };
  }
  if (list.length >= 2 && confirms.length) {
    const index = roles.findIndex((r) => r !== 'confirm');
    return { index: index >= 0 ? index : 0, formType: 'signup' };
  }
  const preferred = roles.findIndex((r) => r === 'current' || r === 'password');
  return { index: preferred >= 0 ? preferred : 0, formType: 'login' };
}

function looksLikeUsernameField({
  autocomplete,
  name,
  id,
  type,
  ariaLabel,
  placeholder,
  label,
} = {}) {
  const t = String(type || 'text').toLowerCase();
  if (
    t === 'password' ||
    t === 'hidden' ||
    t === 'submit' ||
    t === 'button' ||
    t === 'checkbox' ||
    t === 'radio' ||
    t === 'file'
  ) {
    return false;
  }
  const ac = normalizeAutocomplete(autocomplete);
  if (ac === 'username' || ac === 'email') return true;
  if (t === 'email') return true;
  const blob = `${name || ''} ${id || ''} ${ariaLabel || ''} ${placeholder || ''} ${label || ''} ${ac}`;
  return USERNAME_HINT.test(blob);
}

function looksLikeSearchField({
  autocomplete,
  name,
  id,
  type,
  role,
  ariaLabel,
  placeholder,
  label,
  className,
  inSearchLandmark,
} = {}) {
  const t = String(type || '').toLowerCase();
  if (t === 'search') return true;
  const r = String(role || '').toLowerCase();
  if (r === 'searchbox' || r === 'search') return true;
  if (inSearchLandmark) return true;
  const blob = `${autocomplete || ''} ${name || ''} ${id || ''} ${ariaLabel || ''} ${placeholder || ''} ${label || ''} ${className || ''}`;
  return SEARCH_HINT.test(blob);
}

/**
 * Prefer a later live read when it still has a password (JS filled on submit).
 * If the later read is empty (SPA remount / Streamlit rerun), keep the snapshot.
 */
function mergeCapturedCredentials(primary, fallback) {
  const pick = (c) => {
    const password = String((c && c.password) || '');
    if (!password) return null;
    return {
      username: String((c && c.username) || '').trim().slice(0, 320),
      password: password.slice(0, 512),
      formType: (c && c.formType) || 'login',
    };
  };
  const a = pick(primary);
  const b = pick(fallback);
  if (a && b) {
    return {
      username: a.username || b.username,
      password: a.password,
      formType: a.formType || b.formType || 'login',
    };
  }
  return a || b || null;
}

function explainPasswordOfferSkip({
  isInternal,
  incognito,
  url,
  origin,
  username,
  password,
  neverSave,
  unlocked,
  duplicate,
  classified,
} = {}) {
  if (isInternal) return 'internal';
  if (incognito) return 'incognito';
  if (!password) return 'empty-password';
  if (!origin) return String(url || '').startsWith('http:') ? 'insecure' : 'origin';
  if (neverSave) return 'never';
  if (duplicate) return 'dup';
  if (unlocked === false) return 'locked';
  const action = classified && classified.action;
  if (action === 'same') return 'same';
  if (action === 'ignore') return classified.reason || 'empty';
  return '';
}

/**
 * Live schai.store (2026-08-26): lang=en Streamlit shell, stForm, text_input_1/2,
 * Войти = stBaseButton-primaryFormSubmit. Use this to log why an offer would skip.
 */
function tracePasswordOffer(gates = {}) {
  const skip = explainPasswordOfferSkip(gates);
  return {
    skip: skip || '',
    wouldOffer: !skip,
    origin: gates.origin || '',
    username: String(gates.username || ''),
    hasPassword: !!gates.password,
    reason: skip || (gates.classified && gates.classified.action) || 'save',
  };
}

module.exports = {
  FORM_ROOT_SELECTOR,
  USERNAME_HINT,
  SEARCH_HINT,
  normalizeAutocomplete,
  fieldRoleFromMeta,
  classifyPasswordFields,
  looksLikeUsernameField,
  looksLikeSearchField,
  mergeCapturedCredentials,
  explainPasswordOfferSkip,
  tracePasswordOffer,
};
