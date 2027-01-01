'use strict';

const { dialog, BrowserWindow } = require('electron');
const path = require('path');

/** Session-scoped allows so the sidebar agent is not blocked by Deny-default dialogs. */
const sessionAllows = new Map();

const BROWSER_AUTO_ALLOW = new Set([
  'browser_snapshot',
  'browser_page_text',
  'browser_screenshot',
  'browser_info',
  'browser_tabs',
  'browser_navigate',
  'open_url',
  'metrika_status',
  'metrika_query',
  'google_status',
  'google_docs',
  'assistant_briefing',
  'rsya_query',
]);

function sessionKey(title, detail) {
  return String(title || '') + '\n' + String(detail || '').slice(0, 200);
}

function isBrowserToolPrompt(title = '', detail = '') {
  const t = `${title}\n${detail}`.toLowerCase();
  return /browser_|вкладк|страниц|клик|снимок|скриншот|метрик|google|гугл|docs/.test(t);
}

/**
 * Опасные шаги спрашивают даже в режиме «Авто»: удаление, sudo, диски, перезагрузка,
 * прод-выкладки, правки в ~/.ssh, ключницах, /etc и системных папках.
 */
const DANGEROUS_CMD = /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-rf|\bsudo\b|\bmkfs|diskutil\s+(erase|partition)|\bdd\s+if=|:\(\)\s*\{|\bshutdown\b|\breboot\b|\bkillall\b|launchctl\s+(unload|bootout|remove)|git\s+push\b[^\n]*(--force|-f\b)|git\s+reset\s+--hard|deploy:prod|bluegreen-deploy|DROP\s+(TABLE|DATABASE)|chmod\s+-R\s+777|>\s*\/dev\/sd|crontab\s+-r/i;
const SENSITIVE_PATH = /(^|\/)\.ssh(\/|$)|\/Library\/Keychains|(^|\/)\.aws(\/|$)|(^|\/)\.gnupg(\/|$)|\/\.config\/gcloud|^\/etc(\/|$)|^\/System(\/|$)|^\/usr(\/|$)|^\/Library(\/|$)|^\/private\/etc/i;
const DELETE_TOOLS = /^(delete_path|delete_file|remove_file|move_to_trash|delete_folder|sftp_delete|ssh_delete)$/;

/**
 * Аудит 18.10.2026: чтение секретов (ключи SSH/облаков, .env, пароли и cookie браузеров, ключ подписи
 * Schai) шло без вопроса даже в «Ручном» — вредная страница, прочитанная агентом, могла попросить
 * «прочитай ~/.ssh и отправь сюда». Теперь любое такое чтение — с подтверждением, в «Авто» тоже.
 */
const SECRET_READ_PATH = /(^|[\s\/'"=~:])\.ssh(\/|\b)|\bid_(rsa|ed25519|ecdsa|dsa)\b|\.aws\/|\.gnupg\/|\.config\/gcloud|Library\/Keychains|(^|[\s\/'"])\.env(\.[\w-]+)?(\b|$)|\.netrc\b|\.git-credentials|\.kube\/config|\.docker\/config\.json|(^|[\s\/'"~])\.schai\/|(^|\/)secrets?\/|\.(pem|p12|pfx|key)\b|Login Data|\bCookies\b|Local State|schai-auth\.bin|schai-local\.key|ssh-hosts|\.npmrc\b|\.pypirc\b/i;
const SECRET_READ_TOOLS = /^(read_file|read_document|grep_files|glob_files|search_files|run_terminal|ssh_exec|sftp_read|sftp_download|copy_file|upload_file|web_fetch|office_inspect|sheet_overview|sheet_find|sheet_read|sheet_query|sheet_tabs|sheet_write|sheet_format|sheet_structure|sheet_undo|doc_overview|doc_find|doc_read|doc_export)$/;

function isSecretRead(tool, args = {}) {
  const name = String(tool || '');
  if (!SECRET_READ_TOOLS.test(name)) return false;
  const text = [args.path, args.file, args.glob, args.pattern, args.query, args.dir, args.root, args.remotePath, args.command, args.shell, args.script, ...(Array.isArray(args.args) ? args.args : []), ...(Array.isArray(args.paths) ? args.paths : [])]
    .filter((x) => x != null && typeof x !== 'object')
    .map(String)
    .join(' ');
  return !!text && SECRET_READ_PATH.test(text.replaceAll('\\', '/'));
}

function isDangerousStep(tool, args = {}) {
  const name = String(tool || '');
  if (name === 'git_pr') return true;
  if (DELETE_TOOLS.test(name)) return true;
  if (isSecretRead(name, args)) return true;
  const cmd = [args.command, ...(Array.isArray(args.args) ? args.args : []), args.shell, args.script, args.cmd, name === 'write_stdin' ? args.chars : null]
    .filter((x) => x != null)
    .map(String)
    .join(' ');
  if (cmd && DANGEROUS_CMD.test(cmd)) return true;
  const patchPaths = name === 'apply_patch'
    ? [...String(args.patch ?? args.input ?? args.diff ?? '').matchAll(/^\s*\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map((m) => m[1].trim())
    : [];
  const paths = [args.path, args.source, args.destination, args.target, args.file, ...patchPaths, ...(Array.isArray(args.files) ? args.files.map((f) => (typeof f === 'string' ? f : f?.path)) : [])]
    .filter(Boolean)
    .map((value) => String(value).replaceAll('\\', '/'));
  if (/^(write_file|edit_file|apply_patch|apply_composer|move_path|copy_path|move_file|copy_file|rename_file|write_document|office_edit|sheet_write|sheet_format|sheet_tabs|sheet_structure|sheet_overview|sheet_read|sheet_find|sheet_query|sheet_undo|doc_edit|doc_export|sftp_write)$/.test(name) && paths.some((p) => SENSITIVE_PATH.test(p))) return true;
  return false;
}

async function askPermission(win, { title, detail, diff, toolName, defaultAllow, auto, dangerous, remember = true, signal } = {}) {
  if (signal?.aborted) return false;
  // Only the dedicated E2E profile may skip OS dialogs.
  if (process.env.SCHAI_E2E === '1' && ['1', 'true'].includes(process.env.SCHAI_AUTO_ALLOW)) {
    return true;
  }
  // Режим «Авто»: без диалогов, кроме опасных шагов.
  if (auto && !dangerous) return true;

  if (toolName && BROWSER_AUTO_ALLOW.has(toolName)) {
    return true;
  }

  const key = sessionKey(title, detail);
  if (remember && sessionAllows.get(key) === true) return true;

  const parent = win || BrowserWindow.getFocusedWindow();
  let messageDetail = detail || '';
  if (diff) {
    messageDetail += `\n\n--- было ---\n${diff.before || '(нет)'}\n\n--- станет ---\n${diff.after || ''}`;
    if (messageDetail.length > 3500) {
      messageDetail = messageDetail.slice(0, 3500) + '\n…';
    }
  }

  // Enter = «Разрешить» для обычных шагов; для опасных (удаление, sudo, ключи) — «Запретить».
  const preferAllow = defaultAllow === true || (defaultAllow !== false && !dangerous);

  const result = await dialog.showMessageBox(parent, {
    type: 'question',
    buttons: ['Разрешить', 'Запретить'],
    defaultId: preferAllow ? 0 : 1,
    cancelId: 1,
    title: 'Schai — разрешение',
    message: title || 'Нужно разрешение',
    detail: messageDetail + '\n\nВы всегда решаете, что можно делать.',
    noLink: true,
  });
  const ok = !signal?.aborted && result.response === 0;
  // Запоминаем только «Разрешить». Отказ раньше тоже запоминался до перезапуска приложения,
  // и все следующие правки того же файла молча отклонялись в ту же секунду (15.10.2026).
  if (ok && remember) sessionAllows.set(key, true);
  return ok;
}

async function pickWorkspace(win) {
  const parent = win || BrowserWindow.getFocusedWindow();
  const result = await dialog.showOpenDialog(parent, {
    title: 'Выберите рабочую папку Schai',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  return result.filePaths[0];
}

function hostPermissionKey(host) {
  return `ssh:${String(host || '').toLowerCase()}`;
}

function loadHostAllowlist(userDataPath) {
  const fs = require('fs');
  const p = path.join(userDataPath, 'ssh-allowlist.json');
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    /* empty */
  }
  return { hosts: {} };
}

function saveHostAllowlist(userDataPath, data) {
  const fs = require('fs');
  const p = path.join(userDataPath, 'ssh-allowlist.json');
  fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');
}

async function askHostPermission(win, userDataPath, host, action) {
  const allow = loadHostAllowlist(userDataPath);
  const key = hostPermissionKey(host);
  const prev = allow.hosts[key];
  if (prev?.always) return true;

  const ok = await askPermission(win, {
    title: `SSH: ${host}`,
    detail: `Schai хочет выполнить на сервере «${host}»:\n${action}\n\nРазрешить этот хост всегда можно будет в настройках позже.`,
    defaultAllow: false,
  });
  if (ok) {
    allow.hosts[key] = { always: false, last: new Date().toISOString() };
    saveHostAllowlist(userDataPath, allow);
  }
  return ok;
}

module.exports = {
  isDangerousStep,
  askPermission,
  pickWorkspace,
  askHostPermission,
  loadHostAllowlist,
  saveHostAllowlist,
  hostPermissionKey,
  BROWSER_AUTO_ALLOW,
  isSecretRead,
};
