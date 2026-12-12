'use strict';

// Only the local chat's explicit slash command can use this adapter. It is never an LLM tool.
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { stripVTControlCharacters } = require('node:util');

const commands = new Map([
  ['version', ['--version']], ['skills', ['skills', 'list']], ['sessions', ['sessions', 'list']],
  ['cron', ['cron', 'list']], ['gateway', ['gateway', 'status']],
]);
const help = [
  '**Hermes Agent** · отдельная установка и настройки Hermes на этом компьютере.',
  '• /hermes run задача — передать текст новой сессии',
  '• /hermes resume ID задача — продолжить сессию',
  '• /hermes sessions — история сессий',
  '• /hermes skills — установленные навыки',
  '• /hermes cron — задачи по расписанию',
  '• /hermes gateway — состояние шлюза',
  '• /hermes version — проверка установки',
  'Запросы обрабатывает провайдер Hermes. Ответ остаётся в истории чата Schai. Остановка ожидания в Schai может оставить задачу активной в Hermes.',
].join('\n\n');

const dshHelp = [
  '**DeepSeek Harness** · нужен установленный dsh и настроенный профиль headless.',
  '• /dsh run задача — начать задачу в открытой локальной папке',
  '• /dsh resume ID задача — продолжить задачу в той же папке',
  '• /dsh version — проверить установку',
  'Задачи выполняются с настройками модели и правами профиля dsh. Ответ попадает в историю Schai.',
].join('\n\n');

function parseCommand(input) {
  const match = input.match(/^\/(hermes|dsh)(?:\s|$)/);
  if (!match) return null;
  const dsh = match[1] === 'dsh';
  const rest = input.slice(match[0].length).trim();
  const name = dsh ? 'DeepSeek Harness' : 'Hermes';
  if (commands.has(rest) && (!dsh || rest === 'version')) return { name, dsh, args: commands.get(rest) };
  const run = rest.match(/^(?:run|resume\s+([a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}))\s+([\s\S]+)$/);
  if (!run) return { help: dsh ? dshHelp : help };
  const args = dsh ? ['--profile', 'headless', '--json'] : ['chat', '--query-file', '-', '--format', 'stream-json'];
  if (run[1]) args.push(...(dsh ? ['--session-id', run[1]] : ['--resume', run[1], '--in', '.']));
  return { name, dsh, args, query: run[2] };
}

async function locateDsh() {
  const win = process.platform === 'win32';
  const nodeDirs = win
    ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs')]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  const dirs = win
    ? [path.join(process.env.APPDATA || '', 'npm'), ...nodeDirs]
    : [path.join(os.homedir(), '.local/bin'), ...nodeDirs];
  const candidates = [process.env.SCHAI_DSH_BIN, ...dirs.map(dir => path.join(dir,
    win ? 'node_modules/@deepseek-ai/dsh/lib/bin.js' : 'dsh'))];
  for (const file of candidates) {
    if (!file || !path.isAbsolute(file) || file.startsWith('\\\\')) continue;
    try {
      const script = await fs.realpath(file);
      if (!(await fs.stat(script)).isFile()) continue;
      if (/\.m?js$/i.test(script)) {
        const nodes = [process.env.SCHAI_NODE_BIN, ...nodeDirs.map(dir => path.join(dir, win ? 'node.exe' : 'node'))];
        for (const node of nodes) {
          if (!node || !path.isAbsolute(node) || (win && (!/\.exe$/i.test(node) || node.startsWith('\\\\')))) continue;
          try {
            await fs.access(node, constants.X_OK);
            return [await fs.realpath(node), script];
          } catch { /* next Node installation */ }
        }
      } else if (!win || /\.exe$/i.test(script)) {
        await fs.access(script, constants.X_OK);
        return [script];
      }
    } catch { /* next installation */ }
  }
  throw Error('Не найден dsh. Установите @deepseek-ai/dsh и Node.js 24.9+. Для нестандартной установки укажите SCHAI_DSH_BIN и SCHAI_NODE_BIN.');
}

