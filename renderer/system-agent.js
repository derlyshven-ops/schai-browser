'use strict';

const els = {
  chatList: document.getElementById('chatList'),
  projectList: document.getElementById('projectList'),
  newProjectBtn: document.getElementById('newProjectBtn'),
  projectMenu: document.getElementById('projectMenu'),
  transcript: document.getElementById('transcript'),
  stageScroll: document.getElementById('stageScroll'),
  emptyState: document.getElementById('emptyState'),
  billingStatus: document.getElementById('billingStatus'),
  billingTokens: document.getElementById('billingTokens'),
  openTariffsBtn: document.getElementById('openTariffsBtn'),
  chatTitle: document.getElementById('chatTitle'),
  workspaceLabel: document.getElementById('workspaceLabel'),
  form: document.getElementById('composerForm'),
  input: document.getElementById('composerInput'),
  send: document.getElementById('sendBtn'),
  model: document.getElementById('modelSelect'),
  newChatBtn: document.getElementById('newChatBtn'),
  openSetupBtn: document.getElementById('openSetupBtn'),
  closeSetupBtn: document.getElementById('closeSetupBtn'),
  drawer: document.getElementById('setupDrawer'),
  backdrop: document.getElementById('drawerBackdrop'),
  setupWorkspace: document.getElementById('setupWorkspace'),
  pickWorkspaceBtn: document.getElementById('pickWorkspaceBtn'),
  memoryName: document.getElementById('memoryName'),
  memoryNotes: document.getElementById('memoryNotes'),
  saveMemoryBtn: document.getElementById('saveMemoryBtn'),
  sshList: document.getElementById('sshList'),
  sshForm: document.getElementById('sshForm'),
  editorSaveBtn: document.getElementById('editorSaveBtn'),
  editorPreviewBtn: document.getElementById('editorPreviewBtn'),
  workspace: document.querySelector('.workspace'),
  setupModelSelect: document.getElementById('setupModelSelect'),
  setupModelHint: document.getElementById('setupModelHint'),
  modelPriceHint: document.getElementById('modelPriceHint'),
  attachFileBtn: document.getElementById('attachFileBtn'),
  composerAttachments: document.getElementById('composerAttachments'),
};

let pendingAttachments = [];

function fillModelSelect(selectEl, models, selected) {
  if (!selectEl) return;
  const list = Array.isArray(models) && models.length ? models : [];
  const groups = {
    chat: { label: 'Чат', items: [] },
    image: { label: 'Рисование', items: [] },
    video: { label: 'Видео', items: [] },
  };
  for (const m of list) {
    const key = m.modality && groups[m.modality] ? m.modality : 'chat';
    groups[key].items.push(m);
  }
  const cur = selected || selectEl.value || 'schai-gpt';
  selectEl.innerHTML = '';
  // Решение владельца 15.10.2026: в окне агента — только модели для работы (чат).
  // Для фото и видео есть отдельная кнопка «Веб-версия».
  groups.image.items = [];
  groups.video.items = [];
  for (const group of Object.values(groups)) {
    if (!group.items.length) continue;
    const og = document.createElement('optgroup');
    og.label = group.label;
    for (const m of group.items) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.kind==='subscription' ? m.priceLabel+' · '+m.label : m.priceLabel ? `${m.label} · ${m.priceLabel}` : m.label || m.id;
      opt.dataset.price = m.priceLabel || '';
      opt.dataset.desc = m.description || '';
      og.appendChild(opt);
    }
    selectEl.appendChild(og);
  }
  if ([...selectEl.options].some((o) => o.value === cur)) selectEl.value = cur;
}

/** Режим подтверждений: «Ручной» — каждое действие, «Авто» — только опасные (удаление, sudo, ключи). */
function applyApprovalMode(mode) {
  const value = mode === 'auto' ? 'auto' : 'manual';
  document.querySelectorAll('#approvalSeg [data-approval]').forEach((b) => b.classList.toggle('active', b.dataset.approval === value));
}
document.querySelectorAll('#approvalSeg [data-approval]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    try {
      const saved = await window.schaiSystem.setApproval(btn.dataset.approval);
      applyApprovalMode(saved);
      appendStatus(saved === 'auto' ? 'Режим «Авто»: спрашиваю только перед опасными действиями.' : 'Режим «Ручной»: спрашиваю перед каждым действием.');
    } catch (error) {
      appendStatus(`Режим: ${error?.message || error}`);
    }
  });
});
const SITE_GPT_URL = 'https://schai.ru/persona-gpt';

function syncModelHints(models, modelId) {
  window.SchaiModelSources?.sync(models,modelId);
  const item = (models || []).find((m) => m.id === modelId);
  const price = item?.priceLabel || 'токены Schai';
  const desc = item?.description || '';
  if (els.modelPriceHint) {
    els.modelPriceHint.textContent = desc;
    els.modelPriceHint.title = desc;
    if (els.model) els.model.title = [price, desc].filter(Boolean).join(' · ');
  }
  if (els.setupModelHint) {
    els.setupModelHint.textContent = item
      ? `${item.label}: ${price}. ${desc}`
      : 'Выберите модель — стоимость списывается токенами Schai.';
  }
}

if (window.schaiSystem.platform === 'win32') {
  const example = document.getElementById('desktopExample');
  example.textContent = 'Приложения Windows';
  example.dataset.query = 'Покажи открытые приложения Windows через win_apps. Содержимое окон пока не читай.';
}

let activeId = null;
let activeProjectId = null;
/** Открытый чат с ботом мессенджера schai.ru ({ botId, conversationId, name, delegat }) или null. */
let activeBot = null;
/** Файл в просмотрщике слева ({ path, name, kind, kindLabel, remotePath, hostId }) — уходит ИИ как контекст. */
let viewerOpenFile = null;
let botLastId = 0;
let botPollTimer = null;
let busy = false;
let runInFlight = false;
let runGen = 0;
let streamEl = null;
let openToolCard = null;
let thinkingEl = null;
let workingPage = null;
let phaseTick;
function showWorkingPage(page) {
  if (!workingPage?.isConnected) {
    const link = document.createElement('button');
    link.className = 'agent-page-link';
    link.type = 'button';
    link.addEventListener('click', async () => {
      if (!await window.schaiSystem.showPage(link.dataset.tabId).catch(() => false)) {
        link.textContent = 'Вкладка недоступна · выберите другую';
        link.disabled = true;
      }
    });
    workingPage = appendNode(link);
  }
  workingPage.dataset.tabId = page.id;
  workingPage.disabled = false;
  workingPage.textContent = 'Открыть вкладку · ' + page.host + ' ↗';
}

// Значки проектов — те же линейные иконки, что в левой полосе (папка, сервер SSH).
const PROJECT_ICON_FOLDER =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const PROJECT_ICON_SSH =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>';

function projectSubtitle(proj) {
  if (!proj) return '';
  if (proj.type === 'ssh') {
    const h = sshHostsCache.find((x) => x.id === proj.hostId);
    const where = h ? `${h.username}@${h.host}` : proj.hostId;
    return `SSH · ${where}${proj.remotePath ? ` · ${proj.remotePath}` : ''}`;
  }
  return proj.path || '';
}

// ── Кружок «SSH подключён / нет» (17.10.2026) ───────────────────────────────────────────────
// Зелёный — сервер пустил и выполнил команду, красный — нет (причина во всплывающей подсказке),
// жёлтый мигающий — проверяем. Фоновая проверка не всплывает окнами; «Проверить» — может спросить про ключ.
let sshHostsCache = [];
const sshStatus = new Map(); // hostId → { state: 'checking'|'ok'|'fail', error, ms, at }

function sshDotClass(hostId) {
  const st = sshStatus.get(hostId);
  return st ? st.state : 'unknown';
}

function sshStatusText(hostId) {
  const st = sshStatus.get(hostId);
  if (!st) return 'не проверен';
  if (st.state === 'checking') return 'проверяю…';
  if (st.state === 'ok') return `подключён${st.ms ? ` · ${st.ms} мс` : ''}`;
  return `не подключён: ${st.error || 'ошибка'}`;
}

function renderSshIndicators() {
  const st = document.getElementById('statusSsh');
  if (st) {
    st.innerHTML = '';
    if (!sshHostsCache.length) {
      st.textContent = 'SSH: нет';
      st.title = 'SSH-серверов нет — добавьте в «ПК · SSH · Память»';
    } else {
      const states = sshHostsCache.map((h) => sshDotClass(h.id));
      const overall = states.includes('checking') ? 'checking' : states.every((x) => x === 'ok') ? 'ok' : states.includes('fail') ? 'fail' : 'unknown';
      const dot = document.createElement('span');
      dot.className = `dot ssh-dot ${overall}`;
      dot.setAttribute('aria-hidden', 'true');
      st.appendChild(dot);
      const label = sshHostsCache.length === 1 ? String(sshHostsCache[0].name || sshHostsCache[0].host || 'сервер') : `${sshHostsCache.length} серв.`;
      st.appendChild(document.createTextNode(`SSH: ${label}`));
      st.title = `${sshHostsCache.map((h) => `${h.name || h.host} (${h.username}@${h.host}) — ${sshStatusText(h.id)}`).join('\n')}\nНажмите, чтобы проверить заново`;
    }
  }
  document.querySelectorAll('[data-ssh-dot]').forEach((el) => {
    const id = el.getAttribute('data-ssh-dot');
    el.className = `ssh-dot ${sshDotClass(id)}`;
    el.title = sshStatusText(id);
  });
  document.querySelectorAll('[data-ssh-status]').forEach((el) => {
    const id = el.getAttribute('data-ssh-status');
    el.textContent = sshStatusText(id);
    el.className = `ssh-status ${sshDotClass(id)}`;
  });
}

async function refreshSshHosts() {
  try {
    sshHostsCache = (await window.schaiSystem.sshList()) || [];
  } catch {
    sshHostsCache = [];
  }
  // Подписи SSH-проектов показывают user@host вместо внутреннего id.
  if (sshHostsCache.length && els.projectList?.querySelector('[data-ssh-dot]')) await refreshProjectList().catch(() => {});
  renderSshIndicators();
  return sshHostsCache;
}

async function checkSsh(hostId, { quiet = true } = {}) {
  if (!hostId || typeof window.schaiSystem?.sshTest !== 'function') return null;
  if (sshStatus.get(hostId)?.state === 'checking') return null;
  sshStatus.set(hostId, { state: 'checking', at: Date.now() });
  renderSshIndicators();
  let r;
  try {
    r = await window.schaiSystem.sshTest(hostId, { quiet });
  } catch (error) {
    r = { ok: false, error: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') };
  }
  sshStatus.set(hostId, { state: r?.ok ? 'ok' : 'fail', error: r?.error || '', ms: r?.ms || 0, at: Date.now() });
  renderSshIndicators();
  return r;
}

async function checkAllSsh({ quiet = true, maxAgeMs = 0 } = {}) {
  const hosts = await refreshSshHosts();
  const now = Date.now();
  await Promise.all(
    hosts.slice(0, 6).filter((h) => !maxAgeMs || now - (sshStatus.get(h.id)?.at || 0) > maxAgeMs).map((h) => checkSsh(h.id, { quiet }))
  );
}

async function applyActiveProject(proj) {
  if (!proj) return;
  activeProjectId = proj.id;
  window.SchaiPanels?.projectTarget?.(proj.type === 'ssh' ? proj.hostId : '');
  markActiveProjectRow();
  const label =
    proj.type === 'ssh'
      ? `Проект: ${proj.name} (SSH)`
      : `Проект: ${proj.name}`;
  if (els.workspaceLabel) {
    els.workspaceLabel.textContent =
      proj.type === 'ssh'
        ? `${label} · ${proj.remotePath || '.'}`
        : `${label} · ${proj.path || '—'}`;
  }
  if (proj.type === 'ssh' && proj.hostId && window.SchaiExplorer?.selectSsh) {
    await window.SchaiExplorer.selectSsh(proj.hostId);
    if (proj.remotePath && proj.remotePath !== '.') {
      await window.SchaiExplorer.loadDir?.(proj.remotePath);
    }
  } else if (window.SchaiExplorer) {
    await window.SchaiExplorer.selectLocal?.();
    await window.SchaiExplorer.setWorkspace?.(proj.path || '');
  }
}

// Источник в проводнике («Откуда смотреть») сменён вручную — делаем текущим
// проект, который ему соответствует, чтобы подсветка и чаты совпадали с тем, где работают.
async function switchProjectForSource(value) {
  try {
    const data = await window.schaiSystem.listProjects();
    const list = data.projects || [];
    let target = null;
    if (String(value || '').startsWith('ssh:')) {
      const hostId = String(value).slice(4);
      target = list.find((p) => p.type === 'ssh' && p.hostId === hostId) || null;
    } else {
      const ws = window.SchaiExplorer?.getState?.().workspace || '';
      target = list.find((p) => p.type !== 'ssh' && p.path && p.path === ws) || list.find((p) => p.type !== 'ssh') || null;
    }
    if (!target || target.id === activeProjectId) return;
    const opened = await window.schaiSystem.openProject(target.id);
    activeProjectId = opened?.id || target.id;
    markActiveProjectRow();
    await applyActiveProject(opened || target);
    await loadActiveChat();
  } catch (error) {
    appendStatus(`Проект по источнику: ${error?.message || error}`);
  }
}

function markActiveProjectRow() {
  if (!els.projectList) return;
  for (const row of els.projectList.querySelectorAll('.project-item')) {
    row.classList.toggle('active', !!activeProjectId && row.dataset.projectId === activeProjectId);
  }
}

async function refreshProjectList() {
  if (!els.projectList) return;
  const data = await window.schaiSystem.listProjects();
  activeProjectId = data.activeId;
  els.projectList.innerHTML = '';
  for (const proj of data.projects || []) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `project-item${proj.id === activeProjectId ? ' active' : ''}`;
    row.dataset.projectId = proj.id;
    row.innerHTML = `
      <span class="ico"></span>
      <span class="meta">
        <span class="title"></span>
        <span class="sub"></span>
      </span>
      <span class="del" title="Убрать из списка">×</span>
    `;
    const ico = row.querySelector('.ico');
    ico.dataset.kind = proj.type === 'ssh' ? 'ssh' : 'folder';
    ico.innerHTML = proj.type === 'ssh' ? PROJECT_ICON_SSH : PROJECT_ICON_FOLDER;
    row.querySelector('.title').textContent = proj.name || 'Проект';
    row.querySelector('.sub').textContent = projectSubtitle(proj);
    row.title = projectSubtitle(proj) || proj.name;
    if (proj.type === 'ssh' && proj.hostId) {
      const dot = document.createElement('span');
      dot.setAttribute('data-ssh-dot', proj.hostId);
      row.querySelector('.title').prepend(dot);
    }
    row.addEventListener('click', async (event) => {
      if (event.target.classList.contains('del')) {
        event.stopPropagation();
        await window.schaiSystem.removeProject(proj.id);
        await refreshProjectList();
        const next = await window.schaiSystem.listProjects();
        const active = (next.projects || []).find((p) => p.id === next.activeId);
        if (active) await applyActiveProject(active);
        await loadActiveChat();
        return;
      }
      const opened = await window.schaiSystem.openProject(proj.id);
      await applyActiveProject(opened);
      await loadActiveChat();
    });
    row.addEventListener('dblclick', async (event) => {
      if (event.target.classList.contains('del')) return;
      event.preventDefault();
      const title = await askAgentTextPrompt({
        title: 'Переименовать проект',
        message: 'Новое название',
        value: proj.name || 'Проект',
      });
      if (title == null) return;
      const next = String(title).trim();
      if (!next) return;
      await window.schaiSystem.renameProject(proj.id, next);
      await refreshProjectList();
    });
    els.projectList.appendChild(row);
  }
  if (!(data.projects || []).length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.style.margin = '0';
    empty.style.fontSize = '12px';
    empty.textContent = 'Нет проектов — создайте папку или SSH.';
    els.projectList.appendChild(empty);
  }
}

