'use strict';

/**
 * Deep in-page find: Chromium findInPage misses closed Shadow DOM,
 * cross-origin iframes and some virtualized widgets. We walk those
 * trees via isolated worlds / CDP and highlight the active hit.
 */

const { collectPierceExtras, evaluateInAllFrames } = require('./cdp-pierce');

/** @type {WeakMap<object, { query: string, hits: object[], index: number }>} */
const deepState = new WeakMap();

const WALK_FIND_SCRIPT = `(query, matchCase) => {
  const q = String(query || '');
  if (!q) return { matches: 0, hits: [] };
  const needle = matchCase ? q : q.toLowerCase();
  const hits = [];
  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    try {
      const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      const style = view.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
    } catch (_) {}
    return true;
  }
  function addHit(el, snippet) {
    if (!visible(el)) return;
    const r = el.getBoundingClientRect();
    hits.push({
      snippet: String(snippet || '').slice(0, 80),
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
    });
  }
  function walk(root) {
    if (!root) return;
    let texts = [];
    try {
      const doc = root.nodeType === 9 ? root : root.ownerDocument || document;
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) texts.push(node);
    } catch (_) {
      texts = [];
    }
    for (const node of texts) {
      const raw = String(node.nodeValue || '');
      const hay = matchCase ? raw : raw.toLowerCase();
      if (hay.includes(needle)) addHit(node.parentElement || node, raw.trim());
    }
    let all = [];
    try { all = root.querySelectorAll ? root.querySelectorAll('*') : []; } catch (_) { all = []; }
    for (const el of all) {
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  }
  walk(document);
  try {
    for (const frame of document.querySelectorAll('iframe')) {
      try { if (frame.contentDocument) walk(frame.contentDocument); } catch (_) {}
    }
  } catch (_) {}
  return { matches: hits.length, hits: hits.slice(0, 400) };
}`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function clearDeepFind(webContents) {
  deepState.delete(webContents);
}

function currentDeep(webContents) {
  return deepState.get(webContents) || null;
}

async function evalWalk(webContents, text, matchCase) {
  const q = JSON.stringify(String(text || ''));
  const mc = matchCase ? 'true' : 'false';
  return webContents.executeJavaScript(`(${WALK_FIND_SCRIPT})(${q}, ${mc})`, true);
}

async function collectDeepHits(webContents, text, matchCase) {
  const hits = [];
  try {
    const local = await evalWalk(webContents, text, matchCase);
    for (const hit of local?.hits || []) hits.push({ ...hit, source: 'dom' });
  } catch (_) {
    /* ignore */
  }
  try {
    const q = JSON.stringify(String(text || ''));
    const mc = matchCase ? 'true' : 'false';
    const framed = await evaluateInAllFrames(
      webContents,
      `(${WALK_FIND_SCRIPT})(${q}, ${mc})`,
      { skipMain: true }
    );
    for (const row of framed) {
      for (const hit of row.value?.hits || []) {
        hits.push({
          ...hit,
          x: Math.round((hit.x || 0) + (row.offset?.left || 0)),
          y: Math.round((hit.y || 0) + (row.offset?.top || 0)),
          source: 'iframe',
        });
      }
    }
  } catch (_) {
    /* frames optional */
  }
  try {
    const snap = { items: [] };
    const pierce = await collectPierceExtras(webContents, snap);
    const needle = matchCase ? String(text) : String(text).toLowerCase();
    for (const item of pierce?.items || []) {
      const hay = matchCase
        ? String(item.text || item.name || '')
        : String(item.text || item.name || '').toLowerCase();
      if (!hay.includes(needle)) continue;
      hits.push({
        snippet: String(item.text || item.name || '').slice(0, 80),
        x: item.x,
        y: item.y,
        ref: item.ref,
        source: item.pierce || 'pierce',
      });
    }
  } catch (_) {
    /* pierce optional */
  }
  const seen = new Set();
  const unique = [];
  for (const hit of hits) {
    const key = [hit.source, Math.round((hit.x || 0) / 8), Math.round((hit.y || 0) / 8), hit.snippet].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(hit);
  }
  return unique;
}

async function revealHit(webContents, hit) {
  if (!hit) return false;
  const x = Number(hit.x) || 0;
  const y = Number(hit.y) || 0;
  try {
    await webContents.executeJavaScript(
      `(() => {
        const x = ${x};
        const y = ${y};
        const el = document.elementFromPoint(x, y);
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'nearest' });
        try {
          for (const old of document.querySelectorAll('[data-schai-find-hit]')) {
            old.removeAttribute('data-schai-find-hit');
            old.style.outline = old.getAttribute('data-schai-find-outline') || '';
            old.removeAttribute('data-schai-find-outline');
          }
        } catch (_) {}
        if (el) {
          el.setAttribute('data-schai-find-hit', '1');
          el.setAttribute('data-schai-find-outline', el.style.outline || '');
          el.style.outline = '2px solid #4f8cff';
        }
        return true;
      })()`,
      true
    );
  } catch (_) {
    return false;
  }
  return true;
}

async function deepFindInPage(webContents, options = {}) {
  if (!webContents || webContents.isDestroyed?.()) {
    return { matches: 0, activeMatchOrdinal: 0, finalUpdate: true, deep: true };
  }
  const query = String(options.text || '');
  const matchCase = options.matchCase === true;
  const forward = options.forward !== false;
  if (!query) {
    clearDeepFind(webContents);
    return { matches: 0, activeMatchOrdinal: 0, finalUpdate: true, deep: true };
  }
  let state = deepState.get(webContents);
  const same = state && state.query === query;
  if (!same || !options.findNext) {
    const hits = await collectDeepHits(webContents, query, matchCase);
    state = { query, hits, index: hits.length ? 0 : -1 };
    deepState.set(webContents, state);
  } else if (state.hits.length) {
    const delta = forward ? 1 : -1;
    state.index = (state.index + delta + state.hits.length) % state.hits.length;
  }
  if (!state.hits.length) {
    return { matches: 0, activeMatchOrdinal: 0, finalUpdate: true, deep: true };
  }
  await revealHit(webContents, state.hits[state.index]);
  await sleep(10);
  return {
    matches: state.hits.length,
    activeMatchOrdinal: state.index + 1,
    finalUpdate: true,
    deep: true,
  };
}

module.exports = {
  deepFindInPage,
  clearDeepFind,
  currentDeep,
};
