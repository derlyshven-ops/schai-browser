#!/usr/bin/env node
'use strict';
// Офлайн-проверка цикла системного агента (без вызова моделей и без токенов):
//  1) строка «куда иду» (intent) отправляется в окно перед инструментами;
//  2) повторный вызов инструмента чтения с теми же аргументами не выполняется заново;
//  3) самопроверка (stop hook) не чаще двух раз и не повторяет сделанное;
//  4) опасные шаги распознаются для режима «Авто».
//   node scripts/test-agent-loop.js
const path = require('path');
const { runAgentLoop } = require(path.join(__dirname, '../electron/agent/agent-loop.js'));
const { isDangerousStep } = require(path.join(__dirname, '../electron/agent/permissions.js'));

let failed = 0;
const check = (ok, label) => {
  console.log(`${ok ? '✅' : '❌'} ${label}`);
  if (!ok) failed += 1;
};

(async () => {
  const events = [];
  const executed = [];
  const call = (name, args) => `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;
  // Сценарий модели: сеть → та же сеть ещё раз → итог; stop hook просит повторить сеть, потом соглашается.
  const scripted = [
    `Сначала посмотрю, как устроена сеть на этом Mac.\n${call('network_diagnostics', {})}`,
    `Перепроверю сеть ещё раз.\n${call('network_diagnostics', {})}`,
    'Готово: прокси на Mac слушает 3128, туннель до сервера поднят.',
    'Готово: прокси на Mac слушает 3128, туннель до сервера поднят. Проверено.',
  ];
  let reviews = 0;
  const ctx = {
    text: 'Сделай прокси для Cursor через мой мак',
    history: [],
    toolProfile: 'system',
    userDataPath: require('os').tmpdir(),
    onEvent: (e) => events.push(e),
    signal: null,
  };
  await runAgentLoop(
    ctx,
    { classic: false, tokens: { access_token: 'x' }, modelInfo: { id: 'test', label: 'Test' }, config: { stream: false }, systemPrompt: 'sys', userText: ctx.text, history: [], environment: {} },
    {
      askModel: async () => ({ content: scripted.shift() || 'Готово.' }),
      runToolStep: async ({ step }) => {
        executed.push(step.tool);
        return { result: { ok: true, externalIp: '1.2.3.4', listening: ['3128'] }, tool: step.tool, args: step.args };
      },
      reviewCompletion: async () => {
        reviews += 1;
        if (reviews === 1) return { complete: false, reason: 'не проверен сервер', nextCalls: [{ name: 'network_diagnostics', args: {} }] };
        return { complete: true };
      },
      toolDefs: () => [{ name: 'network_diagnostics', parameters: [] }],
    }
  );
  const intents = events.filter((e) => e.type === 'intent').map((e) => e.content);
  check(intents.length >= 1 && /посмотрю/.test(intents[0]), `intent отправлен в окно: «${intents[0] || ''}»`);
  check(executed.filter((t) => t === 'network_diagnostics').length === 1, `network_diagnostics выполнен ${executed.filter((t) => t === 'network_diagnostics').length} раз (ожидалось 1 — повтор из кэша)`);
  const cachedStarts = events.filter((e) => e.type === 'tool_start' && /повтор/.test(String(e.label || ''))).length;
  check(cachedStarts >= 1, 'повторный вызов показан как «повтор — беру прошлый результат»');
  check(reviews <= 2, `самопроверок: ${reviews} (не больше 2)`);
  const final = events.filter((e) => e.type === 'assistant').pop();
  check(!!final && /Готово/.test(final.content), `финальный ответ: «${String(final?.content || '').slice(0, 60)}»`);

  // Другой клиент может обновить файл между двумя чтениями в одном запросе.
  {
    const calls = ['sftp_list', 'sftp_read', 'sftp_list', 'sftp_read'];
    const reads = [];
    const observations = [];
    await runAgentLoop(
      { ...ctx, text: 'Сравни два чтения удалённого отчёта', onEvent: () => {} },
      { classic: false, modelInfo: { id: 'test', label: 'Test' }, config: { stream: false }, systemPrompt: 'sys' },
      {
        askModel: async ({ messages }) => {
          observations.push(JSON.stringify(messages.at(-1)));
          const name = calls.shift();
          const path = name === 'sftp_list' ? '/tmp/orders' : '/tmp/orders/report.txt';
          return { content: name ? call(name, { hostId: 'fixture', path }) : 'Сравнил отчёты.' };
        },
        runToolStep: async ({ step }) => {
          reads.push(step.tool);
          const result = step.tool === 'sftp_read'
            ? { content: reads.length === 2 ? 'Ожидает оплаты' : 'Оплачен' }
            : { items: [{ name: 'report.txt', bytes: reads.length === 1 ? 15 : 28 }] };
          return { ...step, result };
        },
      },
    );
    check(reads.join(',') === 'sftp_list,sftp_read,sftp_list,sftp_read', 'повторное чтение SFTP обращается к серверу');
    check(observations.some(o => o.includes('Оплачен')) && observations.some(o => o.includes('28')),
      'модель получила новый статус и размер удалённого файла');
  }

  // Регрессия 0.45.181: на просьбу «сделай» модель сразу отвечает текстом без инструментов —
  // самопроверка обязана сработать и запустить реальные шаги, а не отдать пересказ пользователю.
  {
    const ev2 = [];
    const ran2 = [];
    const script2 = [
      'Схема обычно такая: на Mac крутится локальный прокси, а на сервере нужен обратный туннель. Сделай так-то и так-то.',
      'Готово: туннель поднят, сервер ходит через Mac.',
    ];
    let reviews2 = 0;
    const ctx2 = { text: 'У меня Cursor не хочет работать через SSH, сделай прокси через мой мак', history: [], toolProfile: 'system', userDataPath: require('os').tmpdir(), onEvent: (e) => ev2.push(e), signal: null };
    await runAgentLoop(
      ctx2,
      { classic: false, tokens: { access_token: 'x' }, modelInfo: { id: 'test', label: 'Test' }, config: { stream: false }, systemPrompt: 'sys', userText: ctx2.text, history: [], environment: {} },
      {
        askModel: async () => ({ content: script2.shift() || 'Готово.' }),
        runToolStep: async ({ step }) => {
          ran2.push(step.tool);
          return { result: { ok: true }, tool: step.tool, args: step.args };
        },
        reviewCompletion: async () => {
          reviews2 += 1;
          if (reviews2 === 1) return { complete: false, reason: 'инструкция вместо действия', nextCalls: [{ name: 'network_diagnostics', args: {} }] };
          return { complete: true };
        },
        toolDefs: () => [{ name: 'network_diagnostics', parameters: [] }],
      }
    );
    check(reviews2 >= 1, `ответ без инструментов проверен самопроверкой (${reviews2} раз)`);
    check(ran2.includes('network_diagnostics'), `после самопроверки агент перешёл к действиям: ${ran2.join(', ') || 'нет'}`);
    const fin2 = ev2.filter((e) => e.type === 'assistant').pop();
    check(!!fin2 && !/Схема обычно такая/.test(fin2.content), 'пересказ-инструкция не показан как итог');
  }

  // Регрессия 0.45.181: на просьбу «сделай» модель сразу отвечает текстом без инструментов —
  // самопроверка обязана сработать и запустить реальные шаги, а не отдать пересказ пользователю.
  {
    const ev2 = [];
    const ran2 = [];
    const script2 = [
      'Схема обычно такая: на Mac крутится локальный прокси, а на сервере нужен обратный туннель. Сделай так-то и так-то.',
      'Готово: туннель поднят, сервер ходит через Mac.',
    ];
    let reviews2 = 0;
    const ctx2 = { text: 'У меня Cursor не хочет работать через SSH, сделай прокси через мой мак', history: [], toolProfile: 'system', userDataPath: require('os').tmpdir(), onEvent: (e) => ev2.push(e), signal: null };
    await runAgentLoop(
      ctx2,
      { classic: false, tokens: { access_token: 'x' }, modelInfo: { id: 'test', label: 'Test' }, config: { stream: false }, systemPrompt: 'sys', userText: ctx2.text, history: [], environment: {} },
      {
        askModel: async () => ({ content: script2.shift() || 'Готово.' }),
        runToolStep: async ({ step }) => {
          ran2.push(step.tool);
          return { result: { ok: true }, tool: step.tool, args: step.args };
        },
        reviewCompletion: async () => {
          reviews2 += 1;
          if (reviews2 === 1) return { complete: false, reason: 'инструкция вместо действия', nextCalls: [{ name: 'network_diagnostics', args: {} }] };
          return { complete: true };
        },
        toolDefs: () => [{ name: 'network_diagnostics', parameters: [] }],
      }
    );
    check(reviews2 >= 1, `ответ без инструментов проверен самопроверкой (${reviews2} раз)`);
    check(ran2.includes('network_diagnostics'), `после самопроверки агент перешёл к действиям: ${ran2.join(', ') || 'нет'}`);
    const fin2 = ev2.filter((e) => e.type === 'assistant').pop();
    check(!!fin2 && !/Схема обычно такая/.test(fin2.content), 'пересказ-инструкция не показан как итог');
  }

  // Сжатие контекста (из Codex): длинная задача с большими результатами → сводка и продолжение.
  {
    const ev3 = [];
    let step = 0;
    let compactRequests = 0;
    let afterCompact = null;
    const ctx3 = { text: 'Перечитай 12 больших логов и найди ошибку', history: [], toolProfile: 'system', userDataPath: require('os').tmpdir(), onEvent: (e) => ev3.push(e), signal: null };
    await runAgentLoop(
      ctx3,
      { classic: false, tokens: { access_token: 'x' }, modelInfo: { id: 'test', label: 'Test' }, config: { stream: false }, systemPrompt: 'sys', userText: ctx3.text, history: [], environment: {} },
      {
        askModel: async ({ messages }) => {
          const last = String(messages[messages.length - 1]?.content || '');
          if (/КОНТРОЛЬНАЯ ТОЧКА СЖАТИЯ/.test(last)) {
            compactRequests += 1;
            return { content: 'Сделано: прочитаны логи 1–N, ошибка пока не найдена. Осталось: дочитать остальные логи и найти строку ERROR. Пути: /var/log/app-*.log.' };
          }
          if (compactRequests && !afterCompact) afterCompact = messages.map((m) => m.role).join(',');
          step += 1;
          if (step <= 12) return { content: call('read_file', { path: `/var/log/app-${step}.log` }) };
          return { content: 'Готово: ошибка в app-12.log — ERROR disk full.' };
        },
        runToolStep: async ({ step: s }) => ({ result: { path: s.args.path, content: 'x'.repeat(13000) }, tool: s.tool, args: s.args }),
        reviewCompletion: async () => ({ complete: true }),
        toolDefs: () => [{ name: 'read_file', parameters: [] }],
      }
    );
    check(compactRequests >= 1, `длинная задача сжата моделью (${compactRequests} раз)`);
    check(!!afterCompact && /^system,user,assistant,user/.test(afterCompact), `после сжатия: задача + сводка (${afterCompact})`);
    const fin3 = ev3.filter((e) => e.type === 'assistant').pop();
    check(!!fin3 && /disk full/.test(fin3.content), 'после сжатия агент довёл задачу до конца');
  }

  // Опасные шаги
  check(isDangerousStep('apply_patch', { patch: '*** Begin Patch\n*** Update File: /Users/me/.ssh/config\n-a\n+b\n*** End Patch' }) === true, 'патч ~/.ssh/config — опасно');
  check(isDangerousStep('apply_patch', { patch: '*** Begin Patch\n*** Update File: src/app.js\n-a\n+b\n*** End Patch' }) === false, 'патч файла проекта — без вопросов в «Авто»');
  check(isDangerousStep('run_terminal', { command: 'rm', args: ['-rf', '/tmp/x'] }) === true, 'rm -rf — опасно');
  check(isDangerousStep('run_terminal', { shell: 'sudo launchctl bootout system/x' }) === true, 'sudo — опасно');
  check(isDangerousStep('run_terminal', { shell: 'ls -la ~/Desktop' }) === false, 'ls — безопасно');
  check(isDangerousStep('edit_file', { path: '/Users/me/.ssh/config' }) === true, 'правка ~/.ssh/config — опасно (спросит и в «Авто»)');
  check(isDangerousStep('edit_file', { path: '/Users/me/Desktop/site/index.html' }) === false, 'правка файла проекта — без вопросов в «Авто»');
  check(isDangerousStep('delete_file', { path: '/Users/me/Desktop/a.txt' }) === true, 'удаление файла — опасно');

  console.log(`Итог: ${failed ? 'есть ошибки' : 'всё прошло'}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('ОШИБКА', e);
  process.exit(1);
});