function setProjectMenuOpen(open) {
  if (!els.projectMenu) return;
  els.projectMenu.hidden = !open;
}

async function handleProjectAction(act) {
  setProjectMenuOpen(false);
  try {
    if (act === 'open-folder') {
      const proj = await window.schaiSystem.openProjectFolder();
      await refreshProjectList();
      await applyActiveProject(proj);
      await loadActiveChat();
      return;
    }
    if (act === 'create-folder') {
      const name = await askAgentTextPrompt({
        title: 'Новый проект',
        message: 'Имя папки проекта',
        value: 'schai-project',
      });
      if (name == null || !String(name).trim()) return;
      const proj = await window.schaiSystem.createProjectFolder({ name: String(name).trim() });
      await refreshProjectList();
      await applyActiveProject(proj);
      await loadActiveChat();
      return;
    }
    if (act === 'create-worktree') {
      const name = await askAgentTextPrompt({
        title: 'Рабочая копия Git',
        message: 'Имя новой папки и ветки. Копия создаётся из последнего коммита текущего проекта.',
        value: 'agent-task',
      });
      if (!name?.trim()) return;
      const { project, branch } = await window.schaiSystem.createProjectWorktree(name);
      await refreshProjectList();
      await applyActiveProject(project);
      await loadActiveChat();
      appendStatus(`Открыта рабочая копия Git · ${branch}`);
      return;
    }
    if (act === 'add-ssh') await openSshSettings();
  } catch (error) {
    appendStatus(`Проект: ${error?.message || error}`);
  }
}

const TOOL_ICONS = {
  edit_file: 'edit',
  apply_patch: 'edit',
  glob_files: 'search',
  grep_files: 'search',
  web_search: 'globe',
  web_fetch: 'globe',
  todo_write: 'brain',
  ask_user: 'brain',
  corp_ask: 'brain',
  browser_fill: 'pointer',
  browser_click: 'pointer',
  browser_type: 'pointer',
  browser_navigate: 'globe',
  browser_snapshot: 'eye',
  browser_page_text: 'eye',
  list_folder: 'folder',
  read_file: 'file',
  write_file: 'edit',
  move_path: 'folder',
  copy_path: 'folder',
  delete_path: 'edit',
  apply_composer: 'edit',
  codebase_search: 'search',
  search_files: 'search',
  run_terminal: 'terminal',
  exec_command: 'terminal',
  write_stdin: 'terminal',
  serve_folder: 'terminal',
  open_path: 'external',
  system_info: 'cpu',
  system_diagnostics: 'cpu',
  network_diagnostics: 'globe',
  app_diagnostics: 'cpu',
  app_control: 'external',
  clipboard_read: 'file',
  clipboard_write: 'edit',
  desktop_screenshot: 'eye',
  open_system_settings: 'external',
  ssh_list: 'server',
  ssh_exec: 'server',
  sftp_list: 'server',
  sftp_read: 'server',
  sftp_write: 'server',
  metrika_status: 'chart',
  metrika_query: 'chart',
  metrika_manage: 'chart',
  google_status: 'globe',
  rsya_query: 'chart',
  assistant_briefing: 'brain',
  memory_read: 'brain',
  memory_write: 'brain',
  browser_info: 'globe',
  browser_tabs: 'globe',
  browser_navigate: 'globe',
  browser_snapshot: 'eye',
  browser_page_text: 'eye',
  browser_screenshot: 'eye',
  browser_click: 'pointer',
  browser_type: 'pointer',
  browser_wait: 'pointer',
  open_url: 'globe',
};

