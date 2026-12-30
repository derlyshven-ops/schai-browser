'use strict';

const tabsEl = document.getElementById('tabs');
const tabsShellEl = document.getElementById('tabsShell');
const tabsClusterEl = document.getElementById('tabsCluster');
const newTabBtnEl = document.getElementById('newTabBtn');
const urlInput = document.getElementById('urlInput');
const chatEl = document.getElementById('chat');
const chatInput = document.getElementById('chatInput');
const shellEl = document.querySelector('.shell');
const browserPanel = document.getElementById('browserPanel');
const browserPanelBody = document.getElementById('browserPanelBody');
const browserPanelTitle = document.getElementById('browserPanelTitle');
const bookmarksBar = document.getElementById('bookmarksBar');
const chromeEl = document.querySelector('.chrome');
const passwordSaveBar = document.getElementById('passwordSaveBar');
const passwordSaveTitle = document.getElementById('passwordSaveTitle');
const passwordSaveMeta = document.getElementById('passwordSaveMeta');
const passwordAutofillBar = document.getElementById('passwordAutofillBar');
const passwordAutofillMeta = document.getElementById('passwordAutofillMeta');
const vaultLockBar = document.getElementById('vaultLockBar');
const maskSuggestion = document.getElementById('maskSuggestion');
const maskSuggestionHost = document.getElementById('maskSuggestionHost');

let streamEl = null;
let currentPanel = null;
let activePasswordOfferId = null;
let activePasswordOfferMode = 'save';
let activeAutofillOfferId = null;
let downloadCount = 0;
let downloadRows = [];
let downloadShelfCollapsed = false;
let latestState = null;
const urlSuggestCache = { bookmarks: [], history: [], at: 0 };
let urlSuggestItems = [];
let urlSuggestIndex = -1;
let urlSuggestTyped = '';
let urlSuggestHideTimer = 0;
let urlSuggestRefreshTimer = 0;
let urlSuggestPointerAt = 0;
let activeMaskSuggestion = null;

/** Electron shell has no window.prompt — use HTML modal above the page. */
function askTextPrompt({ title, message, value = '', password = false } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('textPrompt');
    const titleEl = document.getElementById('textPromptTitle');
    const msgEl = document.getElementById('textPromptMessage');
    const input = document.getElementById('textPromptInput');
    const ok = document.getElementById('textPromptOk');
    const cancel = document.getElementById('textPromptCancel');
    if (!root || !input || !ok || !cancel) {
      resolve(null);
      return;
    }
    titleEl.textContent = title || 'Ввод';
    msgEl.textContent = message || '';
    input.type = password ? 'password' : 'text';
    input.value = String(value || '');
    // Hide WebContentsView so the modal is visible and clickable.
    void window.schai.setUiOverlay?.('prompt');
    root.classList.remove('hidden');
    const finish = (result) => {
      root.classList.add('hidden');
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onKey);
      syncOverlay();
      resolve(result);
    };
    const onOk = () => finish(input.value);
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
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    input.addEventListener('keydown', onKey);
    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  });
}

function faviconUrl(pageUrl) {
  try {
    const host = new URL(pageUrl).hostname;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
  } catch {
    return '';
  }
}

function renderBookmarksBar(state) {
  const show = state.showBookmarksBar !== false;
  const barRow = document.getElementById('bookmarksBarRow');
  bookmarksBar.classList.toggle('hidden-bar', !show);
  barRow?.classList.toggle('hidden-bar', !show);
  bookmarksBar.innerHTML = '';
  if (!show) {
    syncChromeHeight();
    return;
  }
  const items = state.bookmarks || [];
  if (!items.length) {
    const empty = document.createElement('span');
    empty.className = 'bm-empty';
    empty.textContent = 'Закладки появятся здесь — нажмите ☆';
    bookmarksBar.appendChild(empty);
    syncBookmarksBarOverflow();
    syncChromeHeight();
    return;
  }
  for (const b of items) {
    const wrap = document.createElement('div');
    wrap.className = 'bm-item';
    wrap.draggable = true;
    wrap.dataset.bookmarkId = b.id;
    wrap.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void window.schai.bookmarkContextMenu({
        id: b.id,
        title: b.title || b.url,
        url: b.url,
      });
    });
    wrap.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/schai-bookmark', b.id);
      e.dataTransfer.effectAllowed = 'move';
      wrap.classList.add('dragging');
    });
    wrap.addEventListener('dragend', () => {
      wrap.classList.remove('dragging');
      bookmarksBar.querySelectorAll('.bm-item.drag-over').forEach((n) => n.classList.remove('drag-over'));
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
      await window.schai.bookmarksReorder(fromId, b.id);
    });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bm-chip';
    btn.title = `${b.title || b.url}\n${b.url}\nПКМ — меню · перетащите, чтобы поменять местами`;
    const img = document.createElement('img');
    img.src = faviconUrl(b.url);
    img.alt = '';
    img.draggable = false;
    img.referrerPolicy = 'no-referrer';
    const span = document.createElement('span');
    span.textContent = b.title || b.url;
    btn.appendChild(img);
    btn.appendChild(span);
    btn.addEventListener('click', () => openBookmarkUrl(b.url));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'bm-del';
    del.title = 'Удалить закладку';
    del.setAttribute('aria-label', `Удалить ${b.title || b.url}`);
    del.textContent = '×';
    del.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      await window.schai.bookmarksRemove(b.id);
    });

    wrap.appendChild(btn);
    wrap.appendChild(del);
    bookmarksBar.appendChild(wrap);
  }
  syncBookmarksBarOverflow();
  syncChromeHeight();
}

function syncBookmarksBarOverflow() {
  const row = document.getElementById('bookmarksBarRow');
  row?.classList.toggle('is-overflowing', bookmarksBar.scrollWidth > bookmarksBar.clientWidth + 1);
}

function bindBookmarksBarScroll() {
  const row = document.getElementById('bookmarksBarRow') || bookmarksBar;
  if (!row || !bookmarksBar || row.dataset.wheelBound === '1') return;
  row.dataset.wheelBound = '1';
  row.addEventListener(
    'wheel',
    (event) => {
      if (bookmarksBar.scrollWidth <= bookmarksBar.clientWidth + 1) return;
      // Vertical wheel → horizontal scroll of bookmarks (also over «Все закладки»)
      if (Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
        bookmarksBar.scrollLeft += event.deltaY;
        event.preventDefault();
      }
    },
    { passive: false }
  );
}

const CHROME_PROMPT_IDS = [
  'passwordSaveBar',
  'passwordAutofillBar',
  'langBar',
  'payBar',
  'findBar',
  'updateBanner',
  'vaultLockBar',
];

let lastChromeHeight = 0;
function applyMeasuredChromeHeight() {
  if (!chromeEl) return;
  // WebContentsView covers HTML. Grow chromeHeight to the bottom of any
  // visible prompt bar — CSS z-index cannot put the bar over the page.
  const chromeRect = chromeEl.getBoundingClientRect();
  let bottom = chromeRect.bottom;
  for (const id of CHROME_PROMPT_IDS) {
    const el = document.getElementById(id);
    if (!el || el.classList.contains('hidden') || el.classList.contains('hidden-bar')) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0) bottom = Math.max(bottom, r.bottom);
  }
  const total = Math.max(1, Math.ceil(bottom + 2));
  if (total === lastChromeHeight) return;
  lastChromeHeight = total;
  document.documentElement.style.setProperty('--chrome-h', `${total}px`);
  window.schai.setChromeHeight(total);
}

function syncChromeHeight() {
  applyMeasuredChromeHeight();
  requestAnimationFrame(applyMeasuredChromeHeight);
  setTimeout(applyMeasuredChromeHeight, 50);
}

let updateBannerDismissed = false;
let updateBannerVersion = '';
let updateDialogDismissedVersion = '';
let lastUpdateStatus = null;

function normalizeUpdateNotes(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
  const text = String(raw || '').trim();
  return text ? [text] : [];
}

function hideUpdateDialog() {
  document.getElementById('updateDialog')?.classList.add('hidden');
  syncOverlay();
}

function showUpdateDialog(st, { force = false } = {}) {
  const dialog = document.getElementById('updateDialog');
  if (!dialog) return;
  const state = String(st?.state || '');
  const version = String(st?.version || '');
  const justUpdated = !!st?.justUpdated;
  const canOffer =
    state === 'available' || state === 'ready' || state === 'downloading' || state === 'restarting';
  const canShowResult = justUpdated || state === 'error';
  if (!canOffer && !canShowResult && !force) {
    hideUpdateDialog();
    return;
  }
  if (!force && version && version === updateDialogDismissedVersion && state === 'available') {
    return;
  }

  const title = document.getElementById('updateDialogTitle');
  const lead = document.getElementById('updateDialogLead');
  const notesEl = document.getElementById('updateDialogNotes');
  const installBtn = document.getElementById('updateDialogInstall');
  const notes = normalizeUpdateNotes(st?.notes);

  if (title) {
    title.textContent = justUpdated
      ? `Schai обновлён до ${version || ''}`.trim()
      : state === 'downloading'
        ? 'Скачиваю обновление…'
        : state === 'restarting'
          ? 'Устанавливаю обновление…'
          : state === 'ready'
            ? 'Обновление готово'
            : state === 'uptodate'
              ? `Schai ${version || ''}`.trim()
              : state === 'error'
                ? 'Не удалось установить обновление'
                : version
                  ? `Доступна Schai ${version}`
                  : 'Доступно обновление Schai';
  }
  if (lead) {
    lead.textContent =
      st?.message ||
      (justUpdated
        ? 'Автоустановка завершена успешно.'
        : canOffer
          ? 'Можно скачать и установить новую версию.'
          : 'Информация о версии Schai.');
  }
  if (notesEl) {
    notesEl.innerHTML = '';
    if (notes.length && !justUpdated && state !== 'error') {
      notesEl.hidden = false;
      for (const line of notes) {
        const li = document.createElement('li');
        li.textContent = line;
        notesEl.appendChild(li);
      }
    } else {
      notesEl.hidden = true;
    }
  }
  if (installBtn) {
    const busy = state === 'downloading' || state === 'restarting';
    installBtn.disabled = busy || !st?.canInstall;
    installBtn.textContent =
      state === 'ready' ? 'Перезапустить' : state === 'downloading' ? 'Скачиваю…' : 'Обновить';
    installBtn.classList.toggle(
      'hidden',
      justUpdated || state === 'uptodate' || state === 'error' || state === 'disabled'
    );
  }
  dialog.classList.remove('hidden');
  syncOverlay();
}

function applyUpdateBanner(st, { openDialog = false } = {}) {
  lastUpdateStatus = st || lastUpdateStatus;
  const banner = document.getElementById('updateBanner');
  const title = document.getElementById('updateBannerTitle');
  const text = document.getElementById('updateBannerText');
  const installBtn = document.getElementById('updateBannerInstallBtn');
  if (!banner) return;
  const state = String(st?.state || '');
  const version = String(st?.version || '');
  const notes = normalizeUpdateNotes(st?.notes);
  if (version && (version !== updateBannerVersion || (state==='available' && st.showDialog===true) || st?.reminder)) {
    updateDialogDismissedVersion='';
    updateBannerDismissed = false;
    updateBannerVersion = version;
  }
  const show =
    !updateBannerDismissed && !st?.snoozed &&
    (state === 'available' || state === 'ready' || state === 'downloading' || state === 'restarting');
  banner.classList.toggle('hidden', !show);
  if (title) {
    title.textContent =
      state === 'downloading'
        ? 'Скачиваю обновление…'
        : state === 'restarting'
          ? 'Устанавливаю обновление…'
          : state === 'ready'
            ? 'Обновление готово'
            : version
              ? `Доступна Schai ${version}`
              : 'Доступно обновление Schai';
  }
  if (text) {
    if (notes.length && (state === 'available' || state === 'ready')) {
      text.textContent = notes.slice(0, 2).join(' · ');
    } else {
      text.textContent = st?.message || 'Нажмите «Обновить», чтобы установить.';
    }
  }
  if (installBtn) {
    installBtn.disabled = state === 'downloading' || state === 'restarting' || !st?.canInstall;
    installBtn.textContent =
      state === 'ready' ? 'Перезапустить' : state === 'downloading' ? 'Скачиваю…' : 'Обновить';
  }
  const shouldAutoOpen =
    ((state === 'available' || state === 'ready') &&
      !!version &&
      version !== updateDialogDismissedVersion &&
      (openDialog || st?.showDialog !== false)) ||
    !!st?.justUpdated ||
    (state === 'error' && (openDialog || st?.showDialog === true));
  if (openDialog || shouldAutoOpen) {
    showUpdateDialog(st, { force: openDialog || !!st?.justUpdated || state === 'error' });
  } else if (state === 'downloading' || state === 'restarting' || state === 'ready') {
    const dialog = document.getElementById('updateDialog');
    if (dialog && !dialog.classList.contains('hidden')) {
      showUpdateDialog(st, { force: true });
    }
  }
  syncChromeHeight();
}

const MASK_TAB_ICON =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"%3E%3Cpath fill="%233cc8b4" d="M12 3c4.4 0 8 2.7 8 6.2V12c0 2.2-1.3 4.2-3.4 5.5L15 21l-1.2-2.1c-.6.1-1.2.2-1.8.2-4.4 0-8-2.7-8-6.2S7.6 3 12 3Zm-3.2 6.2a1.3 1.3 0 1 0 1.3 1.3 1.3 1.3 0 0 0-1.3-1.3Zm6.4 0a1.3 1.3 0 1 0 1.3 1.3 1.3 1.3 0 0 0-1.3-1.3ZM9.2 14.2c.9.8 1.8 1.2 2.8 1.2s1.9-.4 2.8-1.2"/%3E%3C/svg%3E';

function resolveTabFavicon(tab) {
  if (tab.isMask) {
    // Always show Mask mark in the tab strip (site favicon still appears in the URL bar).
    return MASK_TAB_ICON;
  }
  if (tab.isIncognito) {
    return 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"%3E%3Cpath fill="%23c5b4ff" d="m8.3 7.5 1.1-2h5.2l1.1 2H19v2H5v-2h3.3ZM7.5 11A3.5 3.5 0 1 1 4 14.5 3.5 3.5 0 0 1 7.5 11Zm9 0a3.5 3.5 0 1 1-3.5 3.5 3.5 3.5 0 0 1 3.5-3.5Zm-5.7 2.5h2.4v2h-2.4v-2ZM7.5 13A1.5 1.5 0 1 0 9 14.5 1.5 1.5 0 0 0 7.5 13Zm9 0a1.5 1.5 0 1 0 1.5 1.5 1.5 1.5 0 0 0-1.5-1.5Z"/%3E%3C/svg%3E';
  }
  if (tab.isMessages) {
    return (
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#3cc8b4" d="M4 4h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-4 3v-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2 4v2h12V8H6zm0 4v2h8v-2H6z"/></svg>'
      )
    );
  }
  if (tab.isHome || tab.isNtp) return tab.favicon || 'assets/logo.png';
  if (tab.favicon) return tab.favicon;
  const fallback = faviconUrl(tab.url);
  return fallback || 'assets/logo.png';
}

function makeTabFaviconEl(tab) {
  if (tab?.loading) {
    const icon = document.createElement('span');
    icon.className = 'tab-favicon tab-spinner';
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }
  const icon = document.createElement('img');
  icon.className = 'tab-favicon';
  icon.alt = '';
  icon.draggable = false;
  icon.referrerPolicy = 'no-referrer';
  icon.src = resolveTabFavicon(tab || {});
  icon.addEventListener('error', () => {
    if (icon.dataset.fallback === '1') return;
    icon.dataset.fallback = '1';
    if (tab?.isMask) {
      icon.src = MASK_TAB_ICON;
      return;
    }
    if (tab?.isHome || tab?.isNtp) {
      icon.src = 'assets/logo.png';
      return;
    }
    const viaGoogle = faviconUrl(tab?.url);
    icon.src = viaGoogle || 'assets/logo.png';
  });
  return icon;
}

function applyTabLoading(info) {
  if (!info || info.id == null) return;
  const loading = !!info.loading;
  const tab = latestState?.tabs?.find((x) => String(x.id) === String(info.id));
  if (tab) tab.loading = loading;
  const el = document.querySelector(`.tab[data-tab-id="${CSS.escape(String(info.id))}"]`);
  if (!el) return;
  el.classList.toggle('is-loading', loading);
  const next = makeTabFaviconEl(tab || { id: info.id, loading });
  const prev = el.querySelector('.tab-favicon');
  if (prev) prev.replaceWith(next);
  else el.insertBefore(next, el.firstChild);
}

function makeTabEl(tab) {
  const el = document.createElement('div');
  el.className =
    'tab' +
    (tab.active ? ' active' : '') +
    (tab.isHome ? ' is-home' : '') +
    (tab.collapsed ? ' collapsed' : '') +
    (tab.isIncognito ? ' incognito-tab' : '') +
    (tab.isMask ? ' mask-tab' : '') +
    (tab.isMessages ? ' messages-tab' : '');
  el.title = tab.isMessages
    ? `Чаты · ${tab.url || 'https://schai.ru/messages'}`
    : tab.isMask
      ? `Маска · ${tab.url}`
      : tab.isIncognito
        ? `Инкогнито · ${tab.url}`
        : tab.url;
  el.dataset.tabId = tab.id;
  el.draggable = true;
  if (tab.loading) el.classList.add('is-loading');
  el.appendChild(makeTabFaviconEl(tab));
  const title = document.createElement('span');
  title.className = 'tab-title';
  title.textContent = tab.customTitle
    ? tab.customTitle
    : tab.isMessages
      ? 'Чаты'
      : tab.isHome
        ? 'Schai'
        : tab.isNtp
          ? 'Schai GPT'
          : tab.isMask
            ? `Маска · ${tab.title || 'Новая вкладка'}`
            : tab.isIncognito
              ? `Инкогнито · ${tab.title || 'Новая вкладка'}`
              : tab.title || 'Вкладка';
  el.appendChild(title);
  if (tab.isHome) {
    const pinch = document.createElement('button');
    pinch.className = 'tab-collapse';
    pinch.type = 'button';
    pinch.title = tab.collapsed ? 'Развернуть вкладку' : 'Свернуть вкладку';
    pinch.setAttribute('aria-label', pinch.title);
    pinch.textContent = tab.collapsed ? '›' : '‹';
    pinch.addEventListener('click', (e) => {
      e.stopPropagation();
      void window.schai.toggleTabCollapsed?.(tab.id);
    });
    el.appendChild(pinch);
  } else {
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.type = 'button';
    close.title = 'Закрыть вкладку';
    close.setAttribute('aria-label', close.title);
    close.textContent = '×';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      void window.schai.closeTab(tab.id).catch(() => {});
    });
    el.appendChild(close);
  }
  el.addEventListener('click', () => window.schai.switchTab(tab.id));
  el.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    if (tab.isHome) return;
    void window.schai.closeTab(tab.id).catch(() => {});
  });
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void window.schai.tabContextMenu?.(tab.id);
  });

  el.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/schai-tab', tab.id);
    e.dataTransfer.effectAllowed = 'move';
    el.classList.add('dragging');
    try {
      const ghost = el.cloneNode(true);
      ghost.classList.add('tab-drag-ghost');
      ghost.style.width = `${el.getBoundingClientRect().width}px`;
      ghost.style.position = 'fixed';
      ghost.style.top = '-1000px';
      ghost.style.left = '-1000px';
      document.body.appendChild(ghost);
      e.dataTransfer.setDragImage(ghost, 24, 16);
      setTimeout(() => ghost.remove(), 0);
    } catch (_) {
      /* ignore */
    }
  });
  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    tabsEl.querySelectorAll('.tab.drag-over-before, .tab.drag-over-after, .tab.drag-over').forEach((n) => {
      n.classList.remove('drag-over-before', 'drag-over-after', 'drag-over');
    });
  });
  el.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = el.getBoundingClientRect();
    const before = e.clientX < rect.left + rect.width / 2;
    el.classList.toggle('drag-over-before', before);
    el.classList.toggle('drag-over-after', !before);
    tabsEl.querySelectorAll('.tab').forEach((n) => {
      if (n !== el) n.classList.remove('drag-over-before', 'drag-over-after');
    });
  });
  el.addEventListener('dragleave', () => {
    el.classList.remove('drag-over-before', 'drag-over-after', 'drag-over');
  });
  el.addEventListener('drop', async (e) => {
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const place = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    el.classList.remove('drag-over-before', 'drag-over-after', 'drag-over');
    const fromId = e.dataTransfer.getData('text/schai-tab');
    if (!fromId || fromId === tab.id) return;
    await window.schai.reorderTabs(fromId, tab.id, place);
  });
  return el;
}

