'use strict';

/**
 * Claude-parity page pierce: cross-origin iframes + closed Shadow DOM.
 *
 * JS in the page world cannot read those trees. CDP can:
 *   - Page.getFrameTree + isolated world in each frame (any origin)
 *   - DOM.getDocument({ pierce: true }) + Accessibility for closed shadows
 *
 * Extra refs are stored in the main process and clicked/typed via CDP Input.
 */

const INTERESTING_AX = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'switch',
  'slider',
  'spinbutton',
  'listbox',
  'treeitem',
]);

const INTERESTING_TAGS = new Set([
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'summary',
  'option',
]);

const FRAME_COLLECT_SCRIPT = `(() => {
  const MATCH =
    'a,button,input,textarea,select,summary,' +
    '[role="button"],[role="link"],[role="tab"],[role="menuitem"],' +
    '[role="checkbox"],[role="radio"],[role="textbox"],[role="searchbox"],[role="combobox"],' +
    '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
  const seen = new Set();
  const items = [];
  function vis(el) {
    if (!el || !el.getBoundingClientRect) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    let style;
    try {
      const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      style = view.getComputedStyle(el);
    } catch (_) {
      return null;
    }
    if (style.visibility === 'hidden' || style.display === 'none' || style.pointerEvents === 'none') {
      return null;
    }
    return r;
  }
  function collect(root) {
    if (!root || !root.querySelectorAll) return;
    let list = [];
    try { list = [...root.querySelectorAll(MATCH)]; } catch (_) { list = []; }
    for (const el of list) {
      if (seen.has(el)) continue;
      seen.add(el);
      const r = vis(el);
      if (!r) continue;
      const role = el.getAttribute('role') || '';
      const type = (el.getAttribute('type') || '').toLowerCase();
      const ce = !!(
        el.isContentEditable ||
        el.getAttribute('contenteditable') === 'true' ||
        el.getAttribute('contenteditable') === '' ||
        el.getAttribute('contenteditable') === 'plaintext-only'
      );
      const sensitive = type === 'password' || /pass|pwd|secret|token|otp|cvv/.test(
        String(el.getAttribute('name') || el.getAttribute('autocomplete') || '')
      );
      const text = (
        el.innerText ||
        (sensitive ? '[REDACTED]' : el.value) ||
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('title') ||
        ''
      ).toString().trim().slice(0, 120);
      items.push({
        tag: String(el.tagName || '').toLowerCase(),
        role,
        type,
        contentEditable: ce,
        sensitive: !!sensitive,
        text,
        href: el.href || el.getAttribute('href') || '',
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
      if (items.length >= 180) return;
    }
    let all = [];
    try { all = root.querySelectorAll('*'); } catch (_) { all = []; }
    for (const el of all) {
      if (el.shadowRoot) collect(el.shadowRoot);
      if (items.length >= 180) return;
    }
  }
  collect(document);
  const documentText = String((document.body && document.body.innerText) || '');
  return {
    url: location.href,
    title: document.title,
    text: documentText.slice(0, 4000),
    textTruncated: documentText.length > 4000,
    items,
  };
})()`;

/** @type {WeakMap<object, Map<string, object>>} */
const pierceRefs = new WeakMap();
const pendingSnapshots = new WeakMap();

