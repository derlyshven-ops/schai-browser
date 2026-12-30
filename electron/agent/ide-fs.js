'use strict';

const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const { expandUserPath, DESKTOP, HOME } = require('./tools');

// Проводник окна агента: пользователь ходит по папкам сам, поэтому ему открыт весь
// домашний каталог, подключённые диски и программы (инструменты ИИ по-прежнему
// ограничены Рабочим столом, Документами, Загрузками и папкой проекта — см. tools.js).
function ideRoots(workspace) {
  const roots = [HOME, '/Volumes', '/Applications', '/tmp'];
  if (workspace) roots.push(path.resolve(workspace));
  return roots.map((r) => path.resolve(r));
}
function assertAllowedPath(targetPath, workspace) {
  const resolved = path.resolve(targetPath);
  const ok = ideRoots(workspace).some((root) => {
    const rel = path.relative(root, resolved);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
  if (!ok) throw new Error(`Проводник показывает только домашнюю папку, диски и программы. Запрос: ${resolved}`);
  return resolved;
}
const { getHost } = require('./ssh-store');
const { sftpList, sftpRead, sftpReadBuffer, sftpWrite, sshExec } = require('./ssh-client');

const IDE_MAX_BYTES = 5 * 1024 * 1024;

function looksBinaryBuffer(buf) {
  if (!buf || !buf.length) return false;
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  if (sample.includes(0)) return true;
  // Битые UTF-8 последовательности в начале — тоже двоичный файл.
  const text = sample.toString('utf8');
  let bad = 0;
  for (const ch of text) if (ch === '\uFFFD') bad += 1;
  return bad > 8 && bad / text.length > 0.02;
}

function withSshTrust(host, ctx) {
  return {
    ...host,
    userDataPath: ctx.userDataPath,
    win: ctx.win,
    noPrompt: !!ctx.noPrompt,
  };
}

async function listDir(dirPath, workspace) {
  let dir = assertAllowedPath(expandUserPath(dirPath || 'workspace', workspace), workspace);
  let note = '';
  // Папки больше нет (переименовали, удалили, отключили диск): вместо ошибки
  // поднимаемся к ближайшей существующей родительской папке (14.10.2026).
  for (let guard = 0; guard < 12; guard += 1) {
    try {
      const st = await fs.stat(dir);
      if (st.isDirectory()) break;
    } catch (_) {
      /* нет такой папки */
    }
    const parent = path.dirname(dir);
    if (!parent || parent === dir) break;
    if (!note) note = `Папки «${path.basename(dir)}» больше нет — показана ближайшая существующая.`;
    dir = parent;
  }
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const items = entries
    .map((e) => ({
      name: e.name,
      type: e.isDirectory() ? 'folder' : 'file',
      path: path.join(dir, e.name),
    }))
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      // Скрытые (с точкой) — после обычных, чтобы домашняя папка не начиналась с .cache
      const ha = a.name.startsWith('.');
      const hb = b.name.startsWith('.');
      if (ha !== hb) return ha ? 1 : -1;
      return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
    });
  return { path: dir, root: 'local', items, ...(note ? { note } : {}) };
}

async function readFile(filePath, workspace) {
  const resolved = assertAllowedPath(expandUserPath(filePath, workspace), workspace);
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) throw new Error('Это не файл');
  if (stat.size > IDE_MAX_BYTES) throw new Error('Файл слишком большой для IDE (лимит 5 МБ)');
  const buf = await fs.readFile(resolved);
  // Фото, PDF, Word и прочие двоичные файлы не показываем в редакторе кода как текст.
  if (looksBinaryBuffer(buf)) return { path: resolved, root: 'local', content: '', binary: true, size: stat.size };
  return { path: resolved, root: 'local', content: buf.toString('utf8'), size: stat.size };
}

async function writeFile(filePath, content, workspace) {
  const resolved = assertAllowedPath(expandUserPath(filePath, workspace), workspace);
  const text = String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') > IDE_MAX_BYTES) {
    throw new Error('Файл слишком большой для IDE (лимит 5 МБ)');
  }
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, text, 'utf8');
  return { path: resolved, root: 'local', ok: true };
}

