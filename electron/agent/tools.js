'use strict';

const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const os = require('os');
const { isIP } = require('node:net');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
const { shell, clipboard } = require('electron');
const { isIgnored, loadIgnoreRules } = require('./ignore');
const { assertToolAllowed } = require('./tool-profiles');
const { listHostsPublic, getHost } = require('./ssh-store');
const { sshExec, sftpList, sftpRead, sftpWrite, sftpUpload, readUploadFile, sftpReadBuffer } = require('./ssh-client');
const docReader = require('./document-reader');
const integrations = require('./integrations-api');
const { siteGenerateImage, siteGenerateVideo, siteWebSearch } = require('./site-capabilities');
const { schaiFetch: schaiFetchForTools } = require('./http-fetch');
const { loadTokens } = require('./auth');
const { ensureFreshTokens, syncSessionFromBrowser } = require('./schai-session');
const composer = require('./composer');
const codeIndex = require('./code-index');
const gitService = require('./git-service');
const checkpoints = require('./checkpoints');
const rulesStore = require('./rules-store');
const mcpRegistry = require('./mcp-registry');
const { loadMemory, saveMemory, addFact } = require('./agent-memory');
const { executeMacosSetting } = require('./local-os');
const toolsExtra = require('./tools-extra');
const sandbox = require('./sandbox');
const {
  browserSnapshot,
  browserClick,
  browserControl,
  browserType,
  browserPageText,
  browserFill,
  browserScreenshot,
  browserWait,
  inspectRef,
  inspectPierceRef,
  flashAgentWorking,
  setAgentVisionLive,
  pageFingerprint,
} = require('../browser/page-agent');

/** Background processes started by run_terminal (dev-servers, watchers): pid → meta. */
const backgroundProcesses = new Map();

/**
 * Песочница «Авто» (из Codex): orchestrator кладёт в args невидимое поле __sandbox
 * ({ projectDirs }), когда команда идёт без подтверждения пользователя.
 */
function sandboxed(file, fileArgs, args) {
  const sb = args && args.__sandbox;
  if (!sb || !sandbox.available()) return { file, args: fileArgs, sandbox: false };
  return { ...sandbox.wrap(file, fileArgs, sb), sandbox: true };
}

/** В тексте ошибки execFile — вся командная строка; у песочницы это целый профиль. */
function sandboxError(run, err) {
  if (!run.sandbox) return err;
  return new Error(err?.killed || err?.signal === 'SIGTERM' ? 'Таймаут — команда остановлена' : `Команда завершилась с ошибкой${err?.code != null ? ` (код ${err.code})` : ''}`);
}

function withDenialNote(args, exitCode, result) {
  if (args?.__sandbox && sandbox.likelyDenied(exitCode, `${result.stderr || ''}\n${result.stdout || ''}`)) {
    return { ...result, sandbox: 'workspace-write', sandboxDenied: true, note: sandbox.DENIAL_NOTE };
  }
  return result;
}

function startBackgroundProcess(shellLine, cwd, workspace, args = {}) {
  const logDir = path.join(workspace || cwd, '.schai', 'logs');
  fsSync.mkdirSync(logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = path.join(logDir, `bg-${stamp}.log`);
  const fd = fsSync.openSync(logPath, 'a');
  fsSync.writeSync(fd, `$ ${shellLine}\n(cwd ${cwd})\n\n`);
  const run = process.platform === 'win32' ? require('./pty').shell(shellLine) : sandboxed('/bin/sh', ['-c', shellLine], args);
  const child = spawn(run.file, run.args, {
    cwd,
    windowsHide:true, detached:true,
    stdio: ['ignore', fd, fd],
    env: { ...process.env, FORCE_COLOR: '0', CI: '1' },
  });
  fsSync.closeSync(fd);
  child.once('error',()=>backgroundProcesses.delete(child.pid));
  child.unref();
  const pid = child.pid;
  backgroundProcesses.set(pid, { command: shellLine, cwd, logPath, startedAt: Date.now() });
  child.on('exit', (code) => {
    try {
      fsSync.appendFileSync(logPath, `\n[процесс завершился, код ${code}]\n`);
    } catch (_) {
      /* ignore */
    }
    backgroundProcesses.delete(pid);
  });
  return new Promise((resolve) => {
    // Give it a moment so the first lines (port, errors) are in the log already.
    setTimeout(() => {
      let head = '';
      try {
        head = fsSync.readFileSync(logPath, 'utf8').slice(0, 3000);
      } catch (_) {
        head = '';
      }
      const alive = backgroundProcesses.has(pid);
      resolve({
        ok: true,
        background: true,
        pid,
        alive,
        command: shellLine,
        cwd,
        logPath,
        logHead: head,
        note: alive
          ? 'Процесс работает в фоне. Вывод — в logPath (read_file). Остановить: run_terminal {"stop_pid": pid}.'
          : 'Процесс уже завершился — смотри logHead/логи.',
      });
    }, 1500);
  });
}

/**
 * cwd for run_terminal: the model often mangles long temp paths or climbs above the
 * workspace. Anything unreadable/outside falls back to the workspace instead of failing
 * the whole step — the command still runs where the project lives.
 */
function resolveTerminalCwd(requested, workspace) {
  const raw = String(requested || '').trim();
  if (!raw) return safeCwd(workspace);
  try {
    const resolved = assertReadablePath(expandUserPath(raw, workspace), workspace);
    if (fsSync.statSync(resolved).isDirectory()) return resolved;
  } catch (_) {
    /* fall back below */
  }
  // «zerno», «./tgbot» → inside workspace even if the model prefixed a wrong absolute path
  const tail = raw.replace(/\\/g, '/').split('/').filter(Boolean).pop();
  if (tail && workspace) {
    const candidate = path.join(workspace, tail);
    try {
      if (fsSync.statSync(candidate).isDirectory()) return candidate;
    } catch (_) {
      /* ignore */
    }
  }
  return safeCwd(workspace);
}

/** execFile dies with ENOENT when cwd is unset or gone — fall back to the home dir. */
function safeCwd(workspace) {
  const ws = String(workspace || '');
  try {
    if (ws && fsSync.statSync(ws).isDirectory()) return ws;
  } catch (_) {
    /* missing workspace — use HOME */
  }
  return os.homedir();
}

const APP_DIRS = [
  '/Applications',
  '/Applications/Utilities',
  '/System/Applications',
  path.join(os.homedir(), 'Applications'),
];

function squash(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]/gi, '');
}

const APP_QUERY_ALIASES = new Map([
  ['телеграм', 'Telegram'],
  ['сафари', 'Safari'],
  ['хром', 'Google Chrome'],
  ['гуглхром', 'Google Chrome'],
  ['калькулятор', 'Calculator'],
  ['заметки', 'Notes'],
  ['файндер', 'Finder'],
  ['терминал', 'Terminal'],
  ['дискорд', 'Discord'],
  ['докер', 'Docker'],
  ['системныенастройки', 'System Settings'],
]);

/** Edit distance, capped — users type «HUPP» when they mean «Happ». */
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i += 1) {
    const row = [i];
    for (let j = 1; j <= n; j += 1) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = row;
  }
  return prev[n];
}

/**
 * Find installed .app bundles matching what the user typed, tolerating typos.
 * Returns best matches first plus a sample of everything installed, so the model
 * can ask «может, вы имели в виду…» instead of giving up.
 */
// Match the executable name, never the arguments of an unrelated command.
async function readMacAppProcess(executable) {
  if (!executable) return { running: null, processes: '(имя исполняемого файла не определено)' };
  const pattern = executable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    const { stdout } = await execFileAsync('/usr/bin/pgrep', ['-x', '-l', '--', pattern], {
      timeout: 5000, maxBuffer: 256 * 1024, shell: false,
    });
    const processes = String(stdout || '').trim();
    const matches = processes.split('\n').some(line => {
      const match = line.match(/^(\d+)[ \t]+(.+)$/);
      return match && match[2] === executable;
    });
    if (matches) return { running: true, processes: processes.slice(0, 1200) };
  } catch (err) {
    if (err?.code === 1 && !err.stdout && !err.stderr) {
      return { running: false, processes: '(процессы не найдены)' };
    }
  }
  return { running: null, processes: '(не удалось проверить процессы)' };
}

function listInstalledApps(query) {
  const found = [];
  for (const dir of APP_DIRS) {
    let entries = [];
    try {
      entries = fsSync.readdirSync(dir);
    } catch (_) {
      continue;
    }
    for (const name of entries) {
      if (name.endsWith('.app')) found.push(path.join(dir, name));
    }
  }
  const rawQuery = squash(query);
  const q = squash(APP_QUERY_ALIASES.get(rawQuery) || query);
  const scored = found
    .map((full) => {
      const base = squash(path.basename(full, '.app'));
      let score = 99;
      if (base === q) score = 0;
      else if (q && base.startsWith(q)) score = 1;
      else if (q && (base.includes(q) || q.includes(base))) score = 2;
      else score = 2 + editDistance(base, q);
      return { full, score };
    })
    .filter((item) => item.score <= 4)
    .sort((a, b) => a.score - b.score);
  return {
    matches: scored.map((item) => item.full),
    sample: found
      .map((full) => path.basename(full, '.app'))
      .sort()
      .slice(0, 60),
    total: found.length,
  };
}

