'use strict';

/**
 * Isolated preload for website tabs (normal / Mask / Incognito).
 * Page JS cannot reach ipcRenderer. Chrome Web Store gets a narrow
 * window.schaiCws.request — page postMessage never arrives in this world.
 * Never expose window.schaiBrowser here — that API is only on the agent
 * panel preload (schai.ru in the sidebar / schai://agent). Regular tabs
 * may expose window.schaiDesktop so schai.ru can offer the tab skill
 * without giving page-control APIs to ordinary site pages.
 * Captures login credentials for save prompts and fills saved passwords.
 * Mask fingerprint (optional) arrives via --schai-mask=<base64 json>.
 */
const { ipcRenderer, webFrame, contextBridge } = require('electron');
const {
  classifyPasswordFields,
  mergeCapturedCredentials,
  looksLikeUsernameField,
  looksLikeSearchField,
  FORM_ROOT_SELECTOR,
} = require('./password-form');
const { detectPageLanguage } = require('./page-lang');
const { usesNativePageFind } = require('./browser-shortcuts');

const OFFER_COOLDOWN_MS = 2500;
const AUTOFILL_PROBE_COOLDOWN_MS = 1200;
const TYPED_TTL_MS = 45000;
let lastOfferKey = '';
let lastOfferAt = 0;
let lastAutofillProbeAt = 0;
let lastAutofillProbeKey = '';
let autofilledFor = '';
let lastTyped = { username: '', password: '', formType: 'login', at: 0 };
let pendingFillCred = null;
let pendingFillUntil = 0;

function isOverlayNativeInput(el) {
  if (!el) return false;
  try {
    if (
      el.closest?.(
        '[data-testid="stTextInput"], [data-testid="stForm"], [data-testid="stElementContainer"], [data-baseweb]'
      )
    ) {
      return true;
    }
  } catch (_) {
    /* ignore */
  }
  return String(el.type || '').toLowerCase() === 'password';
}

function isOnScreen(el) {
  if (!el || el.disabled) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') {
    return false;
  }
  if (style.opacity === '0') {
    // Streamlit / BaseWeb paints a styled overlay and leaves the native
    // input at opacity 0. Empty login fields must still be found for autofill.
    const type = String(el.type || '').toLowerCase();
    if (!isOverlayNativeInput(el) && type !== 'password' && type !== 'email' && type !== 'text') {
      return false;
    }
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  // Off-screen honeypots / cloned signup forms must not steal the login field.
  if (rect.right < -40 || rect.bottom < -40 || rect.left > (window.innerWidth || 0) + 40) {
    return false;
  }
  return true;
}

function isInViewport(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight || 0;
  const vw = window.innerWidth || 0;
  return rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw;
}

function isVisible(el) {
  if (!isOnScreen(el)) return false;
  if (el.readOnly && !isOverlayNativeInput(el)) return false;
  return true;
}

function fieldBounds(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
    bottom: Math.round(r.bottom),
  };
}

function looksLikeSearch(el) {
  if (!el) return false;
  let inSearchLandmark = false;
  let role = '';
  let className = '';
  try {
    role = el.getAttribute('role') || '';
    className = String(el.className || '');
    inSearchLandmark = !!el.closest?.(
      'form[role="search"], [role="search"], [data-testid*="search" i], .mini-suggest, .search3, [class*="search3"], [class*="mini-suggest"]'
    );
  } catch (_) {
    /* ignore */
  }
  return looksLikeSearchField({
    autocomplete: el.autocomplete,
    name: el.name,
    id: el.id,
    type: el.type,
    role,
    ariaLabel: el.getAttribute?.('aria-label') || '',
    placeholder: el.placeholder || '',
    label: '',
    className,
    inSearchLandmark,
  });
}

function isUsernameCandidate(el, passEl) {
  if (!el || el === passEl) return false;
  const type = String(el.type || 'text').toLowerCase();
  if (
    type === 'password' ||
    type === 'hidden' ||
    type === 'submit' ||
    type === 'button' ||
    type === 'checkbox' ||
    type === 'radio' ||
    type === 'file' ||
    type === 'range' ||
    type === 'color'
  ) {
    return false;
  }
  if (looksLikeSearch(el)) return false;
  return isOnScreen(el);
}

function pickPasswordField(passFields) {
  if (!passFields.length) return { passEl: null, formType: 'login' };
  const picked = classifyPasswordFields(
    passFields.map((el) => ({
      autocomplete: el.autocomplete,
      name: el.name,
      id: el.id,
    }))
  );
  return {
    passEl: passFields[picked.index] || passFields[0] || null,
    formType: picked.formType || 'login',
  };
}

function setNativeValue(el, value) {
  if (!el) return;
  // Walk the element's own prototype (page realm). Isolated-world
  // HTMLInputElement.prototype.set does not update Streamlit / BaseWeb.
  let proto = Object.getPrototypeOf(el);
  let setter = null;
  while (proto) {
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) {
      setter = desc.set;
      break;
    }
    proto = Object.getPrototypeOf(proto);
  }
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  try {
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertReplacementText',
        data: String(value || ''),
      })
    );
  } catch (_) {
    /* older */
  }
}

function formRootFor(el) {
  if (!el) return null;
  if (el.form) return el.form;
  const marked = el.closest && el.closest(FORM_ROOT_SELECTOR);
  if (marked) return marked;
  let node = el.parentElement;
  let fallback = null;
  while (node && node !== document.body && node !== document.documentElement) {
    const passes = [...node.querySelectorAll('input[type="password"]')].filter(isVisible);
    if (passes.length >= 1) {
      fallback = node;
      const parent = node.parentElement;
      if (parent && parent !== document.documentElement) {
        const parentPasses = [...parent.querySelectorAll('input[type="password"]')].filter(
          isVisible
        );
        if (parentPasses.length > passes.length) return node;
      }
    }
    node = node.parentElement;
  }
  return fallback;
}

function nearbyWidgetLabel(el) {
  try {
    const wrap = el.closest?.(
      '[data-testid="stTextInput"], [data-testid="stElementContainer"], [data-testid="stForm"]'
    );
    const lab = wrap && wrap.querySelector('[data-testid="stWidgetLabel"], label');
    if (lab) return String(lab.textContent || '').trim();
  } catch (_) {
    /* ignore */
  }
  return '';
}

function fieldMeta(el) {
  let label = '';
  try {
    label = el.labels && el.labels[0] ? el.labels[0].textContent || '' : '';
  } catch (_) {
    label = '';
  }
  return {
    autocomplete: el.autocomplete,
    name: el.name,
    id: el.id,
    type: el.type,
    ariaLabel: el.getAttribute('aria-label') || '',
    placeholder: el.placeholder || '',
    label: label || nearbyWidgetLabel(el),
  };
}