async function sftpListDir(userDataPath, hostId, remotePath, ctx = {}) {
  const host = getHost(userDataPath, hostId);
  if (!host) throw new Error('SSH хост не найден');
  const target = String(remotePath || '.').trim() || '.';
  return sftpList(withSshTrust(host, { userDataPath, ...ctx }), target, ctx.signal);
}

async function sftpReadFile(userDataPath, hostId, remotePath, ctx = {}) {
  const host = getHost(userDataPath, hostId);
  if (!host) throw new Error('SSH хост не найден');
  return sftpRead(withSshTrust(host, { userDataPath, ...ctx }), String(remotePath || ''), {
    maxBytes: IDE_MAX_BYTES,
    maxChars: IDE_MAX_BYTES,
  });
}

/** Двоичный файл с сервера для просмотрщика (фото, PDF, видео до 60 МБ). */
async function sftpReadBinary(userDataPath, hostId, remotePath, ctx = {}) {
  const host = getHost(userDataPath, hostId);
  if (!host) throw new Error('SSH хост не найден');
  return sftpReadBuffer(withSshTrust(host, { userDataPath, ...ctx }), String(remotePath || ''), {
    maxBytes: 60 * 1024 * 1024,
  });
}

/** Пробное подключение для кружка «подключён / нет» в окне агента. */
function friendlySshError(err) {
  const msg = String(err?.message || err || '');
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return 'Адрес сервера не найден — проверьте поле «host / IP»';
  if (/All configured authentication methods failed|authentication/i.test(msg)) return 'Сервер не пустил: неверный пользователь, пароль или ключ';
  if (/ECONNREFUSED/i.test(msg)) return 'Сервер отказал в подключении — порт SSH закрыт или указан не тот';
  if (/ETIMEDOUT|Timed out|timeout|EHOSTUNREACH|ENETUNREACH/i.test(msg)) return 'Сервер не отвечает — нет сети, VPN или неверный адрес';
  if (/Host denied|verification failed|hostVerifier/i.test(msg)) return 'Ключ сервера не подтверждён — нажмите «Проверить» и доверьте ключу';
  if (/ключ не найден/i.test(msg)) return msg;
  return msg || 'Не удалось подключиться';
}

async function sshTest(userDataPath, hostId, ctx = {}) {
  const host = getHost(userDataPath, hostId);
  if (!host) return { ok: false, error: 'SSH хост не найден' };
  const t0 = Date.now();
  try {
    const r = await sshExec(withSshTrust(host, { userDataPath, ...ctx }), 'echo schai-ok', 15000);
    const ok = /schai-ok/.test(String(r?.stdout || r?.output || r || ''));
    return { ok, ms: Date.now() - t0, host: host.host, username: host.username, error: ok ? '' : 'Сервер ответил, но команда не выполнилась' };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, host: host.host, username: host.username, error: friendlySshError(err) };
  }
}

async function sftpWriteFile(userDataPath, hostId, remotePath, content, ctx = {}) {
  const host = getHost(userDataPath, hostId);
  if (!host) throw new Error('SSH хост не найден');
  const text = String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') > IDE_MAX_BYTES) {
    throw new Error('Файл слишком большой для IDE (лимит 5 МБ)');
  }
  return sftpWrite(withSshTrust(host, { userDataPath, ...ctx }), String(remotePath || ''), text);
}

function defaultWorkspace(workspace) {
  return workspace || DESKTOP;
}

function pathExists(target) {
  try {
    return fsSync.existsSync(target);
  } catch {
    return false;
  }
}

module.exports = {
  IDE_MAX_BYTES,
  listDir,
  readFile,
  writeFile,
  sftpListDir,
  sftpReadFile,
  sftpReadBinary,
  sshTest,
  sftpWriteFile,
  defaultWorkspace,
  pathExists,
};
