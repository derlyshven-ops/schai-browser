'use strict';

(function () {
  const MONACO_BASE = '../node_modules/monaco-editor/min/vs';

  const state = {
    ready: false,
    editor: null,
    monaco: null,
    tabs: [],
    activeKey: null,
    onChange: null,
    workerBlobs: {},
  };

  const LANG_BY_EXT = {
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    json: 'json',
    jsonc: 'json',
    html: 'html',
    htm: 'html',
    xhtml: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    md: 'markdown',
    markdown: 'markdown',
    py: 'python',
    pyw: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    kts: 'kotlin',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    hpp: 'cpp',
    cs: 'csharp',
    php: 'php',
    rb: 'ruby',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    ps1: 'powershell',
    psm1: 'powershell',
    yml: 'yaml',
    yaml: 'yaml',
    xml: 'xml',
    svg: 'xml',
    sql: 'sql',
    graphql: 'graphql',
    gql: 'graphql',
    toml: 'ini',
    ini: 'ini',
    conf: 'ini',
    dockerfile: 'dockerfile',
    makefile: 'makefile',
    mk: 'makefile',
    r: 'r',
    lua: 'lua',
    swift: 'swift',
    dart: 'dart',
    vue: 'html',
    svelte: 'html',
    txt: 'plaintext',
    log: 'plaintext',
  };

  function tabKey(meta) {
    if (!meta) return '';
    if (meta.root === 'ssh') return `ssh:${meta.hostId || ''}:${meta.path}`;
    return `local:${meta.path}`;
  }

  function languageForPath(filePath) {
    const base = String(filePath || '').replace(/\\/g, '/').split('/').pop() || '';
    if (/^dockerfile$/i.test(base)) return 'dockerfile';
    if (/^makefile$/i.test(base)) return 'makefile';
    const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
    return LANG_BY_EXT[ext] || 'plaintext';
  }

  function basename(filePath) {
    const s = String(filePath || '').replace(/\\/g, '/');
    const parts = s.split('/');
    return parts[parts.length - 1] || s || 'untitled';
  }

  function setEmptyVisible(show) {
    const empty = document.getElementById('editorEmpty');
    const host = document.getElementById('editorHost');
    if (empty) empty.classList.toggle('visible', !!show);
    if (host) host.classList.toggle('has-file', !show);
  }

  function hideTabMenu() {
    document.querySelectorAll('.editor-tab-menu').forEach((el) => el.remove());
  }

  function showTabMenu(anchor, tab, clientX, clientY) {
    hideTabMenu();
    if (!tab || tab.root === 'ssh') return;
    const menu = document.createElement('div');
    menu.className = 'editor-tab-menu';
    menu.innerHTML = `
      <button type="button" data-act="reveal">Открыть расположение файла</button>
      <button type="button" data-act="copy">Копировать путь</button>
    `;
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    const x = Number.isFinite(clientX) ? clientX : rect.left;
    const y = Number.isFinite(clientY) ? clientY : rect.bottom + 4;
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - 240))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 90))}px`;
    menu.addEventListener('click', async (event) => {
      const act = event.target?.getAttribute?.('data-act');
      if (!act) return;
      event.preventDefault();
      event.stopPropagation();
      hideTabMenu();
      if (act === 'reveal' && window.schaiSystem?.ideRevealInFolder) {
        try {
          await window.schaiSystem.ideRevealInFolder(tab.path);
        } catch (err) {
          console.warn('reveal failed', err);
        }
      } else if (act === 'copy' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(tab.path);
        } catch {
          /* ignore */
        }
      }
    });
    const onDoc = (e) => {
      if (menu.contains(e.target)) return;
      hideTabMenu();
      document.removeEventListener('mousedown', onDoc, true);
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        hideTabMenu();
        document.removeEventListener('mousedown', onDoc, true);
        document.removeEventListener('keydown', onKey, true);
      }
    };
    setTimeout(() => {
      document.addEventListener('mousedown', onDoc, true);
      document.addEventListener('keydown', onKey, true);
    }, 0);
  }

  function renderTabs() {
    const root = document.getElementById('editorTabs');
    if (!root) return;
    hideTabMenu();
    root.innerHTML = '';
    for (const tab of state.tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `editor-tab${tab.key === state.activeKey ? ' active' : ''}${
        tab.dirty ? ' dirty' : ''
      }`;
      btn.title = `${tab.path} · ${languageForPath(tab.path)}`;
      btn.innerHTML = `
        <span class="name"></span>
        <span class="lang"></span>
        <span class="menu" title="Меню файла">▾</span>
        <span class="close" title="Закрыть">×</span>
      `;
      btn.querySelector('.name').textContent = `${tab.dirty ? '● ' : ''}${basename(tab.path)}`;
      btn.querySelector('.lang').textContent = languageForPath(tab.path);
      btn.addEventListener('click', (event) => {
        if (event.target.classList.contains('close')) {
          event.stopPropagation();
          closeTab(tab.key);
          return;
        }
        if (event.target.classList.contains('menu')) {
          event.stopPropagation();
          activateTab(tab.key);
          showTabMenu(btn, tab, event.clientX, event.clientY);
          return;
        }
        const wasActive = tab.key === state.activeKey;
        activateTab(tab.key);
        if (wasActive && tab.root !== 'ssh') {
          showTabMenu(btn, tab, event.clientX, event.clientY);
        }
      });
      btn.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        activateTab(tab.key);
        showTabMenu(btn, tab, event.clientX, event.clientY);
      });
      root.appendChild(btn);
    }
    const saveBtn = document.getElementById('editorSaveBtn');
    const active = getActiveTab();
    if (saveBtn) saveBtn.disabled = !active || !active.dirty;
  }

  function getActiveTab() {
    return state.tabs.find((t) => t.key === state.activeKey) || null;
  }

  function ensureModel(tab) {
    const lang = languageForPath(tab.path);
    if (!tab.model || tab.model.isDisposed?.()) {
      tab.model = state.monaco.editor.createModel(tab.content || '', lang, undefined);
      // Force tokenizer attach even if language was resolved late.
      state.monaco.editor.setModelLanguage(tab.model, lang);
      tab.model.onDidChangeContent(() => {
        const value = tab.model.getValue();
        tab.dirty = value !== tab.savedContent;
        renderTabs();
        if (typeof state.onChange === 'function') state.onChange(tab);
      });
    } else {
      const current = tab.model.getLanguageId?.() || '';
      if (current !== lang) {
        state.monaco.editor.setModelLanguage(tab.model, lang);
      }
    }
    return tab.model;
  }

  function syncModelToActive() {
    const tab = getActiveTab();
    if (!tab || !state.editor || !state.monaco) {
      setEmptyVisible(true);
      return;
    }
    setEmptyVisible(false);
    ensureModel(tab);
    if (state.editor.getModel() !== tab.model) {
      state.editor.setModel(tab.model);
    }
    state.editor.updateOptions({
      // keep language-aware bracket colorization on
      bracketPairColorization: { enabled: true },
    });
    if (tab.root !== 'ssh' && tab.path && window.schaiSystem?.lspOpen) {
      void window.schaiSystem.lspOpen({
        path: tab.path,
        text: tab.model ? tab.model.getValue() : tab.content || '',
      });
    }
    state.editor.focus();
    renderTabs();
    requestAnimationFrame(() => {
      state.editor?.layout?.();
      // Re-assert language after layout — fixes missing colors on first open.
      const lang = languageForPath(tab.path);
      if (tab.model && !tab.model.isDisposed?.()) {
        state.monaco.editor.setModelLanguage(tab.model, lang);
      }
    });
  }

  function activateTab(key) {
    if (!state.tabs.some((t) => t.key === key)) return;
    state.activeKey = key;
    syncModelToActive();
  }

  function closeTab(key) {
    const idx = state.tabs.findIndex((t) => t.key === key);
    if (idx < 0) return;
    const tab = state.tabs[idx];
    if (tab.dirty) {
      const ok = window.confirm(`Закрыть «${basename(tab.path)}» без сохранения?`);
      if (!ok) return;
    }
    if (tab.model && !tab.model.isDisposed?.()) tab.model.dispose();
    state.tabs.splice(idx, 1);
    if (state.activeKey === key) {
      const next = state.tabs[idx] || state.tabs[idx - 1] || null;
      state.activeKey = next ? next.key : null;
    }
    if (!state.activeKey) {
      if (state.editor) state.editor.setModel(null);
      setEmptyVisible(true);
    } else {
      syncModelToActive();
    }
    renderTabs();
  }

  function openFile(meta) {
    const key = tabKey(meta);
    if (!key) return null;
    let tab = state.tabs.find((t) => t.key === key);
    const content = meta.content != null ? String(meta.content) : '';
    if (!tab) {
      tab = {
        key,
        root: meta.root === 'ssh' ? 'ssh' : 'local',
        hostId: meta.hostId || null,
        path: meta.path,
        content,
        savedContent: content,
        dirty: false,
        model: null,
      };
      state.tabs.push(tab);
    } else if (meta.content != null && !tab.dirty) {
      tab.content = content;
      tab.savedContent = content;
      if (tab.model && !tab.model.isDisposed?.()) tab.model.setValue(content);
    } else if (meta.content != null && tab.dirty && meta.force) {
      tab.content = content;
      tab.savedContent = content;
      tab.dirty = false;
      if (tab.model && !tab.model.isDisposed?.()) tab.model.setValue(content);
    }
    state.activeKey = key;
    if (state.ready) syncModelToActive();
    else renderTabs();
    return tab;
  }

  function updateFile(meta) {
    const key = tabKey(meta);
    const tab = state.tabs.find((t) => t.key === key);
    if (!tab) return openFile({ ...meta, force: true });
    if (meta.content != null) {
      const content = String(meta.content);
      tab.savedContent = content;
      if (!tab.dirty || meta.force) {
        tab.content = content;
        tab.dirty = false;
        if (tab.model && !tab.model.isDisposed?.()) {
          const pos = state.editor?.getPosition?.();
          tab.model.setValue(content);
          if (pos && state.activeKey === key) state.editor.setPosition(pos);
        }
      } else {
        tab.dirty = tab.model ? tab.model.getValue() !== content : true;
      }
    }
    if (state.activeKey === key) syncModelToActive();
    else renderTabs();
    return tab;
  }

  function markSaved(tabOrKey) {
    const tab =
      typeof tabOrKey === 'string'
        ? state.tabs.find((t) => t.key === tabOrKey)
        : tabOrKey;
    if (!tab) return;
    const value = tab.model ? tab.model.getValue() : tab.content;
    tab.content = value;
    tab.savedContent = value;
    tab.dirty = false;
    renderTabs();
  }

  function getValue(tab = getActiveTab()) {
    if (!tab) return '';
    return tab.model ? tab.model.getValue() : tab.content || '';
  }

  function getSelection() {
    if (!state.editor) return '';
    const model = state.editor.getModel();
    const sel = state.editor.getSelection();
    if (!model || !sel) return '';
    return model.getValueInRange(sel);
  }

  function replaceSelection(text) {
    if (!state.editor) return;
    const sel = state.editor.getSelection();
    if (!sel) return;
    state.editor.executeEdits('inline-edit', [
      { range: sel, text: String(text ?? ''), forceMoveMarkers: true },
    ]);
  }

  function layout() {
    if (state.editor) state.editor.layout();
  }

  function workerFileForLabel(label) {
    if (label === 'json') return 'language/json/json.worker.js';
    if (label === 'css' || label === 'scss' || label === 'less') {
      return 'language/css/css.worker.js';
    }
    if (label === 'html' || label === 'handlebars' || label === 'razor') {
      return 'language/html/html.worker.js';
    }
    if (label === 'typescript' || label === 'javascript') {
      return 'language/typescript/ts.worker.js';
    }
    return 'editor/editor.worker.js';
  }

  function workerUrl(baseUrl, label) {
    return new URL(workerFileForLabel(label), baseUrl).href;
  }

  function configureLanguageServices(monaco) {
    try {
      monaco.languages.typescript.typescriptDefaults.setEagerModelSync(true);
      monaco.languages.typescript.javascriptDefaults.setEagerModelSync(true);
      const compiler = {
        target: monaco.languages.typescript.ScriptTarget.ES2020,
        allowNonTsExtensions: true,
        moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
        module: monaco.languages.typescript.ModuleKind.ESNext,
        noEmit: true,
        esModuleInterop: true,
        jsx: monaco.languages.typescript.JsxEmit.React,
        allowJs: true,
        checkJs: false,
      };
      monaco.languages.typescript.typescriptDefaults.setCompilerOptions(compiler);
      monaco.languages.typescript.javascriptDefaults.setCompilerOptions(compiler);
      monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
        noSemanticValidation: false,
        noSyntaxValidation: false,
      });
      monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
        noSemanticValidation: true,
        noSyntaxValidation: false,
      });
    } catch {
      /* older monaco */
    }

    const langs = [
      'javascript',
      'typescript',
      'python',
      'go',
      'rust',
      'java',
      'csharp',
      'php',
      'ruby',
      'shell',
      'powershell',
      'yaml',
      'json',
      'html',
      'css',
      'markdown',
      'sql',
      'cpp',
      'c',
    ];
    for (const lang of langs) {
      try {
        monaco.languages.registerCompletionItemProvider(lang, {
          triggerCharacters: ['.', '_', '-', '/'],
          async provideCompletionItems(model, position) {
            const word = model.getWordUntilPosition(position);
            const prefix = word.word || '';
            if (!prefix || prefix.length < 2 || !window.schaiSystem?.completions) {
              return { suggestions: [] };
            }
            const suggestions = (await window.schaiSystem.completions(prefix)) || [];
            return {
              suggestions: suggestions.map((s) => ({
                label: s,
                kind: monaco.languages.CompletionItemKind.Text,
                insertText: s,
                range: {
                  startLineNumber: position.lineNumber,
                  endLineNumber: position.lineNumber,
                  startColumn: word.startColumn,
                  endColumn: word.endColumn,
                },
              })),
            };
          },
        });
      } catch {
        /* ignore */
      }
    }
  }

  function initMonaco() {
    return new Promise((resolve, reject) => {
      if (state.ready) {
        resolve(state.editor);
        return;
      }
      if (typeof require === 'undefined' || !require.config) {
        reject(new Error('Monaco loader не загружен'));
        return;
      }
      const baseUrl = new URL(MONACO_BASE + '/', window.location.href).href;

      // IMPORTANT: set before loading editor.main. Prefer real worker URLs.
      // Empty blob workers break tokenization (no syntax colors).
      window.MonacoEnvironment = {
        baseUrl,
        getWorkerUrl(_moduleId, label) {
          const key =
            label === 'typescript' || label === 'javascript'
              ? 'typescript'
              : label === 'json'
                ? 'json'
                : label === 'css' || label === 'scss' || label === 'less'
                  ? 'css'
                  : label === 'html' || label === 'handlebars' || label === 'razor'
                    ? 'html'
                    : 'editor';
          return workerUrl(baseUrl, key);
        },
        getWorker(_workerId, label) {
          const key =
            label === 'typescript' || label === 'javascript'
              ? 'typescript'
              : label === 'json'
                ? 'json'
                : label === 'css' || label === 'scss' || label === 'less'
                  ? 'css'
                  : label === 'html' || label === 'handlebars' || label === 'razor'
                    ? 'html'
                    : 'editor';
          const url = workerUrl(baseUrl, key);
          try {
            return new Worker(url);
          } catch {
            // Last resort: fetch+blob with baseUrl so importScripts can resolve.
            const xhr = new XMLHttpRequest();
            xhr.open('GET', url, false);
            xhr.send(null);
            const blob = new Blob(
              [
                `self.MonacoEnvironment={baseUrl:${JSON.stringify(baseUrl)}};`,
                xhr.responseText || '',
              ],
              { type: 'application/javascript' }
            );
            return new Worker(URL.createObjectURL(blob));
          }
        },
      };

      require.config({ paths: { vs: MONACO_BASE } });
      require(['vs/editor/editor.main'], () => {
        const host = document.getElementById('editorHost');
        if (!host) {
          reject(new Error('editorHost missing'));
          return;
        }
        state.monaco = window.monaco;
        configureLanguageServices(window.monaco);
        // Ensure common languages are registered (Monarch tokenizers).
        try {
          const langs = window.monaco.languages.getLanguages?.() || [];
          void langs;
        } catch {
          /* ignore */
        }
        state.editor = window.monaco.editor.create(host, {
          value: '',
          language: 'plaintext',
          theme: 'vs-dark',
          automaticLayout: true,
          minimap: { enabled: false },
          fontSize: 13,
          fontFamily: 'IBM Plex Mono, Cascadia Mono, Consolas, monospace',
          wordWrap: 'on',
          scrollBeyondLastLine: false,
          renderLineHighlight: 'line',
          tabSize: 2,
          autoClosingBrackets: 'languageDefined',
          autoClosingQuotes: 'languageDefined',
          formatOnPaste: true,
          suggestOnTriggerCharacters: true,
          quickSuggestions: true,
          bracketPairColorization: { enabled: true },
          'semanticHighlighting.enabled': true,
        });
        try {
          window.SchaiLspBridge?.bind?.(window.monaco, state.editor);
        } catch {
          /* lsp optional */
        }
        state.ready = true;
        if (state.activeKey) syncModelToActive();
        else setEmptyVisible(true);
        resolve(state.editor);
      }, reject);
    });
  }

  window.SchaiEditor = {
    init: initMonaco,
    openFile,
    updateFile,
    closeTab,
    activateTab,
    getActiveTab,
    getValue,
    getSelection,
    replaceSelection,
    markSaved,
    layout,
    tabKey,
    languageForPath,
    onChange(cb) {
      state.onChange = cb;
    },
    listTabs() {
      return state.tabs.slice();
    },
  };
})();
