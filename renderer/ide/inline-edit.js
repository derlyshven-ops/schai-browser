'use strict';

(function () {
  function ensureModal() {
    let modal = document.getElementById('inlineEditModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'inlineEditModal';
    modal.className = 'inline-edit-modal';
    modal.hidden = true;
    modal.innerHTML = `
      <div class="inline-edit-card">
        <header>
          <strong>Inline Edit</strong>
          <button type="button" class="btn-ghost btn-compact" id="inlineEditClose">Esc</button>
        </header>
        <p class="muted" id="inlineEditMeta"></p>
        <pre id="inlineEditSelection" class="mono panel-scroll" style="max-height:120px"></pre>
        <textarea id="inlineEditInstruction" rows="3" placeholder="Что изменить в выделенном фрагменте…"></textarea>
        <div class="inline-edit-actions">
          <button type="button" class="btn-secondary" id="inlineEditRun">Через агента</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.querySelector('#inlineEditClose').addEventListener('click', () => {
      modal.hidden = true;
    });
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.hidden = true;
    });
    return modal;
  }

  async function openInlineEdit(askFn) {
    const tab = window.SchaiEditor?.getActiveTab?.();
    if (!tab) return;
    let selection = '';
    try {
      selection = window.SchaiEditor.getSelection?.() || '';
    } catch {
      selection = '';
    }
    if (!selection) selection = window.SchaiEditor.getValue(tab).slice(0, 4000);

    const modal = ensureModal();
    modal.hidden = false;
    modal.querySelector('#inlineEditMeta').textContent = `${tab.path} · ${
      window.SchaiEditor.languageForPath?.(tab.path) || ''
    }`;
    modal.querySelector('#inlineEditSelection').textContent = selection;
    const input = modal.querySelector('#inlineEditInstruction');
    input.value = '';
    input.focus();

    modal.querySelector('#inlineEditRun').onclick = async () => {
      const instruction = input.value.trim();
      if (!instruction) return;
      const payload = await window.schaiSystem.inlineEdit({
        path: tab.path,
        selection,
        instruction,
      });
      modal.hidden = true;
      if (typeof askFn === 'function') await askFn(payload.prompt);
    };
  }

  function bind(askFn) {
    document.addEventListener('keydown', (e) => {
      const key = String(e.key || '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'k') {
        const id = document.activeElement?.id;
        if (id === 'composerInput' || id === 'composerInputPanel') return;
        e.preventDefault();
        void openInlineEdit(askFn);
      }
    });
  }

  window.SchaiInlineEdit = { bind, openInlineEdit };
})();
