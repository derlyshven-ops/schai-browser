'use strict';

/**
 * Защита от выдуманных настроек в settings.json Cursor / VS Code (16.10.2026).
 * Модель уверенно вписывала несуществующие ключи (remote.SSH.serverEnv,
 * remote.SSH.serverInstallEnvironment…), правило в промпте не помогало.
 * Перед записью проверяем: новые ключи из пространства имён установленного расширения
 * (например, remote.SSH.*) должны быть объявлены в его package.json (contributes.configuration).
 * Ключи ядра редактора (editor.*, terminal.* …) расширения не объявляют — их не трогаем.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SETTINGS_RE = /(Cursor|Code|Code - Insiders|VSCodium)[\\/]User[\\/]settings\.json$/i;

function extensionDirs(settingsPath) {
  const home = os.homedir();
  const isCursor = /Cursor[\\/]User/i.test(settingsPath);
  const dirs = isCursor
    ? [path.join(home, '.cursor/extensions'), '/Applications/Cursor.app/Contents/Resources/app/extensions']
    : [path.join(home, '.vscode/extensions'), '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions'];
  return dirs.filter((d) => {
    try {
      return fs.statSync(d).isDirectory();
    } catch {
      return false;
    }
  });
}

const cache = new Map();
/** Все ключи настроек, объявленные расширениями. */
function declaredKeys(settingsPath) {
  const dirs = extensionDirs(settingsPath);
  const cacheKey = dirs.join('|');
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const keys = new Set();
  for (const dir of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      names = [];
    }
    for (const name of names) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, name, 'package.json'), 'utf8'));
        let conf = pkg?.contributes?.configuration;
        if (!conf) continue;
        if (!Array.isArray(conf)) conf = [conf];
        for (const c of conf) for (const k of Object.keys(c?.properties || {})) keys.add(k);
      } catch {
        /* битый или чужой package.json */
      }
    }
  }
  cache.set(cacheKey, keys);
  return keys;
}

