'use strict';

const form = document.getElementById('askForm');
const input = document.getElementById('askInput');
const bookmarksEl = document.getElementById('ntpBookmarks');
const addBtn = document.getElementById('ntpBookmarkAdd');
const promptRoot = document.getElementById('ntpTextPrompt');
const promptTitle = document.getElementById('ntpTextPromptTitle');
const promptMessage = document.getElementById('ntpTextPromptMessage');
const promptInput = document.getElementById('ntpTextPromptInput');
const promptOk = document.getElementById('ntpTextPromptOk');
const promptCancel = document.getElementById('ntpTextPromptCancel');

function faviconUrl(pageUrl) {
  try {
    const host = new URL(pageUrl).hostname;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
  } catch {
    return '';
  }
}

function normalizeBookmarkUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[\w.-]+\.[a-z]{2,}([/:?#].*)?$/i.test(value)) return `https://${value}`;
  return '';
}

function askNtpPrompt({ title, message, value = '' } = {}) {
  return new Promise((resolve) => {
    if (!promptRoot || !promptInput || !promptOk || !promptCancel) {
      resolve(null);
      return;
    }
    if (promptTitle) promptTitle.textContent = title || 'Ввод';
    if (promptMessage) promptMessage.textContent = message || '';
    promptInput.value = String(value || '');
    promptRoot.hidden = false;
    const finish = (result) => {
      promptRoot.hidden = true;
      promptOk.removeEventListener('click', onOk);
      promptCancel.removeEventListener('click', onCancel);
      promptInput.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk = () => finish(promptInput.value);
    const onCancel = () => finish(null);
    const onKey = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        onOk();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    promptOk.addEventListener('click', onOk);
    promptCancel.addEventListener('click', onCancel);
    promptInput.addEventListener('keydown', onKey);
    setTimeout(() => {
      promptInput.focus();
      promptInput.select();
    }, 0);
  });
}

function renderBookmarks(items) {
  bookmarksEl.innerHTML = '';
  if (!items || !items.length) {
    const empty = document.createElement('div');
    empty.className = 'ntp-bm-empty';
    empty.textContent = 'Закладок пока нет — нажмите «+ Добавить»';
    bookmarksEl.appendChild(empty);
    return;
  }
  for (const b of items.slice(0, 24)) {
    const wrap = document.createElement('div');
    wrap.className = 'ntp-bm-item';
    wrap.draggable = true;
    wrap.dataset.bookmarkId = b.id;
    wrap.title = 'Перетащите, чтобы поменять местами · ПКМ — переименовать';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ntp-bm';
    btn.title = b.url;
    const img = document.createElement('img');
    img.src = faviconUrl(b.url);
    img.alt = '';
    img.draggable = false;
    img.referrerPolicy = 'no-referrer';
    const span = document.createElement('span');
    span.textContent = b.title || b.url;
    btn.appendChild(img);
    btn.appendChild(span);
    btn.addEventListener('click', () => window.schaiNtp.openUrl(b.url));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ntp-bm-del';
    del.title = 'Удалить закладку';
    del.setAttribute('aria-label', `Удалить ${b.title || b.url}`);
    del.textContent = '×';
    del.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await window.schaiNtp.bookmarksRemove(b.id);
    });

    wrap.addEventListener('contextmenu', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const next = await askNtpPrompt({
        title: 'Переименовать закладку',
        message: 'Новое название',
        value: b.title || b.url,
      });
      if (next == null) return;
      const title = String(next).trim();
      if (!title) return;
      await window.schaiNtp.bookmarksRename?.(b.id, title);
    });

    wrap.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/schai-bookmark', b.id);
      e.dataTransfer.effectAllowed = 'move';
      wrap.classList.add('dragging');
    });
    wrap.addEventListener('dragend', () => {
      wrap.classList.remove('dragging');
      bookmarksEl.querySelectorAll('.ntp-bm-item.drag-over').forEach((n) => n.classList.remove('drag-over'));
    });
    wrap.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      wrap.classList.add('drag-over');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('drag-over'));
    wrap.addEventListener('drop', async (e) => {
      e.preventDefault();
      wrap.classList.remove('drag-over');
      const fromId = e.dataTransfer.getData('text/schai-bookmark');
      if (!fromId || fromId === b.id) return;
      await window.schaiNtp.bookmarksReorder?.(fromId, b.id);
    });

    wrap.appendChild(btn);
    wrap.appendChild(del);
    bookmarksEl.appendChild(wrap);
  }
}

async function ask(text) {
  const q = String(text || '').trim();
  if (!q || !window.schaiNtp) return;
  input.value = q;
  input.disabled = true;
  try {
    await window.schaiNtp.openSystemAgent(q);
  } finally {
    input.disabled = false;
    input.focus();
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  ask(input.value);
});

document.querySelectorAll('.chips button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const query = btn.getAttribute('data-q') || '';
    if (btn.dataset.system === 'true') {
      void window.schaiNtp.openSystemAgent(query);
    } else {
      void ask(query);
    }
  });
});

document.getElementById('ntpBookmarksAll')?.addEventListener('click', () => {
  void window.schaiNtp.openBookmarksModal?.();
});

addBtn?.addEventListener('click', async () => {
  const raw = await askNtpPrompt({
    title: 'Новая закладка',
    message: 'Адрес сайта',
    value: 'https://',
  });
  const url = normalizeBookmarkUrl(raw);
  if (!url) return;
  let suggested = '';
  try {
    suggested = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    suggested = url;
  }
  const titleRaw = await askNtpPrompt({
    title: 'Название закладки',
    message: 'Как назвать',
    value: suggested,
  });
  if (titleRaw == null) return;
  const title = String(titleRaw).trim() || suggested || url;
  await window.schaiNtp.bookmarksAdd({ title, url });
});

function applyNtpTheme(theme) {
  const light = theme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.documentElement.style.colorScheme = light ? 'light' : 'dark';
}

async function init() {
  if (!window.schaiNtp) return;
  try {
    applyNtpTheme(await window.schaiNtp.theme?.());
  } catch (_) {
    /* dark default */
  }
  window.schaiNtp.onTheme?.(applyNtpTheme);
  renderBookmarks(await window.schaiNtp.bookmarksList());
  window.schaiNtp.onBookmarksUpdated(renderBookmarks);
  document.querySelectorAll('[data-open-schai]').forEach((el) => {
    el.style.cursor = 'pointer';
    el.addEventListener('click', (e) => {
      e.preventDefault();
      void window.schaiNtp.openUrl('https://schai.ru/');
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        void window.schaiNtp.openUrl('https://schai.ru/');
      }
    });
  });
  input.focus();
}

init();
