'use strict';

/**
 * Fill login fields in the page world (executeJavaScript).
 * Isolated-world HTMLInputElement.prototype.value setter does not update
 * Streamlit / BaseWeb controlled inputs — Object.getPrototypeOf(el) does.
 */
function fillLoginFieldsSource() {
  return `function fillSchaiLogin(cred) {
  const user = String((cred && cred.username) || '');
  const pass = String((cred && cred.password) || '');
  function setVal(el, value) {
    if (!el) return false;
    try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
    let proto = Object.getPrototypeOf(el);
    let setter = null;
    while (proto) {
      const d = Object.getOwnPropertyDescriptor(proto, 'value');
      if (d && d.set) { setter = d.set; break; }
      proto = Object.getPrototypeOf(proto);
    }
    if (setter) setter.call(el, value);
    else el.value = value;
    try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
    try {
      el.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        inputType: 'insertReplacementText',
        data: String(value || ''),
      }));
    } catch (_) {}
    return String(el.value || '') === String(value);
  }
  function labelOf(el) {
    let t = '';
    try {
      const wrap = el.closest && el.closest('[data-testid="stTextInput"], [data-testid="stElementContainer"], [data-testid="stForm"]');
      const lab = wrap && wrap.querySelector('[data-testid="stWidgetLabel"], label');
      if (lab) t += ' ' + (lab.textContent || '');
    } catch (_) {}
    try {
      t += ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.placeholder || '') + ' ' + (el.id || '') + ' ' + (el.name || '');
    } catch (_) {}
    return t;
  }
  const inputs = Array.prototype.slice.call(document.querySelectorAll('input'));
  function isSearch(el) {
    if (!el) return false;
    const type = String(el.type || '').toLowerCase();
    if (type === 'search') return true;
    let blob = labelOf(el);
    try {
      blob += ' ' + (el.className || '') + ' ' + (el.getAttribute('role') || '') + ' ' + (el.getAttribute('enterkeyhint') || '');
      if (el.closest && el.closest('form[role="search"], [role="search"], [role="searchbox"]')) return true;
    } catch (_) {}
    return /search|query|\\bq\\b|find|suggest|поиск|найти|запрос|искать/i.test(blob);
  }
  function onScreen(el) {
    if (!el || el.disabled) return false;
    try {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return false;
    } catch (_) {
      return false;
    }
    return true;
  }
  const passEl = inputs.find((el) => String(el.type || '').toLowerCase() === 'password' && onScreen(el));
  if (!passEl) return { ok: false, skipped: 'no-password' };
  if (pass && String(passEl.value || '') === pass) {
    return { ok: true, already: true, hasPass: true };
  }
  const form = passEl.form || (passEl.closest && passEl.closest('form, [role="form"], [data-testid="stForm"]'));
  const scope = form ? Array.prototype.slice.call(form.querySelectorAll('input')) : inputs;
  const passIndex = scope.indexOf(passEl);
  let userEl = scope.find((el) => {
    if (!el || el === passEl || isSearch(el) || !onScreen(el)) return false;
    const type = String(el.type || 'text').toLowerCase();
    if (type === 'password' || type === 'hidden' || type === 'submit' || type === 'button') return false;
    return /логин|login|user|email|почт|username/i.test(labelOf(el));
  });
  if (!userEl && passIndex > 0) {
    for (let i = passIndex - 1; i >= 0; i--) {
      const el = scope[i];
      const type = String(el.type || 'text').toLowerCase();
      if (type === 'hidden' || type === 'password' || type === 'submit' || type === 'button') continue;
      if (isSearch(el) || !onScreen(el)) break;
      if (type === 'text' || type === 'email' || type === '') {
        userEl = el;
        break;
      }
    }
  }
  const userSet = user && userEl ? setVal(userEl, user) : true;
  const passSet = pass ? setVal(passEl, pass) : true;
  return {
    ok: !!(userEl || passEl) && userSet && passSet,
    hasUser: !!userEl,
    hasPass: !!passEl,
    userSet: !!userSet,
    passSet: !!passSet,
  };
}`;
}

function fillLoginFieldsScript(cred) {
  const payload = {
    username: String((cred && cred.username) || ''),
    password: String((cred && cred.password) || ''),
  };
  return `(${fillLoginFieldsSource()})(${JSON.stringify(payload)})`;
}

module.exports = {
  fillLoginFieldsSource,
  fillLoginFieldsScript,
};
