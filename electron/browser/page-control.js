'use strict';

/**
 * Agent → open tab: snapshot / click / type / wait.
 * Refs live in an isolated world of the SITE WebContents (WeakMap + Map),
 * valid between readPage and later click/type, cleared on navigation.
 * Page text is data only — never executed.
 */

const { isPaymentHost, hostOf } = require('../adblock');
const { isDeniedPageScheme, hostOf: originHost } = require('../agent-panel-origin');
const {
  collectPierceExtras,
  readStablePage,
  clickPierceRef,
  typePierceRef,
  clearPierceRefs,
  waitForLoad,
} = require('./cdp-pierce');

const REF_WORLD = 18473;
const MAX_ELEMENTS = 2000;
const TEXT_LIMIT = 160;
const PAGE_TEXT_LIMIT = 30000;
const DEFAULT_WAIT_MS = 8000;
const MAX_WAIT_MS = 30000;

/** @type {WeakMap<object, number>} */
const refEpoch = new WeakMap();

function bumpRefEpoch(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return 0;
  const next = (refEpoch.get(webContents) || 0) + 1;
  refEpoch.set(webContents, next);
  return next;
}

function currentRefEpoch(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return 0;
  return refEpoch.get(webContents) || 0;
}

function invalidateRefs(webContents) {
  bumpRefEpoch(webContents);
  clearPierceRefs(webContents);
  if (!webContents || webContents.isDestroyed?.()) return false;
  const code = `(() => {
    const box = globalThis.__schaiPageRefs;
    if (!box) return true;
    try { box.byRef.clear(); } catch (_) {}
    box.seq = 0;
    box.gen = (box.gen || 0) + 1;
    return true;
  })()`;
  return runRefWorld(webContents, code).catch(() => false);
}

async function runRefWorld(webContents, code) {
  if (!webContents || webContents.isDestroyed?.()) {
    throw new Error('Нет активной вкладки');
  }
  if (typeof webContents.executeJavaScriptInIsolatedWorld === 'function') {
    return webContents.executeJavaScriptInIsolatedWorld(REF_WORLD, [{ code }]);
  }
  return webContents.executeJavaScript(code, true);
}

const INSTALL_REFS = `(() => {
  const g = globalThis;
  if (g.__schaiPageRefs && g.__schaiPageRefs.byRef && g.__schaiPageRefs.byEl) {
    return { ok: true, gen: g.__schaiPageRefs.gen || 0 };
  }
  const byRef = new Map();
  const byEl = new WeakMap();
  g.__schaiPageRefs = { byRef, byEl, seq: 0, gen: 1 };
  try {
    window.addEventListener('pagehide', () => {
      try { byRef.clear(); } catch (_) {}
      g.__schaiPageRefs.seq = 0;
      g.__schaiPageRefs.gen = (g.__schaiPageRefs.gen || 0) + 1;
    }, { capture: true });
  } catch (_) {}
  return { ok: true, gen: 1 };
})()`;

