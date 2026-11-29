'use strict';

/**
 * Detect "create a project / site / app" intents and salvage code dumped in chat
 * into real write_file / apply_composer tool calls.
 */

function looksLikeRemoteRequest(text) {
  return /(?:\bssh\b|по\s*ssh|на\s+сервер|на\s+vps|на\s+хосте|удалённ|удаленн|remote\s+host|на\s+машине)/i.test(
    String(text || '')
  );
}

function looksLikeLocalRequest(text) {
  return /(?:локальн|на\s+комп|на\s+пк|на\s+диск|workspace|рабоч(ий|ем)\s+стол|desktop|в\s+папк|у\s+меня\s+на)/i.test(
    String(text || '')
  );
}

function looksLikeBuildRequest(text) {
  const t = String(text || '');
  if (
    /(?:создай|сделай|напиши|собери|накинь|сгенер|разверн|подними|запусти).{0,80}(?:сайт|лендинг|одностранич|landing|webpage|web\s*page|html|проект|приложен|папк|folder|repo|репозитор|сервис|api|бот|скрипт|страниц)/i.test(
      t
    )
  ) {
    return true;
  }
  if (
    /(?:сайт|лендинг|одностранич|landing|проект|приложен).{0,40}(?:создай|сделай|напиши|собери)/i.test(t)
  ) {
    return true;
  }
  if (/(?:vite|next\.?js|react|vue|nuxt|express|fastapi|flask|django)/i.test(t) && /(?:создай|сделай|scaffold|init)/i.test(t)) {
    return true;
  }
  return false;
}

/** User wants an existing landing/one-pager finished, checked, or opened locally. */
function looksLikeFinishLanding(text) {
  const t = String(text || '');
  // "сделай/создай/собери … одностраничник" is a BUILD intent — not finish.
  if (looksLikeBuildRequest(t)) return false;
  if (
    /(?:доделай|почини|закончи|заверши|проверь|открой|запусти|подними|покажи).{0,60}(?:одностранич|лендинг|landing|сайт|schai-project|index\.html)/i.test(
      t
    )
  ) {
    return true;
  }
  if (
    /(?:одностранич|лендинг|landing|schai-project).{0,40}(?:доделай|почини|запусти|открой|локальн|сделай)/i.test(
      t
    )
  ) {
    return true;
  }
  if (
    /ничего не происходит|не работает|нет результата|отказывается|запрещён/.test(t) &&
    /(?:сайт|лендинг|одностранич|проект|schai)/i.test(t)
  ) {
    return true;
  }
  // Short follow-ups in the same thread
  if (/^(доделай|почини|запусти|открой локалк|продолжи|ещё раз|снова)\b/i.test(t.trim())) {
    return true;
  }
  return false;
}

function projectSlugFromText(text) {
  const raw = String(text || '');
  const named =
    raw.match(
      /(?:папк[уи]|проект|сайт|лендинг|приложение)\s+[«"]?([A-Za-zА-Яа-яёЁ0-9._-]{2,48})[»"]?/i
    ) || raw.match(/[«"]([A-Za-zА-Яа-яёЁ0-9._-]{2,48})[»"]/);
  let slug = named?.[1] || 'schai-project';
  slug = String(slug)
    .trim()
    .replace(/[^\w.\-а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!slug || /^(сайт|лендинг|проект|папку|папка|файл)$/i.test(slug)) slug = 'schai-project';
  // Prefer ASCII folder names on Windows
  if (/[а-яё]/i.test(slug)) slug = 'schai-project';
  return slug;
}

/**
 * Models sometimes dump JSON-escaped blobs (`\\n`, `\\\"`) inside fences.
 * Detect and turn them into real multiline text before writing to disk.
 */
function normalizeEscapedContent(content) {
  let s = String(content ?? '');
  if (!s) return s;
  if (s.startsWith('"') && s.endsWith('"') && /\\n/.test(s)) {
    try {
      s = JSON.parse(s);
    } catch {
      /* keep */
    }
  }
  const realNl = (s.match(/\n/g) || []).length;
  const escNl = (s.match(/\\n/g) || []).length;
  if (escNl >= 3 && escNl > realNl) {
    s = s
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\\\/g, '\\');
  }
  return s;
}

function defaultNameForFence(lang, index, used) {
  const l = String(lang || '').toLowerCase();
  const candidates = {
    html: ['index.html'],
    htm: ['index.html'],
    css: ['styles.css', 'style.css'],
    js: ['script.js', 'app.js', 'main.js'],
    javascript: ['script.js', 'app.js'],
    mjs: ['main.mjs'],
    ts: ['main.ts', 'index.ts'],
    tsx: ['App.tsx', 'index.tsx'],
    jsx: ['App.jsx', 'index.jsx'],
    json: ['package.json', 'data.json'],
    py: ['main.py', 'app.py'],
    python: ['main.py', 'app.py'],
    md: ['README.md'],
    markdown: ['README.md'],
    sh: ['run.sh'],
    bash: ['run.sh'],
    txt: [`notes-${index + 1}.txt`],
  };
  const list = candidates[l] || [`file-${index + 1}.txt`];
  for (const name of list) {
    if (!used.has(name)) return name;
  }
  return `${list[0].replace(/(\.[^.]+)$/, `-${index + 1}$1`)}`;
}

/**
 * Pull fenced code blocks (and bare HTML documents) out of an assistant reply.
 * Returns [{ path, content }] relative to a project folder.
 */
