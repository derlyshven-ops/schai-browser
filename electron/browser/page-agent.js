'use strict';

/**
 * In-page browser agent helpers via executeJavaScript + CDP mouse/keyboard.
 * Snapshot/click/type + Claude Code–style focus overlay.
 */

const {
  collectPierceExtras,
  readStablePage,
  resolvePierceRef,
  inspectPierceRef,
  clickPierceRef,
  typePierceRef,
  clearPierceRefs,
  waitForLoad,
} = require('./cdp-pierce');

const OVERLAY_HOST_ID = 'schai-agent-overlay';
const ACCENT_WARM = '#ff4d6d';
const ACCENT_COOL = '#4f8cff';
/** @type {WeakMap<object, {x: number, y: number}>} */
const lastCursor = new WeakMap();

const SNAPSHOT_SCRIPT = `(() => {
  try {
  const MATCH =
    'a,button,input,textarea,select,summary,option,' +
    '[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="textbox"],[role="searchbox"],[role="combobox"],' +
    '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"],' +
    '[aria-label],[data-testid],[aria-haspopup],[aria-expanded],[aria-controls],[role="menubar"],[role="switch"],[onclick],[tabindex="0"],' +
    '[placeholder],[aria-placeholder],' +
    'footer [contenteditable], form [contenteditable], [class*="composer"] [contenteditable], [class*="Composer"] [contenteditable],' +
    '[class*="message"] [contenteditable], [class*="Message"] [contenteditable], [class*="chat"] [contenteditable], [class*="Chat"] [contenteditable],' +
    '[class*="input"][contenteditable], [data-placeholder],' +
    '[class*="play"],[class*="Play"],[class*="Pause"],[class*="pause"],' +
    '[class*="player"] button,[class*="Player"] button,' +
    '[class*="playlist"],[class*="Playlist"],[class*="collection"],[class*="Collection"],' +
    '[class*="chart"],[class*="Chart"],[class*="tile"],[class*="Tile"],' +
    '[class*="card"],[class*="Card"],[class*="cover"],[class*="Cover"],' +
    '[href*="/chart"],[href*="/collection"],[href*="/album"],[href*="/users/"],' +
    '[href*="playlist"],[href*="/playlists"],' +
    'ym-play-control,.playable,[data-b="play"]';

  const COMPOSER_HINT =
    /сообщен|напис|message|placeholder|composer|chat.?input|type.?a.?message|введите|написать/i;

  const seen = new Set();
  const nodes = [];

  function pushNode(el, priority) {
    if (!el || seen.has(el)) return;
    seen.add(el);
    nodes.push({ el, priority: priority || 0 });
  }

  function collect(root) {
    if (!root) return;
    let list = [];
    try {
      list = root.querySelectorAll ? [...root.querySelectorAll(MATCH)] : [];
    } catch (_) {
      list = [];
    }
    for (const el of list) {
      const role = (el.getAttribute('role') || '').toLowerCase();
      const ph = (
        el.getAttribute('placeholder') ||
        el.getAttribute('aria-placeholder') ||
        el.getAttribute('data-placeholder') ||
        el.getAttribute('aria-label') ||
        ''
      ).toLowerCase();
      const ce =
        el.isContentEditable ||
        el.getAttribute('contenteditable') === 'true' ||
        el.getAttribute('contenteditable') === '' ||
        el.getAttribute('contenteditable') === 'plaintext-only';
      const isComposer =
        ce ||
        role === 'textbox' ||
        role === 'searchbox' ||
        el.tagName === 'TEXTAREA' ||
        (el.tagName === 'INPUT' &&
          !['button', 'submit', 'checkbox', 'radio', 'file', 'hidden'].includes(
            (el.getAttribute('type') || 'text').toLowerCase()
          ));
      let priority = 0;
      if (isComposer) priority += 40;
      if (COMPOSER_HINT.test(ph)) priority += 30;
      if (ce) priority += 20;
      if (role === 'textbox') priority += 15;
      const hrefLow = String(el.href || el.getAttribute('href') || '').toLowerCase();
      if (/\\/chart|\\/collection|playlist|\\/album/.test(hrefLow)) priority += 12;
      const labelLow = String(el.innerText || el.getAttribute('aria-label') || '').toLowerCase();
      if (/чарт|коллекц|плейлист|chart/.test(labelLow)) priority += 10;
      pushNode(el, priority);
      if (nodes.length >= 700) return;
    }
    const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const el of all) {
      if (el.shadowRoot) {
        collect(el.shadowRoot);
        if (nodes.length >= 700) return;
      }
    }
  }

  collect(document);

  // Iframes (including same-origin) are collected via CDP pierce so
  // coordinates stay in the parent viewport. querySelector here cannot
  // see into child documents anyway.

  // Prefer composers / textboxes near the bottom of the viewport (chat footers)
  nodes.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const ra = a.el.getBoundingClientRect?.() || { top: 0 };
    const rb = b.el.getBoundingClientRect?.() || { top: 0 };
    return (rb.top || 0) - (ra.top || 0);
  });

  // Cap but keep high-priority composers first
  const capped = nodes.slice(0, 500);
  const items = [];
  capped.forEach((entry, idx) => {
    const el = entry.el;
    const ref = 'e' + idx;
    try {
      el.setAttribute('data-schai-ref', ref);
    } catch (_) {
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 && rect.height < 2) return;
    let style;
    try {
      style = window.getComputedStyle(el);
    } catch (_) {
      return;
    }
    if (style.visibility === 'hidden' || style.display === 'none' || style.pointerEvents === 'none') {
      return;
    }
    const type = (el.getAttribute('type') || '').toLowerCase();
    const name = (el.getAttribute('name') || '').toLowerCase();
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    const role = el.getAttribute('role') || '';
    const contentEditable =
      el.isContentEditable ||
      el.getAttribute('contenteditable') === 'true' ||
      el.getAttribute('contenteditable') === '' ||
      el.getAttribute('contenteditable') === 'plaintext-only';
    const sensitive =
      type === 'password' ||
      autocomplete.includes('password') || autocomplete === 'one-time-code' ||
      /pass|pwd|secret|token|otp|cvv|cvc|card/.test(name);
    const safeValue = sensitive ? '[REDACTED]' : el.value;
    const text = (
      el.innerText ||
      safeValue ||
      el.getAttribute('aria-label') ||
      el.querySelector('img[alt]')?.getAttribute('alt') ||
      el.querySelector('svg title')?.textContent ||
      el.getAttribute('placeholder') ||
      el.getAttribute('aria-placeholder') ||
      el.getAttribute('data-placeholder') ||
      el.getAttribute('title') ||
      el.getAttribute('name') ||
      ''
    )
      .trim()
      .slice(0, 120);
    // Form semantics the agent needs to fill things in without guessing.
    let label = '';
    try {
      const labelEl =
        (el.labels && el.labels[0]) ||
        (el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null) ||
        el.closest('label');
      label = String(labelEl ? labelEl.innerText || labelEl.textContent : '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!label && el.getAttribute('aria-labelledby')) {
        const byId = document.getElementById(el.getAttribute('aria-labelledby'));
        if (byId) label = String(byId.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      }
    } catch (_) {}
    const tagLow = el.tagName.toLowerCase();
    const isCheck = type === 'checkbox' || type === 'radio' || role === 'checkbox' || role === 'radio' || role === 'switch';
    let checked;
    if (isCheck) {
      checked = typeof el.checked === 'boolean' ? el.checked : el.getAttribute('aria-checked') === 'true';
    }
    let options;
    if (tagLow === 'select') {
      try {
        options = Array.from(el.options || []).slice(0, 30).map((o) => ({
          value: String(o.value || '').slice(0, 80),
          text: String(o.text || '').trim().slice(0, 80),
          selected: !!o.selected,
        }));
      } catch (_) {}
    }
    const item = {
      ref,
      tag: tagLow,
      role,
      type,
      contentEditable: !!contentEditable,
      composerHint: entry.priority >= 40,
      sensitive,
      text,
      href: el.href || '',
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
    };
    if (!label) label = String(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-testid') ||
      (el.hasAttribute('aria-haspopup') ? 'Меню' : '')).slice(0,80);
    if (el.hasAttribute('aria-expanded')) item.expanded = el.getAttribute('aria-expanded') === 'true';
    if (label) item.label = label;
    if (el.getAttribute('placeholder')) item.placeholder = String(el.getAttribute('placeholder')).slice(0, 80);
    if (!sensitive && typeof el.value === 'string' && el.value && tagLow !== 'select') item.value = String(el.value).slice(0, 120);
    if (checked !== undefined) item.checked = checked;
    if (options) item.options = options;
    if (el.disabled) item.disabled = true;
    if (el.required) item.required = true;
    items.push(item);
  });
  const selection = String(window.getSelection?.() || '');
  const documentText = String(document.body?.innerText || '').trim();
  const composers = items.filter(
    (i) => i.contentEditable || i.role === 'textbox' || i.tag === 'textarea' || i.composerHint
  );
  return {
    url: location.href,
    title: document.title,
    scrollY: Math.round(window.scrollY),
    text: documentText.slice(0, 2400),
    textTruncated: documentText.length > 2400,
    selection: selection.slice(0, 2000),
    composers: composers.slice(0, 12).map((i) => ({
      ref: i.ref,
      tag: i.tag,
      role: i.role,
      text: i.text,
      contentEditable: i.contentEditable,
    })),
    items,
  };
  } catch (error) {
    return { error: String(error?.stack || error?.message || error) };
  }
})()`;