const SNAPSHOT_SCRIPT = `(() => {
  const MAX = ${MAX_ELEMENTS};
  const TEXT_LIMIT = ${TEXT_LIMIT};
  const PAGE_TEXT_LIMIT = ${PAGE_TEXT_LIMIT};
  const MATCH =
    'a,button,input,textarea,select,summary,option,label,' +
    '[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],' +
    '[role="textbox"],[role="searchbox"],[role="combobox"],[role="switch"],[role="option"],' +
    '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"],' +
    '[aria-label],[data-testid],[placeholder],[aria-placeholder]';

  const g = globalThis;
  if (!g.__schaiPageRefs) return { error: 'refs not installed' };
  const store = g.__schaiPageRefs;
  try { store.byRef.clear(); } catch (_) {}
  store.seq = 0;

  const seen = new Set();
  const items = [];

  function visibleName(el) {
    const labelled = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby');
    let labelledText = '';
    if (labelled && el.getAttribute('aria-labelledby')) {
      try {
        labelledText = labelled
          .split(/\\s+/)
          .map((id) => el.ownerDocument?.getElementById(id)?.innerText || '')
          .join(' ')
          .trim();
      } catch (_) {
        labelledText = '';
      }
    }
    const type = (el.getAttribute('type') || '').toLowerCase();
    const name = (el.getAttribute('name') || '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    const sensitive =
      type === 'password' ||
      ac.includes('password') ||
      /pass|pwd|secret|token|otp|cvv|cvc|card/.test(name);
    const raw =
      labelledText ||
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.getAttribute('aria-placeholder') ||
      el.getAttribute('data-placeholder') ||
      el.getAttribute('title') ||
      (sensitive ? '' : el.value) ||
      el.innerText ||
      el.textContent ||
      el.getAttribute('name') ||
      el.getAttribute('alt') ||
      '';
    return String(raw || '')
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, TEXT_LIMIT);
  }

  function roleOf(el) {
    const explicit = (el.getAttribute('role') || '').trim();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || type === 'button' || type === 'submit') return 'button';
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) return type;
    if (tag === 'input' || tag === 'textarea' || el.isContentEditable) return 'textbox';
    if (tag === 'select') return 'combobox';
    return tag;
  }

  function isVisible(el) {
    try {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const style = el.ownerDocument?.defaultView?.getComputedStyle(el);
      if (!style) return false;
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      if (Number(style.opacity) === 0 && style.pointerEvents === 'none') return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function takeRef(el) {
    const existing = store.byEl.get(el);
    if (existing && store.byRef.get(existing) === el) return existing;
    store.seq += 1;
    const ref = 'e' + store.seq;
    store.byRef.set(ref, el);
    store.byEl.set(el, ref);
    return ref;
  }

  function collect(root) {
    if (!root || items.length >= MAX) return;
    let list = [];
    try {
      list = root.querySelectorAll ? root.querySelectorAll(MATCH) : [];
    } catch (_) {
      list = [];
    }
    for (const el of list) {
      if (items.length >= MAX) return;
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const visible = isVisible(el);
      const ref = takeRef(el);
      const tagLow = String(el.tagName || '').toLowerCase();
      const typeLow = (el.getAttribute('type') || '').toLowerCase();
      const roleLow = String(el.getAttribute('role') || '').toLowerCase();
      const item = {
        ref,
        role: roleOf(el),
        name: visibleName(el),
        text: visibleName(el),
        visible,
        tag: tagLow,
        type: typeLow,
        href: String(el.href || el.getAttribute('href') || '').slice(0, 1000),
        placeholder: String(
          el.getAttribute('placeholder') || el.getAttribute('aria-placeholder') || ''
        ).slice(0, TEXT_LIMIT),
        disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
      };
      // Центр элемента: по нему снимок дерева доступности отсеивает дубли тех же полей.
      try {
        const rr = el.getBoundingClientRect();
        item.x = Math.round(rr.left + rr.width / 2);
        item.y = Math.round(rr.top + rr.height / 2);
        item.width = Math.round(rr.width);
        item.height = Math.round(rr.height);
      } catch (_) {}
      // Form semantics so the side-panel agent can fill forms like the main agent.
      try {
        const lab =
          (el.labels && el.labels[0]) ||
          (el.id ? (el.ownerDocument || document).querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]') : null) ||
          (el.closest ? el.closest('label') : null);
        let label = lab ? String(lab.innerText || lab.textContent || '') : '';
        if (!label && el.getAttribute('aria-labelledby')) {
          const by = (el.ownerDocument || document).getElementById(el.getAttribute('aria-labelledby'));
          if (by) label = String(by.innerText || by.textContent || '');
        }
        label = label.replace(/\\s+/g, ' ').trim().slice(0, TEXT_LIMIT);
        if (label) item.label = label;
      } catch (_) {}
      const isCheck = typeLow === 'checkbox' || typeLow === 'radio' || roleLow === 'checkbox' || roleLow === 'radio' || roleLow === 'switch';
      if (isCheck) {
        item.checked = typeof el.checked === 'boolean' ? !!el.checked : el.getAttribute('aria-checked') === 'true';
      }
      const secret = typeLow === 'password' || /pass|pwd|secret|token|otp|cvv|cvc|card/i.test(String(el.getAttribute('name') || '') + ' ' + String(el.getAttribute('autocomplete') || ''));
      if (tagLow === 'select') {
        try {
          item.options = Array.from(el.options || []).slice(0, 40).map((o) => ({
            text: String(o.text || '').trim().slice(0, 80),
            value: String(o.value || '').slice(0, 80),
            selected: !!o.selected,
          }));
        } catch (_) {}
      } else if (!isCheck && !secret && typeof el.value === 'string' && el.value) {
        item.value = el.value.slice(0, TEXT_LIMIT);
      }
      items.push(item);
    }
    const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const el of all) {
      if (items.length >= MAX) return;
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  }

  collect(document);
  try {
    for (const frame of document.querySelectorAll('iframe')) {
      if (items.length >= MAX) break;
      try {
        if (frame.contentDocument) collect(frame.contentDocument);
      } catch (_) {
        /* cross-origin */
      }
    }
  } catch (_) {}

  const textParts = [];
  const addText = (value) => {
    const clean = String(value || '').replace(/\\s+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
    if (clean) textParts.push(clean);
  };
  addText(document.body?.innerText || '');
  try {
    for (const el of document.querySelectorAll('*')) {
      if (el.shadowRoot) addText(el.shadowRoot.textContent || '');
      if (textParts.join('\\n').length >= PAGE_TEXT_LIMIT) break;
    }
  } catch (_) {}
  try {
    for (const frame of document.querySelectorAll('iframe')) {
      try { addText(frame.contentDocument?.body?.innerText || ''); } catch (_) {}
      if (textParts.join('\\n').length >= PAGE_TEXT_LIMIT) break;
    }
  } catch (_) {}
  const headings = [];
  try {
    for (const el of document.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      const text = String(el.innerText || '').replace(/\\s+/g, ' ').trim();
      if (text) headings.push({ level: Number(el.tagName.slice(1)) || 0, text: text.slice(0, 300) });
      if (headings.length >= 80) break;
    }
  } catch (_) {}

  return {
    url: location.href,
    title: document.title,
    generation: store.gen || 0,
    text: textParts.join('\\n\\n').slice(0, PAGE_TEXT_LIMIT),
    selection: String(window.getSelection?.() || '').slice(0, 4000),
    headings,
    viewport: { width: innerWidth, height: innerHeight, scrollY: Math.round(scrollY || 0) },
    elements: items,
  };
})()`;

function denyReasonForUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return 'Нет адреса открытой вкладки';
  if (isDeniedPageScheme(raw)) {
    return 'Действие запрещено на системной странице (file / chrome / devtools / schai)';
  }
  const host = hostOf(raw) || originHost(raw);
  if (isPaymentHost(host)) {
    return 'Действие запрещено на банковском или платёжном сайте';
  }
  return '';
}

function assertPageAllowed(webContents) {
  if (!webContents || webContents.isDestroyed?.()) {
    throw new Error('Нет активной вкладки');
  }
  const url = String(webContents.getURL?.() || '');
  const reason = denyReasonForUrl(url);
  if (reason) throw new Error(reason);
  return url;
}

async function readChatContext(webContents) {
  assertPageAllowed(webContents);
  return runRefWorld(webContents, `(() => {
    const selected = window.getSelection?.();
    const selectedRange = selected && !selected.isCollapsed && selected.rangeCount ? selected.getRangeAt(0) : null;
    let selection = '';
    const blocks = [];
    const formControls = [];
    const visible = el => {
      if (!el || el.closest('[aria-hidden=true],[hidden],[contenteditable]')) return false;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left < innerWidth && box.right > 0 &&
        box.top < innerHeight && box.bottom > 0;
    };
    const range = document.createRange();
    const hitAtCenter = box => document.elementFromPoint(
      (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2,
      (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2
    );
    const visibleText = node => {
      const el = node?.parentElement;
      if (!el || el.closest('script,style,noscript,input,textarea,select,[contenteditable],[aria-hidden=true]')) return '';
      if (!visible(el)) return '';
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0 || box.left >= innerWidth || box.right <= 0 ||
          box.top >= innerHeight || box.bottom <= 0) return '';
      const hit = hitAtCenter(box);
      if (!hit || !el.contains(hit)) return '';
      return (node.textContent || '').trim().slice(0, 1000);
    };
    const visibleLabel = element => {
      if (!element || !visible(element)) return '';
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let text = '';
      for (let i = 0; i < 32 && text.length < 160; i++) {
        const node = walker.nextNode();
        if (!node) break;
        const value = visibleText(node);
        if (value) text += ' ' + value;
      }
      return text.trim();
    };
    let length = 0;
    const container = document.body;
    if (container) {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      for (let i = 0; i < 5000 && length < 6800; i++) {
        const node = walker.nextNode();
        if (!node) break;
        const value = visibleText(node);
        if (!value) continue;
        if (selectedRange && selection.length < 1600 && selectedRange.intersectsNode(node)) {
          const start = node === selectedRange.startContainer ? selectedRange.startOffset : 0;
          const end = node === selectedRange.endContainer ? selectedRange.endOffset : node.length;
          const part = node.textContent.slice(start, end).trim();
          if (part) selection += (selection ? ' ' : '') + part;
        }
        blocks.push(value);
        length += value.length + 1;
      }
    }
    // Capture only visible choice controls. Never read free text, field values or unselected options.
    for (const el of document.querySelectorAll('input[type=checkbox],input[type=radio],select')) {
      if (formControls.length >= 32) break;
      if (!visible(el)) continue;
      const box = el.getBoundingClientRect();
      const hit = hitAtCenter(box);
      if (hit !== el && !el.contains(hit)) continue;
      const labels = Array.from(el.labels || []);
      const label = labels.find(visible);
      let text = visibleLabel(label);
      if (!labels.length) {
        const sibling = el.tagName === 'SELECT' ? el.previousSibling : el.nextSibling;
        if (sibling?.nodeType === Node.TEXT_NODE) text = visibleText(sibling);
        if (sibling?.nodeType === Node.ELEMENT_NODE && sibling.matches('span,b,strong') &&
            !sibling.querySelector('label,input,textarea,select,button')) text = visibleLabel(sibling);
        // Older order forms place the caption in the first column of a two-cell row.
        const cell = el.parentElement;
        if (!text && cell?.matches('td') && cell.cellIndex === 1 && cell.parentElement?.cells?.length === 2 &&
            cell.querySelectorAll('input,select,textarea').length === 1) {
          const caption = cell.parentElement.cells[0];
          if (!caption.querySelector('input,select,textarea,button')) text = visibleLabel(caption);
        }
      }
      const name = text.replace(/\\s+/g, ' ').trim().slice(0, 160);
      if (!name) continue;
      const control = { label: name, disabled: el.matches(':disabled') };
      if (el.tagName === 'SELECT') {
        const list = el.multiple || el.size > 1;
        control.selected = Array.from(el.selectedOptions).filter(option => {
          if (option.closest('[hidden],[aria-hidden=true]')) return false;
          const style = getComputedStyle(option);
          if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
          if (!list) return true;
          if (!visible(option)) return false;
          const rect = option.getBoundingClientRect();
          return rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right;
        })
          .slice(0, 8).map(option => option.label.trim().slice(0, 160));
        if (!control.selected.length) continue;
      } else if (el.type === 'radio') {
        control.state = el.checked ? 'выбрано' : 'не выбрано';
      } else {
        control.state = el.indeterminate ? 'частично отмечено' : el.checked ? 'отмечено' : 'не отмечено';
      }
      formControls.push(control);
    }
    const headings = [];
    for (const heading of document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')) {
      if (!visible(heading)) continue;
      const title = visibleLabel(heading).slice(0, 240);
      if (title) headings.push(title);
      if (headings.length >= 30) break;
    }
    return { title: document.title, selection: selection.slice(0, 1600), headings, formControls, textPreview: blocks.join('\\n').slice(0, 6800) };
  })()`);
}