function looksLikeToolJson(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/^<tool_call>/i.test(t)) return true;
  if (/^\{[\s\S]*"(?:tool|name)"\s*:/.test(t)) return true;
  if (/^```(?:json)?\s*\{[\s\S]*"(?:tool|name)"\s*:/i.test(t)) return true;
  return false;
}

/** Hide escaped HTML dumps the model sometimes streams into chat. */
function looksLikeHtmlDump(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  if (/\\n\s*<\\?\/?(?:style|head|body|html|header|section|div|main|nav)\b/i.test(t)) {
    return true;
  }
  if (/^\s*<\\?\/?(?:style|head|body|html|header|section|div|main)\b/i.test(t)) return true;
  if (/class=\\?"(?:nav|hero|container|btn)/i.test(t) && /<\/?[a-z]/i.test(t) && t.length > 120) {
    return true;
  }
  if ((t.match(/<\/?[a-z][\w-]*/gi) || []).length >= 6 && t.length > 280) return true;
  return false;
}

function setEmptyVisible(show) {
  els.emptyState.classList.toggle('visible', !!show);
  els.transcript.classList.toggle('has-empty', !!show);
}

function scrollChatToEnd(node) {
  const scroller = els.stageScroll || els.transcript;
  if (node && typeof node.scrollIntoView === 'function') {
    try {
      node.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'auto' });
    } catch (_) {
      /* older Chromium */
    }
  }
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
}

function clearTranscript() {
  clearInterval(phaseTick);
  workingPage = null;
  els.transcript.innerHTML = '';
  streamEl = null;
  openToolCard = null;
  openToolGroup = null;
  thinkingEl = null;
}

function appendNode(node) {
  els.transcript.appendChild(node);
  setEmptyVisible(false);
  scrollChatToEnd(node);
  return node;
}

function appendUser(content, attachments) {
  closeToolGroup();
  streamEl = null;
  openToolCard = null;
  const el = document.createElement('div');
  el.className = 'msg-user';
  const text = document.createElement('div');
  text.textContent = String(content || '');
  if (String(content || '').trim()) el.appendChild(text);
  // Вложения остаются видны в сообщении: фото — миниатюрой, остальное — значком с именем.
  const list = Array.isArray(attachments) ? attachments : [];
  if (list.length) {
    const box = document.createElement('div');
    box.className = 'msg-attachments';
    for (const a of list) {
      const item = document.createElement('div');
      item.className = 'msg-attach';
      item.title = a.path || a.name || '';
      const isImage = a.kind === 'image' || /\.(png|jpe?g|gif|webp|heic|bmp)$/i.test(String(a.name || a.path || ''));
      if (isImage && window.schaiSystem?.readDocument) {
        const img = document.createElement('img');
        img.alt = a.name || 'фото';
        item.appendChild(img);
        window.schaiSystem
          .readDocument(a.path)
          .then((doc) => {
            if (doc?.dataUrl) img.src = doc.dataUrl;
            else item.classList.add('missing');
          })
          .catch(() => item.classList.add('missing'));
      }
      const name = document.createElement('span');
      name.textContent = `${isImage ? '🖼' : '📎'} ${a.name || String(a.path || '').split(/[\\/]/).pop()}`;
      item.appendChild(name);
      box.appendChild(item);
    }
    el.appendChild(box);
  }
  return appendNode(el);
}

function renderAssistantText(el, text, { streaming = false } = {}) {
  if (window.SchaiMarkdown?.render) {
    window.SchaiMarkdown.render(el, text, { streaming });
    return;
  }
  el.textContent = String(text || '');
}

function appendAssistant(content) {
  if (looksLikeHtmlDump(content) || looksLikeToolJson(content)) return null;
  closeToolGroup();
  streamEl = null;
  openToolCard = null;
  const el = document.createElement('div');
  el.className = 'msg-assistant';
  renderAssistantText(el, content);
  return appendNode(el);
}

function clearStream() {
  if (streamEl) {
    streamEl.remove();
    streamEl = null;
  }
}

function updateStream(full) {
  if (looksLikeToolJson(full) || looksLikeHtmlDump(full)) {
    clearStream();
    showThinking(looksLikeHtmlDump(full) ? 'Сохраняю на диск…' : 'Планирую действие…');
    return;
  }
  const text = String(full || '');
  if (!text.trim()) return;
  if (!streamEl) {
    streamEl = document.createElement('div');
    streamEl.className = 'msg-assistant';
    appendNode(streamEl);
  }
  renderAssistantText(streamEl, text, { streaming: true });
  scrollChatToEnd(streamEl);
}

function showThinking(content) {
  const label = String(content || 'Думаю…');
  if (!thinkingEl) {
    thinkingEl = document.createElement('div');
    thinkingEl.className = 'think-row';
    thinkingEl.innerHTML = `
      <span class="think-orb" aria-hidden="true"></span>
      <span class="think-label"></span>
      <span class="think-dots" aria-hidden="true"><i></i><i></i><i></i></span>
    `;
  }
  els.transcript.appendChild(thinkingEl);
  setEmptyVisible(false);
  clearInterval(phaseTick);
  const line = thinkingEl.querySelector('.think-label');
  line.textContent = label;
  const since = Date.now();
  if (!activeBot) phaseTick = setInterval(() => {
    if (!line.isConnected) return clearInterval(phaseTick);
    const sec = Math.floor((Date.now() - since) / 1000);
    if (sec >= 3) line.textContent = label + ' · ' + sec + ' с';
  }, 1000);
  thinkingEl.classList.add('active');
  scrollChatToEnd(thinkingEl);
}

function endThinking() {
  clearInterval(phaseTick);
  if (!thinkingEl) return;
  thinkingEl.classList.remove('active');
  thinkingEl.remove();
  thinkingEl = null;
}

function fillTextWithLinks(el, text) {
  el.textContent = '';
  const raw = String(text || '');
  const re = /(https?:\/\/[^\s<>"']+)/g;
  let last = 0;
  let match;
  while ((match = re.exec(raw))) {
    if (match.index > last) {
      el.appendChild(document.createTextNode(raw.slice(last, match.index)));
    }
    const url = match[1].replace(/[.,;:!?)]+$/, '');
    const trail = match[1].slice(url.length);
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
      el.appendChild(document.createTextNode('\n'));
    } else if (isImage) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = 'Сгенерировано';
      img.className = 'msg-media';
      img.loading = 'lazy';
      el.appendChild(img);
      el.appendChild(document.createTextNode('\n'));
    }
    const a = document.createElement('a');
    a.href = url;
    a.textContent = url;
    a.className = 'msg-link';
    a.addEventListener('click', (e) => {
      e.preventDefault();
      void window.schaiSystem.openInBrowser({ url });
    });
    el.appendChild(a);
    if (trail) el.appendChild(document.createTextNode(trail));
    last = match.index + match[1].length;
  }
  if (last < raw.length) el.appendChild(document.createTextNode(raw.slice(last)));
}

function appendStatus(content) {
  const text = String(content || '');
  if (/^Tool:\s*/i.test(text) || looksLikeToolJson(text)) {
    showThinking(text.replace(/^Tool:\s*/i, '') || 'Делаю шаг…');
    return thinkingEl;
  }
  if (/думаю|планирую|продолжаю|синхронизирую|работаю|делаю|проверяю|анализирую|готовлю|исправляю|повторяю|открываю|читаю|смотрю|ищу|запускаю/i.test(text) && !/https?:\/\//i.test(text)) {
    showThinking(text);
    return thinkingEl;
  }
  const el = document.createElement('div');
  el.className = 'msg-status';
  if (/https?:\/\//i.test(text)) fillTextWithLinks(el, text);
  else el.textContent = text;
  return appendNode(el);
}

function iconSvg(kind) {
  const paths = {
    folder: '<path d="M3 7h6l2 2h10v10H3z"/>',
    file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
    edit: '<path d="M4 16.5V20h3.5L18 9.5 14.5 6 4 16.5z"/>',
    search: '<circle cx="10" cy="10" r="5.5"/><path d="M14.5 14.5 19 19"/>',
    terminal: '<path d="M4 6h16v12H4z"/><path d="m7 10 3 2-3 2"/><path d="M12 14h4"/>',
    external: '<path d="M9 5H5v14h14v-4"/><path d="M11 13 19 5"/><path d="M13 5h6v6"/>',
    cpu: '<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    server: '<rect x="4" y="4" width="16" height="6" rx="1"/><rect x="4" y="14" width="16" height="6" rx="1"/><path d="M8 7h.01M8 17h.01"/>',
    brain: '<path d="M9 4a3 3 0 0 0-3 3v1a3 3 0 0 0 0 6v1a3 3 0 0 0 3 3"/><path d="M15 4a3 3 0 0 1 3 3v1a3 3 0 0 1 0 6v1a3 3 0 0 1-3 3"/><path d="M12 4v16"/>',
    globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4a14 14 0 0 1 0 16M12 4a14 14 0 0 0 0 16"/>',
    eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
    pointer: '<path d="M8 4v12l3-2 2 5 2-1-2-5h4z"/>',
    chart: '<path d="M4 19V5"/><path d="M4 19h16"/><path d="M8 17V10"/><path d="M12 17V7"/><path d="M16 17v-5"/>',
  };
  const d = paths[kind] || paths.cpu;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
}

function formatToolArgsPreview(tool, args) {
  if (!args || typeof args !== 'object') return '';
  if (tool === 'apply_composer' && Array.isArray(args.files)) {
    const paths = args.files
      .map((f) => (typeof f === 'string' ? f : f?.path))
      .filter(Boolean);
    if (!paths.length) return '';
    return paths.map((p) => `📄 ${p}`).join('\n');
  }
  if (args.path) return `📁 ${args.path}`;
  if (args.source || args.destination) {
    return `${args.source || '—'}${args.destination ? `\n→ ${args.destination}` : ''}`;
  }
  if (args.url) return `🌐 ${args.url}`;
  if (args.command) {
    const cmd = [args.command, ...(Array.isArray(args.args) ? args.args : [])].join(' ');
    return `$ ${cmd}`;
  }
  if (args.shell) return `$ ${args.shell}`;
  if (args.query) return `🔎 ${args.query}`;
  return '';
}

function startTool(label, tool, args, team) {
  clearStream();
  const kind = TOOL_ICONS[tool] || 'cpu';
  const card = document.createElement('div');
  card.className = 'tool-card running';
  const teamLabel = team || '';
  card.innerHTML = `
    <div class="head">
      <span class="tool-ico" data-kind="${escapeHtml(kind)}">${iconSvg(kind)}</span>
      <div class="title-wrap">
        ${teamLabel ? `<span class="team">${escapeHtml(teamLabel)}</span>` : ''}
        <span class="name">${escapeHtml(label || tool || 'Действие')}</span>
      </div>
      <span class="state run">в работе</span>
    </div>
    <div class="body collapsed"></div>
  `;
  const preview = formatToolArgsPreview(tool, args);
  const body = card.querySelector('.body');
  const head = card.querySelector('.head');
  // Компактно, как в Cursor: в шапке — что делаю и одна строка итога, подробности по клику.
  const sum = document.createElement('span');
  sum.className = 'sum';
  sum.textContent = preview ? preview.split('\n')[0].slice(0, 110) : '';
  head.querySelector('.title-wrap')?.appendChild(sum);
  if (body && preview) body.textContent = preview;
  head.addEventListener('click', () => {
    if (body && body.textContent.trim()) body.classList.toggle('collapsed');
  });
  openToolCard = card;
  card.dataset.tool = tool || '';
  card.dataset.target = toolTarget(tool, args);
  const group = ensureToolGroup();
  group.querySelector('.tg-body').appendChild(card);
  updateToolGroup(group);
  scrollChatToEnd(group);
  return card;
}

/* --- Шаги как у Claude: абзац «что делаю» → строка «Выполнил 3 команды, прочитал config ›» (раскрывается) --- */
let openToolGroup = null;

function toolTarget(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  const p = a.path || a.file || a.remotePath || (Array.isArray(a.files) ? (typeof a.files[0] === 'string' ? a.files[0] : a.files[0]?.path) : '');
  if (p) return String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
  if (a.url) return String(a.url).replace(/^https?:\/\//, '').slice(0, 40);
  if (a.hostId) return String(a.hostId);
  return '';
}

function ensureToolGroup() {
  if (openToolGroup && openToolGroup.isConnected) return openToolGroup;
  const group = document.createElement('div');
  group.className = 'tool-group running';
  group.innerHTML = `
    <button type="button" class="tg-head" aria-expanded="false">
      <span class="tg-text"></span><span class="tg-chev" aria-hidden="true">›</span>
    </button>
    <div class="tg-body"></div>`;
  group.querySelector('.tg-head').addEventListener('click', () => {
    const open = group.classList.toggle('open');
    group.querySelector('.tg-head').setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  openToolGroup = group;
  appendNode(group);
  return group;
}

function closeToolGroup() {
  if (openToolGroup) {
    openToolGroup.classList.remove('running');
    updateToolGroup(openToolGroup);
  }
  openToolGroup = null;
}

function ruPlural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function updateToolGroup(group) {
  const cards = [...group.querySelectorAll('.tool-card')];
  const by = (re) => cards.filter((c) => re.test(c.dataset.tool || ''));
  const names = (list) => [...new Set(list.map((c) => c.dataset.target).filter(Boolean))];
  const parts = [];
  const cmds = by(/^(run_terminal|exec_command|ssh_exec)$/);
  if (cmds.length) parts.push(`выполнил ${cmds.length} ${ruPlural(cmds.length, 'команду', 'команды', 'команд')}`);
  const reads = by(/^(read_file|read_document|sftp_read)$/);
  if (reads.length) {
    const n = names(reads);
    parts.push(n.length === 1 ? `прочитал <b>${escapeHtml(n[0])}</b>` : `прочитал ${reads.length} ${ruPlural(reads.length, 'файл', 'файла', 'файлов')}`);
  }
  const edits = by(/^(edit_file|apply_patch|write_file|apply_composer|sftp_write|write_document)$/);
  if (edits.length) {
    const n = names(edits);
    parts.push(n.length === 1 ? `изменил <b>${escapeHtml(n[0])}</b>` : `изменил ${n.length || edits.length} ${ruPlural(n.length || edits.length, 'файл', 'файла', 'файлов')}`);
  }
  if (by(/^(list_folder|grep_files|glob_files|search_files|codebase_search|sftp_list)$/).length) parts.push('искал по файлам');
  if (by(/diagnostics$|^system_info$/).length) parts.push('проверил систему');
  if (by(/^(web_search|web_fetch)$/).length) parts.push('искал в интернете');
  if (by(/^(browser_|page_|open_url)/).length) parts.push('работал со страницей');
  const known = /^(run_terminal|exec_command|write_stdin|ssh_exec|read_file|read_document|sftp_read|edit_file|apply_patch|write_file|apply_composer|sftp_write|write_document|list_folder|grep_files|glob_files|search_files|codebase_search|sftp_list|web_search|web_fetch|system_info|ssh_list|todo_write)$|diagnostics$|^(browser_|page_|open_url)/;
  const other = cards.filter((c) => !known.test(c.dataset.tool || ''));
  if (other.length) parts.push(`ещё ${other.length} ${ruPlural(other.length, 'шаг', 'шага', 'шагов')}`);
  if (!parts.length) parts.push(`${cards.length} ${ruPlural(cards.length, 'шаг', 'шага', 'шагов')}`);
  const fails = cards.filter((c) => c.classList.contains('fail')).length;
  let html = parts.join(', ');
  html = html.charAt(0).toUpperCase() + html.slice(1);
  if (fails) html += ` · <span class="tg-fail">${fails} ${ruPlural(fails, 'ошибка', 'ошибки', 'ошибок')}</span>`;
  const running = group.classList.contains('running') && cards.some((c) => c.classList.contains('running'));
  group.querySelector('.tg-text').innerHTML = running ? `${html}…` : html;
}

/** Абзац «что делаю и зачем» — остаётся в чате, как у Claude. */
function appendIntent(content) {
  const text = String(content || '').trim();
  if (!text) return null;
  closeToolGroup();
  streamEl = null;
  const el = document.createElement('div');
  el.className = 'msg-intent';
  renderAssistantText(el, text);
  return appendNode(el);
}

function finishTool(summary, ok) {
  if (!openToolCard) {
    startTool('Действие');
  }
  const state = openToolCard.querySelector('.state');
  const body = openToolCard.querySelector('.body');
  openToolCard.classList.remove('running');
  openToolCard.classList.add(ok ? 'ok' : 'fail');
  if (state) {
    state.textContent = ok ? 'готово' : 'ошибка';
    state.className = `state ${ok ? 'ok' : 'fail'}`;
  }
  const text = String(summary || '').trim();
  const sum = openToolCard.querySelector('.sum');
  if (text && !looksLikeToolJson(text)) {
    const first = text.split('\n').map((l) => l.trim()).find((l) => l && !/^\$ /.test(l)) || text.split('\n')[0];
    if (sum) sum.textContent = first.length > 110 ? `${first.slice(0, 110)}…` : first;
    if (body) {
      const limit = 6000;
      const prev = body.textContent.trim();
      body.textContent = (prev ? `${prev}\n\n` : '') + (text.length > limit ? `${text.slice(0, limit)}…` : text);
      body.classList.add('collapsed');
    }
  } else if (!ok && sum) sum.textContent = text.slice(0, 110);
  const group = openToolCard.closest('.tool-group');
  openToolCard = null;
  if (group) updateToolGroup(group);
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function askAgentTextPrompt({ title, message, value = '' } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('agentTextPrompt');
    const titleEl = document.getElementById('agentTextPromptTitle');
    const msgEl = document.getElementById('agentTextPromptMessage');
    const input = document.getElementById('agentTextPromptInput');
    const ok = document.getElementById('agentTextPromptOk');
    const cancel = document.getElementById('agentTextPromptCancel');
    if (!root || !input || !ok || !cancel) {
      resolve(null);
      return;
    }
    if (titleEl) titleEl.textContent = title || 'Ввод';
    if (msgEl) msgEl.textContent = message || '';
    input.value = String(value || '');
    root.hidden = false;
    const finish = (result) => {
      root.hidden = true;
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onKey);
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

function appendResultCard(message) {
  const card = document.createElement('div');
  card.className = 'result-card';
  const paths = Array.isArray(message.paths) ? message.paths : [];
  const url = message.url || '';
  const title = message.title || 'Результат';
  card.innerHTML = `
    <div class="result-head">${escapeHtml(title)}</div>
    <div class="result-body"></div>
  `;
  const body = card.querySelector('.result-body');
  const lines = [];
  if (message.summary && !looksLikeHtmlDump(message.summary)) {
    lines.push(String(message.summary));
  }
  for (const p of paths.slice(0, 20)) lines.push(`📄 ${p}`);
  if (url) lines.push(`🌐 ${url}`);
  body.textContent = lines.join('\n') || 'Готово';
  return appendNode(card);
}

/** Карточка готового документа (office_edit): открыть здесь, в программе macOS, показать в Finder. */
function appendFileCard(message) {
  const filePath = String(message.path || message.content || '');
  if (!filePath) return null;
  const name = filePath.split(/[\\/]/).pop();
  const folder = filePath.slice(0, filePath.length - name.length).replace(/\/$/, '');
  const icon = /\.pdf$/i.test(name) ? 'PDF' : /\.xlsx?$/i.test(name) ? 'XLS' : /\.docx?$/i.test(name) ? 'DOC' : 'FILE';
  const card = document.createElement('div');
  card.className = 'file-card';
  card.innerHTML = `
    <div class="file-ico" data-kind="${icon}">${icon}</div>
    <div class="file-meta"><div class="file-name"></div><div class="file-sub"></div></div>
    <div class="file-actions">
      <button type="button" class="btn-ghost btn-compact" data-act="view">Открыть здесь</button>
      <button type="button" class="btn-ghost btn-compact" data-act="app">В программе</button>
      <button type="button" class="btn-ghost btn-compact" data-act="finder">В Finder</button>
    </div>`;
  card.querySelector('.file-name').textContent = name;
  card.querySelector('.file-sub').textContent = `${message.created ? 'Создан' : 'Сохранён'} · ${folder}${message.note ? ` · ${message.note}` : ''}`;
  card.title = filePath;
  card.addEventListener('click', (e) => {
    const act = e.target?.dataset?.act;
    if (act === 'view') void previewFileInViewer(filePath);
    else if (act === 'app') window.schaiSystem.openPath(filePath).catch((err) => appendStatus(`Открыть: ${err?.message || err}`));
    else if (act === 'finder') window.schaiSystem.ideRevealInFolder(filePath).catch((err) => appendStatus(`Finder: ${err?.message || err}`));
  });
  return appendNode(card);
}

/** Агент сохранил документ — если он (или его исходник) открыт слева, показываем новую версию. */
function refreshViewerAfterSave(message) {
  const saved = String(message.path || '');
  const source = String(message.source || '');
  const open = viewerOpenFile?.path || '';
  if (!saved || !open) return;
  if (open === saved || (source && (open === source || source.endsWith(open.split('/').pop() || '\u0000')))) void previewFileInViewer(saved);
}

let todoCard = null;

function renderTodoCard(todos) {
  const list = Array.isArray(todos) ? todos : [];
  if (!list.length) return null;
  const done = list.filter((t) => t.status === 'completed').length;
  if (!todoCard || !todoCard.isConnected) {
    todoCard = document.createElement('div');
    todoCard.className = 'todo-card';
    appendNode(todoCard);
  } else {
    els.transcript.appendChild(todoCard);
  }
  todoCard.innerHTML = `
    <div class="head">
      <span class="tool-ico" data-kind="brain">${iconSvg('brain')}</span>
      <div class="title-wrap"><span class="team">Plan</span><span class="name">План задачи</span></div>
      <span class="state ${done === list.length ? 'ok' : 'run'}">${done}/${list.length}</span>
    </div>
    <ul class="todo-list"></ul>
  `;
  const ul = todoCard.querySelector('.todo-list');
  for (const item of list) {
    const li = document.createElement('li');
    li.className = `todo-item ${item.status || 'pending'}`;
    const mark = item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '▶' : '○';
    li.innerHTML = `<span class="mark">${mark}</span><span class="text"></span>`;
    li.querySelector('.text').textContent = item.content || '';
    ul.appendChild(li);
  }
  scrollChatToEnd(todoCard);
  return todoCard;
}

function renderMessage(message) {
  const type = message.type || message.role;
  if (type === 'todo') {
    let todos = [];
    try {
      todos = JSON.parse(message.content || '[]');
    } catch {
      todos = [];
    }
    todoCard = null;
    renderTodoCard(todos);
    return;
  }
  if ((type === 'tool_start' || type === 'tool_result') && message.tool === 'todo_write') return;
  if (type === 'user') appendUser(message.content, message.attachments);
  else if (type === 'assistant') {
    if (looksLikeToolJson(message.content) || looksLikeHtmlDump(message.content)) return;
    appendAssistant(message.content);
  } else if (type === 'status' || type === 'thinking') appendStatus(message.content);
  else if (type === 'intent') appendIntent(message.content);
  else if (type === 'tool_start') {
    startTool(message.label || message.content, message.tool, message.args, message.team);
  } else if (type === 'tool_result') {
    finishTool(message.summary || message.content, message.ok !== false);
  } else if (type === 'result') {
    appendResultCard(message);
  } else if (type === 'file') {
    appendFileCard(message);
  }
}

let cloudMode = false;
let cloudTag = null;
let cloudSelected = null;
let cloudRows = [];
let cloudEpoch = 0;
let cloudLoading = false;
let cloudSignature = '';
const cloudStatus = document.getElementById('cloudStatus');
const cloudRefresh = document.getElementById('cloudRefresh');
const cloudCopy = document.getElementById('cloudCopy');
const localChats = document.getElementById('localChats');
const cloudChats = document.getElementById('cloudChats');

function setCloudMode(enabled) {
  ++cloudEpoch;
  cloudLoading = false;
  cloudMode = enabled;
  cloudTag = null;
  cloudSelected = null;
  cloudRows = [];
  cloudSignature = '';
  localChats.setAttribute('aria-pressed', String(!enabled));
  cloudChats.setAttribute('aria-pressed', String(enabled));
  cloudRefresh.hidden = cloudStatus.hidden = !enabled;
  cloudCopy.hidden = true;
  document.getElementById('chatScopeTitle').textContent = enabled ? 'Schai GPT' : 'Чаты проекта';
  document.getElementById('chatPrivacy').textContent = enabled
    ? 'В Schai.ru сохраняется текст вопросов и ответов. Файлы и журнал действий остаются на компьютере.'
    : 'Чаты проекта хранятся на этом компьютере';
}

function syncStatus(text, error = false) {
  cloudStatus.textContent = text;
  cloudStatus.classList.toggle('sync-error', error);
}

function showCloudList() {
  els.chatList.replaceChildren();
  const rows = cloudRows.slice();
  if (cloudSelected && !rows.some(row => row.id === cloudSelected.id)) rows.unshift(cloudSelected);
  for (const item of rows) {
    const button = document.createElement('button');
    button.className = 'chat-item' + (item.id === cloudSelected?.id ? ' active' : '');
    button.type = 'button';
    const box = document.createElement('div');
    for (const [cls, value] of [['title', item.title], ['meta', item.updatedAt ? formatTime(item.updatedAt) : 'Новый чат']]) {
      const line = document.createElement('div');
      line.className = cls;
      line.textContent = value;
      box.appendChild(line);
    }
    button.appendChild(box);
    button.addEventListener('click', () => void refreshCloud(item.id));
    els.chatList.appendChild(button);
  }
}

async function refreshCloud(target, afterRun = false) {
  if (!cloudMode || (runInFlight && !afterRun) || (cloudLoading && !target)) return;
  const epoch = ++cloudEpoch;
  cloudLoading = true;
  if (target || !cloudTag) syncStatus('Синхронизация…');
  try {
    const data = await window.schaiSystem.cloud({ action: 'list', tag: cloudTag });
    if (epoch !== cloudEpoch) return;
    cloudTag = data.tag;
    cloudRows = data.chats;
    const id = target || cloudSelected?.id;
    let item = cloudRows.find(row => row.id === id);
    if (!item && cloudSelected?.draft && !target) item = cloudSelected;
    if (!item && !target && !cloudSelected) item = cloudRows[0];
    if (id && id !== '+' && !item) {
      cloudSelected = null;
      activeId = null;
      clearTranscript();
      setEmptyVisible(true);
      els.chatTitle.textContent = 'Schai.ru';
      showCloudList();
      syncStatus('Чата больше нет в списке. Выберите другой.', true);
      return;
    }
    const chat = await window.schaiSystem.cloud(item
      ? { action: 'open', id: item.id, tag: cloudTag }
      : { action: 'new', tag: cloudTag });
    if (epoch !== cloudEpoch) return;
    cloudSelected = item || { id: chat.id, draft: true, title: 'Новый чат' };
    activeId = 'cloud:' + cloudTag + ':' + chat.id;
    els.chatTitle.textContent = 'Schai.ru · ' + cloudSelected.title;
    const signature = activeId + ':' + JSON.stringify(chat.messages.map(m => [m.seq, m.parts]));
    if (cloudSignature !== signature) {
      const scroller = els.stageScroll || els.transcript;
      const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60;
      const oldScroll = scroller.scrollTop;
      clearTranscript();
      setEmptyVisible(!chat.messages.some(m => m.parts?.length));
      for (const m of chat.messages) {
        for (const part of m.parts || []) renderCloudPart(m.role, part);
      }
      if (!target && !atBottom) scroller.scrollTop = oldScroll;
      cloudSignature = signature;
    }
    showCloudList();
    syncStatus(chat.messages.length === 200 ? 'Последние 200 сообщений · синхронизировано' :
      chat.messages.length ? 'Синхронизировано' : 'Сообщения появятся на Schai.ru');
  } catch (e) {
    if (epoch !== cloudEpoch) return;
    if (/Войдите|HTTP 40[13]/.test(e.message)) {
      setCloudMode(true);
      activeId = null;
      els.chatTitle.textContent = 'Schai.ru';
      clearTranscript();
      setEmptyVisible(true);
      showCloudList();
      syncStatus('Войдите в Schai.ru и нажмите ↻.', true);
    } else syncStatus('Нет связи с Schai.ru. Повторим синхронизацию автоматически.', true);
  } finally {
    if (epoch === cloudEpoch) cloudLoading = false;
  }
}

cloudCopy.addEventListener('click', async () => {
  if (runInFlight || cloudMode || activeBot) return;
  const id = activeId;
  cloudCopy.disabled = true;
  try {
    const copied = await window.schaiSystem.cloud({ action: 'copy', id });
    if (!copied || id !== activeId || cloudMode || activeBot || runInFlight) return;
    setCloudMode(true);
    cloudTag = copied.tag;
    activeId = null;
    clearTranscript();
    showCloudList();
    await refreshCloud(copied.id);
  } catch (error) {
    appendStatus(String(error?.message || error).replace(/^.*?Error: /, ''));
  } finally {
    cloudCopy.disabled = false;
  }
});

cloudChats.addEventListener('click', () => {
  if (runInFlight) return;
  if (cloudMode) return void refreshCloud();
  leaveBotChat();
  setCloudMode(true);
  activeId = null;
  clearTranscript();
  els.chatTitle.textContent = 'Schai.ru';
  showCloudList();
  void refreshCloud();
});
localChats.addEventListener('click', () => {
  if (!runInFlight && (cloudMode || activeBot)) void loadActiveChat();
});
cloudRefresh.addEventListener('click', () => void refreshCloud());
function pollCloud() {
  if (cloudMode && !document.hidden && !runInFlight && !cloudLoading) void refreshCloud();
}
window.addEventListener('focus', pollCloud);
document.addEventListener('visibilitychange', pollCloud);
setInterval(pollCloud, 30000);
window.schaiSystem.onCloudReset(() => {
  if (!cloudMode) return;
  if (runInFlight) void stopAgent();
  setCloudMode(false);
  els.input.value = '';
  clearTranscript();
  els.chatList.replaceChildren();
  void loadActiveChat();
});

function renderCloudPart(role, part) {
  if (part.type === 'text') {
    const content = part.text || 'Вложение доступно на Schai.ru';
    if (role !== 'assistant' || (!looksLikeHtmlDump(content) && !looksLikeToolJson(content))) {
      renderMessage({role, content});
      return;
    }
    const raw = document.createElement('pre');
    raw.className = 'msg-assistant cloud-raw';
    raw.textContent = content;
    appendNode(raw);
    return;
  }
  const block = document.createElement('details');
  block.className = 'cloud-plan';
  const head = document.createElement('summary');
  const title = document.createElement('strong');
  title.textContent = part.title;
  head.append(title);
  block.append(head);
  if (part.type === 'plan') {
    const count = document.createElement('span');
    const done = part.steps.filter(s => s.status === 'done').length;
    count.textContent = part.status + ' · ' + done + '/' + part.steps.length;
    head.append(count);
    const list = document.createElement('ol');
    const states = {done:'Выполнено',pending:'В плане',running:'В работе',failed:'Ошибка',skipped:'Пропущено'};
    for (const step of part.steps) {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = states[step.status];
      label.className = step.status;
      row.append(label, document.createTextNode(step.label));
      list.append(row);
    }
    block.append(list);
  }
  if (part.summary || part.text) {
    const note = document.createElement('p');
    note.textContent = part.summary || part.text;
    block.append(note);
  }
  appendNode(block);
}

async function refreshChatList() {
  if (cloudMode) return showCloudList();
  const data = await window.schaiSystem.listConversations(
    activeProjectId ? { projectId: activeProjectId } : {}
  );
  if (cloudMode) return;
  activeId = data.activeId;
  cloudCopy.hidden = !!activeBot || !data.conversations.some(c => c.id === activeId && c.messageCount > 0);
  els.chatList.innerHTML = '';
  for (const item of data.conversations || []) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `chat-item${item.id === activeId && !activeBot ? ' active' : ''}`;
    row.innerHTML = `
      <div>
        <div class="title"></div>
        <div class="meta"></div>
      </div>
      <span class="del" title="Удалить">×</span>
    `;
    row.querySelector('.title').textContent = item.title || 'Новый чат';
    row.querySelector('.meta').textContent = formatTime(item.updatedAt);
    row.title = 'Двойной клик — переименовать';
    row.addEventListener('click', (event) => {
      if (event.target.classList.contains('del')) {
        event.stopPropagation();
        void removeChat(item.id);
        return;
      }
      void openChat(item.id);
    });
    row.addEventListener('dblclick', async (event) => {
      if (event.target.classList.contains('del')) return;
      event.preventDefault();
      event.stopPropagation();
      const title = await askAgentTextPrompt({
        title: 'Переименовать чат',
        message: 'Новое название',
        value: item.title || 'Новый чат',
      });
      if (title == null) return;
      const next = String(title).trim();
      if (!next) return;
      await window.schaiSystem.renameConversation(item.id, next);
      await refreshChatList();
      if (item.id === activeId && els.chatTitle) els.chatTitle.textContent = next;
    });
    els.chatList.appendChild(row);
  }
}

// ── Боты мессенджера schai.ru (Делегат корпоративного портала и др.) ─────────────────────
// Переписка общая с мессенджером: что написали здесь — видно там, и наоборот.

async function refreshBotList() {
  const box = document.getElementById('railBots');
  const list = document.getElementById('botList');
  if (!box || !list) return;
  let data = null;
  try {
    data = await window.schaiSystem.bots();
  } catch {
    data = null;
  }
  const bots = data?.bots || [];
  box.hidden = !bots.length;
  list.innerHTML = '';
  for (const bot of bots) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `chat-item bot-item${activeBot?.conversationId === bot.conversationId ? ' active' : ''}`;
    row.innerHTML = `
      <span class="bot-ava" aria-hidden="true"></span>
      <div>
        <div class="title"></div>
        <div class="meta"></div>
      </div>
    `;
    // Аватар — буквой: CSP окна агента не пускает внешние картинки.
    row.querySelector('.bot-ava').textContent = (bot.name || '?').slice(0, 1).toUpperCase();
    row.querySelector('.title').textContent = bot.name;
    row.querySelector('.meta').textContent = bot.delegat
      ? 'Корпоративный ИИ'
      : bot.username
        ? `@${bot.username}`
        : 'Бот';
    row.title = bot.delegat
      ? 'Делегат: задачи уходят ИИ-агенту корпоративного портала, как в мессенджере schai.ru'
      : 'Чат с ботом — как в мессенджере schai.ru';
    row.addEventListener('click', () => void openBotChat(bot));
    list.appendChild(row);
  }
}

function renderBotMessage(m) {
  if (m.mine) appendUser(m.content);
  else appendAssistant(m.content);
}

async function openBotChat(bot) {
  if (cloudMode) setCloudMode(false);
  stopBotPoll();
  activeBot = bot;
  botLastId = 0;
  // В чате с ботом модель и «Ручной/Авто» не участвуют — прячем, чтобы не путать.
  document.body.classList.add('bot-mode');
  const hint = document.getElementById('botModeHint');
  if (hint) hint.textContent = bot.delegat ? 'Чат с Делегатом · корпоративный ИИ, токены Schai не тратятся' : `Чат с ботом ${bot.username ? '@' + bot.username : bot.name}`;
  els.chatTitle.textContent = bot.name;
  clearTranscript();
  setEmptyVisible(false);
  appendStatus(
    bot.delegat
      ? 'Делегат — ИИ-агент корпоративного портала. Задача уходит туда, как из мессенджера schai.ru; ответ обычно через 2–5 мин. /new — новый разговор, /stop — остановить.'
      : `Чат с ботом ${bot.username ? '@' + bot.username : bot.name} — как в мессенджере schai.ru.`
  );
  try {
    const history = await window.schaiSystem.botHistory({ conversationId: bot.conversationId });
    for (const m of history || []) {
      renderBotMessage(m);
      botLastId = Math.max(botLastId, m.id);
    }
  } catch (error) {
    appendStatus(`Переписка: ${error?.message || error}`);
  }
  await refreshBotList();
  await refreshChatList();
  startBotPoll();
  focusComposer();
}

function leaveBotChat() {
  if (!activeBot) return;
  activeBot = null;
  document.body.classList.remove('bot-mode');
  stopBotPoll();
  void refreshBotList();
}

function stopBotPoll() {
  if (botPollTimer) clearInterval(botPollTimer);
  botPollTimer = null;
}

/** Новые сообщения (уведомления портала, ответы, написанное с телефона) — пока чат открыт. */
function startBotPoll() {
  stopBotPoll();
  botPollTimer = setInterval(async () => {
    if (!activeBot || busy) return;
    const bot = activeBot;
    try {
      const fresh = await window.schaiSystem.botHistory({ conversationId: bot.conversationId, afterId: botLastId });
      if (activeBot !== bot || busy) return;
      for (const m of fresh || []) {
        if (m.id <= botLastId) continue;
        renderBotMessage(m);
        botLastId = m.id;
      }
    } catch {
      /* сеть моргнула — следующий круг */
    }
  }, 8000);
}

async function askBotChat(text) {
  const bot = activeBot;
  const myGen = ++runGen;
  runInFlight = true;
  setComposerBusy(true);
  if (pendingAttachments.length) {
    appendStatus('Боту уходит только текст — файлы не прикрепляются.');
    pendingAttachments = [];
    renderAttachments();
  }
  els.input.value = '';
  const before = botLastId;
  appendUser(text);
  const label = bot.delegat ? 'Корпоративный ИИ работает…' : 'Жду ответ бота…';
  const t0 = Date.now();
  showThinking(label);
  const tick = setInterval(() => {
    if (myGen !== runGen) return;
    const sec = Math.round((Date.now() - t0) / 1000);
    showThinking(`${label} ${sec < 60 ? `${sec} с` : `${Math.floor(sec / 60)} мин ${String(sec % 60).padStart(2, '0')} с`}`);
  }, 1000);
  try {
    const r = await window.schaiSystem.botSend({ botId: bot.botId, conversationId: bot.conversationId, text });
    if (myGen !== runGen || activeBot !== bot) return;
    endThinking();
    // Ответ показываем сообщениями, как в мессенджере (вместе с уведомлениями, пришедшими за это время).
    let shown = false;
    try {
      const fresh = await window.schaiSystem.botHistory({ conversationId: bot.conversationId, afterId: before });
      for (const m of fresh || []) {
        if (m.id > botLastId && !(m.mine && m.id === r.messageId)) {
          renderBotMessage(m);
          if (!m.mine) shown = true;
        }
        botLastId = Math.max(botLastId, m.id);
      }
    } catch {
      /* покажем склеенный ответ ниже */
    }
    if (!shown && r?.answer) appendAssistant(r.answer);
    botLastId = Math.max(botLastId, Number(r?.lastId) || 0);
  } catch (error) {
    const msg = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    if (myGen === runGen && !/abort/i.test(msg)) {
      endThinking();
      appendStatus(msg);
    }
  } finally {
    clearInterval(tick);
    runInFlight = false;
    if (myGen === runGen) setComposerBusy(false);
    focusComposer();
  }
}

function formatTime(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

async function openChat(id) {
  if (cloudMode) setCloudMode(false);
  leaveBotChat();
  const conv = await window.schaiSystem.openConversation(id);
  activeId = conv.id;
  els.chatTitle.textContent = conv.title || 'Новый чат';
  clearTranscript();
  const messages = conv.messages || [];
  if (!messages.length) setEmptyVisible(true);
  else {
    setEmptyVisible(false);
    for (const message of messages) renderMessage(message);
  }
  await refreshChatList();
}

async function loadActiveChat() {
  if (cloudMode) setCloudMode(false);
  leaveBotChat();
  const conv = await window.schaiSystem.getConversation(null);
  activeId = conv.id;
  els.chatTitle.textContent = conv.title || 'Новый чат';
  clearTranscript();
  const messages = conv.messages || [];
  if (!messages.length) setEmptyVisible(true);
  else {
    setEmptyVisible(false);
    for (const message of messages) renderMessage(message);
  }
  await refreshChatList();
}

async function removeChat(id) {
  await window.schaiSystem.deleteConversation(id);
  await loadActiveChat();
}

function focusComposer() {
  requestAnimationFrame(() => {
    if (els.input.disabled) return;
    els.input.focus({ preventScroll: true });
  });
}

const SEND_ICON_ARROW = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
const SEND_ICON_STOP = '<svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" fill="currentColor"/></svg>';

function setComposerBusy(on) {
  busy = on;
  if (els.send) {
    // Круглая кнопка со значком (как в Cursor): стрелка — отправить, квадрат — остановить.
    els.send.innerHTML = on ? SEND_ICON_STOP : SEND_ICON_ARROW;
    els.send.classList.toggle('btn-stop', on);
    els.send.disabled = false;
    els.send.setAttribute('aria-label', on ? 'Остановить агента' : 'Отправить');
    els.send.title = on ? 'Остановить' : 'Отправить (Enter)';
  }
  if (els.input) {
    if (on) els.input.setAttribute('aria-busy', 'true');
    else els.input.removeAttribute('aria-busy');
  }
}

async function stopAgent() {
  runGen += 1;
  runInFlight = false;
  endThinking();
  setComposerBusy(false);
  try {
    await window.schaiSystem.cancel();
  } catch (_) {
    /* ignore */
  }
  focusComposer();
}

function buildIdeContext() {
  const editor = window.SchaiEditor;
  const tabs = editor?.listTabs?.() || [];
  const active = editor?.getActiveTab?.();
  // Открыт просмотр (PDF, Word, фото…) — на экране он, а не вкладка редактора под ним.
  const viewer = viewerOpenFile && !document.getElementById('editorViewer')?.hidden ? { ...viewerOpenFile } : null;
  if (!tabs.length && !viewer) return null;
  return {
    viewer,
    tabs: tabs.map((tab) => ({
      path: tab.path,
      label: tab.label,
      root: tab.root,
      hostId: tab.hostId,
      dirty: !!tab.dirty,
      active: !viewer && tab.key === active?.key,
      preview:
        !viewer && tab.key === active?.key ? String(editor.getValue(tab) || '').slice(0, 8000) : '',
    })),
  };
}

function renderAttachments() {
  if (!els.composerAttachments) return;
  if (!pendingAttachments.length) {
    els.composerAttachments.hidden = true;
    els.composerAttachments.innerHTML = '';
    return;
  }
  els.composerAttachments.hidden = false;
  els.composerAttachments.innerHTML = '';
  for (const file of pendingAttachments) {
    const chip = document.createElement('span');
    chip.className = 'attach-chip';
    chip.textContent = file.name || file.path.split(/[/\\]/).pop();
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'attach-chip-rm';
    rm.textContent = '×';
    rm.title = 'Убрать';
    rm.addEventListener('click', () => {
      pendingAttachments = pendingAttachments.filter((f) => f.path !== file.path);
      renderAttachments();
    });
    chip.appendChild(rm);
    els.composerAttachments.appendChild(chip);
  }
}

async function ask(value) {
  let text = String(value || '').trim();
  if (!text && !pendingAttachments.length) return;
  // «Стоп» without a live request is a stale badge — send instead of swallowing.
  if (busy && runInFlight) return;
  if (window.SchaiModelSources?.switching()) return;
  if (activeBot) {
    if (text) await askBotChat(text);
    return;
  }
  // A direct local setup request opens the corresponding controls. Never parse
  // credentials from chat text or pass the command to the model as a side effect.
  if (!pendingAttachments.length && /^(?:подключи|настрой|помоги подключить|открой настройки)\s+(?:мне\s+)?(?:telegram|телеграмм?|телегу|max|макс|openrouter|свой api|gigachat|deepseek|yandexgpt|модели|мессенджеры|расписание|автоматизацию)[.!]?$/i.test(text)) {
    els.input.value = '';
    autosizeComposer();
    if (/telegram|телег|макс|max|мессенджер/i.test(text)) document.getElementById('setupBots').click();
    else if (/расписание|автоматизацию/i.test(text)) document.getElementById('autoRail').click();
    else {
      await refreshSetup();
      setDrawerOpen(true);
      providerPreset.scrollIntoView({block:'center'});
      providerPreset.focus();
    }
    return;
  }
  if (cloudMode && (!cloudSelected || cloudLoading)) {
    syncStatus('Дождитесь загрузки чата или нажмите ↻.', true);
    return;
  }
  if (cloudMode && (!text || text.length > 20000)) {
    syncStatus('Введите текст длиной от 1 до 20 000 символов.', true);
    return;
  }
  const cloud = cloudMode ? { tag: cloudTag, id: cloudSelected.id, draft: !!cloudSelected.draft, text } : null;
  const myGen = ++runGen;
  runInFlight = true;
  setComposerBusy(true);
  const attachments = pendingAttachments.slice();
  pendingAttachments = [];
  renderAttachments();
  els.input.value = '';
  setEmptyVisible(false);
  focusComposer();
  try {
    if (window.SchaiMentions?.enrichComposerPrompt) {
      const enriched = await window.SchaiMentions.enrichComposerPrompt(text);
      text = enriched.text;
    }
    await window.schaiSystem.ask({
      cloud,
      text,
      tabId: document.getElementById('agentTargetTab').value,
      visibleModel: els.model?.value,
      attachments,
      ideContext: buildIdeContext(),
    });
    if (myGen !== runGen) return;
    if (cloud) {
      if (cloudMode && cloudTag === cloud.tag) await refreshCloud(null, true);
      return;
    }
    await refreshChatList();
    const conv = await window.schaiSystem.getConversation(activeId);
    if (conv?.title) els.chatTitle.textContent = conv.title;
  } catch (error) {
    if (cloud && myGen === runGen && cloud.tag === cloudTag && !els.input.value) els.input.value = cloud.text;
    if (myGen === runGen) appendStatus(`Ошибка: ${error?.message || error}`);
  } finally {
    runInFlight = false;
    if (myGen === runGen) setComposerBusy(false);
    focusComposer();
  }
}

document.getElementById('setupMcp').onclick=()=>{
  setDrawerOpen(false);
  void window.SchaiLayout.save({panels:true,panelTab:'mcp'});
};

function setDrawerOpen(open) {
  els.drawer.hidden = !open;
  els.backdrop.hidden = !open;
}

let externalProviders = [];
const providerSelect = document.getElementById('providerSelect');
const providerApiFormat = document.getElementById('providerApiFormat');

const providerPreset = document.getElementById('providerPreset');
const providerFolder = document.getElementById('providerFolder');
const providerScope = document.getElementById('providerScope');
const providerTools = document.getElementById('providerToolProtocol');
const providerPresets = [
  { name: 'Яндекс AI Studio · YandexGPT', url: 'https://ai.api.cloud.yandex.net/v1', service: 'yandex', models: ['yandexgpt/latest', 'yandexgpt-lite/latest'] },
  { name: 'Сбер · GigaChat', url: 'https://api.giga.chat/v1', service: 'giga', models: ['GigaChat-2', 'GigaChat-2-Pro', 'GigaChat-2-Max'] },
  { name: 'Cloud.ru · подписка Foundation Models', url: 'https://foundation-models.api.cloud.ru/v1', service: 'cloudru', models: [] },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', models: ['openrouter/auto'] },
  { name: 'DeepSeek', url: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-v4-pro'] },
  { name: 'SiliconFlow · Китай', url: 'https://api.siliconflow.cn/v1', models: ['deepseek-ai/DeepSeek-V4-Flash', 'moonshotai/Kimi-K2.7-Code'] },
  { name: 'Alibaba Cloud · Сингапур', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max'] },
  { name: 'Alibaba Cloud · Пекин', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max'] },
  { name: 'OpenAI', url: 'https://api.openai.com/v1', format: 'responses', models: [] },
  { name: 'Anthropic', url: 'https://api.anthropic.com/v1', format: 'anthropic-messages', models: [] },
];
for (const preset of providerPresets) providerPreset.add(new Option(preset.name, preset.url));

const routerButton = document.getElementById('loadRouterModels');
let catalogRequest = 0;
routerButton.onclick = async () => {
  const request = ++catalogRequest;
  const status = document.getElementById('providerStatus');
  const cloud = providerPresets.some(p => p.service === 'cloudru' && p.url === providerPreset.value);
  const name = cloud ? 'Cloud.ru' : 'OpenRouter';
  routerButton.disabled = true;
  status.textContent = 'Запрашиваю модели ' + name + '…';
  try {
    const ids = await (cloud ? window.schaiSystem.cloudRuModels() : window.schaiSystem.routerModels());
    if (request !== catalogRequest) return;
    document.getElementById('providerModels').replaceChildren(...ids.map(id => new Option(id, id)));
    status.textContent = 'Загружено моделей ' + name + ' — ' + ids.length + '. Введите часть названия в поле «Модель».';
    document.getElementById('providerModel').focus();
  } catch {
    if (request === catalogRequest) status.textContent = 'Каталог ' + name + ' недоступен. Можно вписать ID модели вручную.';
  } finally {
    if (request === catalogRequest) routerButton.disabled = false;
  }
};

function showProviderModels(preset) {
  ++catalogRequest;
  const cloud = preset?.service === 'cloudru';
  document.getElementById('cloudRuHelp').hidden = !cloud;
  routerButton.hidden = !cloud && preset?.name !== 'OpenRouter';
  routerButton.disabled = false;
  routerButton.textContent = cloud ? 'Загрузить каталог Cloud.ru' : 'Обновить список из OpenRouter';
  const yandex = preset?.service === 'yandex';
  const giga = preset?.service === 'giga';
  providerFolder.parentElement.hidden = !yandex;
  providerFolder.required = yandex;
  providerScope.parentElement.hidden = !giga;
  document.getElementById('providerKeyLabel').textContent = giga ? 'Ключ авторизации GigaChat (Authorization Key)' : cloud ? 'Пользовательский ключ Cloud.ru (Key Secret)' : 'API-ключ';
  providerApiFormat.disabled = giga || yandex || cloud;
  if (cloud) providerApiFormat.value = 'chat-completions';
  providerTools.disabled = giga;
  if (giga || yandex) {
    providerApiFormat.value = 'chat-completions';
    providerTools.value = 'text';
  }
  document.getElementById('providerModels').replaceChildren(
    ...(preset?.models || []).map((model) => new Option(model, model))
  );
}

providerPreset.addEventListener('change', () => {
  const preset = providerPresets.find((item) => item.url === providerPreset.value);
  // A template always starts a separate profile. Existing credentials stay bound to their endpoint.
  providerSelect.value = 'new';
  paintExternalProvider(null);
  if (preset) {
    providerPreset.value = preset.url;
    document.getElementById('providerUrl').value = preset.url;
    document.getElementById('providerModel').value = preset.models[0] || '';
    document.getElementById('providerName').value = preset.name;
    providerApiFormat.value = preset.format || 'chat-completions';
    if (preset.service === 'cloudru') providerTools.value = 'text';
    showProviderModels(preset);
    syncProviderAddressHint();
  }
  document.getElementById('providerStatus').textContent = '';
});

document.getElementById('providerUrl').addEventListener('input', () => {
  const url = document.getElementById('providerUrl').value.trim().replace(/(?:\/chat\/completions)?\/?$/, '');
  const preset = providerPresets.find(item => item.url === url);
  if (preset?.service === 'cloudru' && providerPreset.value !== url) providerTools.value = 'text';
  providerPreset.value = preset?.url || 'custom';
  showProviderModels(preset);
  const key = document.getElementById('providerKey');
  key.value = '';
  key.placeholder = 'Ключ провайдера';
  document.getElementById('providerStatus').textContent = '';
});

function syncProviderAddressHint() {
  document.getElementById('providerUrl').placeholder = {
    'chat-completions': 'https://api.deepseek.com',
    responses: 'https://api.openai.com/v1',
    'anthropic-messages': 'https://api.anthropic.com/v1',
  }[providerApiFormat.value];
}

providerApiFormat.addEventListener('change', syncProviderAddressHint);

function paintExternalProvider(provider) {
  const base = provider?.url?.replace(/\/(?:chat\/completions|responses|messages)$/, '');
  const preset = providerPresets.find((item) => item.url === base);
  providerPreset.value = preset?.url || 'custom';
  providerFolder.value = provider?.folderId || '';
  providerScope.value = provider?.scope || 'GIGACHAT_API_PERS';
  document.getElementById('providerName').value = provider?.name || '';
  document.getElementById('providerUrl').value = provider?.url || '';
  document.getElementById('providerModel').value = provider?.model || '';
  providerApiFormat.value = provider?.apiFormat || 'chat-completions';
  syncProviderAddressHint();
  providerTools.value = provider?.toolProtocol || 'native';
  showProviderModels(preset);
  if (preset?.service !== 'giga' && provider) providerTools.value = provider.toolProtocol;
  const key = document.getElementById('providerKey');
  key.value = '';
  key.placeholder = provider?.hasKey ? 'Ключ сохранён' : 'Ключ провайдера';
  document.getElementById('providerUse').hidden = !provider;
  document.getElementById('providerRemove').hidden = !provider;
}

function showExternalProviders(config) {
  externalProviders = config.externalProviders || [];
  providerSelect.replaceChildren(
    ...externalProviders.map((provider) => new Option(provider.name, provider.id)),
    new Option('Новое подключение', 'new')
  );
  providerSelect.value = config.externalProvider?.id || 'new';
  paintExternalProvider(config.externalProvider);
}

providerSelect.addEventListener('change', () => {
  paintExternalProvider(externalProviders.find((provider) => provider.id === providerSelect.value));
  document.getElementById('providerStatus').textContent = '';
});

function reportProviderError(error) {
  document.getElementById('providerStatus').textContent = String(error.message || error).replace(/^.*?Error: /, '');
}

async function refreshProviderControls() {
  const config = await window.schaiSystem.getConfig();
  showExternalProviders(config);
  fillModelSelect(els.setupModelSelect, config.models || [], config.model);
  fillModelSelect(els.model, config.models || [], config.model);
  syncModelHints(config.models || [], config.model);
}

document.getElementById('externalProviderForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = document.getElementById('providerSave');
  const status = document.getElementById('providerStatus');
  button.disabled = true;
  ++catalogRequest;
  routerButton.disabled = false;
  status.textContent = 'Проверяю ответ модели…';
  try {
    await window.schaiSystem.saveExternalProvider({
      id: providerSelect.value,
      name: document.getElementById('providerName').value,
      url: document.getElementById('providerUrl').value,
      model: document.getElementById('providerModel').value,
      toolProtocol: document.getElementById('providerToolProtocol').value,
      apiFormat: document.getElementById('providerApiFormat').value,
      folderId: providerFolder.value,
      scope: providerScope.value,
      apiKey: document.getElementById('providerKey').value,
    });
    await refreshProviderControls();
    status.textContent = 'Подключение выбрано. Переключаться между моделями можно прямо под полем сообщения.';
  } catch (error) {
    reportProviderError(error);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('providerUse').addEventListener('click', async () => {
  try {
    await window.schaiSystem.changeExternalProvider({ action: 'select', id: providerSelect.value });
    await window.schaiSystem.setModel('external-api');
    await refreshProviderControls();
    document.getElementById('providerStatus').textContent = 'Активно для новых сообщений.';
  } catch (error) {
    reportProviderError(error);
  }
});

document.getElementById('providerRemove').addEventListener('click', async () => {
  try {
    await window.schaiSystem.changeExternalProvider({ action: 'remove', id: providerSelect.value });
    await refreshProviderControls();
    document.getElementById('providerStatus').textContent = 'Подключение удалено.';
  } catch (error) {
    reportProviderError(error);
  }
});

function syncAgentPlugins(config) {
  for (const input of document.querySelectorAll('[data-agent-plugin]')) {
    input.checked = config.agentPlugins?.[input.dataset.agentPlugin] === true;
  }
}

for (const input of document.querySelectorAll('[data-agent-plugin]')) {
  input.addEventListener('change', async () => {
    const requested = input.checked;
    const status = document.getElementById('agentPluginStatus');
    input.disabled = true;
    status.textContent = '';
    try {
      const agentPlugins = await window.schaiSystem.setAgentPlugin(input.dataset.agentPlugin, requested);
      input.checked = agentPlugins[input.dataset.agentPlugin] === true;
    } catch (error) {
      input.checked = !requested;
      status.textContent = String(error.message || error);
    } finally {
      input.disabled = false;
    }
  });
}

async function refreshSetup() {
  const config = await window.schaiSystem.getConfig();
  syncAgentPlugins(config);
  showExternalProviders(config);
  const memory = config.memory || (await window.schaiSystem.getMemory());
  els.setupWorkspace.textContent = config.workspace || '—';
  els.workspaceLabel.textContent = `Workspace: ${config.workspace || '—'}`;
  els.memoryName.value = memory.displayName || '';
  els.memoryNotes.value = memory.notes || '';
  fillModelSelect(els.setupModelSelect, config.models || [], config.model);
  syncModelHints(config.models || [], config.model);
  void refreshBillingTokens();
  if (els.billingStatus) {
    els.billingStatus.textContent = config.authed
      ? 'Вход через schai.ru. Расход идёт с вашего тарифа.'
      : 'Откройте тарифы на schai.ru, чтобы пользоваться агентом.';
  }
  const hosts = await window.schaiSystem.sshList();
  els.sshList.innerHTML = '';
  void window.SchaiPanels?.refreshTargets?.();
  for (const host of hosts || []) {
    const row = document.createElement('div');
    row.className = 'ssh-item';
    row.innerHTML = `
      <div>
        <strong></strong>
        <span></span>
      </div>
      <button type="button" class="btn-ghost">Удалить</button>
    `;
    row.querySelector('strong').textContent = host.name || host.host;
    row.querySelector('span').textContent = `${host.username}@${host.host}:${host.port || 22}`;
    const dot = document.createElement('span');
    dot.setAttribute('data-ssh-dot', host.id);
    row.querySelector('strong').prepend(dot);
    const status = document.createElement('em');
    status.setAttribute('data-ssh-status', host.id);
    row.querySelector('div').appendChild(status);
    row.querySelector('button').addEventListener('click', async () => {
      await window.schaiSystem.sshRemove(host.id);
      sshStatus.delete(host.id);
      await refreshSetup();
      await refreshSshHosts();
    });
    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'btn-ghost';
    check.textContent = 'Проверить';
    check.addEventListener('click', () => void checkSsh(host.id, { quiet: false }));
    row.insertBefore(check, row.querySelector('button'));
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn-secondary btn-compact';
    open.textContent = 'Открыть проект';
    open.onclick = async () => {
      open.disabled = true;
      try {
        const result = await checkSsh(host.id, { quiet: false });
        if (!result?.ok) throw Error(result?.error || 'Дождитесь окончания проверки SSH');
        const { projects } = await window.schaiSystem.listProjects();
        const existing = projects.find(p => p.type === 'ssh' && p.hostId === host.id);
        const project = existing
          ? await window.schaiSystem.openProject(existing.id)
          : await window.schaiSystem.addProjectSsh({hostId:host.id, name:host.name, remotePath:'.'});
        await refreshProjectList();
        await applyActiveProject(project);
        await loadActiveChat();
        setDrawerOpen(false);
      } catch (err) {
        document.getElementById('sshFormStatus').textContent = err.message;
      } finally { open.disabled = false; }
    };
    row.insertBefore(open, check);
    els.sshList.appendChild(row);
  }
  if (!hosts?.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Хостов пока нет — добавьте ниже.';
    els.sshList.appendChild(empty);
  }
  renderSshIndicators();
}

els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy && runInFlight) void stopAgent();
  else void ask(els.input.value);
});
els.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (busy && runInFlight) return;
    void ask(els.input.value);
  }
});

els.model?.addEventListener('change', async () => {
  const model = els.model.value;
  await window.schaiSystem.setModel(model);
  if (els.setupModelSelect) els.setupModelSelect.value = model;
  const cfg = await window.schaiSystem.getConfig();
  syncModelHints(cfg.models || [], model);
});

els.setupModelSelect?.addEventListener('change', async () => {
  const model = els.setupModelSelect.value;
  await window.schaiSystem.setModel(model);
  if (els.model) els.model.value = model;
  const cfg = await window.schaiSystem.getConfig();
  syncModelHints(cfg.models || [], model);
});

/** Остаток токенов на schai.ru — там же, где предлагаем их купить. */
function billingTokensText(usage) {
  if (!usage) return 'токены: —';
  if (!usage.authed && (!usage.mode || usage.mode === 'unknown')) return 'Войдите на schai.ru';
  if (usage.mode === 'unlimited') return 'Безлимит';
  if (usage.mode === 'empty') return 'Токены закончились';
  const rem = Number(usage.remaining);
  if (Number.isFinite(rem)) {
    const until = String(usage.label || '').match(/до\s+(\S+)/)?.[1];
    return `Осталось ${rem.toLocaleString('ru-RU')} ток.${until ? ` до ${until}` : ''}`;
  }
  return String(usage.label || 'токены: —').replace(/^Schai GPT:\s*/i, '');
}

async function refreshBillingTokens() {
  if (!els.billingTokens || typeof window.schaiSystem?.usage !== 'function') return;
  try {
    const usage = await window.schaiSystem.usage();
    setTokensText(billingTokensText(usage));
    els.billingTokens.classList.toggle('is-empty', usage?.mode === 'empty');
    applyProfileChip(usage);
  } catch {
    setTokensText('токены: ?');
  }
}
setInterval(() => void refreshBillingTokens(), 90_000);

els.openTariffsBtn?.addEventListener('click', () => {
  void window.schaiSystem.openInBrowser({ url: 'https://schai.ru/p/tariffs' });
});

async function openActiveFileInBrowser({ devtools = false } = {}) {
  const tab = window.SchaiEditor?.getActiveTab?.();
  if (!tab?.path) {
    appendStatus('Сначала откройте файл или укажите URL в панели «Отладка».');
    return;
  }
  const path = String(tab.path);
  let url = path;
  if (!/^https?:\/\//i.test(path)) {
    const normalized = path.replace(/\\/g, '/');
    url = normalized.startsWith('file:')
      ? normalized
      : `file:///${normalized.replace(/^\/+/, '')}`;
  }
  const result = await window.schaiSystem.openInBrowser({ url, devtools });
  appendStatus(
    devtools
      ? `Открыто в браузере Schai с инструментами: ${result.url}`
      : `Открыто в браузере Schai: ${result.url}`
  );
}