function originOf(url) {
  try {
    return new URL(String(url || '')).origin;
  } catch (_) {
    return '';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function attachDebugger(webContents) {
  if (!webContents || webContents.isDestroyed?.()) {
    throw new Error('Нет активной вкладки');
  }
  const dbg = webContents.debugger;
  if (!dbg.isAttached()) {
    try {
      dbg.attach('1.3');
    } catch (err) {
      if (!/already attached/i.test(String(err.message || err))) throw err;
    }
  }
  return dbg;
}

async function enableDomains(dbg) {
  for (const domain of ['Page.enable', 'DOM.enable', 'Runtime.enable', 'Accessibility.enable']) {
    try {
      await dbg.sendCommand(domain);
    } catch (_) {
      /* already enabled or unsupported */
    }
  }
}

function walkFrameTree(tree, acc = [], depth = 0) {
  if (!tree || !tree.frame) return acc;
  acc.push({
    id: tree.frame.id,
    parentId: tree.frame.parentId || '',
    name: tree.frame.name || '',
    url: tree.frame.url || '',
    depth,
  });
  for (const child of tree.childFrames || []) walkFrameTree(child, acc, depth + 1);
  return acc;
}

function quadBox(quad) {
  if (!Array.isArray(quad) || quad.length < 8) return null;
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const width = right - left;
  const height = bottom - top;
  if (width < 2 || height < 2) return null;
  return {
    x: Math.round(left + width / 2),
    y: Math.round(top + height / 2),
    width: Math.round(width),
    height: Math.round(height),
    left: Math.round(left),
    top: Math.round(top),
  };
}

function looseKey(item) {
  return [
    String(item.role || item.tag || '').toLowerCase(),
    String(item.text || item.name || '')
      .toLowerCase()
      .slice(0, 80),
  ].join('|');
}

/**
 * Тот же элемент в двух снимках (DOM и дерево доступности) носит разные имена:
 * у DOM — текст/значение («— выберите — Москва Казань», «base»), у AX — подпись
 * («Город», «Базовый»). Поэтому сверяем ещё и по роли + центру: одно место на
 * экране = один элемент. Иначе форма получала дубли (e17–e22 к e2–e15), и слабая
 * модель вводила город в дубль мимо списка (12.10.2026).
 */
const ROLE_ALIAS = {
  select: 'combobox', 'select-one': 'combobox', textarea: 'textbox', input: 'textbox', a: 'link',
  button: 'button', radio: 'radio', checkbox: 'checkbox', option: 'option', search: 'searchbox',
};
function posRole(item) {
  const type = String(item.type || '').toLowerCase();
  if (type === 'radio' || type === 'checkbox' || type === 'submit' || type === 'button') {
    return type === 'submit' ? 'button' : type;
  }
  const role = String(item.role || '').toLowerCase();
  if (role) return ROLE_ALIAS[role] || role;
  const tag = String(item.tag || '').toLowerCase();
  return ROLE_ALIAS[tag] || tag;
}
function posKey(item) {
  if (item.x == null || item.y == null) return '';
  return [posRole(item), Math.round((item.x || 0) / 8), Math.round((item.y || 0) / 8)].join('|');
}

function dedupeKey(item) {
  const role = String(item.role || item.tag || '').toLowerCase();
  const text = String(item.text || item.name || '')
    .toLowerCase()
    .slice(0, 80);
  if (item.x == null || item.y == null) {
    return ['id', item.ref || '', role, text].join('|');
  }
  return [role, text, Math.round((item.x || 0) / 10), Math.round((item.y || 0) / 10)].join('|');
}

function nextRefIndex(items) {
  let max = -1;
  for (const item of items || []) {
    const m = /^e(\d+)$/.exec(String(item.ref || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function clearPierceRefs(webContents) {
  pierceRefs.delete(webContents);
}

function inspectPierceRef(webContents, ref) {
  const item = pierceRefs.get(webContents)?.get(String(ref || ''));
  if (!item) return null;
  return {
    tag: item.tag || '',
    type: item.type || '',
    name: item.name || '',
    role: item.role || '',
    contentEditable: !!item.contentEditable,
    isPassword: !!item.sensitive,
    url: item.url || '',
    pierce: true,
  };
}

async function evaluateInFrame(dbg, frameId, expression) {
  let executionContextId;
  try {
    const created = await dbg.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: 'schai-pierce',
      grantUniveralAccess: true,
    });
    executionContextId = created.executionContextId;
  } catch (_) {
    const created = await dbg.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: 'schai-pierce',
    });
    executionContextId = created.executionContextId;
  }
  const ev = await dbg.sendCommand('Runtime.evaluate', {
    expression,
    contextId: executionContextId,
    returnByValue: true,
    awaitPromise: false,
  });
  if (ev.exceptionDetails) {
    const text =
      ev.exceptionDetails.text ||
      ev.exceptionDetails.exception?.description ||
      'frame evaluate failed';
    throw new Error(text);
  }
  return ev.result?.value;
}

async function frameOffset(dbg, frameId) {
  try {
    await dbg.sendCommand('DOM.getDocument', { depth: 0 });
  } catch (_) {
    /* ignore */
  }
  try {
    const owner = await dbg.sendCommand('DOM.getFrameOwner', { frameId });
    const backendNodeId = owner.backendNodeId || owner.nodeId;
    if (!backendNodeId && owner.nodeId == null) return { x: 0, y: 0, left: 0, top: 0 };
    const quads = await dbg.sendCommand('DOM.getContentQuads', {
      backendNodeId: owner.backendNodeId,
      nodeId: owner.backendNodeId ? undefined : owner.nodeId,
    });
    const box = quadBox(quads.quads?.[0]);
    if (!box) return { x: 0, y: 0, left: 0, top: 0 };
    return { x: box.x, y: box.y, left: box.left, top: box.top, width: box.width, height: box.height };
  } catch (_) {
    return { x: 0, y: 0, left: 0, top: 0 };
  }
}

async function boxForBackend(dbg, backendNodeId) {
  if (!backendNodeId) return null;
  try {
    const quads = await dbg.sendCommand('DOM.getContentQuads', { backendNodeId });
    return quadBox(quads.quads?.[0]);
  } catch (_) {
    return null;
  }
}

function axRole(node) {
  return String(node?.role?.value || '').toLowerCase();
}

function axName(node) {
  return String(node?.name?.value || node?.description?.value || '').trim();
}

async function collectAxFrame(dbg, frameId, offset, seenBackend) {
  const items = [];
  let nodes = [];
  try {
    const params = frameId ? { frameId } : {};
    const res = await dbg.sendCommand('Accessibility.getFullAXTree', params);
    nodes = res.nodes || [];
  } catch (_) {
    return items;
  }
  for (const node of nodes) {
    if (node.ignored) continue;
    const role = axRole(node);
    if (!INTERESTING_AX.has(role)) continue;
    const backendNodeId = node.backendDOMNodeId;
    if (!backendNodeId || seenBackend.has(backendNodeId)) continue;
    const box = await boxForBackend(dbg, backendNodeId);
    if (!box) continue;
    seenBackend.add(backendNodeId);
    const name = axName(node).slice(0, 120);
    const sensitive = /pass|pwd|secret|token|otp/.test(name.toLowerCase()) || role === 'textbox' && /password/i.test(name);
    items.push({
      backendNodeId,
      frameId: frameId || '',
      role,
      tag: role === 'textbox' ? 'input' : role === 'link' ? 'a' : 'div',
      type: sensitive ? 'password' : '',
      name,
      text: name,
      contentEditable: role === 'textbox' || role === 'searchbox',
      sensitive,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      pierce: 'shadow',
    });
    if (items.length >= 120) break;
  }
  return items;
}

function walkPierceDom(node, inShadow, acc) {
  if (!node || acc.length >= 200) return;
  const name = String(node.nodeName || '').toLowerCase();
  const shadowType = String(node.shadowRootType || '');
  const childShadows = node.shadowRoots || [];
  const nextShadow = inShadow || !!shadowType || childShadows.length > 0;
  if (nextShadow && INTERESTING_TAGS.has(name) && node.backendNodeId) {
    acc.push({
      backendNodeId: node.backendNodeId,
      tag: name,
      closed: shadowType === 'closed' || inShadow,
    });
  }
  for (const child of node.children || []) walkPierceDom(child, nextShadow, acc);
  for (const shadow of childShadows) walkPierceDom(shadow, true, acc);
}

async function collectClosedShadowDom(dbg, seenBackend) {
  const items = [];
  let root;
  try {
    const doc = await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
    root = doc.root;
  } catch (_) {
    return items;
  }
  const found = [];
  walkPierceDom(root, false, found);
  for (const hit of found) {
    if (!hit.backendNodeId || seenBackend.has(hit.backendNodeId)) continue;
    const box = await boxForBackend(dbg, hit.backendNodeId);
    if (!box) continue;
    let attrs = [];
    try {
      const desc = await dbg.sendCommand('DOM.describeNode', {
        backendNodeId: hit.backendNodeId,
        depth: 0,
      });
      attrs = desc.node?.attributes || [];
    } catch (_) {
      attrs = [];
    }
    const attrMap = {};
    for (let i = 0; i + 1 < attrs.length; i += 2) attrMap[attrs[i]] = attrs[i + 1];
    const type = String(attrMap.type || '').toLowerCase();
    const text = String(
      attrMap['aria-label'] || attrMap.placeholder || attrMap.title || attrMap.value || hit.tag
    ).slice(0, 120);
    const sensitive = type === 'password';
    seenBackend.add(hit.backendNodeId);
    items.push({
      backendNodeId: hit.backendNodeId,
      frameId: '',
      role: type === 'password' ? 'textbox' : hit.tag === 'a' ? 'link' : hit.tag,
      tag: hit.tag,
      type,
      name: text,
      text,
      contentEditable: attrMap.contenteditable === 'true' || attrMap.contenteditable === '',
      sensitive,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      pierce: 'shadow',
      closedShadow: true,
    });
    if (items.length >= 80) break;
  }
  return items;
}

// A same-address reload may reuse the WebFrameMain object. Keep the DOM
// and the CDP frame results from a single navigation, even in that case.
async function readStablePage(webContents, read, { publishRefs = false } = {}) {
  if (!webContents || webContents.isDestroyed?.()) throw Error('Нет активной вкладки');
  const initialUrl = webContents.getURL();
  const request = publishRefs ? {} : null;
  if (request) pendingSnapshots.set(webContents, request);
  const changed = () => Error('Страница изменилась во время чтения. Прочитайте вкладку ещё раз.');
  let navigations = 0;
  let differentUrl = false;
  const onNavigation = (event, url, _inPlace, isMainFrame) => {
    if ((isMainFrame ?? event?.isMainFrame) === false) return;
    navigations++;
    if ((event?.url || url) !== initialUrl) differentUrl = true;
  };
  const onCommit = (event, url) => {
    // A navigation may already be pending when the first listener is attached.
    if (!navigations) onNavigation(event, url, false, true);
    else if ((event?.url || url) !== initialUrl) differentUrl = true;
  };
  webContents.on?.('did-start-navigation', onNavigation);
  webContents.on?.('did-navigate', onCommit);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (webContents.isLoadingMainFrame?.()) throw changed();
      const frame = webContents.mainFrame;
      const refs = publishRefs ? new Map() : undefined;
      const version = navigations;
      let result;
      let failure;
      try {
        result = await read(webContents, refs);
      } catch (error) {
        failure = error;
      }
      const invalid = webContents.isDestroyed?.() || differentUrl || webContents.getURL() !== initialUrl ||
        webContents.isLoadingMainFrame?.();
      if (invalid || version !== navigations || frame !== webContents.mainFrame ||
          (result?.url && result.url !== initialUrl)) {
        if (request && pendingSnapshots.get(webContents) !== request) throw changed();
        if (!invalid && navigations === 1 && version === 0 && attempt === 0) continue;
        throw changed();
      }
      if (failure) throw failure;
      if (request) {
        if (pendingSnapshots.get(webContents) !== request) throw changed();
        // Публикуем только проверенные ссылки этого снимка. Обычное чтение
        // текста, скриншот или поиск по странице не меняют карту действий.
        pierceRefs.set(webContents, refs);
      }
      return result;
    }
  } finally {
    webContents.removeListener?.('did-start-navigation', onNavigation);
    webContents.removeListener?.('did-navigate', onCommit);
  }
}