function readPage(webContents) {
  return readStablePage(webContents, capturePage, { publishRefs: true });
}

async function capturePage(webContents, refs) {
  assertPageAllowed(webContents);
  await runRefWorld(webContents, INSTALL_REFS);
  const snap = await runRefWorld(webContents, SNAPSHOT_SCRIPT);
  if (!snap || snap.error) {
    throw new Error(snap?.error || 'Не удалось прочитать страницу');
  }
  const pierce = await collectPierceExtras(webContents, snap, refs).catch(() => null);
  const pierceText = pierce?.texts?.length ? pierce.texts.join('\n\n') : '';
  const pageText = String(`${snap.text || ''}${pierceText ? `\n\n${pierceText}` : ''}`).slice(
    0,
    PAGE_TEXT_LIMIT
  );
  const elements = Array.isArray(pierce?.elements)
    ? pierce.elements.slice(0, Math.max(0, MAX_ELEMENTS - 1))
    : Array.isArray(snap.elements)
      ? snap.elements.slice(0, Math.max(0, MAX_ELEMENTS - 1))
      : [];
  if (pageText) {
    // schai.ru summarizes tool output at 12k and its page agent is trained on
    // `elements`. Keep readable document text first, before interactive refs.
    elements.unshift({
      ref: null,
      role: 'document',
      name: String(snap.title || '').slice(0, TEXT_LIMIT),
      text: pageText.slice(0, 8000),
      visible: true,
      tag: 'body',
      type: '',
      href: '',
      placeholder: '',
      disabled: false,
    });
  }
  return {
    url: snap.url || webContents.getURL?.() || '',
    title: snap.title || '',
    elements,
    text: pageText,
    selection: String(snap.selection || '').slice(0, 4000),
    headings: Array.isArray(snap.headings) ? snap.headings.slice(0, 80) : [],
    viewport: snap.viewport || null,
    iframes: pierce?.iframes || [],
    pierce: pierce?.meta || null,
  };
}