function extractProjectFilesFromReply(assistantText, userText = '') {
  const text = String(assistantText || '');
  if (!text.trim()) return [];
  const used = new Set();
  const files = [];
  const slug = projectSlugFromText(userText);

  const fenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
  let m;
  let i = 0;
  while ((m = fenceRe.exec(text)) !== null) {
    const meta = String(m[1] || '').trim();
    let content = normalizeEscapedContent(String(m[2] || '')).replace(/\s+$/, '\n');
    if (!content.trim()) continue;
    // Skip mid-document HTML fragments (would truncate a good file on disk).
    if (isTruncatedHtmlFragment(content)) continue;
    let fileName = '';
    // ```index.html or ```html path=src/index.html
    const pathEq = meta.match(/(?:path|file)\s*=\s*([^\s]+)/i);
    if (pathEq) fileName = pathEq[1];
    else if (/^[\w./\\-]+\.\w{1,12}$/i.test(meta)) fileName = meta.replace(/\\/g, '/');
    else {
      const lang = meta.split(/\s+/)[0] || '';
      fileName = defaultNameForFence(lang, i, used);
    }
    fileName = fileName.replace(/^(\.\/)+/, '').replace(/\\/g, '/');
    if (!fileName || fileName.includes('..')) {
      fileName = defaultNameForFence('txt', i, used);
    }
    used.add(fileName.split('/').pop());
    files.push({ path: `${slug}/${fileName}`, content });
    i += 1;
  }

  if (!files.length && /<!DOCTYPE\s+html|<html[\s>]/i.test(text)) {
    const start = text.search(/<!DOCTYPE\s+html|<html[\s>]/i);
    let html = text.slice(start);
    const end = html.search(/<\/html>/i);
    if (end >= 0) html = html.slice(0, end + 7);
    html = normalizeEscapedContent(html.trim());
    if (!isTruncatedHtmlFragment(html)) {
      files.push({
        path: `${slug}/index.html`,
        content: html + '\n',
      });
    }
  }

  return files.map((f) => ({
    ...f,
    content: normalizeEscapedContent(f.content),
  }));
}

/** Reject half-written HTML (often starts at </style> or cuts mid-tag). */
function isTruncatedHtmlFragment(content) {
  const s = String(content || '').trim();
  if (!s) return true;
  if (/^\\?n?\s*<\\?\/?(?:style|head|body|header|section|div|main)\b/i.test(s)) {
    if (!/<!DOCTYPE\s+html|<html[\s>]/i.test(s)) return true;
  }
  if (/<\/?(?:html|body|style|section|div)\b/i.test(s)) {
    if (!/<\/html>/i.test(s)) return true;
    if (/<[a-z][^>]*$/i.test(s.split(/\n/).pop() || '')) return true;
  }
  return false;
}

/**
 * Guard against model overwriting a good page with a mid-stream fragment.
 * Cursor-like: never silently destroy a complete HTML file.
 */
function wouldCorruptExistingHtml(before, after) {
  const prev = String(before || '');
  const next = String(after || '');
  if (!prev || !next) return false;
  const prevHtml = /<\/html>/i.test(prev) && /<html[\s>]/i.test(prev);
  if (!prevHtml) return false;
  if (isTruncatedHtmlFragment(next)) return true;
  if (!/<\/html>/i.test(next)) return true;
  // Sudden shrink (>35%) of a complete document → almost always a bad rewrite.
  if (next.length < prev.length * 0.65) return true;
  return false;
}

function buildIntentNudge(userText, { afterList = false } = {}) {
  const remote = looksLikeRemoteRequest(userText);
  const local = looksLikeLocalRequest(userText);
  const slug = projectSlugFromText(userText);
  if (remote && !local) {
    return (
      'Пользователь хочет результат НА СЕРВЕРЕ/SSH. ' +
      '1) Если ещё нет списка хостов — tool ssh_list. ' +
      '2) Если hostId неясен — коротко спроси: «На каком SSH-хосте создать?» и ЖДИ ответа (обычный текст, без кода). ' +
      '3) Когда hostId известен — создавай через sftp_write / ssh_exec (mkdir), НЕ пиши код в чат. ' +
      'Ответь ТОЛЬКО JSON tool или одним коротким вопросом.'
    );
  }
  if (!remote && !local && looksLikeBuildRequest(userText)) {
    return (
      'Нужно СОЗДАТЬ проект на диске, а не код в чате. ' +
      'Сначала коротко спроси ОДНИМ предложением: «Сделать локально в workspace или на SSH?» — ' +
      'ЕСЛИ пользователь уже сказал «локально/на компе/на сервере», не спрашивай. ' +
      'Иначе если очевидно локально — сразу write_file/apply_composer в папку ' +
      `"${slug}/" внутри workspace. ` +
      'Не вставляй полный HTML/CSS/JS в ответ — только tool JSON. ' +
      (afterList
        ? `Workspace уже известен — пиши файлы в "${slug}/". `
        : 'Можно начать с list_folder path=workspace. ') +
      'Ответь ТОЛЬКО JSON {"tool":"...","args":{...}}.'
    );
  }
  return (
    'Нужен вызов tool на диске. НЕ пиши код проекта в чат. ' +
    `Создай файлы через write_file или apply_composer в папку "${slug}/" (workspace). ` +
    'Для веба после записи — serve_folder path=<папка> (локальный HTTP) и/или open_path. ' +
    'Ответь ТОЛЬКО JSON {"tool":"...","args":{...}}.'
  );
}

module.exports = {
  looksLikeRemoteRequest,
  looksLikeLocalRequest,
  looksLikeBuildRequest,
  looksLikeFinishLanding,
  projectSlugFromText,
  extractProjectFilesFromReply,
  buildIntentNudge,
  normalizeEscapedContent,
  isTruncatedHtmlFragment,
  wouldCorruptExistingHtml,
};
