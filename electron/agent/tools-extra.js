'use strict';

/**
 * Claude-Code-style tools that the original toolbox lacked:
 *   edit_file   — exact string replacement (Edit)
 *   glob_files  — file lookup by glob pattern (Glob)
 *   grep_files  — regex search in file contents (Grep)
 *   web_search  — schai.ru web-search skill (WebSearch)
 *   web_fetch   — fetch a URL and return readable text (WebFetch)
 *   todo_write  — visible task list for multi-step work (TodoWrite)
 *   ask_user    — one clarifying question, ends the turn (AskUserQuestion)
 *   apply_patch — multi-file patch (add/delete/update/move), from OpenAI Codex — see apply-patch.js
 *
 * tools.js owns path policy (allowed roots, ignore rules); it passes those
 * helpers in so this module never re-implements them.
 */

const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');

const MAX_GREP_FILES = 3000;
const MAX_GREP_HITS = 120;
const MAX_FETCH_CHARS = 16000;

function extraToolDefs() {
  return [
    {
      name: 'edit_file',
      description:
        'Точечная правка файла: заменить old_string на new_string. old_string должен встречаться ' +
        'в файле РОВНО один раз (добавь контекст — соседние строки), иначе replace_all=true. ' +
        'Для нового файла или полной перезаписи — write_file. Сначала read_file, потом edit_file. ' +
        'Конфиги с комментариями (settings.json Cursor/VS Code — это JSONC, ~/.ssh/config, .env, yaml) правь ТОЛЬКО так: ' +
        'json.loads/JSON.parse на них падают. Чтобы добавить ключ в JSONC, возьми в old_string первую строку «{» с соседней строкой и вставь новый ключ после «{».',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_string: { type: 'string', description: 'Точный фрагмент, который заменяем' },
          new_string: { type: 'string', description: 'На что заменяем' },
          replace_all: { type: 'boolean', description: 'Заменить все вхождения' },
        },
        required: ['path', 'old_string', 'new_string'],
      },
      risk: 'high',
      needsPermission: true,
      needsDiff: true,
    },
    {
      name: 'apply_patch',
      description:
        'Правка кода патчем — несколько мест и несколько файлов за один вызов (как в Codex). Всё или ничего: ' +
        'если хоть один блок не нашёлся, ни один файл не меняется. Формат (поле patch):\n' +
        '*** Begin Patch\n' +
        '*** Update File: src/app.js\n' +
        '@@ function load() {\n' +
        '   const a = 1;\n' +
        '-  return a;\n' +
        '+  return a + 1;\n' +
        '*** Add File: src/new.js\n' +
        '+строки нового файла, каждая с «+»\n' +
        '*** Delete File: src/old.js\n' +
        '*** End Patch\n' +
        'Правила: строки контекста начинаются с пробела, удаляемые с «-», новые с «+»; 3 строки контекста до и после ' +
        'изменения; «@@ строка» — якорь (функция/класс), если контекст неуникален; «*** Move to: путь» сразу после ' +
        'Update File — переименовать. Пути относительно workspace или абсолютные. Повторно читать файл после ' +
        'успешного патча не нужно. Для одной простой замены подходит и edit_file.',
      parameters: {
        type: 'object',
        properties: {
          patch: { type: 'string', description: 'Текст патча от «*** Begin Patch» до «*** End Patch»' },
        },
        required: ['patch'],
      },
      risk: 'high',
      needsPermission: true,
      needsDiff: true,
    },
    {
      name: 'glob_files',
      description:
        'Найти файлы по glob-шаблону (например "**/*.js", "src/**/*.{ts,tsx}", "*.md"). ' +
        'Отдаёт пути, отсортированные по дате изменения. Для поиска по содержимому — grep_files.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          path: { type: 'string', description: 'Папка поиска (по умолчанию workspace)' },
          limit: { type: 'number' },
        },
        required: ['pattern'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'grep_files',
      description:
        'Поиск по содержимому файлов регулярным выражением (как ripgrep). Отдаёт файл, строку ' +
        'и текст совпадения. glob — ограничить типы файлов ("*.js"). context — строк вокруг.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Регулярное выражение (JS синтаксис)' },
          path: { type: 'string', description: 'Папка или файл (по умолчанию workspace)' },
          glob: { type: 'string', description: 'Фильтр имён файлов, например "*.ts"' },
          ignore_case: { type: 'boolean' },
          context: { type: 'number', description: 'Строк контекста до/после (0–5)' },
          limit: { type: 'number' },
        },
        required: ['pattern'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'web_search',
      description:
        'Поиск в интернете (свежие факты, документация, новости, цены). Отдаёт заголовки, ссылки и ' +
        'фрагменты. Для чтения конкретной страницы — web_fetch.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number', description: 'Результатов (по умолчанию 8)' },
        },
        required: ['query'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'web_fetch',
      description:
        'Скачать страницу или API по URL и вернуть читаемый текст (HTML очищается от разметки, JSON — как есть). ' +
        'До 16 000 символов; для длинных страниц используй offset.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          offset: { type: 'number', description: 'Символов пропустить (для длинных страниц)' },
        },
        required: ['url'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'todo_write',
      description:
        'План задачи для пользователя: список шагов со статусами pending | in_progress | completed. ' +
        'Используй для задач из 3+ шагов: создай список в начале, обновляй по мере выполнения ' +
        '(передавай ВЕСЬ список целиком каждый раз). Ровно один шаг in_progress.',
      parameters: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string' },
                status: { type: 'string', description: 'pending | in_progress | completed' },
              },
              required: ['content', 'status'],
            },
          },
        },
        required: ['todos'],
      },
      risk: 'low',
      needsPermission: false,
    },
    {
      name: 'ask_user',
      description:
        'Задать пользователю ОДИН уточняющий вопрос и завершить ход (ответ придёт следующим сообщением). ' +
        'Только когда без ответа задачу сделать нельзя или действие необратимо и неочевидно. ' +
        'Не спрашивай то, что можно выяснить инструментами.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' }, description: 'Варианты ответа (опционально)' },
        },
        required: ['question'],
      },
      risk: 'low',
      needsPermission: false,
    },
  ];
}

