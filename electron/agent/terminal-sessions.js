'use strict';

const { spawn } = require('child_process');
const path = require('path');
const { EventEmitter } = require('events');

let seq = 1;
/** @type {Map<string, any>} */
const sessions = new Map();

function createSession({ cwd, shell } = {}) {
  const id = `term-${seq++}`;
  const workdir = cwd || process.env.USERPROFILE || process.cwd();
  const isWin = process.platform === 'win32';
  const cmd = shell || (isWin ? 'powershell.exe' : 'bash');
  const args = isWin
    ? ['-NoLogo', '-NoExit', '-Command', '-']
    : ['-i'];
  const child = spawn(cmd, args, {
    cwd: workdir,
    env: process.env,
    windowsHide: true,
  });
  const bus = new EventEmitter();
  const session = {
    id,
    cwd: workdir,
    child,
    bus,
    alive: true,
    buffer: '',
  };
  child.stdout.on('data', (buf) => {
    const text = buf.toString('utf8');
    session.buffer = (session.buffer + text).slice(-80000);
    bus.emit('data', text);
  });
  child.stderr.on('data', (buf) => {
    const text = buf.toString('utf8');
    session.buffer = (session.buffer + text).slice(-80000);
    bus.emit('data', text);
  });
  child.on('exit', (code) => {
    session.alive = false;
    bus.emit('exit', code);
  });
  sessions.set(id, session);
  return { id, cwd: workdir };
}

function writeSession(id, data) {
  const s = sessions.get(id);
  if (!s || !s.alive) throw new Error('Терминал закрыт');
  s.child.stdin.write(String(data ?? ''));
  return { ok: true };
}

function runCommand(id, command) {
  return writeSession(id, `${String(command || '').replace(/\r?\n$/, '')}\r\n`);
}

function killSession(id) {
  const s = sessions.get(id);
  if (!s) return { ok: true };
  try {
    s.child.kill();
  } catch {
    /* ignore */
  }
  sessions.delete(id);
  return { ok: true };
}

function getSession(id) {
  return sessions.get(id) || null;
}

function listSessions() {
  return [...sessions.values()].map((s) => ({
    id: s.id,
    cwd: s.cwd,
    alive: s.alive,
  }));
}

/** One-shot background command (for background agents). */
function runDetached(command, { cwd, onData, onExit } = {}) {
  const id = `job-${seq++}`;
  const isWin = process.platform === 'win32';
  const child = spawn(isWin ? 'powershell.exe' : 'bash', isWin
    ? ['-NoLogo', '-Command', command]
    : ['-lc', command], {
    cwd: cwd || process.cwd(),
    env: process.env,
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (b) => {
    const t = b.toString('utf8');
    output += t;
    onData?.(t);
  });
  child.stderr.on('data', (b) => {
    const t = b.toString('utf8');
    output += t;
    onData?.(t);
  });
  child.on('exit', (code) => onExit?.({ id, code, output }));
  return { id, child };
}

module.exports = {
  createSession,
  writeSession,
  runCommand,
  killSession,
  getSession,
  listSessions,
  runDetached,
};