async function lookupRef(webContents, ref) {
  const safeRef = JSON.stringify(String(ref || ''));
  return runRefWorld(
    webContents,
    `(() => {
      const store = globalThis.__schaiPageRefs;
      if (!store) return { ok: false, error: 'Сначала вызовите readPage()' };
      const ref = ${safeRef};
      const el = store.byRef.get(ref);
      if (!el || !el.isConnected) {
        return { ok: false, error: 'Элемент не найден. Вызовите readPage() снова.' };
      }
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
      const r = el.getBoundingClientRect();
      return {
        ok: true,
        ref,
        tag: String(el.tagName || '').toLowerCase(),
        role: el.getAttribute('role') || '',
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    })()`
  );
}

async function clickRef(webContents, ref) {
  assertPageAllowed(webContents);
  if (!/^e[0-9]+$/.test(String(ref || ''))) {
    throw new Error('Некорректный ref элемента');
  }
  const found = await lookupRef(webContents, ref);
  if (!found?.ok) {
    const pierceClick = await clickPierceRef(webContents, ref);
    if (pierceClick?.ok) {
      await waitForLoad(webContents, 2500);
      return { ok: true, ref: String(ref), pierce: true, method: pierceClick.method };
    }
    throw new Error(found?.error || pierceClick?.error || 'Элемент не найден. Вызовите readPage() снова.');
  }
  const safeRef = JSON.stringify(String(ref));
  const clicked = await runRefWorld(
    webContents,
    `(() => {
      const store = globalThis.__schaiPageRefs;
      const el = store && store.byRef.get(${safeRef});
      if (!el) return { ok: false, error: 'Элемент не найден. Вызовите readPage() снова.' };
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) {} }
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const opts = {
        bubbles: true,
        cancelable: true,
        view: el.ownerDocument?.defaultView || window,
        clientX: x,
        clientY: y,
        button: 0
      };
      try {
        el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
      } catch (_) {}
      // HTMLElement.click() emits exactly one click. Dispatching a synthetic click
      // above and then calling click() made every right-panel action run twice.
      if (typeof el.click === 'function') el.click();
      return { ok: true, ref: ${safeRef} };
    })()`
  );
  if (!clicked?.ok) throw new Error(clicked?.error || 'Не удалось нажать элемент');
  return { ok: true, ref: String(ref) };
}