function renderExtensionsStrip(state) {
  const strip = document.getElementById('extensionsStrip');
  if (!strip) return;
  // Extensions feature removed (owner's request 2026-10-07): never render the toolbar strip.
  strip.innerHTML = '';
  strip.hidden = true;
  return;
  // eslint-disable-next-line no-unreachable
  const items = Array.isArray(state.toolbarExtensions) ? state.toolbarExtensions : [];
  strip.innerHTML = '';
  for (const ext of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ext-btn' + (ext.isVpn ? ' vpn-ext' : '');
    btn.title = ext.isVpn
      ? 'Schai VPN — прокси для всего браузера'
      : ext.name || 'Расширение';
    const img = document.createElement('img');
    img.alt = '';
    img.src = ext.icon || 'assets/menu/extensions.png';
    img.addEventListener('error', () => {
      img.src = 'assets/menu/extensions.png';
    });
    btn.appendChild(img);
    btn.addEventListener('click', () => {
      const r = btn.getBoundingClientRect();
      void window.schai.extensionOpen?.({
        chromeId: ext.isVpn ? 'schai-vpn' : ext.chromeId,
        x: r.right,
        y: r.bottom,
      });
    });
    strip.appendChild(btn);
  }
}

function tabsAreCompact() {
  return !!shellEl?.classList.contains('tabs-compact');
}

const TAB_FULL_WIDTH = 168;
const TAB_COLLAPSED_WIDTH = 42;
const TAB_GAP = 6;

function preferredTabWidth(el) {
  return el.classList.contains('collapsed') ? TAB_COLLAPSED_WIDTH : TAB_FULL_WIDTH;
}

function syncAccordionOverflow() {
  if (!shellEl || !tabsEl || !tabsClusterEl) return;
  if (!tabsAreCompact()) {
    shellEl.classList.remove('tabs-accordion-overflow');
    return;
  }
  const tabNodes = [...tabsEl.querySelectorAll('.tab')];
  if (!tabNodes.length) {
    shellEl.classList.remove('tabs-accordion-overflow');
    return;
  }
  const plusW = newTabBtnEl ? newTabBtnEl.getBoundingClientRect().width || 32 : 32;
  const clusterW = tabsClusterEl.clientWidth;
  const gaps = Math.max(0, tabNodes.length - 1) * TAB_GAP + 6;
  const preferred = tabNodes.reduce((sum, el) => sum + preferredTabWidth(el), 0) + gaps;
  const available = Math.max(0, clusterW - plusW - 2);
  shellEl.classList.toggle('tabs-accordion-overflow', preferred > available + 0.5);
}

function updateTabsOverflowFade() {
  if (!tabsEl || !tabsShellEl) return;
  if (tabsAreCompact()) {
    tabsShellEl.classList.remove('has-overflow-left', 'has-overflow-right');
    return;
  }
  const maxScroll = Math.max(0, tabsEl.scrollWidth - tabsEl.clientWidth);
  const left = tabsEl.scrollLeft;
  tabsShellEl.classList.toggle('has-overflow-left', left > 2);
  tabsShellEl.classList.toggle('has-overflow-right', left < maxScroll - 2);
}

function scrollActiveTabIntoView() {
  if (!tabsEl || tabsAreCompact()) return;
  const active = tabsEl.querySelector('.tab.active');
  if (!active) return;
  try {
    active.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  } catch (_) {
    /* ignore */
  }
  requestAnimationFrame(updateTabsOverflowFade);
}

function renderTabs(state) {
  latestState = state;
  if (state.signedInToSchai) window.schaiWelcome?.close();
  shellEl.classList.toggle('tabs-compact', state.tabsLayout !== 'full');
  const prevScroll = tabsAreCompact() ? 0 : tabsEl?.scrollLeft || 0;
  tabsEl.innerHTML = '';
  const list = state.tabs || [];
  for (const tab of list) {
    tabsEl.appendChild(makeTabEl(tab));
  }
  if (!tabsAreCompact()) tabsEl.scrollLeft = prevScroll;
  else tabsEl.scrollLeft = 0;
  requestAnimationFrame(() => {
    syncAccordionOverflow();
    scrollActiveTabIntoView();
    updateTabsOverflowFade();
  });

  if (state.isIncognito) hideUrlSuggest();
  if (state.activeUrl) {
    if (document.activeElement !== urlInput) {
      urlInput.value =
        state.activeUrl === 'schai://newtab' || state.activeUrl === 'schai://agent'
          ? ''
          : state.activeUrl;
      hideUrlSuggest();
    }
    updateUrlPlaceholder(state);
  }
  if (isUrlSuggestOpen()) {
    requestAnimationFrame(() => syncNativeSuggestOverlay());
  }

  shellEl.classList.toggle('system-agent-active', !!state.isSystemAgent);
  shellEl.classList.toggle('messages-active', !!state.isMessages);
  const showAgentSlot = !!state.extensionSlot || (!!state.agentOpen && !state.isSystemAgent);
  shellEl.classList.toggle('agent-closed', !showAgentSlot);
  shellEl.classList.toggle('ext-slot', !!state.extensionSlot);
  shellEl.classList.toggle('web-agent-panel', !!state.webAgentPanel && !state.extensionSlot);
  const fallbackMessage = state.agentPanelFailure && showAgentSlot && !state.extensionSlot;
  document.getElementById('agentFallback').classList.toggle('hidden', !fallbackMessage);
  document.getElementById('agentFallbackReason').textContent = fallbackMessage
    ? state.agentPanelFailure + ' Доступен встроенный чат.' : '';
  renderMessagesButton(state);
  if (state.agentWidth) {
    shellEl.style.setProperty('--agent-w', `${Math.round(state.agentWidth)}px`);
  }
  if (state.panelWidth) {
    shellEl.style.setProperty('--panel-w', `${Math.round(state.panelWidth)}px`);
  }
  if (state.model) {
    const ms = document.getElementById('modelSelect');
    if (ms && [...ms.options].some((o) => o.value === state.model)) ms.value = state.model;
  }
  const zoomLabel = document.getElementById('zoomLabel');
  if (zoomLabel) {
    const pct = Math.round((Number(state.zoomFactor) || 1) * 100);
    zoomLabel.textContent = `${pct}%`;
  }
  const maxBtn = document.getElementById('winMaxBtn');
  if (maxBtn) maxBtn.textContent = state.maximized ? '❐' : '□';
  const incognitoBadge = document.getElementById('incognitoBadge');
  if (incognitoBadge) incognitoBadge.classList.toggle('hidden', !state.isIncognito);
  shellEl.classList.toggle('incognito-active', !!state.isIncognito);
  if (state.isIncognito) hideUrlSuggest();
  const maskBadge = document.getElementById('maskBadge');
  if (maskBadge) {
    const modules = Array.isArray(state.maskModules) ? state.maskModules : [];
    maskBadge.classList.toggle('hidden', !state.isMask);
    maskBadge.title = modules.length
      ? `Маска · модули: ${modules.join(', ')}`
      : 'Вкладка Маска: изолированная session, модульный антидетект';
  }
  shellEl.classList.toggle('mask-active', !!state.isMask);
  renderProfileChip(state);
  renderBookmarksBar(state);
  if (findBarOpen && state.activeTabId && state.activeTabId !== findLastTabId) {
    findLastTabId = state.activeTabId;
    const { input } = findBarEls();
    if (input?.value) runFindInPage({ forward: true, findNext: false });
  } else {
    findLastTabId = state.activeTabId || findLastTabId;
  }
  renderExtensionsStrip(state);
  renderDevToolsResizer(state);
  applyChromeTheme(state);
  renderPasswordOfferFromState(state);
  renderLanguageBar(state);
  renderAgentPageButton(state);
  if (Array.isArray(state.downloadShelf)) renderDownloadShelf(state.downloadShelf, state.downloadShelfCollapsed);
}

function renderMessagesButton(state) {
  const btn = document.getElementById('messagesBtn');
  const badge = document.getElementById('messagesBadge');
  if (!btn) return;
  btn.classList.toggle('active-messages', !!state.isMessages);
  const n = Math.max(0, Number(state.messagesUnread) || 0);
  if (!badge) return;
  if (n > 0) {
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function renderDevToolsResizer(state) {
  const el = document.getElementById('devtoolsResizer');
  if (!el) return;
  const layout = state.devtoolsLayout;
  const visible = !!state.devtoolsVisible && !!layout;
  el.classList.toggle('hidden', !visible);
  if (!visible) return;
  // Use main-process dock geometry so the splitter sits exactly on the DevTools edge
  // (avoids a permanent empty band when chrome/agent/panel offsets disagree).
  el.style.left = `${Math.max(0, Number(layout.x) || 0)}px`;
  el.style.width = `${Math.max(120, Number(layout.width) || 0)}px`;
  el.style.right = 'auto';
  el.style.top = `${Math.max(0, Number(layout.y) || 0)}px`;
  el.style.height = `${Math.max(6, Number(layout.splitter) || 8)}px`;
}

function paintProfileChip(chip, img, fallback, state) {
  if (!chip || !img || !fallback) return;
  const name = state.profileName || state.authEmail || '';
  const avatar = state.profileAvatar || '';
  chip.title = name ? `Профиль Schai: ${name}` : 'Войти в Schai';
  img.referrerPolicy = 'no-referrer';
  img.onerror = () => {
    img.removeAttribute('src');
    img.classList.add('hidden');
    fallback.classList.remove('hidden');
    const letter = (name || 'S').trim().charAt(0).toUpperCase() || 'S';
    fallback.textContent = letter;
  };
  if (avatar) {
    if (img.getAttribute('src') !== avatar) img.src = avatar;
    img.classList.remove('hidden');
    fallback.classList.add('hidden');
  } else {
    img.removeAttribute('src');
    img.classList.add('hidden');
    fallback.classList.remove('hidden');
    const letter = (name || 'S').trim().charAt(0).toUpperCase() || 'S';
    fallback.textContent = letter;
  }
}

function renderProfileChip(state) {
  paintProfileChip(
    document.getElementById('profileChipNav'),
    document.getElementById('profileAvatarNav'),
    document.getElementById('profileFallbackNav'),
    state || {}
  );
}

function looksLikeToolJson(text) {
  const t = String(text || '').trim();
  return /^<tool_call>/i.test(t) || /^\{\s*"(?:tool|name)"\s*:\s*"[^"]+"\s*,\s*"(?:args|arguments|input|parameters)"\s*:/.test(t);
}

let thinkingEl = null;

function fillMsgWithMedia(el, content) {
  const text = String(content || '');
  el.textContent = '';
  const re = /(https?:\/\/[^\s<>"']+)/g;
  let last = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > last) {
      el.appendChild(document.createTextNode(text.slice(last, match.index)));
    }
    const raw = match[1];
    const url = raw.replace(/[.,;:!?)]+$/, '');
    const trail = raw.slice(url.length);
    const lower = url.toLowerCase();
    const isVideo =
      /\.(mp4|webm|mov)(\?|$)/i.test(lower) || /skills-videos|skills-vid/i.test(lower);
    const isImage =
      !isVideo &&
      (/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(lower) ||
        /article-images|skills-ima/i.test(lower));
    if (isVideo) {
      const video = document.createElement('video');
      video.src = url;
      video.controls = true;
      video.playsInline = true;
      video.className = 'msg-media';
      el.appendChild(video);
    } else if (isImage) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = 'Сгенерировано';
      img.className = 'msg-media';
      img.loading = 'lazy';
      el.appendChild(img);
    }
    const a = document.createElement('a');
    a.href = url;
    a.textContent = url;
    a.className = 'msg-link';
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (window.SchaiMarkdown?.openSafeUrl) window.SchaiMarkdown.openSafeUrl(url);
      else if (window.schai?.createTab) void window.schai.createTab(url);
    });
    el.appendChild(document.createTextNode(isImage || isVideo ? '\n' : ''));
    el.appendChild(a);
    if (trail) el.appendChild(document.createTextNode(trail));
    last = match.index + raw.length;
  }
  if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
}

function appendMsg(type, content, extraClass = '') {
  streamEl = null;
  const el = document.createElement('div');
  el.className = `msg ${type} ${extraClass}`.trim();
  const text = String(content || '');
  if (type === 'assistant' && window.SchaiMarkdown?.render) {
    window.SchaiMarkdown.render(el, text);
  } else if ((type === 'assistant' || type === 'status') && /https?:\/\//i.test(text)) {
    fillMsgWithMedia(el, text);
  } else {
    el.textContent = text;
  }
  chatEl.appendChild(el);
  chatEl.scrollTop = chatEl.scrollHeight;
  return el;
}

function clearStreamBubble() {
  if (streamEl) {
    streamEl.remove();
    streamEl = null;
  }
}

function showThinking(content) {
  const label = String(content || 'Думаю…');
  if (!thinkingEl) {
    thinkingEl = document.createElement('div');
    thinkingEl.className = 'msg think';
    thinkingEl.innerHTML =
      '<span class="think-orb"></span><span class="think-label"></span><span class="think-dots"><i></i><i></i><i></i></span>';
    chatEl.appendChild(thinkingEl);
  }
  thinkingEl.querySelector('.think-label').textContent = label;
  chatEl.scrollTop = chatEl.scrollHeight;
}

function endThinking() {
  if (!thinkingEl) return;
  thinkingEl.remove();
  thinkingEl = null;
}

function appendOrUpdateStream(full) {
  if (looksLikeToolJson(full)) {
    clearStreamBubble();
    showThinking('Планирую действие…');
    return;
  }
  const text = String(full || '');
  if (!text.trim()) return;
  if (!streamEl) streamEl = appendMsg('assistant', text);
  else {
    if (window.SchaiMarkdown?.render) window.SchaiMarkdown.render(streamEl, text, { streaming: true });
    else streamEl.textContent = text;
    chatEl.scrollTop = chatEl.scrollHeight;
  }
}

function focusAgent() {
  window.schai.setAgentOpen(true);
  chatInput.focus();
}

function welcome() {
  appendMsg(
    'assistant',
    'Я полноценный агент Schai: файлы, терминал, SSH, Метрика и Google (если подключены) — и главное умею кликать и работать с открытой веб‑страницей.\n\n' +
      'Напишите, что сделать на сайте, с документами Google или с проектом на ПК.'
  );
}

let lastModels = [];
let lastUsage = null;

function selectedCatalogModel() {
  const id = document.getElementById('modelSelect')?.value || 'schai-gpt';
  return (lastModels || []).find((m) => m.id === id) || { id, label: id };
}

function fillModelSelects(models, selected) {
  const sel = document.getElementById('modelSelect');
  if (!sel) return;
  const list = Array.isArray(models) && models.length ? models : [{ id: 'schai-gpt', label: 'Schai GPT' }];
  lastModels = list;
  const cur = selected || sel.value || 'schai-gpt';
  const groups = {
    chat: { label: 'Чат', items: [] },
    image: { label: 'Рисование', items: [] },
    video: { label: 'Видео', items: [] },
  };
  for (const m of list) {
    const key = m.modality && groups[m.modality] ? m.modality : 'chat';
    groups[key].items.push(m);
  }
  sel.innerHTML = '';
  for (const group of Object.values(groups)) {
    if (!group.items.length) continue;
    const og = document.createElement('optgroup');
    og.label = group.label;
    for (const m of group.items) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.priceLabel ? `${m.label} · ${m.priceLabel}` : m.label || m.id;
      og.appendChild(opt);
    }
    sel.appendChild(og);
  }
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}

function applyUsagePill(usage) {
  if (usage) lastUsage = usage;
  const pill = document.getElementById('tokenPill');
  if (!pill) return;
  if (window.SchaiMarkdown?.usageFooter) {
    pill.textContent = window.SchaiMarkdown.usageFooter(lastUsage, selectedCatalogModel());
    return;
  }
  pill.textContent = lastUsage?.label || 'токены: —';
}

async function refreshUsage() {
  const pill = document.getElementById('tokenPill');
  try {
    const usage = await window.schai.usage();
    applyUsagePill(usage);
    return usage;
  } catch (_) {
    if (pill) pill.textContent = 'токены: ?';
    return null;
  }
}

let chatBusy = false;
let chatRunGen = 0;

function setSidebarComposerBusy(on) {
  chatBusy = on;
  const btn = document.getElementById('sendBtn');
  document.getElementById('agentPanelRetry').disabled = !!on;
  if (btn) {
    btn.textContent = on ? 'Стоп' : 'Спросить';
    btn.classList.toggle('is-stop', on);
    btn.disabled = false;
  }
  if (chatInput) chatInput.disabled = false;
}

async function stopChat() {
  chatRunGen += 1;
  endThinking();
  setSidebarComposerBusy(false);
  try {
    await window.schai.cancelChat();
  } catch (_) {
    /* ignore */
  }
  chatInput.focus();
}

async function sendChat() {
  if (chatBusy) {
    void stopChat();
    return;
  }
  const text = chatInput.value.trim();
  if (!text) return;
  const myGen = ++chatRunGen;
  chatInput.value = '';
  setSidebarComposerBusy(true);
  streamEl = null;
  try {
    await window.schai.sendChat(text);
  } catch {
    if (!chatInput.value) chatInput.value = text;
    appendMsg('status', 'Не удалось отправить запрос. Попробуйте ещё раз.');
  } finally {
    if (myGen === chatRunGen) setSidebarComposerBusy(false);
    chatInput.focus();
  }
}

async function loadConfigForm() {
  const cfg = await window.schai.getConfig();
  fillModelSelects(cfg.models, cfg.model || 'schai-gpt');
  await refreshUsage();
}

function isUpdateDialogOpen() {
  const dialog = document.getElementById('updateDialog');
  return !!(dialog && !dialog.classList.contains('hidden'));
}

function isEmptyOrNtpActive(state = latestState) {
  if (!state) return false;
  const tab = (state.tabs || []).find((t) => t.id === state.activeTabId) || {};
  if (tab.isNtp) return true;
  if (tab.isSystemAgent) return false;
  const url = String(state.activeUrl || tab.url || '').trim().toLowerCase();
  return (
    !url ||
    url === 'schai://newtab' ||
    url === 'about:newtab' ||
    url === 'about:blank' ||
    url.includes('newtab.html')
  );
}

function openBookmarkUrl(url) {
  if (isEmptyOrNtpActive()) void window.schai.navigate(url);
  else void window.schai.createTab(url);
}

let findBarOpen = false;
let findLastTabId = null;
let bookmarksModalItems = [];

function findBarEls() {
  return {
    bar: document.getElementById('findBar'),
    input: document.getElementById('findInput'),
    count: document.getElementById('findCount'),
  };
}

function setFindBarOpen(open) {
  const { bar, count } = findBarEls();
  if (!bar) return;
  findBarOpen = !!open;
  bar.classList.toggle('hidden', !findBarOpen);
  if (!findBarOpen && count) count.textContent = '';
  void window.schai.setFindBarOpen?.(findBarOpen);
  syncChromeHeight();
}

function runFindInPage({ forward = true, findNext = true } = {}) {
  const { input, count } = findBarEls();
  const text = String(input?.value || '');
  if (!text) {
    void window.schai.stopFindInPage?.();
    if (count) count.textContent = '';
    return;
  }
  void window.schai.findInPage?.({ text, forward, findNext });
}

function focusFindInput({ select = false } = {}) {
  const { input } = findBarEls();
  if (!input) return;
  input.focus();
  if (select) input.select();
}

function openFindBar() {
  setFindBarOpen(true);
  setTimeout(() => focusFindInput({ select: true }), 0);
  setTimeout(() => focusFindInput({ select: false }), 60);
}

function closeFindBar() {
  setFindBarOpen(false);
}

function handleFindShortcut(payload) {
  const action = payload?.action || 'open';
  if (action === 'close') {
    closeFindBar();
    return;
  }
  if (action === 'next') {
    if (!findBarOpen) openFindBar();
    runFindInPage({ forward: true, findNext: true });
    return;
  }
  if (action === 'prev') {
    if (!findBarOpen) openFindBar();
    runFindInPage({ forward: false, findNext: true });
    return;
  }
  openFindBar();
  const { input } = findBarEls();
  if (input?.value) runFindInPage({ forward: true, findNext: false });
}