function findUserEl(searchRoot, passEl) {
  const userSelectors = [
    'input[autocomplete="username"]',
    'input[autocomplete="email"]',
    'input[type="email"]',
    'input[name*="user" i]',
    'input[name*="login" i]',
    'input[name*="email" i]',
    'input[id*="user" i]',
    'input[id*="login" i]',
    'input[id*="email" i]',
    'input[aria-label*="логин" i]',
    'input[aria-label*="login" i]',
    'input[aria-label*="user" i]',
    'input[aria-label*="email" i]',
    'input[aria-label*="почт" i]',
    'input[placeholder*="логин" i]',
    'input[placeholder*="login" i]',
    'input[placeholder*="email" i]',
  ];
  if (passEl) {
    userSelectors.push('input[type="email"]');
  }
  for (const sel of userSelectors) {
    let candidates;
    try {
      candidates = [...searchRoot.querySelectorAll(sel)];
    } catch {
      continue;
    }
    const userEl = candidates.find((el) => isUsernameCandidate(el, passEl));
    if (userEl) return userEl;
  }
  try {
    const hinted = [...searchRoot.querySelectorAll('input')].find((el) => {
      if (!isUsernameCandidate(el, passEl)) return false;
      return looksLikeUsernameField(fieldMeta(el));
    });
    if (hinted) return hinted;
  } catch (_) {
    /* ignore */
  }
  return null;
}

function inputBeforePassword(passEl) {
  if (!passEl) return null;
  const root = formRootFor(passEl) || passEl.form;
  if (!root || !root.querySelectorAll) return null;
  const inputs = [...root.querySelectorAll('input')];
  const index = inputs.indexOf(passEl);
  if (index <= 0) return null;
  for (let i = index - 1; i >= 0; i -= 1) {
    const el = inputs[i];
    const type = String(el.type || 'text').toLowerCase();
    if (type === 'hidden' || type === 'password' || type === 'submit' || type === 'button') continue;
    if (looksLikeSearch(el) || !isUsernameCandidate(el, passEl)) return null;
    if (type === 'text' || type === 'email' || type === '') return el;
  }
  return null;
}

function fieldsFromPasswords(passFields, form) {
  const { passEl, formType } = pickPasswordField(passFields);
  if (!passEl) return null;
  const searchRoot = form || passEl.form || formRootFor(passEl) || passEl.parentElement || document;
  return {
    userEl: findUserEl(searchRoot, passEl) || inputBeforePassword(passEl),
    passEl,
    form: form || passEl.form || null,
    formType,
  };
}

function findUsernameOnlyFields(root) {
  const scope = root || document;
  let userEl = null;
  try {
    userEl = [...scope.querySelectorAll('input')].find((el) => {
      if (!isUsernameCandidate(el, null)) return false;
      return looksLikeUsernameField(fieldMeta(el));
    });
  } catch (_) {
    userEl = findUserEl(scope, null);
  }
  if (!userEl) return null;
  return {
    userEl,
    passEl: null,
    form: userEl.form || formRootFor(userEl),
    formType: 'username',
  };
}

function nearestPassword(hintEl, passFields) {
  if (!hintEl || !passFields.length) return null;
  if (hintEl.matches?.('input[type="password"]') && passFields.includes(hintEl)) return hintEl;
  const hr = hintEl.getBoundingClientRect();
  let best = null;
  let bestDist = Infinity;
  for (const el of passFields) {
    const r = el.getBoundingClientRect();
    const dist = Math.abs(r.top - hr.top) + Math.abs(r.left - hr.left);
    if (dist < bestDist) {
      bestDist = dist;
      best = el;
    }
  }
  return best;
}

function findLoginFields(scope, hintEl) {
  const root = scope || document;
  const allPass = [...root.querySelectorAll('input[type="password"]')].filter(isVisible);
  if (hintEl && looksLikeSearch(hintEl)) hintEl = null;
  if (hintEl) {
    const filled = allPass.filter((el) => el.value);
    const nearest = nearestPassword(hintEl, filled.length ? filled : allPass);
    const form = formRootFor(nearest || hintEl);
    const scoped = form
      ? allPass.filter((el) => formRootFor(el) === form)
      : nearest
        ? [nearest]
        : [];
    if (nearest && !scoped.includes(nearest)) scoped.unshift(nearest);
    if (scoped.length) {
      const picked = pickPasswordField(scoped);
      // User typed/clicked next to a login field — do not steal from new-password.
      if (
        nearest &&
        picked.formType !== 'login' &&
        nearest.value &&
        nearest !== picked.passEl
      ) {
        return fieldsFromPasswords([nearest], form);
      }
      return fieldsFromPasswords(scoped, form);
    }
  }
  if (!allPass.length) return null;

  const groups = new Map();
  for (const el of allPass) {
    const form = formRootFor(el) || root;
    if (!groups.has(form)) groups.set(form, []);
    groups.get(form).push(el);
  }
  const candidates = [];
  for (const [form, passFields] of groups) {
    const fields = fieldsFromPasswords(passFields, form === root ? null : form);
    if (fields) candidates.push(fields);
  }
  const inView = (f) => f.passEl && isInViewport(f.passEl);
  const loginLike = candidates.filter((f) => f.formType === 'login');
  return (
    loginLike.find(inView) ||
    loginLike[0] ||
    candidates.find(inView) ||
    candidates[0] ||
    null
  );
}

function readCredentials(fields) {
  if (!fields || !fields.passEl) return null;
  const password = String(fields.passEl.value || '');
  if (!password || password.length < 1 || password.length > 512) return null;
  const username = String(fields.userEl?.value || '').trim().slice(0, 320);
  return { username, password, formType: fields.formType || 'login' };
}

function findStreamlitPassword() {
  try {
    return (
      document.querySelector('input[type="password"]') ||
      document.querySelector(
        '[data-testid="stForm"] input[autocomplete="new-password"], [data-testid="stForm"] input[autocomplete="current-password"]'
      )
    );
  } catch (_) {
    return document.querySelector('input[type="password"]');
  }
}

function findStreamlitLoginFields() {
  const pass = findStreamlitPassword();
  const labeled = [...document.querySelectorAll('input')].find((el) => {
    if (!el || el === pass) return false;
    const type = String(el.type || 'text').toLowerCase();
    if (type === 'password' || type === 'hidden' || type === 'submit') return false;
    if (looksLikeSearch(el)) return false;
    const meta = `${el.id} ${el.getAttribute('aria-label') || ''} ${nearbyWidgetLabel(el)}`;
    return /логин|login|user|email|почт/i.test(meta);
  });
  const user = labeled || inputBeforePassword(pass);
  if (!pass && !user) return null;
  return { userEl: user || null, passEl: pass || null, formType: 'login' };
}