const FIND_REF_HELPER = `
  function findSchaiRef(ref) {
    const sel = '[data-schai-ref="' + String(ref) + '"]';
    function search(root) {
      if (!root || !root.querySelector) return null;
      let hit = null;
      try { hit = root.querySelector(sel); } catch (_) {}
      if (hit) return { el: hit, frame: null };
      let all = [];
      try { all = root.querySelectorAll('*'); } catch (_) { return null; }
      for (const node of all) {
        if (node.shadowRoot) {
          const inner = search(node.shadowRoot);
          if (inner) return inner;
        }
      }
      return null;
    }
    const main = search(document);
    if (main) return main;
    try {
      for (const frame of document.querySelectorAll('iframe')) {
        try {
          const inner = search(frame.contentDocument);
          if (inner) return { el: inner.el, frame: frame };
        } catch (_) {}
      }
    } catch (_) {}
    return null;
  }
  function schaiRefBox(found) {
    const el = found && found.el;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    if (found.frame && found.frame.getBoundingClientRect) {
      const fr = found.frame.getBoundingClientRect();
      dx = fr.left;
      dy = fr.top;
    }
    return {
      x: Math.round(r.left + r.width / 2 + dx),
      y: Math.round(r.top + r.height / 2 + dy),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  }
  function clearSchaiRefs(root) {
    if (!root || !root.querySelectorAll) return;
    try {
      for (const el of root.querySelectorAll('[data-schai-ref]')) {
        el.removeAttribute('data-schai-ref');
      }
    } catch (_) {}
    let all = [];
    try { all = root.querySelectorAll('*'); } catch (_) { return; }
    for (const node of all) {
      if (node.shadowRoot) clearSchaiRefs(node.shadowRoot);
    }
  }
`;

const PAGE_FINGERPRINT_SCRIPT = `(() => {
  const body = document.body;
  const textLen = String(body?.innerText || '').length;
  const ce = document.querySelectorAll('[contenteditable="true"],[contenteditable=""],[role="textbox"],textarea,input').length;
  const active = document.activeElement;
  const activeRef = active?.getAttribute?.('data-schai-ref') || '';
  const activeTag = active?.tagName?.toLowerCase?.() || '';
  const url = location.href;
  const title = document.title;
  return {
    url,
    title,
    textLen,
    ce,
    activeRef,
    activeTag,
    sig: [url, title, textLen, ce, activeRef, activeTag].join('|'),
  };
})()`;

const OVERLAY_ENSURE_SCRIPT = `(() => {
  const HOST_ID = ${JSON.stringify(OVERLAY_HOST_ID)};
  const WARM = ${JSON.stringify(ACCENT_WARM)};
  const COOL = ${JSON.stringify(ACCENT_COOL)};
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    const shadow = host.attachShadow({ mode: 'open' });
    // A page's style-src can reject a <style> even in a shadow tree. Keep
    // styles local to this root and build the nodes without any HTML sinks.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(\`
        :host {
          all: initial !important; display: block !important; position: fixed !important;
          inset: 0 !important; z-index: 2147483646 !important; pointer-events: none !important;
          overflow: clip !important;
        }
        .surface[hidden] { display: block !important; }
        .surface, .surface * { pointer-events: none !important; }
        .bar {
          position: fixed; top: 0; left: 0; right: 0; height: 3px;
          background: linear-gradient(90deg, \${WARM}, \${COOL}, \${WARM});
          background-size: 200% 100%;
          animation: none;
          opacity: 0; transition: opacity 160ms ease;
          z-index: 2;
        }
        .bar.on { opacity: 0.95; animation: schaiBar 1.1s linear infinite; }
        .fog {
          position: fixed; inset: 0; width: 100vw; height: 100vh;
          min-width: 100%; min-height: 100%;
          opacity: 0; z-index: 0;
          transition: opacity 420ms ease;
          pointer-events: none;
          overflow: hidden;
        }
        .fog.on { opacity: 1; }
        .fog { box-shadow: inset 0 0 22px rgba(79,140,255,.14); }
        .ring {
          position: fixed; box-sizing: border-box; border-radius: 10px;
          border: 2px solid #ff4d6d;
          background: transparent;
          box-shadow:
            0 0 0 1px rgba(79,140,255,0.25),
            0 0 18px rgba(255,77,109,0.35),
            0 0 28px rgba(79,140,255,0.28);
          opacity: 0;
          transform: scale(0.985);
          transition: opacity 140ms ease, transform 160ms ease;
          z-index: 1;
        }
        .ring.on {
          opacity: 1;
          transform: scale(1);
          animation: schaiPulse 0.85s ease-in-out infinite;
        }
        .badge {
          position: fixed; display: flex; align-items: center; gap: 6px;
          padding: 3px 8px 3px 5px; border-radius: 999px;
          font: 600 11px/1.2 ui-sans-serif, system-ui, sans-serif;
          color: #fff;
          background: linear-gradient(135deg, \${WARM}, \${COOL});
          box-shadow: 0 4px 14px rgba(20, 40, 80, 0.35);
          opacity: 0; transform: translateY(4px);
          transition: opacity 140ms ease, transform 160ms ease;
          z-index: 3; pointer-events: none; white-space: nowrap;
        }
        .badge.on { opacity: 1; transform: translateY(0); }
        .dot {
          width: 8px; height: 8px; border-radius: 50%;
          background: #fff; box-shadow: 0 0 0 2px rgba(255,255,255,0.25);
        }
        .cursor {
          position: fixed; width: 28px; height: 28px; margin: 0;
          opacity: 0; z-index: 5; pointer-events: none;
          filter: drop-shadow(0 3px 8px rgba(0,0,0,0.45));
          transform: translate(-4.78px, -3.15px);
          will-change: left, top, transform;
        }
        .cursor.on { opacity: 1; }
        .cursor svg { width: 28px; height: 28px; display: block; }
        .ripple {
          position: fixed; width: 36px; height: 36px; border-radius: 50%;
          border: 2px solid \${WARM};
          box-shadow: 0 0 0 4px rgba(79,140,255,0.22);
          opacity: 0; z-index: 4; pointer-events: none;
          transform: scale(0.4);
        }
        .ripple.pop { animation: schaiRipple 0.55s ease-out forwards; }
        @keyframes schaiRipple {
          0% { opacity: 0.9; transform: scale(0.35); }
          100% { opacity: 0; transform: scale(1.75); }
        }
        @keyframes schaiPulse {
          0%, 100% { box-shadow: 0 0 0 1px rgba(79,140,255,0.25), 0 0 14px rgba(255,77,109,0.3), 0 0 22px rgba(79,140,255,0.22); }
          50% { box-shadow: 0 0 0 2px rgba(255,77,109,0.35), 0 0 22px rgba(255,77,109,0.45), 0 0 34px rgba(79,140,255,0.4); }
        }
        @keyframes schaiBar {
          0% { background-position: 0% 0; }
          100% { background-position: 200% 0; }
        }
        .edge { position: fixed; inset: 0; pointer-events: none; z-index: 1; opacity: 0;
          transition: opacity 260ms ease;
          box-shadow: inset 0 0 0 2px rgba(255,77,109,.9), inset 0 0 22px 2px rgba(255,77,109,.35); }
        .edge.on { opacity: 1; animation: schaiEdgeGlow 2.4s ease-in-out infinite; }
        @keyframes schaiEdgeGlow {
          0%, 100% { box-shadow: inset 0 0 0 2px rgba(255,77,109,.9), inset 0 0 18px 2px rgba(255,77,109,.30); }
          50% { box-shadow: inset 0 0 0 2px rgba(255,77,109,1), inset 0 0 30px 6px rgba(255,77,109,.45); }
        }
        .tag { position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 3;
          pointer-events: none; opacity: 0; transition: opacity 260ms ease;
          display: flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 999px;
          font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          color: #fff; background: rgba(28,28,31,.92); border: 1px solid rgba(255,77,109,.7);
          box-shadow: 0 4px 16px rgba(0,0,0,.35); }
        .tag.on { opacity: 1; }
        .tag.on .dot { width: 7px; height: 7px; border-radius: 50%; background: #ff4d6d;
          animation: schaiEdgeDot 1.2s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) {
          .surface * { animation: none !important; transition: none !important; }
        }
        @keyframes schaiEdgeDot { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }
    \`);
    shadow.adoptedStyleSheets = [sheet];
    const layer = (parent, name) => {
      const node = document.createElement('div');
      node.className = name;
      parent.appendChild(node);
      return node;
    };
    // If the sheet is missing, even momentarily, hide the entire overlay.
    const surface = layer(shadow, 'surface');
    surface.hidden = true;
    layer(surface, 'fog');
    layer(surface, 'bar');
    layer(surface, 'ring');
    const badge = layer(surface, 'badge');
    layer(badge, 'dot');
    badge.append('Schai');
    const cursor = layer(surface, 'cursor');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '28');
    svg.setAttribute('viewBox', '0 0 24 24');
    const arrow = document.createElementNS(ns, 'path');
    arrow.setAttribute('fill', '#fff');
    arrow.setAttribute('stroke', '#1a1a1e');
    arrow.setAttribute('stroke-width', '1.15');
    arrow.setAttribute('d', 'M4.1 2.7 19.2 11.4l-7.2 1.3 2.9 7.6-2.9 1.1-2.9-7.5L4.1 2.7z');
    svg.appendChild(arrow);
    cursor.appendChild(svg);
    layer(surface, 'ripple');
    layer(surface, 'edge');
    const tag = layer(surface, 'tag');
    layer(tag, 'dot');
    tag.append('Агент Schai работает с этой страницей');
    document.documentElement.appendChild(host);
  }
  return true;
})()`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

