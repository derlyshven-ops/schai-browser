'use strict';

(function () {
  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function bindSplitter(el, { onMove, onEnd, axis = 'x' }) {
    if (!el) return;
    let dragging = false;

    const onPointerDown = (event) => {
      if (event.button != null && event.button !== 0) return;
      dragging = true;
      el.classList.add('dragging');
      el.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    };

    const onPointerMove = (event) => {
      if (!dragging) return;
      onMove(axis === 'x' ? event.clientX : event.clientY, event);
    };

    const onPointerUp = () => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('dragging');
      onEnd?.();
    };

    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  }

  function bind() {
    const app = document.querySelector('.app');
    const workspace = document.querySelector('.workspace');
    const center = document.querySelector('.center-column');
    if (!workspace || !center) return;

    const railSplit = document.getElementById('splitRail');
    const explorerSplit = document.getElementById('splitExplorer');
    const editorSplit = document.getElementById('splitEditor');
    const panelSplit = document.getElementById('splitPanels');

    bindSplitter(railSplit, {
      axis: 'x',
      onMove(clientX) {
        if (!app) return;
        const rect = app.getBoundingClientRect();
        const width = clamp(clientX - rect.left, 200, Math.min(420, rect.width * 0.42));
        app.style.setProperty('--rail-w', `${Math.round(width)}px`);
      },
      onEnd() {
        if (!app) return;
        const raw = getComputedStyle(app).getPropertyValue('--rail-w').trim();
        const n = Number.parseInt(raw, 10);
        if (n) void window.SchaiLayout?.save?.({ railWidth: n });
      },
    });

    bindSplitter(explorerSplit, {
      axis: 'x',
      onMove(clientX) {
        const rect = workspace.getBoundingClientRect();
        const width = clamp(rect.right - clientX, 180, Math.min(480, rect.width * 0.45));
        workspace.style.setProperty('--explorer-w', `${Math.round(width)}px`);
        window.SchaiEditor?.layout?.();
      },
      onEnd() {
        const raw = getComputedStyle(workspace).getPropertyValue('--explorer-w').trim();
        const n = Number.parseInt(raw, 10);
        if (n) void window.SchaiLayout?.save?.({ explorerWidth: n });
      },
    });

    bindSplitter(editorSplit, {
      // Чат посередине, файл справа (15.10.2026): тянем ширину чата от его левого края.
      axis: 'x',
      onMove(clientX) {
        const rect = center.getBoundingClientRect();
        const width = clamp(clientX - rect.left, 340, Math.max(340, rect.width * 0.7));
        center.style.setProperty('--chat-w', `${Math.round(width)}px`);
        window.SchaiEditor?.layout?.();
      },
      onEnd() {
        const raw = getComputedStyle(center).getPropertyValue('--chat-w').trim();
        const n = Number.parseInt(raw, 10);
        if (n) void window.SchaiLayout?.save?.({ chatWidth: n, editor: true });
      },
    });
    bindSplitter(null, {
      axis: 'y',
      onMove(clientY) {
        const rect = center.getBoundingClientRect();
        const viewBar = center.querySelector('.view-bar');
        const top = rect.top + (viewBar?.offsetHeight || 0);
        const usable = Math.max(160, rect.height - (viewBar?.offsetHeight || 0));
        const editorH = clamp(clientY - top, 100, usable - 140);
        const pct = clamp(Math.round((editorH / usable) * 100), 18, 70);
        center.style.setProperty('--editor-h', `${pct}%`);
        window.SchaiEditor?.layout?.();
      },
      onEnd() {
        const raw = getComputedStyle(center).getPropertyValue('--editor-h').trim();
        const n = Number.parseInt(raw, 10);
        if (n) void window.SchaiLayout?.save?.({ editorHeight: n, editor: true });
      },
    });

    bindSplitter(panelSplit, {
      axis: 'y',
      onMove(clientY) {
        const rect = workspace.getBoundingClientRect();
        const fromBottom = clamp(rect.bottom - clientY, 140, Math.min(rect.height * 0.6, 520));
        const pct = clamp(Math.round((fromBottom / rect.height) * 100), 16, 55);
        workspace.style.setProperty('--panel-h', `${pct}%`);
        window.SchaiEditor?.layout?.();
      },
      onEnd() {
        const raw = getComputedStyle(workspace).getPropertyValue('--panel-h').trim();
        const n = Number.parseInt(raw, 10);
        if (n) void window.SchaiLayout?.save?.({ panelHeight: n, panels: true });
      },
    });
  }

  window.SchaiSplitters = { bind };
})();