async function typeRef(webContents, ref, text, opts = {}) {
  assertPageAllowed(webContents);
  if (!/^e[0-9]+$/.test(String(ref || ''))) {
    throw new Error('Некорректный ref элемента');
  }
  const found = await lookupRef(webContents, ref);
  if (!found?.ok) {
    const pierceTyped = await typePierceRef(webContents, ref, text, !!(opts && (opts.submit === true || opts === true)));
    if (pierceTyped?.ok) return pierceTyped;
    throw new Error(found?.error || pierceTyped?.error || 'Элемент не найден. Вызовите readPage() снова.');
  }
  const submit = !!(opts && (opts.submit === true || opts === true));
  const safeRef = JSON.stringify(String(ref));
  const safeText = JSON.stringify(String(text ?? ''));
  const typed = await runRefWorld(
    webContents,
    `(() => {
      const store = globalThis.__schaiPageRefs;
      const el = store && store.byRef.get(${safeRef});
      if (!el) return { ok: false, error: 'Элемент не найден. Вызовите readPage() снова.' };
      const text = ${safeText};
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) {} }
      const tagLow = String(el.tagName || '').toLowerCase();
      const typeLow = String(el.getAttribute('type') || '').toLowerCase();
      const roleLow = String(el.getAttribute('role') || '').toLowerCase();
      const fire = (types) => { for (const t of types) { try { el.dispatchEvent(t === 'input' ? new InputEvent('input', { bubbles: true, inputType: 'insertText' }) : new Event(t, { bubbles: true })); } catch (_) {} } };
      const truthy = /^(true|1|yes|on|да|вкл|включить|отметь|отметить|поставь|поставить|checked|check|\\+)$/i.test(String(text).trim());
      const falsy = /^(false|0|no|off|нет|выкл|выключить|сними|снять|убери|убрать|unchecked|uncheck|-)$/i.test(String(text).trim());
      if (tagLow === 'select') {
        const want = String(text).trim().toLowerCase();
        const opts = Array.from(el.options || []);
        const opt = opts.find((o) => String(o.value).toLowerCase() === want)
          || opts.find((o) => String(o.text).trim().toLowerCase() === want)
          || (want.length > 1 ? opts.find((o) => String(o.text).trim().toLowerCase().includes(want)) : null);
        if (!opt) return { ok: false, error: 'Нет такого варианта. Доступно: ' + opts.map((o) => String(o.text).trim()).slice(0, 25).join(' | ') };
        const sdesc = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value');
        if (sdesc && sdesc.set) sdesc.set.call(el, opt.value); else el.value = opt.value;
        fire(['input', 'change']);
        return { ok: true, ref: ${safeRef}, method: 'select', selected: String(opt.text).trim() };
      }
      if (typeLow === 'checkbox' || roleLow === 'checkbox' || roleLow === 'switch') {
        const cur = typeof el.checked === 'boolean' ? !!el.checked : el.getAttribute('aria-checked') === 'true';
        const target = falsy ? false : truthy ? true : !cur;
        if (cur !== target) { try { el.click(); } catch (_) {} }
        let now = typeof el.checked === 'boolean' ? !!el.checked : el.getAttribute('aria-checked') === 'true';
        if (now !== target && typeof el.checked === 'boolean') { el.checked = target; fire(['input', 'change']); now = target; }
        return { ok: true, ref: ${safeRef}, method: 'checkbox', checked: now };
      }
      if (typeLow === 'radio' || roleLow === 'radio') {
        if (!(typeof el.checked === 'boolean' && el.checked)) { try { el.click(); } catch (_) {} }
        if (typeof el.checked === 'boolean' && !el.checked) { el.checked = true; fire(['input', 'change']); }
        return { ok: true, ref: ${safeRef}, method: 'radio', checked: true };
      }
      if (typeLow === 'file') return { ok: false, error: 'Поле выбора файла заполнить нельзя' };
      const ce =
        el.isContentEditable ||
        el.getAttribute('contenteditable') === 'true' ||
        el.getAttribute('contenteditable') === '' ||
        el.getAttribute('contenteditable') === 'plaintext-only';
      if (ce) {
        try {
          const sel = el.ownerDocument?.defaultView?.getSelection?.();
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (_) {}
        el.textContent = '';
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
        el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        return { ok: true, ref: ${safeRef}, length: text.length, method: 'contenteditable' };
      }
      if (!('value' in el)) {
        return { ok: false, error: 'В этот элемент нельзя ввести текст' };
      }
      try { el.select?.(); } catch (_) {}
      const proto = el instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      const setVal = (v) => {
        if (desc && desc.set) desc.set.call(el, v);
        else el.value = v;
      };
      setVal('');
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      setVal(text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, ref: ${safeRef}, length: text.length, method: 'value' };
    })()`
  );
  if (!typed?.ok) throw new Error(typed?.error || 'Не удалось ввести текст');
  if (submit) {
    await runRefWorld(
      webContents,
      `(() => {
        const store = globalThis.__schaiPageRefs;
        const el = store && store.byRef.get(${safeRef});
        if (!el) return { ok: false };
        const keyOpts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
        try { el.dispatchEvent(new KeyboardEvent('keydown', keyOpts)); } catch (_) {}
        try { el.dispatchEvent(new KeyboardEvent('keypress', keyOpts)); } catch (_) {}
        try { el.dispatchEvent(new KeyboardEvent('keyup', keyOpts)); } catch (_) {}
        try {
          const form = el.form || el.closest && el.closest('form');
          if (form) {
            if (typeof form.requestSubmit === 'function') form.requestSubmit();
            else form.submit();
          }
        } catch (_) {}
        return { ok: true };
      })()`
    );
    typed.submit = true;
  }
  return typed;
}