function pageHasLoginForm() {
  try {
    if (document.querySelector('input[type="password"]')) return true;
    if (findStreamlitPassword()) return true;
    if (document.querySelector('input[aria-label="Пароль"], input[aria-label="Логин"]')) return true;
  } catch (_) {
    /* ignore */
  }
  return false;
}

function applyCredentials(cred) {
  if (!cred || (!cred.password && !cred.username)) return false;
  const fields = findLoginFields(document) || findStreamlitLoginFields();
  if (!fields?.passEl && !fields?.userEl) return false;
  if (fields.userEl && looksLikeSearch(fields.userEl)) fields.userEl = null;
  if (fields.passEl && String(fields.passEl.type || '').toLowerCase() !== 'password') {
    fields.passEl = null;
  }
  if (!fields.passEl && !fields.userEl) return false;
  if (cred.username && fields.userEl) {
    setNativeValue(fields.userEl, cred.username);
  }
  if (cred.password && fields.passEl) {
    setNativeValue(fields.passEl, cred.password);
    try {
      fields.passEl.focus({ preventScroll: true });
    } catch (_) {
      /* ignore */
    }
  } else if (fields.userEl) {
    try {
      fields.userEl.focus({ preventScroll: true });
    } catch (_) {
      /* ignore */
    }
  } else {
    return false;
  }
  autofilledFor = location.origin + location.pathname;
  pendingFillCred = {
    username: cred.username || '',
    password: cred.password || '',
  };
  pendingFillUntil = Date.now() + 10000;
  return true;
}

function reapplyFillIfCleared() {
  if (!pendingFillCred || Date.now() > pendingFillUntil) return;
  const fields = findLoginFields(document) || findStreamlitLoginFields();
  if (!fields?.passEl || String(fields.passEl.type || '').toLowerCase() !== 'password') return;
  if (fields.passEl.value) return;
  if (looksLikeSearch(fields.userEl)) fields.userEl = null;
  applyCredentials(pendingFillCred);
}

function rememberTyped(fields) {
  if (!fields) return;
  if (fields.userEl && String(fields.userEl.value || '').trim()) {
    lastTyped.username = String(fields.userEl.value || '').trim().slice(0, 320);
    lastTyped.at = Date.now();
  }
  const cred = readCredentials(fields);
  if (!cred) return;
  lastTyped.username = cred.username || lastTyped.username;
  lastTyped.password = cred.password;
  lastTyped.formType = cred.formType || 'login';
  lastTyped.at = Date.now();
}

function typedFallback() {
  if (!lastTyped.password || Date.now() - lastTyped.at > TYPED_TTL_MS) return null;
  return {
    username: lastTyped.username || '',
    password: lastTyped.password,
    formType: lastTyped.formType || 'login',
  };
}

async function offerSaveCred(cred) {
  if (!cred || !cred.password) return;
  const key = `${location.origin}\0${cred.username || ''}\0${cred.password}`;
  const now = Date.now();
  if (key === lastOfferKey && now - lastOfferAt < OFFER_COOLDOWN_MS) return;
  lastOfferKey = key;
  lastOfferAt = now;
  const payload = {
    username: cred.username || '',
    password: cred.password,
    formType: cred.formType || 'login',
  };
  // send first: Streamlit rerun / navigation can kill invoke mid-flight.
  try {
    ipcRenderer.send('schai:pw-offer', payload);
  } catch (_) {
    /* ignore */
  }
  try {
    await ipcRenderer.invoke('schai:pw-offer', payload);
  } catch (_) {
    /* ignore */
  }
}

async function offerSave(fields, snapshot) {
  rememberTyped(fields);
  const live = readCredentials(fields);
  const cred = mergeCapturedCredentials(live, snapshot || typedFallback());
  if (cred) await offerSaveCred(cred);
}

async function probeAutofill({ force = false } = {}) {
  if (!location.href.startsWith('http:') && !location.href.startsWith('https:')) return;
  const focused = document.activeElement;
  if (focused && String(focused.tagName || '').toUpperCase() === 'INPUT' && looksLikeSearch(focused)) {
    return;
  }
  let fields = findLoginFields(document) || findStreamlitLoginFields();
  if (!fields?.passEl && !fields?.userEl) {
    const pass = findStreamlitPassword();
    if (!pass || !isVisible(pass)) return;
    fields = { passEl: pass, userEl: null, formType: 'login' };
  }
  if (!fields.passEl) {
    if (
      !focused ||
      focused.tagName !== 'INPUT' ||
      looksLikeSearch(focused) ||
      !looksLikeUsernameField(fieldMeta(focused))
    ) {
      return;
    }
    fields = { userEl: focused, passEl: null, formType: 'username' };
  }
  if (fields.userEl && looksLikeSearch(fields.userEl)) fields.userEl = null;
  if (fields.passEl?.value) return;
  if (!fields.passEl && fields.userEl?.value) return;

  const key = location.origin + location.pathname;
  const now = Date.now();
  if (
    !force &&
    key === lastAutofillProbeKey &&
    now - lastAutofillProbeAt < AUTOFILL_PROBE_COOLDOWN_MS
  ) {
    return;
  }
  if (!force && autofilledFor === key && fields.passEl?.value) return;

  if (!force) {
    lastAutofillProbeKey = key;
    lastAutofillProbeAt = now;
  }

  // Chrome bar only — do not pin a dropdown to the focused field.
  const payload = {
    bounds: null,
    username: String(fields.userEl?.value || '').trim(),
    hasLoginForm: true,
  };
  // send first: invoke can die on Streamlit remount / isolated-world focus.
  try {
    ipcRenderer.send('schai:pw-autofill', payload);
  } catch (_) {
    /* ignore */
  }
  try {
    await ipcRenderer.invoke('schai:pw-autofill', payload);
  } catch (_) {
    /* ignore */
  }
}

function fieldsForSubmit(target) {
  const hint = target && target.nodeType === 1 ? target : null;
  const form = hint && hint.closest ? hint.closest(FORM_ROOT_SELECTOR) : null;
  return findLoginFields(form || document, hint) || findLoginFields(document);
}

function onPossibleSubmit(target) {
  const fields = fieldsForSubmit(target);
  rememberTyped(fields);
  const snapshot = mergeCapturedCredentials(readCredentials(fields), typedFallback());
  if (snapshot) void offerSaveCred(snapshot);
  // Later read wins only if it still has a password (JS filled on submit).
  // Streamlit remounts and clears .value — keep the snapshot in that case.
  setTimeout(() => {
    const laterFields = fieldsForSubmit(target) || fields;
    void offerSave(laterFields, snapshot);
  }, 0);
}

function isIgnoreSaveControl(el) {
  const label = `${el.textContent || ''} ${el.getAttribute?.('aria-label') || ''} ${el.name || ''} ${el.id || ''} ${el.title || ''}`;
  return /forgot|reset|show.?pass|hide.?pass|toggle.?pass|глаз|показать парол|забыл/i.test(label);
}