els.editorPreviewBtn?.addEventListener('click', () => {
  void openActiveFileInBrowser({ devtools: false });
});

async function insertClipboardInto(target) {
  if (!target || target.disabled || target.readOnly) return false;
  const text = await window.schaiSystem.readClipboard();
  if (text == null) return false;
  target.focus({ preventScroll: true });
  const start = target.selectionStart ?? target.value.length;
  const end = target.selectionEnd ?? target.value.length;
  const value = String(target.value || '');
  target.value = value.slice(0, start) + text + value.slice(end);
  const caret = start + String(text).length;
  target.setSelectionRange(caret, caret);
  target.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

// Keep native paste when possible; fall back only if Chromium paste is blocked.
els.input.addEventListener('paste', (event) => {
  // Native paste keeps caret stable. If it fails in this shell, recover via IPC.
  setTimeout(() => {
    if (document.activeElement !== els.input) focusComposer();
  }, 0);
});

document.addEventListener('keydown', (event) => {
  const key = String(event.key || '').toLowerCase();
  if (!(event.ctrlKey || event.metaKey) || event.altKey || key !== 'v') return;
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
  // Do not preventDefault — Edit menu / Chromium paste must run.
  // If value did not change, IPC fallback restores paste without killing caret.
  const before = target.value;
  const sel = target.selectionStart;
  setTimeout(() => {
    if (target.value !== before || target.selectionStart !== sel) {
      focusComposer();
      return;
    }
    void insertClipboardInto(target).then(() => focusComposer());
  }, 0);
});
els.newChatBtn.addEventListener('click', async () => {
  if (cloudMode) return refreshCloud('+');
  const conv = await window.schaiSystem.newConversation();
  activeId = conv.id;
  await loadActiveChat();
  focusComposer();
});
els.newProjectBtn?.addEventListener('click', (event) => {
  event.stopPropagation();
  setProjectMenuOpen(!!els.projectMenu?.hidden);
});
els.projectMenu?.addEventListener('click', (event) => {
  const act = event.target?.getAttribute?.('data-project-act');
  if (!act) return;
  void handleProjectAction(act);
});
document.addEventListener('mousedown', (event) => {
  if (!els.projectMenu || els.projectMenu.hidden) return;
  if (els.projectMenu.contains(event.target) || els.newProjectBtn?.contains(event.target)) return;
  setProjectMenuOpen(false);
});
els.openSetupBtn.addEventListener('click', async () => {
  await refreshSetup();
  setDrawerOpen(true);
});
els.closeSetupBtn.addEventListener('click', () => setDrawerOpen(false));
els.backdrop.addEventListener('click', () => setDrawerOpen(false));
async function saveActiveEditor() {
  const tab = window.SchaiEditor?.getActiveTab?.();
  if (!tab) return;
  const content = window.SchaiEditor.getValue(tab);
  try {
    if (tab.root === 'ssh') {
      await window.schaiSystem.ideSftpWrite(tab.hostId, tab.path, content);
    } else {
      await window.schaiSystem.ideWriteFile(tab.path, content);
    }
    window.SchaiEditor.markSaved(tab);
    appendStatus(`Сохранено: ${tab.path}`);
  } catch (error) {
    appendStatus(`Ошибка сохранения: ${error?.message || error}`);
  }
}

function handleIdeBridge(event) {
  if (!event || !window.SchaiEditor) return;
  const payload = {
    root: event.root === 'ssh' ? 'ssh' : 'local',
    hostId: event.hostId || null,
    path: event.path,
    content: event.content,
    force: event.type === 'updated',
  };
  if (!payload.path) return;
  void window.SchaiLayout?.save?.({ editor: true });
  if (event.type === 'updated') window.SchaiEditor.updateFile(payload);
  else window.SchaiEditor.openFile(payload);
  if (payload.root === 'ssh' && payload.hostId && window.SchaiExplorer) {
    void window.SchaiExplorer.selectSsh(payload.hostId);
  }
}

els.pickWorkspaceBtn.addEventListener('click', async () => {
  const dir = await window.schaiSystem.pickWorkspace();
  await refreshSetup();
  await refreshProjectList();
  if (window.SchaiExplorer) await window.SchaiExplorer.setWorkspace(dir || '');
  const list = await window.schaiSystem.listProjects();
  const active = (list.projects || []).find((p) => p.id === list.activeId);
  if (active) await applyActiveProject(active);
});
els.saveMemoryBtn.addEventListener('click', async () => {
  await window.schaiSystem.saveMemory({
    displayName: els.memoryName.value.trim(),
    notes: els.memoryNotes.value,
  });
  appendStatus('Память сохранена локально на этом ПК');
});
async function openSshSettings() {
  await refreshSetup();
  setDrawerOpen(true);
  els.sshList.closest('section').scrollIntoView({block:'start'});
}

function showSshAuth() {
  const fields = els.sshForm.elements;
  const key = fields.namedItem('auth').value === 'key';
  for (const name of ['privateKey', 'passphrase', 'password']) {
    const input = fields.namedItem(name);
    input.disabled = name === 'password' ? key : !key;
    input.required = !input.disabled && name !== 'passphrase';
    input.parentElement.hidden = input.disabled;
    if (input.disabled) input.value = '';
  }
}
els.sshForm.elements.namedItem('auth').addEventListener('change', showSshAuth);
showSshAuth();
els.sshForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = document.getElementById('sshFormStatus');
  const submit = els.sshForm.querySelector('button[type=submit]');
  const data = Object.fromEntries(new FormData(els.sshForm));
  status.textContent = 'Проверяю SSH…';
  submit.disabled = true;
  try {
    const saved = await window.schaiSystem.sshUpsert(data);
    els.sshForm.reset();
    showSshAuth();
    await refreshSetup();
    await refreshSshHosts();
    await window.SchaiExplorer?.refresh();
    const result = await checkSsh(saved.id, { quiet: false });
    status.textContent = result?.ok
      ? 'Подключено. Нажмите «Открыть проект» или выберите сервер в терминале.'
      : 'Сервер сохранён. ' + (result?.error || 'Проверьте подключение ещё раз.');
  } catch (error) {
    status.textContent = String(error.message || error).replace(/^.*?Error: /, '');
  } finally { submit.disabled = false; }
});

