'use strict';

/**
 * Интерактивные команды агента: exec_command запускает процесс и ждёт вывод yield_time_ms;
 * если процесс ещё жив — отдаёт session_id, дальше write_stdin пишет ввод (ответы мастеру
 * установки, строки в REPL, Ctrl-C) и забирает новый вывод.
 *
 * The tool design (exec_command / write_stdin, yield-time windows, session ids, output since
 * the last read, head+tail truncation) is adapted from OpenAI Codex
 * (https://github.com/openai/codex), codex-rs/core/src/unified_exec and
 * codex-rs/core/src/tools/handlers/shell_spec.rs. Copyright 2025 OpenAI. Licensed under the
 * Apache License, Version 2.0 (see electron/THIRD_PARTY_NOTICES.md). Modified by Schai: JavaScript
 * implementation; a PTY comes from a tiny Python helper (no native modules) when tty:true.
 */

const fs = require('fs');
const { spawn } = require('child_process');

const MIN_YIELD_MS = 250;
const MAX_YIELD_MS = 30000;
const DEFAULT_EXEC_YIELD_MS = 10000;
const DEFAULT_POLL_YIELD_MS = 5000;
const MAX_POLL_YIELD_MS = 120000;
const MAX_SESSIONS = 16;
const MAX_OUTPUT_CHARS = 12000;
const BUFFER_CHARS = 400000;
const IDLE_KILL_MS = 30 * 60 * 1000;

// PTY без нативных модулей: pty.fork + перекачка stdin/stdout, выход с кодом дочернего процесса.
const PTY_HELPER = [
  'import os, pty, sys, select, fcntl, termios, struct',
  'pid, fd = pty.fork()',
  'if pid == 0:',
  '    os.execvp(sys.argv[1], sys.argv[1:])',
  'try:',
  '    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 200, 0, 0))',
  'except Exception:',
  '    pass',
  'inp, out = sys.stdin.fileno(), sys.stdout.fileno()',
  'fds = [fd, inp]',
  'def drain():',
  '    try:',
  '        while select.select([fd], [], [], 0.05)[0]:',
  '            d = os.read(fd, 65536)',
  '            if not d: break',
  '            os.write(out, d)',
  '    except OSError:',
  '        pass',
  'while True:',
  '    try:',
  '        r = select.select(fds, [], [], 0.2)[0]',
  '    except InterruptedError:',
  '        continue',
  '    if fd in r:',
  '        try:',
  '            d = os.read(fd, 65536)',
  '        except OSError:',
  '            d = b""',
  '        if not d: break',
  '        os.write(out, d)',
  '    if inp in r:',
  '        d = os.read(inp, 65536)',
  '        if d: os.write(fd, d)',
  '        else: fds.remove(inp)',
  '    p, st = os.waitpid(pid, os.WNOHANG)',
  '    if p:',
  '        drain()',
  '        sys.exit(os.waitstatus_to_exitcode(st))',
  '_, st = os.waitpid(pid, 0)',
  'sys.exit(os.waitstatus_to_exitcode(st))',
].join('\n');

const PYTHONS = [
  '/Library/Developer/CommandLineTools/usr/bin/python3',
  '/Applications/Xcode.app/Contents/Developer/usr/bin/python3',
  '/opt/homebrew/bin/python3',
  '/usr/local/bin/python3',
];

let seq = 1000;
/** @type {Map<number, any>} */
const sessions = new Map();

function ptyPython() {
  if (process.platform === 'win32') return null;
  return PYTHONS.find((p) => fs.existsSync(p)) || null;
}

function clampYield(ms, def, max = MAX_YIELD_MS) {
  const n = Number(ms);
  return Math.min(Math.max(Number.isFinite(n) && n > 0 ? n : def, MIN_YIELD_MS), max);
}

function stripAnsi(s) {
  return String(s)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][A-Z0-9]/g, '')
    .replace(/\x1b[=>78]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]*\r(?!\n)/g, '') // строка прогресса, переписанная через \r — оставляем последнюю версию
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
}

/** Голова и хвост, середина вырезана (как truncation в Codex). */
function truncateMiddle(text, max = MAX_OUTPUT_CHARS) {
  if (text.length <= max) return { text, truncated: false };
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return {
    text: `${text.slice(0, head)}\n…[вырезано ${text.length - max} символов]…\n${text.slice(-tail)}`,
    truncated: true,
  };
}

function reap() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (!s.alive && now - s.endedAt > 10 * 60 * 1000) sessions.delete(id);
    else if (s.alive && now - s.lastActive > IDLE_KILL_MS) kill(id);
  }
}

/**
 * Запустить команду. run: { file, args } — уже обёрнутая (песочница) команда; tty — через PTY-помощник.
 * Возвращает объект сессии (без ожидания).
 */
