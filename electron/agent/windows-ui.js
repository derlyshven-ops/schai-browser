'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');

function request(params, signal) {
  if (process.platform !== 'win32') throw new Error('Требуется Windows.');
  const { app } = require('electron');
  const dir = app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../build');
  return new Promise((resolve, reject) => {
    const child = execFile(path.join(dir, 'schai-windows-ui.exe'), [], {
      timeout: 15000, windowsHide: true, maxBuffer: 2 * 1024 * 1024, signal,
    }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error) return reject(new Error('Компонент Windows не ответил. Проверьте результат перед повторением.'));
      try {
        const result = JSON.parse(stdout);
        if (result.error) throw new Error(result.error);
        resolve(result);
      } catch (e) { reject(e); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(params));
  });
}

const labels = new Map([
  ['force_quit','Принудительно завершить зависшее приложение'], ['start', 'Запустить'], ['quit', 'Закрыть окно'], ['restart', 'Перезапустить'],
  ['focus', 'Вывести на передний план'], ['press', 'Нажать'], ['show_menu', 'Раскрыть меню'],
  ['set_text', 'Заменить текст'],
]);
const aliases = new Map([['блокнот', 'notepad'], ['калькулятор', 'calculatorapp'], ['paint', 'mspaint'],
  ['word', 'winword'], ['powerpoint', 'powerpnt']]);

// Check only the exact native element in the same window. Field labels and
// process IDs can coincide across multiple windows.
function verifyTextWrite(pending, window, nodes) {
  if (!pending || pending.identity !== window.identity) return;
  const matches = nodes.filter(node => node.target === pending.target);
  const status = matches.length !== 1 || typeof matches[0].value !== 'string'
    ? 'unverified'
    : matches[0].value === pending.text ? 'matched' : 'mismatch';
  return { status, label: pending.label };
}