function handleBookmarkSearchKey(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const search = document.getElementById('bookmarksModalSearch');
  const items = [...document.querySelectorAll('#bookmarksModalList .bm-modal-main')];
  const index = items.indexOf(event.target);
  if (!items.length || (event.target !== search && index < 0)) return;
  if (event.key === 'Enter') {
    if (index < 0 && (items.length !== 1 || !search.value.trim())) return;
    event.preventDefault();
    if (!event.repeat) items[index < 0 ? 0 : index].click();
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  if (event.key === 'ArrowUp' && index === 0) {
    search.focus();
    return;
  }
  const next = index < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
    : index + (event.key === 'ArrowDown' ? 1 : -1);
  items[next]?.focus();
}

function renderBookmarksModalList(query) {
  const list = document.getElementById('bookmarksModalList');
  if (!list) return;
  const q = String(query || '').trim().toLowerCase();
  const items = (bookmarksModalItems || []).filter((b) => {
    if (!q) return true;
    return `${b.title || ''} ${b.url || ''}`.toLowerCase().includes(q);
  });
  list.innerHTML = '';
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'bm-modal-empty';
    empty.textContent = bookmarksModalRequest ? 'Загрузка закладок…' : bookmarksModalItems.length ? 'Ничего не найдено' : 'Закладок пока нет';
    list.appendChild(empty);
    return;
  }
  for (const b of items) {
    const row = document.createElement('div');
    row.className = 'bm-modal-row';
    row.draggable = true;
    row.dataset.bookmarkId = b.id;
    row.setAttribute('role', 'listitem');

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'bm-modal-main';
    main.title = b.url;
    const img = document.createElement('img');
    img.src = faviconUrl(b.url);
    img.alt = '';
    img.draggable = false;
    img.referrerPolicy = 'no-referrer';
    const copy = document.createElement('span');
    copy.className = 'bm-modal-copy';
    copy.innerHTML = `<strong>${escapeHtml(b.title || b.url)}</strong><small>${escapeHtml(b.url || '')}</small>`;
    main.appendChild(img);
    main.appendChild(copy);
    main.addEventListener('click', () => {
      closeBookmarksModal();
      openBookmarkUrl(b.url);
    });

    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/schai-bookmark', b.id);
      e.dataTransfer.effectAllowed = 'move';
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
      row.classList.remove('dragging');
      list.querySelectorAll('.bm-modal-row.drag-over').forEach((n) => n.classList.remove('drag-over'));
    });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      row.classList.remove('drag-over');
      const fromId = e.dataTransfer.getData('text/schai-bookmark');
      if (!fromId || fromId === b.id) return;
      bookmarksModalItems = (await window.schai.bookmarksReorder(fromId, b.id)) || bookmarksModalItems;
      renderBookmarksModalList(document.getElementById('bookmarksModalSearch')?.value || '');
    });

    row.appendChild(main);
    list.appendChild(row);
  }
}

let bookmarksModalTrigger = null;
let bookmarksModalRequest = null;

async function openBookmarksModal(trigger = null) {
  const root = document.getElementById('bookmarksModal');
  const search = document.getElementById('bookmarksModalSearch');
  if (!root || isBookmarksModalOpen()) return;
  bookmarksModalTrigger = trigger;
  const request = {};
  bookmarksModalRequest = request;
  bookmarksModalItems = [];
  if (search) search.value = '';
  renderBookmarksModalList('');
  root.classList.remove('hidden');
  const load = window.schai.bookmarksList().catch(() => []);
  await syncOverlay();
  if (isBookmarksModalOpen()) search?.focus();
  const items = await load;
  if (bookmarksModalRequest !== request) return;
  bookmarksModalRequest = null;
  bookmarksModalItems = items || [];
  renderBookmarksModalList(search?.value || '');
}

function closeBookmarksModal() {
  const root = document.getElementById('bookmarksModal');
  bookmarksModalRequest = null;
  root?.classList.add('hidden');
  syncOverlay();
  bookmarksModalTrigger?.focus();
  bookmarksModalTrigger = null;
}

function isUrlSuggestOpen() {
  return urlSuggestItems.length > 0;
}

function urlSuggestAnchorRect() {
  const form = document.getElementById('urlForm');
  if (!form) return null;
  const r = form.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.bottom + 6),
    width: Math.round(r.width),
  };
}

function estimateSuggestHeight(count) {
  const n = Math.max(0, Number(count) || 0);
  if (!n) return 0;
  return Math.min(360, 12 + n * 48 + Math.max(0, n - 1) * 2);
}

function syncNativeSuggestOverlay() {
  if (!isUrlSuggestOpen()) {
    void window.schai.hideSuggestOverlay?.();
    return;
  }
  const rect = urlSuggestAnchorRect();
  if (!rect) return;
  void window.schai.showSuggestOverlay?.({
    items: urlSuggestItems,
    index: urlSuggestIndex,
    theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
    bounds: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: estimateSuggestHeight(urlSuggestItems.length),
    },
  });
}

function isBookmarksModalOpen() {
  const modal = document.getElementById('bookmarksModal');
  return !!(modal && !modal.classList.contains('hidden'));
}

function syncOverlay() {
  // HTML overlays sit under WebContentsView. Hide the page for modal dialogs
  // (update / text-prompt); panel mode only carves space beside the page.
  // Address suggestions use a native WebContentsView — never shift the page.
  if (
    document.getElementById('firstVisit')?.open ||
    isUpdateDialogOpen() ||
    isDownloadDangerOpen() ||
    isDialogOpen('checkoutExceptionDialog') ||
    isDialogOpen('externalProtocolDialog') ||
    isDialogOpen('offlineDialog')
  ) {
    return window.schai.setUiOverlay?.('prompt');
  }
  const prompt = document.getElementById('textPrompt');
  if (prompt && !prompt.classList.contains('hidden')) {
    return window.schai.setUiOverlay?.('prompt');
  }
  if (isBookmarksModalOpen()) {
    return window.schai.setUiOverlay?.('prompt');
  }
  if (currentPanel) {
    return window.schai.setUiOverlay?.('panel');
  }
  return window.schai.setUiOverlay?.(null);
}

function isDialogOpen(id) {
  const el = document.getElementById(id);
  return !!(el && !el.classList.contains('hidden'));
}

function isDownloadDangerOpen() {
  const el = document.getElementById('downloadDangerDialog');
  return !!(el && !el.classList.contains('hidden'));
}

function showDownloadDanger(info) {
  pendingDangerousDownloadId = String(info?.id || '');
  const dialog = document.getElementById('downloadDangerDialog');
  const lead = document.getElementById('downloadDangerLead');
  if (lead) {
    lead.textContent = `Сайт предлагает скачать «${info?.filename || 'файл'}» (${info?.ext || ''}).\n${info?.url || ''}`;
  }
  dialog?.classList.remove('hidden');
  syncOverlay();
}

function hideDownloadDanger() {
  document.getElementById('downloadDangerDialog')?.classList.add('hidden');
  pendingDangerousDownloadId = '';
  syncOverlay();
}

function applyChromeTheme(state) {
  const light = state?.chromeTheme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.documentElement.style.colorScheme = light ? 'light' : 'dark';
}

function originHostOf(url) {
  try {
    return new URL(String(url || '')).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function sameTranslateSite(a, b) {
  const x = String(a || '').replace(/^www\./, '').toLowerCase();
  const y = String(b || '').replace(/^www\./, '').toLowerCase();
  if (!x || !y) return false;
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

function renderLanguageBar(state) {
  const bar = document.getElementById('langBar');
  const text = document.getElementById('langBarText');
  if (!bar) return;
  const lang = state?.pageLang;
  const url = String(state?.activeUrl || '');
  const host = originHostOf(url);
  const passwordOpen =
    !!state?.passwordOffer ||
    !!state?.autofillOffer ||
    !!(passwordSaveBar && !passwordSaveBar.classList.contains('hidden')) ||
    !!(passwordAutofillBar && !passwordAutofillBar.classList.contains('hidden'));
  const localApp = host === 'schai.store' || host.endsWith('.schai.store');
  const dismissed =
    !!state?.translateDismissed || sameTranslateSite(langHintDismissedFor, host);
  const show =
    !!lang?.name &&
    /^https?:/i.test(url) &&
    !passwordOpen &&
    !localApp &&
    !dismissed &&
    !url.startsWith('schai://');
  bar.classList.toggle('hidden', !show);
  if (show && text) {
    text.textContent = `Страница на ${lang.name} — перевести?`;
  }
  syncChromeHeight();
}

function renderPasswordOfferFromState(state) {
  const save = state?.passwordOffer || null;
  const fill = state?.autofillOffer || null;
  if (save && save.id) {
    showPasswordSaveOffer(save);
    return;
  }
  if (fill && fill.id) {
    showPasswordAutofillOffer(fill);
    return;
  }
  if (activePasswordOfferId) showPasswordSaveOffer(null);
  if (activeAutofillOfferId) showPasswordAutofillOffer(null);
}

function hideChromeTip() {
  const tip = document.getElementById('chromeTip');
  if (!tip) return;
  tip.classList.add('hidden');
  tip.textContent = '';
}

function showChromeTip(anchor, text) {
  const tip = document.getElementById('chromeTip');
  if (!tip || !anchor || !text) return;
  tip.textContent = text;
  tip.classList.remove('hidden');
  const rect = anchor.getBoundingClientRect();
  const pad = 8;
  const width = Math.min(280, tip.offsetWidth || 180);
  let left = Math.round(rect.left + rect.width / 2 - width / 2);
  left = Math.max(pad, Math.min(left, window.innerWidth - width - pad));
  let top = Math.round(rect.bottom + 8);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
  const tipRect = tip.getBoundingClientRect();
  if (tipRect.right > window.innerWidth - pad) {
    tip.style.left = `${Math.max(pad, window.innerWidth - tipRect.width - pad)}px`;
  }
  if (tipRect.bottom > window.innerHeight - pad) {
    tip.style.top = `${Math.max(pad, Math.round(rect.top - tipRect.height - 8))}px`;
  }
}

function bindChromeTip(el, getText) {
  if (!el || el.dataset.chromeTipBound) return;
  el.dataset.chromeTipBound = '1';
  const show = () => {
    const text = typeof getText === 'function' ? getText() : getText || el.getAttribute('data-chrome-tip') || '';
    if (text) showChromeTip(el, text);
  };
  el.addEventListener('mouseenter', show);
  el.addEventListener('focus', show);
  el.addEventListener('mouseleave', hideChromeTip);
  el.addEventListener('blur', hideChromeTip);
  el.addEventListener('click', hideChromeTip);
}

function renderAgentPageButton(state) {
  const on = state?.agentPagePermission === true;
  const checkbox = document.getElementById('agentPageToggle');
  if (checkbox && !checkbox.disabled) checkbox.checked = on;
  const acting = state?.agentActing || {};
  document.getElementById('agentPageStatus').textContent = on ? 'Агент' : 'Управление страницами выключено';
  const line = document.getElementById('agentActingLine');
  if (line) {
    const text = acting.lastAction ? String(acting.lastAction) : '';
    line.textContent = text;
    line.classList.toggle('hidden', !text);
  }
}

let chromeToastTimer = 0;
function showChromeToast(payload) {
  const el = document.getElementById('chromeToast');
  if (!el) return;
  const text = String(payload?.text || '').trim();
  if (!text) return;
  el.textContent = text;
  el.classList.remove('hidden');
  if (chromeToastTimer) window.clearTimeout(chromeToastTimer);
  chromeToastTimer = window.setTimeout(() => {
    el.classList.add('hidden');
    chromeToastTimer = 0;
  }, Math.max(1500, Number(payload?.timeout) || 4500));
}

function downloadBytes(bytes) {
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' КБ';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' МБ';
  return (bytes / 1073741824).toFixed(2) + ' ГБ';
}

function downloadPercent(received, total) {
  return total > 0 ? Math.min(100, Math.floor(100 * received / total)) : null;
}

function paintDownloadChip(chip, d, onError) {
  if (!chip.firstChild) {
    chip.className = 'download-chip';
    chip.dataset.downloadId = d.id;
    chip.innerHTML = '<div class="download-chip-meta"><div class="download-chip-name"></div>' +
      '<div class="download-chip-progress"></div><div class="download-chip-bar" role="progressbar"><span></span></div></div>' +
      '<div class="download-chip-actions"></div>';
  }
  const pct = d.state === 'completed' ? 100 : downloadPercent(d.received, d.total);
  const position = downloadBytes(d.received) + (d.total > 0 ? ' из ' + downloadBytes(d.total) : '');
  const states = { completed: 'Скачано', cancelled: 'Отменено', interrupted: 'Прервано' };
  const suffix = d.paused ? 'Пауза' : states[d.state] || (pct === null ? '' : pct + '%');
  const name = chip.querySelector('.download-chip-name');
  name.textContent = d.filename || 'файл';
  name.title = d.path || name.textContent;
  const details = chip.querySelector('.download-chip-progress');
  details.textContent = [position, suffix].filter(Boolean).join(' · ');
  const bar = chip.querySelector('.download-chip-bar');
  bar.setAttribute('aria-label', name.textContent);
  bar.setAttribute('aria-valuetext', details.textContent);
  if (pct === null) bar.removeAttribute('aria-valuenow');
  else bar.setAttribute('aria-valuenow', pct);
  bar.classList.toggle('indeterminate', pct === null && !d.paused && d.state === 'progressing');
  bar.firstChild.style.width = (pct ?? 0) + '%';
  const actions = chip.querySelector('.download-chip-actions');
  const mode = [d.canPause, d.paused, d.finished, d.state].join(':');
  if (actions.dataset.mode === mode) return;
  actions.dataset.mode = mode;
  actions.replaceChildren();
  const addButton = (label, title, action) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', async () => {
      try {
        const result = await window.schai.downloadShelfAction({ id: d.id, action });
        if (!result?.ok && onError) onError('Не удалось открыть папку загрузки.');
      } catch {
        if (onError) onError('Действие с загрузкой не выполнено.');
      }
    });
    actions.appendChild(button);
  };
  if (d.canPause) {
    addButton(d.paused ? '▶' : '❚❚', d.paused ? 'Продолжить' : 'Пауза', d.paused ? 'resume' : 'pause');
  }
  if (d.finished && d.state === 'completed') addButton('↗', 'Открыть файл', 'open');
  addButton('📁', 'Показать в папке', 'show');
  addButton('×', d.finished ? 'Убрать из панели' : 'Отменить загрузку', d.finished ? 'dismiss' : 'cancel');

}

function paintDownloadCards(container, rows, onError) {
  const present = new Map(Array.from(container.children, (node) => [node.dataset.downloadId, node]));
  for (const row of rows) {
    const chip = present.get(row.id) || document.createElement('div');
    present.delete(row.id);
    paintDownloadChip(chip, row, onError);
    if (!chip.parentNode) container.appendChild(chip);
  }
  for (const removed of present.values()) removed.remove();
}

function renderDownloadPanelLive() {
  const target = document.getElementById('downloadPanelLive');
  if (!target) return;
  const active = downloadRows.filter((row) => !row.finished);
  const restore = target.querySelector('button');
  restore.classList.toggle('hidden', !downloadShelfCollapsed || !downloadRows.length);
  const cards = target.querySelector('.download-panel-active');
  const status = document.getElementById('downloadPanelStatus');
  paintDownloadCards(cards, active, (message) => { status.textContent = message; });
  const empty = document.getElementById('downloadHistoryEmpty');
  if (empty) empty.classList.toggle('hidden', active.length > 0);
}

function renderDownloadShelf(items, collapsed = false) {
  if (!Array.isArray(items)) return;
  downloadRows = items;
  downloadShelfCollapsed = collapsed;
  const shelf = document.getElementById('downloadShelf');
  const box = document.getElementById('downloadShelfItems');
  const ring = document.getElementById('downloadRing');
  const button = document.getElementById('downloadBtn');
  const active = items.filter((row) => !row.finished);
  const running = active.some((row) => !row.paused && row.state === 'progressing');
  const unknown = active.some((row) => !row.total);
  const percent = unknown ? null : downloadPercent(
    active.reduce((sum, row) => sum + row.received, 0),
    active.reduce((sum, row) => sum + row.total, 0)
  );
  ring.classList.toggle('hidden', !active.length);
  ring.classList.toggle('indeterminate', unknown && running);
  ring.style.setProperty('--download-offset', String(100 - (percent ?? 25)));
  button.title = active.length
    ? 'Загрузки · ' + (active.length === 1 ? active[0].filename : active.length + ' файла') +
      (percent === null ? '' : ' · ' + percent + '%')
    : 'Загрузки';
  shelf.classList.toggle('hidden', collapsed || !items.length);
  if (!collapsed) {
    paintDownloadCards(box, items, (message) => showChromeToast({ text: message }));
  } else if (box.firstChild) box.replaceChildren();
  renderDownloadPanelLive();
}

function animateDownload(info = {}) {
  const target = document.getElementById('downloadBtn');
  const badge = document.getElementById('downloadBadge');
  if (!target) return;
  const targetRect = target.getBoundingClientRect();
  const chromeRect = chromeEl.getBoundingClientRect();
  const startX = Math.max(
    24,
    Math.min(window.innerWidth - 24, Number(info.origin?.x) || window.innerWidth / 2)
  );
  // WebContentsView is above the shell renderer. Start at the page/chrome
  // boundary so the animation remains visible as it enters the toolbar.
  const startY = Math.max(24, chromeRect.bottom - 18);
  const endX = targetRect.left + targetRect.width / 2;
  const endY = targetRect.top + targetRect.height / 2;

  const fly = document.createElement('div');
  fly.className = 'download-fly';
  if (info.previewUrl) {
    const preview = document.createElement('img');
    preview.src = info.previewUrl;
    preview.alt = '';
    preview.addEventListener('error', () => preview.remove(), { once: true });
    fly.appendChild(preview);
  }
  const arrow = document.createElement('span');
  arrow.textContent = '↓';
  fly.appendChild(arrow);
  fly.style.left = `${startX - 22}px`;
  fly.style.top = `${startY - 22}px`;
  document.body.appendChild(fly);
  fly
    .animate(
      [
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
        {
          transform: `translate(${endX - startX}px, ${endY - startY}px) scale(.28) rotate(12deg)`,
          opacity: 0.35,
        },
      ],
      { duration: 720, easing: 'cubic-bezier(.2,.8,.2,1)' }
    )
    .finished.finally(() => fly.remove());

  downloadCount += 1;
  if (badge) {
    badge.textContent = String(Math.min(downloadCount, 99));
    badge.classList.remove('hidden');
  }
  target.classList.remove('download-pulse');
  void target.offsetWidth;
  target.classList.add('download-pulse');
}

function closePanel() {
  currentPanel = null;
  browserPanel.classList.add('hidden');
  browserPanelBody.innerHTML = '';
  syncOverlay();
}

function listRow({ title, subtitle, onOpen, openLabel, onRemove }) {
  const row = document.createElement('div');
  row.className = 'list-row';
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'list-main';
  main.innerHTML = `<strong>${escapeHtml(title || '')}</strong><small>${escapeHtml(
    subtitle || ''
  )}</small>`;
  if (openLabel) main.title = openLabel;
  if (onOpen) main.addEventListener('click', onOpen);
  else main.disabled = true;
  row.appendChild(main);
  if (onRemove) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'list-del';
    del.textContent = '×';
    del.addEventListener('click', onRemove);
    row.appendChild(del);
  }
  return row;
}

