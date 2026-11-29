'use strict';

/**
 * Песочница macOS (Seatbelt / sandbox-exec) для команд агента в режиме «Авто».
 * Команда видит и читает всё, ходит в сеть, запускает приложения, но ПИШЕТ только в папку
 * проекта, временные папки и кэши сборщиков. .git/hooks, .git/config и .schai — только чтение
 * (иначе команда могла бы подложить код, который потом выполнится вне песочницы).
 * Если команде нужно больше — агент повторяет её с sandbox:false, и пользователь подтверждает.
 *
 * The approach is adapted from OpenAI Codex (https://github.com/openai/codex),
 * codex-rs/sandboxing/src/seatbelt.rs and denial.rs: the "workspace-write" policy with
 * writable roots passed as -D parameters, protected metadata paths inside writable roots,
 * /usr/bin/sandbox-exec only from its fixed path, keyword-based denial detection.
 * Copyright 2025 OpenAI. Licensed under the Apache License, Version 2.0
 * (see electron/THIRD_PARTY_NOTICES.md). Modified by Schai: allow-by-default profile with a write
 * allowlist (Codex starts from deny-default) so osascript/open/defaults keep working, package
 * manager caches as writable roots, Russian messages.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const PROTECTED_NAMES = ['.git/hooks', '.git/config', '.schai'];

const HOME = os.homedir();
const CACHE_DIRS = [
  'Library/Caches',
  'Library/Developer/Xcode/DerivedData',
  'Library/pnpm',
  '.cache',
  '.npm',
  '.yarn',
  '.pnpm-store',
  '.bun/install/cache',
  '.node-gyp',
  '.cargo/registry',
  '.cargo/git',
  'go/pkg/mod',
  '.gradle/caches',
  '.m2/repository',
  '.cocoapods',
].map((d) => path.join(HOME, d));

function available() {
  return process.platform === 'darwin' && fs.existsSync(SANDBOX_EXEC);
}

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** Папки проекта, куда можно писать. Домашнюю папку и / целиком не открываем. */
function writableRoots(dirs = []) {
  const out = new Set();
  const add = (p) => {
    if (!p) return;
    const r = real(p);
    if (r === '/' || r === real(HOME) || r === path.dirname(real(HOME))) return;
    out.add(r);
  };
  for (const d of dirs) add(d);
  add(os.tmpdir());
  add('/private/tmp');
  add('/private/var/folders');
  for (const d of CACHE_DIRS) add(d);
  return [...out];
}

function regexEsc(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '\\"');
}

/** Профиль SBPL: всё разрешено, кроме записи вне writable roots и в защищённые пути. */
function buildProfile(roots, projectDirs = []) {
  const params = [];
  const allow = roots.map((r, i) => {
    params.push([`WRITABLE_ROOT_${i}`, r]);
    return `(subpath (param "WRITABLE_ROOT_${i}"))`;
  });
  const lines = [
    '(version 1)',
    '(allow default)',
    // Запись: только /dev (null, tty) и writable roots.
    `(deny file-write* (require-not (require-any (subpath "/dev") ${allow.join(' ')})))`,
  ];
  for (const dir of projectDirs.map(real)) {
    for (const name of PROTECTED_NAMES) {
      lines.push(`(deny file-write* (regex #"^${regexEsc(path.join(dir, name))}(/.*)?$"))`);
    }
  }
  // Как в Codex: эти fcntl меняют файл через дескриптор «только чтение» в обход file-write*.
  lines.push('(deny system-fcntl (fcntl-command 80 110))');
  return { profile: lines.join('\n'), params };
}

/**
 * Обернуть запуск: { file, args } для execFile/spawn.
 * opts: { projectDirs: [workspace, project] }
 */
function wrap(file, args, opts = {}) {
  const projectDirs = (opts.projectDirs || []).filter(Boolean);
  const { profile, params } = buildProfile(writableRoots(projectDirs), projectDirs);
  return {
    file: SANDBOX_EXEC,
    args: ['-p', profile, ...params.map(([k, v]) => `-D${k}=${v}`), '--', file, ...args],
  };
}

const DENIAL_RE = /operation not permitted|read-only file system|sandbox|failed to write file|permission denied/i;

/** Похоже, что команду остановила песочница (как is_likely_sandbox_denied в Codex). */
function likelyDenied(exitCode, output) {
  if (exitCode === 0 || exitCode == null) return false;
  if ([2, 126, 127].includes(Number(exitCode)) && !/operation not permitted/i.test(output)) return false;
  return DENIAL_RE.test(String(output || ''));
}

const DENIAL_NOTE =
  'Похоже, команду остановила песочница «Авто»: без подтверждения команды пишут только в папку проекта, ' +
  'временные папки и кэши. Если запись вне проекта действительно нужна (brew, глобальная установка, ' +
  '~/Library, конфиги), повтори тот же run_terminal с sandbox:false и коротким reason — пользователь подтвердит.';

module.exports = { available, wrap, buildProfile, writableRoots, likelyDenied, DENIAL_NOTE, SANDBOX_EXEC, PROTECTED_NAMES };