function pageOwnsFind() {
  // Google Docs keeps the caret in an about:blank iframe, so the frame's own
  // location is not docs.google.com. The top document URL is.
  const urls = [];
  const push = (value) => {
    const url = String(value || '');
    if (url) urls.push(url);
  };
  try {
    push(location.href);
  } catch (_) {
    /* ignore */
  }
  try {
    if (window.top && window.top !== window) push(window.top.location.href);
  } catch (_) {
    /* cross-origin parent */
  }
  try {
    if (window.parent && window.parent !== window) push(window.parent.location.href);
  } catch (_) {
    /* cross-origin parent */
  }
  return urls.some((url) => usesNativePageFind(url));
}

function installListeners() {
  // Context menu is handled in main via webContents 'context-menu'
  // (covers video / audio / iframes / Incognito / Mask). Do not intercept here.

  // before-input-event in the browser process is primary; this is a fallback
  // for pages that consume keyboard input in unusual editors.
  const isMac = process.platform === 'darwin';
  const hasPrimary = (e) => (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || e.altKey || !hasPrimary(e)) return;
      const key = String(e.key || '').toLowerCase();
      const code = String(e.code || '');
      if (e.shiftKey && key === 'n') {
        e.preventDefault();
        e.stopImmediatePropagation();
        void ipcRenderer.invoke('schai:page-new-incognito').catch(() => {});
        return;
      }
      // Docs/Sheets/Slides render text on a canvas. stopImmediatePropagation
      // here runs in the isolated world and drops the shortcut before the
      // page can open its own find box, so Schai search sees an empty DOM.
      const findOpen = !e.shiftKey && (key === 'f' || code === 'KeyF');
      const findNav = key === 'g' || code === 'KeyG';
      if ((findOpen || findNav) && pageOwnsFind()) return;
      if (!e.shiftKey && key === 'f') {
        e.preventDefault();
        e.stopImmediatePropagation();
        void ipcRenderer.invoke('schai:page-find', 'open').catch(() => {});
        return;
      }
      if (!e.shiftKey && key === 'g') {
        e.preventDefault();
        e.stopImmediatePropagation();
        void ipcRenderer.invoke('schai:page-find', 'next').catch(() => {});
        return;
      }
      if (e.shiftKey && key === 'g') {
        e.preventDefault();
        e.stopImmediatePropagation();
        void ipcRenderer.invoke('schai:page-find', 'prev').catch(() => {});
      }
    },
    true
  );

  document.addEventListener(
    'submit',
    (e) => {
      onPossibleSubmit(e.target);
      const fields = findLoginFields(e.target || document, e.target);
      if (fields?.passEl?.value) {
        void ipcRenderer
          .invoke('schai:login-attempt', { url: location.href })
          .catch(() => {});
      }
    },
    true
  );

  const onLoginControl = (target) => {
    if (!target || !target.closest) return;
    const btn = target.closest(
      'button, input[type="submit"], input[type="button"], input[type="image"], [role="button"]'
    );
    if (!btn || isIgnoreSaveControl(btn)) return;
    const fields = fieldsForSubmit(btn);
    const root = btn.closest(FORM_ROOT_SELECTOR);
    if (root) {
      if (fields?.passEl && !root.contains(fields.passEl)) return;
    } else {
      const label = `${btn.textContent || ''} ${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('data-testid') || ''}`;
      if (!/войти|вход|login|sign[\s-]*in|log[\s-]*in|submit|далее|continue|formsubmit/i.test(label)) {
        return;
      }
    }
    onPossibleSubmit(btn);
  };

  document.addEventListener(
    'pointerdown',
    (e) => {
      onLoginControl(e.target);
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      onLoginControl(e.target);
    },
    true
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter') return;
      const t = e.target;
      if (!t || t.tagName !== 'INPUT') return;
      onPossibleSubmit(t);
    },
    true
  );

  document.addEventListener(
    'focusin',
    (e) => {
      const t = e.target;
      if (!t || String(t.tagName || '').toUpperCase() !== 'INPUT') return;
      if (looksLikeSearch(t)) return;
      const type = (t.type || '').toLowerCase();
      if (type !== 'password' && type !== 'email' && type !== 'text' && type !== '') return;
      if (
        type !== 'password' &&
        type !== 'email' &&
        !looksLikeUsernameField(fieldMeta(t)) &&
        !formRootFor(t)?.querySelector?.('input[type="password"]')
      ) {
        return;
      }
      const empty = !String(t.value || '').trim();
      void probeAutofill({ force: empty });
    },
    true
  );

  document.addEventListener(
    'input',
    (e) => {
      const t = e.target;
      if (!t || String(t.tagName || '').toUpperCase() !== 'INPUT') return;
      if (looksLikeSearch(t)) return;
      const type = (t.type || '').toLowerCase();
      if (type !== 'password' && type !== 'email' && type !== 'text' && type !== '') return;
      const fields = findLoginFields(t.form || t.closest?.(FORM_ROOT_SELECTOR) || document, t);
      if (fields) rememberTyped(fields);
      if (type === 'password' && t.value) return;
      if (
        type !== 'password' &&
        type !== 'email' &&
        !looksLikeUsernameField(fieldMeta(t)) &&
        !fields?.passEl
      ) {
        return;
      }
      void probeAutofill({ force: false });
    },
    true
  );

  window.addEventListener('pagehide', () => {
    const fields = findLoginFields(document);
    void offerSave(fields, typedFallback());
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    const fields = findLoginFields(document);
    void offerSave(fields, typedFallback());
  });

  ipcRenderer.on('schai:pw-do-fill', (_e, cred) => {
    applyCredentials(cred || {});
  });

  ipcRenderer.on('schai:pw-retry-autofill', () => {
    autofilledFor = '';
    lastAutofillProbeAt = 0;
    void probeAutofill({ force: true });
  });
}