function start({ command, cwd, tty = false, wrap = (file, args) => ({ file, args }), sandboxed = false }) {
  reap();
  const alive = [...sessions.values()].filter((s) => s.alive);
  if (alive.length >= MAX_SESSIONS) {
    throw new Error(`Открыто уже ${MAX_SESSIONS} сессий — заверши ненужные (write_stdin с chars "\\u0003" или дождись выхода)`);
  }
  const win = process.platform === 'win32';
  let {file,args} = require('./pty').shell(command);
  let usedTty = win && tty;
  const py = !win && tty ? ptyPython() : null;
  if (py) {
    args = ['-c', PTY_HELPER, file, ...args];
    file = py;
    usedTty = true;
  }
  const run = wrap(file, args);
  const child = win && tty ? require('./pty').sessionChild(cwd,command) : spawn(run.file, run.args, {
    windowsHide:true,
    cwd,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, TERM: usedTty ? 'dumb' : process.env.TERM || 'dumb', FORCE_COLOR: '0', NO_COLOR: '1', PYTHONUNBUFFERED: '1' },
  });
  const id = (seq += 1);
  const s = {
    id,
    command,
    cwd,
    child,
    tty: usedTty,
    sandboxed,
    alive: true,
    exitCode: null,
    buffer: '',
    readPos: 0,
    dropped: 0,
    startedAt: Date.now(),
    lastActive: Date.now(),
    endedAt: 0,
    waiters: new Set(),
  };
  const onData = (buf) => {
    s.buffer += buf.toString('utf8');
    if (s.buffer.length > BUFFER_CHARS) {
      const cut = s.buffer.length - BUFFER_CHARS;
      s.buffer = s.buffer.slice(cut);
      s.readPos = Math.max(0, s.readPos - cut);
      s.dropped += cut;
    }
    for (const w of s.waiters) w('data');
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.stdin.on('error', () => {});
  child.on('error', (err) => {
    s.buffer += `\n[не удалось запустить: ${err.message}]\n`;
  });
  child.on('close', (code, signal) => {
    s.alive = false;
    s.exitCode = code ?? (signal ? 128 : null);
    s.endedAt = Date.now();
    for (const w of s.waiters) w('exit');
  });
  sessions.set(id, s);
  if (tty && !usedTty) s.note = 'PTY недоступен (нет python3 из Command Line Tools) — запущено через обычные каналы.';
  return s;
}

/** Ждать вывода: до выхода процесса или окончания окна yieldMs. */
function waitFor(s, yieldMs) {
  if (!s.alive) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, yieldMs);
    function done() {
      clearTimeout(timer);
      s.waiters.delete(onEvent);
      resolve();
    }
    function onEvent(kind) {
      if (kind === 'exit') done();
    }
    s.waiters.add(onEvent);
  });
}

function collect(s, startedWaitAt) {
  const raw = s.buffer.slice(s.readPos);
  s.readPos = s.buffer.length;
  s.lastActive = Date.now();
  const { text, truncated } = truncateMiddle(stripAnsi(raw));
  const res = {
    session_id: s.id,
    ...(s.alive ? { running: true } : { exit_code: s.exitCode, running: false }),
    wall_time_s: Math.round((Date.now() - startedWaitAt) / 100) / 10,
    output: text,
    ...(truncated ? { truncated: true } : {}),
    ...(s.tty ? { tty: true } : {}),
    ...(s.sandboxed ? { sandbox: 'workspace-write' } : {}),
    ...(s.note ? { note: s.note } : {}),
  };
  if (!s.alive) setTimeout(() => sessions.delete(s.id), 60000).unref?.();
  return res;
}

async function exec(opts, yieldMs) {
  const s = start(opts);
  const t0 = Date.now();
  await waitFor(s, clampYield(yieldMs, DEFAULT_EXEC_YIELD_MS));
  return { command: s.command, cwd: s.cwd, ...collect(s, t0) };
}

function get(id) {
  const s = sessions.get(Number(id));
  if (!s) throw new Error(`Сессия ${id} не найдена или уже закрыта — запусти команду заново через exec_command`);
  return s;
}

/** Управляющие последовательности словами: «ctrl-c», «enter» — модели иногда пишут так. */
function decodeChars(chars) {
  const c = String(chars ?? '');
  const named = { 'ctrl-c': '\u0003', '^c': '\u0003', 'ctrl-d': '\u0004', '^d': '\u0004', enter: '\n', '\\n': '\n' };
  const key = c.trim().toLowerCase();
  if (named[key]) return named[key];
  return c;
}

async function write(id, chars, yieldMs) {
  const s = get(id);
  const data = decodeChars(chars);
  const t0 = Date.now();
  if (data) {
    if (!s.alive) return { ...collect(s, t0), note: 'Процесс уже завершился — ввод не отправлен.' };
    // Ctrl-C в режиме без PTY: терминала нет, поэтому шлём SIGINT группе процессов.
    if (data === '\u0003' && !s.tty) {
      try {
        process.platform==='win32' ? s.child.kill() : process.kill(-s.child.pid, 'SIGINT');
      } catch {
        /* уже вышел */
      }
    } else {
      s.child.stdin.write(data);
      if (data === '\u0004' && !s.tty) s.child.stdin.end();
    }
  }
  await waitFor(s, data ? clampYield(yieldMs, MIN_YIELD_MS) : clampYield(yieldMs, DEFAULT_POLL_YIELD_MS, MAX_POLL_YIELD_MS));
  return collect(s, t0);
}

function kill(id) {
  const s = sessions.get(Number(id));
  if (!s || !s.alive) return false;
  try {
    process.platform==='win32' ? s.child.kill() : process.kill(-s.child.pid, 'SIGTERM');
  } catch {
    try {
      s.child.kill('SIGTERM');
    } catch {
      /* уже вышел */
    }
  }
  return true;
}

function killAll() {
  for (const id of sessions.keys()) kill(id);
}

function list() {
  return [...sessions.values()].map((s) => ({ session_id: s.id, command: s.command, running: s.alive, exit_code: s.exitCode, sandboxed: s.sandboxed }));
}

process.once('exit', killAll);

module.exports = { exec, write, kill, killAll, list, get, stripAnsi, truncateMiddle, ptyPython };
