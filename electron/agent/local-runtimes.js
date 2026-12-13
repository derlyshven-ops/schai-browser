'use strict';

// Shared by the chat tool and backwards-compatible local commands.
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { stripVTControlCharacters } = require('node:util');

const commands = new Map([
  ['version', ['--version']], ['skills', ['skills', 'list']], ['sessions', ['sessions', 'list']],
  ['cron', ['cron', 'list']], ['gateway', ['gateway', 'status']],
]);
const help = [
  '**Hermes Agent** · встроенный модуль Schai GPT.',
  '• /hermes run задача — передать текст новой сессии',
  '• /hermes resume ID задача — продолжить сессию',
  '• /hermes sessions — история сессий',
  '• /hermes skills — установленные навыки',
  '• /hermes cron — задачи по расписанию',
  '• /hermes gateway — состояние шлюза',
  '• /hermes version — проверка установки',
  'Запросы обрабатывает выбранная модель Schai GPT. Ответ остаётся в истории чата Schai. Остановка ожидания в Schai может оставить задачу активной в Hermes.',
].join('\n\n');

const dshHelp = [
  '**DeepSeek Harness** · встроенный модуль Schai GPT.',
  '• /dsh run задача — начать задачу в открытой локальной папке',
  '• /dsh resume ID задача — продолжить задачу в той же папке',
  '• /dsh version — проверить установку',
  'Задачи выполняются внутри Schai с выбранной моделью. Ответ попадает в историю Schai.',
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

function invoke(file, command, cwd, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, command.args, {
      cwd, signal, shell: false, windowsHide: true, timeout: command.query ? 600000 : 30000,
      maxBuffer: 4 * 1024 * 1024, env: { ...(command.env || process.env), NO_COLOR: '1', PYTHONUTF8: '1' },
    }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error && command.dsh) return reject(Error('DeepSeek Harness не завершил задачу. Проверьте модель Schai и папку проекта.'));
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
  const id = command.dsh ? 'dsh' : 'hermes';
  const cwd = ctx.project?.path || os.homedir();
  ctx.signal?.throwIfAborted();
  const ok = await ask(ctx.win, {
    title: 'Разрешить дополнительный анализ в Schai GPT?',
    detail: [command.name, cwd,
      command.query ? command.name + ' может загрузить настройки проекта и передать контекст выбранной модели Schai. Разрешайте только для доверенного проекта.' : 'Результат попадёт в историю этого чата.',
      command.query && command.query.slice(0, 800) + (command.query.length > 800 ? '…' : '')].filter(Boolean).join('\n'),
    dangerous: true, remember: false,
  });
  ctx.signal?.throwIfAborted();
  if (!ok) return 'Запуск отменён.';
  ctx.onEvent({ type: 'status', content: 'Ожидаю ответ ' + command.name + '…' });
  const [file,...prefix] = locate ? await locate() : (await require('./bundled-engines').bundled(ctx.userDataPath))[id];
  command.args = [...prefix,...command.args];
  if (locate) return execute(file,command,cwd,ctx.signal);
  const hash = createHash('sha256').update(cwd+'\0'+ctx.conversationId).digest('hex').slice(0,20);
  const home = path.join(ctx.userDataPath,'agents',id,hash);
  await fs.mkdir(home,{recursive:true,mode:0o700});
  const bridge = command.query && await require('./engine-bridge').connect(home,
    ctx.modelRequest || ((messages,signal)=>require('./orchestrator').modelRequest(ctx.userDataPath,messages,signal)),ctx.signal);
  try {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name])=>
      /^(PATH|TERM|LANG|SystemRoot|WINDIR|TEMP|TMP|TMPDIR|COMSPEC|PATHEXT|LOCALAPPDATA|APPDATA|PROGRAMFILES|PROGRAMDATA|SYSTEMDRIVE)$/i.test(name)));
    command.env = {...clean,HOME:home,USERPROFILE:home,HERMES_HOME:home,DSH_HOME:home,...bridge?.env};
    return await execute(file,command,cwd,ctx.signal);
  } finally { bridge?.close(); }
}
module.exports = { runtimeCommand, parseCommand };