const EXTRA_READ_ONLY = new Set(['glob_files', 'grep_files', 'web_search', 'web_fetch', 'todo_write', 'ask_user']);

/* ------------------------------------------------------------------ glob */

function globToRegExp(pattern) {
  let p = String(pattern || '').trim().replace(/\\/g, '/');
  if (!p) p = '**/*';
  // A bare name like "*.js" should match at any depth, as in Claude Code.
  if (!p.includes('/')) p = `**/${p}`;
  let re = '';
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        // "**/" → any number of directories (including none)
        if (p[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else if (ch === '{') {
      const end = p.indexOf('}', i);
      if (end > i) {
        const alts = p
          .slice(i + 1, end)
          .split(',')
          .map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&'));
        re += `(?:${alts.join('|')})`;
        i = end;
      } else re += '\\{';
    } else if (/[.+^$()|[\]\\]/.test(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(`^${re}$`, 'i');
}

async function globFiles(args, h) {
  const root = h.assertReadablePath(h.expandUserPath(args.path || 'workspace', h.workspace), h.workspace);
  const rules = h.loadIgnoreRules(h.workspace);
  const files = await h.walkFiles(root, rules, MAX_GREP_FILES);
  const re = globToRegExp(args.pattern);
  const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 500);
  const matched = [];
  for (const f of files) {
    const rel = path.relative(root, f).replace(/\\/g, '/');
    if (re.test(rel)) matched.push(f);
  }
  const withTime = await Promise.all(
    matched.map(async (f) => {
      try {
        const st = await fs.stat(f);
        return { path: f, mtime: st.mtimeMs, size: st.size };
      } catch {
        return { path: f, mtime: 0, size: 0 };
      }
    })
  );
  withTime.sort((a, b) => b.mtime - a.mtime);
  return {
    root,
    pattern: args.pattern,
    total: withTime.length,
    truncated: withTime.length > limit || files.length >= MAX_GREP_FILES,
    files: withTime.slice(0, limit).map((x) => x.path),
  };
}

/* ------------------------------------------------------------------ grep */

async function grepFiles(args, h) {
  const target = h.assertReadablePath(h.expandUserPath(args.path || 'workspace', h.workspace), h.workspace);
  const flags = args.ignore_case ? 'i' : '';
  let re;
  try {
    re = new RegExp(String(args.pattern || ''), flags);
  } catch (err) {
    throw new Error(`Некорректное регулярное выражение: ${err.message}`);
  }
  const ctxLines = Math.min(Math.max(Number(args.context) || 0, 0), 5);
  const limit = Math.min(Math.max(Number(args.limit) || 60, 1), MAX_GREP_HITS);
  const nameRe = args.glob ? globToRegExp(args.glob) : null;

  let files;
  const st = await fs.stat(target);
  if (st.isFile()) files = [target];
  else {
    const rules = h.loadIgnoreRules(h.workspace);
    files = await h.walkFiles(target, rules, MAX_GREP_FILES);
  }

  const hits = [];
  let scanned = 0;
  for (const f of files) {
    if (hits.length >= limit) break;
    const rel = path.relative(st.isFile() ? path.dirname(target) : target, f).replace(/\\/g, '/');
    if (nameRe && !nameRe.test(rel)) continue;
    let buf;
    try {
      const s = await fs.stat(f);
      if (s.size > 1024 * 1024) continue;
      buf = await fs.readFile(f);
    } catch {
      continue;
    }
    if (buf.subarray(0, 512).includes(0)) continue; // binary
    scanned += 1;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (!re.test(lines[i])) continue;
      const hit = { path: f, line: i + 1, text: lines[i].slice(0, 400) };
      if (ctxLines) {
        hit.before = lines.slice(Math.max(0, i - ctxLines), i).map((l) => l.slice(0, 400));
        hit.after = lines.slice(i + 1, i + 1 + ctxLines).map((l) => l.slice(0, 400));
      }
      hits.push(hit);
      if (hits.length >= limit) break;
    }
  }
  return {
    root: target,
    pattern: args.pattern,
    scannedFiles: scanned,
    hits,
    truncated: hits.length >= limit || files.length >= MAX_GREP_FILES,
  };
}

/* ------------------------------------------------------------------ edit */

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count += 1;
    idx += needle.length;
  }
  return count;
}

