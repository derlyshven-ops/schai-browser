'use strict';

const { spawn } = require('child_process');
const { StringDecoder } = require('node:string_decoder');
const { EventEmitter } = require('events');

let seq = 1;
/** @type {Map<string, any>} */
const sessions = new Map();

function createSession({ cwd } = {}) {
  const workdir = cwd || process.env.USERPROFILE || process.cwd();
  return registerSession(workdir, require('./pty').interactive(workdir));
}

async function createSshSession({ userDataPath, hostId, win }) {
  const { getHost } = require('./ssh-store');
  const host = getHost(userDataPath, hostId);
  if (!host || !hostId || host.id !== hostId) throw Error('Выберите сохранённый SSH-сервер');
  const projects = require('./projects').listProjects(userDataPath);
  const matches = projects.projects.filter(p => p.type === 'ssh' && p.hostId === hostId);
  const project = matches.find(p => p.id === projects.activeId) || (matches.length === 1 ? matches[0] : null);
  const directory = project?.remotePath;
  const conn = await require('./ssh-client').connect({ ...host, userDataPath, win });
  const label = 'SSH · ' + host.username + '@' + host.host + ':' + host.port;
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let stream, finished = false, onExit;
    const timeout = setTimeout(() => finish(Error('Сервер не открыл SSH-терминал вовремя')), 15000);
    function finish(err, code) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      conn.end();
      if (onExit) onExit({ exitCode: code ?? 1 });
      else reject(err || Error('Соединение SSH закрыто'));
    }
    conn.once('error', finish);
    conn.once('close', () => finish());
    conn.shell({ term: 'xterm-256color', cols: 100, rows: 26 }, (err, channel) => {
      if (err) return finish(err);
      if (finished) return channel.close();
      clearTimeout(timeout);
      stream = channel;
      stream.on('error', finish);
      stream.on('close', code => finish(null, code));
      // Only absolute POSIX paths. Quote the path as one shell word and
      // close the shell if its project directory is unavailable.
      if (directory?.startsWith('/') && !/[\x00-\x1f\x7f]/.test(directory)) {
        stream.write("cd '" + directory.replace(/'/g, "'\\''") + "' || exit\r");
      }
      resolve(registerSession(label, {
        write: data => stream.write(data),
        resize: (cols, rows) => stream.setWindow(rows, cols, 0, 0),
        kill: () => { stream.close(); finish(null, 0); },
        onData: fn => {
          stream.on('data', chunk => fn(decoder.write(chunk)));
          stream.stderr.setEncoding('utf8').on('data', fn);
        },
        onExit: fn => { onExit = fn; },
      }, hostId));
    });
  });
}

function registerSession(workdir, child, hostId = null, privateClient = false) {
  const id = `term-${seq++}`;
  const bus = new EventEmitter();
  const session = {
    id,
    cwd: workdir,
    child,
    hostId,
    privateClient,
    bus,
    alive: true,
    buffer: '',
  };
  child.onData(text => {
    if (!privateClient) session.buffer = (session.buffer + text).slice(-80000);
    bus.emit('data', text);
  });
  child.onExit(({exitCode:code}) => {
    sessions.delete(id);
    session.alive = false;
    bus.emit('exit', code);
  });
  sessions.set(id, session);
  return { id, cwd: workdir };
}

function writeSession(id, data) {
  const s = sessions.get(id);
  if (!s || !s.alive) throw new Error('Терминал закрыт');
  s.child.write(String(data ?? ''));
  return { ok: true };
}

function runCommand(id, command) {
  return writeSession(id, `${String(command || '').replace(/\r?\n$/, '')}\r`);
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

// Let native PTY exit events run before Electron tears down its JS environment.
async function closeAllSessions() {
  const exits = [...sessions.values()].map(s => new Promise(resolve => {
    s.bus.once('exit', resolve);
    killSession(s.id);
  }));
  let timer;
  try {
    await Promise.race([
      Promise.all(exits),
      new Promise(resolve => { timer = setTimeout(resolve, 1500); }),
    ]);
  } finally { clearTimeout(timer); }
}

function getSession(id) {
  return sessions.get(id) || null;
}

function listSessions() {
  return [...sessions.values()].filter(s=>!s.privateClient).map((s) => ({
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
  resize(id, cols, rows) {
    if (Number.isInteger(cols) && Number.isInteger(rows) && cols>1 && cols<=500 && rows>0 && rows<=240)
      sessions.get(id)?.child.resize(cols,rows);
  },
  registerSession,
  createSession,
  createSshSession,
  writeSession,
  runCommand,
  killSession,
  closeAllSessions,
  getSession,
  listSessions,
  runDetached,
};