let pageActionEpoch = 0;

function abortPageAgentActions() {
  pageActionEpoch += 1;
}

function isPageActionAborted(epoch) {
  return Number(epoch) !== pageActionEpoch;
}

async function interruptOverlay(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return false;
  try {
    await webContents.executeJavaScript(
      `(() => {
        const host = document.getElementById(${JSON.stringify(OVERLAY_HOST_ID)});
        if (!host) return true;
        host._schaiRun = (host._schaiRun || 0) + 1;
        host._schaiLive = false;
        const root = host.shadowRoot;
        root?.querySelector('.ring')?.classList.remove('on');
        root?.querySelector('.badge')?.classList.remove('on');
        root?.querySelector('.bar')?.classList.remove('on');
        root?.querySelector('.fog')?.classList.remove('on');
        root?.querySelector('.cursor')?.classList.remove('on');
        root?.querySelector('.ripple')?.classList.remove('pop');
        clearTimeout(host._schaiBarTimer);
        clearTimeout(host._schaiFocusTimer);
        clearTimeout(host._schaiCursorHide);
        return true;
      })()`,
      true
    );
    return true;
  } catch (_) {
    return false;
  }
}

async function stopPageAgentWork(webContentsList) {
  abortPageAgentActions();
  const list = (Array.isArray(webContentsList) ? webContentsList : [webContentsList]).filter(Boolean);
  await Promise.all(
    list.map(async (wc) => {
      liveVision.delete(wc);
      await interruptOverlay(wc);
    })
  );
  return { ok: true };
}

async function ensureOverlayHost(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return false;
  try {
    await webContents.executeJavaScript(OVERLAY_ENSURE_SCRIPT, true);
    return true;
  } catch (_) {
    return false;
  }
}

const attachedPages = new WeakSet();

/**
 * Постоянная подсветка страницы, с которой работает агент (как у Claude в Chrome, 16.10.2026):
 * светящаяся рамка по краю вкладки и подпись внизу. Пока открыта панель агента и он смотрит на эту
 * вкладку. Рамка не перехватывает клики (pointer-events: none) — страницей можно пользоваться.
 */