function readMaskProfile() {
  const arg = (process.argv || []).find((item) => String(item).startsWith('--schai-mask='));
  if (!arg) return null;
  try {
    const raw = String(arg).slice('--schai-mask='.length);
    return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function injectMaskStealth(profile) {
  if (!profile) return;
  const payload = JSON.stringify({
    fp: profile.fingerprint || null,
    chromeEmulation: !!profile.chromeEmulation,
    customUserAgent: profile.customUserAgent || '',
    chromeVersion: profile.chromeVersion || '',
    chromeBrands: profile.chromeBrands || [],
    chromeFullVersionList: profile.chromeFullVersionList || [],
    platform: profile.userAgentDataPlatform || profile.fingerprint?.userAgentDataPlatform || '',
    navigatorPlatform: profile.navigatorPlatform || profile.fingerprint?.platform || '',
    platformVersion: profile.platformVersion || '15.3.1',
    architecture: profile.architecture || '',
  });
  const source = `(() => {
    const cfg = ${payload};
    const fp = cfg.fp;
    const hide = (obj, prop, value) => {
      try {
        Object.defineProperty(obj, prop, {
          get: () => value,
          configurable: true,
        });
        return true;
      } catch (_) {
        return false;
      }
    };

    if (cfg.chromeEmulation) {
    try {
      if (!window.chrome) window.chrome = {};
      if (!window.chrome.runtime) window.chrome.runtime = {};
      if (typeof window.chrome.csi !== 'function') window.chrome.csi = function () { return {}; };
      if (typeof window.chrome.loadTimes !== 'function') window.chrome.loadTimes = function () { return {}; };
      if (!window.chrome.app) window.chrome.app = { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' } };
    } catch (_) {}

    try {
      const ua = String(cfg.customUserAgent || navigator.userAgent || '')
        .replace(/\\sElectron\\/[\\d.]+/gi, '')
        .replace(/\\sSchaiBrowser\\/[\\d.]+/gi, '')
        .replace(/\\sSchai\\/[\\d.]+/gi, '');
      hide(Navigator.prototype, 'userAgent', ua);
      hide(Navigator.prototype, 'appVersion', ua.replace(/^Mozilla\\//, ''));
      hide(Navigator.prototype, 'vendor', 'Google Inc.');
      hide(Navigator.prototype, 'vendorSub', '');
      hide(Navigator.prototype, 'productSub', '20030107');
      if (cfg.navigatorPlatform) hide(Navigator.prototype, 'platform', cfg.navigatorPlatform);
    } catch (_) {}

    try {
      const brands = Array.isArray(cfg.chromeBrands) && cfg.chromeBrands.length
        ? cfg.chromeBrands
        : [
            { brand: 'Not(A:Brand', version: '8' },
            { brand: 'Chromium', version: String(cfg.chromeVersion || '0').split('.')[0] },
            { brand: 'Google Chrome', version: String(cfg.chromeVersion || '0').split('.')[0] },
          ];
      const fullVersionList = Array.isArray(cfg.chromeFullVersionList) && cfg.chromeFullVersionList.length
        ? cfg.chromeFullVersionList
        : brands.map((b) => ({
            brand: b.brand,
            version: b.brand.includes('Not') ? '10.0.0.0' : (cfg.chromeVersion || b.version),
          }));
      const uaData = {
        brands,
        mobile: false,
        platform: cfg.platform || 'macOS',
        getHighEntropyValues: function (hints) {
          const values = {
            brands: brands,
            mobile: false,
            platform: cfg.platform || 'macOS',
            platformVersion: cfg.platformVersion || '15.3.1',
            architecture: cfg.architecture || 'arm',
            bitness: '64',
            model: '',
            uaFullVersion: cfg.chromeVersion || '',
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
          return { brands: brands, mobile: false, platform: cfg.platform || 'macOS' };
        },
      };
      hide(Navigator.prototype, 'userAgentData', uaData);
      try { hide(navigator, 'userAgentData', uaData); } catch (_) {}
    } catch (_) {}
    }

    try {
      const mkPlugin = (name) => ({
        name: name,
        filename: 'internal-pdf-viewer',
        description: 'Portable Document Format',
        length: 1,
        0: { type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format', enabledPlugin: null },
      });
      const list = [
        mkPlugin('PDF Viewer'),
        mkPlugin('Chrome PDF Viewer'),
        mkPlugin('Chromium PDF Viewer'),
        mkPlugin('Microsoft Edge PDF Viewer'),
        mkPlugin('WebKit built-in PDF'),
      ];
      list.item = function (i) { return this[i] || null; };
      list.namedItem = function (n) { return this.find((p) => p.name === n) || null; };
      list.refresh = function () {};
      hide(Navigator.prototype, 'plugins', list);
      hide(Navigator.prototype, 'mimeTypes', {
        length: 2,
        0: { type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format' },
        1: { type: 'text/pdf', suffixes: 'pdf', description: 'Portable Document Format' },
        item: function (i) { return this[i] || null; },
        namedItem: function (n) { return n === 'application/pdf' ? this[0] : n === 'text/pdf' ? this[1] : null; },
      });
    } catch (_) {}

    // WebRTC / getUserMedia stay native so Meet / Zoom / Discord work.
    // Host ICE / LAN IP is already blocked by Chromium
    // (--force-webrtc-ip-handling-policy=disable_non_proxied_udp).

    if (!fp) return;

    try {
      hide(Navigator.prototype, 'hardwareConcurrency', fp.hardwareConcurrency);
      hide(Navigator.prototype, 'deviceMemory', fp.deviceMemory);
      hide(Navigator.prototype, 'platform', fp.platform);
      hide(Navigator.prototype, 'language', fp.language);
      hide(Navigator.prototype, 'languages', Object.freeze([...fp.languages]));
      hide(Navigator.prototype, 'maxTouchPoints', fp.maxTouchPoints || 0);
      hide(Navigator.prototype, 'webdriver', false);
    } catch (_) {}
    try {
      hide(Screen.prototype, 'width', fp.screen.width);
      hide(Screen.prototype, 'height', fp.screen.height);
      hide(Screen.prototype, 'availWidth', fp.screen.availWidth);
      hide(Screen.prototype, 'availHeight', fp.screen.availHeight);
      hide(Screen.prototype, 'colorDepth', fp.screen.colorDepth);
      hide(Screen.prototype, 'pixelDepth', fp.screen.pixelDepth);
    } catch (_) {}
    try {
      Date.prototype.getTimezoneOffset = function maskedOffset() {
        return fp.timezoneOffset;
      };
    } catch (_) {}
    try {
      if (fp.timeZone && Intl && Intl.DateTimeFormat) {
        const original = Intl.DateTimeFormat.prototype.resolvedOptions;
        Intl.DateTimeFormat.prototype.resolvedOptions = function maskedResolved() {
          const opts = original.apply(this, arguments);
          opts.timeZone = fp.timeZone;
          return opts;
        };
      }
    } catch (_) {}
    try {
      // Align geolocation with proxy exit (or deny so OS GPS cannot leak real city).
      const geo = fp.geo || null;
      const makePos = () => ({
        coords: {
          latitude: Number(geo.lat),
          longitude: Number(geo.lon),
          accuracy: Number(geo.accuracy) || 4000,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
        },
        timestamp: Date.now(),
      });
      const denyErr = () => {
        const err = new Error('User denied Geolocation');
        err.code = 1;
        err.PERMISSION_DENIED = 1;
        return err;
      };
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition = function (success, error) {
          if (geo && !geo.deny && Number.isFinite(Number(geo.lat)) && Number.isFinite(Number(geo.lon))) {
            if (typeof success === 'function') setTimeout(() => success(makePos()), 12);
            return;
          }
          if (typeof error === 'function') setTimeout(() => error(denyErr()), 12);
        };
        navigator.geolocation.watchPosition = function (success, error) {
          navigator.geolocation.getCurrentPosition(success, error);
          return 1;
        };
        navigator.geolocation.clearWatch = function () {};
      }
    } catch (_) {}
    try {
      const proto = WebGLRenderingContext && WebGLRenderingContext.prototype;
      if (proto && proto.getParameter) {
        const raw = proto.getParameter;
        proto.getParameter = function (param) {
          if (param === 0x9245) return fp.webglVendor;
          if (param === 0x9246) return fp.webglRenderer;
          return raw.call(this, param);
        };
      }
      const proto2 = WebGL2RenderingContext && WebGL2RenderingContext.prototype;
      if (proto2 && proto2.getParameter) {
        const raw2 = proto2.getParameter;
        proto2.getParameter = function (param) {
          if (param === 0x9245) return fp.webglVendor;
          if (param === 0x9246) return fp.webglRenderer;
          return raw2.call(this, param);
        };
      }
    } catch (_) {}
    try {
      const toDataURL = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        try {
          const ctx = this.getContext('2d');
          if (ctx && this.width && this.height) {
            const n = Number(fp.canvasNoise) || 1;
            ctx.fillStyle = 'rgba(' + (n * 11) % 255 + ',' + (n * 23) % 255 + ',0,0.01)';
            ctx.fillRect(0, 0, 1, 1);
          }
        } catch (_) {}
        return toDataURL.apply(this, args);
      };
    } catch (_) {}
  })();`;
  try {
    webFrame.executeJavaScript(source, true).catch(() => {});
  } catch (_) {
    /* ignore */
  }
}

function bootMaskFingerprint() {
  const profile = readMaskProfile();
  if (!profile) return;
  if (!profile.chromeEmulation && !profile.fingerprintEnabled) return;
  const run = () => injectMaskStealth(profile);
  run();
  document.addEventListener('DOMContentLoaded', run, { once: true });
  // Re-assert once more for late antibot scripts
  setTimeout(run, 50);
  setTimeout(run, 300);
}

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
  // On claude.ai / Google the webContents UA is already Chrome. Replacing the
  // native getter makes Cloudflare's "are you human" check spin forever.
  const nativeUa = String(navigator.userAgent || '');
  const nativeDirty = /(?:^|\s)(?:Schai|Electron)\//i.test(nativeUa);
  // claude.ai / Anthropic behind Cloudflare: never override the navigator identity —
  // the webContents already carries the honest Electron UA, and faking Chrome here makes
  // Turnstile loop forever. Keep the genuine runtime identity.
  // Owner's request: claude.ai follows the normal Chrome identity path like every other site.
  const keepNativeNavigator = chromeCompat && !nativeDirty;
  // Вход Google / Apple / Microsoft (16.10.2026): заголовки sec-ch-ua уже говорят «Google Chrome», а родной
  // navigator.userAgentData у Electron — только «Chromium». Google видит расхождение и пишет «браузер может
  // быть небезопасен». Здесь бренды для скрипта страницы подменяем ВСЕГДА (строка UA и так уже Chrome).
  // Сайты за Cloudflare (claude.ai и т.п.) не трогаем — там подмена зацикливает проверку «вы человек».
  const cloudflareGuarded =
    /(^|\.)(claude\.ai|anthropic\.com|claude\.com|cloudflare\.com|cloudflareinsights\.com|cf-assets\.com)$/i.test(host);
  const signInChromeIdentity = chromeCompat && !cloudflareGuarded;
  try {
    if (!keepNativeNavigator) {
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
    }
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
    if (!keepNativeNavigator || signInChromeIdentity) {
      hide(Navigator.prototype, 'userAgentData', uaData);
      hide(navigator, 'userAgentData', uaData);
    }
  } catch (_) {}
  try {
    const oauthPath = /^\/oauth\//i.test(String(location.pathname || ''));
    const cfPath = /^\/cdn-cgi\//i.test(String(location.pathname || ''));
    const loginPath = /^\/login\b/i.test(String(location.pathname || ''));
    // Empty chrome.runtime in the page main world is a bot signal. Real Chrome
    // only exposes csi/loadTimes/app there; runtime belongs to the extension.
    // Как у настоящего Chrome на обычной странице: csi / loadTimes / app есть, runtime — нет.
    if (signInChromeIdentity) {
      if (!window.chrome) window.chrome = {};
      if (typeof window.chrome.csi !== 'function') window.chrome.csi = function () { return {}; };
      if (typeof window.chrome.loadTimes !== 'function') window.chrome.loadTimes = function () { return {}; };
      if (!window.chrome.app) {
        window.chrome.app = {
          isInstalled: false,
          InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
          RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
        };
      }
    }
    if (!chromeCompat && !oauthPath && !cfPath && !loginPath) {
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
    }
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

/** Default / incognito tabs: JS identity matches network UA + Client Hints. */
function injectSchaiBrand() {
  if (readMaskProfile()) return;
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
  } catch (_) {
    /* older Electron */
  }
  try {
    const source = `(${applyBrandInMainWorld.toString()})(${JSON.stringify(payload)});`;
    webFrame.executeJavaScript(source, true).catch(() => {});
  } catch (_) {
    /* ignore */
  }
}

function bootSchaiBrand() {
  if (readMaskProfile()) return;
  const run = () => injectSchaiBrand();
  run();
  document.addEventListener('DOMContentLoaded', run, { once: true });
  setTimeout(run, 50);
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
    ipcRenderer.invoke('schai:ext-external-send', {
      extensionId: 'fcoeoabgfenejglbffodgkkbkcdhcgfn',
      message: { type: 'oauth_redirect', redirect_uri: url },
      origin: location.origin,
      url: location.href,
    }).catch(() => {});
  });
}