/** Newest crash reports for an app, with the crash reason pulled out. */
function readRecentCrashReports(appName, executable) {
  const dirs = [
    path.join(os.homedir(), 'Library/Logs/DiagnosticReports'),
    '/Library/Logs/DiagnosticReports',
  ];
  const needles = [squash(appName), squash(executable)].filter(Boolean);
  const hits = [];
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fsSync.readdirSync(dir);
    } catch (_) {
      continue;
    }
    for (const name of entries) {
      if (!/\.(ips|crash|panic|hang|spin)$/i.test(name)) continue;
      if (!needles.some((n) => n && squash(name).includes(n))) continue;
      const full = path.join(dir, name);
      try {
        hits.push({ full, mtime: fsSync.statSync(full).mtimeMs });
      } catch (_) {
        /* rotated away mid-scan */
      }
    }
  }
  if (!hits.length) return '(отчёты о падениях не найдены)';
  hits.sort((a, b) => b.mtime - a.mtime);
  return hits
    .slice(0, 3)
    .map(({ full, mtime }) => {
      let body = '';
      try {
        body = fsSync.readFileSync(full, 'utf8').slice(0, 20000);
      } catch (err) {
        return `${path.basename(full)}: (не прочитать: ${String(err.message).slice(0, 80)})`;
      }
      const reason =
        (body.match(/"exceptionType"\s*:\s*"([^"]+)"/) || [])[1] ||
        (body.match(/Exception Type:\s*(.+)/) || [])[1] ||
        '';
      const termination =
        (body.match(/"termination"[\s\S]{0,200}?"reason"\s*:\s*"([^"]+)"/) || [])[1] ||
        (body.match(/Termination Reason:\s*(.+)/) || [])[1] ||
        '';
      const signal = (body.match(/"signal"\s*:\s*"([^"]+)"/) || [])[1] || '';
      return [
        `${path.basename(full)} · ${new Date(mtime).toLocaleString('ru-RU')}`,
        reason ? `  причина: ${reason.trim().slice(0, 200)}` : '',
        termination ? `  termination: ${termination.trim().slice(0, 200)}` : '',
        signal ? `  signal: ${signal}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
}

/** Real OS name for prompts and system_info — a Mac must never be described as Windows. */
/** About This Mac facts. Serial number is intentionally omitted. */
async function readMacHardware() {
  if (process.platform !== 'darwin') return {};
  const read = async (cmd, args) => {
    try {
      const { stdout } = await execFileAsync(cmd, args, {
        timeout: 8000,
        maxBuffer: 256 * 1024,
        shell: false,
      });
      return String(stdout || '').trim();
    } catch {
      return '';
    }
  };
  const [brand, modelId, profile, osProduct, osVersion] = await Promise.all([
    read('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']),
    read('/usr/sbin/sysctl', ['-n', 'hw.model']),
    read('/usr/sbin/system_profiler', ['SPHardwareDataType']),
    read('/usr/bin/sw_vers', ['-productName']),
    read('/usr/bin/sw_vers', ['-productVersion']),
  ]);
  const pick = (label) => {
    const line = String(profile || '')
      .split('\n')
      .find((row) => row.includes(`${label}:`));
    return line ? line.split(':').slice(1).join(':').trim() : '';
  };
  return {
    chip: pick('Chip') || brand,
    modelName: pick('Model Name'),
    modelIdentifier: pick('Model Identifier') || modelId,
    cores: pick('Total Number of Cores'),
    memoryLabel: pick('Memory'),
    osProduct,
    osVersion,
  };
}

function osLabel() {
  if (process.platform === 'darwin') return `macOS (darwin ${os.release()})`;
  if (process.platform === 'win32') return `Windows ${os.release()}`;
  return `${process.platform} ${os.release()}`;
}

/** Anti-loop: identical browser_click refs with no DOM change. */
const clickLoopState = new Map();

function clickLoopKey(helpers) {
  const tab = helpers?.getActiveTab?.() || {};
  return `${tab.id || 0}|${tab.url || ''}`;
}

function noteClickAttempt(helpers, ref, result) {
  const key = clickLoopKey(helpers);
  const prev = clickLoopState.get(key) || { ref: '', count: 0, lastSig: '', unchangedStreak: 0 };
  const sameRef = prev.ref === String(ref);
  const unchanged = result?.domChanged === false;
  const next = {
    ref: String(ref),
    count: sameRef ? (prev.count || 0) + 1 : 1,
    lastSig: result?.afterFingerprint || prev.lastSig || '',
    unchangedStreak: sameRef && unchanged ? (prev.unchangedStreak || 0) + 1 : 0,
  };
  clickLoopState.set(key, next);
  return next;
}

function resetClickLoop(helpers) {
  clickLoopState.delete(clickLoopKey(helpers));
}

const execFileAsync = promisify(execFile);

function systemProxyState(raw) {
  const flags = Array.from(String(raw || '').matchAll(
    /^\s*(?:HTTP|HTTPS|SOCKS|FTP|RTSP|Gopher|ProxyAutoConfig|ProxyAutoDiscovery)Enable\s*:\s*([01])\s*$/gim
  ));
  if (flags.length) return flags.some((flag) => flag[1] === '1');
  return null;
}

function pingReplies(output, target) {
  if (process.platform === 'win32') {
    const replies = output.split(/\r?\n/).filter(line =>
      line.includes(' ' + target + ':') && /\bTTL\s*=\s*\d+/iu.test(line));
    if (replies.length) return replies.length;
    if (/unreachable|недоступен|timed out|превышен интервал|(?:Received|Получено)\s*=\s*0\b/iu.test(output)) return 0;
    return null;
  }
  const count = output.match(/\b(\d+)\s+(?:packets?\s+)?received\b/i)
    || output.match(/(?:Received|Получено)\s*=\s*(\d+)/iu);
  return count ? Number(count[1]) : null;
}
const http = require('http');
const { normalizeEscapedContent, wouldCorruptExistingHtml } = require('./build-intent');

const HOME = os.homedir();
const DESKTOP = path.join(HOME, 'Desktop');
const DOWNLOADS = path.join(HOME, 'Downloads');
const DOCUMENTS = path.join(HOME, 'Documents');

/** @type {Map<string, { server: import('http').Server, port: number, root: string, url: string }>} */
const localServers = new Map();

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

async function startStaticServer(rootDir, preferredPort = 5173) {
  const root = path.resolve(rootDir);
  const existing = localServers.get(root);
  if (existing) {
    return { port: existing.port, url: existing.url, root, reused: true };
  }

  const tryListen = (port) =>
    new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        try {
          let urlPath = decodeURIComponent((req.url || '/').split('?')[0] || '/');
          if (urlPath === '/') urlPath = '/index.html';
          const abs = path.normalize(path.join(root, urlPath));
          if (!abs.startsWith(root)) {
            res.writeHead(403);
            res.end('Forbidden');
            return;
          }
          fsSync.readFile(abs, (err, data) => {
            if (err) {
              res.writeHead(404);
              res.end('Not found');
              return;
            }
            res.writeHead(200, {
              'Content-Type': STATIC_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
            });
            res.end(data);
          });
        } catch (e) {
          res.writeHead(500);
          res.end(String(e.message || e));
        }
      });
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        const url = `http://127.0.0.1:${port}/`;
        localServers.set(root, { server, port, root, url });
        resolve({ port, url, root, reused: false });
      });
    });

  let port = Number(preferredPort) || 5173;
  for (let i = 0; i < 20; i += 1) {
    try {
      return await tryListen(port + i);
    } catch (err) {
      if (err && err.code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error('Не удалось найти свободный порт для локального сервера');
}

function expandUserPath(input, workspace) {
  if (!input || typeof input !== 'string') return workspace || DESKTOP;
  let p = input.trim();
  if (p === '~' || p === 'дом' || p === 'home') return HOME;
  if (/^(desktop|рабочий стол|рабочий_стол)$/i.test(p)) return DESKTOP;
  if (/^(downloads|загрузки)$/i.test(p)) return DOWNLOADS;
  if (/^(documents|документы)$/i.test(p)) return DOCUMENTS;
  if (/^(workspace|работа|проект)$/i.test(p)) return workspace || DESKTOP;
  // «workspace/mini-site» → <workspace>/mini-site, unless the workspace really has a
  // sub-folder named workspace.
  const wsPrefix = p.match(/^(?:\.\/)?(?:workspace|проект)[\\/](.*)$/i);
  if (wsPrefix && workspace) {
    try {
      if (!fsSync.statSync(path.join(workspace, 'workspace')).isDirectory()) p = wsPrefix[1];
    } catch (_) {
      p = wsPrefix[1];
    }
    if (!p) return workspace;
  }
  if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(HOME, p.slice(2));
  if (!path.isAbsolute(p) && workspace) p = path.join(workspace, p);
  return path.resolve(p);
}

function allowedRoots(workspace) {
  // С 15.10.2026 (владелец: агент должен работать как Cursor, в т.ч. с ~/.ssh/config) — вся домашняя
  // папка. Защита: правки спрашивают разрешение (режим «Ручной»), а в «Авто» чувствительные папки
  // (.ssh, ключницы, .aws, .gnupg) и системные пути всё равно требуют подтверждения — permissions.js.
  const roots = [HOME, DESKTOP, DOWNLOADS, DOCUMENTS];
  if (workspace) roots.push(path.resolve(workspace));
  return roots;
}

function withSshTrust(host, ctx) {
  return {
    ...host,
    userDataPath: ctx.userDataPath,
    win: ctx.win,
  };
}

function isUserSshConfig(targetPath) {
  const resolved = path.resolve(targetPath);
  const sshDir = path.resolve(path.join(HOME, '.ssh'));
  if (path.dirname(resolved) !== sshDir) return false;
  const base = path.basename(resolved);
  return base === 'config' || base.startsWith('config.');
}

function assertAllowedPath(targetPath, workspace) {
  const resolved = path.resolve(targetPath);
  const ok =
    isUserSshConfig(resolved) ||
    allowedRoots(workspace).some((root) => {
      const rel = path.relative(root, resolved);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
  if (!ok) {
    throw new Error(
      `Доступ ограничен домашними папками и workspace. Запрос: ${resolved}`
    );
  }
  return resolved;
}

function assertReadablePath(targetPath, workspace) {
  const resolved = path.resolve(targetPath);
  const roots = [
    ...allowedRoots(workspace),
    HOME,
    '/Applications',
    '/System/Applications',
    '/Library',
    '/tmp',
  ].map((root) => path.resolve(root));
  if (process.platform === 'darwin') roots.push('/private/tmp');
  const ok = roots.some((root) => {
    const rel = path.relative(root, resolved);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
  if (!ok) throw new Error(`Чтение этого системного пути запрещено: ${resolved}`);
  return resolved;
}

function toolDefs() {
  return [
    {
      name: 'list_folder',
      description: 'Показать содержимое папки',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'read_file',
      description:
        'Прочитать текстовый файл (до 2000 строк за раз; для больших — offset/limit). ' +
        'Для Excel/Word/CSV используй read_document — он понимает таблицы и документы.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          offset: { type: 'number', description: 'С какой строки читать (1-based)' },
          limit: { type: 'number', description: 'Сколько строк вернуть (по умолчанию 2000)' },
        },
        required: ['path'],
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'read_document',
      description:
        'Прочитать документ: Excel (.xlsx/.xls), Word (.docx/.doc), PDF, PowerPoint (.pptx), Keynote, Pages, Numbers, ' +
        'RTF, ODT/ODS/ODP, EPUB, CSV/TSV, JSON, Markdown. ' +
        'Локально — path; на сервере — hostId + path. Возвращает текст/таблицу для анализа.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          hostId: { type: 'string', description: 'SSH хост для удалённого файла' },
          sheet: { type: 'string', description: 'Имя листа Excel (опционально)' },
          maxRows: { type: 'number', description: 'Макс. строк таблицы (по умолчанию 200)' },
        },
        required: ['path'],
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'write_document',
      description:
        'Создать или перезаписать документ: txt, md, csv, tsv, json. ' +
        'Для Excel на сервере можно записать CSV с тем же именем .csv.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string', description: 'Текст или CSV/TSV содержимое' },
          hostId: { type: 'string', description: 'SSH хост для удалённого файла' },
        },
        required: ['path', 'content'],
      },
      risk: 'high',
      needsPermission: true,
      needsDiff: true,
    },
    {
      name: 'sheet_overview',
      description:
        'Таблица (Google или .xlsx/.csv на компьютере): вкладки и ПРОФИЛЬ столбцов — заголовок, тип (число/процент/деньги/дата/текст/формула), ' +
        'заполненность, диапазон значений. Начинай с него ЛЮБУЮ работу с таблицей — так ты знаешь, что где лежит, а не угадываешь.',
      parameters: { type: 'object', properties: { file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом компьютере; пусто — текущая таблица' }, sheet: { type: 'string', description: 'вкладка (лист) точно как в книге; пусто — первая/текущая' } } },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'sheet_find',
      description: 'Найти в таблице текст или число (Ctrl+F): адреса ячеек со строкой-контекстом. Где лежит клиент/кампания/сумма, в какой строке что исправить.',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом компьютере; пусто — текущая таблица' }, sheet: { type: 'string', description: 'вкладка (лист) точно как в книге; пусто — первая/текущая' }, text: { type: 'string' }, exact: { type: 'boolean', description: 'ячейка целиком равна text' }, limit: { type: 'number' } },
        required: ['text'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'sheet_read',
      description: 'Прочитать диапазон с адресами ячеек (A1:H40). formulas:true — формулы вместо значений. Чтобы найти, куда писать, и проверить результат.',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом компьютере; пусто — текущая таблица' }, sheet: { type: 'string', description: 'вкладка (лист) точно как в книге; пусто — первая/текущая' }, range: { type: 'string', description: 'A1-диапазон, по умолчанию A1:Z60' }, formulas: { type: 'boolean' } },
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'sheet_query',
      description:
        'РАСЧЁТЫ КОДОМ по таблице: фильтр, группировка, sum/avg/min/max/median/count/count_distinct/ratio, сортировка. ' +
        'Любые итоги, суммы, средние, доли, топы — ТОЛЬКО через этот инструмент, не считай в уме. Строки «Итого» в данных не учитываются. ' +
        'query: {"filters":[{"column":"Город","op":"=|!=|>|>=|<|<=|contains|in|empty|not_empty","value":"Москва"}],"group_by":["Месяц"],' +
        '"aggregates":[{"fn":"sum","column":"Выручка"},{"fn":"ratio","column":"Клики","of":"Показы","as":"CTR"}],"sort":{"by":"sum(Выручка)","dir":"desc"},"limit":20}. ' +
        'При группировке с aggregates итог по всем подходящим строкам уже есть в конце результата. Не запрашивай его повторно. ' +
        'Только group_by — количество строк по группам. Без group_by и aggregates — отфильтрованные строки (columns — какие столбцы показать). Столбец — заголовок или буква.',
      parameters: { type: 'object', properties: { file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом компьютере; пусто — текущая таблица' }, sheet: { type: 'string', description: 'вкладка (лист) точно как в книге; пусто — первая/текущая' }, query: { type: 'object' } }, required: ['query'] },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'sheet_write',
      description:
        'ЗАПИСЬ в таблицу: values (строки × колонки) начиная с start_cell, или mode:"append" — в конец данных. Значения как ввёл бы человек: ' +
        'числа, текст, формулы «=SUM(B2:B9)». Ячейки с формулами НЕ перезаписываются, пока пользователь прямо не попросил (overwrite_formulas:true). ' +
        'После записи инструмент сам перечитывает и отвечает ✅/❌. Откат — sheet_undo.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом компьютере; пусто — текущая таблица' },
          sheet: { type: 'string', description: 'вкладка (лист) точно как в книге; пусто — первая/текущая' },
          start_cell: { type: 'string', description: 'левая верхняя ячейка, напр. E10' },
          values: { type: 'array', items: { type: 'array', items: {} } },
          mode: { type: 'string', enum: ['update', 'append'] },
          overwrite_formulas: { type: 'boolean' },
        },
        required: ['values'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'sheet_tabs',
      description: 'Вкладки: action list (только чтение) | add (title) | rename (title → new_title, ссылки формул обновятся) | delete (title, только по прямой просьбе: allow_delete:true; откажет, если на лист ссылаются формулы).',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом компьютере; пусто — текущая таблица' }, action: { type: 'string', enum: ['list', 'add', 'rename', 'delete'] }, title: { type: 'string' }, new_title: { type: 'string' }, allow_delete: { type: 'boolean' } },
        required: ['action'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'sheet_format',
      description: 'Оформить диапазон: bold, italic, text_color и background (hex «#C00000»), number_format (percent | integer | decimal | date | свой «#,##0 ₽»). Google: ещё freeze_header, auto_width.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом Mac; пусто — текущая таблица' },
          sheet: { type: 'string', description: 'вкладка (лист) точно как в книге; пусто — первая/текущая' },
          range: { type: 'string' },
          bold: { type: 'boolean' },
          italic: { type: 'boolean' },
          text_color: { type: 'string' },
          background: { type: 'string' },
          number_format: { type: 'string' },
          freeze_header: { type: 'boolean' },
          auto_width: { type: 'boolean' },
        },
        required: ['range'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'sheet_undo',
      description: 'Отменить последнюю правку таблицы (вернуть прежние значения).',
      parameters: { type: 'object', properties: { file: { type: 'string', description: 'Google Таблица (ссылка, id или название) ИЛИ путь к .xlsx/.csv на этом Mac; пусто — текущая таблица' } } },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'sheet_structure',
      description:
        'Структура листа (.xlsx на Mac и Google Таблицы): action insert_rows {at, count} | delete_rows {at, count} | insert_cols {at:"C", count} | delete_cols | ' +
        'sort {range:"A2:F100", by:"C", dir:"asc|desc", header?} | merge/unmerge {range} | col_width {cols:"A:C", width} | freeze {cell:"B2"} | unfreeze | filter {range} | unfilter. ' +
        'Ссылки в формулах, объединения, условное форматирование, «умные таблицы» сдвигаются сами; книга пересчитывается.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          sheet: { type: 'string' },
          action: { type: 'string' },
          at: { type: 'string', description: 'номер строки или буква столбца' },
          count: { type: 'number' },
          range: { type: 'string' },
          by: { type: 'string' },
          dir: { type: 'string' },
          header: { type: 'boolean' },
          cols: { type: 'string' },
          width: { type: 'number' },
          cell: { type: 'string' },
        },
        required: ['action'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'doc_overview',
      description:
        'Word-документ целиком: структура заголовков с номерами ¶, таблицы T1…Tn (размер, первая строка), картинки, списки, комментарии, ' +
        'исправления рецензирования, колонтитулы, размер/поля страницы, стили. Начинай с него ЛЮБУЮ работу с Word.',
      parameters: { type: 'object', properties: { file: { type: 'string', description: 'путь к .docx (или .doc/.rtf/.odt/.pages — через конвертацию в .docx); пусто — открытый/текущий документ' } } },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'doc_find',
      description: 'Найти в Word текст (или regex:true) — номера ¶, адрес в таблице (T2 R3 C1) и контекст. Где что исправить.',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string', description: 'путь к .docx (или .doc/.rtf/.odt/.pages — через конвертацию в .docx); пусто — открытый/текущий документ' }, text: { type: 'string' }, regex: { type: 'boolean' }, caseSensitive: { type: 'boolean' }, limit: { type: 'number' } },
        required: ['text'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'doc_read',
      description: 'Прочитать абзацы ¶from–¶to (со стилями, **жирным**, *курсивом*, адресами ячеек) или таблицу целиком (table: N — по строкам R и ячейкам C).',
      parameters: { type: 'object', properties: { file: { type: 'string', description: 'путь к .docx (или .doc/.rtf/.odt/.pages — через конвертацию в .docx); пусто — открытый/текущий документ' }, from: { type: 'number' }, to: { type: 'number' }, table: { type: 'number' } } },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'doc_edit',
      description:
        'ПРАВКА Word с сохранением оформления. ops по порядку; номера ¶ — по документу ДО правки (как в doc_overview/doc_read). ' +
        'Текст: append {text, pageBreak?, bold?, size?, align?}, prepend, insert_after/insert_before {paragraph, text}, set_paragraph, delete_paragraph {paragraph, to?}, replace {find, replace}. ' +
        'text — Markdown: #/##/### заголовки, - пункты, | a | b | таблица, **жирный**. ' +
        'Оформление: format {paragraph|from,to|find, bold, italic, underline, strike, color, highlight (yellow|green|…), size, font, align, style ("Heading 2"|"Заголовок 1"|"Normal"), spacing_after, line_spacing, indent_cm} — с find оформляется только сама фраза; ' +
        'list {from, to, type: bullet|numbered|none, level?}. Таблицы: table_insert {after?, rows:[[...]]}, table_set {table, row, col, text}, table_add_row {table, after?, cells}, table_delete_row {table, row}, table_add_col {table, header, cells}, table_delete {table}. ' +
        'Прочее: image {path, after?, width_cm?, caption?}, page_break {after?}, header/footer {text ("{PAGE}", "{PAGES}" — номера), page_numbers?, align?}, page_setup {size: A4|Letter, orientation, margins_cm}, ' +
        'comment {paragraph|find, text}, remove_comments, accept_changes, reject_changes, toc. Перед сохранением документ проверяется; откат — doc_undo. saveAs — сохранить в другой файл.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'путь к .docx (или .doc/.rtf/.odt/.pages — через конвертацию в .docx); пусто — открытый/текущий документ' },
          ops: {
            type: 'array',
            items: {
              type: 'object',
              description: 'Имя операции передавай в поле op. Для одной ячейки используй {"op":"table_set","table":2,"row":3,"col":1,"text":"Новое значение"}.',
              required: ['op'],
              properties: {
                op: { type: 'string', description: 'Название операции из описания doc_edit, например table_set или replace' },
                paragraph: { type: 'integer', description: 'Номер исходного абзаца' },
                table: { type: 'integer', description: 'Номер таблицы из doc_overview' },
                row: { type: 'integer', description: 'Номер строки из doc_read' },
                col: { type: 'integer', description: 'Номер ячейки из doc_read' },
                text: { type: 'string', description: 'Текст для записи или вставки' },
                find: { type: 'string', description: 'Искомый текст для replace или format' },
                replace: { type: 'string', description: 'Новый текст для replace' },
              },
            },
          },
          saveAs: { type: 'string' },
        },
        required: ['ops'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'doc_export',
      description: 'Сохранить Word-документ как pdf (вёрстка как в Word, через Pages) | txt | md | html | rtf | odt — новым файлом рядом (или saveAs).',
      parameters: { type: 'object', properties: { file: { type: 'string', description: 'путь к .docx (или .doc/.rtf/.odt/.pages — через конвертацию в .docx); пусто — открытый/текущий документ' }, format: { type: 'string' }, saveAs: { type: 'string' } }, required: ['format'] },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'doc_undo',
      description: 'Отменить последнюю правку Word-документа (вернуть версию до неё).',
      parameters: { type: 'object', properties: { file: { type: 'string', description: 'путь к .docx (или .doc/.rtf/.odt/.pages — через конвертацию в .docx); пусто — открытый/текущий документ' } } },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'office_inspect',
      description:
        'Структура Word (.docx), Excel (.xlsx) или PDF перед правкой: абзацы Word с номерами ¶ и стилями, листы и ячейки Excel ' +
        'с адресами (A1) и формулами, страницы PDF с текстом. Номера/адреса — для office_edit.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string', description: 'Excel: лист (по умолчанию первый)' },
          fromRow: { type: 'number', description: 'Excel: с какой строки показать (по умолчанию 1)' },
          rows: { type: 'number', description: 'Excel: сколько строк показать (до 400)' },
          from: { type: 'number', description: 'Word: с какого абзаца' },
        },
        required: ['path'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'office_edit',
      description:
        'Создать новый Word/Excel/PDF (action:"create") и править PDF и Excel-ячейки. ДЛЯ ПРАВКИ WORD бери doc_edit (оформление, списки, таблицы, картинки). ' +
        'action:"edit" + ops, или action:"create" (новый файл: content для docx/pdf, sheets для xlsx). ' +
        'Word ops: {op:"append",text,pageBreak?,bold?,size?,align?} (в конец; pageBreak — с новой страницы), ' +
        '{op:"insert_after"|"insert_before",paragraph,text}, {op:"set_paragraph",paragraph,text}, {op:"delete_paragraph",paragraph,to?}, ' +
        '{op:"replace",find,replace,all?}. text — Markdown: #/##/### заголовки, - пункты, | a | b | таблицы, **жирный**. ' +
        'Excel ops: {op:"set",sheet?,cells:{"B2":10,"C2":"=B2*2","D2":"текст"}}, {op:"append_rows",sheet?,rows:[[..]]}, {op:"clear",cells:[..]}, ' +
        '{op:"add_sheet",name,rows}. PDF ops: {op:"append",text,size?,align?} (новые страницы в конце), {op:"insert_text_after",page,text}, ' +
        '{op:"stamp",page:N|"last",text,size?,color?,position:"top|center|bottom"} (надпись поверх страницы), ' +
        '{op:"replace_text",find,replace,page?,all?} (исправить слово/дату/сумму прямо на странице: старое закрывается, новое пишется на его месте), {op:"insert_pdf",from,after?}, ' +
        '{op:"delete_pages",pages:[..]}, {op:"rotate",pages,degrees}. Исходник перезаписывается с резервной копией; saveAs — сохранить в другой файл; ' +
        'если исходник не записать — сохранит рядом «(Schai)». Сначала office_inspect.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Файл .docx / .xlsx / .pdf' },
          action: { type: 'string', enum: ['edit', 'create'] },
          ops: { type: 'array', items: { type: 'object' }, description: 'Операции правки по порядку' },
          content: { type: 'string', description: 'create: текст Markdown для .docx/.pdf' },
          sheets: { type: 'array', items: { type: 'object' }, description: 'create .xlsx: [{name, rows:[[...]]}]' },
          saveAs: { type: 'string', description: 'Сохранить результат в этот файл, исходник не трогать' },
        },
        required: ['path'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'upload_file',
      description:
        'Загрузить локальный файл на SSH-сервер (бинарный SFTP). ' +
        'Для Excel/Word/documents на сервере затем read_document.',
      parameters: {
        type: 'object',
        properties: {
          hostId: { type: 'string' },
          localPath: { type: 'string', description: 'Путь на этом компьютере' },
          remotePath: { type: 'string', description: 'Куда положить на сервере' },
        },
        required: ['hostId', 'localPath', 'remotePath'],
      },
      risk: 'high',
      needsPermission: true,
      needsHostPermission: true,
    },
    {
      name: 'write_file',
      description: 'Создать или перезаписать текстовый файл',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
      risk: 'high',
      needsPermission: true,
      needsDiff: true,
    },
    {
      name: 'move_path',
      description:
        'Переместить или переименовать файл/папку внутри разрешённых пользовательских папок. ' +
        'Для переименования destination — новый путь.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string' },
          destination: { type: 'string' },
        },
        required: ['source', 'destination'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'copy_path',
      description: 'Скопировать файл или папку внутри разрешённых пользовательских папок.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string' },
          destination: { type: 'string' },
        },
        required: ['source', 'destination'],
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'delete_path',
      description:
        'Удалить файл или папку внутри разрешённых пользовательских папок. ' +
        'Для непустой папки recursive=true. Всегда требует подтверждения.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          recursive: { type: 'boolean' },
        },
        required: ['path'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'search_files',
      description: 'Найти файлы по имени или содержимому в workspace',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          path: { type: 'string' },
          content: { type: 'boolean' },
        },
        required: ['query'],
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'codebase_search',
      description: 'Поиск по индексу кода workspace. Возвращает пути и фрагменты. ' +
        'Если нужно проверить реализацию, прочитай выбранный файл по пути из hits через read_file. Не делай вывод о теле функции по сигнатуре.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'number' } },
        required: ['query'],
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'apply_composer',
      description:
        'Применить multi-file правки Composer (JSON files[] или patch/fence). Создаёт checkpoint.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          files: {
            type: 'array',
            items: {
              type: 'object',
              properties: { path: { type: 'string' }, content: { type: 'string' } },
            },
          },
          label: { type: 'string' },
        },
      },
      risk: 'high',
      needsPermission: true,
      needsDiff: true,
    },
    {
      name: 'git_status',
      description: 'git status workspace',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'git_diff',
      description: 'git diff (опционально file/staged)',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string' }, staged: { type: 'boolean' } },
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'git_commit',
      description: 'git add -A && git commit -m',
      parameters: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'git_pr',
      description: 'Создать Pull Request через gh pr create. Передай исходную ветку в head, целевую в base. После отказа не повторяй запрос и не используй другие способы публикации.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          body: { type: 'string' },
          head: { type: 'string', description: 'Исходная ветка' },
          base: { type: 'string', description: 'Целевая ветка' },
        },
        required: ['title', 'head', 'base'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'checkpoint_restore',
      description: 'Откатить файлы к checkpoint после Composer',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'rules_read',
      description: 'Прочитать .schai/rules.json (rules/memories/hooks)',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
    },
    {
      name: 'mcp_list_tools',
      description: 'Без serverId покажи включённые серверы MCP Schai.ru и компьютера с их ID. С serverId покажи инструменты и схемы параметров. Сначала узнай ID, не выдумывай его.',
      parameters: {
        type: 'object',
        properties: { serverId: { type: 'string' } },
        required: [],
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'mcp_call',
      description: 'Вызвать инструмент MCP Schai.ru или локальный по serverId из mcp_list_tools. Не передавай пароли и ключи в args.',
      parameters: {
        type: 'object',
        properties: {
          serverId: { type: 'string' },
          tool: { type: 'string' },
          args: { type: 'object' },
        },
        required: ['serverId', 'tool'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'run_terminal',
      description:
        `Выполнить команду на этом компьютере (${osLabel()}). ` +
        'Простая команда: бинарник в command, аргументы отдельными строками в args. ' +
        'Нужен пайплайн (| ; && grep tail) — положи всю строку целиком в параметр shell, ' +
        'она выполнится через PowerShell на Windows и /bin/sh на Mac. Перенаправление > / >> разрешено только в файлы внутри workspace, ' +
        'подстановка $(…) и backticks запрещены. Долгие процессы (dev-server) — background=true. Это ЕДИНСТВЕННЫЙ tool для команд: ' +
        'не придумывай shell / bash / terminal. ' +
        (process.platform === 'darwin'
          ? 'В режиме «Авто» команды без подтверждения идут в песочнице: пишут только в папку проекта, временные папки ' +
            'и кэши (npm, pip, cargo…); чтение, сеть, open/osascript работают. Нужна запись вне проекта (brew, ' +
            'глобальная установка, ~/Library, конфиги) — укажи sandbox:false и reason, пользователь подтвердит. '
          : '') +
        (process.platform === 'darwin'
          ? 'Диагностика сети на Mac (доступна без пароля): ifconfig -a, netstat -rn, ' +
            'route get default, scutil --proxy, scutil --dns, networksetup -listallnetworkservices, ' +
            'networksetup -getwebproxy Wi-Fi, sysctl -n net.inet.ip.forwarding, ' +
            'lsof -nP -iTCP -sTCP:LISTEN, ping -c 3 1.1.1.1, traceroute -m 8 1.1.1.1, dig, ' +
            'curl -sS -m 5 https://api.ipify.org, sw_vers. ' +
            'Для сети сначала вызови network_diagnostics — он собирает всё это одним шагом.'
          : 'Диагностика сети: ipconfig /all, route print, netsh winhttp show proxy, netstat -rn, nslookup.'),
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Бинарник без аргументов, например ifconfig' },
          args: { type: 'array', items: { type: 'string' } },
          shell: {
            type: 'string',
            description: 'Целая строка с пайпами вместо command/args, например: log show --last 30m | tail -50',
          },
          cwd: { type: 'string', description: 'Рабочая папка (по умолчанию workspace)' },
          timeout_ms: { type: 'number', description: 'Таймаут, мс (по умолчанию 30000, максимум 300000)' },
          background: {
            type: 'boolean',
            description:
              'Запустить как фоновый процесс (dev-server, watcher): вернёт pid и logPath, вывод пишется в лог; читай его read_file. Остановить: stop_pid.',
          },
          stop_pid: { type: 'number', description: 'Остановить ранее запущенный фоновый процесс по pid' },
          sandbox: {
            type: 'boolean',
            description: 'false — выполнить вне песочницы (запись вне проекта); спросит пользователя. По умолчанию не указывай.',
          },
          reason: { type: 'string', description: 'Зачем нужна команда вне песочницы (одна фраза для пользователя)' },
        },
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'exec_command',
      description:
        'Интерактивная команда (как в Codex): запускает процесс, ждёт вывод yield_time_ms и возвращает его. Если процесс ' +
        'ещё работает — вернёт session_id, дальше общайся через write_stdin. Для команд, которые ЗАДАЮТ ВОПРОСЫ ' +
        '(npm init, create-*-app, мастера установки, y/n), REPL (python3, node), долгих сборок и тестов, за выводом которых ' +
        'надо следить. Обычные короткие команды — run_terminal. Запускается в настоящем терминале (PTY): введённый текст ' +
        'виден в выводе (эхо). Песочница и sandbox:false — как у run_terminal.',
      parameters: {
        type: 'object',
        properties: {
          cmd: { type: 'string', description: 'Команда целиком (выполняется через PowerShell на Windows и /bin/sh на Mac -c)' },
          workdir: { type: 'string', description: 'Рабочая папка (по умолчанию workspace)' },
          tty: { type: 'boolean', description: 'Псевдотерминал (PTY), по умолчанию true; false — обычные каналы' },
          yield_time_ms: { type: 'number', description: 'Сколько ждать вывода перед ответом: 250–30000, по умолчанию 10000' },
          sandbox: { type: 'boolean', description: 'false — вне песочницы (спросит пользователя)' },
          reason: { type: 'string', description: 'Зачем нужен запуск вне песочницы' },
        },
        required: ['cmd'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'write_stdin',
      description:
        'Написать в работающую сессию exec_command и получить новый вывод. chars — что ввести (не забудь "\n" в конце ' +
        'строки); "\u0003" — Ctrl-C (остановить), "\u0004" — Ctrl-D (конец ввода); пустая строка — просто подождать и ' +
        'забрать вывод (опрос долгой сборки). Ответ содержит exit_code, когда процесс завершился.',
      parameters: {
        type: 'object',
        properties: {
          session_id: { type: 'number', description: 'session_id из exec_command' },
          chars: { type: 'string', description: 'Ввод; пусто — только забрать вывод' },
          yield_time_ms: { type: 'number', description: 'Сколько ждать вывода: после ввода по умолчанию 250, опрос — 5000 (до 120000)' },
        },
        required: ['session_id'],
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'network_diagnostics',
      description:
        (process.platform === 'win32' ? 'Windows: данные WinHTTP в systemProxy относятся только к WinHTTP. Если параметр неизвестен, не утверждай, что он выключен. ' : '') +
        'Прочитать сетевое состояние этого компьютера одним шагом: интерфейсы (включая VPN utun), ' +
        'таблица маршрутов и шлюз по умолчанию, DNS, системный прокси, IP-forwarding (раздаёт ли ' +
        'машина трафик), NAT/pf, слушающие порты и внешний IP. Только чтение, ничего не меняет. ' +
        'Поле ping содержит адрес внешнего узла и результат проверки по IP. Шлюз из defaultRoute отдельно не проверялся. ' +
        'Сначала сообщи результат ping по IP, отдельно — результат запроса к probeUrl. ' +
        'Ошибка разрешения одного имени не доказывает отказ DNS для всех сайтов. Настройки прокси не подтверждают его доступность. ' +
        'Вызывай это первым для любой задачи «трафик не идёт / нет интернета / не работает прокси или VPN».',
      parameters: {
        type: 'object',
        properties: {
          probeUrl: {
            type: 'string',
            description: 'Необязательно: URL для проверки выхода в интернет (по умолчанию api.ipify.org)',
          },
        },
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'app_diagnostics',
      description: process.platform==='win32' ? 'Проверить запущенные процессы приложения Windows по точному имени файла EXE. Показывает PID, CPU, память и признаки зависания окна. Не запускает приложение.' :
        'Разобраться, почему приложение на этом компьютере не работает — одним шагом, только чтение. ' +
        'Находит сам бандл приложения (даже если название написано с опечаткой), показывает: запущено ли ' +
        'оно и сколько процессов, последние отчёты о падениях с причиной краша, карантин Gatekeeper и ' +
        'подпись, агенты launchctl, свежие записи системного лога по этому процессу, версию и дату сборки. ' +
        'Вызывай это ПЕРВЫМ для любого «приложение X не работает / не запускается / вылетает / зависает», ' +
        'даже если название приложения непонятное — инструмент вернёт похожие установленные приложения.',
      parameters: {
        type: 'object',
        properties: {
          app: {
            type: 'string',
            description: 'Название приложения как сказал пользователь (например «HAPP», «Telegram»)',
          },
        },
        required: ['app'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'process_diagnostics',
      description: process.platform==='win32' ? 'Поиск запущенных процессов Windows по точному имени или PID, загрузка и признаки зависания окон.' :
        'Проверить локальный процесс, CLI-службу или Homebrew service, которые не являются .app: ' +
        'процессы, launchctl, brew services и путь исполняемого файла. Только чтение.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Имя процесса или службы: postgres, nginx, redis, node' },
        },
        required: ['query'],
      },
      risk: 'low',
      needsPermission: false,
    },
    ...(process.platform === 'win32' ? [
      {
        name: 'win_apps',
        description: 'Список окон приложений Windows. Для выбора окна используй windowId.',
        parameters: { type: 'object', properties: {} },
        risk: 'low',
      },
      {
        name: 'win_snapshot',
        description: 'Прочитать доступные элементы окна из win_apps с согласия пользователя. Возвращает одноразовые ref и действия.',
        parameters: { type: 'object', properties: { windowId: { type: 'string' } }, required: ['windowId'] },
        risk: 'medium',
      },
      {
        name: 'win_action',
        description: 'По свежему ref из win_snapshot нажать элемент, раскрыть меню или заменить текст (до 1000 символов). После действия снова вызови win_snapshot.',
        parameters: {
          type: 'object',
          properties: {
            ref: { type: 'string' },
            action: { type: 'string', enum: ['press', 'show_menu', 'set_text'] },
            text: { type: 'string' },
          },
          required: ['ref', 'action'],
        },
        risk: 'high',
      },
    ] : []),
    ...(process.platform === 'darwin' ? [
      {
        name: 'mac_apps',
        description: 'Список запущенных приложений macOS и статус разрешения «Универсальный доступ». Для запуска используй app_control.',
        parameters: { type: 'object', properties: {} },
        risk: 'low',
      },
      {
        name: 'mac_snapshot',
        description: 'Прочитать окна и меню приложения по pid из mac_apps. Показывает доступные действия и одноразовые ref.',
        parameters: { type: 'object', properties: { pid: { type: 'number' } }, required: ['pid'] },
        risk: 'medium',
      },
      {
        name: 'mac_action',
        description: 'Выполнить действие по ref из mac_snapshot с разрешения пользователя. После действия заново прочитай интерфейс.',
        parameters: {
          type: 'object',
          properties: {
            ref: { type: 'string' },
            action: { type: 'string', enum: ['press', 'show_menu', 'set_text'] },
            text: { type: 'string', description: 'Текст для set_text' },
          },
          required: ['ref', 'action'],
        },
        risk: 'high',
      },
    ] : []),
    {
      name: 'app_control',
      description: process.platform === 'win32'
        ? 'Запуск зарегистрированного приложения по имени, фокус, мягкое закрытие окна или перезапуск. force_quit доступно только для зависшего окна (hung=true) по явному запросу пользователя. Для открытого окна укажи имя из win_apps и windowId.'
        :
        'Запустить, вывести на передний план, закрыть или перезапустить установленное приложение на этом Mac. ' +
        'Сам находит .app по названию и исправляет небольшие опечатки. Используй, когда пользователь ' +
        'просит «запусти / открой / включи / закрой / перезапусти приложение» — не подменяй это терминалом.',
      parameters: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Название приложения' },
          ...(process.platform === 'win32' ? { windowId: { type: 'string' } } : {}),
          action: {
            type: 'string',
            enum: ['start', 'focus', 'quit', 'restart', ...(process.platform==='win32'?['force_quit']:[])],
            description: 'start (по умолчанию), focus, quit или restart',
          },
        },
        required: ['app'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'open_path',
      description: 'Открыть файл/папку как при двойном клике',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'serve_folder',
      description:
        'Поднят локальный HTTP-сервер для папки (index.html) и открыть URL во вкладке Schai',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          port: { type: 'number' },
          open: { type: 'boolean' },
        },
        required: ['path'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'open_url',
      description: 'Открыть URL во вкладке Schai',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
      risk: 'low',
    },
    {
      name: 'system_info',
      description:
        'Сведения об ЭТОМ компьютере: модель, чип (Apple M / Intel), ядра, память, ОС. ' +
        'Вызывай сразу на «какой чип», «какой мак», «об этом мак». Не проси пользователя открывать меню Apple или Терминал.',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
    },
    {
      name: 'system_diagnostics',
      description: process.platform==='win32' ? 'Мониторинг CPU, ОЗУ, диска, зависаний и ресурсоёмких процессов Windows.' :
        'Одним шагом проверить ресурсы этого компьютера: свободное место, общую и свободную память, ' +
        'load average, uptime, батарею и процессы с наибольшими CPU/RAM. Только чтение. Используй для ' +
        '«что грузит Mac / сколько памяти или места / Mac тормозит», а не app_diagnostics.',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'clipboard_read',
      description:
        'Прочитать текст из буфера обмена этого компьютера. Только чтение; вызывай для «что в буфере / вставь из буфера».',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'clipboard_write',
      description: 'Записать переданный текст в буфер обмена этого компьютера.',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'desktop_screenshot',
      description:
        'Сделать скриншот всего экрана macOS и сохранить PNG в workspace. Это экран компьютера, ' +
        'не browser_screenshot активной веб-страницы.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Путь PNG внутри workspace; по умолчанию desktop-screenshot.png',
          },
        },
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'open_system_settings',
      description:
        'Открыть нужный раздел Системных настроек macOS: Wi-Fi, сеть, приватность, звук, дисплеи или общие. ' +
        'Используй вместо поиска приложения «Системные настройки».',
      parameters: {
        type: 'object',
        properties: {
          pane: {
            type: 'string',
            enum: ['wifi', 'network', 'privacy', 'sound', 'display', 'general'],
          },
        },
        required: ['pane'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'macos_setting',
      description:
        'Изменить разрешённую настройку macOS на этом компьютере (сейчас: автоскрытие Dock). ' +
        'Выполняется локально в Electron, не произвольный shell. ' +
        'Если пользователь просит «сделай сам / выполни / выключи автоскрытие Dock» — вызови этот tool, не отказывайся.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['dock_autohide'],
            description: 'Имя настройки. dock_autohide — показывать или прятать Dock.',
          },
          enabled: {
            type: 'boolean',
            description: 'true — включить автоскрытие Dock; false — выключить (панель всегда видна).',
          },
        },
        required: ['action', 'enabled'],
      },
      risk: 'medium',
      needsPermission: false,
    },
    {
      name: 'memory_read',
      description:
        'Прочитать локальную память о пользователе (имя, заметки, факты). Данные только на ПК.',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
    },
    {
      name: 'memory_write',
      description:
        'Сохранить факт или заметку о пользователе локально на ПК (не на сервере).',
      parameters: {
        type: 'object',
        properties: {
          fact: { type: 'string', description: 'Короткий факт для запоминания' },
          notes: { type: 'string', description: 'Полные заметки (заменяют предыдущие)' },
          displayName: { type: 'string', description: 'Как обращаться к пользователю' },
        },
      },
      risk: 'low',
      needsPermission: true,
    },
    {
      name: 'browser_info',
      description: 'Активная вкладка браузера',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
    },
    {
      name: 'browser_tabs',
      description: 'Список доступных вкладок Schai с ID. Используй browser_switch для выбора вкладки задачи.',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
    },
    {
      name: 'browser_switch',
      description: 'Выбрать вкладку для следующих действий агента по ID из browser_tabs. После выбора сделай новый browser_snapshot.',
      parameters: { type: 'object', properties: { tabId: { type: 'string' } }, required: ['tabId'] },
      risk: 'low',
    },
    {
      name: 'browser_navigate',
      description: 'Перейти по URL в активной или новой вкладке',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          newTab: { type: 'boolean' },
          tabId: { type: 'string', description: 'ID существующей вкладки из browser_tabs, если newTab=false' },
        },
        required: ['url'],
      },
      risk: 'low',
    },
    {
      name: 'browser_snapshot',
      description:
        'Снимок интерактивных элементов активной вкладки с ref (для кликов). ' +
        'Включает same-origin и cross-origin iframe, open/closed Shadow DOM.',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'browser_page_text',
      description: 'Текст и выделение с открытой страницы (для анализа контента)',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'browser_screenshot',
      description:
        'Скриншот видимой области активной вкладки (зрение модели). Возвращает base64 JPEG.',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'browser_click',
      description:
        'Реальный клик (CDP mouse) по элементу ref из browser_snapshot. Сначала всегда делай snapshot. ' +
        'Можно передать text вместо ref — кликнет первую кнопку/ссылку с этим текстом или href. ' +
        'Не кликай один и тот же ref повторно — если чат уже открыт, сразу browser_type в composer (contenteditable / role=textbox).',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          text: { type: 'string', description: 'Текст или часть URL элемента, если ref неизвестен' },
        },
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'browser_type',
      description:
        'Замена текста в поле ref (input/textarea/contenteditable composer). Если значение уже верно, не вводи его повторно. ' +
        'Для мессенджера: ref из composers snapshot, text=сообщение, submit=true чтобы отправить (Enter). ' +
        'Для полей password нужен allowPassword=true.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          text: { type: 'string' },
          submit: { type: 'boolean' },
          allowPassword: { type: 'boolean' },
        },
        required: ['ref', 'text'],
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'browser_fill',
      description:
        'Заполнить несколько полей формы на открытой странице за один вызов: текстовые поля, textarea, select ' +
        '(value или видимый текст варианта), checkbox (true/false), radio (true), contenteditable. ' +
        'ref — из browser_snapshot (у полей там есть label, placeholder, value, checked, options). ' +
        'Кнопку «Отправить» после заполнения нажимай browser_click. Поля пароля — только с allowPassword=true.',
      parameters: {
        type: 'object',
        properties: {
          fields: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                ref: { type: 'string' },
                value: { type: 'string', description: 'Текст, вариант select, true/false для галочек' },
              },
              required: ['ref', 'value'],
            },
          },
          allowPassword: { type: 'boolean' },
        },
        required: ['fields'],
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'browser_control',
      description: 'Действие action: back, forward, reload, scroll (dy в пикселях), hover (ref), key (Enter, Tab, Escape, ArrowUp/Down/Left/Right, Home, End, PageUp/Down).',
      parameters: { type:'object', properties:{
        action:{type:'string',enum:['back','forward','reload','scroll','hover','key']},
        ref:{type:'string'}, dy:{type:'number'}, key:{type:'string'}
      }, required:['action'] },
      risk:'medium',
      needsPermission:true,
    },
    {
      name: 'browser_wait',
      description: 'Короткая пауза (мс) после клика/навигации, пока UI мессенджера/страницы стабилизируется.',
      parameters: {
        type: 'object',
        properties: {
          ms: { type: 'number', description: 'Пауза в миллисекундах (по умолчанию 400, макс 15000)' },
        },
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'ssh_list',
      description: 'Список сохранённых SSH хостов',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
    },
    {
      name: 'ssh_exec',
      description: 'Выполнить команду по SSH. Для длинного вывода stdout и stderr содержат начало, stdoutTail и stderrTail — конец. Поля stdoutOmitted и stderrOmitted указывают на пропуск в середине.',
      parameters: {
        type: 'object',
        properties: {
          hostId: { type: 'string' },
          command: { type: 'string' },
        },
        required: ['hostId', 'command'],
      },
      risk: 'high',
      needsPermission: true,
      needsHostPermission: true,
    },
    {
      name: 'metrika_status',
      description: 'Статус подключения Яндекс.Метрики (счётчик, OAuth)',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'metrika_query',
      description:
        'Отчёт Яндекс.Метрики (счётчик пользователя на schai.ru). Несколько метрик за один вызов — через запятую: ' +
        'metric="visits,users,pageviews,bounceRate,avgDuration". Один период на вызов. ' +
        'Результат: total по каждой метрике (и rows при groupBy). Для таблицы «7 дней + 30 дней» нужно ровно 2 вызова.',
      parameters: {
        type: 'object',
        properties: {
          metric: {
            type: 'string',
            description: 'visits | users | pageviews | bounceRate | avgDuration (средняя длительность в секундах) — список через запятую',
          },
          period: {
            type: 'string',
            description: 'today | yesterday | week (7 дней) | month (30 дней) | quarter (90 дней) | year. Другие значения не принимаются.',
          },
          groupBy: {
            type: 'string',
            description: 'Разбивка (опционально): source (источники трафика) | device (устройства) | page | region | search_phrase',
          },
          goal: { type: 'string', description: 'id цели (опционально)' },
          segment: { type: 'string' },
          filterUtm: { type: 'string' },
        },
        required: ['metric', 'period'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'metrika_manage',
      description:
        'Управление Яндекс.Метрикой: цели, фильтры, сегменты, доступы (через API schai.ru)',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          name: { type: 'string' },
          id: { type: 'string' },
          value: { type: 'string' },
        },
      },
      risk: 'high',
      needsPermission: true,
    },
    {
      name: 'google_status',
      description: 'Статус Google-интеграций аккаунта Schai (почта, календарь, Docs/Drive)',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'google_docs',
      description:
        'Работа с Google Docs/Drive/Sheets: проверить подключение и открыть документы в браузере Schai. ' +
        'После открытия редактируй через browser_snapshot → browser_click / browser_type.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            description: 'status | open | list (list=открыть список на Drive)',
          },
          target: {
            type: 'string',
            description: 'docs | drive | sheets | slides',
          },
          url: { type: 'string', description: 'Прямая ссылка на документ (если есть)' },
          newTab: { type: 'boolean' },
        },
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'google_sheets',
      description:
        'Google Таблицы пользователя через подключённый Google-аккаунт schai.ru (без браузера). ' +
        'action=create: title + rows (первая строка — заголовки) → создаёт таблицу и возвращает url. ' +
        'append/overwrite: spreadsheetId (или url) + rows. update: spreadsheetId + range ("Лист1!A1:C5") + rows. ' +
        'read: query (название/ссылка/id) → значения вкладок. list: query → таблицы на Диске. recent → последняя таблица.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'create | append | overwrite | update | read | list | recent' },
          title: { type: 'string', description: 'Название новой таблицы (create)' },
          rows: {
            type: 'array',
            items: { type: 'array', items: { type: 'string' } },
            description: 'Матрица значений; первая строка — заголовки',
          },
          spreadsheetId: { type: 'string', description: 'id или полная ссылка на таблицу' },
          range: { type: 'string', description: 'Диапазон A1 для update, напр. "Лист1!A1:D20"' },
          tab: { type: 'string', description: 'Имя вкладки для overwrite (опционально)' },
          query: { type: 'string', description: 'Название/ссылка/id для read и list' },
          open: { type: 'boolean', description: 'Открыть созданную таблицу во вкладке (по умолчанию да)' },
        },
        required: ['action'],
      },
      risk: 'medium',
      needsPermission: false,
    },
    {
      name: 'rsya_query',
      description: 'Отчёт Яндекс РСЯ / рекламной статистики через schai.ru',
      parameters: {
        type: 'object',
        properties: {
          period: { type: 'string' },
          metric: { type: 'string' },
        },
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'assistant_briefing',
      description:
        'Утренний брифинг: почта/календарь Google + сводка Яндекс.Метрики (если подключено)',
      parameters: { type: 'object', properties: {} },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'corp_ask',
      description:
        'Спросить корпоративный ИИ-агент портала компании (бот-делегат из мессенджера schai.ru; работает на ' +
        'сервере компании, видит её данные: кампании, дешборды, регламенты, KPI). Только если Делегат подключён. ' +
        'Ответ приходит за 2–5 мин — задавай один полный, самодостаточный вопрос/поручение, а не серию мелких. ' +
        'Портал помнит разговор; «/new» — начать новый.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Вопрос или поручение корпоративному ИИ целиком' },
        },
        required: ['question'],
      },
      risk: 'medium',
      needsPermission: true,
    },
    {
      name: 'generate_image',
      description:
        'Сгенерировать картинку по текстовому описанию (как на schai.ru /api/skills/image). ' +
        'Для запросов «нарисуй», «сделай картинку/иллюстрацию/обложку». Возвращает URL. Музыку не генерируй.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Подробное описание картинки',
          },
          aspectRatio: {
            type: 'string',
            description: 'Опционально: 1:1, 16:9, 9:16',
          },
        },
        required: ['prompt'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'generate_video',
      description:
        'Сгенерировать короткое видео по описанию (как на schai.ru /api/skills/video). ' +
        'Для «сделай видео/ролик/клип». duration только 4, 6 или 8 секунд. Возвращает URL и charged_pt — списание в РТ. ' +
        'Если charged_pt равен null, сумма неизвестна. Музыку не генерируй.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Описание сцены в кадре',
          },
          duration: {
            type: 'number',
            description: 'Длительность: 4, 6 или 8 (по умолчанию 4)',
          },
        },
        required: ['prompt'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'sftp_list',
      description: 'Показать содержимое удалённой папки по SFTP и размер файлов в байтах, если сервер его передал',
      parameters: {
        type: 'object',
        properties: {
          hostId: { type: 'string' },
          path: { type: 'string' },
        },
        required: ['hostId'],
      },
      risk: 'low',
      needsPermission: true,
      needsHostPermission: true,
    },
    {
      name: 'sftp_read',
      description: 'Прочитать текст по SFTP (UTF-8, до 512 КБ). Один вызов возвращает до 20 000 символов с учётом размера ответа. ' +
        'При truncated=true прочитана только часть файла. Для продолжения передай nextOffset как offset. ' +
        'Для конца файла используй tail=true. Не делай вывод о непрочитанной части.',
      parameters: {
        type: 'object',
        properties: {
          hostId: { type: 'string' },
          path: { type: 'string' },
          offset: { type: 'integer', minimum: 0, description: 'Сколько символов пропустить от начала, по умолчанию 0.' },
          tail: { type: 'boolean', description: 'Прочитать до 20 000 последних символов. Не сочетать с offset.' },
        },
        required: ['hostId', 'path'],
      },
      risk: 'low',
      needsPermission: true,
      needsHostPermission: true,
    },
    {
      name: 'sftp_write',
      description: 'Записать файл по SFTP',
      parameters: {
        type: 'object',
        properties: {
          hostId: { type: 'string' },
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['hostId', 'path', 'content'],
      },
      risk: 'high',
      needsPermission: true,
      needsHostPermission: true,
    },
    ...toolsExtra.extraToolDefs(),
  ];
}