async function collectPierceExtras(webContents, snap = {}, map = new Map()) {
  const existing = Array.isArray(snap.items)
    ? snap.items
    : Array.isArray(snap.elements)
      ? snap.elements
      : [];
  const seenKeys = new Set(existing.map(dedupeKey));
  const seenLoose = new Set(existing.map(looseKey));
  const seenPos = new Set(existing.map(posKey).filter(Boolean));
  const seenBackend = new Set();
  const extras = [];
  const iframes = [];
  const texts = [];

  let frames = [];
  let axAdded = 0;
  let frameAdded = 0;
  let shadowAdded = 0;
  try {
    const dbg = attachDebugger(webContents);
    await enableDomains(dbg);
    try {
      const tree = await dbg.sendCommand('Page.getFrameTree');
      frames = walkFrameTree(tree.frameTree);
    } catch (_) {
      frames = [];
    }

    for (const frame of frames) {
      const isMain = !frame.parentId || frame.depth === 0;
      const offset = isMain ? { left: 0, top: 0 } : await frameOffset(dbg, frame.id);
      if (!isMain) {
        iframes.push({
          id: frame.id,
          url: frame.url,
          name: frame.name,
          sameOrigin: false,
          left: offset.left || 0,
          top: offset.top || 0,
        });
        try {
          const local = await evaluateInFrame(dbg, frame.id, FRAME_COLLECT_SCRIPT);
          if (local?.text) texts.push(local.text);
          if (local?.textTruncated) iframes[iframes.length - 1].textTruncated = true;
          if (local?.url) iframes[iframes.length - 1].url = local.url;
          if (local?.title) iframes[iframes.length - 1].title = local.title;
          iframes[iframes.length - 1].reachable = true;
          iframes[iframes.length - 1].sameOrigin = originOf(local.url) === originOf(frames[0]?.url);
          for (const item of local?.items || []) {
            const merged = {
              ...item,
              x: Math.round((item.x || 0) + (offset.left || 0)),
              y: Math.round((item.y || 0) + (offset.top || 0)),
              frameId: frame.id,
              pierce: 'iframe',
              iframe: true,
              url: local.url || frame.url,
            };
            if (seenKeys.has(dedupeKey(merged))) continue;
            seenKeys.add(dedupeKey(merged));
            seenLoose.add(looseKey(merged));
            extras.push(merged);
            frameAdded += 1;
          }
        } catch (_) {
          iframes[iframes.length - 1].reachable = false;
        }
      }
      const axItems = await collectAxFrame(dbg, frame.id, isMain ? { left: 0, top: 0 } : offset, seenBackend);
      for (const item of axItems) {
        if (seenKeys.has(dedupeKey(item)) || seenLoose.has(looseKey(item))) continue;
        if (posKey(item) && seenPos.has(posKey(item))) continue;
        if (posKey(item)) seenPos.add(posKey(item));
        seenKeys.add(dedupeKey(item));
        seenLoose.add(looseKey(item));
        extras.push(item);
        axAdded += 1;
        if (item.pierce === 'shadow') shadowAdded += 1;
      }
    }

    const closed = await collectClosedShadowDom(dbg, seenBackend);
    for (const item of closed) {
      if (seenKeys.has(dedupeKey(item)) || seenLoose.has(looseKey(item))) continue;
      seenKeys.add(dedupeKey(item));
      seenLoose.add(looseKey(item));
      extras.push(item);
      shadowAdded += 1;
    }
  } catch (err) {
    const meta = {
      ok: false,
      error: String(err.message || err),
      frames: frames.length,
      added: 0,
    };
    return {
      items: existing,
      elements: existing,
      extras: [],
      iframes,
      texts,
      meta,
    };
  }

  let seq = nextRefIndex(existing);
  const merged = existing.slice();
  for (const item of extras) {
    const ref = 'e' + seq;
    seq += 1;
    const row = {
      ref,
      tag: item.tag || '',
      role: item.role || '',
      type: item.type || '',
      contentEditable: !!item.contentEditable,
      composerHint: !!item.contentEditable || item.role === 'textbox' || item.role === 'searchbox',
      sensitive: !!item.sensitive,
      text: item.text || item.name || '',
      name: item.name || item.text || '',
      href: item.href || '',
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      visible: true,
      pierce: item.pierce || true,
      iframe: !!item.iframe,
      closedShadow: !!item.closedShadow,
    };
    merged.push(row);
    map.set(ref, { ...item, ref });
  }

  const meta = {
    ok: true,
    frames: frames.length,
    iframes: iframes.length,
    added: extras.length,
    frameAdded,
    axAdded,
    shadowAdded,
  };
  return {
    items: merged,
    elements: merged,
    extras,
    iframes,
    texts,
    meta,
  };
}