function visibleTextOf(el) {
  if (!el) return '';
  try {
    return String(el.innerText || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
  } catch {
    return '';
  }
}

function collectMetaLang() {
  try {
    const metas = document.querySelectorAll('meta');
    for (const el of metas) {
      const http = String(el.getAttribute('http-equiv') || '').trim().toLowerCase();
      const name = String(el.getAttribute('name') || '').trim().toLowerCase();
      const prop = String(el.getAttribute('property') || '').trim().toLowerCase();
      if (http === 'content-language' || name === 'language' || name === 'content-language' || prop === 'og:locale') {
        const value = String(el.getAttribute('content') || el.content || '').trim();
        if (value) return value;
      }
    }
  } catch (_) {
    /* ignore */
  }
  return '';
}

function sampleVisiblePageText() {
  const parts = [];
  const title = String(document.title || '').trim();
  if (title) parts.push(title);
  const selectors = [
    'article',
    'main',
    '[role="main"]',
    '[itemprop="articleBody"]',
    '#js-article-text',
    '.article-text',
    '.entry-content',
    '.post-content',
    '.article-body',
    '.mol-para-with-font',
    '.lesson',
    '#content',
    '.content',
  ];
  let bodyChunk = '';
  for (const sel of selectors) {
    try {
      const nodes = document.querySelectorAll(sel);
      let combined = '';
      for (const el of nodes) {
        if (!el || /^(NAV|FOOTER|ASIDE|HEADER|SCRIPT|STYLE)$/i.test(el.tagName)) continue;
        const t = visibleTextOf(el);
        if (t.length >= 40) combined += (combined ? '\n' : '') + t;
        if (combined.length >= 2800) break;
      }
      if (combined.length >= 80) {
        bodyChunk = combined;
        break;
      }
    } catch (_) {
      /* invalid selector in old documents */
    }
  }
  if (bodyChunk) {
    parts.push(bodyChunk);
  } else {
    const nodes = document.querySelectorAll('p, h1, h2');
    for (const node of nodes) {
      try {
        if (node.closest('nav, footer, aside, header')) continue;
      } catch (_) {
        /* ignore */
      }
      const t = visibleTextOf(node);
      if (t.length >= 80) parts.push(t);
      if (parts.join('\n').length >= 2800) break;
    }
  }
  const joined = parts.join('\n').trim();
  if (joined.length < 200) {
    try {
      const main = document.querySelector('[data-testid="stMain"], [role="main"], main');
      if (main) {
        const t = String(main.innerText || main.textContent || '').trim();
        if (t) return (title ? `${title}\n${t}` : t).slice(0, 4000);
      }
    } catch (_) {
      /* ignore */
    }
    return String(document.body?.innerText || document.body?.textContent || '').slice(0, 4000);
  }
  return joined.slice(0, 4000);
}

let lastPageLangKey = '';
let lastPageLangHref = '';

function reportPageLanguage({ force = false } = {}) {
  if (process.isMainFrame === false) return;
  try {
    const href = String(location.href || '');
    if (href !== lastPageLangHref) {
      lastPageLangHref = href;
      lastPageLangKey = '';
    }
    try {
      const host = String(location.hostname || '').replace(/^www\./, '').toLowerCase();
      if (host === 'schai.store' || host.endsWith('.schai.store')) {
        let hasLoginForm = false;
        try {
          hasLoginForm = pageHasLoginForm();
        } catch (_) {
          hasLoginForm = false;
        }
        const detected = { lang: 'ru', name: '', source: 'ui', foreign: false, hasLoginForm };
        const key = `${detected.lang}|${detected.foreign}|${detected.source}|${hasLoginForm ? 1 : 0}`;
        if (!force && key === lastPageLangKey) return;
        lastPageLangKey = key;
        void ipcRenderer.invoke('schai:page-lang', detected).catch(() => {});
        return;
      }
    } catch (_) {
      /* fall through to normal detect */
    }
    const htmlLang =
      document.documentElement?.lang || document.documentElement?.getAttribute('lang') || '';
    let hasLoginForm = false;
    let hasUsernameField = false;
    let streamlit = false;
    try {
      hasLoginForm = pageHasLoginForm();
      hasUsernameField = !!document.querySelector(
        'input[type="email"], input[autocomplete="username"], input[aria-label*="логин" i], input[type="text"]'
      );
      streamlit =
        !!document.querySelector('[data-testid="stApp"], [data-testid="stForm"]') ||
        /streamlit/i.test(document.title || '');
    } catch (_) {
      /* ignore */
    }
    const detected = detectPageLanguage({
      htmlLang,
      metaLang: collectMetaLang(),
      charset: document.characterSet || document.charset || '',
      sample: sampleVisiblePageText(),
      title: document.title || '',
      hasLoginForm,
      hasUsernameField,
      streamlit,
    });
    const key = `${detected.lang}|${detected.foreign}|${detected.source}|${hasLoginForm ? 1 : 0}`;
    if (!force && key === lastPageLangKey) return;
    lastPageLangKey = key;
    void ipcRenderer.invoke('schai:page-lang', { ...detected, hasLoginForm }).catch(() => {});
  } catch (_) {
    /* ignore */
  }
}

function isChromeWebStorePage() {
  try {
    const host = location.hostname.replace(/^www\./, '').toLowerCase();
    return host === 'chromewebstore.google.com' || host === 'chrome.google.com' || host.endsWith('.chrome.google.com');
  } catch {
    return false;
  }
}

function deliverCwsResult(result) {
  const payload = {
    __schaiCwsResult: true,
    __schaiCwsInstallResult: true,
    ...(result || {}),
  };
  const src =
    '(() => { const data = ' +
    JSON.stringify(payload) +
    '; try { if (typeof window.__schaiCwsOnResult === "function") window.__schaiCwsOnResult(data); } catch (e) {}' +
    ' try { window.postMessage(data, "*"); } catch (e) {} })();';
  webFrame.executeJavaScript(src, true).catch(() => {});
}

const cwsInflight = Object.create(null);

function cwsInvoke(channel, payload, action) {
  const key = `${action || 'install'}:${(payload && payload.url) || ''}`;
  if (cwsInflight[key]) return cwsInflight[key];
  const pending = ipcRenderer
    .invoke(channel, payload)
    .then((result) => {
      deliverCwsResult({ action, ...(result || {}) });
      return result;
    })
    .catch((err) => {
      const error = String((err && err.message) || err || 'Ошибка установки');
      deliverCwsResult({ action, ok: false, error });
      return { ok: false, error };
    })
    .finally(() => {
      delete cwsInflight[key];
    });
  cwsInflight[key] = pending;
  return pending;
}

function cwsRequestFromPage(action, url) {
  const payload = { url: String(url || '') };
  const act = String(action || 'install');
  if (act === 'status') return cwsInvoke('schai:cws-status', payload, 'status');
  if (act === 'open') return cwsInvoke('schai:cws-open', payload, 'open');
  if (act === 'remove') return cwsInvoke('schai:cws-remove', payload, 'remove');
  return cwsInvoke('schai:cws-install', payload, 'install');
}

function installChromeWebStoreHook() {
  if (process.isMainFrame === false) return;
  // Expose on every document. Preload often starts on about:blank before CWS
  // commits — gating on location here dropped the bridge and the click path.
  try {
    contextBridge.exposeInMainWorld('schaiCws', {
      request: (action, url) => cwsRequestFromPage(action, url),
    });
  } catch (_) {
    /* already exposed */
  }

  const inject = () => {
    if (!isChromeWebStorePage()) return;
    try {
      const { chromeStoreInjectionSource } = require('./chrome-webstore');
      webFrame.executeJavaScript(chromeStoreInjectionSource(), true).catch(() => {});
    } catch (_) {
      /* ignore */
    }
  };
  inject();
  setInterval(inject, 2000);

  let lastDomBus = '';
  const readDomBus = () => {
    try {
      const raw = document.documentElement && document.documentElement.getAttribute('data-schai-cws');
      if (!raw || raw === lastDomBus) return;
      lastDomBus = raw;
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return;
      void cwsRequestFromPage(data.action || 'install', data.url || location.href);
    } catch (_) {
      /* ignore */
    }
  };
  setInterval(readDomBus, 80);
  try {
    const mo = new MutationObserver(readDomBus);
    if (document.documentElement) {
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-schai-cws'] });
    }
  } catch (_) {
    /* ignore */
  }

  // Isolated world never sees page-world postMessage. Click here is the
  // backup if window.schaiCws is stripped; debounce avoids a double install.
  window.addEventListener(
    'click',
    (event) => {
      if (!isChromeWebStorePage()) return;
      const t = event.target;
      if (!t || !t.closest) return;
      if (t.closest('#schai-cws-remove')) {
        void cwsRequestFromPage('remove', location.href);
        return;
      }
      const btn = t.closest('#schai-cws-install');
      if (!btn) return;
      const state = btn.getAttribute('data-state') || '';
      if (state === 'busy') return;
      if (state === 'ok') void cwsRequestFromPage('open', location.href);
      else void cwsRequestFromPage('install', location.href);
    },
    true
  );
  window.addEventListener('message', (event) => {
    if (!isChromeWebStorePage()) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    const action =
      data.action ||
      (data.__schaiCwsInstall ? 'install' : '') ||
      (data.__schaiCws ? 'install' : '');
    if (!data.__schaiCws && !data.__schaiCwsInstall) return;
    if (data.__schaiCwsResult || data.__schaiCwsInstallResult) return;
    void cwsRequestFromPage(action || 'install', data.id || location.href);
  });
}

function installPageNotificationBridge() {
  if (process.isMainFrame === false) return;
  try {
    contextBridge.exposeInMainWorld('__schaiNotify', {
      show: (payload) => {
        try {
          ipcRenderer.send('schai:page-notification', payload || {});
        } catch (_) {
          /* ignore */
        }
      },
    });
  } catch (_) {
    /* already exposed */
  }
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const Orig = globalThis.Notification;
        if (!Orig || Orig.__schaiWrapped) return;
        const send = (title, options) => {
          try {
            globalThis.__schaiNotify?.show?.({
              title: String(title || ''),
              body: String((options && (options.body || options.message)) || ''),
              tag: String((options && options.tag) || ''),
              silent: !!(options && options.silent),
              url: String(globalThis.location?.href || ''),
            });
          } catch (_) {
            /* ignore */
          }
        };
        function Wrapped(title, options) {
          send(title, options || {});
          return new Orig(title, options);
        }
        Wrapped.__schaiWrapped = true;
        Object.defineProperty(Wrapped, 'permission', {
          get: () => Orig.permission,
          configurable: true,
        });
        Wrapped.requestPermission = function requestPermission(cb) {
          return Orig.requestPermission.call(Orig, cb);
        };
        try {
          Object.defineProperty(globalThis, 'Notification', {
            configurable: true,
            writable: true,
            value: Wrapped,
          });
        } catch (_) {
          try {
            globalThis.Notification = Wrapped;
          } catch {
            /* ignore */
          }
        }
      },
    });
  } catch (_) {
    /* isolated world only */
  }
}

