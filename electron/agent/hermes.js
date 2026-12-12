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

function parseCommand(input) {
  if (!/^\/hermes(?:\s|$)/.test(input)) return null;
  const rest = input.slice(7).trim();
  if (commands.has(rest)) return { args: commands.get(rest) };
  const run = rest.match(/^(?:run|resume\s+([a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}))\s+([\s\S]+)$/);
  if (!run) return { help };
  const args = ['chat', '--query-file', '-', '--format', 'stream-json'];
  if (run[1]) args.push('--resume', run[1], '--in', '.');
  return { args, query: run[2] };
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
      return target;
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
      if (error) return reject(Error('Hermes не завершил команду. Проверьте настройку провайдера и состояние шлюза. Перед повтором проверьте /hermes sessions.'));
      try {
        if (command.query) {
          const last = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
          if (last.type !== 'result' || last.exit_code !== 0 || !last.text) throw Error('Нет итогового ответа Hermes.');
          const session = /^[a-zA-Z0-9_.-]+$/.test(last.session_id || '') ? '\n\nСессия Hermes · ' + last.session_id : '';
          return resolve(stripVTControlCharacters(last.text).slice(0, 50000) + session);
        }
        const info = stripVTControlCharacters(stdout).trim();
        resolve(info ? '~~~text\n' + info.slice(0, 24000).replace(/~~~/g, '—') + '\n~~~' : 'Hermes завершил команду без вывода.');
      } catch (err) { reject(err); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(command.query || '');
  });
}

async function hermesCommand(ctx, ask, locate = locateHermes, execute = invoke) {
  const command = parseCommand(String(ctx.text || '').trim());
  if (!command) return null;
  if (command.help) return help;
  if (ctx.toolProfile !== 'system' || !ctx.conversationId || ctx.conversationId.startsWith('cloud:') ||
      ctx.project?.type === 'ssh' || ctx.attachments?.length) throw Error('Используйте локальный текстовый чат Schai без вложений.');
  const file = await locate();
  const cwd = ctx.project?.path || os.homedir();
  ctx.signal?.throwIfAborted();
  const ok = await ask(ctx.win, {
    title: 'Запустить Hermes Agent?',
    detail: [file, cwd, command.args.join(' '),
      command.query ? 'Hermes сможет выполнять действия и обращаться к своему провайдеру по своим правилам. Остановка ожидания не гарантирует отмену в Hermes.' : 'Результат попадёт в историю этого чата.',
      command.query && command.query.slice(0, 800) + (command.query.length > 800 ? '…' : '')].filter(Boolean).join('\n'),
    dangerous: true, remember: false,
  });
  ctx.signal?.throwIfAborted();
  if (!ok) return 'Запуск Hermes отменён.';
  ctx.onEvent({ type: 'status', content: 'Ожидаю ответ Hermes Agent…' });
  return execute(file, command, cwd, ctx.signal);
}
module.exports = { hermesCommand, parseCommand };