async function resolvePierceRef(webContents, ref) {
  const item = pierceRefs.get(webContents)?.get(String(ref || ''));
  if (!item) return null;
  try {
    const dbg = attachDebugger(webContents);
    await enableDomains(dbg);
    if (item.backendNodeId) {
      try {
        await dbg.sendCommand('DOM.scrollIntoViewIfNeeded', { backendNodeId: item.backendNodeId });
      } catch (_) {
        /* ignore */
      }
      try {
        await dbg.sendCommand('DOM.focus', { backendNodeId: item.backendNodeId });
      } catch (_) {
        /* ignore */
      }
      const box = await boxForBackend(dbg, item.backendNodeId);
      if (box) {
        return {
          ...item,
          pierce: true,
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        };
      }
    }
  } catch (_) {
    /* fall through to cached coords */
  }
  return { ...item, pierce: true };
}

async function cdpClickAt(webContents, x, y) {
  const dbg = attachDebugger(webContents);
  const common = {
    x: Math.max(0, Number(x) || 0),
    y: Math.max(0, Number(y) || 0),
    button: 'left',
    clickCount: 1,
    buttons: 1,
  };
  await dbg.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: common.x,
    y: common.y,
    button: 'none',
    buttons: 0,
  });
  await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...common });
  await sleep(40);
  await dbg.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: common.x,
    y: common.y,
    button: 'left',
    clickCount: 1,
    buttons: 0,
  });
  return 'cdp-pierce';
}