function windowsController(send, ask) {
  return async function runWindowsUi(name, args, ctx) {
    const state = ctx.windowsUi ??= { windows: new Map(), approved: new Set(), refs: new Map(), generation: 0 };
    // Do not invalidate the generation or read an intermediate value during a write.
    if (state.writeInFlight) await state.writeInFlight;
    ctx.signal?.throwIfAborted();
    const invalidate = () => {
      state.refs.clear();
      return ++state.generation;
    };
    const checkCurrent = generation => {
      ctx.signal?.throwIfAborted();
      if (state.denied || state.generation !== generation) throw Error('Снимок устарел. Нужен свежий ref из win_snapshot.');
    };
    const call = params => {
      ctx.signal?.throwIfAborted();
      return send(params, ctx.signal);
    };
    async function confirm(title, detail) {
      ctx.signal?.throwIfAborted();
      const ok = await ask(ctx.win, { title, detail, dangerous: true, remember: false });
      ctx.signal?.throwIfAborted();
      if (!ok) {
        state.denied = true;
        state.pendingText = undefined;
        invalidate();
        throw new Error('Пользователь запретил действие в Windows. Остановитесь.');
      }
    }

    if (state.denied) throw Error('Доступ к приложениям запрещён до следующей задачи.');
    if (name === 'win_apps') {
      const generation = invalidate();
      const { apps } = await call({ action: 'list' });
      checkCurrent(generation);
      state.windows = new Map(apps.map(w => [randomUUID(), w]));
      if (state.pendingText && !apps.some(w => w.identity === state.pendingText.identity))
        state.pendingText = undefined;
      return { apps: [...state.windows].map(([windowId, w]) => ({ windowId, name: w.name, pid: w.pid, ...(w.hung?{hung:true}:{}) })) };
    }

    if (name === 'app_control') {
      const query = String(args.app || '').trim().replace(/\.exe$/i, '');
      const action = args.action || 'start';
      if (!query || !['start', 'focus', 'quit', 'restart', 'force_quit'].includes(action)) throw Error('Проверьте название и действие.');
      const generation = invalidate();
      const key = query.toLowerCase();
      const { apps } = await call({ action: 'list' });
      const matches = apps.filter(w => [key, aliases.get(key)].includes(w.name.toLowerCase()));
      const selected = args.windowId ? state.windows.get(args.windowId) : matches[0];
      if (args.windowId && (!selected || !matches.some(w => w.identity === selected.identity)))
        throw Error('Укажите имя процесса и актуальный windowId из win_apps.');
      if (!args.windowId && matches.length > 1) throw Error('Несколько окон. Выберите windowId из win_apps.');
      if (action==='force_quit' && (!args.windowId || !selected?.hung || !apps.find(w=>w.identity===selected.identity)?.hung))
        throw Error('Подтвердите зависание через win_apps и укажите windowId.');
      const op = action === 'start' && selected ? 'focus' : action;
      const appPath = selected?.path || (op === 'start' && (await call({ action: 'resolve', query })).path);
      if (!appPath) return { found: false, error: 'Приложение недоступно. Откройте его вручную и вызовите win_apps.' };
      await confirm(labels.get(op) + ' в Windows', appPath + (op==='force_quit'?'\nВсе окна процесса будут закрыты. Несохранённые данные будут потеряны.':'') + (selected ? '\nPID ' + selected.pid : ''));
      checkCurrent(generation);
      state.pendingText = undefined;
      const result = await call({ action: op, identity: selected?.identity, query, path: appPath });
      if (op === 'focus' && !result.focused) throw Error('Windows не разрешила вывести окно на передний план.');
      if (op === 'quit' && result.running) {
        throw Error('Завершение приложения не подтверждено. Проверьте, осталось ли окно открытым или появился запрос о сохранении.');
      }
      return { found: true, appName: selected?.name || query, action: op, ...result };
    }

    if (name === 'win_snapshot') {
      const generation = invalidate();
      const { windowId } = args;
      const w = state.windows.get(windowId);
      if (!w) throw Error('Выберите окно из win_apps.');
      if (!state.approved.has(w.identity)) {
        await confirm('Разрешить чтение окна Windows?', w.path + '\nPID ' + w.pid +
          '\nТекст и элементы этого окна могут быть отправлены выбранной модели в рамках этой задачи.');
      }
      checkCurrent(generation);
      const result = await call({ action: 'snapshot', identity: w.identity });
      checkCurrent(generation);
      state.approved.add(w.identity);
      const textVerification = verifyTextWrite(state.pendingText, w, result.nodes);
      if (textVerification) state.pendingText = undefined;
      return { app: w.name, pid: w.pid, windowId, truncated: result.truncated,
        ...(textVerification ? { textVerification } : {}), nodes: result.nodes.map(({ target, actions, role, label, value }) => {
        const ref = randomUUID();
        if (actions.length) state.refs.set(ref, { w, windowId, target, actions, role, label });
        return { ref, actions, role, label, ...(value ? { value } : {}) };
      }) };
    }

    const { action, text } = args;
    const entry = state.refs.get(args.ref);
    if (name !== 'win_action' || !entry?.actions.includes(action)) throw Error('Нужны свежий ref и действие из win_snapshot.');
    const generation = invalidate();
    if (action === 'set_text' && (typeof text !== 'string' || text.length > 1000 || text.includes('\0')))
      throw Error('Введите строку до 1000 символов.');
    const { w, windowId, target, role, label } = entry;
    await confirm('Schai хочет выполнить действие в Windows', [
      w.path, 'PID ' + w.pid, role + ' · ' + label, labels.get(action), action === 'set_text' ? JSON.stringify(text) : '',
    ].join('\n'));
    checkCurrent(generation);
    state.pendingText = undefined;
    let release;
    state.writeInFlight = new Promise(resolve => { release = resolve; });
    try {
      const result = await call({ action, identity: w.identity, target, ...(action === 'set_text' ? { text } : {}) });
      checkCurrent(generation);
      const needsVerification = action === 'set_text' && result.ok === true;
      if (needsVerification) state.pendingText = { identity: w.identity, target, text, label };
      return { app: w.name, pid: w.pid, windowId, ...result,
        ...(needsVerification ? { verificationRequired: true } : {}) };
    } finally {
      state.writeInFlight = undefined;
      release();
    }
  };
}

module.exports = { stats: signal=>request({action:'stats'},signal), runWindowsUi: windowsController(request, (...args) => require('./permissions').askPermission(...args)) };