function exposeSchaiDesktopFlag() {
  if (process.isMainFrame === false) return;
  try {
    const { exposeSchaiDesktop } = require('./schai-browser-bridge');
    exposeSchaiDesktop({ agent: false });
  } catch (_) {
    /* ignore */
  }
}

function boot() {
  bootMaskFingerprint();
  bootSchaiBrand();
  exposeSchaiDesktopFlag();
  try { require('./director/preload').exposeDirectorBridge(); } catch (_) { /* unavailable on ordinary pages */ }
  installClaudeOauthRedirectBridge();
  installListeners();
  try {
    contextBridge.exposeInMainWorld('schaiBlocked', {
      back: () => ipcRenderer.invoke('schai:blocked-back'),
      proceed: () => ipcRenderer.invoke('schai:blocked-proceed'),
    });
  } catch (_) {
    /* already exposed */
  }
  const runLang = () => reportPageLanguage({ force: false });
  const forceLang = () => reportPageLanguage({ force: true });
  if (process.isMainFrame !== false) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', runLang, { once: true });
    } else {
      runLang();
    }
    window.addEventListener('load', forceLang, { once: true });
    window.addEventListener('pagehide', () => {
      lastPageLangKey = '';
    });
    setTimeout(runLang, 400);
    setTimeout(forceLang, 1200);
    setTimeout(forceLang, 2800);
    setTimeout(forceLang, 5000);
    ipcRenderer.on('schai:reprobe-page-lang', forceLang);
  }
  installPageNotificationBridge();
  installChromeWebStoreHook();
  const runFill = () => {
    void probeAutofill({ force: false });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runFill, { once: true });
  } else {
    runFill();
  }
  // Late-rendered login forms (SPA / first Streamlit paint)
  setTimeout(runFill, 600);
  setTimeout(runFill, 1600);
  setTimeout(runFill, 3200);
  setTimeout(runFill, 5500);
  setTimeout(runFill, 9000);
  try {
    let scheduled = false;
    let passwordAppeared = false;
    const loginNode = (node) => {
      if (!node || node.nodeType !== 1) return false;
      try {
        if (node.matches?.('input[type="password"]')) {
          return true;
        }
        if (node.querySelector?.('input[type="password"]')) {
          return true;
        }
      } catch (_) {
        /* ignore */
      }
      return false;
    };
    const obs = new MutationObserver((mutations) => {
      for (const mutation of mutations || []) {
        if (mutation.type === 'attributes') {
          const t = mutation.target;
          if (
            t &&
            t.matches?.('input') &&
            (String(t.type || '').toLowerCase() === 'password')
          ) {
            passwordAppeared = true;
            break;
          }
          continue;
        }
        for (const node of mutation.addedNodes || []) {
          if (loginNode(node)) {
            passwordAppeared = true;
            break;
          }
        }
        if (passwordAppeared) break;
      }
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        const force = passwordAppeared;
        passwordAppeared = false;
        reapplyFillIfCleared();
        if (force) {
          reportPageLanguage({ force: true });
          void probeAutofill({ force: true });
          return;
        }
        if (!findLoginFields(document) && !pageHasLoginForm()) {
          return;
        }
        void probeAutofill({ force: false });
      }, 200);
    });
    if (document.documentElement) {
      obs.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['type', 'autocomplete'],
      });
    }
  } catch (_) {
    /* ignore */
  }
}

boot();
