'use strict';

(function () {
  const state = {
    mode: 'local', // local | ssh
    hostId: null,
    cwd: '',
    workspace: '',
    hosts: [],
    onOpenFile: null,
    onPreviewFile: null,
  };

  function setError(message) {
    const el = document.getElementById('explorerError');
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.textContent = message;
  }

  function setPathLabel(pathValue) {
    const el = document.getElementById('explorerPath');
    if (!el) return;
    el.textContent = pathValue || '—';
    el.title = pathValue || '';
  }

  function parentPath(current, mode) {
    if (!current) return '';
    if (mode === 'ssh') {
      const clean = String(current).replace(/\/+$/, '');
      if (!clean || clean === '.' || clean === '/') return '.';
      const idx = clean.lastIndexOf('/');
      if (idx <= 0) return '/';
      return clean.slice(0, idx) || '/';
    }
    const norm = String(current).replace(/[\\/]+$/, '');
    if (!norm) return current; // уже корень «/»
    const sep = norm.includes('/') ? '/' : '\\'; // Mac/Linux — «/», Windows — «\\»
    const parts = norm.split(/[\\/]/);
    if (parts.length <= 1) return norm;
    parts.pop();
    const joined = parts.join(sep);
    if (/^[A-Za-z]:$/.test(joined)) return `${joined}\\`;
    if (sep === '/' && joined === '') return '/';
    return joined;
  }

  function renderTree(items) {
    const tree = document.getElementById('explorerTree');
    if (!tree) return;
    tree.innerHTML = '';

    const canGoUp = state.mode === 'ssh'
      ? state.cwd && state.cwd !== '.'
      : state.cwd && parentPath(state.cwd, 'local') !== state.cwd;
    if (canGoUp) {
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'tree-item up';
      up.innerHTML = `<span class="ico">↑</span><span class="label">Наверх</span>`;
      up.title = 'В папку выше';
      up.addEventListener('click', () => {
        void loadDir(parentPath(state.cwd, state.mode));
      });
      tree.appendChild(up);
    }

    for (const item of items || []) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `tree-item ${item.type}`;
      row.title = item.path || item.name;
      row.innerHTML = `<span class="ico"></span><span class="label"></span>`;
      row.querySelector('.ico').textContent = item.type === 'folder' ? '📁' : '📄';
      row.querySelector('.label').textContent = item.name;
      row.addEventListener('click', () => {
        if (item.type === 'folder') void loadDir(item.path);
        else void openFile(item.path);
      });
      row.addEventListener('dblclick', () => {
        if (item.type === 'folder') void loadDir(item.path);
        else void openFile(item.path);
      });
      tree.appendChild(row);
    }

    if (!(items || []).length) {
      const empty = document.createElement('div');
      empty.className = 'tree-empty';
      empty.textContent = 'Пусто';
      tree.appendChild(empty);
    }
  }

  const PLACES = [
    { key: 'workspace', label: 'Проект' },
    { key: '~', label: 'Mac' },
    { key: 'desktop', label: 'Рабочий стол' },
    { key: 'documents', label: 'Документы' },
    { key: 'downloads', label: 'Загрузки' },
    { key: '/Volumes', label: 'Диски' },
  ];

  // Быстрые переходы по папкам этого Mac (только для локального источника).
  function renderPlaces() {
    const box = document.getElementById('explorerPlaces');
    if (!box) return;
    box.innerHTML = '';
    box.hidden = state.mode === 'ssh';
    if (state.mode === 'ssh') return;
    for (const place of PLACES) {
      if (place.key === 'workspace' && !state.workspace) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = place.label;
      btn.title = place.key === 'workspace' ? state.workspace : place.label;
      btn.addEventListener('click', () => void loadDir(place.key));
      box.appendChild(btn);
    }
  }

  let loadSeq = 0;

  async function loadDir(dirPath) {
    setError('');
    renderPlaces();
    // Запросы могут идти одновременно (быстрый локальный и медленный SSH):
    // применяем только ответ на последний запрос, остальные молча отбрасываем.
    const seq = ++loadSeq;
    const tree=document.getElementById('explorerTree');
    const loading=document.createElement('div');
    loading.className='project-progress';
    loading.setAttribute('role','status');
    loading.textContent=state.mode==='ssh'?'Загружаю файлы по SSH…':'Загружаю файлы…';
    tree.replaceChildren(loading);
    tree.setAttribute('aria-busy','true');
    setPathLabel(dirPath || state.workspace);
    try {
      let result;
      if (state.mode === 'ssh') {
        if (!state.hostId) throw new Error('Выберите SSH хост');
        result = await window.schaiSystem.ideSftpList(state.hostId, dirPath || '.');
      } else {
        result = await window.schaiSystem.ideListDir(dirPath || state.workspace || 'workspace');
      }
      if (seq !== loadSeq) return;
      state.cwd = result.path;
      setPathLabel(result.path);
      renderTree(result.items || []);
      if (result.note) setError(result.note);
    } catch (err) {
      if (seq !== loadSeq) return;
      setError(friendlyFsError(err));
      renderTree([]);
    } finally {
      if (seq===loadSeq) tree.removeAttribute('aria-busy');
    }
  }

  /** «Error invoking remote method …: ENOENT …» → человеческая фраза. */
  function friendlyFsError(err) {
    const raw = String(err?.message || err || '');
    const msg = raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
    const m = msg.match(/(ENOENT|EACCES|EPERM|ENOTDIR|EISDIR)[^']*'([^']+)'/);
    if (m) {
      const what = m[2].split(/[\\/]/).filter(Boolean).pop() || m[2];
      if (m[1] === 'ENOENT') return `«${what}»: такой папки или файла уже нет. Обновите список.`;
      if (m[1] === 'EACCES' || m[1] === 'EPERM') return `«${what}»: нет доступа. macOS спросит разрешение при открытии через Finder.`;
      if (m[1] === 'ENOTDIR') return `«${what}»: это файл, а не папка.`;
      if (m[1] === 'EISDIR') return `«${what}»: это папка, а не файл.`;
    }
    return msg;
  }

  // Фото, PDF, видео, офисные документы и архивы — в просмотрщик, а не в редактор кода.
  const PREVIEW_EXT = /\.(png|jpe?g|jfif|gif|webp|bmp|ico|avif|apng|heic|heif|tiff?|psd|jp2|dng|cr2|cr3|nef|arw|raf|orf|rw2|icns|tga|exr|pdf|mp4|m4v|mov|webm|ogv|mkv|3gp|mp3|m4a|aac|wav|ogg|oga|opus|flac|aiff?|caf|docx?|xlsx?|xlsm|pptx?|key|pages|numbers|rtfd?|odt|ods|odp|epub|zip|tar|tgz|gz|bz2|tbz|xz|txz|7z|rar|jar|apk|ipa|dmg|pkg|ttf|otf|woff2?|sketch|fig|ai|eps)$/i;

  function preview(target) {
    if (typeof state.onPreviewFile === 'function') state.onPreviewFile(target);
  }

  async function openFile(filePath) {
    setError('');
    try {
      let result;
      if (state.mode === 'ssh') {
        if (PREVIEW_EXT.test(String(filePath || ''))) {
          preview({ path: filePath, hostId: state.hostId });
          return;
        }
        result = await window.schaiSystem.ideSftpRead(state.hostId, filePath);
        if (String(result.content || '').slice(0, 8192).includes('\u0000')) {
          preview({ path: result.path || filePath, hostId: state.hostId });
          return;
        }
        result = {
          root: 'ssh',
          hostId: state.hostId,
          path: result.path,
          content: result.content,
        };
      } else {
        if (PREVIEW_EXT.test(String(filePath || ''))) {
          preview({ path: filePath });
          return;
        }
        try {
          result = await window.schaiSystem.ideReadFile(filePath);
        } catch (err) {
          // Большой файл без известного расширения — пусть просмотрщик решит, что с ним делать.
          if (/слишком большой/i.test(String(err?.message || err))) {
            preview({ path: filePath });
            return;
          }
          throw err;
        }
        if (result.binary) {
          preview({ path: result.path || filePath });
          return;
        }
        result = {
          root: 'local',
          path: result.path,
          content: result.content,
        };
      }
      if (typeof state.onOpenFile === 'function') state.onOpenFile(result);
    } catch (err) {
      setError(friendlyFsError(err));
    }
  }

  function fillSourceSelect() {
    const select = document.getElementById('explorerSource');
    if (!select) return;
    const prev = select.value;
    select.innerHTML = '';
    const local = document.createElement('option');
    local.value = 'local';
    local.textContent = 'Этот Mac';
    select.appendChild(local);
    for (const host of state.hosts || []) {
      const opt = document.createElement('option');
      opt.value = `ssh:${host.id}`;
      opt.textContent = `SSH · ${host.name || host.host}`;
      select.appendChild(opt);
    }
    if (prev && [...select.options].some((o) => o.value === prev)) select.value = prev;
    else if (state.mode === 'ssh' && state.hostId) select.value = `ssh:${state.hostId}`;
    else select.value = 'local';
  }

  async function applySource(value, remotePath) {
    if (String(value || '').startsWith('ssh:')) {
      state.mode = 'ssh';
      state.hostId = value.slice(4);
      state.cwd = remotePath || '.';
      await loadDir(state.cwd);
      return;
    }
    state.mode = 'local';
    state.hostId = null;
    state.cwd = state.workspace || '';
    await loadDir(state.workspace || 'workspace');
  }

  async function refreshHostsAndTree() {
    const seq=loadSeq;
    try {
      state.hosts = (await window.schaiSystem.sshList()) || [];
    } catch {
      state.hosts = [];
    }
    if(seq!==loadSeq)return;
    fillSourceSelect();
    await loadDir(state.mode === 'ssh' ? state.cwd || '.' : state.cwd || state.workspace || 'workspace');
  }

  async function init(options = {}) {
    state.workspace = options.workspace || '';
    state.onOpenFile = options.onOpenFile || null;
    state.onPreviewFile = options.onPreviewFile || null;
    state.onSourceChange = options.onSourceChange || null;
    state.cwd = state.workspace || '';
    const select = document.getElementById('explorerSource');
    const refreshBtn = document.getElementById('explorerRefreshBtn');
    if (select) {
      select.addEventListener('change',async()=>{
        const value=select.value;
        if(!await state.onSourceChange?.(value) && value===select.value) void applySource(value);
      });
    }
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => void refreshHostsAndTree());
    }
    state.hosts=await window.schaiSystem.sshList().catch(()=>[]);
    fillSourceSelect();
  }

  async function setWorkspace(workspace) {
    state.workspace = workspace || '';
    if (state.mode === 'local') {
      state.cwd = state.workspace;
      await loadDir(state.workspace || 'workspace');
    }
  }

  function selectLocal(workspace) {
    if (typeof workspace==='string') state.workspace=workspace;
    const select = document.getElementById('explorerSource');
    if (select) select.value = 'local';
    return applySource('local');
  }

  function selectSsh(hostId,remotePath) {
    const select = document.getElementById('explorerSource');
    const value = `ssh:${hostId}`;
    if (select) {
      fillSourceSelect();
      if ([...select.options].some((o) => o.value === value)) select.value = value;
    }
    return applySource(value,remotePath);
  }

  window.SchaiExplorer = {
    init,
    refresh: refreshHostsAndTree,
    setWorkspace,
    loadDir,
    openFile,
    selectLocal,
    selectSsh,
    getState: () => ({ ...state }),
  };
})();