function normalizeNewlines(s) {
  return String(s || '').replace(/\r\n/g, '\n');
}

/** Конфиг проверяет сама программа (ssh -G, plutil, bash -n, YAML, JSON) — до записи. */
async function assertConfigAccepted(filePath, content) {
  const v = await require('./config-validate').validateLocalConfig(filePath, content);
  if (v && !v.ok) {
    throw new Error(
      `Правка не записана: ${v.tool} не принял ${filePath}.\n${v.output || ''}\n` +
        'Похоже на несуществующий параметр или ошибку синтаксиса. Проверь имя настройки (--help, man, web_search по документации) и повтори.'
    );
  }
}

async function editFile(args, h) {
  const filePath = h.assertAllowedPath(h.expandUserPath(args.path, h.workspace), h.workspace);
  if (!fsSync.existsSync(filePath)) {
    throw new Error(`Файл не найден: ${filePath}. Для нового файла используй write_file.`);
  }
  const oldStr = String(args.old_string ?? '');
  const newStr = String(args.new_string ?? '');
  if (!oldStr) throw new Error('old_string пустой — для полной записи используй write_file');
  if (oldStr === newStr) throw new Error('old_string и new_string совпадают — нечего менять');

  const raw = await fs.readFile(filePath, 'utf8');
  const crlf = raw.includes('\r\n');
  const text = normalizeNewlines(raw);
  const needle = normalizeNewlines(oldStr);
  const replacement = normalizeNewlines(newStr);

  const n = countOccurrences(text, needle);
  if (n === 0) {
    throw new Error(
      'old_string не найден в файле. Прочитай файл заново (read_file) и скопируй фрагмент точно, ' +
        'включая отступы.'
    );
  }
  if (n > 1 && !args.replace_all) {
    throw new Error(
      `old_string встречается ${n} раз. Добавь контекст, чтобы фрагмент был уникальным, или replace_all=true.`
    );
  }
  const next = args.replace_all ? text.split(needle).join(replacement) : text.replace(needle, () => replacement);
  // settings.json Cursor/VS Code: несуществующие ключи не пишем (модель их выдумывала).
  const guard = require('./settings-guard');
  guard.assertKnownSettings(filePath, text, next);
  await assertConfigAccepted(filePath, next);
  const warnings = await guard.checkSettingsSanity(filePath, text, next);
  await fs.writeFile(filePath, crlf ? next.replace(/\n/g, '\r\n') : next, 'utf8');
  const firstIdx = text.indexOf(needle);
  const line = text.slice(0, firstIdx).split('\n').length;
  return {
    path: filePath,
    replaced: args.replace_all ? n : 1,
    line,
    content: next,
    ...(warnings.length ? { warning: warnings.join('\n') } : {}),
  };
}