/** Копирование в буфер обмена: сначала штатный API, затем запасной путь через textarea. */
async function copyText(text) {
  const value = String(text ?? '');
  try {
    if (window.schai?.clipboardWrite && (await window.schai.clipboardWrite(value)) === true) return true;
  } catch (_) {
    /* ниже обычный API */
  }
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch (_) {
    /* ниже запасной путь */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

/**
 * Строка сохранённого пароля: логин, сайт, пароль точками и кнопки.
 * Клик по строке или «Копировать пароль» кладёт пароль в буфер — сайт открывается
 * только отдельной кнопкой (раньше клик по строке уводил на сайт, и скопировать было нельзя).
 */
function passwordRow(p, onRemove) {
  const row = document.createElement('div');
  row.className = 'list-row pw-row';
  const main = document.createElement('div');
  main.className = 'list-main pw-main';
  main.title = p.password ? 'Нажмите, чтобы скопировать пароль' : '';
  // В общем списке пароль не приходит (только через поиск) — подтягиваем его при нажатии.
  let secret = p.password || '';
  const getPassword = async () => {
    if (secret) return secret;
    const found = await window.schai.passwordsSearch(p.username || p.origin || '');
    if (found?.locked) throw new Error('Хранилище заблокировано');
    const hit = (found?.items || []).find((x) => x.id === p.id) || (found?.items || []).find((x) => x.origin === p.origin && x.username === p.username);
    secret = hit?.password || '';
    if (!secret) throw new Error('Пароль не найден');
    return secret;
  };
  const hasPwd = true;
  main.innerHTML = `
    <strong>${escapeHtml(p.username || '—')}</strong>
    <small class="pw-origin">${escapeHtml(p.origin || '')}</small>
    <small class="pw-secret"><span class="pw-value">••••••••••</span></small>
    <span class="pw-actions">
      <button type="button" class="pw-btn primary pw-copy">Копировать пароль</button>
      <button type="button" class="pw-btn ghost pw-show">Показать</button>
      ${p.username ? '<button type="button" class="pw-btn ghost pw-copy-login">Копировать логин</button>' : ''}
      <button type="button" class="pw-btn ghost pw-open">Открыть сайт</button>
    </span>`;
  const flash = (btn, text) => {
    if (!btn) return;
    const prev = btn.textContent;
    btn.textContent = text;
    btn.disabled = true;
    setTimeout(() => {
      btn.textContent = prev;
      btn.disabled = false;
    }, 1400);
  };
  const copyBtn = main.querySelector('.pw-copy');
  const copyPassword = async () => {
    if (!hasPwd) return;
    try {
      const ok = await copyText(await getPassword());
      flash(copyBtn, ok ? 'Скопировано' : 'Не удалось');
    } catch (err) {
      flash(copyBtn, err?.message || 'Не удалось');
    }
  };
  copyBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    void copyPassword();
  });
  main.querySelector('.pw-copy-login')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ok = await copyText(p.username);
    flash(e.currentTarget, ok ? 'Скопировано' : 'Не удалось');
  });
  main.querySelector('.pw-show')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const btn = e.currentTarget;
    const value = main.querySelector('.pw-value');
    const shown = btn.dataset.shown === '1';
    if (shown) {
      btn.dataset.shown = '0';
      btn.textContent = 'Показать';
      value.textContent = '••••••••••';
      value.classList.remove('revealed');
      return;
    }
    try {
      const pwd = await getPassword();
      btn.dataset.shown = '1';
      btn.textContent = 'Скрыть';
      value.textContent = pwd;
      value.classList.add('revealed');
    } catch (err) {
      flash(btn, err?.message || 'Не удалось');
    }
  });
  main.querySelector('.pw-open')?.addEventListener('click', (e) => {
    e.stopPropagation();
    window.schai.createTab(p.origin);
  });
  main.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    void copyPassword();
  });
  row.appendChild(main);
  if (onRemove) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'list-del';
    del.title = 'Удалить из сохранённых';
    del.textContent = '×';
    del.addEventListener('click', onRemove);
    row.appendChild(del);
  }
  return row;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function openPanel(kind) {
  hideUrlSuggest();
  currentPanel = kind;
  browserPanel.classList.remove('hidden');
  browserPanelBody.innerHTML = '';
  syncOverlay();

  if (kind === 'history') {
    browserPanelTitle.textContent = 'История';
    const head = document.createElement('div');
    head.className = 'panel-actions';
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.textContent = 'Очистить историю';
    clear.addEventListener('click', async () => {
      await window.schai.historyClear();
      openPanel('history');
    });
    head.appendChild(clear);
    browserPanelBody.appendChild(head);
    const items = await window.schai.historyList();
    if (!items.length) {
      browserPanelBody.insertAdjacentHTML(
        'beforeend',
        '<p class="empty">История пока пуста.</p>'
      );
      return;
    }
    for (const h of items) {
      browserPanelBody.appendChild(
        listRow({
          title: h.title,
          subtitle: h.url,
          onOpen: () => window.schai.createTab(h.url),
        })
      );
    }
  }

  if (kind === 'passwords') {
    browserPanelTitle.textContent = 'Пароли';
    const vault = await window.schai.vaultStatus();
    const listed = await window.schai.passwordsList();
    const items = listed.items || listed || [];
    if (listed.locked || (vault.hasMaster && !vault.unlocked)) {
      browserPanelBody.innerHTML = `
        <div class="settings-card">
          <p class="empty">Хранилище заблокировано. Введите мастер-пароль.</p>
          <div class="bm-add-row">
            <input id="panelVaultUnlock" type="password" placeholder="Мастер-пароль" />
            <button id="panelVaultUnlockBtn" type="button">Разблокировать</button>
          </div>
        </div>`;
      document.getElementById('panelVaultUnlockBtn').addEventListener('click', async () => {
        const pwd = document.getElementById('panelVaultUnlock').value;
        const res = await window.schai.vaultUnlock(pwd);
        if (!res.ok) {
          appendMsg('status', res.error || 'Неверный мастер-пароль');
          return;
        }
        openPanel('passwords');
      });
      return;
    }
    const head = document.createElement('div');
    head.className = 'panel-actions';
    if (vault.hasMaster) {
      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.textContent = 'Заблокировать';
      lockBtn.addEventListener('click', async () => {
        await window.schai.vaultLock();
        openPanel('passwords');
      });
      head.appendChild(lockBtn);
    }
    browserPanelBody.appendChild(head);
    const searchCard = document.createElement('div');
    searchCard.className = 'settings-card';
    const search = document.createElement('input');
    search.type = 'text';
    search.placeholder = 'Сайт или логин — покажу пароль';
    search.autocomplete = 'off';
    search.spellcheck = false;
    searchCard.appendChild(search);
    browserPanelBody.appendChild(searchCard);
    const listHost = document.createElement('div');
    browserPanelBody.appendChild(listHost);
    let searchSeq = 0;
    const paintPasswords = async () => {
      const seq = ++searchSeq;
      const q = search.value.trim();
      listHost.innerHTML = '';
      if (!items.length) {
        listHost.innerHTML =
          '<p class="empty">Нет сохранённых паролей. Войдите на HTTPS-сайт — Schai предложит сохранить логин и пароль.</p>';
        return;
      }
      let rows = items;
      if (q.length >= 2) {
        const found = await window.schai.passwordsSearch(q);
        if (seq !== searchSeq) return;
        if (found?.locked) {
          listHost.innerHTML = '<p class="empty">Хранилище заблокировано.</p>';
          return;
        }
        rows = found?.items || [];
      } else if (q) {
        const needle = q.toLowerCase();
        rows = items.filter((p) => `${p.origin} ${p.username}`.toLowerCase().includes(needle));
      }
      if (!rows.length) {
        listHost.innerHTML = '<p class="empty">Ничего не найдено.</p>';
        return;
      }
      for (const p of rows) {
        listHost.appendChild(
          passwordRow(p, async () => {
            await window.schai.passwordsRemove(p.id);
            openPanel('passwords');
          })
        );
      }
    };
    search.addEventListener('input', () => {
      void paintPasswords();
    });
    void paintPasswords();
    return;
  }

  if (kind === 'downloads') {
    browserPanelTitle.textContent = 'Загрузки';
    const live = document.createElement('div');
    live.id = 'downloadPanelLive';
    live.innerHTML = '<button type="button" class="download-panel-restore hidden">Показать нижнюю панель</button><div class="download-panel-active"></div>';
    live.querySelector('button').addEventListener('click', () => window.schai.collapseDownloadShelf(false));
    const status = document.createElement('p');
    status.id = 'downloadPanelStatus';
    status.className = 'download-location-status';
    status.setAttribute('role', 'status');
    browserPanelBody.append(live, status);
    renderDownloadPanelLive();
    const items = await window.schai.downloadsList();
    if (!status.isConnected) return;
    if (!items.length) {
      browserPanelBody.insertAdjacentHTML('beforeend', '<p id="downloadHistoryEmpty" class="empty">Загрузок пока нет.</p>');
      renderDownloadPanelLive();
      return;
    }
    const states = {
      completed: 'Скачано',
      cancelled: 'Отменено',
      interrupted: 'Прервано',
    };
    for (const d of items) {
      const row = listRow({
        title: d.filename,
        subtitle: [states[d.state] || '', d.path].filter(Boolean).join(' · '),
        openLabel: d.path ? 'Показать в папке' : 'Путь загрузки недоступен',
        onOpen: d.id && d.path ? async () => {
          status.textContent = '';
          try {
            const result = await window.schai.showDownloadLocation(d.id);
            if (!result.ok) status.textContent = result.error;
          } catch {
            status.textContent = 'Не удалось открыть папку загрузки.';
          }
        } : null,
      });
      row.classList.add('download-row');
      browserPanelBody.appendChild(row);
    }
  }

  if (kind === 'extensions') {
    browserPanelTitle.textContent = 'Расширения';
    const head = document.createElement('div');
    head.className = 'panel-actions';
    const btnDir = document.createElement('button');
    btnDir.type = 'button';
    btnDir.textContent = 'Из папки';
    btnDir.addEventListener('click', async () => {
      try {
        const res = await window.schai.extensionsInstallDir();
        if (res?.cancelled) return;
        if (res?.warning) appendMsg('status', res.warning);
        if (res?.error) appendMsg('status', 'Ошибка расширения: ' + res.error);
        else if (res?.ok !== false) {
          appendMsg('status', `Установлено: ${res?.item?.name || 'расширение'}`);
        }
        openPanel('extensions');
      } catch (err) {
        appendMsg('status', `Не удалось установить расширение: ${err?.message || err}`);
      }
    });
    const btnZip = document.createElement('button');
    btnZip.type = 'button';
    btnZip.textContent = 'Из ZIP / CRX';
    btnZip.addEventListener('click', async () => {
      try {
        const res = await window.schai.extensionsInstallZip();
        if (res?.cancelled) return;
        if (res?.warning) appendMsg('status', res.warning);
        if (res?.error) appendMsg('status', 'Ошибка расширения: ' + res.error);
        else appendMsg('status', `Установлено: ${res?.item?.name || 'расширение'}`);
        openPanel('extensions');
      } catch (err) {
        appendMsg('status', `Не удалось установить расширение: ${err?.message || err}`);
      }
    });
    const btnCatalog = document.createElement('button');
    btnCatalog.type = 'button';
    btnCatalog.textContent = 'Каталог расширений';
    btnCatalog.addEventListener('click', () =>
      window.schai.createTab('https://chromewebstore.google.com/category/extensions')
    );
    head.appendChild(btnDir);
    head.appendChild(btnZip);
    head.appendChild(btnCatalog);
    browserPanelBody.appendChild(head);

    const linkInstall = document.createElement('div');
    linkInstall.className = 'extension-link-install';
    const linkInput = document.createElement('input');
    linkInput.type = 'text';
    linkInput.placeholder = 'Ссылка Chrome Web Store или ID расширения';
    linkInput.spellcheck = false;
    const linkButton = document.createElement('button');
    linkButton.type = 'button';
    linkButton.textContent = 'Скачать CRX и установить';
    const installFromLink = async () => {
      const value = linkInput.value.trim();
      if (!value) return;
      linkButton.disabled = true;
      linkButton.textContent = 'Скачивание…';
      try {
        const res = await window.schai.extensionsInstallLink(value);
        if (!res?.cancelled) {
          appendMsg('status', `Установлено: ${res?.item?.name || 'расширение'}`);
        }
        openPanel('extensions');
      } catch (err) {
        appendMsg('status', `Не удалось скачать CRX: ${err?.message || err}`);
      } finally {
        linkButton.disabled = false;
        linkButton.textContent = 'Скачать CRX и установить';
      }
    };
    linkButton.addEventListener('click', installFromLink);
    linkInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void installFromLink();
    });
    linkInstall.appendChild(linkInput);
    linkInstall.appendChild(linkButton);
    browserPanelBody.appendChild(linkInstall);
    browserPanelBody.insertAdjacentHTML(
      'beforeend',
      '<p class="search-engine-hint">Найдите расширение в каталоге, скопируйте ссылку на него и вставьте выше. Schai скачает оригинальный CRX с сервера Google и покажет разрешения до установки.</p>'
    );
    const items = await window.schai.extensionsList();
    if (!items.length) {
      browserPanelBody.insertAdjacentHTML(
        'beforeend',
        '<p class="empty">Расширений пока нет. Установите из папки или ZIP.</p>'
      );
      return;
    }
    for (const ext of items) {
      const row = document.createElement('div');
      row.className = 'ext-row';
      const risk =
        ext.risk === 'high' ? 'высокий риск' : ext.risk === 'medium' ? 'средний риск' : 'низкий риск';
      row.innerHTML = `
        <div class="ext-main">
          <strong>${escapeHtml(ext.name)}</strong>
          <small>v${escapeHtml(ext.version || '?')} · MV${ext.manifestVersion || '?'} · ${
            ext.enabled ? (ext.loaded ? 'включено' : 'ошибка загрузки') : 'выключено'
          } · ${risk}</small>
        </div>`;
      const actions = document.createElement('div');
      actions.className = 'ext-actions';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.textContent = ext.enabled ? 'Выкл' : 'Вкл';
      toggle.addEventListener('click', async () => {
        try {
          await window.schai.extensionsSetEnabled(ext.id, !ext.enabled);
          openPanel('extensions');
        } catch (err) {
          appendMsg('status', String(err.message || err));
        }
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.title = 'Удалить';
      del.addEventListener('click', async () => {
        if (!window.confirm(`Удалить «${ext.name}»?`)) return;
        await window.schai.extensionsRemove(ext.id);
        openPanel('extensions');
      });
      actions.appendChild(toggle);
      actions.appendChild(del);
      row.appendChild(actions);
      browserPanelBody.appendChild(row);
    }
  }

  if (kind === 'settings') {
    browserPanelTitle.textContent = 'Настройки';
    const state = await window.schai.getState();
    const upd = await window.schai.updateStatus();
    const mask = (await window.schai.getMaskConfig?.()) || {};
    const checked = state.showBookmarksBar !== false ? 'checked' : '';
    const tabsCompact = state.tabsLayout !== 'full';
    const engine = state.searchEngine || 'yandex';
    const engines = [
      { id: 'yandex', label: 'Яндекс' },
      { id: 'google', label: 'Google' },
      { id: 'schai', label: 'Schai (агент)' },
    ];
    const engineRadios = engines
      .map(
        (e) => `
        <label>
          <input type="radio" name="searchEngine" value="${e.id}" ${
            engine === e.id ? 'checked' : ''
          } />
          ${escapeHtml(e.label)}
        </label>`
      )
      .join('');
    const vault = state.vault || (await window.schai.vaultStatus());
    const httpsOnly = state.passwordsHttpsOnly !== false ? 'checked' : '';
    const sbOn = state.safeBrowsing !== false ? 'checked' : '';
    const maskChrome = mask.chromeEmulation !== false ? 'checked' : '';
    const maskFp = mask.fingerprint?.enabled !== false ? 'checked' : '';
    const maskProxy = mask.proxy?.enabled ? 'checked' : '';
    const maskProxyType = mask.proxy?.type || 'socks5';
    const maskProxyCountry = mask.proxy?.country || 'auto';
    const maskActive = [];
    if (mask.chromeEmulation !== false || mask.customUserAgent) maskActive.push('Chrome UA');
    if (mask.proxy?.enabled && mask.proxy?.host && mask.proxy?.port) maskActive.push('прокси');
    if (mask.fingerprint?.enabled !== false) maskActive.push('fingerprint');
    browserPanelBody.innerHTML = `
      <div class="settings-stack">
        <section class="settings-block">
          <header class="settings-block-head"><h3>Schai GPT</h3></header>
          <div class="panel-actions">
            <button type="button" data-agent-pane="models">Модели и API</button>
            <button type="button" data-agent-pane="bots">Telegram и MAX</button>
            <button type="button" id="schaiGuideBtn">Справка Schai</button>
          </div>
        </section>
        <section class="settings-block settings-block-mask">
          <header class="settings-block-head">
            <h3>Маска</h3>
            <p class="settings-block-desc">
              Дефолты для вкладок «Маска»: изолированная session, модули включаются отдельно.
            </p>
          </header>
          <div class="settings-subblock">
            <h4>Модули</h4>
            <div class="mask-grid">
              <label class="check-row">
                <input id="maskChromeToggle" type="checkbox" ${maskChrome} />
                Эмуляция Chrome (UA + Client Hints)
              </label>
              <label class="check-row">
                <input id="maskFingerprintToggle" type="checkbox" ${maskFp} />
                Уникальный hardware fingerprint
              </label>
              <label class="check-row">
                <input id="maskSaveHistoryToggle" type="checkbox" ${
                  mask.saveHistory ? 'checked' : ''
                } />
                Сохранять историю посещений Маски
              </label>
            </div>
          </div>
          <div class="settings-subblock">
            <h4>Авто-Маска</h4>
            <label class="check-row">
              <input id="maskAutoOpenToggle" type="checkbox" ${
                mask.autoOpen !== false ? 'checked' : ''
              } />
              Сразу открывать Маску для доменов из списка
            </label>
            <label class="check-row">
              <input id="maskAutoDetectToggle" type="checkbox" ${
                mask.autoDetect !== false ? 'checked' : ''
              } />
              Если сайт заблокировал обычную вкладку — предложить Маску
            </label>
            <label class="field field-span">
              <span>Домены (по одному в строке)</span>
              <textarea id="maskAutoDomains" rows="4" placeholder="proxy.house">${escapeHtml(
                (Array.isArray(mask.autoDomains) ? mask.autoDomains : []).join('\n')
              )}</textarea>
            </label>
          </div>
          <div class="settings-subblock">
            <h4>Fingerprint seed</h4>
            <div class="settings-inline-row">
              <input id="maskSeedInput" type="text" placeholder="Fingerprint seed" value="${escapeHtml(
                mask.fingerprint?.seed || ''
              )}" />
              <button id="maskNewSeedBtn" type="button">Новый seed</button>
            </div>
          </div>
          <div class="settings-subblock">
            <h4>Прокси</h4>
            <label class="check-row">
              <input id="maskProxyToggle" type="checkbox" ${maskProxy} />
              Включить прокси для Маски
            </label>
            <p class="settings-block-desc">
              Выключено — Маска ходит с вашего обычного IP. Включено — весь трафик вкладки через прокси ниже. Лучше SOCKS5.
            </p>
            <div class="mask-proxy-grid" id="maskProxyFields">
              <label class="field">
                <span>Тип</span>
                <select id="maskProxyType">
                  <option value="socks5" ${maskProxyType === 'socks5' ? 'selected' : ''}>SOCKS5 (рекомендуется)</option>
                  <option value="http" ${maskProxyType === 'http' ? 'selected' : ''}>HTTP</option>
                  <option value="https" ${maskProxyType === 'https' ? 'selected' : ''}>HTTPS</option>
                </select>
              </label>
              <label class="field">
                <span>Страна / TZ</span>
                <select id="maskProxyCountry">
                  <option value="auto" ${maskProxyCountry === 'auto' ? 'selected' : ''}>Авто (по IP выхода)</option>
                  <option value="RU" ${maskProxyCountry === 'RU' ? 'selected' : ''}>Россия</option>
                  <option value="BY" ${maskProxyCountry === 'BY' ? 'selected' : ''}>Беларусь</option>
                  <option value="KZ" ${maskProxyCountry === 'KZ' ? 'selected' : ''}>Казахстан</option>
                  <option value="UA" ${maskProxyCountry === 'UA' ? 'selected' : ''}>Украина</option>
                  <option value="DE" ${maskProxyCountry === 'DE' ? 'selected' : ''}>Германия</option>
                  <option value="NL" ${maskProxyCountry === 'NL' ? 'selected' : ''}>Нидерланды</option>
                  <option value="PL" ${maskProxyCountry === 'PL' ? 'selected' : ''}>Польша</option>
                  <option value="FI" ${maskProxyCountry === 'FI' ? 'selected' : ''}>Финляндия</option>
                  <option value="GB" ${maskProxyCountry === 'GB' ? 'selected' : ''}>Великобритания</option>
                  <option value="US" ${maskProxyCountry === 'US' ? 'selected' : ''}>США</option>
                  <option value="TR" ${maskProxyCountry === 'TR' ? 'selected' : ''}>Турция</option>
                  <option value="AE" ${maskProxyCountry === 'AE' ? 'selected' : ''}>ОАЭ</option>
                  <option value="CZ" ${maskProxyCountry === 'CZ' ? 'selected' : ''}>Чехия</option>
                  <option value="LT" ${maskProxyCountry === 'LT' ? 'selected' : ''}>Литва</option>
                  <option value="LV" ${maskProxyCountry === 'LV' ? 'selected' : ''}>Латвия</option>
                  <option value="EE" ${maskProxyCountry === 'EE' ? 'selected' : ''}>Эстония</option>
                </select>
              </label>
              <label class="field">
                <span>Порт</span>
                <input id="maskProxyPort" type="text" placeholder="1080" value="${escapeHtml(
                  String(mask.proxy?.port || '')
                )}" />
              </label>
              <label class="field field-span">
                <span>Хост</span>
                <input id="maskProxyHost" type="text" placeholder="proxy.example.com" value="${escapeHtml(
                  mask.proxy?.host || ''
                )}" />
              </label>
              <label class="field">
                <span>Логин</span>
                <input id="maskProxyUser" type="text" placeholder="опционально" value="${escapeHtml(
                  mask.proxy?.username || ''
                )}" autocomplete="off" />
              </label>
              <label class="field">
                <span>Пароль</span>
                <input id="maskProxyPass" type="password" placeholder="опционально" value="${escapeHtml(
                  mask.proxy?.password || ''
                )}" autocomplete="new-password" />
              </label>
            </div>
          </div>
          <div class="settings-subblock">
            <h4>User-Agent</h4>
            <label class="field field-span">
              <span>Свой UA (пусто — из эмуляции Chrome)</span>
              <input id="maskCustomUa" type="text" placeholder="Mozilla/5.0 …" value="${escapeHtml(
                mask.customUserAgent || ''
              )}" />
            </label>
          </div>
          <p class="mask-status" id="maskModulesStatus">
            Активные модули: ${
              maskActive.length ? escapeHtml(maskActive.join(', ')) : 'нет (включите хотя бы один)'
            }
          </p>
          <div class="panel-actions">
            <button id="maskSaveBtn" type="button">Сохранить</button>
            <button id="maskOpenBtn" type="button" class="btn-mask">Открыть Маску</button>
          </div>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Внешний вид</h3>
          </header>
          <label class="check-row">
            <input id="lightThemeToggle" type="checkbox" ${
              state.chromeTheme === 'light' ? 'checked' : ''
            } />
            Светлая тема (вкладки, панель, закладки — не страницы сайтов)
          </label>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Безопасность</h3>
          </header>
          <label class="check-row">
            <input id="httpsOnlyToggle" type="checkbox" ${httpsOnly} />
            Пароли только на HTTPS (рекомендуется)
          </label>
          <label class="check-row">
            <input id="safeBrowsingToggle" type="checkbox" ${sbOn} />
            Safe Browsing (фишинг / вредонос)
          </label>
          <label class="check-row">
            <input id="agentPageToggle" type="checkbox" ${
              state.agentPagePermission === true ? 'checked' : ''
            } />
            Агент работает с открытой вкладкой (клик / ввод). Снимите галочку, чтобы не трогать страницу.
          </label>
          <p class="settings-block-desc">
            Красная страница «Этот сайт опасен», если локальные признаки или Google Safe Browsing
            (ключ SCHAI_SAFE_BROWSING_KEY). Без ключа — только локальная проверка.
          </p>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Браузер по умолчанию</h3>
            <p class="settings-block-desc">
              ${
                window.schaiPlatform?.isMac
                  ? 'Заявляет http/https за Schai. В списке «Браузер по умолчанию» на новых macOS Apple показывает только приложения с Developer ID (платная программа разработчика), а не с обычным Apple ID (вход в iCloud).'
                  : 'Заявляет http/https за Schai. Windows может попросить подтвердить выбор в Параметрах.'
              }
            </p>
          </header>
          <div class="panel-actions">
            <button id="defaultBrowserBtn" type="button">Сделать Schai браузером по умолчанию</button>
          </div>
          <p id="defaultBrowserStatus" class="settings-block-desc"></p>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Уведомления (push)</h3>
            <p class="settings-block-desc">
              По умолчанию разрешены. Тосты страницы и service worker приходят,
              пока процесс Schai жив (закрытие окна прячет его, не выключает
              приложение). После «Выход» входящий web-push не доставляется —
              без Apple Developer ID нет APNs. Подписка Firebase/FCM в Electron
              может не установиться (нет ключа Google) — обычный
              Notification / showNotification всё равно работает.
              Для авторизованного пользователя schai.ru включён сразу.
            </p>
          </header>
          <label class="check-row">
            <input id="notifyDefaultAllow" type="checkbox" />
            Разрешать уведомления новым сайтам по умолчанию
          </label>
          <div class="panel-actions">
            <button id="notifyTestBtn" type="button">Проверить тост</button>
          </div>
          <div id="notifySitesList" class="bm-editor"></div>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Мастер-пароль хранилища</h3>
            <p class="settings-block-desc">
              ${
                vault.hasMaster
                  ? vault.unlocked
                    ? 'Хранилище разблокировано. Автоблокировка: ' +
                      (vault.lockMinutes || 15) +
                      ' мин.'
                    : 'Хранилище заблокировано.'
                  : 'Не задан. Рекомендуем установить — AES-256 + шифрование ОС.'
              }
            </p>
          </header>
          <div class="settings-inline-row ${vault.hasMaster ? 'settings-inline-row-3' : ''}">
            ${
              vault.hasMaster
                ? '<input id="masterCurrentPwdInput" type="password" placeholder="Текущий мастер-пароль" />'
                : ''
            }
            <input id="masterPwdInput" type="password" placeholder="Новый мастер-пароль (от 12 символов)" />
            <button id="masterPwdBtn" type="button">${vault.hasMaster ? 'Сменить' : 'Установить'}</button>
          </div>
          ${
            vault.hasMaster
              ? `<div class="panel-actions">
                  <button id="vaultLockNowBtn" type="button">Заблокировать сейчас</button>
                  <button id="vaultRemoveMasterBtn" type="button">Снять мастер-пароль</button>
                </div>`
              : ''
          }
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Поиск в адресной строке</h3>
            <p class="settings-block-desc">
              Действует только в адресной строке. Стартовая страница и вкладка «+» не меняются.
            </p>
          </header>
          <div class="search-engine-list" id="searchEngineList">${engineRadios}</div>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Вкладки</h3>
            <p class="settings-block-desc">
              Гармошка сжимает вкладки, чтобы все оставались видимы. «Полные» — фиксированная ширина и прокрутка.
            </p>
          </header>
          <div class="search-engine-list" id="tabsLayoutList">
            <label>
              <input type="radio" name="tabsLayout" value="compact" ${
                tabsCompact ? 'checked' : ''
              } />
              Гармошка (как в Chrome)
            </label>
            <label>
              <input type="radio" name="tabsLayout" value="full" ${
                !tabsCompact ? 'checked' : ''
              } />
              Полные названия + прокрутка
            </label>
          </div>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Закладки</h3>
          </header>
          <label class="check-row">
            <input id="bookmarksBarToggle" type="checkbox" ${checked} />
            Показывать строку закладок под адресной строкой
          </label>
          <div id="settingsBookmarksList" class="bm-editor"></div>
          <div class="bm-add-row">
            <input id="bmTitleInput" type="text" placeholder="Название" />
            <input id="bmUrlInput" type="text" placeholder="https://…" />
            <button id="bmAddBtn" type="button">Добавить</button>
          </div>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Импорт из браузера</h3>
            <p class="settings-block-desc">
              Перенос закладок, истории и паролей из Chrome, Edge или Яндекс Браузера.
              На время импорта закройте исходный браузер.
            </p>
          </header>
          <div class="field">
            <span>Профиль</span>
            <select id="importProfileSelect">
              <option value="">Загрузка…</option>
            </select>
          </div>
          <label class="check-row">
            <input id="importBookmarksToggle" type="checkbox" checked />
            Закладки
          </label>
          <label class="check-row">
            <input id="importHistoryToggle" type="checkbox" checked />
            История (до 500 последних)
          </label>
          <label class="check-row">
            <input id="importPasswordsToggle" type="checkbox" />
            Пароли (если браузер отдаёт; иначе CSV)
          </label>
          <div class="panel-actions">
            <button id="importRefreshBtn" type="button">Обновить список</button>
            <button id="importRunBtn" type="button" class="btn-mask">Импортировать</button>
            <button id="importCsvBtn" type="button">Пароли из CSV…</button>
          </div>
          <p id="importStatusLine" class="settings-block-desc">Выберите профиль и нажмите «Импортировать».</p>
        </section>

        <section class="settings-block">
          <header class="settings-block-head">
            <h3>Обновления и данные</h3>
          </header>
          <p id="updateStatusLine" class="settings-block-desc">${escapeHtml(upd.message || '—')}</p>
          <p class="settings-block-desc">Schai проверяет обновления раз в 24 часа. Если браузер был закрыт, проверка пройдёт при следующем запуске. Проверить вручную можно в любое время.</p>
          ${
            Array.isArray(upd.notes) && upd.notes.length
              ? `<ul class="update-settings-notes">${upd.notes
                  .map((n) => `<li>${escapeHtml(String(n))}</li>`)
                  .join('')}</ul>`
              : ''
          }
          <div class="panel-actions">
            <button id="checkUpdateBtn" type="button">Проверить обновление</button>
            <button id="installUpdateBtn" type="button" class="btn-mask" ${
              upd.canInstall ? '' : 'disabled'
            }>Обновить сейчас</button>
            <button id="clearDataBtn" type="button">Очистить cookies</button>
          </div>
        </section>
      </div>
    `;
    const refreshMaskStatus = (cfg) => {
      const active = [];
      if (cfg.chromeEmulation || cfg.customUserAgent) active.push('Chrome UA');
      if (cfg.proxy?.enabled && cfg.proxy?.host && cfg.proxy?.port) active.push('прокси');
      if (cfg.fingerprint?.enabled) active.push('fingerprint');
      const el = document.getElementById('maskModulesStatus');
      if (el) {
        el.textContent = `Активные модули: ${
          active.length ? active.join(', ') : 'нет (включите хотя бы один)'
        }`;
      }
    };
    const collectMaskPatch = () => ({
      chromeEmulation: !!document.getElementById('maskChromeToggle')?.checked,
      fingerprint: {
        enabled: !!document.getElementById('maskFingerprintToggle')?.checked,
        seed: String(document.getElementById('maskSeedInput')?.value || '').trim(),
      },
      proxy: {
        enabled: !!document.getElementById('maskProxyToggle')?.checked,
        type: document.getElementById('maskProxyType')?.value || 'socks5',
        host: String(document.getElementById('maskProxyHost')?.value || '').trim(),
        port: String(document.getElementById('maskProxyPort')?.value || '').trim(),
        username: String(document.getElementById('maskProxyUser')?.value || ''),
        password: String(document.getElementById('maskProxyPass')?.value || ''),
        country: document.getElementById('maskProxyCountry')?.value || 'auto',
      },
      customUserAgent: String(document.getElementById('maskCustomUa')?.value || '').trim(),
      autoOpen: !!document.getElementById('maskAutoOpenToggle')?.checked,
      autoDetect: !!document.getElementById('maskAutoDetectToggle')?.checked,
      saveHistory: !!document.getElementById('maskSaveHistoryToggle')?.checked,
      autoDomains: String(document.getElementById('maskAutoDomains')?.value || ''),
    });
    const syncMaskProxyFields = () => {
      const on = !!document.getElementById('maskProxyToggle')?.checked;
      const box = document.getElementById('maskProxyFields');
      if (box) {
        box.classList.toggle('is-disabled', !on);
        box.querySelectorAll('input, select').forEach((el) => {
          el.disabled = !on;
        });
      }
      refreshMaskStatus(collectMaskPatch());
    };
    document.getElementById('maskProxyToggle')?.addEventListener('change', syncMaskProxyFields);
    syncMaskProxyFields();
    document.getElementById('schaiGuideBtn')?.addEventListener('click', () => {
      closePanel();
      void window.schai.createTab('https://schai.ru/help#tabs');
    });
    for (const btn of browserPanelBody.querySelectorAll('[data-agent-pane]')) {
      btn.addEventListener('click', () => {
        closePanel();
        void window.schai.openAgentSettings(btn.dataset.agentPane);
      });
    }
    document.getElementById('maskSaveBtn')?.addEventListener('click', async () => {
      const next = await window.schai.setMaskConfig(collectMaskPatch());
      if (document.getElementById('maskSeedInput')) {
        document.getElementById('maskSeedInput').value = next.fingerprint?.seed || '';
      }
      refreshMaskStatus(next);
      appendMsg('status', 'Настройки применены, открытые вкладки Маски обновлены.');
    });
    document.getElementById('maskNewSeedBtn')?.addEventListener('click', async () => {
      const next = await window.schai.newMaskSeed();
      if (document.getElementById('maskSeedInput')) {
        document.getElementById('maskSeedInput').value = next.fingerprint?.seed || '';
      }
      refreshMaskStatus(next);
      appendMsg('status', 'Новый fingerprint применён ко всем открытым вкладкам Маски.');
    });
    document.getElementById('maskOpenBtn')?.addEventListener('click', async () => {
      await window.schai.setMaskConfig(collectMaskPatch());
      const current = String(urlInput?.value || latestState?.activeUrl || '').trim();
      const seedUrl =
        /^https?:\/\//i.test(current) && !/^schai:/i.test(current) ? current : '';
      await window.schai.newMaskTab(seedUrl);
      appendMsg('status', 'Открыта вкладка Маска.');
    });
    document.getElementById('lightThemeToggle')?.addEventListener('change', async (e) => {
      const light = !!e.target.checked;
      await window.schai.saveConfig({ chromeTheme: light ? 'light' : 'dark' });
      applyChromeTheme({ chromeTheme: light ? 'light' : 'dark' });
      appendMsg('status', light ? 'Светлая тема включена.' : 'Тёмная тема (по умолчанию).');
    });
    document.getElementById('httpsOnlyToggle').addEventListener('change', async (e) => {
      await window.schai.saveConfig({ passwordsHttpsOnly: e.target.checked });
      appendMsg('status', e.target.checked ? 'Пароли только на HTTPS.' : 'Пароли и на HTTP (не рекомендуется).');
    });
    document.getElementById('safeBrowsingToggle').addEventListener('change', async (e) => {
      await window.schai.saveConfig({ safeBrowsing: e.target.checked });
      appendMsg('status', e.target.checked ? 'Safe Browsing включён.' : 'Safe Browsing выключен.');
    });
    document.getElementById('agentPageToggle')?.addEventListener('change', async (e) => {
      const toggle = e.target;
      const wanted = toggle.checked;
      toggle.disabled = true;
      try {
        const response = await window.schai.setAgentPageControl(wanted);
        if (!response?.ok) throw new Error(response?.error || 'Разрешение не сохранено.');
        toggle.checked = response.agentPageControl === true;
      } catch (error) {
        toggle.checked = !wanted;
        appendMsg('status', error.message);
      } finally {
        toggle.disabled = false;
      }
    });
    const defaultBrowserStatusEl = document.getElementById('defaultBrowserStatus');
    const describeDefaultBrowser = (st) => {
      if (!st) return 'Не удалось проверить статус.';
      if (st.isDefault) {
        return window.schaiPlatform?.isMac
          ? 'Система считает Schai обработчиком http/https. Если его нет в списке Системных настроек — это ограничение Apple: нужен Developer ID (платная программа), обычный Apple ID не помогает. Ссылки можно открывать через «Открыть в программе» → Schai.'
          : 'Schai заявлен как обработчик http/https. Если Windows не переключила браузер — подтвердите в Параметры → Приложения → Приложения по умолчанию.';
      }
      return window.schaiPlatform?.isMac
        ? 'Сейчас Schai не системный браузер. На Sonoma/Sequoia в списке часто нет ad-hoc приложений: Apple требует Developer ID, не обычный Apple ID. Можно открывать ссылки через «Открыть в программе» → Schai.'
        : 'Сейчас Schai не системный браузер. Нажмите кнопку — Windows может попросить подтверждение.';
    };
    const refreshDefaultBrowserStatus = async () => {
      if (!defaultBrowserStatusEl || !window.schai.defaultBrowserStatus) return;
      try {
        const st = await window.schai.defaultBrowserStatus();
        defaultBrowserStatusEl.textContent = describeDefaultBrowser(st);
      } catch (_) {
        defaultBrowserStatusEl.textContent = 'Не удалось проверить статус.';
      }
    };
    document.getElementById('defaultBrowserBtn')?.addEventListener('click', async () => {
      if (!window.schai.setDefaultBrowser) return;
      try {
        const st = await window.schai.setDefaultBrowser();
        const extra = window.schaiPlatform?.isMac
          ? ' Если Schai не появился в списке — это не из‑за отсутствия Apple ID. Чтобы попасть в Системные настройки → Рабочий стол и Dock → Браузер по умолчанию, Apple требует Developer ID (платная программа разработчика).'
          : '';
        const line = st.isDefault
          ? `Заявка принята системой.${extra}`
          : `Заявка отправлена, система пока не назначила Schai.${extra}`;
        if (defaultBrowserStatusEl) defaultBrowserStatusEl.textContent = line;
        appendMsg('status', line);
      } catch (err) {
        const msg = err?.message || 'Не удалось заявить браузер по умолчанию.';
        if (defaultBrowserStatusEl) defaultBrowserStatusEl.textContent = msg;
        appendMsg('status', msg);
      }
    });
    void refreshDefaultBrowserStatus();
    const renderNotifySites = async () => {
      const data = (await window.schai.notificationsList?.()) || { sites: [], defaultAllow: true };
      const toggle = document.getElementById('notifyDefaultAllow');
      if (toggle) toggle.checked = data.defaultAllow !== false;
      const box = document.getElementById('notifySitesList');
      if (!box) return;
      const sites = Array.isArray(data.sites) ? data.sites : [];
      if (!sites.length) {
        box.innerHTML = '<p class="settings-block-desc">Пока нет сайтов с явным разрешением.</p>';
        return;
      }
      box.innerHTML = sites
        .map((s) => {
          const granted = s.permission !== 'denied';
          return `<div class="notify-site-row" data-origin="${escapeHtml(s.origin)}">
            <div class="bm-edit-main">
              <strong>${escapeHtml(s.label || s.origin)}</strong>
              <small>${escapeHtml(s.origin)} · ${granted ? 'разрешено' : 'запрещено'}${
                s.auto ? ' · auto' : ''
              }</small>
            </div>
            <button type="button" data-act="toggle">${granted ? 'Запретить' : 'Разрешить'}</button>
            <button type="button" class="bm-edit-del" data-act="remove" title="Удалить">×</button>
          </div>`;
        })
        .join('');
      box.querySelectorAll('.notify-site-row').forEach((row) => {
        const origin = row.getAttribute('data-origin');
        row.querySelector('[data-act="toggle"]')?.addEventListener('click', async () => {
          const cur = sites.find((x) => x.origin === origin);
          const next = cur?.permission === 'denied' ? 'granted' : 'denied';
          await window.schai.notificationsSet?.(origin, next);
          await renderNotifySites();
        });
        row.querySelector('[data-act="remove"]')?.addEventListener('click', async () => {
          await window.schai.notificationsRemove?.(origin);
          await renderNotifySites();
        });
      });
    };
    document.getElementById('notifyDefaultAllow')?.addEventListener('change', async (e) => {
      await window.schai.notificationsSetDefault?.(!!e.target.checked);
      appendMsg(
        'status',
        e.target.checked
          ? 'Новым сайтам уведомления разрешены по умолчанию.'
          : 'Новые сайты будут спрашивать разрешение на уведомления.'
      );
      await renderNotifySites();
    });
    document.getElementById('notifyTestBtn')?.addEventListener('click', async () => {
      const res = await window.schai.notificationsTest?.();
      appendMsg(
        'status',
        res?.ok ? 'Тестовое уведомление отправлено. Клик по нему открывает Schai.' : res?.error || 'Не удалось показать тост.'
      );
    });
    void renderNotifySites();
    document.getElementById('masterPwdBtn').addEventListener('click', async () => {
      const password = document.getElementById('masterPwdInput').value;
      const res = vault.hasMaster
        ? await window.schai.vaultChangeMaster({
            currentPassword: document.getElementById('masterCurrentPwdInput').value,
            newPassword: password,
          })
        : await window.schai.vaultSetMaster({ password });
      if (!res.ok) {
        appendMsg('status', res.error || 'Не удалось задать мастер-пароль');
        return;
      }
      const current = document.getElementById('masterCurrentPwdInput');
      if (current) current.value = '';
      document.getElementById('masterPwdInput').value = '';
      appendMsg('status', vault.hasMaster ? 'Мастер-пароль изменён.' : 'Мастер-пароль установлен. Хранилище защищено AES-256-GCM.');
      openPanel('settings');
    });
    document.getElementById('vaultLockNowBtn')?.addEventListener('click', async () => {
      await window.schai.vaultLock();
      appendMsg('status', 'Хранилище паролей заблокировано.');
      openPanel('settings');
    });
    document.getElementById('vaultRemoveMasterBtn')?.addEventListener('click', async () => {
      const password = await askTextPrompt({
        title: 'Мастер-пароль',
        message: 'Текущий мастер-пароль для снятия защиты',
        password: true,
      });
      if (password == null) return;
      const res = await window.schai.vaultRemoveMaster(password);
      if (!res.ok) {
        appendMsg('status', res.error || 'Не удалось снять мастер-пароль');
        return;
      }
      appendMsg('status', 'Мастер-пароль снят. Остаётся шифрование ОС.');
      openPanel('settings');
    });
    document.getElementById('searchEngineList').addEventListener('change', async (e) => {
      const input = e.target;
      if (!input || input.name !== 'searchEngine') return;
      await window.schai.saveConfig({ searchEngine: input.value });
      appendMsg('status', `Поиск в адресной строке: ${input.value}`);
      updateUrlPlaceholder(await window.schai.getState());
    });
    document.getElementById('tabsLayoutList')?.addEventListener('change', async (e) => {
      const input = e.target;
      if (!input || input.name !== 'tabsLayout') return;
      await window.schai.saveConfig({ tabsLayout: input.value === 'full' ? 'full' : 'compact' });
      appendMsg('status', input.value === 'full' ? 'Вкладки: полные + прокрутка' : 'Вкладки: гармошка');
    });
    document.getElementById('bookmarksBarToggle').addEventListener('change', async (e) => {
      await window.schai.setBookmarksBar(e.target.checked);
      const st = await window.schai.getState();
      renderBookmarksBar(st);
    });

    const importStatus = (text) => {
      const el = document.getElementById('importStatusLine');
      if (el) el.textContent = text;
    };
    const fillImportProfiles = async () => {
      const sel = document.getElementById('importProfileSelect');
      if (!sel || !window.schai.importDetect) return;
      sel.innerHTML = '<option value="">Ищу браузеры…</option>';
      try {
        const sources = await window.schai.importDetect();
        const opts = [];
        for (const src of sources || []) {
          for (const p of src.profiles || []) {
            const bits = [];
            if (p.hasBookmarks) bits.push('закладки');
            if (p.hasHistory) bits.push('история');
            if (p.hasLogins) bits.push('пароли');
            opts.push({
              id: p.id,
              label: `${src.name} — ${p.profileName}${bits.length ? ` (${bits.join(', ')})` : ''}`,
            });
          }
        }
        if (!opts.length) {
          sel.innerHTML = '<option value="">Браузеры не найдены</option>';
          importStatus('Chrome / Edge / Яндекс не найдены в профиле Windows.');
          return;
        }
        sel.innerHTML = opts
          .map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.label)}</option>`)
          .join('');
        importStatus('Готово к импорту. Лучше закрыть исходный браузер.');
      } catch (err) {
        sel.innerHTML = '<option value="">Ошибка поиска</option>';
        importStatus(err?.message || 'Не удалось найти браузеры');
      }
    };
    document.getElementById('importRefreshBtn')?.addEventListener('click', () => fillImportProfiles());
    document.getElementById('importRunBtn')?.addEventListener('click', async () => {
      const profileId = document.getElementById('importProfileSelect')?.value;
      if (!profileId) {
        importStatus('Выберите профиль браузера.');
        return;
      }
      const bookmarks = !!document.getElementById('importBookmarksToggle')?.checked;
      const history = !!document.getElementById('importHistoryToggle')?.checked;
      const passwords = !!document.getElementById('importPasswordsToggle')?.checked;
      if (!bookmarks && !history && !passwords) {
        importStatus('Отметьте хотя бы один тип данных.');
        return;
      }
      importStatus('Импортирую…');
      try {
        const res = await window.schai.importFromBrowser({
          profileId,
          bookmarks,
          history,
          passwords,
        });
        if (!res?.ok) {
          importStatus(res?.error || 'Импорт не удался');
          return;
        }
        const parts = [];
        if (res.bookmarks) parts.push(`закладки +${res.bookmarks.added}`);
        if (res.history) parts.push(`история +${res.history.added}`);
        if (res.passwords) {
          parts.push(`пароли +${res.passwords.added}`);
          if (res.passwords.skippedV20) parts.push(`v20 пропущено ${res.passwords.skippedV20}`);
        }
        const warn = (res.warnings || []).join(' · ');
        importStatus(
          `Готово: ${parts.join(', ') || 'без изменений'}${warn ? `. ${warn}` : ''}`
        );
        appendMsg('status', `Импорт из ${res.browserName}: ${parts.join(', ') || 'готово'}`);
        await renderSettingsBookmarks();
        const st = await window.schai.getState();
        renderBookmarksBar(st);
      } catch (err) {
        importStatus(err?.message || 'Ошибка импорта');
      }
    });
    document.getElementById('importCsvBtn')?.addEventListener('click', async () => {
      importStatus('Выберите CSV…');
      try {
        const res = await window.schai.importPasswordsCsv();
        if (res?.cancelled) {
          importStatus('Импорт CSV отменён.');
          return;
        }
        if (!res?.ok) {
          importStatus(res?.error || 'Не удалось импортировать CSV');
          return;
        }
        importStatus(
          `CSV: паролей в файле ${res.count || 0}, добавлено +${res.passwords?.added || 0}, обновлено ${res.passwords?.updated || 0}`
        );
        appendMsg('status', 'Пароли из CSV импортированы.');
      } catch (err) {
        importStatus(err?.message || 'Ошибка CSV');
      }
    });
    fillImportProfiles();

    document.getElementById('checkUpdateBtn').addEventListener('click', async () => {
      const st = await window.schai.checkUpdates({ force: true });
      document.getElementById('updateStatusLine').textContent = st.message || '—';
      applyUpdateBanner(st, { openDialog: true });
      appendMsg('status', st.message || 'Проверка обновлений…');
    });
    document.getElementById('installUpdateBtn')?.addEventListener('click', async () => {
      const st = await window.schai.installUpdate();
      document.getElementById('updateStatusLine').textContent = st.message || '—';
      applyUpdateBanner(st, { openDialog: true });
      appendMsg('status', st.message || 'Устанавливаю обновление…');
    });
    document.getElementById('clearDataBtn').addEventListener('click', async () => {
      await window.schai.clearBrowsingData();
      appendMsg('status', 'Cookies и данные очищены.');
    });
    document.getElementById('bmAddBtn').addEventListener('click', async () => {
      const title = document.getElementById('bmTitleInput').value.trim();
      const url = document.getElementById('bmUrlInput').value.trim();
      if (!url) {
        appendMsg('status', 'Укажите ссылку закладки.');
        return;
      }
      let href = url;
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) href = 'https://' + href;
      await window.schai.bookmarksAdd({ title: title || href, url: href });
      document.getElementById('bmTitleInput').value = '';
      document.getElementById('bmUrlInput').value = '';
      await renderSettingsBookmarks();
    });
    await renderSettingsBookmarks();
  }
}

function updateUrlPlaceholder(state) {
  if (!urlInput) return;
  if (state.activeUrl === 'schai://newtab') {
    urlInput.placeholder = 'Спросите Schai GPT или введите адрес';
    return;
  }
  if (state.activeUrl === 'schai://agent') {
    urlInput.placeholder = 'Введите адрес — сайт откроется в новой вкладке';
    return;
  }
  const engine = state.searchEngine || 'yandex';
  if (engine === 'schai') {
    urlInput.placeholder = 'Адрес, поиск или вопрос агенту';
  } else {
    const names = {
      google: 'Google',
      yandex: 'Яндекс',
    };
    urlInput.placeholder = `Адрес или поиск (${names[engine] || engine})`;
  }
}

const URL_SUGGEST_LIMIT = 10;
const URL_SUGGEST_KIND_RANK = { typed: -1, bookmark: 0, query: 1, history: 2 };
let urlSuggestLiveSeq = 0;
let langHintDismissedFor = '';
let pendingDangerousDownloadId = '';

function isIncognitoSuggest() {
  return !!(latestState && latestState.isIncognito);
}

function suggestHost(pageUrl) {
  try {
    return new URL(pageUrl).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function scoreUrlSuggest(query, item) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return 0;
  const title = String(item.title || '').toLowerCase();
  const url = String(item.url || '').toLowerCase();
  const host = suggestHost(item.url);
  if (url.startsWith(q) || url.startsWith(`https://${q}`) || url.startsWith(`http://${q}`)) return 100;
  if (title.startsWith(q)) return 95;
  if (host.startsWith(q)) return 90;
  if (host.includes(q)) return 70;
  if (title.includes(q) || url.includes(q)) return 40;
  return 0;
}

function scoreQuerySuggest(typed, query) {
  const q = String(typed || '').trim().toLowerCase();
  const t = String(query || '').trim().toLowerCase();
  if (!q || !t) return 0;
  if (t === q) return 98;
  if (t.startsWith(q)) return 92;
  if (t.includes(q)) return 55;
  return 0;
}

function matchUrlSuggest(query) {
  const q = String(query || '').trim();
  if (!q || isIncognitoSuggest()) return [];
  const seen = new Set();
  const ranked = [];
  const addSite = (item, kind) => {
    const url = String(item?.url || '').trim();
    if (!url || seen.has(url) || url.startsWith('schai://')) return;
    const score = scoreUrlSuggest(q, item);
    if (!score) return;
    seen.add(url);
    ranked.push({
      title: String(item.title || url),
      url,
      kind,
      score,
    });
  };
  const addQuery = (text) => {
    const queryText = String(text || '').trim();
    if (!queryText) return;
    const key = `q:${queryText.toLowerCase()}`;
    if (seen.has(key)) return;
    const score = scoreQuerySuggest(q, queryText);
    if (!score) return;
    seen.add(key);
    ranked.push({
      title: queryText,
      query: queryText,
      kind: 'query',
      score,
    });
  };
  for (const b of urlSuggestCache.bookmarks) addSite(b, 'bookmark');
  for (const h of urlSuggestCache.history) {
    const extracted =
      typeof extractSearchQueryFromUrl === 'function' ? extractSearchQueryFromUrl(h.url) : '';
    if (extracted) addQuery(extracted);
    else addSite(h, 'history');
  }
  ranked.sort(
    (a, b) =>
      b.score - a.score || (URL_SUGGEST_KIND_RANK[a.kind] || 9) - (URL_SUGGEST_KIND_RANK[b.kind] || 9)
  );
  return ranked.slice(0, URL_SUGGEST_LIMIT);
}

function mergeLiveSuggest(local, live, typed) {
  const engine = live?.engine === 'google' ? 'google' : 'yandex';
  const seen = new Set(
    local.map((item) =>
      item.kind === 'query' ? `q:${String(item.query || '').toLowerCase()}` : item.url
    )
  );
  const extra = [];
  for (const text of live?.queries || []) {
    const queryText = String(text || '').trim();
    if (!queryText) continue;
    const key = `q:${queryText.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    extra.push({
      title: queryText,
      query: queryText,
      kind: 'query',
      source: engine,
      score: queryText.toLowerCase().startsWith(String(typed || '').toLowerCase()) ? 88 : 72,
    });
  }
  return [...local, ...extra].slice(0, URL_SUGGEST_LIMIT);
}

function suggestNavigateTarget(item) {
  if (!item) return '';
  if (item.kind === 'query' || item.kind === 'typed') return String(item.query || '').trim();
  return String(item.url || '').trim();
}

/** Current address-bar text is always the first row — unique queries are submittable. */
function withTypedSuggestFirst(items, typed) {
  const q = String(typed || '').trim();
  if (!q) return items;
  const rest = items.filter((item) => {
    const target = suggestNavigateTarget(item);
    return target.toLowerCase() !== q.toLowerCase();
  });
  return [
    { title: q, query: q, kind: 'typed', score: 999 },
    ...rest,
  ].slice(0, URL_SUGGEST_LIMIT);
}

async function loadUrlSuggestSources(force = false) {
  if (isIncognitoSuggest()) {
    urlSuggestCache.bookmarks = [];
    urlSuggestCache.history = [];
    urlSuggestCache.at = 0;
    return urlSuggestCache;
  }
  const now = Date.now();
  if (!force && now - urlSuggestCache.at < 1200) return urlSuggestCache;
  const [bookmarks, history] = await Promise.all([
    window.schai.bookmarksList().catch(() => []),
    window.schai.historyList().catch(() => []),
  ]);
  urlSuggestCache.bookmarks = Array.isArray(bookmarks) ? bookmarks : [];
  urlSuggestCache.history = Array.isArray(history) ? history : [];
  urlSuggestCache.at = now;
  return urlSuggestCache;
}

function invalidateUrlSuggestCache() {
  urlSuggestCache.at = 0;
}

function hideUrlSuggest() {
  urlSuggestLiveSeq += 1;
  const box = document.getElementById('urlSuggest');
  const wasOpen = urlSuggestItems.length > 0;
  if (box) {
    box.classList.add('hidden');
    box.innerHTML = '';
  }
  urlSuggestItems = [];
  urlSuggestIndex = -1;
  urlInput?.setAttribute('aria-expanded', 'false');
  shellEl?.classList.remove('suggest-open');
  void window.schai.hideSuggestOverlay?.();
  if (wasOpen) syncOverlay();
}

function highlightUrlSuggest(next, { fill = true } = {}) {
  if (!urlSuggestItems.length) return;
  const max = urlSuggestItems.length - 1;
  urlSuggestIndex = Math.max(-1, Math.min(max, next));
  if (fill && urlInput) {
    const item = urlSuggestItems[urlSuggestIndex];
    const nextValue = item ? suggestNavigateTarget(item) : urlSuggestTyped;
    if (nextValue) {
      urlInput.value = nextValue;
      const end = urlInput.value.length;
      urlInput.setSelectionRange(end, end);
    }
  }
  void window.schai.highlightSuggestOverlay?.(urlSuggestIndex);
}

function pickedSuggestTarget() {
  if (!urlSuggestItems.length) return '';
  const item =
    urlSuggestIndex >= 0 && urlSuggestItems[urlSuggestIndex]
      ? urlSuggestItems[urlSuggestIndex]
      : urlSuggestItems[0];
  return suggestNavigateTarget(item);
}

function renderUrlSuggest(items) {
  const box = document.getElementById('urlSuggest');
  if (!items.length) {
    hideUrlSuggest();
    return;
  }
  urlSuggestItems = items;
  if (urlSuggestIndex >= items.length) urlSuggestIndex = items.length - 1;
  // HTML list cannot paint over WebContentsView. Keep the node for a11y only.
  if (box) {
    box.classList.add('hidden');
    box.innerHTML = '';
  }
  urlInput?.setAttribute('aria-expanded', 'true');
  shellEl?.classList.add('suggest-open');
  syncNativeSuggestOverlay();
}

async function refreshUrlSuggest() {
  if (isIncognitoSuggest()) {
    hideUrlSuggest();
    return;
  }
  const q = String(urlInput?.value || '').trim();
  if (!q) {
    hideUrlSuggest();
    return;
  }
  await loadUrlSuggestSources();
  urlSuggestTyped = q;
  urlSuggestIndex = 0;
  const local = withTypedSuggestFirst(matchUrlSuggest(q), q);
  renderUrlSuggest(local);
  const seq = ++urlSuggestLiveSeq;
  if (!window.schai.searchSuggest || /^[a-z][a-z0-9+.-]*:\/\//i.test(q)) return;
  const live = await window.schai.searchSuggest(q).catch(() => null);
  if (seq !== urlSuggestLiveSeq) return;
  if (String(urlInput?.value || '').trim() !== q) return;
  if (!live || live.aborted || !Array.isArray(live.queries) || !live.queries.length) return;
  renderUrlSuggest(withTypedSuggestFirst(mergeLiveSuggest(matchUrlSuggest(q), live, q), q));
}

function scheduleUrlSuggestRefresh() {
  clearTimeout(urlSuggestRefreshTimer);
  urlSuggestRefreshTimer = setTimeout(() => {
    void refreshUrlSuggest();
  }, 160);
}

function navigateFromAddressBar(raw) {
  hideUrlSuggest();
  window.schai.navigate(raw);
  urlInput?.blur();
}

function bindUrlInputSelectAll() {
  if (!urlInput) return;
  let selectAllOnMouseUp = false;
  urlInput.addEventListener('mousedown', () => {
    selectAllOnMouseUp = document.activeElement !== urlInput;
  });
  urlInput.addEventListener('mouseup', (event) => {
    if (!selectAllOnMouseUp) return;
    selectAllOnMouseUp = false;
    event.preventDefault();
    urlInput.select();
  });
  urlInput.addEventListener('focus', () => {
    if (selectAllOnMouseUp) return;
    requestAnimationFrame(() => {
      if (document.activeElement === urlInput) urlInput.select();
    });
  });
}

async function renderSettingsBookmarks() {
  const box = document.getElementById('settingsBookmarksList');
  if (!box) return;
  box.innerHTML = '';
  const items = await window.schai.bookmarksList();
  if (!items.length) {
    box.innerHTML = '<p class="empty">Пока нет закладок — добавьте ниже.</p>';
    return;
  }
  for (const b of items) {
    const row = document.createElement('div');
    row.className = 'bm-edit-row';
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'bm-edit-main';
    main.innerHTML = `<strong>${escapeHtml(b.title || '')}</strong><small>${escapeHtml(b.url || '')}</small>`;
    main.addEventListener('click', () => openBookmarkUrl(b.url));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'bm-edit-del';
    del.title = 'Удалить';
    del.textContent = '×';
    del.addEventListener('click', async () => {
      await window.schai.bookmarksRemove(b.id);
      await renderSettingsBookmarks();
      const st = await window.schai.getState();
      renderBookmarksBar(st);
    });
    row.appendChild(main);
    row.appendChild(del);
    box.appendChild(row);
  }
}

function showPasswordSaveOffer(offer) {
  if (!passwordSaveBar) return;
  if (!offer) {
    activePasswordOfferId = null;
    activePasswordOfferMode = 'save';
    passwordSaveBar.classList.add('hidden');
    syncChromeHeight();
    return;
  }
  showPasswordAutofillOffer(null);
  activePasswordOfferId = offer.id;
  activePasswordOfferMode = offer.mode === 'update' ? 'update' : 'save';
  const isUpdate = activePasswordOfferMode === 'update';
  const reason = offer.reason || (isUpdate ? 'password' : '');
  if (isUpdate) {
    passwordSaveTitle.textContent =
      reason === 'username-password'
        ? 'Логин и пароль изменены. Обновить в Schai?'
        : reason === 'username'
          ? 'Логин изменён. Обновить в Schai?'
          : 'Пароль изменён. Обновить в Schai?';
  } else {
    passwordSaveTitle.textContent = 'Сохранить пароль?';
  }
  passwordSaveMeta.textContent = `${offer.username || 'аккаунт'} · ${offer.origin}`;
  const saveBtn = document.getElementById('pwSaveBtn');
  if (saveBtn) saveBtn.textContent = isUpdate ? 'Обновить' : 'Сохранить';
  const neverBtn = document.getElementById('pwNeverBtn');
  if (neverBtn) neverBtn.classList.toggle('hidden', isUpdate);
  passwordSaveBar.classList.remove('hidden');
  document.getElementById('langBar')?.classList.add('hidden');
  syncChromeHeight();
}

function showPasswordAutofillOffer(offer) {
  if (!passwordAutofillBar) return;
  const list = document.getElementById('passwordAutofillAccounts');
  const fillBtn = document.getElementById('pwAutofillBtn');
  if (!offer) {
    activeAutofillOfferId = null;
    passwordAutofillBar.classList.add('hidden');
    if (list) {
      list.innerHTML = '';
      list.hidden = true;
    }
    fillBtn?.classList.remove('hidden');
    syncChromeHeight();
    return;
  }
  if (activeAutofillOfferId === offer.id) return;
  showPasswordSaveOffer(null);
  activeAutofillOfferId = offer.id;
  const accounts =
    Array.isArray(offer.accounts) && offer.accounts.length
      ? offer.accounts
      : [{ id: offer.id, username: offer.username, origin: offer.origin }];
  if (passwordAutofillMeta) {
    passwordAutofillMeta.textContent =
      accounts.length === 1
        ? `${accounts[0].username || 'аккаунт'} · ${offer.origin}`
        : `${accounts.length} сохранённых входа · ${offer.origin}`;
  }
  if (list) {
    list.replaceChildren(...accounts.map((account) => {
      const option = new Option(account.username || 'аккаунт', account.id);
      option.title = option.textContent;
      return option;
    }));
    list.hidden = accounts.length <= 1;
  }
  passwordAutofillBar.classList.remove('hidden');
  document.getElementById('langBar')?.classList.add('hidden');
  syncChromeHeight();
}

async function decideAutofillOffer(action, accountId) {
  const id = activeAutofillOfferId;
  showPasswordAutofillOffer(null);
  if (!id) return;
  const res = await window.schai.passwordAutofillDecision({ id, action, accountId });
  if (res?.filled) {
    appendMsg('status', 'Пароль подставлен в форму.');
  }
}

async function decidePasswordOffer(action) {
  const id = activePasswordOfferId;
  showPasswordSaveOffer(null);
  if (!id) return;
  const res = await window.schai.passwordSaveDecision({ id, action });
  if (res?.locked) {
    showVaultLockBar(true);
    appendMsg('status', 'Сначала разблокируйте хранилище паролей.');
    return;
  }
  if (res?.saved) {
    appendMsg(
      'status',
      res.mode === 'update'
        ? 'Запись в Schai обновлена. При следующем визите подставится новая.'
        : 'Пароль сохранён. При следующем визите Schai предложит его подставить.'
    );
    if (currentPanel === 'passwords') openPanel('passwords');
  } else if (res?.never) {
    appendMsg('status', 'Для этого сайта пароли больше не предлагаются.');
  }
}

function showVaultLockBar(show) {
  if (!vaultLockBar) return;
  vaultLockBar.classList.toggle('hidden', !show);
  syncChromeHeight();
  if (show) document.getElementById('vaultUnlockInput')?.focus();
}

async function unlockVaultFromBar() {
  const input = document.getElementById('vaultUnlockInput');
  const pwd = input?.value || '';
  const res = await window.schai.vaultUnlock(pwd);
  if (!res.ok) {
    appendMsg('status', res.error || 'Неверный мастер-пароль');
    return;
  }
  if (input) input.value = '';
  showVaultLockBar(false);
  appendMsg('status', 'Хранилище разблокировано — если есть сохранённый пароль, появится предложение подставить.');
  if (currentPanel === 'passwords') openPanel('passwords');
}

function hideMaskSuggestion() {
  activeMaskSuggestion = null;
  maskSuggestion?.classList.add('hidden');
}

function showMaskSuggestion(info) {
  if (!info?.url || !maskSuggestion) return;
  activeMaskSuggestion = info;
  const title = document.getElementById('maskSuggestionTitle');
  const text = document.getElementById('maskSuggestionText');
  if (title) {
    title.textContent =
      info.reason === 'login' ? 'Не удалось войти?' : 'Сайт ограничивает доступ?';
  }
  if (text) {
    text.textContent =
      info.reason === 'login'
        ? 'Сайт вернул форму входа повторно. Попробуйте открыть его в Маске с эмуляцией Google Chrome.'
        : 'Обычный браузер, похоже, заблокирован. Попробуйте открыть сайт в Маске с эмуляцией Google Chrome.';
  }
  if (maskSuggestionHost) maskSuggestionHost.textContent = info.host || info.url;
  maskSuggestion.classList.remove('hidden');
  document.getElementById('maskSuggestionOpen')?.focus();
}

function bindFindAndBookmarksUi() {
  const findInput = document.getElementById('findInput');
  findInput?.addEventListener('input', () => {
    runFindInPage({ forward: true, findNext: false });
  });
  findInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runFindInPage({ forward: !event.shiftKey, findNext: true });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeFindBar();
    }
  });
  document.getElementById('findNextBtn')?.addEventListener('click', () =>
    runFindInPage({ forward: true, findNext: true })
  );
  document.getElementById('findPrevBtn')?.addEventListener('click', () =>
    runFindInPage({ forward: false, findNext: true })
  );
  document.getElementById('findCloseBtn')?.addEventListener('click', () => closeFindBar());
  window.schai.onFindShortcut?.(handleFindShortcut);
  window.schai.onFindFocusInput?.(() => {
    if (findBarOpen) focusFindInput();
  });
  window.schai.onFindType?.((payload) => {
    const { input } = findBarEls();
    if (!input || !findBarOpen) return;
    const ch = String(payload?.key || '');
    if (!ch) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = `${input.value.slice(0, start)}${ch}${input.value.slice(end)}`;
    const caret = start + ch.length;
    input.setSelectionRange(caret, caret);
    runFindInPage({ forward: true, findNext: false });
    focusFindInput();
  });
  window.schai.onFoundInPage?.((result) => {
    const { count } = findBarEls();
    if (!count || !result) return;
    if (result.finalUpdate === false) return;
    if (!result.matches) {
      count.textContent = 'Не найдено';
      return;
    }
    count.textContent = result.deep
      ? `${result.activeMatchOrdinal || 0} из ${result.matches} · глубокий`
      : `${result.activeMatchOrdinal || 0} из ${result.matches}`;
  });

  for (const id of ['bookmarksAllBtn', 'bookmarksSearchBtn']) {
    const button = document.getElementById(id);
    if (!button) continue;
    button.addEventListener('click', (event) => {
      void openBookmarksModal(event.currentTarget);
    });
    button.disabled = false;
  }
  document.getElementById('bookmarksModalClose')?.addEventListener('click', () => closeBookmarksModal());
  document.getElementById('bookmarksModal')?.addEventListener('click', (event) => {
    if (event.target?.id === 'bookmarksModal') closeBookmarksModal();
  });
  document.getElementById('bookmarksModal')?.addEventListener('keydown', handleBookmarkSearchKey);
  document.getElementById('bookmarksModalSearch')?.addEventListener('input', (event) => {
    renderBookmarksModalList(event.target.value);
  });
  window.schai.onOpenBookmarksModal?.(() => {
    void openBookmarksModal();
  });
  window.schai.onBookmarksUpdated?.((items) => {
    if (!isBookmarksModalOpen() || !Array.isArray(items)) return;
    bookmarksModalRequest = null;
    bookmarksModalItems = items;
    renderBookmarksModalList(document.getElementById('bookmarksModalSearch')?.value || '');
  });
}

function bind() {
  bindFindAndBookmarksUi();
  window.addEventListener('error', (e) => {
    appendMsg('tool', `JS: ${e.message || e.error || 'ошибка'}`, 'fail');
  });
  window.addEventListener('unhandledrejection', (e) => {
    appendMsg('tool', `JS: ${e.reason?.message || e.reason || 'promise'}`, 'fail');
  });

  // LMB = обычная новая вкладка (агент свёрнут); ПКМ = Инкогнито / Маска.
  document.getElementById('newTabBtn')?.addEventListener('click', () => {
    void window.schai.newAgentTab();
  });
  document.getElementById('newTabBtn')?.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void window.schai.newTabContextMenu?.();
  });

  window.schai.onTextPrompt?.(async (payload) => {
    const next = await askTextPrompt({
      title: payload?.title || 'Ввод',
      message: payload?.message || '',
      value: payload?.value || '',
    });
    if (next == null) return;
    const title = String(next).trim();
    if (!title) return;
    if (payload?.kind === 'bookmark-rename' && payload?.bookmarkId) {
      void window.schai.bookmarksRename(payload.bookmarkId, title);
    }
    if (payload?.kind === 'tab-rename' && payload?.tabId) {
      void window.schai.renameTab?.(payload.tabId, title);
    }
  });

  if (tabsEl) {
    tabsEl.addEventListener(
      'wheel',
      (e) => {
        if (tabsAreCompact()) return;
        if (!tabsEl.scrollWidth || tabsEl.scrollWidth <= tabsEl.clientWidth + 1) return;
        // Вертикальное колесо → горизонтальный скролл вкладок
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (!delta) return;
        e.preventDefault();
        tabsEl.scrollLeft += delta;
        updateTabsOverflowFade();
      },
      { passive: false }
    );
    tabsEl.addEventListener('scroll', updateTabsOverflowFade, { passive: true });
    if (window.ResizeObserver) {
      const onTabsResize = () => {
        syncAccordionOverflow();
        updateTabsOverflowFade();
      };
      new ResizeObserver(onTabsResize).observe(tabsEl);
      if (tabsShellEl) new ResizeObserver(onTabsResize).observe(tabsShellEl);
      if (tabsClusterEl) new ResizeObserver(onTabsResize).observe(tabsClusterEl);
    }
  }

  const devtoolsResizer = document.getElementById('devtoolsResizer');
  devtoolsResizer?.addEventListener('pointerdown', (e) => {
    if (!latestState?.devtoolsOpen) return;
    e.preventDefault();
    devtoolsResizer.setPointerCapture(e.pointerId);
    const onMove = (moveEvent) => {
      // Height = distance from pointer to window bottom (DevTools docks to bottom).
      const next = Math.max(180, window.innerHeight - moveEvent.clientY);
      devtoolsResizer.style.top = `${Math.max(0, moveEvent.clientY)}px`;
      void window.schai.setDevtoolsHeight(next);
    };
    const onUp = () => {
      devtoolsResizer.removeEventListener('pointermove', onMove);
      devtoolsResizer.removeEventListener('pointerup', onUp);
      devtoolsResizer.removeEventListener('pointercancel', onUp);
      if (latestState) renderDevToolsResizer(latestState);
    };
    devtoolsResizer.addEventListener('pointermove', onMove);
    devtoolsResizer.addEventListener('pointerup', onUp);
    devtoolsResizer.addEventListener('pointercancel', onUp);
  });

  document.getElementById('backBtn').addEventListener('click', () => window.schai.goBack());
  document.getElementById('forwardBtn').addEventListener('click', () => window.schai.goForward());
  document.getElementById('reloadBtn').addEventListener('click', () => window.schai.reload());
  document.getElementById('schaiChat').addEventListener('click', () => window.schai.openSystemAgent());
  document.getElementById('agentToggle').addEventListener('click', () => window.schai.toggleAgent());

  document.getElementById('zoomInBtn')?.addEventListener('click', async () => {
    const r = await window.schai.zoom('in');
    const zoomLabel = document.getElementById('zoomLabel');
    if (zoomLabel && r?.percent) zoomLabel.textContent = `${r.percent}%`;
  });
  document.getElementById('zoomOutBtn')?.addEventListener('click', async () => {
    const r = await window.schai.zoom('out');
    const zoomLabel = document.getElementById('zoomLabel');
    if (zoomLabel && r?.percent) zoomLabel.textContent = `${r.percent}%`;
  });
  document.getElementById('zoomLabel')?.addEventListener('click', async () => {
    const r = await window.schai.zoom('reset');
    const zoomLabel = document.getElementById('zoomLabel');
    if (zoomLabel && r?.percent) zoomLabel.textContent = `${r.percent}%`;
  });

  document.getElementById('winMinBtn')?.addEventListener('click', () => window.schai.windowAction('min'));
  document.getElementById('winMaxBtn')?.addEventListener('click', () => window.schai.windowAction('max'));
  document.getElementById('winCloseBtn')?.addEventListener('click', () => window.schai.windowAction('close'));

  document.getElementById('urlForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const typed = String(urlInput?.value || '').trim();
    const picked = pickedSuggestTarget();
    navigateFromAddressBar(typed || picked);
  });

  bindUrlInputSelectAll();
  urlInput?.addEventListener('input', () => {
    scheduleUrlSuggestRefresh();
  });
  urlInput?.addEventListener('keydown', (event) => {
    const open = urlSuggestItems.length > 0;
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        hideUrlSuggest();
      }
      return;
    }
    if (!open) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      highlightUrlSuggest(urlSuggestIndex < 0 ? 0 : urlSuggestIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      highlightUrlSuggest(urlSuggestIndex < 0 ? urlSuggestItems.length - 1 : urlSuggestIndex - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const typed = String(urlInput?.value || '').trim();
      navigateFromAddressBar(typed || pickedSuggestTarget());
    }
  });
  urlInput?.addEventListener('blur', () => {
    clearTimeout(urlSuggestHideTimer);
    urlSuggestHideTimer = setTimeout(async () => {
      if (Date.now() - urlSuggestPointerAt < 900) return;
      const keep = await window.schai.suggestKeepAlive?.().catch(() => false);
      if (keep) return;
      hideUrlSuggest();
    }, 360);
  });
  urlInput?.addEventListener('focus', () => {
    clearTimeout(urlSuggestHideTimer);
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!isUrlSuggestOpen() || event.button !== 0) return;
      const rect = urlSuggestAnchorRect();
      if (!rect) return;
      const height = estimateSuggestHeight(urlSuggestItems.length);
      if (
        event.clientX < rect.x ||
        event.clientX > rect.x + rect.width ||
        event.clientY < rect.y ||
        event.clientY > rect.y + height
      ) {
        return;
      }
      urlSuggestPointerAt = Date.now();
      clearTimeout(urlSuggestHideTimer);
      const index = Math.max(
        0,
        Math.min(
          urlSuggestItems.length - 1,
          Math.floor((event.clientY - rect.y - 6) / 50)
        )
      );
      const target = suggestNavigateTarget(urlSuggestItems[index]);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      navigateFromAddressBar(target);
    },
    true
  );
  window.schai.onSuggestPointer?.(() => {
    urlSuggestPointerAt = Date.now();
    clearTimeout(urlSuggestHideTimer);
  });
  window.schai.onSuggestPicked?.((target) => {
    urlSuggestPointerAt = Date.now();
    clearTimeout(urlSuggestHideTimer);
    navigateFromAddressBar(String(target || ''));
  });
  window.schai.onSuggestClosed?.(() => {
    clearTimeout(urlSuggestHideTimer);
    hideUrlSuggest();
  });
  const urlForm = document.getElementById('urlForm');
  if (window.ResizeObserver && urlForm) {
    new ResizeObserver(() => {
      if (isUrlSuggestOpen()) syncNativeSuggestOverlay();
    }).observe(urlForm);
  }

  document.getElementById('bookmarkBtn').addEventListener('click', async () => {
    const st = latestState || (await window.schai.getState());
    const url = String(st?.activeUrl || '').trim();
    if (!url || url.startsWith('schai://')) {
      appendMsg('status', 'Эту страницу нельзя добавить в закладки.');
      return;
    }
    const suggested =
      st?.tabs?.find((t) => t.active)?.customTitle ||
      st?.tabs?.find((t) => t.active)?.title ||
      url;
    const title = await askTextPrompt({
      title: 'Сохранить закладку',
      message: 'Название закладки',
      value: String(suggested || '').replace(/^Маска · |^Инкогнито · /, ''),
    });
    if (title == null) return;
    const name = String(title).trim() || suggested || url;
    await window.schai.bookmarksAdd({ title: name, url });
    appendMsg('status', `Закладка «${name}» сохранена.`);
  });
  document.getElementById('messagesBtn')?.addEventListener('click', () => {
    void window.schai.toggleMessages?.();
  });
  document.getElementById('downloadShelfCollapse')?.addEventListener('click', () => window.schai.collapseDownloadShelf(true));
  document.getElementById('downloadBtn')?.addEventListener('click', () => {
    downloadCount = 0;
    document.getElementById('downloadBadge')?.classList.add('hidden');
    openPanel('downloads');
  });
  document.getElementById('langAskBtn')?.addEventListener('click', () => {
    void window.schai.pageAskAgent?.();
  });
  document.getElementById('langTranslateBtn')?.addEventListener('click', () => {
    void window.schai.pageTranslate?.();
  });
  function hidePayBar() {
    document.getElementById('payBar')?.classList.add('hidden');
    syncChromeHeight();
  }

  function showPayBar(info) {
    const bar = document.getElementById('payBar');
    if (!bar) return;
    bar.dataset.host = String(info?.host || '');
    const text = document.getElementById('payBarText');
    if (text) {
      text.textContent = info?.host
        ? `Оплата на ${info.host} не прошла (405). Открыть сайт без блокировки?`
        : 'Оплата не прошла (405). Открыть сайт без блокировки?';
    }
    bar.classList.remove('hidden');
    syncChromeHeight();
  }

  function showCheckoutExceptionDialog(info) {
    hidePayBar();
    const dialog = document.getElementById('checkoutExceptionDialog');
    const lead = document.getElementById('checkoutExceptionLead');
    if (lead) lead.textContent = info?.host || info?.url || '';
    if (dialog) dialog.dataset.host = String(info?.host || '');
    dialog?.classList.remove('hidden');
    syncOverlay();
  }

  function hideCheckoutExceptionDialog() {
    document.getElementById('checkoutExceptionDialog')?.classList.add('hidden');
    syncOverlay();
  }

  let pendingExternalProtocol = null;

  function siteHostLabel(originOrUrl) {
    const raw = String(originOrUrl || '').trim();
    if (!raw) return 'сайт';
    try {
      return new URL(raw.includes('://') ? raw : `https://${raw}`).host || raw;
    } catch {
      return raw;
    }
  }

  function showExternalProtocolDialog(info) {
    pendingExternalProtocol = {
      id: String(info?.id || ''),
      url: String(info?.url || ''),
      origin: String(info?.origin || ''),
      scheme: String(info?.scheme || ''),
      appName: String(info?.appName || 'приложение'),
    };
    const dialog = document.getElementById('externalProtocolDialog');
    const title = document.getElementById('externalProtocolTitle');
    const lead = document.getElementById('externalProtocolLead');
    const remember = document.getElementById('externalProtocolRemember');
    const rememberLabel = document.getElementById('externalProtocolRememberLabel');
    const openBtn = document.getElementById('externalProtocolOpen');
    const siteLabel = info?.siteLabel || info?.origin || '';
    const host = siteHostLabel(siteLabel);
    const appName = pendingExternalProtocol.appName;
    if (title) title.textContent = `Открыть приложение «${appName}»?`;
    if (lead) {
      lead.textContent = siteLabel
        ? `Сайт ${siteLabel} собирается открыть это приложение.`
        : `Сайт ${host} собирается открыть это приложение.`;
    }
    if (remember) remember.checked = false;
    if (rememberLabel) {
      rememberLabel.textContent = `Всегда разрешать сайту ${host} открывать ссылки этого типа в связанном приложении`;
    }
    if (openBtn) openBtn.textContent = `Открыть приложение «${appName}»`;
    dialog?.classList.remove('hidden');
    syncOverlay();
  }

  function hideExternalProtocolDialog() {
    document.getElementById('externalProtocolDialog')?.classList.add('hidden');
    pendingExternalProtocol = null;
    syncOverlay();
  }

  function showOfflineDialog(info) {
    const dialog = document.getElementById('offlineDialog');
    const lead = document.getElementById('offlineDialogLead');
    if (lead) {
      const host = info?.host || info?.url || '';
      lead.textContent = host
        ? `Не удалось открыть ${host}. Проверьте соединение и нажмите «Повторить».`
        : 'Проверьте соединение и нажмите «Повторить».';
    }
    dialog?.classList.remove('hidden');
    syncOverlay();
  }

  function hideOfflineDialog() {
    document.getElementById('offlineDialog')?.classList.add('hidden');
    syncOverlay();
  }

  window.schai.onCheckoutException?.((info) => {
    showCheckoutExceptionDialog(info);
  });
  window.schai.onExternalProtocol?.((info) => {
    showExternalProtocolDialog(info);
  });
  document.getElementById('externalProtocolOpen')?.addEventListener('click', async () => {
    const pending = pendingExternalProtocol;
    const remember = document.getElementById('externalProtocolRemember')?.checked === true;
    hideExternalProtocolDialog();
    if (!pending?.id) return;
    await window.schai.externalProtocolDecision?.({
      id: pending.id,
      allow: true,
      remember,
      url: pending.url,
      origin: pending.origin,
      scheme: pending.scheme,
    });
  });
  document.getElementById('externalProtocolCancel')?.addEventListener('click', async () => {
    const pending = pendingExternalProtocol;
    hideExternalProtocolDialog();
    if (!pending?.id) return;
    await window.schai.externalProtocolDecision?.({
      id: pending.id,
      allow: false,
      url: pending.url,
      origin: pending.origin,
    });
  });
  window.schai.onCheckoutHint?.((info) => {
    if (isDialogOpen('checkoutExceptionDialog')) return;
    showPayBar(info);
  });
  document.getElementById('payBarYes')?.addEventListener('click', () => {
    const host = document.getElementById('payBar')?.dataset.host || '';
    hidePayBar();
    showCheckoutExceptionDialog({ host });
  });
  document.getElementById('payBarClose')?.addEventListener('click', () => {
    hidePayBar();
  });
  document.getElementById('checkoutExceptionYes')?.addEventListener('click', async () => {
    const host = document.getElementById('checkoutExceptionDialog')?.dataset.host || '';
    hideCheckoutExceptionDialog();
    await window.schai.checkoutExceptionDecision?.({ yes: true, host });
  });
  document.getElementById('checkoutExceptionNo')?.addEventListener('click', () => {
    hideCheckoutExceptionDialog();
    void window.schai.checkoutExceptionDecision?.({ yes: false });
  });
  window.schai.onOffline?.((info) => {
    showOfflineDialog(info);
  });
  window.schai.onNavFail?.((info) => {
    if (navigator.onLine === false) showOfflineDialog(info);
  });
  document.getElementById('offlineRetry')?.addEventListener('click', () => {
    hideOfflineDialog();
    void window.schai.reload?.();
  });
  document.getElementById('offlineClose')?.addEventListener('click', () => {
    hideOfflineDialog();
  });
  function dismissTranslateForever() {
    const url = String(latestState?.activeUrl || '');
    langHintDismissedFor = originHostOf(url);
    document.getElementById('langBar')?.classList.add('hidden');
    syncChromeHeight();
    void window.schai.dismissPageTranslate?.({ url, forever: true });
  }
  document.getElementById('langBarClose')?.addEventListener('click', () => {
    dismissTranslateForever();
  });
  document.getElementById('langNeverBtn')?.addEventListener('click', () => {
    dismissTranslateForever();
  });
  document.getElementById('downloadDangerReject')?.addEventListener('click', () => {
    if (pendingDangerousDownloadId) {
      void window.schai.downloadShelfAction?.({ id: pendingDangerousDownloadId, action: 'reject' });
    }
    hideDownloadDanger();
  });
  document.getElementById('downloadDangerKeep')?.addEventListener('click', () => {
    if (pendingDangerousDownloadId) {
      void window.schai.downloadShelfAction?.({ id: pendingDangerousDownloadId, action: 'keep' });
    }
    hideDownloadDanger();
  });
  window.schai.onDownloadsShelf?.(renderDownloadShelf);
  window.schai.onDownloadDanger?.((info) => showDownloadDanger(info));
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    const key = String(event.key || '').toLowerCase();
    const isMac = !!window.schaiPlatform?.isMac;
    const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (primary && event.shiftKey && !event.altKey && key === 'm') {
      event.preventDefault();
      void window.schai.toggleMessages?.();
    }
    if (event.key === 'Escape' && isBookmarksModalOpen()) {
      event.preventDefault();
      closeBookmarksModal();
    }
  });

  const openProfile = () => {
    window.schai.openProfile();
  };
  document.getElementById('profileChipNav')?.addEventListener('click', openProfile);

  const openSchaiSite = () => {
    void window.schai.createTab?.('https://schai.ru/');
  };
  document.querySelectorAll('.agent-mini-logo, [data-open-schai]').forEach((el) => {
    el.style.cursor = 'pointer';
    el.setAttribute('title', el.getAttribute('title') || 'Открыть schai.ru');
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openSchaiSite();
    });
  });

  document.getElementById('menuBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    hideUrlSuggest();
    // Don't let onboarding/mask backdrops sit on top of the menu.
    document.getElementById('importOnboarding')?.classList.add('hidden');
    document.getElementById('maskSuggestion')?.classList.add('hidden');
    closePanel();
    const btn = e.currentTarget;
    const rect = btn?.getBoundingClientRect?.();
    const opts =
      rect && Number.isFinite(rect.left)
        ? {
            x: Math.round(rect.right - 8),
            y: Math.round(rect.bottom + 4),
          }
        : null;
    void window.schai.browserMenu?.(opts);
  });
  window.schai.onOpenBrowserPanel?.((kind) => {
    if (kind) void openPanel(kind);
  });
  window.schai.onMenuClearData?.(async () => {
    await window.schai.clearBrowsingData();
    appendMsg('status', 'Cookies и данные очищены.');
  });
  window.schai.onMenuCheckUpdate?.(async () => {
    const st = await window.schai.checkUpdates({ force: true });
    applyUpdateBanner(st, { openDialog: true });
    appendMsg('status', st.message || 'Проверка обновлений…');
    if (st?.state === 'available' || st?.state === 'ready') {
      /* dialog already open */
    } else {
      void openPanel('settings');
    }
  });
  document.getElementById('browserPanelClose').addEventListener('click', closePanel);

  document.getElementById('sendBtn').addEventListener('click', sendChat);
  document.getElementById('agentPanelRetry').addEventListener('click', () => window.schai.retryAgentPanel());
  window.schai.onRestoreSidebarDraft((text) => {
    if (!chatInput.value) chatInput.value = text;
    focusAgent();
  });
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (chatBusy) return;
      sendChat();
    }
  });

  document.getElementById('modelSelect')?.addEventListener('change', async (e) => {
    const model = e.target.value || 'schai-gpt';
    await window.schai.saveConfig({ model });
    applyUsagePill(lastUsage);
  });

  document.getElementById('pwSaveBtn')?.addEventListener('click', () =>
    decidePasswordOffer(activePasswordOfferMode === 'update' ? 'update' : 'save')
  );
  document.getElementById('pwNeverBtn')?.addEventListener('click', () => decidePasswordOffer('never'));
  document.getElementById('pwDismissBtn')?.addEventListener('click', () => decidePasswordOffer('dismiss'));
  document.getElementById('vaultUnlockBtn')?.addEventListener('click', unlockVaultFromBar);
  document.getElementById('vaultUnlockDismiss')?.addEventListener('click', () => showVaultLockBar(false));
  document.getElementById('vaultUnlockInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') unlockVaultFromBar();
  });

  window.schai.onState(renderTabs);
  window.schai.onTabLoading?.(applyTabLoading);
  window.schai.onFocusAgent(focusAgent);
  window.schai.onPasswordSaveOffer(showPasswordSaveOffer);
  window.schai.onPasswordAutofillOffer?.(showPasswordAutofillOffer);
  document.getElementById('pwAutofillBtn')?.addEventListener('click', () =>
    decideAutofillOffer('fill', document.getElementById('passwordAutofillAccounts')?.value)
  );
  document.getElementById('pwAutofillDismiss')?.addEventListener('click', () =>
    decideAutofillOffer('dismiss')
  );
  window.schai.onVaultLocked(() => showVaultLockBar(true));
  window.schai.onMaskSuggestion?.(showMaskSuggestion);
  document.getElementById('maskSuggestionClose')?.addEventListener('click', hideMaskSuggestion);
  document.getElementById('maskSuggestionDismiss')?.addEventListener('click', hideMaskSuggestion);
  document.getElementById('maskSuggestionOpen')?.addEventListener('click', async () => {
    const url = activeMaskSuggestion?.url;
    hideMaskSuggestion();
    if (url) await window.schai.newMaskTab(url);
  });
  maskSuggestion?.addEventListener('click', (event) => {
    if (event.target === maskSuggestion) hideMaskSuggestion();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !maskSuggestion?.classList.contains('hidden')) {
      hideMaskSuggestion();
    }
  });
  window.schai.onVaultStatus((st) => {
    if (st?.hasMaster && !st.unlocked) {
      /* keep bar if user dismissed; only auto-show on vault-locked event */
    } else {
      showVaultLockBar(false);
    }
  });
  window.schai.onBrowserDataChanged((kind) => {
    if (kind === 'history' || kind === 'bookmarks' || kind === 'import') {
      invalidateUrlSuggestCache();
    }
    if (currentPanel === kind) openPanel(kind);
  });
  window.schai.onBookmarksUpdated?.(() => {
    invalidateUrlSuggestCache();
  });
  window.schai.onDownloadStarted(animateDownload);
  window.schai.onChromeToast?.(showChromeToast);
  window.schai.onUpdateStatus((st) => {
    const line = document.getElementById('updateStatusLine');
    if (line && st?.message) line.textContent = st.message;
    const installBtn = document.getElementById('installUpdateBtn');
    if (installBtn) installBtn.disabled = !st?.canInstall;
    const openDialog =
      !!st?.justUpdated ||
      st?.showDialog === true;
    applyUpdateBanner(st, { openDialog });
  });
  const runInstallUpdate = async () => {
    const bannerBtn = document.getElementById('updateBannerInstallBtn');
    const dialogBtn = document.getElementById('updateDialogInstall');
    if (bannerBtn) bannerBtn.disabled = true;
    if (dialogBtn) dialogBtn.disabled = true;
    const st = await window.schai.installUpdate();
    applyUpdateBanner(st, { openDialog: true });
  };
  document.getElementById('updateBannerInstallBtn')?.addEventListener('click', () => {
    void runInstallUpdate();
  });
  document.getElementById('updateBannerLaterBtn')?.addEventListener('click', () => {
    updateBannerDismissed = true;
    if (updateBannerVersion) updateDialogDismissedVersion = updateBannerVersion;
    void window.schai.snoozeUpdate?.(updateBannerVersion || lastUpdateStatus?.version);
    const banner = document.getElementById('updateBanner');
    banner?.classList.add('hidden');
    hideUpdateDialog();
    syncChromeHeight();
  });
  document.getElementById('updateDialogInstall')?.addEventListener('click', () => {
    void runInstallUpdate();
  });
  const dismissUpdateDialog = () => {
    if (lastUpdateStatus?.version && ['available','ready','downloading'].includes(lastUpdateStatus.state)) {
      updateDialogDismissedVersion = String(lastUpdateStatus.version);
      updateBannerDismissed = true;
      document.getElementById('updateBanner')?.classList.add('hidden');
      syncChromeHeight();
      void window.schai.snoozeUpdate?.(lastUpdateStatus.version);
    }
    hideUpdateDialog();
  };
  document.getElementById('updateDialogLater')?.addEventListener('click', dismissUpdateDialog);
  document.getElementById('updateDialogClose')?.addEventListener('click', dismissUpdateDialog);
  document.getElementById('updateDialog')?.addEventListener('click', (event) => {
    if (event.target?.id === 'updateDialog') dismissUpdateDialog();
  });
  window.schai.onUsage?.((usage) => {
    applyUsagePill(usage);
  });
  window.schai.onChatEvent((event) => {
    if (event.type === 'aborted') {
      const wasBusy = chatBusy;
      endThinking();
      setSidebarComposerBusy(false);
      if (wasBusy && event.content) appendMsg('status', event.content);
      return;
    }
    if (event.type === 'run_start') {
      setSidebarComposerBusy(true);
      return;
    }
    if (event.type === 'run_end') {
      endThinking();
      setSidebarComposerBusy(false);
      return;
    }
    if (!chatBusy && (event.type === 'thinking' || event.type === 'assistant_delta' || event.type === 'tool_start')) {
      return;
    }
    if (event.type === 'user') appendMsg('user', event.content);
    if (event.type === 'stream_clear') clearStreamBubble();
    if (event.type === 'thinking') showThinking(event.content || 'Думаю…');
    if (event.type === 'thinking_end') endThinking();
    if (event.type === 'assistant') {
      endThinking();
      if (looksLikeToolJson(event.content)) {
        clearStreamBubble();
        return;
      }
      if (streamEl) {
        streamEl.textContent = event.content;
        streamEl = null;
      } else {
        appendMsg('assistant', event.content);
      }
    }
    if (event.type === 'assistant_delta') appendOrUpdateStream(event.full || event.content);
    if (event.type === 'status') {
      const text = String(event.content || '');
      if (/^Tool:/i.test(text) || /думаю|планирую|продолжаю|синхронизирую|работаю|делаю/i.test(text)) {
        showThinking(text.replace(/^Tool:\s*/i, '') || 'Думаю…');
      } else {
        appendMsg('status', text);
      }
    }
    if (event.type === 'tool_start') {
      showThinking(event.label || 'Делаю шаг…');
      appendMsg('tool', event.label || event.tool);
    }
    if (event.type === 'tool_result') {
      const summary = String(event.summary || event.tool || '');
      if (!looksLikeToolJson(summary)) {
        appendMsg('tool', summary, event.ok ? 'ok' : 'fail');
      }
    }
  });

  const autosizeChat = () => {
    const max = 120;
    chatInput.style.height = 'auto';
    chatInput.style.height = `${Math.min(Math.max(chatInput.scrollHeight, 40), max)}px`;
  };
  chatInput.addEventListener('input', autosizeChat);
}