if (els.editorSaveBtn) {
  els.editorSaveBtn.addEventListener('click', () => void saveActiveEditor());
}

document.addEventListener('keydown', (event) => {
  const key = String(event.key || '').toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 's') {
    event.preventDefault();
    void saveActiveEditor();
  }
});
document.querySelectorAll('[data-query]').forEach((button) => {
  button.addEventListener('click', () => void ask(button.dataset.query));
});
document.querySelectorAll('[data-open-schai]').forEach((el) => {
  el.style.cursor = 'pointer';
  const openSite = (e) => {
    e.preventDefault();
    e.stopPropagation();
    void window.schaiSystem.openInBrowser({ url: 'https://schai.ru/' });
  };
  el.addEventListener('click', openSite);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') openSite(e);
  });
});

// A terminator must never be dropped by the conversation filter — otherwise the
// composer stays on «Стоп» after the answer already arrived.
const RUN_TERMINATORS = new Set(['run_end', 'aborted', 'thinking_end']);

window.schaiSystem.onChatEvent((event) => {
  if (
    event.conversationId &&
    activeId &&
    event.conversationId !== activeId &&
    !RUN_TERMINATORS.has(event.type)
  ) {
    return;
  }
  if (event.type === 'aborted') {
    const wasBusy = busy;
    endThinking();
    setComposerBusy(false);
    if (wasBusy && event.content) appendStatus(event.content);
    return;
  }
  if (event.type === 'run_start') {
    workingPage = null;
    setComposerBusy(true);
    showThinking('Подключаюсь…');
    todoCard = null;
    return;
  }
  if (event.type === 'todo') {
    renderTodoCard(event.todos);
    return;
  }
  if ((event.type === 'tool_start' || event.type === 'tool_result') && event.tool === 'todo_write') {
    return;
  }
  if (event.type === 'run_end') {
    closeToolGroup();
    endThinking();
    setComposerBusy(false);
    return;
  }
  if (
    !busy &&
    event.type !== 'assistant' &&
    (event.type === 'thinking' || event.type === 'assistant_delta' || event.type === 'tool_start')
  ) {
    return;
  }
  if (event.type === 'stream_clear') clearStream();
  else if (event.type === 'thinking') showThinking(event.content || 'Думаю…');
  else if (event.type === 'thinking_end') endThinking();
  else if (event.type === 'assistant_delta') updateStream(event.full || event.content);
  else if (event.type === 'assistant') {
    endThinking();
    if (looksLikeToolJson(event.content) || looksLikeHtmlDump(event.content)) {
      clearStream();
      return;
    }
    if (streamEl) {
      renderAssistantText(streamEl, event.content);
      streamEl = null;
    } else appendAssistant(event.content);
  } else if (event.type === 'user') appendUser(event.content, event.attachments);
  else if (event.type === 'status') appendStatus(event.content);
  else if (event.type === 'intent') {
    appendIntent(event.content);
    showThinking('Работаю…');
  }
  else if (event.type === 'tool_start') {
    startTool(event.label || event.tool, event.tool, event.args, event.team);
    const action = { browser_click:'Нажимаю элемент', browser_snapshot:'Читаю страницу',
      browser_switch:'Переключаю вкладку', browser_tabs:'Проверяю открытые вкладки',
      browser_fill:'Заполняю форму', browser_type:'Ввожу текст', browser_navigate:'Открываю страницу' }[event.tool];
    showThinking(action ? action + '…' : event.label || 'Делаю шаг…');
  } else if (event.type === 'tool_result') {
    finishTool(event.summary || event.tool, !!event.ok);
    if (event.page) {
      showWorkingPage(event.page);
      showThinking('Проверяю результат на ' + event.page.host + '…');
    }
  } else if (event.type === 'result') {
    endThinking();
    appendResultCard(event);
  } else if (event.type === 'file') {
    closeToolGroup();
    appendFileCard(event);
    refreshViewerAfterSave(event);
  }
});