/**
 * Read-only diagnostics that may run without a consent dialog: a network triage needs
 * ~10 commands in a row, and a modal per command means the task never completes.
 * Anything that can change state (route add, networksetup -set*, sysctl -w, pfctl -e)
 * falls through to the normal permission prompt.
 */
const READ_ONLY_COMMAND_GUARDS = {
  ifconfig: () => true,
  netstat: () => true,
  arp: () => true,
  ip: (a) => ['addr', 'route', 'link', 'a', 'r'].includes(String(a[0] || '')),
  ss: () => true,
  lsof: () => true,
  ping: () => true,
  ping6: () => true,
  traceroute: () => true,
  traceroute6: () => true,
  dig: () => true,
  nslookup: () => true,
  host: () => true,
  uname: () => true,
  sw_vers: () => true,
  hostname: () => true,
  whoami: () => true,
  id: () => true,
  ipconfig: () => true,
  scutil: (a) =>
    (String(a[0] || '') === '--nc' && ['list', 'status', 'show'].includes(String(a[1] || ''))) ||
    a.every((x) => /^--(proxy|dns|nwi)$/i.test(String(x))),
  route: (a) => ['get', 'print', '-n'].includes(String(a[0] || '')),
  networksetup: (a) => /^-(get|listall)/i.test(String(a[0] || '')),
  sysctl: (a) => !a.some((x) => String(x) === '-w' || String(x).includes('=')),
  pfctl: (a) => a.includes('-s'),
  netsh: (a) => a.includes('show'),
  // Аудит 18.10.2026: прежний чёрный список флагов обходился (-d@file, --json @-, -o/path, -K).
  // Без вопроса — только простой GET: известные безопасные флаги и адреса, ничего не пишет и не шлёт.
  curl: (a) => {
    const withValue = new Set(['-m', '--max-time', '--connect-timeout', '-w', '--write-out', '-x', '--proxy', '-A', '--user-agent', '--retry']);
    for (let i = 0; i < a.length; i += 1) {
      const x = String(a[i]);
      if (withValue.has(x)) { i += 1; continue; }
      if (x === '-o' || x === '--output') {
        if (String(a[i + 1] || '') !== '/dev/null') return false;
        i += 1;
        continue;
      }
      if (/^-[sSILivfk]+$/.test(x) || /^--(silent|show-error|head|include|location|verbose|fail|insecure|compressed|ipv4|ipv6|http1\.1|http2)$/.test(x)) continue;
      if (/^--(max-time|connect-timeout|proxy|retry)=/.test(x)) continue;
      if (x.startsWith('-')) return false;
      if (!/^(https?:\/\/|socks5h?:\/\/)?[\w.-]+(:\d+)?(\/[^\s]*)?$/i.test(x)) return false;
    }
    return true;
  },
  // Troubleshooting an app on this Mac means a dozen read-only probes in a row.
  // Asking consent for each one turned diagnosis into an interrogation.
  ps: () => true,
  pgrep: () => true,
  ls: () => true,
  stat: () => true,
  file: () => true,
  df: () => true,
  du: () => true,
  uptime: () => true,
  vm_stat: () => true,
  mdfind: () => true,
  system_profiler: () => true,
  which: () => true,
  printenv: () => true,
  env: (a) => a.length === 0,
  top: (a) => a.includes('-l'),
  log: (a) => ['show', 'stats'].includes(String(a[0] || '')),
  defaults: (a) => ['read', 'read-type', 'domains'].includes(String(a[0] || '')),
  plutil: (a) => ['-p', '-lint'].includes(String(a[0] || '')),
  launchctl: (a) => ['list', 'print'].includes(String(a[0] || '')),
  codesign: (a) => a.every((x) => /^-(d|v+|-verbose.*|-verify|-display|-deep|R.*)$/i.test(String(x)) || !String(x).startsWith('-')),
  spctl: (a) => ['-a', '--assess', '--status'].includes(String(a[0] || '')),
  xattr: (a) => !a.some((x) => /^-(w|d|c)$/i.test(String(x))),
  systemextensionsctl: (a) => String(a[0] || '') === 'list',
  // Text filters — a pipeline is read-only only if its filters are too.
  echo: () => true,
  grep: () => true,
  egrep: () => true,
  tail: () => true,
  head: () => true,
  wc: () => true,
  sort: () => true,
  uniq: () => true,
  cut: () => true,
  tr: () => true,
  column: () => true,
  // sed без -i тоже умеет писать файлы (команды w/W/e) — без вопроса больше не запускается.
};

