'use strict';

(function () {
  const state = {
    tab: 'composer',
    target: '',
    preview: [],
    mentions: [],
  };

  function $(id) {
    return document.getElementById(id);
  }

  function setTab(name) {
    state.tab = name;
    document.querySelectorAll('.panel-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.panel === name);
    });
    document.querySelectorAll('.panel-page').forEach((page) => {
      page.classList.toggle('active', page.dataset.panel === name);
    });
    if (name === 'git') void refreshGit();
    if (name === 'terminal') {
      void refreshTargets();
      displayTerminal();
      if (projectSelected && !state.target && !sessions.has('')) void ensureTerminal();
    }
    if (name === 'checkpoints') void refreshCheckpoints();
    if (name === 'mcp') void refreshMcp();
    if (name === 'jobs') void refreshJobs();
    if (name === 'rules') void refreshRules();
  }

  // Keep a separate PTY and xterm instance for each target. Switching projects
  // must never deliver keystrokes or delayed connection results to another host.
  const sessions = new Map();
  let refreshSeq = 0;
  let projectSelected = false;
  function displayTerminal() {
    const current = sessions.get(state.target);
    for (const session of sessions.values()) session.node.hidden = session !== current;
    $('termCommand').disabled = $('termRunBtn').disabled = !current?.id;
    $('termConnect').disabled = !!current?.opening;
    $('termConnect').textContent = current?.id ? 'Отключить' : 'Подключить';
    $('termState').textContent = current?.opening ? 'Подключение…' : current?.id
      ? (state.target ? 'SSH подключён' : 'Локальный сеанс') : 'Нет подключения';
    if (current && current.node.clientWidth && current.node.clientHeight) current.fit.fit();
  }

  function disconnect(target) {
    const session = sessions.get(target);
    if (!session) return;
    sessions.delete(target);
    if (session.id) void window.schaiSystem.termKill(session.id).catch(()=>{});
    session.observer.disconnect();
    session.term.dispose();
    session.node.remove();
    if (state.target === target) $('termCommand').value = '';
    displayTerminal();
  }

  async function refreshTargets() {
    const select = $('termTarget');
    const seq = ++refreshSeq;
    const hosts = await window.schaiSystem.sshList().catch(() => null);
    if (!hosts || seq !== refreshSeq) return;
    for (const key of sessions.keys()) {
      if (key && !hosts.some(h=>h.id===key)) disconnect(key);
    }
    const options = hosts.map(h => new Option('SSH · ' + (h.name || h.host) + ' · ' + h.username + '@' + h.host + ':' + h.port, h.id));
    if (state.target && !hosts.some(h => h.id === state.target)) {
      options.push(new Option('SSH · сервер удалён', state.target));
    }
    select.replaceChildren(new Option('Этот компьютер', ''), ...options);
    select.value = state.target;
  }

  function selectTarget(target) {
    if (state.target !== target) $('termCommand').value = '';
    state.target = target;
    const select = $('termTarget');
    if (![...select.options].some(o => o.value === target)) select.add(new Option('SSH · проект', target));
    select.value = target;
    displayTerminal();
    if (!target && state.tab === 'terminal' && !sessions.has(target)) void ensureTerminal();
  }

  async function ensureTerminal() {
    const target = state.target;
    const old = sessions.get(target);
    if (old?.id || old?.opening) return;
    if (old) disconnect(target);
    const node = document.createElement('div');
    node.className = 'terminal-session';
    $('termOutput').appendChild(node);
    const term = new window.Terminal({fontSize:13,scrollback:5000,cursorBlink:true,theme:{background:'#121721'}});
    const fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(node);
    const observer = new ResizeObserver(()=>{ if (node.clientWidth && node.clientHeight) fit.fit(); });
    observer.observe(node);
    const session = { node, term, fit, observer, id:null, opening:true };
    sessions.set(target, session);
    term.onData(data => {
      if (session.id && target === state.target) void window.schaiSystem.termWrite(session.id,data).catch(()=>{});
    });
    term.onResize(({cols, rows})=>{
      if (session.id) void window.schaiSystem.termResize(session.id,cols,rows).catch(()=>{});
    });
    displayTerminal();
    try {
      const s = await window.schaiSystem.termCreate(target ? {hostId:target} : {});
      if (sessions.get(target) !== session) return void window.schaiSystem.termKill(s.id).catch(()=>{});
      session.id = s.id;
      if (s.initialOutput) term.write(s.initialOutput);
      if (state.target === target) term.focus();
      await window.schaiSystem.termResize(s.id,term.cols,term.rows).catch(()=>{});
    } catch (err) {
      if (sessions.get(target) === session) term.writeln(String(err.message).replace(/^.*?Error: /, ''));
    } finally {
      session.opening = false;
      displayTerminal();
    }
  }

  async function refreshGit() {
    const box = $('gitStatusBox');
    const diffBox = $('gitDiffBox');
    if (!box) return;
    box.textContent = 'Загрузка…';
    try {
      const st = await window.schaiSystem.gitStatus();
      if (!st.ok) {
        box.textContent = st.error || 'Не git-репозиторий';
        if (diffBox) diffBox.textContent = '';
        return;
      }
      box.textContent =
        `branch ${st.branch}\n` +
        ((st.files || []).map((f) => `${f.code} ${f.path}`).join('\n') || 'clean working tree');
      const d = await window.schaiSystem.gitDiff({});
      if (diffBox) diffBox.textContent = d.diff || '(no diff)';
    } catch (err) {
      box.textContent = err.message || String(err);
    }
  }

  async function refreshCheckpoints() {
    const box = $('checkpointList');
    if (!box) return;
    const list = await window.schaiSystem.checkpoints();
    box.innerHTML = '';
    for (const item of list || []) {
      const row = document.createElement('div');
      row.className = 'panel-row';
      row.innerHTML = `<span></span><button type="button" class="btn-ghost btn-compact">Вернуть</button>`;
      row.querySelector('span').textContent = `${item.label} · ${new Date(
        item.createdAt
      ).toLocaleString('ru-RU')}`;
      row.querySelector('button').addEventListener('click', async () => {
        await window.schaiSystem.checkpointRestore(item.id);
        row.querySelector('span').textContent += ' · восстановлено';
      });
      box.appendChild(row);
    }
    if (!(list || []).length) {
      box.textContent = 'Снимков пока нет — они появятся после крупных правок помощника.';
    }
  }

  let mcpSeq=0;
  async function refreshMcp(sync=false) {
    const box=$('mcpList');
    const seq=++mcpSeq;
    box.textContent='Проверяем подключения…';
    try {
      const data=await window.schaiSystem.mcpList(sync);
      if (seq!==mcpSeq) return;
      box.replaceChildren();
      for (const cloud of [true,false]) {
        const entries=data.servers.filter(item=>item.cloud===cloud);
        const header=document.createElement('strong');
        header.textContent=(cloud?'Schai.ru':'На компьютере')+' · '+entries.length;
        box.append(header);
        if (cloud && data.message) {
          const note=document.createElement('p');
          note.textContent=data.message;
          box.append(note);
        }
        for (const server of entries) {
          const row=document.createElement('label');
          row.className='panel-row mcp-row';
          const input=document.createElement('input');
          input.type='checkbox';
          input.checked=server.enabled;
          input.disabled=server.siteEnabled===false;
          const label=document.createElement('strong');
          label.textContent=server.name;
          const note=document.createElement('p');
          note.textContent=input.disabled?'Выключено на Schai.ru':server.error?'Проверьте подключение на сайте':
            cloud?'Инструменты · '+(server.tools.join(', ') || 'нет'):'Локальный сервер';
          input.onchange=async()=>{
            input.disabled=true;
            try { await window.schaiSystem.mcpSet(server.id,input.checked); }
            catch { input.checked=!input.checked; note.textContent='Не удалось сохранить настройку.'; }
            finally { input.disabled=false; }
          };
          const info=document.createElement('div');
          info.append(label,note);
          row.append(input,info);
          box.append(row);
        }
      }
    } catch {
      if (seq===mcpSeq) box.textContent='Не удалось загрузить серверы. Нажмите «Обновить с Schai.ru».';
    }
  }

  async function refreshJobs() {
    const box = $('jobsList');
    if (!box) return;
    const list = await window.schaiSystem.bgList();
    box.innerHTML = '';
    for (const job of list || []) {
      const row = document.createElement('div');
      row.className = 'panel-row';
      row.textContent = `${job.status} · ${job.title} · ${job.resultPreview || ''}`;
      box.appendChild(row);
    }
    if (!(list || []).length) box.textContent = 'Нет фоновых задач';
  }

  async function refreshRules() {
    const rules = await window.schaiSystem.rulesGet();
    const rulesEl = $('rulesText');
    const memEl = $('memoriesText');
    if (rulesEl) rulesEl.value = (rules.rules || []).join('\n');
    if (memEl) memEl.value = (rules.memories || []).join('\n');
  }

  async function runComposerPreview() {
    const text = $('composerInputPanel')?.value || '';
    const preview = await window.schaiSystem.composerPreview({ text });
    state.preview = preview || [];
    const box = $('composerDiffBox');
    if (!box) return;
    box.innerHTML = '';
    for (const file of state.preview) {
      const block = document.createElement('details');
      block.open = true;
      block.className = 'diff-block';
      block.innerHTML = `<summary></summary><pre></pre>`;
      block.querySelector('summary').textContent = `${file.changed ? '●' : '○'} ${file.path}`;
      block.querySelector('pre').textContent = file.diff || '(no changes)';
      box.appendChild(block);
    }
    if (!state.preview.length) box.textContent = 'Нет файлов в плане. Используйте JSON files[] или fence path=…';
  }

  async function applyComposer() {
    if (!state.preview.length) await runComposerPreview();
    const files = state.preview.map((p) => ({ path: p.path, content: p.after }));
    if (!files.length) return;
    const result = await window.schaiSystem.composerApply({
      files,
      label: 'ui-composer',
    });
    const box = $('composerDiffBox');
    if (box) {
      box.textContent = `Применено файлов: ${result.applied?.length || 0}. Снимок: ${result.checkpointId || '—'}`;
    }
    for (const file of files) {
      window.SchaiEditor?.openFile?.({
        root: 'local',
        path: file.path,
        content: file.content,
        force: true,
      });
    }
  }

  function bind() {
    document.querySelectorAll('.panel-tab').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.panel));
    });
    $('composerPreviewBtn')?.addEventListener('click', () => void runComposerPreview());
    $('composerApplyBtn')?.addEventListener('click', () => void applyComposer());
    $('gitRefreshBtn')?.addEventListener('click', () => void refreshGit());
    $('gitCommitBtn')?.addEventListener('click', async () => {
      const msg = $('gitCommitMsg')?.value?.trim();
      if (!msg) return;
      const res = await window.schaiSystem.gitCommit(msg);
      $('gitCommitResult').textContent = res.ok ? res.stdout || 'OK' : res.error || res.stderr;
      void refreshGit();
    });
    $('gitPrBtn')?.addEventListener('click', async () => {
      const title = $('gitCommitMsg')?.value?.trim() || 'Update';
      const res = await window.schaiSystem.gitPr({ title, body: 'Created from Schai IDE' });
      $('gitCommitResult').textContent = res.ok ? res.url : res.error;
    });
    $('termTarget')?.addEventListener('change', () => selectTarget($('termTarget').value));
    $('termConnect')?.addEventListener('click', () => {
      if (sessions.get(state.target)?.id) disconnect(state.target);
      else void ensureTerminal();
    });
    $('termRunBtn')?.addEventListener('click', async () => {
      const session = sessions.get(state.target);
      if (!session?.id) return;
      const cmd = $('termCommand').value;
      $('termCommand').value = '';
      await window.schaiSystem.termRun(session.id, cmd).catch(err => session.term.writeln(String(err.message)));
    });
    $('termCommand')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('termRunBtn')?.click();
      }
    });
    $('indexBuildBtn')?.addEventListener('click', async () => {
      $('indexStatus').textContent = 'Индексация embeddings…';
      const r = await window.schaiSystem.indexBuild();
      $('indexStatus').textContent = `Готово: ${r.fileCount} файлов · ${r.kind || ''} · ${r.backend || ''}`;
    });
    $('indexSearchBtn')?.addEventListener('click', async () => {
      const q = $('indexQuery')?.value || '';
      const r = await window.schaiSystem.indexSearch(q);
      $('indexResults').textContent = (r.hits || [])
        .map((h) => `${Math.round((h.score || 0) * 100)}% · ${h.relative}\n  ${h.snippet || ''}`)
        .join('\n\n') || 'Ничего не найдено. Попробуйте другие слова или сначала постройте индекс.';
      if (r.backend && $('indexStatus')) {
        $('indexStatus').textContent = `${r.kind || 'index'} · ${r.backend}`;
      }
    });
    $('lspStatusBtn')?.addEventListener('click', async () => {
      const box = $('lspStatusBox');
      if (!box) return;
      box.hidden = false;
      box.textContent = 'Проверяю language servers…';
      try {
        const list = await window.schaiSystem.lspStatus();
        box.textContent = (list || [])
          .map(
            (s) =>
              `${s.key}: ${s.available ? 'найден' : 'нет'} ${s.running ? '(запущен)' : ''} ${
                s.command || ''
              }`
          )
          .join('\n');
      } catch (err) {
        box.textContent = err.message || String(err);
      }
    });
    $('rulesSaveBtn')?.addEventListener('click', async () => {
      const rules = ($('rulesText')?.value || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const memories = ($('memoriesText')?.value || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      await window.schaiSystem.rulesSave({ rules, memories });
      $('rulesSaveStatus').textContent = 'Сохранено в .schai/rules.json';
    });
    $('bgStartBtn')?.addEventListener('click', async () => {
      const prompt = $('bgPrompt')?.value?.trim();
      if (!prompt) return;
      await window.schaiSystem.bgStart({ title: 'Background', prompt });
      void refreshJobs();
    });
    const openDebug = async (devtools) => {
      const url = $('debugUrl')?.value?.trim();
      if (!url) {
        if ($('debugStatus')) $('debugStatus').textContent = 'Укажите адрес, например http://localhost:3000';
        return;
      }
      try {
        const result = await window.schaiSystem.openInBrowser({ url, devtools });
        if ($('debugStatus')) {
          $('debugStatus').textContent = devtools
            ? `Открыто с инструментами: ${result.url}`
            : `Открыто в браузере Schai: ${result.url}`;
        }
      } catch (err) {
        if ($('debugStatus')) $('debugStatus').textContent = err.message || String(err);
      }
    };
    $('debugOpenBtn')?.addEventListener('click', () => void openDebug(false));
    $('debugDevtoolsBtn')?.addEventListener('click', () => void openDebug(true));
    $('debugUrl')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void openDebug(false);
      }
    });
    $('mcpRefresh').onclick=()=>refreshMcp(true);
    $('mcpAccount').onclick=()=>window.schaiSystem.openInBrowser({url:'https://schai.ru/'});
    window.schaiSystem.onCloudReset?.(()=>{
      ++mcpSeq;
      $('mcpList').replaceChildren();
      if(state.tab==='mcp') void refreshMcp();
    });
    $('mcpAddBtn')?.addEventListener('click', async () => {
      const name = $('mcpName')?.value?.trim() || 'Custom';
      const url = $('mcpUrl')?.value?.trim() || '';
      const command = $('mcpCommand')?.value?.trim() || '';
      if (!!url===!!command) {
        $('mcpProbeStatus').textContent='Укажите либо адрес, либо команду запуска.';
        return;
      }
      let saved;
      try {
        saved = await window.schaiSystem.mcpAdd({
          name,url,command,transport: command ? 'stdio' : 'http',
        });
      } catch {
        $('mcpProbeStatus').textContent='Не удалось добавить сервер.';
        return;
      }
      const server = (saved.servers || []).slice(-1)[0];
      if (server?.id && window.schaiSystem.mcpProbe) {
        try {
          const probe = await window.schaiSystem.mcpProbe(server.id);
          const tools = (probe.tools || []).length;
          const resources = (probe.resources || []).length;
          const prompts = (probe.prompts || []).length;
          $('mcpProbeStatus').textContent = `OK · tools ${tools} · resources ${resources} · prompts ${prompts}`;
        } catch (err) {
          $('mcpProbeStatus').textContent = err.message || String(err);
        }
      }
      void refreshMcp();
    });

    window.schaiSystem.onTermEvent?.((ev) => {
      const session = [...sessions.values()].find(s => s.id === ev.id);
      if (!session) return;
      if (ev.type === 'data') session.term.write(ev.text);
      if (ev.type === 'exit') {
        session.id = null;
        if (session === sessions.get(state.target)) $('termCommand').value = '';
        session.term.writeln('\r\nСеанс завершён.');
        displayTerminal();
      }
    });
    window.schaiSystem.onBgEvent?.(() => void refreshJobs());
  }

  window.SchaiPanels = {
    init() {
      bind();
      if ($('termOutput')?.getClientRects().length) setTab('terminal');
    },
    setTab,
    refreshTargets,
    projectTarget(hostId) {
      projectSelected = true;
      selectTarget(hostId);
      void refreshTargets();
    },
    getMentions: () => state.mentions.slice(),
    setMentions(list) {
      state.mentions = list || [];
    },
  };
})();