function autosizeComposer() {
  const max = 140;
  els.input.style.height = 'auto';
  const next = Math.min(Math.max(els.input.scrollHeight, 64), max);
  els.input.style.height = `${next}px`;
  els.input.style.overflowY = els.input.scrollHeight > max ? 'auto' : 'hidden';
}
els.input.addEventListener('input', autosizeComposer);

window.schaiSystem.onPhoneChat(async id => {
  await agentReady;
  if (cloudMode || activeBot || busy || runInFlight) return;
  if (activeId === id) {
    const conv = await window.schaiSystem.getConversation(id);
    if (conv && activeId === id && !activeBot && !cloudMode && !busy && !runInFlight) {
      clearTranscript();
      setEmptyVisible(false);
      for (const message of conv.messages) renderMessage(message);
    }
  }
  await refreshChatList();
});

window.schaiSystem.onSettingsPane(async (pane) => {
  await agentReady;
  if (pane === 'bots') return document.getElementById('setupBots').click();
  if (document.getElementById('automation').open) document.getElementById('automation').close();
  await refreshSetup();
  setDrawerOpen(true);
  els.setupModelSelect.scrollIntoView({ block: 'center' });
  els.setupModelSelect.focus();
});

window.schaiSystem.onSeedQuery(async (text) => {
  await agentReady;
  if (cloudMode || activeBot || busy || pendingAttachments.length || els.input.value.trim()) {
    els.input.value = [els.input.value,text].filter(Boolean).join('\n');
    autosizeComposer();
    focusComposer();
    return;
  }
  void ask(text);
});