/** Split shell stages without treating operators inside quotes as real pipelines. */
function splitShellStages(line) {
  const stages = [];
  let current = '';
  let quote = '';
  let escaped = false;
  const text = String(line || '');
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      current += char;
      escaped = true;
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    const pair = text.slice(i, i + 2);
    if (char === '|' || char === ';' || char === '\n' || pair === '&&') {
      if (current.trim()) stages.push(current.trim());
      current = '';
      if (pair === '&&' || pair === '||') i += 1;
      continue;
    }
    current += char;
  }
  if (current.trim()) stages.push(current.trim());
  return stages;
}

/** Base command of every stage of a shell pipeline, lowercased. */
function shellPipelineCommands(line) {
  return splitShellStages(line)
    .map((seg) => seg.trim().replace(/^\(+/, '').trim())
    .filter(Boolean)
    .map((seg) => {
      const first = (seg.match(/^"[^"]*"|^'[^']*'|^\S+/) || [''])[0].replace(/^["']|["']$/g, '');
      return path.basename(first).toLowerCase().replace(/\.exe$/i, '');
    })
    .filter(Boolean);
}

/** argv of one pipeline stage, for the read-only guards. */
function shellStageArgs(segment) {
  const parts = segment.trim().match(/"[^"]*"|'[^']*'|\S+/g) || [];
  return parts.slice(1).map((s) => s.replace(/^["']|["']$/g, ''));
}

/** True when this exact tool call only reads state and needs no consent dialog. */
function isReadOnlyToolCall(name, args = {}) {
  if (toolsExtra.EXTRA_READ_ONLY.has(name)) return true;
  if (name === 'sheet_tabs') return args.action === 'list';
  if (
    name === 'network_diagnostics' ||
    name === 'app_diagnostics' ||
    name === 'process_diagnostics' ||
    name === 'system_diagnostics' ||
    name === 'clipboard_read'
  ) {
    return true;
  }
  if (name === 'write_stdin') return String(args.chars ?? args.input ?? args.text ?? '') === '';
  if (name !== 'run_terminal') return false;
  const shellLine = String(args.shell || '').trim();
  if (shellLine) {
    // Every stage must be a known read-only probe; no substitutions, no writes.
    if (/[`]|\$\(|<\(|>\(/.test(shellLine)) return false;
    // Аудит 18.10.2026: одиночный «&» (запуск в фоне) не считался границей команд — после
    // безобидной первой команды выполнялась любая вторая без вопроса. Любой «&» кроме «&&» и
    // «2>&1» — не «только чтение».
    if (/&/.test(shellLine.replace(/\d?>&\d/g, '').replace(/&&/g, ''))) return false;
    if (/>\s*(?!\/dev\/null)/.test(shellLine.replace(/2>\s*&?1/g, ''))) return false;
    const segments = splitShellStages(shellLine);
    return segments.every((segment) => {
      const base = shellPipelineCommands(segment)[0];
      const guard = READ_ONLY_COMMAND_GUARDS[base];
      return guard ? guard(shellStageArgs(segment)) : false;
    });
  }
  const command = String(args.command || '').trim();
  if (!command || path.isAbsolute(command) || /[\\/]/.test(command)) return false;
  const base = command.toLowerCase().replace(/\.exe$/i, '');
  const guard = READ_ONLY_COMMAND_GUARDS[base];
  if (!guard) return false;
  const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
  if (cmdArgs.some((x) => /[;&|<>`$]/.test(x))) return false;
  return guard(cmdArgs);
}

const BLOCKED_COMMANDS = new Set([
  'cmd',
  'powershell',
  'pwsh',
  'format',
  'diskpart',
  'reg',
  'regedit',
  'shutdown',
  'rmdir',
  'del',
  'erase',
  'msiexec',
  'wscript',
  'cscript',
  'mshta',
  'rundll32',
  'regsvr32',
]);

async function walkFiles(root, rules, maxFiles = 400) {
  const out = [];
  async function walk(dir) {
    if (out.length >= maxFiles) return;
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, e.name);
      if (isIgnored(root, full, rules)) continue;
      if (e.isDirectory()) await walk(full);
      else out.push(full);
    }
  }
  await walk(root);
  return out;
}

async function resolveSiteAccessToken(ctx) {
  const helpers = ctx.helpers || {};
  let tokens = loadTokens(ctx.userDataPath);
  if (!tokens?.access_token && typeof helpers.listWebContents === 'function') {
    try {
      await syncSessionFromBrowser({
        userDataPath: ctx.userDataPath,
        listWebContents: helpers.listWebContents,
      });
      tokens = loadTokens(ctx.userDataPath);
    } catch {
      /* keep */
    }
  }
  try {
    tokens = (await ensureFreshTokens(ctx.userDataPath)) || tokens;
  } catch {
    tokens = loadTokens(ctx.userDataPath);
  }
  if (!tokens?.access_token) {
    throw new Error(
      'Нет авторизации schai.ru. Войдите в аккаунт Schai в этом браузере, затем повторите.'
    );
  }
  return tokens.access_token;
}

async function executeTool(name, args, ctx) {
  assertToolAllowed(ctx.toolProfile, name);
  const workspace = ctx.workspace || DESKTOP;
  const helpers = ctx.helpers || {};
  if (String(name || '').startsWith('browser_')) {
    try {
      const wc = helpers.getActiveWebContents?.();
      if (wc && !['browser_tabs', 'browser_info', 'browser_switch', 'browser_navigate'].includes(name)) {
        await setAgentVisionLive(wc, true);
      }
    } catch (_) {
      /* overlay is best-effort */
    }
  }

  switch (name) {
    case 'list_folder': {
      const dir = assertReadablePath(expandUserPath(args.path || 'workspace', workspace), workspace);
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const items = entries.slice(0, 100).map((e) => ({
        name: e.name,
        type: e.isDirectory() ? 'folder' : 'file',
      }));
      return { path: dir, count: entries.length, items };
    }
    case 'read_file': {
      const filePath = assertReadablePath(expandUserPath(args.path, workspace), workspace);
      const extension = path.extname(filePath).toLowerCase();
      const paginatedText = (args.offset != null || args.limit != null) && ['.txt', '.md'].includes(extension);
      if (!ctx.clipboardSource && !paginatedText && docReader.isDocumentPath(filePath)) {
        const doc = await docReader.readDocumentFile(filePath, { maxRows: args.maxRows });
        return {
          path: filePath,
          kind: doc.kind,
          content: doc.preview || doc.text || '',
          rows: doc.rows || undefined,
        };
      }
      const stat = await fs.stat(filePath);
      const maxKiB = paginatedText ? 8 * 1024 : 512;
      if (stat.size > maxKiB * 1024) throw new Error(`Файл слишком большой (лимит ${maxKiB} КБ).`);
      const raw = await fs.readFile(filePath);
      if (docReader.looksBinary(raw)) {
        if (ctx.clipboardSource) throw new Error('Копирование доступно только для текстового файла.');
        // Незнакомый двоичный формат — пробуем вытащить текст через Quick Look macOS.
        const rich = await docReader.readRichText(filePath).catch(() => '');
        if (rich.trim()) return { path: filePath, kind: path.extname(filePath).slice(1) || 'binary', content: rich.slice(0, 60000) };
        throw new Error('Бинарный файл — текст не извлекается. Для фото используй вложение/vision, на сервере — upload_file + sftp.');
      }
      const content = raw.toString('utf8');
      if (ctx.clipboardSource) {
        if (!Buffer.from(content).equals(raw)) throw new Error('Текст файла не в UTF-8.');
        return { path: filePath, content, truncated: false };
      }
      const allLines = content.split(/\r?\n/);
      const offset = Math.max(1, Number(args.offset) || 1);
      const limit = Math.min(Math.max(Number(args.limit) || 2000, 1), 4000);
      const slice = allLines.slice(offset - 1, offset - 1 + limit);
      let body = slice.join('\n');
      const MAX_CHARS = 60000;
      let charTruncated = false;
      if (body.length > MAX_CHARS) {
        body = body.slice(0, MAX_CHARS);
        charTruncated = true;
      }
      return {
        path: filePath,
        content: body,
        totalLines: allLines.length,
        offset,
        returnedLines: slice.length,
        truncated: charTruncated || offset - 1 + slice.length < allLines.length,
      };
    }
    case 'read_document': {
      const targetPath = String(args.path || '');
      if (args.hostId) {
        const host = getHost(ctx.userDataPath, args.hostId);
        if (!host) throw new Error('SSH хост не найден');
        const remote = await sftpReadBuffer(withSshTrust(host, ctx), targetPath, { signal: ctx.signal });
        const remoteExt = path.extname(targetPath).toLowerCase();
        let doc;
        if (remoteExt === '.pdf' || remoteExt === '.doc' || docReader.RICH_DOC.has(remoteExt)) {
          // PDF через pdfjs, презентации и Pages — через инструменты macOS: нужен файл на диске.
          const tmpDir = await fs.mkdtemp(path.join(require('os').tmpdir(), 'schai-remote-doc-'));
          const tmpFile = path.join(tmpDir, path.posix.basename(targetPath) || `file${remoteExt}`);
          try {
            await fs.writeFile(tmpFile, remote.buffer);
            doc = await docReader.readDocumentFile(tmpFile, { sheet: args.sheet, maxRows: args.maxRows });
          } finally {
            await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          }
        } else {
          doc = docReader.readDocumentFromBuffer(remote.buffer, targetPath, {
            sheet: args.sheet,
            maxRows: args.maxRows,
          });
        }
        return {
          path: targetPath,
          root: 'ssh',
          hostId: host.id,
          kind: doc.kind,
          content: doc.preview || doc.text || '',
          rows: doc.rows || undefined,
          size: remote.size,
        };
      }
      const filePath = assertReadablePath(expandUserPath(targetPath, workspace), workspace);
      const doc = await docReader.readDocumentFile(filePath, {
        sheet: args.sheet,
        maxRows: args.maxRows,
      });
      return {
        path: filePath,
        kind: doc.kind,
        content: doc.preview || doc.text || '',
        rows: doc.rows || undefined,
        size: doc.size,
      };
    }
    case 'write_document': {
      const targetPath = String(args.path || '');
      const body = normalizeEscapedContent(String(args.content ?? ''));
      if (args.hostId) {
        const host = getHost(ctx.userDataPath, args.hostId);
        if (!host) throw new Error('SSH хост не найден');
        return sftpWrite(withSshTrust(host, ctx), targetPath, body, { signal: ctx.signal });
      }
      const filePath = assertAllowedPath(expandUserPath(targetPath, workspace), workspace);
      // Текст в .docx/.xlsx/.pdf превращает документ в битый файл — для них есть office_edit.
      if (/\.(docx|docm|xlsx|xlsm|xls|doc|pdf|pptx)$/i.test(filePath)) {
        throw new Error('write_document пишет только текстовые форматы. Для Word/Excel/PDF используй office_inspect → office_edit (правка с сохранением оформления или action:"create").');
      }
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, body, 'utf8');
      return { path: filePath, ok: true, kind: path.extname(filePath).slice(1) || 'text' };
    }
    case 'sheet_overview':
    case 'sheet_find':
    case 'sheet_read':
    case 'sheet_query':
    case 'sheet_write':
    case 'sheet_tabs':
    case 'sheet_format':
    case 'sheet_structure':
    case 'sheet_undo': {
      const r = await require('./sheet-tools').run(name, args || {}, { ...ctx, helpers }, {
        expand: (p) => assertAllowedPath(expandUserPath(p, workspace), workspace),
      });
      // Изменённый локальный файл — карточкой в чате, как у office_edit.
      const changed = r.source === 'local' && require('./sheet-tools').WRITE_TOOLS.has(name) &&
        !isReadOnlyToolCall(name, args);
      return changed ? { ...r, path: r.file?.path, changed: true } : r;
    }
    case 'doc_overview':
    case 'doc_find':
    case 'doc_read':
    case 'doc_edit':
    case 'doc_export':
    case 'doc_undo':
      return require('./docx-tools').run(name, args || {}, ctx, {
        expand: (p) => (name === 'doc_overview' || name === 'doc_find' || name === 'doc_read' ? assertReadablePath(expandUserPath(p, workspace), workspace) : assertAllowedPath(expandUserPath(p, workspace), workspace)),
      });
    case 'office_inspect': {
      const filePath = assertReadablePath(expandUserPath(args.path, workspace), workspace);
      const office = require('./office-docs');
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.pdf') return { path: filePath, ...(await require('./pdf-docs').pdfInspect(filePath)) };
      const kind = office.kindOf(filePath);
      if (!kind) throw new Error('office_inspect: нужен .docx, .xlsx или .pdf (старые .doc/.xls сначала откройте и сохраните в новом формате)');
      const pkg = office.Pkg.load(filePath);
      return { path: filePath, ...(kind === 'docx' ? office.docxInspect(pkg, { from: args.from }) : office.xlsxInspect(pkg, { sheet: args.sheet, fromRow: args.fromRow, rows: args.rows })) };
    }
    case 'office_edit': {
      const office = require('./office-docs');
      const filePath = assertAllowedPath(expandUserPath(args.path, workspace), workspace);
      const saveAs = args.saveAs ? assertAllowedPath(expandUserPath(args.saveAs, workspace), workspace) : '';
      const ext = path.extname(filePath).toLowerCase();
      const action = String(args.action || (fsSync.existsSync(filePath) ? 'edit' : 'create')).toLowerCase();
      const ops = Array.isArray(args.ops) ? args.ops : typeof args.ops === 'string' ? JSON.parse(args.ops) : [];
      const backupDir = ctx.userDataPath ? path.join(ctx.userDataPath, 'doc-backups') : path.join(require('os').tmpdir(), 'schai-doc-backups');
      if (ext === '.pdf') {
        const pdf = require('./pdf-docs');
        if (action === 'create') {
          const target = saveAs || filePath;
          const out = fsSync.existsSync(target) ? target.replace(/\.pdf$/i, ` (${Date.now() % 100000}).pdf`) : target;
          await fs.mkdir(path.dirname(out), { recursive: true });
          const r = await pdf.pdfCreate(String(args.content ?? ''), out);
          return { path: out, ok: true, kind: 'pdf', created: true, pages: Number(r.pages), changes: ['создан PDF'] };
        }
        if (!fsSync.existsSync(filePath)) throw new Error(`Нет файла ${filePath}`);
        if (!ops.length) throw new Error('office_edit: нужны ops');
        const tmp = path.join(require('os').tmpdir(), `schai-pdf-out-${Date.now()}.pdf`);
        const r = await pdf.pdfEdit(filePath, tmp, ops.map((o) => (o?.from ? { ...o, from: assertReadablePath(expandUserPath(o.from, workspace), workspace) } : o)));
        const saved = office.saveFile(tmp, { target: saveAs || filePath, original: filePath, backupDir });
        return { path: saved.path, ok: true, kind: 'pdf', pages: Number(r.pages), changes: r.done, backup: saved.backup || undefined, note: saved.fallback || undefined };
      }
      const kind = office.kindOf(filePath);
      if (!kind) throw new Error('office_edit: поддерживаются .docx, .xlsx и .pdf (для .doc/.xls — создайте новый .docx/.xlsx через action:"create")');
      if (action === 'create') {
        const pkg = kind === 'docx' ? office.docxCreate(String(args.content ?? '')) : office.xlsxCreate(args.sheets || [{ name: 'Лист1', rows: [] }]);
        const saved = office.saveDoc(pkg, kind, { target: saveAs || filePath, overwrite: false });
        return { path: saved.path, ok: true, kind, created: true, changes: [kind === 'docx' ? 'создан документ Word' : 'создана книга Excel'], note: saved.fallback || undefined };
      }
      if (!fsSync.existsSync(filePath)) throw new Error(`Нет файла ${filePath} — для нового файла action:"create"`);
      if (!ops.length) throw new Error('office_edit: нужны ops (см. office_inspect)');
      if (kind === 'docx') {
        // Правка Word — тем же движком, что doc_edit (оформление вместо звёздочек, проверка XML, откат).
        const r = await require('./docx-tools').run('doc_edit', { file: filePath, ops, saveAs: args.saveAs }, ctx, { expand: (p) => assertAllowedPath(expandUserPath(p, workspace), workspace) });
        return { path: r.path, ok: true, kind, changes: String(r.text || '').split('\n').filter((l) => l.startsWith('✅')).map((l) => l.replace(/^✅\s*/, '')), note: undefined };
      }
      const pkg = office.Pkg.load(filePath);
      const changes = kind === 'docx' ? office.docxEdit(pkg, ops) : office.xlsxEdit(pkg, ops);
      const saved = office.saveDoc(pkg, kind, { target: saveAs || filePath, original: filePath, backupDir });
      return { path: saved.path, ok: true, kind, changes, backup: saved.backup || undefined, note: saved.fallback || undefined };
    }
    case 'upload_file': {
      const host = getHost(ctx.userDataPath, args.hostId);
      if (!host) throw new Error('SSH хост не найден');
      const localPath = assertReadablePath(expandUserPath(args.localPath, workspace), workspace);
      const buf = await readUploadFile(localPath, ctx.signal);
      return sftpUpload(withSshTrust(host, ctx), String(args.remotePath || ''), buf, { signal: ctx.signal });
    }
    case 'write_file': {
      const filePath = assertAllowedPath(expandUserPath(args.path, workspace), workspace);
      const next = normalizeEscapedContent(String(args.content ?? ''));
      let prev = '';
      try {
        prev = await fs.readFile(filePath, 'utf8');
      } catch {
        prev = '';
      }
      if (prev && wouldCorruptExistingHtml(prev, next)) {
        throw new Error('Отклонён обрезанный HTML — не затираю готовый файл');
      }
      require('./settings-guard').assertKnownSettings(filePath, prev, next);
      const settingsWarnings = await require('./settings-guard').checkSettingsSanity(filePath, prev, next);
      await toolsExtra.assertConfigAccepted(filePath, next);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, next, 'utf8');
      return { path: filePath, ok: true, ...(settingsWarnings.length ? { warning: settingsWarnings.join('\n') } : {}) };
    }
    case 'move_path': {
      const source = assertAllowedPath(expandUserPath(args.source, workspace), workspace);
      const destination = assertAllowedPath(
        expandUserPath(args.destination, workspace),
        workspace
      );
      if (source === destination) throw new Error('Исходный и новый путь совпадают');
      try {
        await fs.access(destination);
        throw new Error(`Путь назначения уже существует: ${destination}`);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.rename(source, destination);
      return { source, destination, moved: true };
    }
    case 'copy_path': {
      const source = assertAllowedPath(expandUserPath(args.source, workspace), workspace);
      const destination = assertAllowedPath(
        expandUserPath(args.destination, workspace),
        workspace
      );
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.cp(source, destination, { recursive: true, force: false, errorOnExist: true });
      return { source, destination, copied: true };
    }
    case 'delete_path': {
      const target = assertAllowedPath(expandUserPath(args.path, workspace), workspace);
      if (allowedRoots(workspace).some((root) => path.resolve(root) === target)) {
        throw new Error('Нельзя удалить корневую разрешённую папку');
      }
      const stat = await fs.stat(target);
      if (stat.isDirectory() && !args.recursive) {
        const entries = await fs.readdir(target);
        if (entries.length) throw new Error('Папка не пустая; требуется recursive=true');
      }
      await fs.rm(target, { recursive: Boolean(args.recursive), force: false });
      return { path: target, deleted: true, type: stat.isDirectory() ? 'folder' : 'file' };
    }
    case 'codebase_search': {
      await codeIndex.ensureIndex(workspace);
      return await codeIndex.searchIndex(workspace, String(args.query || ''), {
        limit: Number(args.limit) || 20,
      });
    }
    case 'apply_composer': {
      let edits = Array.isArray(args.files) ? args.files : null;
      if (!edits?.length && args.text) edits = composer.parseComposerPlan(args.text).files;
      if (!edits?.length) throw new Error('Нет файлов для apply_composer');
      return composer.applyEdits(ctx.userDataPath, edits, workspace, {
        label: args.label || 'agent-composer',
      });
    }
    case 'git_status':
      return gitService.status(workspace);
    case 'git_diff':
      return gitService.diff(workspace, { file: args.file, staged: !!args.staged });
    case 'git_commit':
      return gitService.commit(workspace, args.message);
    case 'git_pr':
      if (!hasPrBranches(args)) return { ok: false, error: 'Укажите исходную и целевую ветки для Pull Request.' };
      return gitService.createPr(workspace, {
        title: args.title,
        body: args.body,
        head: args.head,
        base: args.base,
      });
    case 'checkpoint_restore':
      return checkpoints.restoreCheckpoint(ctx.userDataPath, args.id);
    case 'rules_read':
      return rulesStore.load(workspace);
    case 'mcp_list_tools':
      return mcpRegistry.probeServer(ctx.userDataPath, args.serverId,ctx.signal);
    case 'mcp_call':
      return mcpRegistry.callServerTool(
        ctx.userDataPath,
        args.serverId,
        args.tool,
        args.args || {},ctx.signal
      );
    case 'search_files': {
      const root = assertReadablePath(expandUserPath(args.path || 'workspace', workspace), workspace);
      const rules = loadIgnoreRules(workspace);
      const files = await walkFiles(root, rules);
      const q = String(args.query || '').toLowerCase();
      const hits = [];
      for (const f of files) {
        const base = path.basename(f).toLowerCase();
        if (base.includes(q)) {
          hits.push({ path: f, match: 'name' });
        } else if (args.content) {
          try {
            const stat = await fs.stat(f);
            if (stat.size > 256 * 1024) continue;
            const text = await fs.readFile(f, 'utf8');
            if (text.toLowerCase().includes(q)) hits.push({ path: f, match: 'content' });
          } catch {
            /* skip */
          }
        }
        if (hits.length >= 40) break;
      }
      return { root, query: args.query, hits };
    }
    case 'run_terminal': {
      if (args.stop_pid) {
        const pid = Number(args.stop_pid);
        const known = backgroundProcesses.get(pid);
        if (!known) throw new Error(`Процесс ${pid} не запускался этим агентом`);
        try {
          if (process.platform==='win32') {
            await execFileAsync(path.join(process.env.SystemRoot,'System32/taskkill.exe'),['/pid',String(pid),'/t','/f'],{windowsHide:true});
          } else process.kill(-pid, 'SIGTERM');
        } catch (_) {
          try {
            process.kill(pid, 'SIGTERM');
          } catch (err) {
            throw new Error(`Не удалось остановить ${pid}: ${err.message}`);
          }
        }
        backgroundProcesses.delete(pid);
        return { ok: true, stopped: pid, command: known.command, logPath: known.logPath };
      }
      // Diagnostics are pipelines by nature («log show … | tail -80»). Without a shell
      // path the model kept inventing a "shell" tool that silently did nothing useful.
      let shellLine = String(args.shell || '').trim();
      if (!shellLine && args.background && args.command) {
        if (process.platform==='win32') {
          shellLine = '& ' + [args.command,...(Array.isArray(args.args)?args.args:[])].map(x=>"'"+String(x).replace(/'/g,"''")+"'").join(' ');
        } else shellLine = [String(args.command), ...(Array.isArray(args.args) ? args.args.map(String) : [])]
          .map((t) => (/[\s"'$]/.test(t) ? `'${t.replace(/'/g, "'\\''")}'` : t))
          .join(' ');
      }
      if (shellLine) {
        for (const base of shellPipelineCommands(shellLine)) {
          if (BLOCKED_COMMANDS.has(base)) throw new Error(`Команда запрещена: ${base}`);
        }
        // Подстановка $(…) и `…` разрешена (16.10.2026: запрет ломал обычную диагностику), но команды
        // внутри неё проверяем тем же списком запрещённых, что и снаружи.
        for (const inner of shellLine.match(/\$\(([^()]*)\)|`([^`]*)`/g) || []) {
          const body = inner.replace(/^\$\(|\)$|^`|`$/g, '');
          for (const base of shellPipelineCommands(body)) {
            if (BLOCKED_COMMANDS.has(base)) throw new Error(`Команда запрещена: ${base}`);
          }
        }
        const shellCwd = resolveTerminalCwd(args.cwd, workspace);
        // Redirects are fine when every target lives inside the allowed roots (workspace, home folders).
        // Текст в кавычках не проверяем: это аргументы (например, команда для ssh, которая пишет уже на
        // сервере), а не перенаправление этого Mac. «2>/dev/null)» — путь без хвостовых скобок.
        const unquoted = shellLine
          .replace(/'[^']*'/g, "''")
          .replace(/"(?:\\.|[^"\\])*"/g, '""')
          .replace(/2>\s*&\s*1/g, '');
        // Системные папки — запрет везде, в том числе внутри кавычек (sh -c '… > /etc/…').
        const sysRe = /(\d?>>?|&>)\s*["']?(\/(?:etc|usr|bin|sbin|System|Library|private\/etc)(?:\/[^\s"';|&)]*)?)/g;
        let sm;
        while ((sm = sysRe.exec(shellLine))) throw new Error(`Запись в ${sm[2]} запрещена`);
        const redirectRe = /(?<![<>&\d])(\d?>>?|&>)\s*([^\s;|&]+)/g;
        let rm;
        while ((rm = redirectRe.exec(unquoted))) {
          const target = rm[2].replace(/^["']|["']$/g, '').replace(/[)}\]]+$/, '');
          if (target === '/dev/null' || target === '/dev/stdout' || target === '/dev/stderr') continue;
          if (/^\/dev\//.test(target) || /^(\/etc|\/usr|\/bin|\/sbin|\/System|\/Library)(\/|$)/.test(target)) {
            throw new Error(`Запись в ${target} запрещена`);
          }
          const resolvedTarget = path.isAbsolute(target)
            ? path.resolve(target)
            : path.resolve(shellCwd, target.replace(/^~(?=\/|$)/, HOME));
          try {
            assertAllowedPath(resolvedTarget, workspace);
          } catch (_) {
            throw new Error(
              `Перенаправление в ${target} вне workspace запрещено — пиши файлы в workspace или через write_file`
            );
          }
        }
        if (args.background) {
          return startBackgroundProcess(shellLine, shellCwd, workspace, args);
        }
        const shellTimeout = Math.min(Math.max(Number(args.timeout_ms) || 30000, 1000), 300000);
        const run = process.platform === 'win32' ? require('./pty').shell(shellLine) : sandboxed('/bin/sh', ['-c', shellLine], args);
        try {
          const { stdout, stderr } = await execFileAsync(run.file, run.args, {
            windowsHide:true, timeout: shellTimeout,
            maxBuffer: 4 * 1024 * 1024,
            cwd: shellCwd,
            shell: false,
          });
          return {
            command: shellLine,
            shell: true,
            cwd: shellCwd,
            ...(run.sandbox ? { sandbox: 'workspace-write' } : {}),
            stdout: String(stdout || '').slice(0, 12000),
            stderr: String(stderr || '').slice(0, 3000),
          };
        } catch (err) {
          // A non-zero exit is normal for probes (grep found nothing) — return the output.
          const out = String(err?.stdout || '').slice(0, 12000);
          const errOut = String(err?.stderr || '').slice(0, 3000);
          if (out || errOut) {
            return withDenialNote(args, err?.code ?? null, {
              command: shellLine,
              shell: true,
              cwd: shellCwd,
              exitCode: err?.code ?? null,
              stdout: out,
              stderr: errOut,
            });
          }
          throw sandboxError(run, err);
        }
      }
      const command = String(args.command || '').trim();
      const resolvedCmd = path.isAbsolute(command)
        ? path.resolve(command)
        : path.resolve(workspace, command);
      const base = path.basename(resolvedCmd).toLowerCase().replace(/\.exe$/i, '');
      if (!command || BLOCKED_COMMANDS.has(base)) {
        throw new Error(`Команда запрещена: ${command || '(пусто)'}`);
      }
      // Allow only bare tool names or binaries inside the workspace.
      if (path.isAbsolute(command) || /[\\/]/.test(command)) {
        assertAllowedPath(resolvedCmd, workspace);
      }
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      const joined = `${base} ${cmdArgs.join(' ')}`.toLowerCase();
      // Для ssh/scp операторы в аргументах — это текст команды для СЕРВЕРА (запуск без оболочки, на Mac они
      // ничего не делают), агенту это нужно для диагностики на сервере одной командой (16.10.2026).
      const remoteRunner = base === 'ssh' || base === 'scp';
      if (
        /\b(powershell|pwsh|cmd|mshta|wscript|cscript|rundll32|regsvr32)\b/.test(joined) ||
        (!remoteRunner && /[;&|<>`]/.test(cmdArgs.join(' ')))
      ) {
        throw new Error('Команда содержит запрещённые оболочки или операторы');
      }
      const cwd = resolveTerminalCwd(args.cwd, workspace);
      const cmdTimeout = Math.min(Math.max(Number(args.timeout_ms) || 30000, 1000), 300000);
      const run = sandboxed(path.isAbsolute(command) || /[\\/]/.test(command) ? resolvedCmd : command, cmdArgs, args);
      try {
        const { stdout, stderr } = await execFileAsync(
          run.file,
          run.args,
          {
            timeout: cmdTimeout,
            windowsHide: true,
            maxBuffer: 4 * 1024 * 1024,
            cwd,
            shell: false,
          }
        );
        return {
          command,
          args: cmdArgs,
          cwd,
          ...(run.sandbox ? { sandbox: 'workspace-write' } : {}),
          stdout: String(stdout || '').slice(0, 12000),
          stderr: String(stderr || '').slice(0, 3000),
        };
      } catch (err) {
        const out = String(err?.stdout || '').slice(0, 12000);
        const errOut = String(err?.stderr || '').slice(0, 3000);
        if (out || errOut || err?.code != null) {
          return withDenialNote(args, typeof err?.code === 'number' ? err.code : null, {
            command,
            args: cmdArgs,
            cwd,
            exitCode: typeof err?.code === 'number' ? err.code : null,
            error: typeof err?.code === 'string' ? err.code : undefined,
            stdout: out,
            // В тексте ошибки execFile — вся командная строка, у песочницы это целый профиль.
            stderr: errOut || (run.sandbox ? sandboxError(run, err).message : String(err?.message || '')),
          });
        }
        throw sandboxError(run, err);
      }
    }
    case 'exec_command': {
      const cmd = String(args.cmd ?? args.command ?? args.shell ?? '').trim();
      if (!cmd) throw new Error('Пустая команда');
      for (const base of shellPipelineCommands(cmd)) {
        if (BLOCKED_COMMANDS.has(base)) throw new Error(`Команда запрещена: ${base}`);
      }
      const execSessions = require('./exec-sessions');
      const cwd = resolveTerminalCwd(args.workdir ?? args.cwd, workspace);
      const res = await execSessions.exec(
        {
          command: cmd,
          cwd,
          // PTY по умолчанию: инструмент для программ, которые задают вопросы, а многие без терминала молчат.
          tty: args.tty !== false && args.tty !== 'false',
          sandboxed: !!(args.__sandbox && sandbox.available()),
          wrap: (file, fileArgs) => sandboxed(file, fileArgs, args),
        },
        args.yield_time_ms
      );
      return res.running === false ? withDenialNote(args, res.exit_code, { ...res, stderr: res.output }) : res;
    }
    case 'write_stdin': {
      const execSessions = require('./exec-sessions');
      const res = await execSessions.write(args.session_id, args.chars ?? args.input ?? args.text ?? '', args.yield_time_ms);
      return res;
    }
    case 'network_diagnostics': {
      const probeUrl = String(args.probeUrl || 'https://api.ipify.org').trim();
      if (!/^https?:\/\//i.test(probeUrl)) {
        throw new Error('probeUrl должен быть http(s) ссылкой');
      }
      const cwd = safeCwd(workspace);
      let probeExitCode = null;
      const read = async (cmd, cmdArgs, limit = 2500) => {
        try {
          const { stdout, stderr } = await execFileAsync(cmd, cmdArgs, {
            timeout: 12000,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
            shell: false,
            cwd,
          });
          return String(stdout || '').trim().slice(0, limit) || String(stderr || '').trim().slice(0, limit);
        } catch (err) {
          if (cmd === 'curl' && Number.isInteger(err.code)) probeExitCode = err.code;
          const partial = String(err?.stdout || '').trim();
          if (partial && cmd !== 'curl') return partial.slice(0, limit);
          const why = String(err?.stderr || err?.message || err).trim().split('\n')[0];
          return `(не удалось: ${why.slice(0, 200)})`;
        }
      };

      const pingTarget = '1.1.1.1';
      const steps =
        process.platform === 'darwin'
          ? [
              ['interfaces', 'ifconfig', ['-a'], 4000],
              ['routes', 'netstat', ['-rn'], 3000],
              ['defaultRoute', 'route', ['-n', 'get', 'default'], 800],
              ['systemProxy', 'scutil', ['--proxy'], 1200],
              ['dns', 'scutil', ['--dns'], 2500],
              ['vpnConnections', 'scutil', ['--nc', 'list'], 1600],
              ['networkServices', 'networksetup', ['-listallnetworkservices'], 800],
              ['ipForwarding', 'sysctl', ['-n', 'net.inet.ip.forwarding'], 40],
              ['natRules', 'pfctl', ['-s', 'nat'], 1500],
              ['listeningPorts', 'lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], 3000],
              ['ping', 'ping', ['-c', '3', '-t', '5', pingTarget], 1000],
            ]
          : process.platform === 'win32'
            ? [
                ['interfaces', 'ipconfig', ['/all'], 4000],
                ['routes', 'route', ['print'], 3000],
                ['systemProxy', 'netsh', ['winhttp', 'show', 'proxy'], 800],
                ['listeningPorts', 'netstat', ['-ano'], 3000],
                ['ping', 'ping', ['-n', '3', pingTarget], 1000],
              ]
            : [
                ['interfaces', 'ip', ['addr'], 4000],
                ['routes', 'ip', ['route'], 2000],
                ['listeningPorts', 'ss', ['-tlnp'], 3000],
                ['ping', 'ping', ['-c', '3', pingTarget], 1000],
              ];

      const raw = {};
      for (const [key, cmd, cmdArgs, limit] of steps) {
        // eslint-disable-next-line no-await-in-loop
        raw[key] = await read(cmd, cmdArgs, limit);
      }
      const probe = await read('curl', ['-sS', '-m', '6', probeUrl], 200);
      const externalIp = isIP(probe) ? probe : null;
      const probeError = externalIp ? null : probe.startsWith('(не удалось:') ? probe : 'Сервис не вернул IP-адрес';
      const replies = pingReplies(raw.ping, pingTarget);
      const ipCheck = replies == null ? 'Число ответов неизвестно' :
        replies > 0 ? `Есть связь по IP с ${pingTarget}, ответов: ${replies}` : `Нет ответов от ${pingTarget}`;
      const urlCheck = probeExitCode === 6
        ? 'Не удалось разрешить имя узла проверки. Причина недоступности остальных сайтов не установлена.'
        : externalIp ? 'Сервис вернул внешний IP' : 'Получить внешний IP не удалось';

      // Node's own view — survives a missing ifconfig and names VPN tunnels plainly.
      const nics = os.networkInterfaces();
      const activeAddresses = Object.entries(nics)
        .flatMap(([name, list]) =>
          (list || [])
            .filter((a) => !a.internal && a.family === 'IPv4')
            .map((a) => `${name}: ${a.address}`)
        )
        .join('\n');
      const vpnInterfaces = Object.keys(nics)
        .filter((name) => /^(?:utun|tun|tap|ppp|ipsec|wg)/i.test(name))
        .join(', ');
      // Important facts first: the model payload is size-capped, while interfaces/routes
      // can be huge. Previously DNS/proxy/external IP were truncated before the model saw them.
      return {
        os: osLabel(),
        ipCheck,
        urlCheck,
        ping: { target: pingTarget, replies, result: raw.ping },
        probeUrl,
        externalIp,
        probeError,
        activeAddresses,
        vpnInterfaces,
        forwardingEnabled: /^[01]$/.test(raw.ipForwarding) ? raw.ipForwarding === '1' : null,
        systemProxyEnabled: process.platform === 'win32' ? null : systemProxyState(raw.systemProxy),
        defaultRoute: raw.defaultRoute,
        systemProxy: raw.systemProxy,
        dns: raw.dns,
        vpnConnections: raw.vpnConnections,
        routes: raw.routes,
        networkServices: raw.networkServices,
        natRules: raw.natRules,
        listeningPorts: raw.listeningPorts,
        interfaces: raw.interfaces,
        ipForwarding: raw.ipForwarding,
      };
    }
    case 'app_diagnostics': {
      if (process.platform==='win32') return require('./resources').report(args.app,ctx.signal,'app');
      const query = String(args.app || '').trim();
      if (!query) throw new Error('Укажите название приложения');
      const cwd = safeCwd(workspace);
      const read = async (cmd, cmdArgs, limit = 2000, timeout = 12000) => {
        try {
          const { stdout, stderr } = await execFileAsync(cmd, cmdArgs, {
            timeout,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
            shell: false,
            cwd,
          });
          const out = String(stdout || '').trim() || String(stderr || '').trim();
          return out.slice(0, limit);
        } catch (err) {
          const partial = String(err?.stdout || '').trim() || String(err?.stderr || '').trim();
          if (partial) return partial.slice(0, limit);
          return `(не удалось: ${String(err?.message || err).split('\n')[0].slice(0, 160)})`;
        }
      };

      const { matches, sample, total } = listInstalledApps(query);
      const report = { os: osLabel(), query, installedAppsScanned: total };
      if (!matches.length) {
        report.found = false;
        report.similarApps = sample;
        report.hint =
          `Приложение «${query}» не найдено среди установленных (.app). ` +
          'Проверь список похожих названий и переспроси пользователя, какое из них он имел в виду, ' +
          'либо это не .app (сервис, расширение, CLI) — тогда ищи через run_terminal.';
        return report;
      }

      const bundle = matches[0];
      report.found = true;
      report.appPath = bundle;
      report.otherMatches = matches.slice(1, 5);
      report.appName = path.basename(bundle, '.app');

      if (process.platform !== 'darwin') {
        report.note = 'Полная диагностика бандлов доступна только на macOS.';
        return report;
      }

      const plist = await read('/usr/bin/plutil', ['-p', `${bundle}/Contents/Info.plist`], 4000);
      report.bundleId = (plist.match(/"CFBundleIdentifier"\s*=>\s*"([^"]+)"/) || [])[1] || '';
      report.version =
        (plist.match(/"CFBundleShortVersionString"\s*=>\s*"([^"]+)"/) || [])[1] || '';
      const exe = (plist.match(/"CFBundleExecutable"\s*=>\s*"([^"]+)"/) || [])[1] || '';
      report.executable = exe;

      Object.assign(report, await readMacAppProcess(exe));

      // Gatekeeper / signature — the usual reason a freshly downloaded app «не работает».
      report.quarantine = await read('/usr/bin/xattr', ['-p', 'com.apple.quarantine', bundle], 300);
      report.quarantined = !/No such xattr|не удалось/i.test(report.quarantine);
      report.signature = await read('/usr/bin/codesign', ['-dv', '--verbose=2', bundle], 1200);
      report.gatekeeper = await read('/usr/sbin/spctl', ['-a', '-vv', bundle], 600);

      report.crashReports = readRecentCrashReports(report.appName, exe);
      report.launchAgents = await read('/bin/launchctl', ['list'], 20000).then((out) => {
        const needle = (report.bundleId || report.appName).toLowerCase();
        const lines = String(out)
          .split('\n')
          .filter((l) => l.toLowerCase().includes(needle));
        return lines.join('\n').slice(0, 1200) || '(нет своих агентов launchctl)';
      });

      if (report.bundleId || exe) {
        report.recentLog = await read(
          '/usr/bin/log',
          [
            'show',
            '--last',
            '30m',
            '--style',
            'compact',
            '--predicate',
            `process == "${exe}" OR subsystem CONTAINS "${report.bundleId || exe}"`,
          ],
          3000,
          25000
        );
      }
      report.diskFree = await read('/bin/df', ['-h', '/'], 400);
      return report;
    }
    case 'process_diagnostics': {
      if (process.platform==='win32') return require('./resources').report(args.query,ctx.signal,'process');
      const query = String(args.query || '').trim();
      if (!query || !/^[a-z0-9а-яё._+\-\s]{2,80}$/i.test(query)) {
        throw new Error('Укажите безопасное имя процесса или службы');
      }
      const read = async (cmd, cmdArgs, limit = 5000) => {
        try {
          const out = await execFileAsync(cmd, cmdArgs, {
            timeout: 12000,
            maxBuffer: 1024 * 1024,
            shell: false,
            cwd: safeCwd(workspace),
          });
          return String(out.stdout || '').trim().slice(0, limit);
        } catch (error) {
          return String(error?.stdout || '').trim().slice(0, limit);
        }
      };
      const processes = await read('/usr/bin/pgrep', ['-afil', query], 3000);
      const launchctlAll = await read('/bin/launchctl', ['list'], 20000);
      const launchctl = launchctlAll
        .split('\n')
        .filter((line) => line.toLowerCase().includes(query.toLowerCase()))
        .slice(0, 30)
        .join('\n');
      const brewPath = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find((p) =>
        fsSync.existsSync(p)
      );
      const brewServices = brewPath ? await read(brewPath, ['services', 'list'], 6000) : '';
      const brewMatches = brewServices
        .split('\n')
        .filter(
          (line, index) => index === 0 || line.toLowerCase().includes(query.toLowerCase())
        )
        .join('\n');
      const executable = await read('/usr/bin/which', [query.split(/\s+/)[0]], 500);
      return {
        query,
        running: Boolean(processes),
        processes: processes || '(процесс не найден)',
        launchctl: launchctl || '(служба launchctl не найдена)',
        brewServices: brewMatches || '(Homebrew service не найден)',
        executable: executable || '(исполняемый файл не найден в PATH)',
      };
    }
    case 'mac_apps':
    case 'mac_snapshot':
    case 'mac_action':
      return require('./macos-ui').runMacUi(name, args, ctx);
    case 'win_apps':
    case 'win_snapshot':
    case 'win_action':
      return require('./windows-ui').runWindowsUi(name, args, ctx);
    case 'app_control': {
      if (process.platform === 'win32') return require('./windows-ui').runWindowsUi(name, args, ctx);
      const query = String(args.app || '').trim();
      if (!query) throw new Error('Укажите название приложения');
      const { matches, sample } = listInstalledApps(query);
      if (!matches.length) {
        return {
          found: false,
          query,
          similarApps: sample,
          error: `Приложение «${query}» не найдено`,
        };
      }
      const bundle = matches[0];
      if (process.platform !== 'darwin') {
        throw new Error('app_control сейчас поддерживается только на macOS');
      }
      const action = String(args.action || 'start');
      const appName = path.basename(bundle, '.app');
      let bundleId = '';
      try {
        const out = await execFileAsync(
          '/usr/bin/plutil',
          ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', `${bundle}/Contents/Info.plist`],
          { timeout: 5000, maxBuffer: 64 * 1024, shell: false }
        );
        bundleId = String(out.stdout || '').trim();
      } catch (_) {
        /* fall back to application name */
      }
      if (action === 'quit' || action === 'restart') {
        const target = bundleId ? `id "${bundleId}"` : `"${appName.replace(/"/g, '\\"')}"`;
        try {
          await execFileAsync('/usr/bin/osascript', ['-e', `tell application ${target} to quit`], {
            timeout: 10000,
            maxBuffer: 128 * 1024,
            shell: false,
          });
        } catch (_) {
          /* Already closed or app has no AppleScript endpoint. */
        }
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      if (action === 'start' || action === 'focus' || action === 'restart') {
        await execFileAsync('/usr/bin/open', [bundle], {
          timeout: 12000,
          windowsHide: true,
          shell: false,
          cwd: safeCwd(workspace),
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 900));
      let executable = '';
      try {
        const out = await execFileAsync('/usr/bin/plutil',
          ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', `${bundle}/Contents/Info.plist`],
          { timeout: 5000, maxBuffer: 64 * 1024, shell: false });
        executable = String(out.stdout || '').trim();
      } catch (_) {
        // Some bundles do not declare a separate executable name.
      }
      const { running, processes } = await readMacAppProcess(executable);
      return {
        found: true,
        appName,
        appPath: bundle,
        bundleId,
        action,
        opened: action !== 'quit',
        running,
        ...(action !== 'quit' && running !== true
          ? { hint: 'Запрос на открытие принят, но запуск процесса не подтверждён. Не повторяйте запуск автоматически.' }
          : {}),
        processes,
      };
    }
    case 'open_path': {
      const target = assertAllowedPath(expandUserPath(args.path, workspace), workspace);
      if (!fsSync.existsSync(target)) throw new Error(`Не найдено: ${target}`);
      const err = await shell.openPath(target);
      if (err) throw new Error(err);
      return { path: target, opened: true };
    }
    case 'serve_folder': {
      const target = assertAllowedPath(expandUserPath(args.path, workspace), workspace);
      if (!fsSync.existsSync(target)) throw new Error(`Не найдено: ${target}`);
      const stat = await fs.stat(target);
      const root = stat.isDirectory() ? target : path.dirname(target);
      const info = await startStaticServer(root, Number(args.port) || 5173);
      const open = args.open !== false;
      if (open && helpers.openUrl) await helpers.openUrl(info.url);
      return {
        path: root,
        port: info.port,
        url: info.url,
        opened: open,
        reused: !!info.reused,
      };
    }
    case 'open_url':
    case 'browser_navigate': {
      const url = String(args.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('Только http/https');
      const newTab = !!args.newTab || name === 'open_url';
      const opened = !newTab && helpers.navigateActive
        ? await helpers.navigateActive(url, args.tabId)
        : await helpers.openUrl?.(url);
      if (!opened) throw new Error('Не удалось открыть страницу.');
      return { ...opened, url: opened.url || url, opened: true, newTab };
    }
    case 'system_info': {
      const hardware = await readMacHardware();
      return {
        os: osLabel(),
        platform: os.platform(),
        arch: os.arch(),
        release: os.release(),
        hostname: os.hostname(),
        user: os.userInfo().username,
        home: HOME,
        desktop: DESKTOP,
        downloads: DOWNLOADS,
        documents: DOCUMENTS,
        workspace,
        memoryGB: Math.round(os.totalmem() / 1024 ** 3),
        ...hardware,
      };
    }
    case 'system_diagnostics': {
      if (process.platform==='win32') return require('./resources').report('',ctx.signal);
      const read = async (cmd, cmdArgs, limit = 3000) => {
        try {
          const out = await execFileAsync(cmd, cmdArgs, {
            timeout: 12000,
            maxBuffer: 1024 * 1024,
            shell: false,
            cwd: safeCwd(workspace),
          });
          return String(out.stdout || '').trim().slice(0, limit);
        } catch (err) {
          return String(err?.stdout || err?.message || err).trim().slice(0, limit);
        }
      };
      const [disk, processes, uptime, battery, vmStat, memoryPressure] = await Promise.all([
        read('/bin/df', ['-h', '/'], 700),
        read('/bin/ps', ['-Ao', 'pid,pcpu,pmem,comm', '-r'], 3500),
        read('/usr/bin/uptime', [], 500),
        process.platform === 'darwin'
          ? read('/usr/bin/pmset', ['-g', 'batt'], 500)
          : Promise.resolve('(не macOS)'),
        process.platform === 'darwin'
          ? read('/usr/bin/vm_stat', [], 1800)
          : Promise.resolve(''),
        process.platform === 'darwin'
          ? read('/usr/bin/memory_pressure', ['-Q'], 700)
          : Promise.resolve(''),
      ]);
      const memoryAvailablePercent = Number(
        (String(memoryPressure).match(/memory free percentage:\s*(\d+)/i) || [])[1] || 0
      );
      return {
        os: osLabel(),
        totalMemoryGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
        freeMemoryGB: Number((os.freemem() / 1024 ** 3).toFixed(1)),
        memoryAvailablePercent,
        loadAverage: os.loadavg().map((n) => Number(n.toFixed(2))),
        uptimeSeconds: Math.round(os.uptime()),
        disk,
        topProcesses: processes.split('\n').slice(0, 16).join('\n'),
        uptime,
        battery,
        vmStat,
        memoryPressure,
      };
    }
    case 'clipboard_read': {
      if (process.platform === 'win32' && clipboard?.readText) return { text: clipboard.readText().slice(0, 100000) };
      if (process.platform === 'darwin') {
        const out = await execFileAsync('/usr/bin/pbpaste', [], {
          timeout: 5000,
          maxBuffer: 1024 * 1024,
          shell: false,
        });
        return { text: String(out.stdout || '').slice(0, 100000) };
      }
      throw new Error('clipboard_read сейчас поддерживается только на macOS');
    }
    case 'clipboard_write': {
      const text = String(args.text ?? '');
      if (clipboard?.writeText) {
        clipboard.writeText(text);
      } else if (process.platform === 'darwin') {
        await new Promise((resolve, reject) => {
          const child = spawn('/usr/bin/pbcopy', [], { stdio: ['pipe', 'ignore', 'pipe'] });
          let stderr = '';
          child.stderr.on('data', (chunk) => {
            stderr += String(chunk);
          });
          child.on('error', reject);
          child.on('close', (code) =>
            code === 0 ? resolve() : reject(new Error(stderr || `pbcopy: ${code}`))
          );
          child.stdin.end(text);
        });
      } else {
        throw new Error('clipboard_write сейчас поддерживается только на macOS');
      }
      return { written: true, characters: text.length };
    }
    case 'desktop_screenshot': {
      if (process.platform !== 'darwin') {
        throw new Error('desktop_screenshot сейчас поддерживается только на macOS');
      }
      const requested = String(args.path || 'desktop-screenshot.png');
      const target = assertAllowedPath(expandUserPath(requested, workspace), workspace);
      if (path.extname(target).toLowerCase() !== '.png') {
        throw new Error('Скриншот нужно сохранить в PNG');
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await execFileAsync('/usr/sbin/screencapture', ['-x', target], {
        timeout: 20000,
        maxBuffer: 256 * 1024,
        shell: false,
        cwd: safeCwd(workspace),
      });
      return { path: target, bytes: (await fs.stat(target)).size, saved: true };
    }
    case 'open_system_settings': {
      if (process.platform !== 'darwin') {
        throw new Error('open_system_settings сейчас поддерживается только на macOS');
      }
      const panes = {
        wifi: 'x-apple.systempreferences:com.apple.wifi-settings-extension',
        network: 'x-apple.systempreferences:com.apple.Network-Settings.extension',
        privacy: 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension',
        sound: 'x-apple.systempreferences:com.apple.Sound-Settings.extension',
        display: 'x-apple.systempreferences:com.apple.Displays-Settings.extension',
        general: 'x-apple.systempreferences:com.apple.systempreferences.GeneralSettings',
      };
      const pane = String(args.pane || 'general');
      const url = panes[pane];
      if (!url) throw new Error(`Неизвестный раздел настроек: ${pane}`);
      await execFileAsync('/usr/bin/open', [url], { timeout: 12000, shell: false });
      return { pane, url, opened: true };
    }
    case 'macos_setting':
      return executeMacosSetting(args);
    case 'memory_read': {
      return loadMemory(ctx.userDataPath);
    }
    case 'memory_write': {
      let mem = loadMemory(ctx.userDataPath);
      if (args.displayName !== undefined || args.notes !== undefined) {
        mem = saveMemory(ctx.userDataPath, {
          displayName: args.displayName !== undefined ? args.displayName : mem.displayName,
          notes: args.notes !== undefined ? args.notes : mem.notes,
        });
      }
      if (args.fact) mem = addFact(ctx.userDataPath, args.fact);
      return mem;
    }
    case 'browser_info': {
      return helpers.getActiveTab?.() || { title: '', url: '' };
    }
    case 'browser_tabs': {
      return { tabs: helpers.listTabs ? helpers.listTabs() : [] };
    }
    case 'browser_switch': {
      if (!helpers.switchTab) throw new Error('Переключение вкладок здесь недоступно.');
      resetClickLoop(helpers);
      return helpers.switchTab(String(args.tabId || ''));
    }
    case 'browser_snapshot': {
      const wc = helpers.getActiveWebContents?.();
      if (!wc) throw new Error('Нет активной вкладки');
      resetClickLoop(helpers);
      return { ...(await browserSnapshot(wc)), tabId: helpers.getActiveTab?.()?.id };
    }
    case 'browser_page_text': {
      const wc = helpers.getActiveWebContents?.();
      if (!wc) throw new Error('Нет активной вкладки');
      return browserPageText(wc);
    }
    case 'browser_screenshot': {
      const wc = helpers.getActiveWebContents?.();
      if (!wc) throw new Error('Нет активной вкладки');
      return browserScreenshot(wc);
    }
    case 'browser_control': {
      const wc=helpers.getActiveWebContents?.();
      if(!wc) throw new Error('Нет активной вкладки');
      return browserControl(wc,args,ctx.signal,helpers.isTargetHidden?.());
    }
    case 'browser_wait': {
      const wc = helpers.getActiveWebContents?.();
      if (!wc) throw new Error('Нет активной вкладки');
      const ms = Math.max(50, Math.min(15000, Number(args.ms) || 400));
      await flashAgentWorking(wc, Math.min(ms + 200, 1200));
      return browserWait(wc, ms);
    }
    case 'browser_click': {
      const wc = helpers.getActiveWebContents?.();
      if (!wc) throw new Error('Нет активной вкладки');
      let ref = String(args.ref || '');
      if (!ref && args.text) {
        const snap = await browserSnapshot(wc);
        const needle = String(args.text || '').trim().toLowerCase();
        const scored = (snap?.items || [])
          .map((item) => {
            const t = String(item.text || '').toLowerCase();
            const h = String(item.href || '').toLowerCase();
            let s = 0;
            if (t === needle) s += 100;
            if (t.includes(needle)) s += 40;
            if (h.includes(needle) || h.includes('/' + needle)) s += 50;
            if (needle === 'чарт' && /\/chart/.test(h)) s += 40;
            s -= Math.min(28, t.length / 4);
            return { item, s };
          })
          .filter((row) => row.s >= 20)
          .sort((a, b) => b.s - a.s);
        if (!scored.length) {
          throw new Error(`На странице нет «${args.text}». Откройте нужный раздел и повторите.`);
        }
        ref = scored[0].item.ref;
      }
      if (!ref) throw new Error('Нужен ref или text для клика');
      const loop = clickLoopState.get(clickLoopKey(helpers));
      if (
        loop &&
        loop.ref === ref &&
        (loop.unchangedStreak >= 2 || (loop.count >= 3 && loop.unchangedStreak >= 1))
      ) {
        // Force re-snapshot path instead of spamming the same click.
        resetClickLoop(helpers);
        const snap = await browserSnapshot(wc);
        const composers = snap?.composers || [];
        return {
          ok: false,
          loopDetected: true,
          ref,
          error:
            `Повторный клик по ${ref} без изменений DOM остановлен (anti-loop). ` +
            `Сделай browser_type в composer (contenteditable / role=textbox), не кликай список чатов снова.`,
          hint:
            'После открытия чата: найди composers[] или items с contentEditable/role=textbox → browser_type(ref, text, submit=true).',
          composers,
          snapshotPreview: (snap?.items || [])
            .filter(
              (i) =>
                i.contentEditable || i.role === 'textbox' || i.tag === 'textarea' || i.composerHint
            )
            .slice(0, 10),
        };
      }
      const beforeTabs=new Set((helpers.listTabs?.()||[]).map(t=>t.id));
      const result = await browserClick(wc, ref, { background: helpers.isTargetHidden?.() });
      if (!result.ok) throw new Error(result.error || 'click failed');
      const state = noteClickAttempt(helpers, ref, result);
      await browserWait(wc, 280);
      const fp = await pageFingerprint(wc);
      return {
        ...result,
        openedTabs: (helpers.listTabs?.()||[]).filter(t=>!beforeTabs.has(t.id)).map(t=>({id:t.id,title:t.title,host:new URL(t.url).hostname})),
        clickCount: state.count,
        unchangedStreak: state.unchangedStreak,
        fingerprint: fp?.sig || result.afterFingerprint || null,
        verify: 'Проверь результат через browser_page_text или browser_snapshot. Не повторяй отправку.',
        nextHint:
          state.unchangedStreak >= 1 || state.count >= 2
            ? 'Если чат уже открыт — НЕ кликай тот же ref. Сделай browser_snapshot и browser_type в composer.'
            : undefined,
      };
    }
    case 'browser_fill': {
      const wc = helpers.getActiveWebContents?.();
      if (!wc) throw new Error('Нет активной вкладки');
      const fields = Array.isArray(args.fields) ? args.fields : [];
      if (!fields.length || fields.some(f=>!f?.ref || !['string','boolean','number'].includes(typeof f.value))) {
        throw new Error('Укажите ref и value для каждого поля. Значения не изменены.');
      }
      if (!args.allowPassword) {
        for (const f of fields) {
          // eslint-disable-next-line no-await-in-loop
          const meta = await inspectRef(wc, f?.ref).catch(() => null);
          if (meta?.isPassword) {
            throw new Error(
              `Поле ${f.ref} — пароль. Ввод запрещён без явного allowPassword=true (защита от кражи паролей агентом)`
            );
          }
        }
      }
      const result = await browserFill(wc, fields);
      if (!result.ok) {
        throw new Error(result.error || (result.results || []).filter(r=>!r.ok).map((r) => `${r.ref}: ${r.error}`).join('; ') || 'fill failed');
      }
      resetClickLoop(helpers);
      return result;
    }
    case 'browser_type': {
      const wc = helpers.getActiveWebContents?.();
      if (!wc) throw new Error('Нет активной вкладки');
      const meta = (await inspectRef(wc, args.ref)) || inspectPierceRef(wc, args.ref);
      if (meta?.isPassword && !args.allowPassword) {
        throw new Error(
          'Ввод в поле пароля запрещён без явного allowPassword=true (защита от кражи паролей агентом)'
        );
      }
      if (typeof args.text !== 'string') throw new Error('Укажите text для ввода.');
      const result = await browserType(wc, args.ref, args.text, !!args.submit);
      if (!result.ok) throw new Error(result.error || 'type failed');
      resetClickLoop(helpers);
      if (result.isPassword) {
        return { ok: true, ref: result.ref, length: result.length, isPassword: true };
      }
      return result;
    }
    case 'ssh_list': {
      return { hosts: listHostsPublic(ctx.userDataPath) };
    }
    case 'ssh_exec': {
      const host = getHost(ctx.userDataPath, args.hostId);
      if (!host) throw new Error('SSH хост не найден. Добавьте его в настройках.');
      const result = await sshExec(withSshTrust(host, ctx), String(args.command || ''), undefined, ctx.signal);
      return { hostId: host.id, ...result };
    }
    case 'metrika_status':
      return integrations.metrikaStatus(ctx.userDataPath, helpers);
    case 'metrika_query': {
      // Models trained on the raw Yandex API send metrics="ym:s:visits", date1="7daysAgo" — map them.
      if (!args.metric && (args.metrics || args.metric_names)) args.metric = args.metrics || args.metric_names;
      if (typeof args.metric === 'string') args.metric = args.metric.replace(/ym:s:|ym:pv:/g, '');
      if (!args.period && (args.date1 || args.dateFrom || args.range || args.date_range)) {
        const d1 = String(args.date1 || args.dateFrom || args.range || args.date_range).toLowerCase();
        args.period = /^(7|6)days|^7d|week/.test(d1)
          ? 'week'
          : /^(30|29|31)days|^30d|month/.test(d1)
            ? 'month'
            : /^(90|89|91)days|quarter/.test(d1)
              ? 'quarter'
              : /^(365|364)days|year/.test(d1)
                ? 'year'
                : /yesterday/.test(d1)
                  ? 'yesterday'
                  : /today/.test(d1)
                    ? 'today'
                    : 'week';
      }
      if (!args.groupBy && (args.dimensions || args.dimension || args.group_by)) {
        args.groupBy = String(args.dimensions || args.dimension || args.group_by).replace(/ym:s:/g, '');
      }
      const PERIODS = new Set(['today', 'yesterday', 'week', 'month', 'quarter', 'year']);
      const rawPeriod = String(args.period || 'week').trim().toLowerCase();
      const period = PERIODS.has(rawPeriod)
        ? rawPeriod
        : /^(7|7d|7 ?дн|недел|week)/.test(rawPeriod)
          ? 'week'
          : /^(30|30d|30 ?дн|мес|month)/.test(rawPeriod)
            ? 'month'
            : /^(90|квартал|quarter)/.test(rawPeriod)
              ? 'quarter'
              : /^(365|год|year)/.test(rawPeriod)
                ? 'year'
                : /^(сегодня|today)/.test(rawPeriod)
                  ? 'today'
                  : /^(вчера|yesterday)/.test(rawPeriod)
                    ? 'yesterday'
                    : 'week';
      const metrics = String(args.metric || 'visits')
        .split(/[,;\s]+/)
        .map((m) => m.trim())
        // Имена из прежней схемы браузера и Stat API должны попасть в один запрос.
        .map((m) => /^avgVisitDuration(?:Seconds)?$/i.test(m) ? 'avgDuration' : m)
        .filter(Boolean);
      const unique = [...new Set(metrics)].slice(0, 8);
      if (unique.length <= 1) {
        return integrations.metrikaQuery(ctx.userDataPath, { ...args, metric: unique[0] || 'visits', period }, helpers);
      }
      // The site API answers one metric per request — fan out and merge.
      const results = await Promise.all(
        unique.map((metric) =>
          integrations
            .metrikaQuery(ctx.userDataPath, { ...args, metric, period }, helpers)
            .then((r) => ({ metric, ...r }))
            .catch((err) => ({ metric, error: String(err.message || err) }))
        )
      );
      const first = results.find((r) => !r.error) || results[0];
      return {
        ok: results.every((r) => !r.error),
        counterName: first?.counterName,
        period,
        periodLabel: first?.periodLabel,
        requestedPeriod: rawPeriod !== period ? rawPeriod : undefined,
        metrics: results.map((r) => ({
          metric: r.metric,
          label: r.metricLabel,
          total: r.total,
          unit: r.unit,
          rows: r.rows,
          dimensionLabel: r.dimensionLabel,
          error: r.error,
        })),
      };
    }
    case 'metrika_manage':
      return integrations.metrikaManage(ctx.userDataPath, args || {}, helpers);
    case 'google_status':
      return integrations.googleStatus(ctx.userDataPath, helpers);
    case 'google_docs':
      return integrations.googleDocs(ctx.userDataPath, args || {}, helpers);
    case 'google_sheets':
      return integrations.googleSheets(ctx.userDataPath, args || {}, helpers);
    case 'rsya_query':
      return integrations.rsyaQuery(ctx.userDataPath, args || {}, helpers);
    case 'assistant_briefing':
      return integrations.assistantBriefing(ctx.userDataPath, helpers);
    case 'corp_ask': {
      const question = String(args.question || args.text || args.prompt || '').trim();
      if (!question) throw new Error('corp_ask: пустой вопрос');
      const out = await require('./delegat').askForUser({
        userDataPath: ctx.userDataPath,
        text: question,
        signal: ctx.signal,
        onWaiting: (ms) => {
          if (typeof ctx.onEvent === 'function') {
            ctx.onEvent({ type: 'thinking', content: `Корпоративный ИИ работает… ${require('./delegat').formatWait(ms)}` });
          }
        },
      });
      return { ok: true, answer: out.answer };
    }
    case 'generate_image': {
      const accessToken = await resolveSiteAccessToken(ctx);
      const out = await siteGenerateImage({
        prompt: args.prompt || args.text || '',
        accessToken,
        aspectRatio: args.aspectRatio || args.aspect_ratio || null,
      });
      if (!out.ok) throw new Error(out.error || 'Не удалось сгенерировать картинку');
      return out;
    }
    case 'generate_video': {
      const accessToken = await resolveSiteAccessToken(ctx);
      const out = await siteGenerateVideo({
        prompt: args.prompt || args.text || '',
        accessToken,
        duration: args.duration,
        onProgress: (p) => {
          if (typeof ctx.onEvent === 'function') {
            ctx.onEvent({
              type: 'thinking',
              content: `Видео · ${p.status || 'генерация'}…`,
              phase: 'tool',
            });
          }
        },
      });
      if (!out.ok) throw new Error(out.error || 'Не удалось сгенерировать видео');
      return out;
    }
    case 'sftp_list': {
      const host = getHost(ctx.userDataPath, args.hostId);
      if (!host) throw new Error('SSH хост не найден');
      return sftpList(withSshTrust(host, ctx), String(args.path || '.'), ctx.signal);
    }
    case 'sftp_read': {
      const host = getHost(ctx.userDataPath, args.hostId);
      if (!host) throw new Error('SSH хост не найден');
      return sftpRead(withSshTrust(host, ctx), String(args.path || ''), {
        offset: args.offset, tail: args.tail, signal: ctx.signal,
      });
    }
    case 'sftp_write': {
      const host = getHost(ctx.userDataPath, args.hostId);
      if (!host) throw new Error('SSH хост не найден');
      // Конфиг на сервере проверяет сама программа (nginx -t, sshd -t, systemd-analyze, docker compose …);
      // не принят — прежнее содержимое возвращается, агент получает ответ проверщика.
      return require('./config-validate').writeRemoteChecked({
        host: withSshTrust(host, ctx),
        remotePath: String(args.path || ''),
        content: args.content,
        sshExec,
        sftpReadBuffer,
        sftpWrite,
        sftpUpload,
        signal: ctx.signal,
      });
    }
    default: {
      const extra = await toolsExtra.executeExtraTool(name, args, {
        workspace,
        signal: ctx.signal || null,
        onEvent: typeof ctx.onEvent === 'function' ? ctx.onEvent : null,
        expandUserPath,
        assertAllowedPath,
        assertReadablePath,
        walkFiles,
        loadIgnoreRules,
        fetch: (url, options) => schaiFetchForTools(url, options),
        resolveSiteAccessToken: () => resolveSiteAccessToken(ctx),
        siteWebSearch,
      });
      if (extra !== undefined) return extra;
      throw new Error(`Неизвестный инструмент: ${name}`);
    }
  }
}

async function buildDiff(name, args, ctx) {
  if (name === 'apply_patch') {
    return toolsExtra.patchDiff(args, {
      workspace: ctx.workspace || DESKTOP,
      expandUserPath,
      assertAllowedPath,
    });
  }
  if (name === 'edit_file') {
    return toolsExtra.editDiff(args, {
      workspace: ctx.workspace || DESKTOP,
      expandUserPath,
      assertAllowedPath,
    });
  }
  const workspace = ctx.workspace || DESKTOP;
  if (name === 'write_file') {
    const filePath = assertAllowedPath(expandUserPath(args.path, workspace), workspace);
    let before = '';
    try {
      if (fsSync.existsSync(filePath)) before = await fs.readFile(filePath, 'utf8');
    } catch {
      before = '';
    }
    return {
      path: filePath,
      before: before.slice(0, 2000),
      after: String(args.content ?? '').slice(0, 2000),
    };
  }
  if (name === 'apply_composer') {
    let edits = Array.isArray(args.files) ? args.files : null;
    if (!edits?.length && args.text) edits = composer.parseComposerPlan(args.text).files;
    const preview = await composer.buildApplyPreview(edits || [], workspace);
    const first = preview[0];
    return {
      path: preview.map((p) => p.path).join('\n'),
      before: first?.before?.slice(0, 1500) || '',
      after: first?.after?.slice(0, 1500) || '',
      files: preview.length,
    };
  }
  if (name === 'write_document' && !args.hostId) {
    const filePath = assertAllowedPath(expandUserPath(args.path, workspace), workspace);
    let before = '';
    try {
      if (fsSync.existsSync(filePath)) before = await fs.readFile(filePath, 'utf8');
    } catch {
      before = '';
    }
    return {
      path: filePath,
      before: before.slice(0, 2000),
      after: String(args.content ?? '').slice(0, 2000),
    };
  }
  return null;
}

function hasPrBranches(args) {
  return [args.head, args.base].every(value => typeof value === 'string' && /^(?!-)[^\s\x00-\x1f\x7f]+$/u.test(value));
}

function permissionPrompt(name, args, diff) {
  if (name==='mcp_list_tools' || name==='mcp_call') {
    const calling=name==='mcp_call';
    const server=String(args.serverId || '');
    const where=server.startsWith('schai:') ? 'Schai.ru' : server ? 'Локальное подключение' : 'Schai.ru и компьютер';
    return {
      title:calling?'Вызвать инструмент MCP?':'Показать модели инструменты MCP?',
      detail:where+' · '+server+(calling?'\n'+args.tool+'\n'+JSON.stringify(args.args||{}).slice(0,1800):'')+
        '\nРезультат будет передан выбранной модели.',
    };
  }
  switch (name) {
    case 'list_folder':
      return {
        title: 'Schai хочет просмотреть папку',
        detail: `Путь:\n${args.path || 'workspace'}\n\nДанные могут быть отправлены модели.`,
      };
    case 'read_file':
      return {
        title: 'Schai хочет прочитать файл',
        detail: `Файл:\n${args.path}\n\nСодержимое будет отправлено модели.`,
      };
    case 'search_files':
      return {
        title: 'Schai хочет искать в файлах',
        detail: `Путь: ${args.path || 'workspace'}\nЗапрос: ${args.query}\n\nИмена и совпадения могут быть отправлены модели.`,
      };
    case 'move_path':
    case 'copy_path':
      return {
        title: name === 'move_path' ? 'Schai хочет переместить файл или папку' : 'Schai хочет скопировать файл или папку',
        detail: `Откуда:\n${args.source}\n\nКуда:\n${args.destination}`,
      };
    case 'delete_path':
      return {
        title: 'Schai хочет удалить файл или папку',
        detail: `Путь:\n${args.path}${args.recursive ? '\n\nВключая всё содержимое папки.' : ''}`,
      };
    case 'write_file':
      return {
        title: 'Schai хочет изменить файл',
        detail: `Файл:\n${diff?.path || args.path}`,
        diff,
      };
    case 'apply_composer':
      return {
        title: 'Schai хочет применить Composer (несколько файлов)',
        detail: `Файлов: ${diff?.files || '?'}\n${diff?.path || ''}`,
        diff,
      };
    case 'git_commit':
      return {
        title: 'Schai хочет сделать git commit',
        detail: `Сообщение:\n${args.message}`,
      };
    case 'git_pr':
      return {
        title: 'Schai хочет создать Pull Request',
        detail: `Исходная ветка: ${args.head}\nЦелевая ветка: ${args.base}\nЗаголовок: ${args.title}\n${args.body || ''}`,
      };
    case 'checkpoint_restore':
      return {
        title: 'Schai хочет откатить checkpoint',
        detail: `Checkpoint: ${args.id}`,
      };
    case 'codebase_search':
    case 'git_status':
    case 'git_diff':
      return {
        title: 'Schai хочет прочитать git/codebase',
        detail: name === 'codebase_search' ? `Запрос: ${args.query}` : name,
      };
    case 'open_path':
      return {
        title: 'Schai хочет открыть',
        detail: `Открыть:\n${args.path}`,
      };
    case 'exec_command': {
      const line = `Команда: ${args.cmd ?? args.command ?? ''}`;
      if (args.sandbox === false) {
        return {
          title: 'Schai хочет запустить программу без песочницы',
          detail: `${line}\n\nПрограмма сможет менять файлы вне папки проекта.${args.reason ? `\nЗачем: ${args.reason}` : ''}`,
        };
      }
      return { title: 'Schai хочет запустить программу', detail: line };
    }
    case 'write_stdin': {
      const chars = String(args.chars ?? '');
      const shown = chars === '\u0003' ? 'Ctrl-C' : chars === '\u0004' ? 'Ctrl-D' : JSON.stringify(chars).slice(1, -1);
      let cmd = '';
      try {
        cmd = require('./exec-sessions').get(args.session_id).command;
      } catch {
        cmd = '';
      }
      return { title: 'Schai хочет ввести текст в программу', detail: `Программа: ${cmd || `сессия ${args.session_id}`}\nВвод: ${shown.slice(0, 600)}` };
    }
    case 'run_terminal': {
      const line = args.shell ? `Команда: ${args.shell}` : `Команда: ${args.command} ${(args.args || []).join(' ')}`.trim();
      if (args.sandbox === false) {
        return {
          title: 'Schai хочет выполнить команду без песочницы',
          detail: `${line}\n\nКоманда сможет менять файлы вне папки проекта.${args.reason ? `\nЗачем: ${args.reason}` : ''}`,
        };
      }
      return { title: 'Schai хочет выполнить команду', detail: line };
    }
    case 'browser_click':
      return {
        title: 'Schai хочет кликнуть на сайте',
        detail: `Элемент ref=${args.ref}`,
      };
    case 'browser_snapshot':
    case 'browser_page_text':
    case 'browser_screenshot':
      return {
        title: 'Schai хочет прочитать открытую страницу',
        detail:
          'Текст или изображение активной вкладки будет отправлено модели. ' +
          'Не разрешайте это на страницах с паролями, банковскими или личными данными.',
      };
    case 'browser_fill':
      return {
        title: 'Schai хочет заполнить форму на сайте',
        detail: (Array.isArray(args.fields) ? args.fields : [])
          .slice(0, 12)
          .map((f) => `${f?.ref}: ${String(f?.value ?? '').slice(0, 60)}`)
          .join('\n'),
      };
    case 'browser_type':
      return {
        title: args.allowPassword
          ? 'Schai хочет ввести ПАРОЛЬ на сайте'
          : 'Schai хочет ввести текст на сайте',
        detail: args.allowPassword
          ? `В элемент ref=${args.ref}\nТекст скрыт (поле пароля). Длина: ${String(args.text || '').length}`
          : `В элемент ref=${args.ref}\nТекст: ${String(args.text || '').slice(0, 200)}`,
      };
    case 'ssh_exec':
      return {
        title: 'Schai хочет выполнить SSH-команду',
        detail: `Хост: ${args.hostId}\nКоманда: ${args.command}`,
      };
    case 'google_sheets':
      return {
        title: 'Schai хочет работать с Google Таблицей',
        detail: `Действие: ${args.action || 'create'}${args.title ? `\nНазвание: ${args.title}` : ''}${
          args.spreadsheetId ? `\nТаблица: ${args.spreadsheetId}` : ''
        }`,
      };
    case 'metrika_status':
    case 'metrika_query':
    case 'rsya_query':
    case 'assistant_briefing':
    case 'google_status':
    case 'google_docs':
      return {
        title: 'Schai хочет запросить интеграции schai.ru',
        detail:
          name === 'google_docs'
            ? 'Открыть Google Docs / Drive / Sheets'
            : name === 'google_status'
              ? 'Статус Google-подключений аккаунта'
              : name === 'assistant_briefing'
                ? 'Брифинг: почта/календарь/метрика'
                : name === 'rsya_query'
                  ? 'Отчёт Яндекс РСЯ'
                  : 'Данные Яндекс.Метрики',
      };
    case 'corp_ask':
      return {
        title: 'Schai хочет спросить корпоративный ИИ (Делегат)',
        detail: String(args.question || '').slice(0, 600),
      };
    case 'metrika_manage':
      return {
        title: 'Schai хочет изменить настройки Яндекс.Метрики',
        detail: `Действие: ${args.action || '—'}\n${JSON.stringify(args || {}).slice(0, 400)}`,
      };
    case 'sftp_list':
      return {
        title: 'Schai хочет просмотреть папку по SFTP',
        detail: `Хост: ${args.hostId}\nПуть: ${args.path || '.'}`,
      };
    case 'sftp_read':
      return {
        title: 'Schai хочет прочитать файл по SFTP',
        detail: `Хост: ${args.hostId}\nПуть: ${args.path}`,
      };
    case 'sftp_write':
      return {
        title: 'Schai хочет записать файл по SFTP',
        detail: `Хост: ${args.hostId}\nПуть: ${args.path}`,
      };
    case 'write_document':
      return args.hostId
        ? {
            title: 'Schai хочет записать документ на сервер',
            detail: `Хост: ${args.hostId}\nПуть: ${args.path}`,
          }
        : {
            title: 'Schai хочет создать/изменить документ',
            detail: `Файл:\n${diff?.path || args.path}`,
            diff,
          };
    case 'doc_edit':
    case 'doc_export':
    case 'doc_undo':
      return {
        title: name === 'doc_export' ? 'Schai хочет сохранить документ в другом формате' : name === 'doc_undo' ? 'Schai хочет отменить правку документа' : 'Schai хочет изменить документ Word',
        detail: `Документ: ${args.file || 'открытый/текущий'}${args.format ? `\nФормат: ${args.format}` : ''}${Array.isArray(args.ops) ? `\n${args.ops.slice(0, 8).map((o) => `• ${o?.op || '?'}${o?.text ? `: ${String(o.text).slice(0, 60)}` : o?.find ? `: «${String(o.find).slice(0, 40)}»` : ''}`).join('\n')}` : ''}`,
      };
    case 'sheet_structure':
    case 'sheet_write':
    case 'sheet_tabs':
    case 'sheet_format':
    case 'sheet_undo':
      return {
        title: name === 'sheet_undo' ? 'Schai хочет отменить правку таблицы' : 'Schai хочет изменить таблицу',
        detail: `Таблица: ${args.file || 'текущая'}${args.sheet ? `\nВкладка: ${args.sheet}` : ''}${args.start_cell || args.range ? `\nЯчейки: ${args.start_cell || args.range}` : ''}${args.mode === 'append' ? '\nВ конец данных' : ''}${args.action ? `\nДействие: ${args.action}${args.new_title ? ` → ${args.new_title}` : ''}` : ''}${Array.isArray(args.values) ? `\nЗначений: ${args.values.reduce((n, r) => n + (Array.isArray(r) ? r.length : 1), 0)}` : ''}`,
      };
    case 'office_edit': {
      const list = (Array.isArray(args.ops) ? args.ops : []).slice(0, 8).map((o) => `• ${o?.op || '?'}${o?.text ? `: ${String(o.text).slice(0, 80)}` : o?.find ? `: «${String(o.find).slice(0, 40)}» → «${String(o.replace ?? '').slice(0, 40)}»` : o?.cells ? `: ${Object.keys(o.cells).slice(0, 6).join(', ')}` : ''}`);
      return {
        title: String(args.action || '') === 'create' ? 'Schai хочет создать документ' : 'Schai хочет изменить документ',
        detail: `Файл: ${args.path}${args.saveAs ? `\nСохранить как: ${args.saveAs}` : '\nИсходник сохранится в резервную копию'}${list.length ? `\n${list.join('\n')}` : ''}`,
      };
    }
    case 'read_document':
      return {
        title: 'Schai хочет прочитать документ',
        detail: args.hostId
          ? `Хост: ${args.hostId}\nПуть: ${args.path}`
          : `Файл: ${args.path}`,
      };
    case 'upload_file':
      return {
        title: 'Schai хочет загрузить файл на сервер',
        detail: `Хост: ${args.hostId}\nЛокально: ${args.localPath}\nНа сервер: ${args.remotePath}`,
      };
    default: {
      const extra = toolsExtra.extraPermissionPrompt(name, args, diff);
      if (extra) return extra;
      return { title: 'Нужно разрешение', detail: `Действие: ${name}` };
    }
  }
}

function summarizeToolResult(name, result) {
  if (name === 'win_apps') return 'Окна Windows · ' + result.apps.map(w => w.name).join(', ');
  if (name === 'win_snapshot') return result.app + ' · элементов интерфейса ' + result.nodes.length;
  if (name === 'win_action') return result.app + ' · ' + (result.label || result.role);
  if (name === 'mac_apps') return `Приложения macOS: ${result.apps.length}. Универсальный доступ: ${result.accessibility ? 'разрешён' : 'не разрешён'}.`;
  if (name === 'mac_snapshot') return `${result.app} · элементов интерфейса: ${result.nodes.length}`;
  if (name === 'mac_action') return `${result.app} · ${result.label || result.role}`;
  if (name === 'run_terminal' && result?.background) {
    return `Фоновый процесс pid ${result.pid}${result.alive ? '' : ' (уже завершился)'}\n$ ${result.command}\nлог: ${result.logPath}\n${String(result.logHead || '').slice(0, 800)}`;
  }
  if (name === 'run_terminal' && result?.stopped) {
    return `Остановлен фоновый процесс pid ${result.stopped}\n$ ${result.command}`;
  }
  if (name === 'list_folder') {
    const lines = (result.items || [])
      .slice(0, 30)
      .map((i) => `${i.type === 'folder' ? '📁' : '📄'} ${i.name}`);
    return `Папка: ${result.path}\nВсего: ${result.count}\n\n${lines.join('\n')}`;
  }
  if (name === 'search_files') {
    const lines = (result.hits || []).map((h) => `${h.match}: ${h.path}`);
    return `Поиск «${result.query}» — ${lines.length} совп.\n${lines.join('\n')}`;
  }
  if (name === 'system_info') {
    const lines = [
      [result.modelName, result.modelIdentifier].filter(Boolean).join(' · '),
      result.chip ? `Чип: ${result.chip}` : '',
      result.cores ? `Ядра: ${result.cores}` : '',
      `Память: ${result.memoryLabel || `~${result.memoryGB} ГБ`}`,
      result.osVersion
        ? `Система: ${result.osProduct || 'macOS'} ${result.osVersion}`
        : `Система: ${result.os || `${result.platform} ${result.release}`}`,
    ];
    return lines.filter(Boolean).join('\n');
  }
  if (result?.resourceReport) return result.resourceReport;
  if (name === 'system_diagnostics') {
    return [
      `Ресурсы компьютера (${result.os})`,
      `Память: доступно ${result.memoryAvailablePercent || '?'}% из ${result.totalMemoryGB} ГБ ` +
        `(полностью свободно ${result.freeMemoryGB} ГБ)`,
      `Load average: ${(result.loadAverage || []).join(' / ')}`,
      `[Диск]\n${result.disk}`,
      `[Процессы по CPU]\n${result.topProcesses}`,
      `[Батарея]\n${result.battery}`,
      `[Uptime]\n${result.uptime}`,
    ].join('\n');
  }
  if (name === 'clipboard_read') return `Буфер обмена:\n${result.text || '(пусто)'}`;
  if (name === 'clipboard_write') {
    return `В буфер обмена записано ${result.characters || 0} символов`;
  }
  if (name === 'move_path') return `Перемещено:\n${result.source}\n→ ${result.destination}`;
  if (name === 'copy_path') return `Скопировано:\n${result.source}\n→ ${result.destination}`;
  if (name === 'delete_path') return `Удалено: ${result.path}`;
  if (name === 'desktop_screenshot') {
    return `Скриншот экрана сохранён: ${result.path} (${result.bytes || 0} байт)`;
  }
  if (name === 'open_system_settings') {
    return `Открыт раздел Системных настроек: ${result.pane}`;
  }
  if (name === 'macos_setting') {
    return result.message || (result.enabled ? 'Автоскрытие Dock включено.' : 'Автоскрытие Dock выключено.');
  }
  if (name === 'memory_read' || name === 'memory_write') {
    const facts = (result.facts || []).slice(-8).map((f) => `• ${f}`).join('\n');
    return [
      result.displayName ? `Имя: ${result.displayName}` : 'Имя: —',
      result.notes ? `Заметки: ${String(result.notes).slice(0, 400)}` : 'Заметки: —',
      facts ? `Факты:\n${facts}` : 'Факты: пока нет',
    ].join('\n');
  }
  if (name === 'browser_fill') {
    const rows = (result.results || []).map((r) =>
      r.ok
        ? `${r.ref}: ${r.kind === 'checkbox' ? (r.checked ? '☑' : '☐') : r.kind === 'select' ? `выбрано «${r.selected}»` : r.kind === 'radio' ? '◉' : `«${r.value ?? r.length}»`}`
        : `${r.ref}: ✗ ${r.error}`
    );
    return `Заполнено полей: ${(result.results || []).filter((r) => r.ok).length}/${(result.results || []).length}\n${rows.join('\n')}`;
  }
  if (name === 'browser_info') return `Вкладка:\n${result.title}\n${result.url}`;
  if (name === 'browser_switch') return `Вкладка задачи: ${result.title || result.url}`;
  if (name === 'browser_tabs') {
    return (result.tabs || [])
      .map((t, i) => `${i + 1}. ${t.title || 'Без названия'} — ${t.url}`)
      .join('\n');
  }
  if (name === 'browser_snapshot') {
    const n = (result.items || []).length;
    const composers = (result.composers || []).length;
    const forms = (result.items || []).filter((i) => ['input', 'textarea', 'select'].includes(i.tag) || i.contentEditable).length;
    return `Смотрю страницу: ${result.title || 'без названия'} · ${n} элементов${
      forms ? ` · ${forms} полей формы` : composers ? ` · ${composers} поля ввода` : ''
    }`;
  }
  if (name === 'browser_page_text') {
    const len = String(result.text || '').length;
    return `Текст страницы: ${result.title || 'без названия'} · ${len} символов`;
  }
  if (name === 'browser_screenshot') {
    return `Скриншот ${result.width}×${result.height}, ${Math.round((result.bytes || 0) / 1024)} КБ (модель получит изображение)`;
  }
  if (name === 'ssh_list') {
    return (result.hosts || [])
      .map((h) => `${h.id} — ${h.username}@${h.host}:${h.port}`)
      .join('\n') || 'SSH хосты не добавлены';
  }
  if (name === 'google_sheets' && result) {
    if (result.files) {
      return `Таблицы на Диске: ${result.files.length}\n${result.files.map((f) => `• ${f.name} — ${f.webViewLink || f.id}`).join('\n')}`;
    }
    if (result.tabs) {
      const t = result.tabs[0];
      return `«${result.title}» · вкладок ${result.tabs.length} · строк ${t?.rows ?? 0}\n${result.url}`;
    }
    if (result.error) return `Google Sheets: ${result.error}`;
    return `${result.action === 'create' ? 'Создана таблица' : `Таблица обновлена (${result.action})`}${
      result.title ? ` «${result.title}»` : ''
    }${result.rows != null ? ` · строк ${result.rows}` : ''}\n${result.url || ''}`;
  }
  if (name === 'metrika_query' && Array.isArray(result?.metrics)) {
    const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('ru-RU'));
    return [
      `${result.counterName || 'Метрика'} · ${result.periodLabel || result.period}`,
      ...result.metrics.map((m) => `${m.label || m.metric}: ${m.error ? 'ошибка' : fmt(m.total) + (m.unit || '')}`),
    ].join('\n');
  }
  if (name === 'metrika_query') return integrations.formatMetrikaQuery(result);
  if (name === 'metrika_status') {
    return integrations.formatMetrikaStatus(result);
  }
  if (name === 'google_status') {
    if (result?.connected && !result?.needsReconnect) {
      return `Google подключён${result.email ? ` (${result.email})` : ''}`;
    }
    if (result?.needsReconnect) return 'Google нужно переподключить на schai.ru.';
    return 'Google не подключён. Откройте schai.ru → Личный помощник → Google.';
  }
  if (name === 'google_docs') {
    return [
      result?.connected ? 'Google: подключён' : 'Google: возможно не подключён',
      result?.opened ? `Открыто: ${result.opened}` : '',
      result?.hint || '',
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (name === 'browser_click') {
    if (result?.loopDetected) {
      const comps = (result.composers || [])
        .slice(0, 6)
        .map((c) => `[${c.ref}] ${c.text || c.tag}`)
        .join(', ');
      return (
        `Anti-loop: повторный клик [${result.ref}] остановлен. ` +
        `Дальше: browser_type в composer${comps ? ` (${comps})` : ''}. ${result.hint || ''}`
      );
    }
    return [
      `Клик по ${result?.ref || 'элементу'}${result?.method ? ` (${result.method})` : ''}`,
      result?.domChanged === false ? 'DOM без изменений' : '',
      result?.nextHint || '',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (name === 'browser_type') {
    return `Ввод в [${result?.ref}] (${result?.method || 'ok'}), ${result?.length || 0} симв.${
      result?.contentEditable ? ' · contenteditable' : ''
    }`;
  }
  if (name === 'browser_control') return 'Действие на странице · '+result.action;
  if (name === 'browser_wait') {
    return `Пауза ${result?.waited || 0} мс`;
  }
  if (name === 'metrika_manage') {
    if (result?.ok === false) return `Метрика: ${result.error || 'ошибка'}`;
    return result?.message || JSON.stringify(result, null, 2).slice(0, 3000);
  }
  if (name === 'assistant_briefing') {
    const lines = ['Брифинг Schai'];
    if (result?.metrika && !result.metrika.error && typeof result.metrika.visits === 'number') {
      lines.push(
        `Метрика${result.metrika.counterName ? ` (${result.metrika.counterName})` : ''}: ` +
          `${result.metrika.visits} визитов, ${result.metrika.users} посетителей, ${result.metrika.pageviews} просмотров`
      );
    }
    if (result?.mailSummary) lines.push(`Почта: ${result.mailSummary}`);
    if (result?.calendarSummary) lines.push(`Календарь: ${result.calendarSummary}`);
    if (lines.length === 1) lines.push(JSON.stringify(result, null, 2).slice(0, 4000));
    return lines.join('\n');
  }
  if (name === 'generate_image') {
    return result?.url ? `Картинка готова:\n${result.url}` : JSON.stringify(result);
  }
  if (name === 'generate_video') {
    if (!result?.url) return JSON.stringify(result);
    const charge = result.charged_pt == null ? 'сумма неизвестна' : `${result.charged_pt} РТ`;
    return `Видео готово · ${result.duration} с · Списание: ${charge}\n${result.url}`;
  }
  if (name === 'corp_ask') {
    return `Ответ корпоративного ИИ:\n${String(result?.answer || '').slice(0, 12000)}`;
  }
  if (name === 'rsya_query') {
    return JSON.stringify(result, null, 2).slice(0, 5000);
  }
  if (name === 'sftp_list') {
    const items = result.items || [];
    const lines = items.slice(0, 80).map((i) => `${i.type === 'folder' ? '📁' : '📄'} ${i.name}`);
    return `SFTP ${result.path}\n${lines.join('\n') || '(пусто)'}${
      items.length > 80 ? `\n… ещё ${items.length - 80}` : ''
    }`;
  }
  if (name === 'ssh_exec') {
    const output = key => {
      const text = result[key] || '';
      const omitted = result[key + 'Omitted'];
      return omitted ? text + '\n… [пропущено: ' + omitted + '] …\n' + result[key + 'Tail'] : text;
    };
    return 'SSH exit=' + result.code + '\n' + output('stdout') + (result.stderr ? '\nstderr:\n' + output('stderr') : '');
  }
  if (name === 'write_file' || name === 'sftp_write' || name === 'write_document') {
    return `Файл сохранён:\n${result.path}`;
  }
  if (name === 'upload_file') {
    return `Загружено ${result.bytes ?? '?'} байт → ${result.path}`;
  }
  if (/^(sheet_(overview|find|read|query|write|tabs|format|undo|structure)|doc_(overview|find|read|edit|export|undo))$/.test(name)) {
    return String(result?.text || '').slice(0, 30000);
  }
  if (name === 'office_edit') {
    return `${result.created ? 'Создан' : 'Сохранён'} ${result.path}\n${(result.changes || []).join('\n')}${result.note ? `\n${result.note}` : ''}${result.backup ? `\nкопия исходника: ${result.backup}` : ''}`;
  }
  if (name === 'office_inspect') {
    const head = result.kind === 'xlsx'
      ? `Excel, листы: ${(result.sheets || []).join(', ')}; лист «${result.sheet}», строк ${result.lastRow}, до колонки ${result.lastColumn} (${result.shown})`
      : result.kind === 'pdf'
        ? `PDF, страниц: ${result.pages}`
        : `Word: ${result.paragraphs} абзацев, таблиц ${result.tables}, картинок ${result.images}${result.pagesApprox > 1 ? `, разрывов страниц ${result.pagesApprox - 1}` : ''}`;
    return `${head}\n${result.structure || result.cells || ''}\n${result.note || ''}`;
  }
  if (name === 'read_document') {
    const head = result.kind ? `[${result.kind}] ` : '';
    return `${head}${result.path}:\n\n${result.content || ''}`;
  }
  if (name === 'apply_composer') {
    const lines = (result.applied || []).map((f) => `📄 ${f.path}${f.skipped ? ' (без изменений)' : ''}`);
    return [
      `Создано/обновлено файлов: ${result.applied?.length || 0}`,
      result.checkpointId ? `checkpoint: ${result.checkpointId}` : null,
      '',
      ...lines.slice(0, 40),
      lines.length > 40 ? `… ещё ${lines.length - 40}` : null,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (name === 'serve_folder') {
    return [
      `Локальный сервер${result.reused ? ' (уже был)' : ''}:`,
      `📁 ${result.path}`,
      `🌐 ${result.url}`,
      result.opened ? 'Открыто во вкладке Schai' : null,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (name === 'codebase_search') {
    return (result.hits || [])
      .map((h) => `${h.score}: ${h.relative || h.path}\n  ${h.snippet || ''}`)
      .join('\n') || 'Ничего не найдено (постройте индекс)';
  }
  if (name === 'git_status') {
    if (!result.ok) return `git: ${result.error}`;
    return `branch ${result.branch}\n${(result.files || [])
      .map((f) => `${f.code} ${f.path}`)
      .join('\n') || 'clean'}`;
  }
  if (name === 'git_diff') return result.diff || result.error || '(empty diff)';
  if (name === 'git_commit') return result.ok ? result.stdout || 'committed' : result.error || result.stderr;
  if (name === 'git_pr') return result.ok ? result.url : result.error;
  if (name === 'checkpoint_restore') {
    return `Restored ${result.restored?.length || 0} files from ${result.id}`;
  }
  if (name === 'rules_read') {
    return rulesStore.promptBlock(result) || JSON.stringify(result, null, 2).slice(0, 2000);
  }
  if (name === 'open_path') return `Открыл:\n${result.path}`;
  if (name === 'open_url' || name === 'browser_navigate') return `Открыл:\n${result.url}`;
  if (name === 'sftp_read' && result.truncated) {
    const first = result.offset + 1;
    const last = result.nextOffset ?? result.totalChars;
    const continuation = result.nextOffset === null ? '' : ' Следующее смещение: ' + result.nextOffset + '.';
    return `Файл ${result.path}. Фрагмент ${first}–${last} из ${result.totalChars} символов.${continuation}\n\n${result.content}`;
  }
  if (name === 'read_file' || name === 'sftp_read') {
    return `Файл ${result.path}:\n\n${result.content || ''}`;
  }
  if (name === 'run_terminal') {
    const head = result.shell
      ? `$ ${result.command}`
      : `$ ${[result.command, ...(result.args || [])].filter(Boolean).join(' ')}`;
    const code = result.exitCode != null && result.exitCode !== 0 ? ` (exit ${result.exitCode})` : '';
    const out = [result.stdout, result.stderr ? `stderr:\n${result.stderr}` : '']
      .filter(Boolean)
      .join('\n')
      .trim();
    return `${head}${code}\n${out.slice(0, 2400) || '(нет вывода)'}`;
  }
  if (name === 'exec_command' || name === 'write_stdin') {
    const head = name === 'exec_command' ? `$ ${result.command}` : `⌨ сессия ${result.session_id ?? ''}`.trim();
    const state = result.running ? ` (работает, session_id ${result.session_id})` : result.exit_code ? ` (exit ${result.exit_code})` : '';
    return `${head}${state}\n${String(result.output || '').slice(-2400) || '(нет вывода)'}`;
  }
  if (name === 'network_diagnostics') {
    const block = (title, value) =>
      value ? `\n[${title}]\n${String(value).trim()}` : '';
    return (
      `Сеть на этом компьютере (${result.os})\n` +
      (result.ipCheck ? `Проверка по IP: ${result.ipCheck}\n` : '') +
      (result.urlCheck ? `Запрос к сервису: ${result.urlCheck}\n` : '') +
      `IP-forwarding (раздаёт трафик): ${result.forwardingEnabled == null ? 'неизвестно' : result.forwardingEnabled ? 'ВКЛ' : 'выкл'}\n` +
      `Системный прокси: ${result.systemProxyEnabled == null ? 'неизвестно' : result.systemProxyEnabled ? 'ВКЛ' : 'выкл'}\n` +
      `VPN-интерфейсы: ${result.vpnInterfaces || 'нет'}\n` +
      `Внешний IP: ${result.externalIp || '(не определён)'}` +
      block('Проверка внешнего IP', result.probeError) +
      block('Адреса', result.activeAddresses) +
      block('Шлюз по умолчанию', result.defaultRoute) +
      block('Системный прокси', result.systemProxy) +
      block('Маршруты', result.routes) +
      block('DNS', result.dns) +
      block('VPN-подключения', result.vpnConnections) +
      block('NAT / pf', result.natRules) +
      block('Сетевые службы', result.networkServices) +
      block('Слушающие порты', result.listeningPorts) +
      block('Интерфейсы', result.interfaces) +
      block(`Ping ${result.ping?.target || 'внешнего узла'}`, result.ping?.result || result.pingGateway)
    );
  }
  if (name === 'app_diagnostics') {
    const block = (title, value) => (value ? `\n[${title}]\n${String(value).trim()}` : '');
    if (!result.found) {
      return (
        `Приложение «${result.query}» не найдено среди установленных (${result.installedAppsScanned} шт.)\n` +
        `${result.hint}` +
        block('Установленные приложения', (result.similarApps || []).join(', '))
      );
    }
    return (
      `Приложение ${result.appName} (${result.os})\n` +
      `Путь: ${result.appPath}\n` +
      `Версия: ${result.version || '?'} · bundle id: ${result.bundleId || '?'}\n` +
      `Сейчас запущено: ${result.running == null ? 'не удалось проверить' : result.running ? 'ДА' : 'НЕТ'}\n` +
      `Карантин Gatekeeper: ${result.quarantined ? 'ЕСТЬ (скачано из интернета, может не запускаться)' : 'нет'}` +
      block('Процессы', result.processes) +
      block('Отчёты о падениях', result.crashReports) +
      block('Проверка Gatekeeper', result.gatekeeper) +
      block('Подпись', result.signature) +
      block('Агенты launchctl', result.launchAgents) +
      block('Свежий системный лог (30 мин)', result.recentLog) +
      block('Свободно на диске', result.diskFree) +
      (result.otherMatches?.length
        ? `\n[Похожие приложения]\n${result.otherMatches.join(', ')}`
        : '')
    );
  }
  if (name === 'process_diagnostics') {
    const block = (title, value) => `\n[${title}]\n${value || '—'}`;
    return (
      `Процесс/служба «${result.query}»: ${result.running ? 'ЗАПУЩЕН' : 'не запущен'}` +
      block('Процессы', result.processes) +
      block('launchctl', result.launchctl) +
      block('Homebrew services', result.brewServices) +
      block('Исполняемый файл', result.executable)
    );
  }
  if (name === 'app_control') {
    if (!result.found) {
      return `${result.error || 'Приложение не найдено'}${
        result.similarApps?.length ? `\nПохожие: ${result.similarApps.slice(0, 12).join(', ')}` : ''
      }`;
    }
    if (process.platform === 'win32') {
      const description = result.action === 'quit' ? (result.running ? 'проверьте окно сохранения' : 'закрыто')
        : result.focused ? 'на переднем плане' : result.running ? 'запущено' : 'запрос запуска отправлен, проверьте win_apps';
      return result.appName + ' · ' + description;
    }
    let state;
    if (result.action === 'quit') {
      state = result.running === true ? 'процесс всё ещё работает' :
        result.running === false ? 'процесс не найден после закрытия' : 'закрытие не подтверждено';
    } else {
      state = result.running === true ? 'процесс запущен' :
        'запрос на открытие принят, запуск не подтверждён';
    }
    state = `${result.appName} · ${state}`;
    return `${state}.\n${result.appPath}${
      result.processes ? `\n${result.processes}` : ''
    }`;
  }
  const extra = toolsExtra.extraSummarize(name, result);
  if (extra != null) return extra;
  if (name === 'read_file' && result && typeof result.content === 'string') {
    return `Прочитано: ${result.path} · строк ${result.returnedLines ?? '?'} из ${result.totalLines ?? '?'}`;
  }
  if (name === 'run_terminal' && result?.background) {
    return `Фоновый процесс pid ${result.pid}${result.alive ? '' : ' (уже завершился)'}\n$ ${result.command}\nлог: ${result.logPath}\n${String(result.logHead || '').slice(0, 800)}`;
  }
  if (name === 'run_terminal' && result?.stopped) {
    return `Остановлен фоновый процесс pid ${result.stopped}\n$ ${result.command}`;
  }
  if (name === 'run_terminal' && result) {
    const head = result.shell ? `$ ${result.command}` : `$ ${[result.command, ...(result.args || [])].join(' ')}`;
    const out = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    const code = result.exitCode != null ? ` (exit ${result.exitCode})` : '';
    return `${head}${code}\n${out.slice(0, 2400) || '(нет вывода)'}`;
  }
  return JSON.stringify(result, null, 2);
}

module.exports = {
  hasPrBranches,
  HOME,
  DESKTOP,
  toolDefs,
  executeTool,
  buildDiff,
  permissionPrompt,
  summarizeToolResult,
  expandUserPath,
  assertAllowedPath,
  isReadOnlyToolCall,
  osLabel,
  assertReadablePath,
  walkFiles,
};