function bindWidthResizers() {
  const bindDrag = (el, { onMove, onEnd }) => {
    if (!el) return;
    let dragging = false;
    el.addEventListener('pointerdown', (event) => {
      if (event.button != null && event.button !== 0) return;
      dragging = true;
      el.classList.add('dragging');
      el.setPointerCapture?.(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    });
    window.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      onMove(event.clientX);
    });
    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('dragging');
      onEnd?.();
    });
  };

  const agentResizer = document.getElementById('agentResizer');
  let agentW = 400;
  bindDrag(agentResizer, {
    onMove(clientX) {
      const rect = shellEl.getBoundingClientRect();
      agentW = Math.max(280, Math.min(720, rect.right - clientX));
      shellEl.style.setProperty('--agent-w', `${Math.round(agentW)}px`);
    },
    onEnd() {
      void window.schai.setAgentWidth?.(agentW);
    },
  });

  const panelResizer = document.getElementById('browserPanelResizer');
  let panelW = 420;
  bindDrag(panelResizer, {
    onMove(clientX) {
      const rect = browserPanel?.getBoundingClientRect?.();
      if (!rect) return;
      panelW = Math.max(280, Math.min(640, clientX - rect.left));
      shellEl.style.setProperty('--panel-w', `${Math.round(panelW)}px`);
    },
    onEnd() {
      void window.schai.setPanelWidth?.(panelW);
    },
  });
}