/**
 * Fill several form controls in one call (side-panel page_fill): text inputs, textarea,
 * select (by option text/value), checkbox (да/нет), radio, contenteditable.
 * Each field goes through typeRef, so behaviour matches single-field page_type.
 */
async function fillRefs(webContents, fields) {
  assertPageAllowed(webContents);
  const list = (Array.isArray(fields) ? fields : [])
    .map((f) => ({ ref: String(f?.ref || '').trim(), value: f?.value ?? f?.text ?? '' }))
    .filter((f) => /^e[0-9]+$/.test(f.ref))
    .slice(0, 60);
  if (!list.length) throw new Error('page_fill: нет полей. Формат: [{ref:"e3", value:"…"}]');
  const results = [];
  for (const f of list) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const r = await typeRef(webContents, f.ref, String(f.value), {});
      results.push({ ref: f.ref, ok: true, method: r.method, selected: r.selected, checked: r.checked, length: r.length });
    } catch (err) {
      results.push({ ref: f.ref, ok: false, error: String(err?.message || err) });
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  return { ok: okCount === results.length, filled: okCount, total: results.length, results };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

async function waitFor(webContents, { ref, text, timeoutMs } = {}) {
  assertPageAllowed(webContents);
  const wantRef = String(ref || '').trim();
  const wantText = String(text || '').trim();
  if (!wantRef && !wantText) {
    throw new Error('waitFor: укажите ref или text');
  }
  const total = Math.max(200, Math.min(MAX_WAIT_MS, Number(timeoutMs) || DEFAULT_WAIT_MS));
  const deadline = Date.now() + total;
  const safeRef = JSON.stringify(wantRef);
  const safeText = JSON.stringify(wantText);
  await runRefWorld(webContents, INSTALL_REFS);
  while (Date.now() < deadline) {
    const hit = await runRefWorld(
      webContents,
      `(() => {
        const store = globalThis.__schaiPageRefs;
        const wantRef = ${safeRef};
        const wantText = ${safeText};
        if (wantRef) {
          const el = store && store.byRef.get(wantRef);
          if (el && el.isConnected) {
            const r = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            const visible =
              r.width >= 1 &&
              r.height >= 1 &&
              style.visibility !== 'hidden' &&
              style.display !== 'none';
            if (visible) return { ok: true, by: 'ref', ref: wantRef };
          }
        }
        if (wantText) {
          const body = String(document.body?.innerText || '');
          if (body.includes(wantText)) return { ok: true, by: 'text' };
        }
        return { ok: false };
      })()`
    );
    if (hit?.ok) return { ok: true, waited: total - Math.max(0, deadline - Date.now()), ...hit };
    await sleep(120);
  }
  throw new Error(
    wantRef
      ? `Элемент ${wantRef} не появился за ${total} мс`
      : `Текст не появился за ${total} мс`
  );
}

function currentUrl(webContents) {
  if (!webContents || webContents.isDestroyed?.()) {
    throw new Error('Нет активной вкладки');
  }
  const url = String(webContents.getURL?.() || '');
  const reason = denyReasonForUrl(url);
  if (reason) throw new Error(reason);
  return { url, title: String(webContents.getTitle?.() || '') };
}

module.exports = {
  readPage,
  readChatContext,
  clickRef,
  typeRef,
  fillRefs,
  waitFor,
  currentUrl,
  invalidateRefs,
  denyReasonForUrl,
  assertPageAllowed,
  isDeniedPageScheme,
  MAX_ELEMENTS,
  TEXT_LIMIT,
  PAGE_TEXT_LIMIT,
  currentRefEpoch,
};