async function setAgentAttached(webContents, on) {
  if (!webContents || webContents.isDestroyed?.()) return { ok: false };
  if (on) attachedPages.add(webContents);
  else attachedPages.delete(webContents);
  if (on) await ensureOverlayHost(webContents);
  try {
    await webContents.executeJavaScript(
      `(() => {
        const host = document.getElementById(${JSON.stringify(OVERLAY_HOST_ID)});
        const root = host?.shadowRoot;
        if (!root) return false;
        const on = ${on ? 'true' : 'false'};
        root.querySelector('.edge').classList.toggle('on', on);
        root.querySelector('.tag').classList.toggle('on', on);
        return true;
      })()`,
      true
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

function isAgentAttached(webContents) {
  return !!(webContents && attachedPages.has(webContents));
}

const liveVision = new WeakSet();

function isAgentVisionLive(webContents) {
  return !!(webContents && liveVision.has(webContents));
}

async function setAgentVisionLive(webContents, on) {
  if (!webContents || webContents.isDestroyed?.()) return { ok: false };
  if (on) liveVision.add(webContents);
  else liveVision.delete(webContents);
  await ensureOverlayHost(webContents);
  try {
    await webContents.executeJavaScript(
      `(() => {
        const host = document.getElementById(${JSON.stringify(OVERLAY_HOST_ID)});
        const root = host?.shadowRoot;
        if (!host || !root) return false;
        host._schaiLive = ${on ? 'true' : 'false'};
        const fog = root.querySelector('.fog');
        const bar = root.querySelector('.bar');
        clearTimeout(host._schaiBarTimer);
        clearTimeout(host._schaiFocusTimer);
        if (host._schaiLive) {
          fog?.classList.add('on');
          bar?.classList.add('on');
        } else {
          fog?.classList.remove('on');
          bar?.classList.remove('on');
          root.querySelector('.ring')?.classList.remove('on');
          root.querySelector('.badge')?.classList.remove('on');
          root.querySelector('.cursor')?.classList.remove('on');
          root.querySelector('.ripple')?.classList.remove('pop');
          host._schaiRun = (host._schaiRun || 0) + 1;
          clearTimeout(host._schaiCursorHide);
        }
        return true;
      })()`,
      true
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

async function flashAgentWorking(webContents, ms = 900) {
  if (!webContents || webContents.isDestroyed?.()) return { ok: false };
  await ensureOverlayHost(webContents);
  const dur = Math.max(200, Math.min(4000, Number(ms) || 900));
  const hold = isAgentVisionLive(webContents);
  try {
    await webContents.executeJavaScript(
      `(() => {
        const host = document.getElementById(${JSON.stringify(OVERLAY_HOST_ID)});
        const bar = host?.shadowRoot?.querySelector('.bar');
        const fog = host?.shadowRoot?.querySelector('.fog');
        if (!bar) return false;
        bar.classList.add('on');
        fog?.classList.add('on');
        clearTimeout(host._schaiBarTimer);
        if (!host._schaiLive && !${hold ? 'true' : 'false'}) {
          host._schaiBarTimer = setTimeout(() => {
            bar.classList.remove('on');
            fog?.classList.remove('on');
          }, ${Math.max(dur, 1400)});
        }
        return true;
      })()`,
      true
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

async function showAgentFocus(webContents, ref, ms = 800) {
  if (!webContents || webContents.isDestroyed?.()) return { ok: false };
  await ensureOverlayHost(webContents);
  const safeRef = JSON.stringify(String(ref ?? ''));
  const dur = Math.max(200, Math.min(4000, Number(ms) || 800));
  try {
    const result = await webContents.executeJavaScript(
      `(() => {
        const ref = ${safeRef};
        const host = document.getElementById(${JSON.stringify(OVERLAY_HOST_ID)});
        const root = host?.shadowRoot;
        if (!root) return { ok: false, error: 'no overlay' };
        const ring = root.querySelector('.ring');
        const badge = root.querySelector('.badge');
        const bar = root.querySelector('.bar');
        const fog = root.querySelector('.fog');
        ${FIND_REF_HELPER}
        const el = ref ? findSchaiRef(ref)?.el : null;
        bar?.classList.add('on');
        fog?.classList.add('on');
        if (!el) {
          clearTimeout(host._schaiFocusTimer);
          host._schaiFocusTimer = setTimeout(() => {
            ring?.classList.remove('on');
            badge?.classList.remove('on');
            if (!host._schaiLive) {
              bar?.classList.remove('on');
              fog?.classList.remove('on');
            }
          }, ${Math.max(dur, 1400)});
          return { ok: true, focused: false };
        }
        const r = el.getBoundingClientRect();
        const pad = 6;
        const top = Math.max(0, r.top - pad);
        const left = Math.max(0, r.left - pad);
        const width = Math.max(8, r.width + pad * 2);
        const height = Math.max(8, r.height + pad * 2);
        ring.style.top = top + 'px';
        ring.style.left = left + 'px';
        ring.style.width = width + 'px';
        ring.style.height = height + 'px';
        ring.classList.add('on');
        const badgeTop = Math.max(8, top - 22);
        const badgeLeft = Math.min(window.innerWidth - 72, Math.max(8, left));
        badge.style.top = badgeTop + 'px';
        badge.style.left = badgeLeft + 'px';
        badge.classList.add('on');
        clearTimeout(host._schaiFocusTimer);
        host._schaiFocusTimer = setTimeout(() => {
          ring.classList.remove('on');
          badge.classList.remove('on');
          if (!host._schaiLive) {
            bar.classList.remove('on');
            fog?.classList.remove('on');
          }
        }, ${Math.max(dur, 1400)});
        return { ok: true, focused: true, ref, x: Math.round(left + width / 2), y: Math.round(top + height / 2) };
      })()`,
      true
    );
    return result || { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

async function clearAgentOverlay(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return { ok: false };
  liveVision.delete(webContents);
  try {
    await webContents.executeJavaScript(
      `(() => {
        const host = document.getElementById(${JSON.stringify(OVERLAY_HOST_ID)});
        if (!host) return true;
        const root = host.shadowRoot;
        root?.querySelector('.ring')?.classList.remove('on');
        root?.querySelector('.badge')?.classList.remove('on');
        root?.querySelector('.bar')?.classList.remove('on');
        root?.querySelector('.fog')?.classList.remove('on');
        root?.querySelector('.cursor')?.classList.remove('on');
        root?.querySelector('.ripple')?.classList.remove('pop');
        host._schaiLive = false;
        host._schaiRun = (host._schaiRun || 0) + 1;
        clearTimeout(host._schaiFocusTimer);
        clearTimeout(host._schaiBarTimer);
        clearTimeout(host._schaiCursorHide);
        return true;
      })()`,
      true
    );
    return { ok: true };
  } catch (_) {
    return { ok: false };
  }
}

async function moveOverlayCursor(webContents, x, y, { click = false, ms = 420 } = {}) {
  if (!webContents || webContents.isDestroyed?.()) return { ok: false };
  await ensureOverlayHost(webContents);
  const from = lastCursor.get(webContents) || {
    x: Math.max(24, (Number(x) || 0) - 90),
    y: Math.max(24, (Number(y) || 0) - 70),
  };
  const toX = Math.max(0, Number(x) || 0);
  const toY = Math.max(0, Number(y) || 0);
  const dur = Math.max(160, Math.min(900, Number(ms) || 420));
  try {
    const animation = webContents.executeJavaScript(
      `(() => {
        const host = document.getElementById(${JSON.stringify(OVERLAY_HOST_ID)});
        const root = host?.shadowRoot;
        if (!root) return Promise.resolve({ ok: false, error: 'no overlay' });
        if (document.hidden) return { ok: true, hidden: true };
        const cursor = root.querySelector('.cursor');
        const ripple = root.querySelector('.ripple');
        const bar = root.querySelector('.bar');
        const from = host._schaiCursor || { x: ${from.x}, y: ${from.y} };
        const to = { x: ${toX}, y: ${toY} };
        host._schaiCursor = to;
        bar?.classList.add('on');
        if (cursor) {
          cursor.classList.add('on');
          if (cursor.style.left === '' || cursor.style.top === '') {
            cursor.style.left = from.x + 'px';
            cursor.style.top = from.y + 'px';
          }
        }
        clearTimeout(host._schaiCursorHide);
        host._schaiRun = (host._schaiRun || 0) + 1;
        const run = host._schaiRun;
        const start = performance.now();
        const dur = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : ${dur};
        return new Promise((resolve) => {
          function frame(now) {
            if (host._schaiRun !== run) {
              resolve({ ok: false, aborted: true });
              return;
            }
            const t = Math.min(1, (now - start) / dur);
            const e = 1 - Math.pow(1 - t, 3);
            const cx = from.x + (to.x - from.x) * e;
            const cy = from.y + (to.y - from.y) * e;
            if (cursor) {
              cursor.style.left = cx + 'px';
              cursor.style.top = cy + 'px';
            }
            if (t < 1) requestAnimationFrame(frame);
            else {
              if (${click ? 'true' : 'false'} && ripple) {
                ripple.style.left = (to.x - 18) + 'px';
                ripple.style.top = (to.y - 18) + 'px';
                ripple.classList.remove('pop');
                void ripple.offsetWidth;
                ripple.classList.add('pop');
              }
              clearTimeout(host._schaiCursorHide);
              host._schaiCursorHide = setTimeout(() => {
                cursor?.classList.remove('on');
                if (!host._schaiLive) bar?.classList.remove('on');
              }, 900);
              resolve({ ok: true, x: to.x, y: to.y });
            }
          }
          requestAnimationFrame(frame);
        });
      })()`,
      true
    );
    // Background WebContents can suspend requestAnimationFrame midway through a gesture.
    const result = await Promise.race([animation, sleep(dur + 350)]);
    return result || { ok: true, x: toX, y: toY };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

async function pageFingerprint(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return null;
  try {
    return await webContents.executeJavaScript(PAGE_FINGERPRINT_SCRIPT, true);
  } catch (_) {
    return null;
  }
}

async function browserWait(webContents, ms = 350) {
  const epoch = pageActionEpoch;
  const total = Math.max(0, Number(ms) || 0);
  let left = total;
  while (left > 0) {
    if (isPageActionAborted(epoch)) return { ok: false, aborted: true, waited: total - left };
    const chunk = Math.min(50, left);
    await sleep(chunk);
    left -= chunk;
  }
  await waitForLoad(webContents, Math.min(4000, Math.max(200, total)));
  const fp = await pageFingerprint(webContents);
  return { ok: true, waited: total, fingerprint: fp };
}

function browserSnapshot(webContents) {
  return readStablePage(webContents, captureSnapshot, { publishRefs: true });
}

async function captureSnapshot(webContents, refs) {
  if (webContents && !webContents.isDestroyed?.()) {
    await flashAgentWorking(webContents, 700);
  }
  const snap = await webContents.executeJavaScript(SNAPSHOT_SCRIPT, true);
  if (!snap || snap.error) return snap;
  try {
    const pierce = await collectPierceExtras(webContents, snap, refs);
    snap.items = pierce.items;
    snap.iframes = pierce.iframes;
    snap.pierce = pierce.meta;
    if (pierce.texts?.length) {
      const allFrameText = pierce.texts.join('\n\n');
      snap.frameText = allFrameText.slice(0, 8000);
      snap.frameTextTruncated = allFrameText.length > 8000 || pierce.iframes.some(frame => frame.textTruncated);
    }
  } catch (err) {
    snap.pierce = { ok: false, error: String(err.message || err) };
  }
  return snap;
}

async function invalidatePageAgentRefs(webContents) {
  clearPierceRefs(webContents);
  if (!webContents || webContents.isDestroyed?.()) return false;
  try {
    return await webContents.executeJavaScript(
      `(() => {
        ${FIND_REF_HELPER}
        clearSchaiRefs(document);
        try {
          for (const frame of document.querySelectorAll('iframe')) {
            try { clearSchaiRefs(frame.contentDocument); } catch (_) {}
          }
        } catch (_) {}
        return true;
      })()`,
      true
    );
  } catch (_) {
    return false;
  }
}

async function resolveClickTarget(webContents, ref, focus = true) {
  const safeRef = JSON.stringify(String(ref ?? ''));
  return webContents.executeJavaScript(
    `(() => {
      ${FIND_REF_HELPER}
      const ref = ${safeRef};
      const found = findSchaiRef(ref);
      const el = found && found.el;
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const box = schaiRefBox(found);
      const x = box.x;
      const y = box.y;
      if (${!!focus}) try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) {} }
      return {
        ref,
        tag: el.tagName.toLowerCase(),
        type: (el.getAttribute('type') || '').toLowerCase(),
        role: el.getAttribute('role') || '',
        contentEditable: !!(
          el.isContentEditable ||
          el.getAttribute('contenteditable') === 'true' ||
          el.getAttribute('contenteditable') === '' ||
          el.getAttribute('contenteditable') === 'plaintext-only'
        ),
        x,
        y,
        width: box.width,
        height: box.height,
        hidden: document.hidden,
      };
    })()`,
    true
  );
}

async function cdpClick(webContents, x, y) {
  const dbg = webContents.debugger;
  let attachedHere = false;
  if (!dbg.isAttached()) {
    dbg.attach('1.3');
    attachedHere = true;
  }
  try {
    const common = {
      x: Math.max(0, Number(x) || 0),
      y: Math.max(0, Number(y) || 0),
      button: 'left',
      clickCount: 1,
      buttons: 1,
    };
    // The overlay already animates the pointer. Chromium can take a frame per
    // mouseMoved in an occluded tab, so dispatch only the actual target.
    lastCursor.set(webContents, { x: common.x, y: common.y });
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      ...common,
      buttons: 0,
    });
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...common,
    });
    await sleep(40);
    await dbg.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: common.x,
      y: common.y,
      button: 'left',
      clickCount: 1,
      buttons: 0,
    });
    return 'cdp';
  } finally {
    if (attachedHere) {
      /* leave attached — next clicks reuse */
    }
  }
}

async function cdpInsertText(webContents, text) {
  const dbg = webContents.debugger;
  if (!dbg.isAttached()) {
    dbg.attach('1.3');
  }
  await dbg.sendCommand('Input.insertText', { text: String(text ?? '') });
  return 'cdp-insertText';
}

async function cdpPressEnter(webContents) {
  const dbg = webContents.debugger;
  if (!dbg.isAttached()) {
    dbg.attach('1.3');
  }
  const base = {
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  };
  await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
  await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'char', text: '\r', ...base });
  await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  return 'cdp-enter';
}

async function jsPointerClick(webContents, ref) {
  const safeRef = JSON.stringify(String(ref ?? ''));
  return webContents.executeJavaScript(
    `(() => {
      ${FIND_REF_HELPER}
      const ref = ${safeRef};
      const { el, frame } = findSchaiRef(ref) || {};
      if (!el) return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = el.getRootNode().elementFromPoint(x,y);
      const bounds = frame?.getBoundingClientRect();
      if (!hit || !el.contains(hit) || el.matches(':disabled') ||
          (bounds && document.elementFromPoint(bounds.left+x,bounds.top+y) !== frame)) {
        return {ok:false,error:'Элемент перекрыт или недоступен. Обновите снимок страницы.'};
      }
      const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
      for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) {
        el.dispatchEvent(new PointerEvent(type, { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      el.dispatchEvent(new MouseEvent('mouseup', opts));
      // The click() below emits one click; dispatching another click here doubled
      // toggles and form submissions in the local browser_* path.
      if (typeof el.click === 'function') el.click();
      else el.dispatchEvent(new MouseEvent('click', opts));
      return { ok: true, ref, method: 'pointer' };
    })()`,
    true
  );
}

async function browserClick(webContents, ref, { background = false } = {}) {
  const epoch = pageActionEpoch;
  if (!/^e\d+$/.test(String(ref || ''))) {
    throw new Error('Некорректный ref элемента');
  }
  if (isPageActionAborted(epoch)) return { ok: false, aborted: true };
  const before = await pageFingerprint(webContents);
  await showAgentFocus(webContents, ref, 1100);
  if (isPageActionAborted(epoch)) return { ok: false, aborted: true };
  let target = await resolveClickTarget(webContents, ref);
  if (!target) {
    target = await resolvePierceRef(webContents, ref);
  }
  if (!target) {
    return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
  }

  let method = 'pointer';
  const useDom = !target.pierce && (background || target.hidden);
  try {
    if (isPageActionAborted(epoch)) return { ok: false, aborted: true };
    await moveOverlayCursor(webContents, target.x, target.y, { click: true, ms: 190 });
    if (isPageActionAborted(epoch)) return { ok: false, aborted: true };
    // Chromium can acknowledge mouse events for a hidden WebContentsView
    // without delivering them. Pick one route before dispatch, never replay
    // a successful click just because the page didn't visibly change.
    if (useDom) {
      const result = await jsPointerClick(webContents, ref);
      if (!result?.ok) return result;
      method = result.method;
    } else {
      method = await cdpClick(webContents, target.x, target.y);
    }
  } catch (err) {
    if (useDom) throw err;
    if (target.pierce) {
      const pierceClick = await clickPierceRef(webContents, ref);
      if (pierceClick?.ok) {
        await waitForLoad(webContents, 2500);
        const afterP = await pageFingerprint(webContents);
        return {
          ...pierceClick,
          beforeFingerprint: before?.sig || null,
          afterFingerprint: afterP?.sig || null,
          domChanged: !!(before?.sig && afterP?.sig && before.sig !== afterP.sig),
        };
      }
      return { ok: false, error: pierceClick?.error || err.message || 'click failed' };
    }
    const fallback = await jsPointerClick(webContents, ref);
    if (!fallback?.ok) {
      return {
        ok: false,
        error: fallback?.error || err.message || 'click failed',
      };
    }
    await sleep(280);
    const afterFb = await pageFingerprint(webContents);
    return {
      ...fallback,
      x: target.x,
      y: target.y,
      cdpError: String(err.message || err),
      beforeFingerprint: before?.sig || null,
      afterFingerprint: afterFb?.sig || null,
      domChanged: !!(before?.sig && afterFb?.sig && before.sig !== afterFb.sig),
    };
  }

  await sleep(320);
  await waitForLoad(webContents, 2500);
  const after = await pageFingerprint(webContents);
  return {
    ok: true,
    ref: String(ref),
    method,
    x: target.x,
    y: target.y,
    tag: target.tag,
    role: target.role,
    contentEditable: !!target.contentEditable,
    beforeFingerprint: before?.sig || null,
    afterFingerprint: after?.sig || null,
    domChanged: !!(before?.sig && after?.sig && before.sig !== after.sig),
  };
}

async function inspectRef(webContents, ref) {
  const safeRef = JSON.stringify(String(ref ?? ''));
  return webContents.executeJavaScript(
    `(() => {
      ${FIND_REF_HELPER}
      const ref = ${safeRef};
      const el = (findSchaiRef(ref) || {}).el;
      if (!el) return null;
      const type = (el.getAttribute('type') || '').toLowerCase();
      const name = (el.getAttribute('name') || '').toLowerCase();
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const contentEditable =
        el.isContentEditable ||
        el.getAttribute('contenteditable') === 'true' ||
        el.getAttribute('contenteditable') === '' ||
        el.getAttribute('contenteditable') === 'plaintext-only';
      const isPassword =
        type === 'password' ||
        ac.includes('password') ||
        /pass|pwd|secret|token/.test(name);
      return {
        tag: el.tagName.toLowerCase(),
        type,
        name,
        role,
        contentEditable: !!contentEditable,
        isPassword,
        url: location.href,
      };
    })()`,
    true
  );
}

async function focusAndPrepareEditable(webContents, ref) {
  const safeRef = JSON.stringify(String(ref ?? ''));
  return webContents.executeJavaScript(
    `(() => {
      ${FIND_REF_HELPER}
      const ref = ${safeRef};
      const el = (findSchaiRef(ref) || {}).el;
      if (!el) return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      if (!el.isContentEditable && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
        return { ok: false, error: 'Выберите текстовое поле из свежего снимка.' };
      }
      if (el.disabled || el.readOnly || /^(button|submit|reset|checkbox|radio|file|image|color|range|hidden)$/i.test(el.type)) {
        return { ok: false, error: 'В этот элемент нельзя ввести текст.' };
      }
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) {} }
      const ce =
        el.isContentEditable ||
        el.getAttribute('contenteditable') === 'true' ||
        el.getAttribute('contenteditable') === '' ||
        el.getAttribute('contenteditable') === 'plaintext-only';
      if (ce) {
        try {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (_) {}
        // Clear placeholder-only empty composers
        const txt = String(el.innerText || el.textContent || '').trim();
        const ph = (
          el.getAttribute('data-placeholder') ||
          el.getAttribute('aria-placeholder') ||
          el.getAttribute('placeholder') ||
          ''
        ).trim();
        if (!txt || (ph && txt === ph)) {
          el.textContent = '';
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
        }
      } else if ('value' in el) {
        try {
          el.select?.();
        } catch (_) {}
      }
      const r = el.getBoundingClientRect();
      return {
        ok: true,
        ref,
        contentEditable: !!ce,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || '',
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      };
    })()`,
    true
  );
}

async function browserType(webContents, ref, text, submit = false) {
  const epoch = pageActionEpoch;
  if (isPageActionAborted(epoch)) return { ok: false, aborted: true };
  const safeText = JSON.stringify(String(text ?? ''));
  const safeRef = JSON.stringify(String(ref ?? ''));
  const meta = (await inspectRef(webContents, ref)) || inspectPierceRef(webContents, ref);
  if (!meta) {
    return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
  }

  if (meta.pierce) {
    const typed = await typePierceRef(webContents, ref, text, submit);
    if (!typed?.ok) return typed || { ok: false, error: 'Не удалось ввести текст' };
    return typed;
  }

  await showAgentFocus(webContents, ref, 1100);
  if (isPageActionAborted(epoch)) return { ok: false, aborted: true };
  const prepared = await focusAndPrepareEditable(webContents, ref);
  if (!prepared?.ok) {
    return prepared || { ok: false, error: 'Не удалось сфокусировать поле' };
  }

  let method = 'js';
  const wantsCdp = true;

  if (wantsCdp) {
    try {
      // Click into the composer via CDP for frameworks that ignore JS focus
      if (prepared.x != null && prepared.y != null) {
        try {
          await moveOverlayCursor(webContents, prepared.x, prepared.y, { click: true, ms: 380 });
          await cdpClick(webContents, prepared.x, prepared.y);
        } catch (_) {
          /* ignore */
        }
      }
      // The physical click collapses the selection. Restore it immediately before insertion
      // so retries replace the field instead of appending a duplicate value.
      if (isPageActionAborted(epoch)) return { ok: false, aborted: true };
      const focused = await focusAndPrepareEditable(webContents, ref);
      if (!focused?.ok) return focused;
      await cdpInsertText(webContents, String(text ?? ''));
      method = 'cdp-insertText';
      // Also mirror into DOM for React/Vue controlled contenteditable that listen to input
      await webContents.executeJavaScript(
        `(() => {
          ${FIND_REF_HELPER}
          const ref = ${safeRef};
          const text = ${safeText};
          const el = (findSchaiRef(ref) || {}).el;
          if (!el) return false;
          if (el.isContentEditable || el.getAttribute('contenteditable')) {
            const current = String(el.innerText || el.textContent || '').trim();
            if (!current || current.length < text.length) {
              // Keep caret at end; do not wipe if CDP already filled
              if (!current) {
                el.textContent = text;
                el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
              }
            }
          }
          return true;
        })()`,
        true
      );
    } catch (err) {
      method = 'js-fallback';
      const script = `(() => {
        ${FIND_REF_HELPER}
        const ref = ${safeRef};
        const text = ${safeText};
        const el = (findSchaiRef(ref) || {}).el;
        if (!el) return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
        el.focus();
        if (el.isContentEditable || el.getAttribute('contenteditable')) {
          el.textContent = text;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
          return { ok: true, ref, length: text.length, method: 'js-contenteditable' };
        }
        const proto = el instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set && 'value' in el) desc.set.call(el, text);
        else if ('value' in el) el.value = text;
        else return { ok: false, error: 'В этот элемент нельзя ввести текст' };
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, ref, length: text.length, method: 'js-value' };
      })()`;
      const fallback = await webContents.executeJavaScript(script, true);
      if (!fallback?.ok) {
        return {
          ok: false,
          error: fallback?.error || err.message || 'type failed',
        };
      }
      method = fallback.method || method;
    }
  } else {
    const script = `(() => {
      ${FIND_REF_HELPER}
      const ref = ${safeRef};
      const text = ${safeText};
      const el = (findSchaiRef(ref) || {}).el;
      if (!el) return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.focus();
      const proto = el instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set && 'value' in el) {
        desc.set.call(el, text);
      } else if ('value' in el) {
        el.value = text;
      } else if (el.isContentEditable) {
        el.textContent = text;
      } else {
        return { ok: false, error: 'В этот элемент нельзя ввести текст' };
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, ref, length: text.length, method: 'js-value' };
    })()`;
    const result = await webContents.executeJavaScript(script, true);
    if (!result?.ok) return result;
    method = result.method || 'js-value';
  }

  if (submit) {
    try {
      await cdpPressEnter(webContents);
      method = `${method}+enter`;
    } catch (_) {
      await webContents.executeJavaScript(
        `(() => {
          ${FIND_REF_HELPER}
          const ref = ${safeRef};
          const el = (findSchaiRef(ref) || {}).el;
          if (!el) return false;
          const form = el.form || el.closest('form');
          if (form) form.requestSubmit ? form.requestSubmit() : form.submit();
          else {
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
            el.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
          }
          return true;
        })()`,
        true
      );
      method = `${method}+js-enter`;
    }
    await sleep(250);
  }

  const result = {
    ok: true,
    ref: String(ref),
    length: String(text ?? '').length,
    method,
    contentEditable: !!(prepared.contentEditable || meta.contentEditable),
  };
  if (meta?.isPassword) result.isPassword = true;
  return result;
}

async function browserSelection(webContents) {
  return webContents.executeJavaScript(
    `({ url: location.href, title: document.title, selection: String(window.getSelection?.() || '').slice(0, 4000) })`,
    true
  );
}

const PAGE_TEXT_SCRIPT = `(() => {
  const pick = () => {
    const main = document.querySelector('main, article, [role="main"]');
    const root = main || document.body;
    if (!root) return '';
    const clone = root.cloneNode(true);
    for (const sel of ['script', 'style', 'noscript', 'svg', '#schai-agent-overlay']) {
      clone.querySelectorAll(sel).forEach((n) => n.remove());
    }
    return String(clone.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim();
  };
  const text = pick().slice(0, 12000);
  const selection = String(window.getSelection?.() || '').slice(0, 4000);
  const composers = [...document.querySelectorAll(
    '[contenteditable="true"],[contenteditable=""],[role="textbox"],textarea'
  )]
    .slice(0, 8)
    .map((el, i) => {
      const ph =
        el.getAttribute('placeholder') ||
        el.getAttribute('aria-placeholder') ||
        el.getAttribute('data-placeholder') ||
        el.getAttribute('aria-label') ||
        '';
      return {
        i,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || '',
        placeholder: String(ph).slice(0, 80),
        text: String(el.innerText || el.value || '').trim().slice(0, 80),
        ref: el.getAttribute('data-schai-ref') || '',
      };
    });
  return {
    url: location.href,
    title: document.title,
    selection,
    text,
    composers,
  };
})()`;

/**
 * Set several form controls at once by ref — inputs, textareas, selects,
 * checkboxes, radios, contenteditable. Dispatches the events React/Vue listen to.
 * @param {Array<{ref:string,value:any}>} fields
 */
async function browserFill(webContents, fields) {
  const list = (Array.isArray(fields) ? fields : [])
    .map((f) => ({ ref: String(f?.ref || ''), value: f?.value }))
    .filter((f) => /^e\d+$/.test(f.ref));
  if (!list.length) return { ok: false, error: 'Нужен fields: [{ref, value}] с ref из browser_snapshot' };
  const safeFields = JSON.stringify(list);
  const result = await webContents.executeJavaScript(
    `(() => {
      ${FIND_REF_HELPER}
      const fields = ${safeFields};
      const fire = (el, types) => { for (const t of types) { try { el.dispatchEvent(t === 'input' ? new InputEvent('input', { bubbles: true, inputType: 'insertText' }) : new Event(t, { bubbles: true })); } catch (_) {} } };
      const setNative = (el, value) => {
        const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype
          : el instanceof HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, value); else el.value = value;
      };
      const truthy = (v) => v === true || /^(true|1|yes|on|да|checked|check|вкл)$/i.test(String(v).trim());
      const falsy = (v) => v === false || /^(false|0|no|off|нет|unchecked|uncheck|выкл)$/i.test(String(v).trim());
      const out = [];
      for (const f of fields) {
        const hit = findSchaiRef(f.ref);
        const el = hit && hit.el;
        if (!el) { out.push({ ref: f.ref, ok: false, error: 'Элемент не найден — сделай новый browser_snapshot' }); continue; }
        if (el.disabled || el.readOnly || el.matches(':disabled,[aria-disabled="true"]')) {
          out.push({ref:f.ref,ok:false,error:'Поле недоступно для изменения'});continue;
        }
        try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
        const tag = el.tagName.toLowerCase();
        const type = String(el.getAttribute('type') || '').toLowerCase();
        const role = String(el.getAttribute('role') || '').toLowerCase();
        try {
          if (tag === 'select') {
            const want = String(f.value ?? '').trim().toLowerCase();
            const opts = Array.from(el.options || []);
            const opt = opts.find((o) => String(o.value).toLowerCase() === want)
              || opts.find((o) => String(o.text).trim().toLowerCase() === want)
              || opts.find((o) => String(o.text).trim().toLowerCase().includes(want) && want.length > 1);
            if (!opt) { out.push({ ref: f.ref, ok: false, error: 'Нет такого варианта. Доступно: ' + opts.map((o) => o.text.trim()).slice(0, 20).join(' | ') }); continue; }
            setNative(el, opt.value);
            fire(el, ['input', 'change']);
            out.push({ ref:f.ref,ok:el.value===opt.value,kind:'select',selected:el.selectedOptions[0]?.text?.trim(),...(el.value===opt.value?{}:{error:'Вариант не выбран'}) });
            continue;
          }
          if (type === 'checkbox' || role === 'checkbox' || role === 'switch') {
            const current = typeof el.checked === 'boolean' ? el.checked : el.getAttribute('aria-checked') === 'true';
            if (!truthy(f.value) && !falsy(f.value)) { out.push({ref:f.ref,ok:false,error:'Укажите true или false'});continue; }
            const target = truthy(f.value);
            if (current !== target) { el.focus(); el.click(); }
            const now = typeof el.checked === 'boolean' ? el.checked : el.getAttribute('aria-checked') === 'true';
            if (now !== target && typeof el.checked === 'boolean') { el.checked = target; fire(el, ['input', 'change']); }
            const checked=typeof el.checked==='boolean'?el.checked:el.getAttribute('aria-checked')==='true';
            out.push({ref:f.ref,ok:checked===target,kind:'checkbox',checked,...(checked===target?{}:{error:'Флажок не изменился'})});
            continue;
          }
          if (type === 'radio' || role === 'radio') {
            if (!el.checked) { el.focus(); el.click(); }
            if (!el.checked && typeof el.checked === 'boolean') { el.checked = true; fire(el, ['input', 'change']); }
            const checked=typeof el.checked==='boolean'?el.checked:el.getAttribute('aria-checked')==='true';
            out.push({ref:f.ref,ok:checked,kind:'radio',checked,...(checked?{}:{error:'Вариант не выбран'})});
            continue;
          }
          if (el.isContentEditable || el.getAttribute('contenteditable') !== null) {
            el.focus();
            el.textContent = String(f.value ?? '');
            fire(el, ['input']);
            out.push({ ref: f.ref, ok: true, kind: 'contenteditable', length: String(f.value ?? '').length });
            continue;
          }
          if (tag === 'input' || tag === 'textarea') {
            if (type === 'file') { out.push({ ref: f.ref, ok: false, error: 'Поле выбора файла заполнить нельзя' }); continue; }
            el.focus();
            setNative(el, String(f.value ?? ''));
            fire(el, ['input', 'change']);
            el.blur();
            const ok=String(el.value)===String(f.value);
            const sensitive=type==='password'||el.autocomplete==='one-time-code';
            out.push({ ref:f.ref,ok,kind:tag,value:sensitive?'[скрыто]':String(el.value).slice(0,80),...(ok?{}:{error:'Проверьте значение, сайт изменил или отклонил ввод'}) });
            continue;
          }
          out.push({ ref: f.ref, ok: false, error: 'Элемент <' + tag + '> не является полем формы — для кнопок используй browser_click' });
        } catch (e) {
          out.push({ ref: f.ref, ok: false, error: String(e && e.message || e) });
        }
      }
      return { ok: out.every((r) => r.ok), results: out, url: location.href };
    })()`,
    true
  );
  return result || { ok: false, error: 'fill failed' };
}

function browserPageText(webContents) {
  return readStablePage(webContents, capturePageText);
}

async function capturePageText(webContents) {
  const mainFrame = webContents.mainFrame;
  const result = await webContents.executeJavaScript(PAGE_TEXT_SCRIPT);
  const childFrames = mainFrame.framesInSubtree.filter((frame) => frame !== mainFrame);
  if (!childFrames.length) return result;

  const pages = new Map();
  const readFrames = Promise.allSettled(childFrames.map(async (frame) => {
    const page = await frame.executeJavaScript(PAGE_TEXT_SCRIPT);
    pages.set(frame, page);
  }));
  let timeout;
  try {
    await Promise.race([readFrames, new Promise((resolve) => { timeout = setTimeout(resolve, 1800); })]);
  } finally {
    clearTimeout(timeout);
  }
  const frames = childFrames.filter((frame) => !frame.isDestroyed()).map((frame) => {
    const page = pages.get(frame);
    return page && page.url === frame.url ? { ...page, reachable: true } : { url: frame.url, reachable: false };
  });
  result.iframes = frames.map(({ title, url, reachable }) => ({ title, url, reachable }));
  const frameText = frames.map(({ text }) => text).filter(Boolean).join('\n\n').slice(0, 8000);
  if (frameText) {
    result.frameText = frameText;
    result.text = [result.text.slice(0, 8000), frameText].filter(Boolean).join('\n\n').slice(0, 16000);
  }
  return result;
}

/**
 * Capture visible page as JPEG base64 (no data: prefix).
 */
function browserScreenshot(webContents, options) {
  return readStablePage(webContents, wc => captureScreenshot(wc, options));
}

async function captureScreenshot(webContents, { maxWidth = 1280, quality = 72 } = {}) {
  if (!webContents || webContents.isDestroyed?.()) {
    throw new Error('Нет активной вкладки');
  }
  let image;
  try { image = await webContents.capturePage(); } catch { /* no compositor surface behind the chat */ }
  if (!image || image.isEmpty()) {
    // Request a paint of just this tab's visible viewport, even behind the chat.
    // Never substitute the desktop or a different foreground tab.
    const dbg = webContents.debugger;
    const attached = dbg.isAttached();
    let timeout;
    try {
      if (!attached) dbg.attach('1.3');
      const capture = async () => {
        const {cssVisualViewport: view} = await dbg.sendCommand('Page.getLayoutMetrics');
        const width = Math.min(4096, Math.max(1, view.clientWidth));
        const height = Math.min(4096, Math.max(1, view.clientHeight));
        return dbg.sendCommand('Page.captureScreenshot', {
          format: 'jpeg', quality, fromSurface: true, captureBeyondViewport: true,
          clip: {x:view.pageX, y:view.pageY, width, height, scale: Math.min(1, maxWidth / width)},
        });
      };
      const {data} = await Promise.race([capture(), new Promise((_,reject)=>{
        timeout=setTimeout(()=>reject(Error('Не удалось получить снимок вкладки вовремя.')),8000);
      })]);
      image = require('electron').nativeImage.createFromBuffer(Buffer.from(data,'base64'));
    } finally {
      clearTimeout(timeout);
      if (!attached && !webContents.isDestroyed() && dbg.isAttached()) dbg.detach();
    }
  }
  if (!image || image.isEmpty()) throw new Error('Пустой скриншот страницы');
  let out = image;
  const size = image.getSize();
  if (size.width > maxWidth) {
    const ratio = maxWidth / size.width;
    out = image.resize({
      width: maxWidth,
      height: Math.max(1, Math.round(size.height * ratio)),
      quality: 'better',
    });
  }
  const jpeg = out.toJPEG(quality);
  return {
    mime: 'image/jpeg',
    base64: Buffer.from(jpeg).toString('base64'),
    width: out.getSize().width,
    height: out.getSize().height,
    bytes: jpeg.length,
  };
}

// Page-local input only: no system shortcuts or shell commands. Validate all
// action names in the main process before dispatching to a live target.
async function browserControl(wc, args, signal, background = false) {
  const action=String(args.action||'');
  const epoch=pageActionEpoch;
  const check=()=>{
    signal?.throwIfAborted();
    if (isPageActionAborted(epoch) || wc.isDestroyed()) throw new Error('Действие отменено');
  };
  check();
  if (['back','forward','reload'].includes(action)) {
    const history=wc.navigationHistory;
    if (action==='reload') wc.reload();
    else {
      const back=action==='back';
      if(!(back ? history.canGoBack() : history.canGoForward())) throw new Error('Нет страницы в этом направлении');
      if(back) history.goBack(); else history.goForward();
    }
    await sleep(120);
    await waitForLoad(wc,4500);
  } else if (action==='scroll') {
    const dy=Number(args.dy ?? 640);
    if(!Number.isFinite(dy) || dy===0) throw new Error('Укажите вертикальное смещение dy');
    await wc.executeJavaScript('window.scrollBy({top:'+Math.max(-3000,Math.min(3000,dy))+',behavior:"instant"})',true);
  } else if(action==='hover') {
    const ref=String(args.ref||'');
    if(!ref) throw new Error('Нужен ref из снимка');
    const target=await resolveClickTarget(wc,ref,false) || await resolvePierceRef(wc,ref);
    check();
    if(!target) throw new Error('Не удалось найти элемент. Обновите снимок.');
    if(!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:target.x,y:target.y,button:'none',buttons:0});
  } else if (action==='key') {
    const key=String(args.key||'');
    const codes={Enter:13,Tab:9,Escape:27,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Home:36,End:35,PageUp:33,PageDown:34};
    if(!Object.hasOwn(codes,key)) throw new Error('Укажите клавишу из списка');
    if (background && key === 'Escape') {
      // A hidden tab may have no focused Chromium widget. Deliver Escape
      // inside its document, respecting handlers that keep the dialog open.
      await wc.executeJavaScript(`(() => {
        const el = document.activeElement || document.body;
        const dialog = el?.closest('dialog[open]');
        const options = { key:'Escape', code:'Escape', keyCode:27, bubbles:true, composed:true, cancelable:true };
        const allowed = el.dispatchEvent(new KeyboardEvent('keydown', options));
        el.dispatchEvent(new KeyboardEvent('keyup', options));
        if (allowed && dialog?.open) dialog.requestClose?.();
      })()`, true);
      check();
      return {ok:true,action};
    }
    if(!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    const params={key,code:key,windowsVirtualKeyCode:codes[key]};
    await wc.debugger.sendCommand('Input.dispatchKeyEvent',{...params,type:'keyDown',...(key==='Enter'?{text:'\r'}:{})});
    await wc.debugger.sendCommand('Input.dispatchKeyEvent',{...params,type:'keyUp'});
  } else throw new Error('Неизвестное действие со страницей');
  await sleep(180);
  check();
  return {ok:true,action};
}

module.exports = {
  _SNAPSHOT_SCRIPT: SNAPSHOT_SCRIPT,
  browserSnapshot,
  invalidatePageAgentRefs,
  browserClick,
  browserControl,
  browserType,
  browserSelection,
  browserPageText,
  browserFill,
  browserScreenshot,
  browserWait,
  inspectRef,
  inspectPierceRef,
  pageFingerprint,
  showAgentFocus,
  flashAgentWorking,
  setAgentVisionLive,
  setAgentAttached,
  isAgentAttached,
  isAgentVisionLive,
  moveOverlayCursor,
  clearAgentOverlay,
  abortPageAgentActions,
  stopPageAgentWork,
  ensureOverlayHost,
  ACCENT_WARM,
  ACCENT_COOL,
};