async function locateHermes() {
  const win = process.platform === 'win32';
  const home = os.homedir();
  const base = process.env.HERMES_HOME || (win && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'hermes') : path.join(home, '.hermes'));
  const dirs = [
    ...['venv', '.venv'].map(v => path.join(base, 'hermes-agent', v, win ? 'Scripts' : 'bin')),
    path.join(home, '.local', 'bin'),
    ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
  ];
  // No workspace, current-directory or shell lookup.
  const candidates = dirs.map(dir => path.join(dir, win ? 'hermes.exe' : 'hermes'));
  if (process.env.SCHAI_HERMES_BIN) candidates.unshift(process.env.SCHAI_HERMES_BIN);
  for (const file of candidates) {
    if (!path.isAbsolute(file) || (win && (!/\.exe$/i.test(file) || file.startsWith('\\\\')))) continue;
    try {
      const target = await fs.realpath(file);
      if (!(await fs.stat(target)).isFile()) continue;
      await fs.access(target, constants.X_OK);
      return [target];
    } catch { /* next installation */ }
  }
  throw Error('Hermes Agent не найден. Установите и настройте Hermes Agent или укажите абсолютный путь в SCHAI_HERMES_BIN.');
}

function invoke(file, command, cwd, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, command.args, {
      cwd, signal, shell: false, windowsHide: true, timeout: command.query ? 600000 : 30000,
      maxBuffer: 4 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1', PYTHONUTF8: '1' },
    }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error && command.dsh) return reject(Error('DeepSeek Harness не завершил задачу. Проверьте Node.js, профиль headless, ключ провайдера и папку сессии.'));
      if (error) return reject(Error('Hermes не завершил команду. Проверьте настройку провайдера и состояние шлюза. Перед повтором проверьте /hermes sessions.'));
      try {
        if (command.query) {
          const last = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
          const success = command.dsh ? last.type === 'final' && last.reason?.kind === 'completed'
            : last.type === 'result' && last.exit_code === 0;
          if (!success || !last.text) throw Error('Нет итогового ответа ' + command.name + '.');
          const id = command.dsh ? last.sessionId : last.session_id;
          const session = /^[a-zA-Z0-9_.-]+$/.test(id || '') ? '\n\nСессия ' + command.name + ' · ' + id : '';
          return resolve(stripVTControlCharacters(last.text).slice(0, 50000) + session);
        }
        const info = stripVTControlCharacters(stdout).trim();
        resolve(info ? '~~~text\n' + info.slice(0, 24000).replace(/~~~/g, '—') + '\n~~~' : command.name + ' завершил команду без вывода.');
      } catch (err) { reject(err); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(command.query || '');
  });
}

async function runtimeCommand(ctx, ask, locate, execute = invoke) {
  const command = parseCommand(String(ctx.text || '').trim());
  if (!command) return null;
  if (command.help) return command.help;
  if (ctx.toolProfile !== 'system' || !ctx.conversationId || ctx.conversationId.startsWith('cloud:') ||
      ctx.project?.type === 'ssh' || ctx.attachments?.length) throw Error('Используйте локальный текстовый чат Schai без вложений.');
  if (command.dsh && command.query && !ctx.project?.path) throw Error('Откройте локальную папку проекта для DeepSeek Harness.');
  const [file, ...prefix] = await (locate || (command.dsh ? locateDsh : locateHermes))();
  command.args = [...prefix, ...command.args];
  const cwd = ctx.project?.path || os.homedir();
  ctx.signal?.throwIfAborted();
  const ok = await ask(ctx.win, {
    title: 'Запустить ' + command.name + '?',
    detail: [file, cwd, command.args.join(' '),
      command.query ? command.name + ' сможет выполнять действия и обращаться к своему провайдеру по своим правилам. Остановка ожидания не гарантирует отмену задачи.' : 'Результат попадёт в историю этого чата.',
      command.query && command.query.slice(0, 800) + (command.query.length > 800 ? '…' : '')].filter(Boolean).join('\n'),
    dangerous: true, remember: false,
  });
  ctx.signal?.throwIfAborted();
  if (!ok) return 'Запуск отменён.';
  ctx.onEvent({ type: 'status', content: 'Ожидаю ответ ' + command.name + '…' });
  return execute(file, command, cwd, ctx.signal);
}
module.exports = { runtimeCommand, parseCommand };