async function markImportOnboardingSeen() {
  try {
    if (typeof window.schai.importOnboardingSeen === 'function') {
      await window.schai.importOnboardingSeen();
      return;
    }
    await window.schai.saveConfig({ importOnboardingSeen: true });
  } catch (_) {
    /* ignore */
  }
}

async function maybeShowImportOnboarding() {
  const backdrop = document.getElementById('importOnboarding');
  if (!backdrop || !window.schai.importDetect) return;
  let cfg;
  try {
    cfg = await window.schai.getConfig();
  } catch {
    return;
  }
  if (cfg?.importOnboardingSeen) return;

  let sources = [];
  try {
    sources = await window.schai.importDetect();
  } catch {
    await markImportOnboardingSeen();
    return;
  }
  const opts = [];
  for (const src of sources || []) {
    for (const p of src.profiles || []) {
      const bits = [];
      if (p.hasBookmarks) bits.push('закладки');
      if (p.hasHistory) bits.push('история');
      if (p.hasLogins) bits.push('пароли');
      opts.push({
        id: p.id,
        label: `${src.name} — ${p.profileName}${bits.length ? ` (${bits.join(', ')})` : ''}`,
      });
    }
  }
  if (!opts.length) {
    await markImportOnboardingSeen();
    return;
  }

  const sel = document.getElementById('importOnboardingProfile');
  const status = document.getElementById('importOnboardingStatus');
  if (sel) {
    sel.innerHTML = opts
      .map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.label)}</option>`)
      .join('');
  }
  const setStatus = (t) => {
    if (status) status.textContent = t;
  };
  setStatus('Закройте исходный браузер перед импортом.');

  const hide = async () => {
    backdrop.classList.add('hidden');
    await markImportOnboardingSeen();
  };

  document.getElementById('importOnboardingClose')?.addEventListener(
    'click',
    () => {
      void hide();
    },
    { once: true }
  );
  document.getElementById('importOnboardingLater')?.addEventListener(
    'click',
    () => {
      void hide();
    },
    { once: true }
  );
  document.getElementById('importOnboardingSettings')?.addEventListener(
    'click',
    async () => {
      await hide();
      await openPanel('settings');
      requestAnimationFrame(() => {
        document.getElementById('importProfileSelect')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    },
    { once: true }
  );
  document.getElementById('importOnboardingRun')?.addEventListener('click', async () => {
    const profileId = sel?.value;
    if (!profileId) {
      setStatus('Выберите профиль.');
      return;
    }
    setStatus('Импортирую…');
    try {
      const res = await window.schai.importFromBrowser({
        profileId,
        bookmarks: !!document.getElementById('importOnboardingBookmarks')?.checked,
        history: !!document.getElementById('importOnboardingHistory')?.checked,
        passwords: !!document.getElementById('importOnboardingPasswords')?.checked,
      });
      if (!res?.ok) {
        setStatus(res?.error || 'Импорт не удался');
        return;
      }
      const parts = [];
      if (res.bookmarks) parts.push(`закладки +${res.bookmarks.added}`);
      if (res.history) parts.push(`история +${res.history.added}`);
      if (res.passwords) parts.push(`пароли +${res.passwords.added}`);
      const warn = (res.warnings || []).join(' · ');
      setStatus(`Готово: ${parts.join(', ') || 'без изменений'}${warn ? `. ${warn}` : ''}`);
      appendMsg('status', `Импорт из ${res.browserName}: ${parts.join(', ') || 'готово'}`);
      const st = await window.schai.getState();
      renderBookmarksBar(st);
      setTimeout(() => {
        void hide();
      }, 1200);
    } catch (err) {
      setStatus(err?.message || 'Ошибка импорта');
    }
  });

  backdrop.classList.remove('hidden');
}

async function offerWelcome() {
  try {
    if (await window.schai.claimWelcome() && !latestState?.signedInToSchai &&
        !currentPanel && !isUpdateDialogOpen() && !isBookmarksModalOpen()) {
      window.schaiWelcome.open(async action => {
        try {
          await syncOverlay();
          if (action === 'login') await window.schai.openProfile();
          if (action === 'import') {
            await openPanel('settings');
            const profile = document.getElementById('importProfileSelect');
            profile?.scrollIntoView({ block: 'center' });
            profile?.focus({ preventScroll: true });
          }
        } catch {
          showChromeToast({text: 'Не удалось открыть раздел. Попробуйте ещё раз через меню браузера.'});
        }
      });
      await syncOverlay();
    }
  } catch (_) {
    window.schaiWelcome?.close();
  }
}

async function init() {
  bind();
  bindWidthResizers();
  bindBookmarksBarScroll();
  syncBookmarksBarOverflow();
  // Never leave import/mask overlays blocking menus after reload.
  document.getElementById('importOnboarding')?.classList.add('hidden');
  document.getElementById('maskSuggestion')?.classList.add('hidden');
  welcome();
  // A renderer reload can leave the native page hidden by the previous dialog.
  // Let the local tour start before any account/network refresh.
  void syncOverlay();
  void offerWelcome();
  await loadConfigForm();
  document.title = 'Schai';
  try {
    const state = await Promise.race([
      window.schai.getState(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('getState timeout')), 2500)),
    ]);
    renderTabs(state);
  } catch (_) {
    renderTabs({ tabs: [], activeTabId: null });
  }
  if (window.ResizeObserver && chromeEl) {
    new ResizeObserver(() => syncChromeHeight()).observe(chromeEl);
  }
  window.addEventListener('resize', () => {
    syncChromeHeight();
    syncBookmarksBarOverflow();
    syncAccordionOverflow();
    if (latestState) renderDevToolsResizer(latestState);
    if (isUrlSuggestOpen()) syncNativeSuggestOverlay();
  });
  try {
    const st = await window.schai.updateStatus();
    if (st) {
      applyUpdateBanner(st, {
        openDialog:
          st.showDialog === true || !!st.justUpdated,
      });
    }
  } catch (_) {
    /* ignore */
  }
}

init();
