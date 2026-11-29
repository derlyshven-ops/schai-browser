'use strict';

/**
 * Cursor-style Annotate: pick any element on the open tab and write a note.
 * The overlay lives in a shadow host and is removed before the agent acts,
 * so it does not cover the page the agent then clicks.
 */

const MARK = 'SCHAI_ANNOTATE';
const ANNOTATE_WORLD_ID = 1777;

/** @type {WeakMap<object, { onSend?: Function, onStop?: Function, onChange?: Function }>} */
const sessions = new WeakMap();

function formatAnnotatePrompt(notes, { url = '', title = '' } = {}) {
  const rows = (Array.isArray(notes) ? notes : [])
    .map((note, index) => {
      const label = [note.tag, note.text].filter(Boolean).join(' ');
      const where = [note.role && `role=${note.role}`, note.selector].filter(Boolean).join(', ');
      return [
        `${index + 1}. Элемент: ${label || 'без подписи'}`,
        where ? `   Где: ${where}` : '',
        note.href ? `   Ссылка: ${note.href}` : '',
        `   Комментарий: ${String(note.comment || '').trim()}`,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
  return [
    'Пометки на открытой странице (режим как Annotate). Пользователь сам выбрал элементы и написал, что с ними сделать.',
    title ? `Страница: ${title}` : '',
    url ? url : '',
    '',
    rows,
    '',
    'Сделай это на этой же открытой вкладке. Не проси пользователя кликать или писать вместо тебя.',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

const INSTALL_SCRIPT = `(() => {
  const HOST_ID = 'schai-annotate-host';
  const MARK = ${JSON.stringify(MARK)};
  const existing = document.getElementById(HOST_ID);
  if (existing) return 'already';
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('data-schai-annotate', '1');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  // closed: скрипты сайта не достанут окно пометок через host.shadowRoot (аудит 18.10.2026).
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = \`
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      .layer { position: fixed; inset: 0; cursor: crosshair; pointer-events: auto; background: transparent; }
      .box { position: fixed; pointer-events: none; border: 2px solid #ff4d6d; background: rgba(255,77,109,.12); border-radius: 6px; display: none; }
      .pin { position: fixed; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 11px; background: #ff4d6d; color: #fff; font-size: 12px; font-weight: 700; display: grid; place-items: center; pointer-events: auto; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.35); }
      .bar, .card { position: fixed; pointer-events: auto; color: #f4f4f5; background: #1c1c1f; border: 1px solid rgba(255,255,255,.12); box-shadow: 0 10px 30px rgba(0,0,0,.35); }
      .bar { top: 12px; left: 50%; transform: translateX(-50%); display: flex; gap: 8px; align-items: center; padding: 8px 10px; border-radius: 12px; z-index: 2; }
      .bar span { font-size: 13px; font-weight: 650; }
      .card { width: 280px; padding: 10px; border-radius: 12px; display: none; z-index: 3; }
      textarea { width: 100%; min-height: 72px; resize: vertical; border-radius: 8px; border: 1px solid rgba(255,255,255,.16); background: #111; color: inherit; padding: 8px; font-size: 13px; }
      .row { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
      button { border: 0; border-radius: 8px; padding: 6px 10px; font-weight: 700; cursor: pointer; background: #2a2a2e; color: inherit; }
      button.primary { background: #ff4d6d; color: #fff; }
      button:disabled { opacity: .45; cursor: default; }
      .hint { font-size: 12px; opacity: .75; max-width: 220px; }
    </style>
    <div class="layer"></div>
    <div class="box"></div>
    <div class="bar">
      <span class="hint">Кликните элемент и напишите, что с ним сделать</span>
      <button type="button" class="send" disabled>Агенту</button>
      <button type="button" class="close">Закрыть</button>
    </div>
    <div class="card">
      <textarea placeholder="Что сделать с этим элементом"></textarea>
      <div class="row">
        <button type="button" class="cancel">Отмена</button>
        <button type="button" class="primary save">Готово</button>
      </div>
    </div>
  \`;
  const layer = root.querySelector('.layer');
  const box = root.querySelector('.box');
  const bar = root.querySelector('.bar');
  const hint = root.querySelector('.hint');
  const sendBtn = root.querySelector('.send');
  const card = root.querySelector('.card');
  const area = root.querySelector('textarea');
  const notes = [];
  let pending = null;
  let hover = null;

  function emit(kind, extra) {
    try { console.log(MARK + '\\t' + kind + (extra == null ? '' : '\\t' + extra)); } catch (_) {}
  }
  function labelOf(el) {
    const text = String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    return text;
  }
  function selectorOf(el) {
    const parts = [];
    let node = el;
    for (let i = 0; node && node.nodeType === 1 && i < 4; i += 1) {
      let part = node.tagName.toLowerCase();
      if (node.id && /^[A-Za-z][\\w:-]{0,40}$/.test(node.id)) {
        parts.unshift('#' + node.id);
        break;
      }
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.tagName === node.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  }
  function describe(el) {
    const rect = el.getBoundingClientRect();
    return {
      tag: String(el.tagName || '').toLowerCase(),
      role: el.getAttribute('role') || '',
      text: labelOf(el),
      href: String(el.href || el.getAttribute('href') || '').slice(0, 180),
      selector: selectorOf(el),
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
    };
  }
  function hit(x, y) {
    host.style.pointerEvents = 'none';
    layer.style.pointerEvents = 'none';
    const el = document.elementFromPoint(x, y);
    layer.style.pointerEvents = 'auto';
    if (!el || el === host || el === document.documentElement || el === document.body) return null;
    return el;
  }
  function placeBox(el) {
    if (!el) { box.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = Math.max(2, r.width) + 'px';
    box.style.height = Math.max(2, r.height) + 'px';
  }
  function refresh() {
    root.querySelectorAll('.pin').forEach((pin) => pin.remove());
    notes.forEach((note, index) => {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'pin';
      pin.textContent = String(index + 1);
      pin.style.left = note.x + 'px';
      pin.style.top = note.y + 'px';
      pin.title = note.comment;
      pin.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openCard(note, index);
      });
      root.appendChild(pin);
    });
    sendBtn.disabled = notes.length === 0;
    hint.textContent = notes.length
      ? 'Пометок: ' + notes.length + '. Можно выбрать ещё или отправить агенту'
      : 'Кликните элемент и напишите, что с ним сделать';
    emit('COUNT', String(notes.length));
  }
  function openCard(seed, index) {
    pending = { seed, index };
    area.value = index == null ? '' : notes[index].comment;
    card.style.display = 'block';
    const left = Math.min(window.innerWidth - 300, Math.max(12, (seed.x || 24) + 12));
    const top = Math.min(window.innerHeight - 160, Math.max(56, (seed.y || 80) + 12));
    card.style.left = left + 'px';
    card.style.top = top + 'px';
    area.focus();
  }
  function closeCard() {
    pending = null;
    card.style.display = 'none';
    area.value = '';
  }
  layer.addEventListener('mousemove', (event) => {
    if (pending) return;
    hover = hit(event.clientX, event.clientY);
    placeBox(hover);
  });
  layer.addEventListener('click', (event) => {
    if (!event.isTrusted || event.target !== layer) return;
    event.preventDefault();
    event.stopPropagation();
    const el = hit(event.clientX, event.clientY);
    if (!el) return;
    hover = el;
    placeBox(el);
    openCard(describe(el), null);
  });
  root.querySelector('.cancel').addEventListener('click', (event) => {
    event.preventDefault();
    closeCard();
  });
  function saveCard() {
    const comment = area.value.trim();
    if (!pending || !comment) return;
    if (pending.index == null) notes.push(Object.assign({}, pending.seed, { comment }));
    else notes[pending.index].comment = comment;
    closeCard();
    refresh();
  }
  // Только настоящие нажатия пользователя: сайт не может «нажать» за него (event.isTrusted).
  root.querySelector('.save').addEventListener('click', (event) => {
    event.preventDefault();
    if (!event.isTrusted) return;
    saveCard();
  });
  area.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      closeCard();
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.isTrusted) {
      event.preventDefault();
      saveCard();
    }
  });
  sendBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted || !notes.length) return;
    emit('SEND', JSON.stringify(notes));
  });
  root.querySelector('.close').addEventListener('click', (event) => {
    event.preventDefault();
    emit('STOP');
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !document.getElementById(HOST_ID)) return;
    if (pending) return;
    emit('STOP');
  }, true);
  document.documentElement.appendChild(host);
  refresh();
  return 'started';
})()`;

function isActive(webContents) {
  return sessions.has(webContents);
}

async function dump(webContents) {
  if (!webContents || webContents.isDestroyed?.()) return [];
  try {
    const raw = await webContents.executeJavaScript(
      `(() => {
        const host = document.getElementById('schai-annotate-host');
        if (!host || !host.shadowRoot) return '[]';
        return 'unsupported';
      })()`,
      true
    );
    if (raw === 'unsupported') {
      /* notes live in the closure; SEND is the source of truth */
    }
  } catch (_) {
    /* ignore */
  }
  return [];
}

async function stop(webContents) {
  const session = sessions.get(webContents);
  sessions.delete(webContents);
  if (session?.cleanup) {
    try {
      session.cleanup();
    } catch (_) {
      /* ignore */
    }
  }
  if (!webContents || webContents.isDestroyed?.()) return;
  try {
    await webContents.executeJavaScript(
      `(() => { const host = document.getElementById('schai-annotate-host'); if (host) host.remove(); return true; })()`,
      true
    );
  } catch (_) {
    /* page already gone */
  }
}

async function start(webContents, hooks = {}) {
  if (!webContents || webContents.isDestroyed?.()) throw new Error('Нет вкладки');
  await stop(webContents);
  // Метка с одноразовым ключом: сайт не знает ключ и не может подделать «Агенту» через console.log.
  const tag = `${MARK}:${require('crypto').randomBytes(12).toString('hex')}`;
  const onConsole = (event, level, message) => {
    const text = String(
      (event && typeof event.message === 'string' && event.message) ||
        (typeof message === 'string' ? message : '') ||
        ''
    );
    if (!text.startsWith(tag + '\t')) return;
    const [, kind, extra] = text.split('\t');
    if (kind === 'COUNT') hooks.onChange?.(Number(extra) || 0);
    if (kind === 'STOP') {
      void stop(webContents).then(() => hooks.onStop?.());
    }
    if (kind === 'SEND') {
      let notes = [];
      try {
        notes = JSON.parse(extra || '[]');
      } catch (_) {
        notes = [];
      }
      void stop(webContents).then(() => hooks.onSend?.(notes));
    }
  };
  const onNav = () => {
    void stop(webContents).then(() => hooks.onStop?.());
  };
  webContents.on('console-message', onConsole);
  webContents.once('did-navigate', onNav);
  sessions.set(webContents, {
    cleanup() {
      try {
        webContents.removeListener('console-message', onConsole);
      } catch (_) {
        /* ignore */
      }
      try {
        webContents.removeListener('did-navigate', onNav);
      } catch (_) {
        /* ignore */
      }
    },
  });
  const script = INSTALL_SCRIPT.replace(`const MARK = ${JSON.stringify(MARK)};`, `const MARK = ${JSON.stringify(tag)};`);
  if (script === INSTALL_SCRIPT) throw new Error('Пометки: не удалось подписать канал');
  // Изолированный мир: DOM общий, но переменные, console и обработчики окна пометок сайту недоступны.
  const status = await webContents.executeJavaScriptInIsolatedWorld(ANNOTATE_WORLD_ID, [{ code: script }], true);
  if (status !== 'started' && status !== 'already') {
    await stop(webContents);
    throw new Error('Не удалось включить пометки на этой странице');
  }
  return { ok: true };
}

module.exports = {
  MARK,
  INSTALL_SCRIPT,
  formatAnnotatePrompt,
  isActive,
  start,
  stop,
  dump,
};