if (typeof window.schaiSystem.onIdeFileEvent === 'function') {
  window.schaiSystem.onIdeFileEvent((event) => handleIdeBridge(event));
}

window.addEventListener('resize', () => window.SchaiEditor?.layout?.());

async function init() {
  window.SchaiLayout?.bind?.();
  try {
    await window.SchaiLayout?.load?.();
  } catch (error) {
    appendStatus(`IDE вид: ${error?.message || error}`);
  }

  const config = await window.schaiSystem.getConfig();
  syncAgentPlugins(config);
  fillModelSelect(els.model, config.models || [], config.model);
  applyApprovalMode(config.approval);
  fillModelSelect(els.setupModelSelect, config.models || [], config.model);
  syncModelHints(config.models || [], config.model);
  els.workspaceLabel.textContent = `Workspace: ${config.workspace || '—'}`;

  try {
    await window.SchaiEditor.init();
  } catch (error) {
    appendStatus(`IDE редактор: ${error?.message || error}`);
  }

  try {
    await window.SchaiExplorer.init({
      workspace: config.workspace || '',
      onOpenFile: (file) => {
        hideViewer();
        void window.SchaiLayout?.save?.({ editor: true });
        window.SchaiEditor.openFile(file);
      },
      onPreviewFile: (target) => void previewFileInViewer(target),
      onSourceChange: (value) => void switchProjectForSource(value),
    });
  } catch (error) {
    appendStatus(`Проводник: ${error?.message || error}`);
  }

  window.SchaiPanels?.init?.();
  window.SchaiMentions?.bindInput?.(els.input);
  window.SchaiInlineEdit?.bind?.(ask);

  els.attachFileBtn?.addEventListener('click', async () => {
    try {
      const picked = await window.schaiSystem.pickFiles();
      if (!picked?.ok || !picked.files?.length) return;
      for (const file of picked.files) {
        if (!pendingAttachments.some((f) => f.path === file.path)) {
          pendingAttachments.push(file);
        }
      }
      renderAttachments();
      focusComposer();
    } catch (error) {
      appendStatus(`Файлы: ${error?.message || error}`);
    }
  });

  await refreshProjectList();
  const projList = await window.schaiSystem.listProjects();
  const activeProj = (projList.projects || []).find((p) => p.id === projList.activeId);
  if (activeProj) await applyActiveProject(activeProj);

  await loadActiveChat();
  void refreshBotList();
  // Вход на schai.ru может досинхронизироваться позже — перечитываем список ботов.
  setTimeout(() => void refreshBotList(), 15000);
  window.addEventListener('focus', () => {
    if (!busy) void refreshBotList();
  });
  focusComposer();
}

const agentReady = init().catch(e=>appendStatus(e.message));

// Остаток токенов — сразу при открытии окна, не только из настроек.
void refreshBillingTokens();


// ===================================================================
// Дизайн в стиле Cursor (13.10.2026): тема, полоса иконок, профиль,
// строка состояния. Вся логика чата выше не менялась.
// ===================================================================
function setTokensText(text) {
  const span = document.getElementById('billingTokensText');
  if (span) span.textContent = text;
  else if (els.billingTokens) els.billingTokens.textContent = text;
  const st = document.getElementById('statusTokens');
  if (st) st.textContent = /^(subscription:|external-api)/.test(els.model?.value) ? els.model.selectedOptions[0]?.dataset.price : text;
}

function applyProfileChip(usage) {
  const name = document.getElementById('profileName');
  const avatar = document.getElementById('profileAvatar');
  const p = usage && usage.profile ? usage.profile : null;
  const label = p && (p.display_name || p.username) ? String(p.display_name || p.username) : usage && usage.authed === false ? 'Войти' : 'schai.ru';
  if (name) name.textContent = label;
  if (avatar) avatar.textContent = label.trim().charAt(0).toUpperCase() || 'S';
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
}

const PANEL_ICONS = {
  terminal: '<path d="m5 7 5 5-5 5M12 17h7"/>',
  composer: '<path d="M4 7h16M4 12h10M4 17h7"/>',
  git: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5c0-4-3-5.5-7-5.5H8"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  checkpoints: '<path d="M12 8v4l3 2"/><circle cx="12" cy="12" r="9"/>',
  rules: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  mcp: '<path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5"/>',
  jobs: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  debug: '<path d="M8 2l1.5 1.5M16 2l-1.5 1.5M9 7h6a3 3 0 0 1 3 3v4a6 6 0 0 1-12 0v-4a3 3 0 0 1 3-3zM3 13h3M18 13h3M5 20l2-2M19 20l-2-2"/>',
};
function decoratePanelTabs() {
  document.querySelectorAll('.panel-tab').forEach((btn) => {
    const key = btn.dataset.panel;
    if (!key || !PANEL_ICONS[key] || btn.querySelector('svg')) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = PANEL_ICONS[key];
    btn.prepend(svg);
  });
}