async function cdpInsertText(webContents, text) {
  const dbg = attachDebugger(webContents);
  await dbg.sendCommand('Input.insertText', { text: String(text ?? '') });
  return 'cdp-insertText';
}

async function cdpPressEnter(webContents) {
  const dbg = attachDebugger(webContents);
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

async function clickPierceRef(webContents, ref) {
  const target = await resolvePierceRef(webContents, ref);
  if (!target) return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
  const method = await cdpClickAt(webContents, target.x, target.y);
  return {
    ok: true,
    ref: String(ref),
    method,
    x: target.x,
    y: target.y,
    tag: target.tag,
    role: target.role,
    pierce: true,
  };
}

async function typePierceRef(webContents, ref, text, submit = false) {
  const target = await resolvePierceRef(webContents, ref);
  if (!target) return { ok: false, error: 'Элемент не найден. Сделайте новый snapshot.' };
  if (target.sensitive) {
    return { ok: false, error: 'Поле пароля недоступно без allowPassword', isPassword: true };
  }
  try {
    await cdpClickAt(webContents, target.x, target.y);
  } catch (_) {
    /* still try insert */
  }
  await sleep(40);
  await cdpInsertText(webContents, String(text ?? ''));
  if (submit) await cdpPressEnter(webContents);
  return {
    ok: true,
    ref: String(ref),
    length: String(text ?? '').length,
    method: submit ? 'cdp-pierce+enter' : 'cdp-pierce',
    contentEditable: !!target.contentEditable,
    pierce: true,
  };
}

async function waitForLoad(webContents, timeoutMs = 8000) {
  if (!webContents || webContents.isDestroyed?.()) return { ok: false };
  const total = Math.max(0, Number(timeoutMs) || 0);
  const start = Date.now();
  while (Date.now() - start < total) {
    const loading = !!(webContents.isLoadingMainFrame?.() || webContents.isLoading?.());
    if (!loading) return { ok: true, waited: Date.now() - start };
    await sleep(50);
  }
  return { ok: true, waited: total, timeout: true };
}

async function evaluateInAllFrames(webContents, expression, { skipMain = false } = {}) {
  const dbg = attachDebugger(webContents);
  await enableDomains(dbg);
  let frames = [];
  try {
    const tree = await dbg.sendCommand('Page.getFrameTree');
    frames = walkFrameTree(tree.frameTree);
  } catch (_) {
    return [];
  }
  const out = [];
  for (const frame of frames) {
    const isMain = !frame.parentId || frame.depth === 0;
    if (skipMain && isMain) continue;
    const offset = isMain ? { left: 0, top: 0 } : await frameOffset(dbg, frame.id);
    try {
      const value = await evaluateInFrame(dbg, frame.id, expression);
      out.push({ frame, offset, value });
    } catch (_) {
      /* frame not reachable */
    }
  }
  return out;
}

module.exports = {
  collectPierceExtras,
  readStablePage,
  resolvePierceRef,
  inspectPierceRef,
  clickPierceRef,
  typePierceRef,
  clearPierceRefs,
  waitForLoad,
  cdpClickAt,
  cdpInsertText,
  cdpPressEnter,
  evaluateInAllFrames,
  FRAME_COLLECT_SCRIPT,
};