async function editDiff(args, h) {
  const filePath = h.assertAllowedPath(h.expandUserPath(args.path, h.workspace), h.workspace);
  let before = '';
  try {
    before = await fs.readFile(filePath, 'utf8');
  } catch {
    before = '';
  }
  const needle = normalizeNewlines(args.old_string || '');
  const idx = normalizeNewlines(before).indexOf(needle);
  const around = idx >= 0 ? normalizeNewlines(before).slice(Math.max(0, idx - 300), idx + needle.length + 300) : '';
  return {
    path: filePath,
    before: (around || String(args.old_string || '')).slice(0, 2000),
    after: (around
      ? around.replace(needle, normalizeNewlines(args.new_string || ''))
      : String(args.new_string || '')
    ).slice(0, 2000),
  };
}

/* ------------------------------------------------------------ apply_patch */

function patchText(args) {
  return String(args.patch ?? args.input ?? args.diff ?? args.text ?? args.content ?? '');
}

function planFromArgs(args, h) {
  const ap = require('./apply-patch');
  return ap.planPatch(patchText(args), {
    resolve: (p) => h.assertAllowedPath(h.expandUserPath(p, h.workspace), h.workspace),
    read: (abs) => {
      try {
        const st = fsSync.statSync(abs);
        if (st.isDirectory()) throw new Error(`${abs} — это папка, а не файл`);
        return fsSync.readFileSync(abs, 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },
  });
}

async function applyPatchTool(args, h) {
  const changes = planFromArgs(args, h);
  const guard = require('./settings-guard');
  const warnings = [];
  // Сначала все проверки, потом запись — чтобы не оставить проект наполовину изменённым.
  for (const c of changes) {
    if (c.after == null) continue;
    const dest = c.movePath || c.path;
    if (c.before != null) guard.assertKnownSettings(dest, c.before, c.after);
    await assertConfigAccepted(dest, c.after);
    if (c.before != null) warnings.push(...(await guard.checkSettingsSanity(dest, c.before, c.after)));
  }
  const done = [];
  for (const c of changes) {
    if (c.action === 'delete') {
      await fs.unlink(c.path);
    } else {
      const dest = c.movePath || c.path;
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, c.after, 'utf8');
      if (c.action === 'move') await fs.unlink(c.path);
    }
    done.push({ action: c.action, path: c.path, ...(c.movePath ? { movePath: c.movePath } : {}), added: c.added, removed: c.removed });
  }
  const last = changes[changes.length - 1];
  return {
    ok: true,
    files: done,
    paths: [...new Set(changes.map((c) => c.movePath || c.path))],
    path: last.movePath || last.path,
    contents: changes.filter((c) => c.after != null).map((c) => ({ path: c.movePath || c.path, content: c.after })),
    ...(warnings.length ? { warning: warnings.join('\n') } : {}),
  };
}

function patchDiff(args, h) {
  const ap = require('./apply-patch');
  const changes = planFromArgs(args, h);
  const label = { add: 'новый', delete: 'удалить', update: 'изменить', move: 'переименовать' };
  const text = changes
    .map((c) => {
      const head = `${label[c.action]}: ${c.path}${c.movePath ? ` → ${c.movePath}` : ''} (+${c.added} −${c.removed})`;
      if (c.action === 'delete') return head;
      return `${head}\n${ap.miniDiff(c.before || '', c.after, 2, 40)}`;
    })
    .join('\n\n');
  const first = changes.find((c) => c.after != null) || changes[0];
  return {
    path: changes.map((c) => c.movePath || c.path).join('\n'),
    before: String(first.before || '').slice(0, 2000),
    after: String(first.after || '').slice(0, 2000),
    patch: text.slice(0, 6000),
    files: changes.length,
  };
}

/* -------------------------------------------------------------------- web */

function htmlToText(html) {
  let s = String(html || '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer)[^>]*>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '• ');
  s = s.replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    const t = inner.replace(/<[^>]+>/g, '').trim();
    return t && /^https?:/i.test(href) && t.length < 80 ? `${t} (${href})` : t;
  });
  s = s.replace(/<[^>]+>/g, ' ');
  s = s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
  s = s.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

async function webFetch(args, h) {
  let url = String(args.url || '').trim();
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Некорректный URL');
  }
  if (/^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.)/.test(parsed.hostname) && !args.allowLocal) {
    // Local addresses are fine for the user's own dev servers (serve_folder).
    if (!/^(localhost|127\.0\.0\.1)$/.test(parsed.hostname)) {
      throw new Error('Локальные/приватные адреса недоступны для web_fetch');
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let res;
  try {
    res = await h.fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 SchaiAgent/1.0',
        Accept: 'text/html,application/json,text/plain,*/*',
        'Accept-Language': 'ru,en;q=0.8',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const type = String(res.headers.get('content-type') || '');
  const raw = await res.text();
  let text;
  if (/json/i.test(type) || /^\s*[[{]/.test(raw.slice(0, 20))) {
    try {
      text = JSON.stringify(JSON.parse(raw), null, 1);
    } catch {
      text = raw;
    }
  } else if (/html/i.test(type) || /<html|<body|<div/i.test(raw.slice(0, 2000))) {
    text = htmlToText(raw);
  } else text = raw;
  const offset = Math.max(0, Number(args.offset) || 0);
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return {
    url: res.url || url,
    status: res.status,
    contentType: type,
    title: titleMatch ? htmlToText(titleMatch[1]).slice(0, 200) : '',
    totalChars: text.length,
    offset,
    truncated: text.length > offset + MAX_FETCH_CHARS,
    text: text.slice(offset, offset + MAX_FETCH_CHARS),
  };
}

function formatSearchResults(data) {
  if (!data) return { results: [], text: '' };
  if (typeof data === 'string') return { results: [], text: data.slice(0, 8000) };
  const list = Array.isArray(data.results)
    ? data.results
    : Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.data)
        ? data.data
        : [];
  const results = list.slice(0, 12).map((r) => ({
    title: String(r.title || r.name || '').slice(0, 200),
    url: String(r.url || r.link || r.href || ''),
    snippet: String(r.snippet || r.description || r.content || r.text || '').slice(0, 500),
  }));
  const text =
    typeof data.text === 'string'
      ? data.text.slice(0, 8000)
      : typeof data.summary === 'string'
        ? data.summary.slice(0, 8000)
        : typeof data.answer === 'string'
          ? data.answer.slice(0, 8000)
          : '';
  return { results, text };
}

async function webSearch(args, h) {
  const query = String(args.query || '').trim();
  if (!query) throw new Error('Пустой запрос');
  const limit = Math.min(Math.max(Number(args.limit) || 8, 1), 15);
  const accessToken = await h.resolveSiteAccessToken();
  const data = await h.siteWebSearch({ query, accessToken, limit, signal: h.signal });
  const { results, text } = formatSearchResults(data);
  if (!results.length && !text) {
    return { query, results: [], text: '', note: 'Поиск не вернул результатов — попробуй другую формулировку или web_fetch.' };
  }
  return { query, results, text };
}

/* ------------------------------------------------------------- todo / ask */

function normalizeTodos(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr
    .map((t) => {
      if (typeof t === 'string') return { content: t.trim(), status: 'pending' };
      let status = String(t?.status || t?.state || 'pending').toLowerCase().replace(/[\s-]+/g, '_');
      if (/done|complete|finished|готово|выполнен/.test(status)) status = 'completed';
      else if (/progress|doing|active|current|в_работе|текущ/.test(status)) status = 'in_progress';
      else if (!['pending', 'in_progress', 'completed'].includes(status)) status = 'pending';
      if (t?.done === true || t?.completed === true) status = 'completed';
      return {
        content: String(t?.content || t?.title || t?.task || t?.text || t?.name || t?.step || '').trim(),
        status,
      };
    })
    .filter((t) => t.content)
    .slice(0, 30);
}

// Use the published DSH tool and event projection. Each invocation receives its own
// Schai session adapter, so simultaneous conversations never share mutable todo state.
let todoPlugin;
async function loadTodoPlugin() {
  const plugin=await import('@deepseek-ai/dsh-tool-todo');
  let tool,projection;
  await plugin.apply({
    tools:{register(t){tool=t;}},
    sessionProjections:{register(p){projection=p;}},
  },{allowParallelInProgress:true});
  return {tool,projection};
}
async function todoWrite(args, h) {
  const list =
    args.todos ?? args.items ?? args.tasks ?? args.steps ?? args.plan ?? args.list ?? (Array.isArray(args) ? args : null);
  const todos = normalizeTodos(list);
  if (!todos.length) throw new Error('Список todos пуст');
  todoPlugin ??= loadTodoPlugin();
  const {tool,projection}=await todoPlugin;
  const session={append(type,data){
    const items=projection.apply(projection.init(),{type,data});
    if (items) h.onEvent?.({type:'todo',todos:items});
  }};
  const result=await tool.execute({todos},{agent:{session}});
  return {ok:true,total:todos.length,completed:result.counts.completed,todos:result.todos};
}

function askUser(args) {
  const question = String(args.question || '').trim();
  if (!question) throw new Error('Пустой вопрос');
  const options = Array.isArray(args.options) ? args.options.map(String).filter(Boolean).slice(0, 6) : [];
  return { question, options, endsTurn: true };
}

/* ------------------------------------------------------------- dispatch */

async function executeExtraTool(name, args = {}, h = {}) {
  switch (name) {
    case 'edit_file':
      return editFile(args, h);
    case 'apply_patch':
      return applyPatchTool(args, h);
    case 'glob_files':
      return globFiles(args, h);
    case 'grep_files':
      return grepFiles(args, h);
    case 'web_search':
      return webSearch(args, h);
    case 'web_fetch':
      return webFetch(args, h);
    case 'todo_write':
      return todoWrite(args, h);
    case 'ask_user':
      return askUser(args);
    default:
      return undefined;
  }
}

function extraPermissionPrompt(name, args, diff) {
  if (name === 'apply_patch') {
    return {
      title: diff?.files > 1 ? `Schai хочет изменить файлы (${diff.files})` : 'Schai хочет изменить файл',
      detail: diff?.patch ? diff.patch.slice(0, 1500) : `Файлы:\n${diff?.path || ''}`,
      diff,
    };
  }
  if (name === 'edit_file') {
    return {
      title: 'Schai хочет изменить файл',
      detail: `Файл:\n${diff?.path || args.path}`,
      diff,
    };
  }
  return null;
}

function extraSummarize(name, result = {}) {
  switch (name) {
    case 'edit_file':
      return `Изменено: ${result.path} (строка ${result.line}, замен: ${result.replaced})${result.warning ? `\n⚠ ${result.warning}` : ''}`;
    case 'apply_patch': {
      const icon = { add: '＋', delete: '✕', update: '✎', move: '↪' };
      const list = (result.files || []).map(
        (f) => `${icon[f.action] || '✎'} ${f.path}${f.movePath ? ` → ${f.movePath}` : ''} (+${f.added} −${f.removed})`
      );
      return `Патч применён, файлов: ${list.length}\n${list.join('\n')}${result.warning ? `\n⚠ ${result.warning}` : ''}`;
    }
    case 'glob_files': {
      const list = (result.files || []).slice(0, 25).map((f) => `📄 ${f}`);
      return `Найдено файлов: ${result.total}${result.truncated ? '+' : ''}\n${list.join('\n')}`;
    }
    case 'grep_files': {
      const list = (result.hits || []).slice(0, 25).map((x) => `${x.path}:${x.line}: ${x.text.trim().slice(0, 120)}`);
      return `Совпадений: ${(result.hits || []).length}${result.truncated ? '+' : ''} в ${result.scannedFiles} файлах\n${list.join('\n')}`;
    }
    case 'web_search': {
      const list = (result.results || []).slice(0, 8).map((r, i) => `${i + 1}. ${r.title || r.url}\n   ${r.url}`);
      return `Поиск «${result.query}»\n${list.join('\n') || result.text?.slice(0, 600) || result.note || ''}`;
    }
    case 'web_fetch':
      return `${result.title || result.url} · ${result.status} · ${result.totalChars} симв.${result.truncated ? ' (частично)' : ''}`;
    case 'todo_write':
      return (result.todos || [])
        .map((t) => `${t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '▶' : '☐'} ${t.content}`)
        .join('\n');
    case 'ask_user':
      return result.question || '';
    default:
      return null;
  }
}

module.exports = {
  assertConfigAccepted,
  extraToolDefs,
  executeExtraTool,
  extraPermissionPrompt,
  extraSummarize,
  editDiff,
  patchDiff,
  globToRegExp,
  htmlToText,
  normalizeTodos,
  EXTRA_READ_ONLY,
  EXTRA_TOOL_NAMES: extraToolDefs().map((t) => t.name),
};