function syncProjectName() {
  const label = els.workspaceLabel ? String(els.workspaceLabel.textContent || '') : '';
  const ws = label.replace(/^Workspace:\s*/i, '').trim();
  const name = document.getElementById('topProjectName');
  if (!name) return;
  let base = '';
  if (/^Проект:\s*/.test(ws)) {
    // «Проект: Имя (SSH) · путь» → «Имя»
    base = ws.replace(/^Проект:\s*/, '').split(' · ')[0].replace(/\s*\(SSH\)\s*$/, '').trim();
  }
  if (!base) base = ws && ws !== '—' ? ws.split(/[\\/]/).filter(Boolean).pop() || ws : 'Проект';
  name.textContent = base;
  name.title = ws;
}

(function initChrome() {
  decoratePanelTabs();
  document.querySelectorAll('[data-open-panel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-open-panel');
      if (window.SchaiLayout?.save) void window.SchaiLayout.save({ panels: true, panelTab: tab });
      else window.SchaiPanels?.setTab?.(tab);
    });
  });
  document.querySelectorAll('[data-open-setup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.openSetup === 'ssh') void openSshSettings();
      else els.openSetupBtn?.click();
    });
  });
  document.getElementById('topSettingsBtn')?.addEventListener('click', () => els.openSetupBtn?.click());
  document.getElementById('topProjectBtn')?.addEventListener('click', () => document.getElementById('newProjectBtn')?.click());
  document.getElementById('profileChip')?.addEventListener('click', () => {
    void window.schaiSystem.openInBrowser({ url: 'https://schai.ru/profile' });
  });
  document.getElementById('topChatBtn')?.addEventListener('click', () => {
    document.getElementById('composerInput')?.focus();
  });
  document.getElementById('actChat')?.addEventListener('click', () => {
    document.getElementById('composerInput')?.focus();
  });
  if (els.workspaceLabel) {
    new MutationObserver(syncProjectName).observe(els.workspaceLabel, { childList: true, characterData: true, subtree: true });
    syncProjectName();
  }
  if (els.model) {
    const sync = () => {
      const st = document.getElementById('statusModel');
      const opt = els.model.options[els.model.selectedIndex];
      if (st && opt) st.textContent = String(opt.textContent || '').split('·')[0].trim();
    };
    els.model.addEventListener('change', sync);
    setTimeout(sync, 500);
  }
  if (typeof window.schaiSystem?.getConfig === 'function') {
    window.schaiSystem.getConfig().then((cfg) => {
      applyTheme(cfg?.theme);
      const v = document.getElementById('statusVersion');
      if (v && cfg?.appVersion) v.textContent = `v${cfg.appVersion}`;
    }).catch(() => {});
  }
  if (typeof window.schaiSystem?.onChromeTheme === 'function') window.schaiSystem.onChromeTheme(applyTheme);
  if (typeof window.schaiSystem?.sshList === 'function') {
    void checkAllSsh({ quiet: true });
    const st = document.getElementById('statusSsh');
    if (st) {
      st.style.cursor = 'pointer';
      st.addEventListener('click', () => void checkAllSsh({ quiet: false }));
    }
    // Вернулись в окно — перепроверяем, но не чаще раза в минуту.
    window.addEventListener('focus', () => void checkAllSsh({ quiet: true, maxAgeMs: 60000 }));
  }
})();


// ===================================================================
// Файл + чат (14.10.2026): любой файл можно перетащить в окно — он откроется
// слева (код — в редакторе, фото/PDF/таблица — в просмотрщике), а чат останется
// справа; файл сразу прикрепляется к следующему сообщению помощнику.
// ===================================================================
const TEXT_EXT = /\.(txt|md|markdown|json|js|mjs|cjs|ts|tsx|jsx|html?|css|scss|less|xml|ya?ml|toml|ini|cfg|conf|env|sh|bash|zsh|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sql|csv|tsv|log|svg|vue|svelte)$/i;

function showViewer({ name, kind, dataUrl, text, note }) {
  const v = document.getElementById('editorViewer');
  const body = document.getElementById('editorViewerBody');
  if (!v || !body) return;
  document.getElementById('editorViewerName').textContent = name || '';
  document.getElementById('editorViewerKind').textContent = kind || '';
  body.className = 'editor-viewer-body';
  body.innerHTML = '';
  if (dataUrl) {
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = name || '';
    body.appendChild(img);
  } else if (text) {
    const pre = document.createElement('pre');
    pre.textContent = text;
    body.appendChild(pre);
  } else {
    const p = document.createElement('p');
    p.className = 'viewer-note';
    p.textContent = note || 'Содержимое не отображается, но помощник его видит.';
    body.appendChild(p);
  }
  v.hidden = false;
  document.getElementById('editorEmpty')?.classList.remove('visible');
  document.getElementById('editorHost')?.classList.add('viewer-on');
}
function hideViewer() {
  viewerOpenFile = null;
  const v = document.getElementById('editorViewer');
  if (v) v.hidden = true;
  const body = document.getElementById('editorViewerBody');
  // PDF/видео выгружаем, иначе звук продолжает играть за редактором.
  if (body) body.innerHTML = '';
  document.getElementById('editorHost')?.classList.remove('viewer-on');
}

const PREVIEW_KIND_LABEL = {
  image: 'фото', pdf: 'PDF', video: 'видео', audio: 'аудио', html: 'документ',
  table: 'таблица', text: 'текст', thumb: 'просмотр', none: 'файл',
};
let viewerSeq = 0;
let viewerLocalPath = '';

/**
 * Показать любой файл: фото/PDF/видео — как в браузере, Word/Excel/PowerPoint/Pages —
 * через Quick Look macOS, остальное — миниатюра, текст или описание файла.
 * target: путь на этом Mac или { path, hostId } для файла на SSH-сервере.
 */
async function previewFileInViewer(target) {
  const seq = ++viewerSeq;
  const filePath = typeof target === 'object' ? String(target?.path || '') : String(target || '');
  const name = filePath.split(/[\\/]/).pop() || filePath;
  showViewer({ name, kind: '', note: 'Открываю…' });
  document.getElementById('editorViewerBody')?.firstElementChild?.classList.add('viewer-loading');
  void window.SchaiLayout?.save?.({ editor: true });
  let r;
  try {
    r = await window.schaiSystem.previewFile(target);
  } catch (error) {
    if (seq !== viewerSeq) return;
    showViewer({ name, kind: 'файл', note: `Не удалось открыть: ${String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}` });
    return;
  }
  if (seq !== viewerSeq) return;
  viewerLocalPath = r.path || '';
  const openBtn = document.getElementById('editorViewerOpen');
  if (openBtn) openBtn.hidden = !viewerLocalPath;
  const isSheet = /^(xlsx?|xlsm|numbers|ods|csv|tsv)$/i.test(r.ext || '');
  const isSlides = /^(pptx?|key|odp)$/i.test(r.ext || '');
  const kindLabel = r.kind === 'html' && isSheet ? 'таблица' : r.kind === 'html' && isSlides ? 'презентация' : PREVIEW_KIND_LABEL[r.kind] || r.kind;
  showViewer({ name: r.name || name, kind: kindLabel, note: ' ' });
  viewerOpenFile = r.path
    ? {
        path: r.path,
        name: r.name || name,
        kind: r.kind,
        kindLabel,
        remotePath: r.remotePath || '',
        hostId: typeof target === 'object' ? String(target?.hostId || '') : '',
      }
    : null;
  const body = document.getElementById('editorViewerBody');
  body.innerHTML = '';
  if (r.kind === 'image') {
    const img = document.createElement('img');
    img.src = r.url;
    img.alt = r.name || '';
    body.appendChild(img);
  } else if (r.kind === 'pdf' || r.kind === 'html') {
    body.classList.add('full');
    const frame = document.createElement('iframe');
    frame.className = 'viewer-frame';
    // Документ Quick Look — чужой HTML: скрипты можно, доступа к окну агента нет.
    if (r.kind === 'html') frame.setAttribute('sandbox', 'allow-scripts');
    frame.src = r.url;
    body.appendChild(frame);
  } else if (r.kind === 'video' || r.kind === 'audio') {
    body.classList.add('media');
    if (r.kind === 'audio') body.classList.add('audio');
    const media = document.createElement(r.kind);
    media.controls = true;
    media.src = r.url;
    media.addEventListener('error', () => {
      body.classList.remove('media', 'audio');
      body.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'viewer-note';
      p.textContent = 'Этот кодек встроенный плеер не поддерживает. Нажмите «Открыть в программе».';
      body.appendChild(p);
    });
    body.appendChild(media);
  } else if (r.kind === 'table') {
    if (Array.isArray(r.sheets) && r.sheets.length > 1) {
      const sh = document.createElement('div');
      sh.className = 'viewer-sheets';
      sh.textContent = `Лист «${r.sheet}» из ${r.sheets.length}: ${r.sheets.join(', ')}`;
      body.appendChild(sh);
    }
    const table = document.createElement('table');
    table.className = 'viewer-table';
    for (const row of r.rows || []) {
      const tr = document.createElement('tr');
      for (const cell of Array.isArray(row) ? row : [row]) {
        const td = document.createElement('td');
        td.textContent = cell == null ? '' : String(cell);
        td.title = td.textContent;
        tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    body.appendChild(table);
  } else if (r.kind === 'text' || r.kind === 'thumb') {
    if (r.url) {
      const img = document.createElement('img');
      img.className = 'viewer-thumb';
      img.src = r.url;
      img.alt = r.name || '';
      body.appendChild(img);
    }
    if (r.text) {
      const pre = document.createElement('pre');
      pre.textContent = r.text;
      body.appendChild(pre);
    }
  } else {
    const p = document.createElement('p');
    p.className = 'viewer-note';
    p.textContent = `Встроенного просмотра для этого формата нет${r.note ? ` (${r.note})` : ''}. Нажмите «Открыть в программе» — файл откроется в программе по умолчанию. Помощник в чате может прочитать его сам.`;
    body.appendChild(p);
  }
}
window.SchaiFilePreview = { open: previewFileInViewer, close: hideViewer };

(function initViewerButtons() {
  // Клик по вкладке кода в редакторе убирает просмотр файла поверх него.
  document.getElementById('editorTabs')?.addEventListener('click', () => {
    if (document.getElementById('editorViewer')?.hidden) return;
    viewerSeq += 1;
    hideViewer();
  });
  document.getElementById('editorViewerClose')?.addEventListener('click', () => {
    viewerSeq += 1;
    hideViewer();
    if (!window.SchaiEditor?.listTabs?.().length) document.getElementById('editorEmpty')?.classList.add('visible');
  });
  document.getElementById('editorViewerOpen')?.addEventListener('click', () => {
    if (!viewerLocalPath) return;
    window.schaiSystem.openPath(viewerLocalPath).catch((error) => appendStatus(`Открыть файл: ${error?.message || error}`));
  });
})();

async function openDroppedPaths(paths) {
  const list = (Array.isArray(paths) ? paths : []).map((p) => String(p || '')).filter(Boolean);
  if (!list.length) return;
  try {
    const described = await window.schaiSystem.describeFiles(list);
    for (const file of described?.files || []) {
      if (!pendingAttachments.some((f) => f.path === file.path)) pendingAttachments.push(file);
    }
    renderAttachments();
  } catch (error) {
    appendStatus(`Файлы: ${error?.message || error}`);
  }
  const first = list[0];
  // Файл слева, чат справа: проводник на время прячем, чтобы чату хватило места.
  void window.SchaiLayout?.save?.({ editor: true, explorer: false });
  try {
    if (TEXT_EXT.test(first)) {
      const r = await window.schaiSystem.ideReadFile(first);
      hideViewer();
      window.SchaiEditor.openFile({ root: 'local', path: r.path, content: r.content });
    } else {
      await previewFileInViewer(first);
    }
  } catch (error) {
    appendStatus(`Открыть файл: ${error?.message || error}`);
  }
  focusComposer();
}

(function initDrop() {
  const overlay = document.getElementById('dropOverlay');
  let depth = 0;
  const show = (on) => { if (overlay) overlay.hidden = !on; };
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { depth += 1; show(true); } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) show(false); });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  window.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    depth = 0;
    show(false);
    const paths = [...e.dataTransfer.files].map((f) => window.schaiSystem.pathForFile(f)).filter(Boolean);
    void openDroppedPaths(paths);
  });
  // Для тестов: открыть файл по пути, как при перетаскивании.
  window.__schaiOpenPath = (p) => openDroppedPaths([p]);
})();

document.getElementById('openWebGptBtn').addEventListener('click', () => {
  window.schaiSystem.openInBrowser({ url: SITE_GPT_URL }).catch((error) =>
    appendStatus(error.message || String(error))
  );
});

const agentTargetTab = document.getElementById('agentTargetTab');
async function refreshAgentTabs() {
  const tabs = await window.schaiSystem.listTabs();
  const chosen = agentTargetTab.value;
  const options = tabs.map((tab) => {
    const option = new Option(tab.title || tab.url, tab.id);
    option.title = tab.url;
    return option;
  });
  const current = tabs.find(tab => tab.selected);
  const automatic = new Option(current ? 'Авто · ' + (current.title || current.url) : 'Авто · нет страницы', '');
  automatic.title = current?.url || 'Откройте сайт в обычной вкладке';
  agentTargetTab.replaceChildren(automatic, ...options);
  if (chosen && !tabs.some((tab) => tab.id === chosen)) {
    const unavailable = new Option('Вкладка закрыта', chosen);
    unavailable.disabled = true;
    agentTargetTab.add(unavailable);
  }
  agentTargetTab.value = chosen;
}
window.addEventListener('focus', () => refreshAgentTabs().catch(() => {}));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshAgentTabs().catch(() => {});
});
refreshAgentTabs().catch(() => {});