/** Ключи верхнего уровня JSON с комментариями (без полного разбора: «"ключ":» на первом уровне). */
function topLevelKeys(text) {
  const keys = new Set();
  let depth = 0;
  let inStr = false;
  let strStart = -1;
  const src = String(text || '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (inStr) {
      if (c === '\\') i += 1;
      else if (c === '"') {
        inStr = false;
        if (depth === 1) {
          const rest = src.slice(i + 1).match(/^\s*:/);
          if (rest) keys.add(src.slice(strStart + 1, i));
        }
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    if (c === '"') {
      inStr = true;
      strStart = i;
    } else if (c === '{' || c === '[') depth += 1;
    else if (c === '}' || c === ']') depth -= 1;
  }
  return keys;
}

/**
 * Бросает понятную ошибку, если в новой версии settings.json появились ключи, которых нет
 * у расширения с таким же префиксом. Модель получает список настоящих похожих ключей.
 */
function assertKnownSettings(filePath, before, after) {
  if (!SETTINGS_RE.test(String(filePath || ''))) return;
  const declared = declaredKeys(filePath);
  if (!declared.size) return;
  const prev = topLevelKeys(before);
  const added = [...topLevelKeys(after)].filter((k) => !prev.has(k));
  const bad = [];
  for (const key of added) {
    if (declared.has(key)) continue;
    const parts = key.split('.');
    // Префикс из двух частей (remote.SSH, python.analysis…), иначе из одной.
    const prefix = parts.length > 2 ? `${parts[0]}.${parts[1]}.` : `${parts[0]}.`;
    const family = [...declared].filter((k) => k.startsWith(prefix));
    if (family.length) bad.push({ key, family });
  }
  if (!bad.length) return;
  // Весь список ключей этого расширения (обычно 20–60) — модель сама выберет подходящий.
  const lines = bad.map(({ key, family }) => `«${key}» — такой настройки нет. Все настоящие ключи ${key.split('.').slice(0, 2).join('.')}.*: ${family.slice(0, 80).join(', ')}`);
  throw new Error(
    `Правка отклонена: выдуманная настройка.\n${lines.join('\n')}\n` +
      'Выбери настоящий ключ (описание — в package.json расширения, contributes.configuration) и повтори правку.'
  );
}

/** JSON с комментариями и висячими запятыми → объект (как читает Cursor/VS Code). */
function parseJsonc(text) {
  let out = '';
  let inStr = false;
  const src = String(text || '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    const n = src[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += n || '';
        i += 1;
      } else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      out += '\n';
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1') || '{}');
}

function localPortOpen(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = require('net').connect({ host: '127.0.0.1', port: Number(port) });
    const done = (v) => {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** Хосты из ~/.ssh/config, у которых есть RemoteForward на этот удалённый порт. */
function hostsWithRemoteForward(port) {
  try {
    const txt = fs.readFileSync(path.join(os.homedir(), '.ssh/config'), 'utf8');
    const out = [];
    let cur = [];
    for (const line of txt.split('\n')) {
      const h = line.match(/^\s*Host\s+(.+)$/i);
      if (h) {
        cur = h[1].trim().split(/\s+/).filter((x) => !/[*?]/.test(x));
        continue;
      }
      const f = line.match(/^\s*RemoteForward\s+(?:[\w.:[\]]*:)?(\d+)\s+\S+/i);
      if (f && f[1] === String(port)) out.push(...cur);
    }
    return [...new Set(out)];
  } catch {
    return [];
  }
}

/** Хосты из ~/.ssh/config (для предупреждения «настройка применится ко всем»). */
function sshHosts() {
  try {
    const txt = fs.readFileSync(path.join(os.homedir(), '.ssh/config'), 'utf8');
    return [...txt.matchAll(/^\s*Host\s+(.+)$/gim)].flatMap((m) => m[1].trim().split(/\s+/)).filter((h) => !/[*?]/.test(h));
  } catch {
    return [];
  }
}

/**
 * Проверки смысла правки settings.json (16.10.2026, задача владельца про прокси для Cursor):
 *  — локальный прокси (http.proxy и т.п.) на порт, который на этом компьютере никто не слушает, — ОШИБКА:
 *    программа на Mac потеряет интернет (порт обратного проброса существует только на сервере);
 *  — настройки «строкой для всех хостов» (remote.SSH.httpProxy …) — ПРЕДУПРЕЖДЕНИЕ со списком хостов.
 * Возвращает список предупреждений для результата инструмента.
 */
async function checkSettingsSanity(filePath, before, after) {
  if (!SETTINGS_RE.test(String(filePath || ''))) return [];
  let prevObj = {};
  let nextObj = {};
  try {
    prevObj = parseJsonc(before);
  } catch {
    prevObj = {};
  }
  try {
    nextObj = parseJsonc(after);
  } catch (e) {
    throw new Error(`Правка отклонена: после неё settings.json не читается (${e.message}). Проверь запятые и скобки.`);
  }
  const warnings = [];
  const changed = Object.keys(nextObj).filter((k) => JSON.stringify(nextObj[k]) !== JSON.stringify(prevObj[k]));
  for (const key of changed) {
    const val = nextObj[key];
    // 1) Локальный прокси этого компьютера.
    if (!key.startsWith('remote.') && /proxy$/i.test(key) && typeof val === 'string') {
      const m = val.match(/^[a-z0-9]+:\/\/(?:127\.0\.0\.1|localhost):(\d+)/i);
      if (m && !(await localPortOpen(m[1]))) {
        throw new Error(
          `Правка отклонена: «${key}» = ${val} — на этом компьютере порт ${m[1]} никто не слушает, ` +
            'программа на нём потеряет интернет. Порт обратного проброса (RemoteForward) существует только на СЕРВЕРЕ — ' +
            'для удалённой стороны используй настройки удалённого доступа (например, remote.SSH.httpProxy для нужного хоста).'
        );
      }
    }
    // 2) «Строкой — ко всем хостам»: если порт прокси проброшен не у всех хостов — отказ с готовым значением.
    if (key.startsWith('remote.SSH.') && typeof val === 'string' && /proxy/i.test(key) && !/noProxy/i.test(key)) {
      const port = (val.match(/:(\d+)\/?$/) || [])[1];
      const withFwd = port ? hostsWithRemoteForward(port) : [];
      const others = sshHosts().filter((h) => !withFwd.includes(h));
      if (port && withFwd.length && others.length) {
        const obj = Object.fromEntries(withFwd.map((h) => [h, val]));
        throw new Error(
          `Правка отклонена: «${key}» строкой применится ко ВСЕМ SSH-хостам, а порт ${port} проброшен только у ${withFwd.join(', ')} — ` +
            `у ${others.join(', ')} загрузка сервера Cursor сломается. Укажи объект: "${key}": ${JSON.stringify(obj)}`
        );
      }
      if (port && !withFwd.length) warnings.push(`«${key}» = ${val}: ни у одного хоста в ~/.ssh/config нет RemoteForward ${port} — сначала пропиши проброс.`);
    }
  }
  return warnings;
}

module.exports = { assertKnownSettings, checkSettingsSanity, declaredKeys, topLevelKeys, parseJsonc };
