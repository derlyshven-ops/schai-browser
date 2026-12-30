'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { app } = require('electron');
const { askPermission } = require('./permissions');

const BLOCKED_APPS = /^(?:ru\.schai\.desktop|com\.apple\.(?:Terminal|systempreferences|SystemSettings|SecurityAgent|keychainaccess|Passwords|loginwindow|ScriptEditor2)|com\.google\.Chrome|com\.apple\.Safari|com\.microsoft\.edgemac|org\.mozilla\.firefox)$/i;

function request(params, signal) {
  if (process.platform !== 'darwin') throw new Error('Управление приложениями доступно на macOS.');
  const program = app.isPackaged
    ? path.join(process.resourcesPath, 'schai-macos-ui')
    : path.join(__dirname, '../../build/schai-macos-ui');
  return new Promise((resolve, reject) => {
    const child = execFile(program, [], { timeout: 12_000, maxBuffer: 1024 * 1024, signal }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error) return reject(new Error(error.code === 'ENOENT'
        ? 'Компонент управления macOS отсутствует в сборке.'
        : 'Компонент управления macOS не ответил.'));
      try {
        const result = JSON.parse(stdout);
        if (result.error) throw new Error(result.error);
        resolve(result);
      } catch (reason) {
        reject(reason);
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(params));
  });
}

async function runMacUi(name, args, ctx) {
  const state = ctx.macUi ??= { apps: new Map(), refs: new Map(), approved: new Set() };
  function ensureAllowed() {
    ctx.signal?.throwIfAborted();
    if (state.denied) throw new Error('Пользователь запретил доступ к приложению. Задача остановлена.');
  }
  function deny(message) {
    state.denied = true;
    state.refs.clear();
    state.approved.clear();
    state.apps.clear();
    throw new Error(message);
  }
  ensureAllowed();
  if (name === 'mac_apps') {
    const { accessibility, apps } = await request({ action: 'list' }, ctx.signal);
    ensureAllowed();
    state.apps = new Map(apps.filter(({ bundleId }) => !BLOCKED_APPS.test(bundleId)).map((app) => [app.pid, app]));
    return { accessibility, apps: [...state.apps.values()] };
  }
  if (name === 'mac_snapshot') {
    const pid = Number(args.pid);
    const { accessibility, apps } = await request({ action: 'list' }, ctx.signal);
    ensureAllowed();
    const selected = state.apps.get(pid);
    if (!selected || !apps.some((app) => app.pid === pid && app.bundleId === selected.bundleId)) {
      throw new Error('Выберите запущенное приложение из mac_apps.');
    }
    if (!accessibility) throw new Error('Разрешите Schai в настройках macOS → Конфиденциальность и безопасность → Универсальный доступ.');
    if (!state.approved.has(pid)) {
      const allowed = await askPermission(ctx.win, {
        title: 'Schai хочет прочитать интерфейс приложения',
        detail: `Приложение: ${selected.name}. Видимый текст и элементы могут быть отправлены выбранной модели в рамках этой задачи.`,
        dangerous: true,
        remember: false,
      });
      ensureAllowed();
      if (!allowed) deny('Пользователь запретил чтение приложения.');
    }
    const { app: name, nodes } = await request({ action: 'snapshot', pid }, ctx.signal);
    ensureAllowed();
    state.approved.add(pid);
    state.refs.clear();
    return {
      app: name,
      pid,
      nodes: nodes.map(({ target, actions, value }) => {
        const ref = randomUUID().slice(0, 12);
        if (actions.length) state.refs.set(ref, { pid, target, actions, app: selected });
        return { ref, role: target.role, label: target.label, ...(value ? { value } : {}), actions };
      }),
    };
  }

  const entry = state.refs.get(args.ref);
  if (!entry?.actions.includes(args.action)) throw new Error('Нужен свежий ref и действие из mac_snapshot.');
  const allowed = await askPermission(ctx.win, {
    title: 'Schai хочет выполнить действие в приложении',
    detail: [entry.app.name, entry.target.label || entry.target.role,
      args.action === 'set_text' ? `Ввести текст: ${String(args.text || '').slice(0, 900)}${String(args.text || '').length > 900 ? '…' : ''}` : args.action === 'show_menu' ? 'Открыть меню' : 'Нажать'].join('\n'),
    dangerous: true,
    remember: false,
  });
  ensureAllowed();
  if (!allowed) deny('Пользователь запретил действие.');
  const { apps } = await request({ action: 'list' }, ctx.signal);
  ensureAllowed();
  if (state.refs.get(args.ref) !== entry) throw new Error('Снимок устарел. Вызовите mac_snapshot заново.');
  if (!apps.some((app) => app.pid === entry.pid && app.bundleId === entry.app.bundleId)) {
    throw new Error('Приложение закрыто. Вызовите mac_apps заново.');
  }
  state.refs.clear();
  return request({ action: args.action, pid: entry.pid, target: entry.target, text: args.text }, ctx.signal);
}

module.exports = { runMacUi };
