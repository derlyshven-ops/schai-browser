'use strict';

(function () {
  const disposables = [];

  function monacoPos(position) {
    return {
      line: Math.max(0, (position?.lineNumber || 1) - 1),
      character: Math.max(0, (position?.column || 1) - 1),
    };
  }

  function kindMap(monaco, kind) {
    const CompletionItemKind = monaco.languages.CompletionItemKind;
    const map = {
      1: CompletionItemKind.Text,
      2: CompletionItemKind.Method,
      3: CompletionItemKind.Function,
      4: CompletionItemKind.Constructor,
      5: CompletionItemKind.Field,
      6: CompletionItemKind.Variable,
      7: CompletionItemKind.Class,
      8: CompletionItemKind.Interface,
      9: CompletionItemKind.Module,
      10: CompletionItemKind.Property,
      12: CompletionItemKind.Value,
      13: CompletionItemKind.Enum,
      14: CompletionItemKind.Keyword,
      15: CompletionItemKind.Snippet,
      16: CompletionItemKind.Color,
      17: CompletionItemKind.File,
      18: CompletionItemKind.Reference,
      22: CompletionItemKind.Struct,
    };
    return map[kind] || CompletionItemKind.Text;
  }

  function activeMeta() {
    const tab = window.SchaiEditor?.getActiveTab?.();
    if (!tab || tab.root === 'ssh') return null;
    return {
      path: tab.path,
      text: window.SchaiEditor.getValue(tab),
    };
  }

  function bind(monaco, editor) {
    dispose();
    if (!monaco || !editor || !window.schaiSystem?.lspCompletion) return;

    const langs = [
      'javascript',
      'typescript',
      'python',
      'go',
      'rust',
      'json',
    ];

    for (const lang of langs) {
      disposables.push(
        monaco.languages.registerCompletionItemProvider(lang, {
          triggerCharacters: ['.', '_', "'", '"', '/'],
          async provideCompletionItems(model, position) {
            const meta = activeMeta();
            if (!meta?.path || model !== editor.getModel()) return { suggestions: [] };
            try {
              const items = await window.schaiSystem.lspCompletion({
                path: meta.path,
                text: model.getValue(),
                position: monacoPos(position),
              });
              const word = model.getWordUntilPosition(position);
              const range = {
                startLineNumber: position.lineNumber,
                endLineNumber: position.lineNumber,
                startColumn: word.startColumn,
                endColumn: word.endColumn,
              };
              return {
                suggestions: (items || []).map((item) => ({
                  label: item.label,
                  kind: kindMap(monaco, item.kind),
                  insertText: item.insertText || item.label,
                  detail: item.detail,
                  documentation: item.documentation,
                  range,
                })),
              };
            } catch {
              return { suggestions: [] };
            }
          },
        })
      );

      disposables.push(
        monaco.languages.registerHoverProvider(lang, {
          async provideHover(model, position) {
            const meta = activeMeta();
            if (!meta?.path || model !== editor.getModel()) return null;
            try {
              const hover = await window.schaiSystem.lspHover({
                path: meta.path,
                text: model.getValue(),
                position: monacoPos(position),
              });
              if (!hover?.value) return null;
              return { contents: [{ value: hover.value }] };
            } catch {
              return null;
            }
          },
        })
      );

      disposables.push(
        monaco.languages.registerDefinitionProvider(lang, {
          async provideDefinition(model, position) {
            const meta = activeMeta();
            if (!meta?.path || model !== editor.getModel()) return [];
            try {
              const locs = await window.schaiSystem.lspDefinition({
                path: meta.path,
                text: model.getValue(),
                position: monacoPos(position),
              });
              return (locs || [])
                .filter((l) => l.path)
                .map((l) => ({
                  uri: model.uri,
                  range: new monaco.Range(l.line, l.character, l.line, l.character + 1),
                  // Keep jump within current model; cross-file open handled below
                  _schaiPath: l.path,
                  _schaiLine: l.line,
                }));
            } catch {
              return [];
            }
          },
        })
      );
    }

    disposables.push(
      editor.onDidChangeModelContent(() => {
        const meta = activeMeta();
        if (!meta?.path) return;
        void window.schaiSystem.lspOpen?.({
          path: meta.path,
          text: editor.getValue(),
        });
      })
    );

    // Go-to-definition across files: open via explorer/editor when path differs
    disposables.push(
      editor.onMouseDown(async (e) => {
        if (!e.event.ctrlKey && !e.event.metaKey) return;
        if (e.target?.type !== monaco.editor.MouseTargetType.CONTENT_TEXT) return;
        const meta = activeMeta();
        if (!meta?.path) return;
        try {
          const locs = await window.schaiSystem.lspDefinition({
            path: meta.path,
            text: editor.getValue(),
            position: monacoPos(e.target.position),
          });
          const hit = (locs || [])[0];
          if (!hit?.path) return;
          if (pathEquals(hit.path, meta.path)) {
            editor.setPosition({ lineNumber: hit.line, column: hit.character });
            editor.revealLineInCenter(hit.line);
            return;
          }
          if (window.SchaiExplorer?.openFile) {
            await window.SchaiExplorer.openFile(hit.path);
          }
        } catch {
          /* ignore */
        }
      })
    );
  }

  function pathEquals(a, b) {
    return String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase();
  }

  function dispose() {
    while (disposables.length) {
      try {
        disposables.pop()?.dispose?.();
      } catch {
        /* ignore */
      }
    }
  }

  window.SchaiLspBridge = { bind, dispose };
})();
