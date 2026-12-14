'use strict';

(function () {
  const DEFAULTS = {
    rail: true,
    explorer: true,
    panels: false,
    chat: true,
    editor: false,
    panelTab: 'terminal',
    panelHeight: 32,
    explorerWidth: 280,
    editorHeight: 42,
    railWidth: 248,
  };

  let layout = { ...DEFAULTS };

  function rootEls() {
    return {
      app: document.querySelector('.app'),
      workspace: document.querySelector('.workspace'),
      center: document.querySelector('.center-column'),
      editorPane: document.querySelector('.editor-pane'),
      panels: document.querySelector('.ide-panels'),
      stage: document.querySelector('.stage'),
    };
  }

  function apply() {
    // Chat list + chat are always on for this product.
    layout.rail = true;
    layout.chat = true;

    const els = rootEls();
    els.app?.classList.remove('hide-rail');
    els.workspace?.classList.remove('hide-chat');
    els.workspace?.classList.toggle('hide-explorer', !layout.explorer);
    els.workspace?.classList.toggle('show-explorer', !!layout.explorer);
    els.workspace?.classList.toggle('hide-panels', !layout.panels);
    els.workspace?.classList.toggle('show-panels', !!layout.panels);
    els.workspace?.classList.toggle('hide-editor', !layout.editor);
    els.workspace?.classList.toggle('show-editor', !!layout.editor);

    if (els.app) {
      els.app.style.setProperty('--rail-w', `${layout.railWidth || 248}px`);
    }
    if (els.workspace) {
      els.workspace.style.setProperty('--panel-h', `${layout.panelHeight}%`);
      els.workspace.style.setProperty('--explorer-w', `${layout.explorerWidth}px`);
    }
    if (els.center) {
      // Чату всегда остаётся место: редактор не выше 58% колонки (растянутый вручную
      // редактор сжимал чат в полоску с обрезанным полем ввода, 13.10.2026).
      els.center.style.setProperty('--editor-h', `${Math.min(Number(layout.editorHeight) || 42, 58)}%`);
      if (Number(layout.chatWidth) >= 340) els.center.style.setProperty('--chat-w', `${Math.round(layout.chatWidth)}px`);
    }

    document.querySelectorAll('[data-layout-toggle]').forEach((btn) => {
      const key = btn.getAttribute('data-layout-toggle');
      if (key === 'rail' || key === 'chat') {
        btn.hidden = true;
        return;
      }
      btn.classList.toggle('active', !!layout[key]);
      btn.setAttribute('aria-pressed', layout[key] ? 'true' : 'false');
    });

    if (layout.panels && window.SchaiPanels?.setTab) {
      // Скрытая вкладка (служебные убраны из интерфейса 14.10.2026) → терминал.
      const btn = document.querySelector(`.panel-tab[data-panel="${layout.panelTab}"]`);
      window.SchaiPanels.setTab(btn && !btn.hidden ? layout.panelTab : 'terminal');
    }
    requestAnimationFrame(() => window.SchaiEditor?.layout?.());
  }

  async function load(config) {
    try {
      const cfg = await (config || window.schaiSystem.getConfig());
      layout = { ...DEFAULTS, ...(cfg.ideLayout || {}) };
    } catch {
      layout = { ...DEFAULTS };
    }
    layout.rail = true;
    layout.chat = true;
    apply();
    return layout;
  }

  async function save(patch = {}) {
    layout = { ...layout, ...patch, rail: true, chat: true };
    apply();
    try {
      await window.schaiSystem.ideLayoutSave(layout);
    } catch {
      /* ignore */
    }
    return layout;
  }

  function toggle(key) {
    if (key === 'rail' || key === 'chat') return layout;
    if (!(key in layout)) return layout;
    const next = !layout[key];
    if (key === 'panels' && next) {
      return save({ panels: true, panelTab: layout.panelTab || 'terminal' });
    }
    return save({ [key]: next });
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    document.querySelectorAll('[data-layout-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => void toggle(btn.getAttribute('data-layout-toggle')));
    });
    document.querySelectorAll('.panel-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        void save({ panelTab: btn.dataset.panel, panels: true });
      });
    });
    document.getElementById('panelCloseBtn')?.addEventListener('click', () => {
      void save({ panels: false });
    });
    window.SchaiSplitters?.bind?.();
  }

  window.SchaiLayout = {
    load,
    save,
    toggle,
    apply,
    bind,
    get: () => ({ ...layout }),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind, { once: true });
  } else {
    bind();
  }
})();
