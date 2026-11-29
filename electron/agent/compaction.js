'use strict';

/**
 * Сжатие контекста длинной задачи: модель пишет сводку для «следующего себя», история
 * заменяется на задачу + сводку + последний шаг, и агент продолжает работу без потери нити.
 *
 * The approach and prompt are adapted from OpenAI Codex (https://github.com/openai/codex),
 * codex-rs/core/src/compact.rs and codex-rs/prompts/templates/compact/{prompt,summary_prefix}.md.
 * Copyright 2025 OpenAI. Licensed under the Apache License, Version 2.0 (see electron/THIRD_PARTY_NOTICES.md).
 * Modified by Schai: translated to Russian, adapted to the text tool-call transcript, plus a
 * ledger of changed files and a fallback when the summary call fails.
 */

const COMPACT_PROMPT = [
  'Это КОНТРОЛЬНАЯ ТОЧКА СЖАТИЯ КОНТЕКСТА. Не вызывай инструменты — ответь только текстом.',
  'Напиши сводку для другой модели, которая продолжит эту задачу с этого места. Включи:',
  '- что уже сделано и какие решения приняты (файлы, команды, найденные причины);',
  '- важный контекст, ограничения и пожелания пользователя;',
  '- что осталось сделать — ясные следующие шаги;',
  '- критичные данные: точные пути, имена, значения, ошибки, фрагменты кода, без которых не продолжить.',
  'Кратко, структурно, без повторов. Пиши на языке пользователя.',
].join('\n');

const SUMMARY_PREFIX =
  'Другая модель начала решать эту задачу и оставила сводку своей работы. Состояние файлов и систем — ' +
  'уже такое, как после её действий. Опирайся на сводку, продолжай с того места и не повторяй сделанное. Сводка:';

const COMPACT_MARK = '[Контекст сжат]';
const TASK_MAX_CHARS = 20000;
const SUMMARY_MAX_CHARS = 12000;
const KEEP_TAIL = 2; // последний ответ модели и результаты его инструментов

function messagesChars(messages) {
  return messages.reduce((n, m) => n + String(m.content || '').length + (m.native?.[0]?.reasoning_content?.length || 0), 0);
}

/** Пора ли сжимать: история подходит к лимиту контекста. */
function shouldCompact(messages, { budgetChars, maxMessages = 90 } = {}) {
  if (messages.length < 8) return false;
  return messagesChars(messages) > budgetChars * 0.85 || messages.length > maxMessages;
}

/** Сообщения для запроса сводки (system не нужен: он про инструменты, а не про задачу). */
function buildCompactRequest(messages) {
  const body = messages.filter((m) => m.role !== 'system').map(({ role, content }) => ({ role, content }));
  return [...body, { role: 'user', content: COMPACT_PROMPT }];
}

function clip(text, max) {
  const s = String(text || '');
  return s.length > max ? `${s.slice(0, max)}\n…[обрезано]` : s;
}

/**
 * Новая история: system → задача этого хода → пометка → сводка (+ список изменённых файлов) → последний шаг.
 * taskIdx — индекс сообщения пользователя с текущей задачей.
 */
function applyCompaction(messages, summary, { taskIdx, wrotePaths = [] } = {}) {
  const system = messages[0]?.role === 'system' ? messages[0] : null;
  const task = messages[taskIdx] || messages.find((m) => m.role === 'user');
  let tail = messages.slice(Math.max(taskIdx + 1, messages.length - KEEP_TAIL));
  if (tail[0]?.role === 'user') tail = tail.slice(1); // после сводки (user) должен идти ответ модели
  const files = [...new Set(wrotePaths)].slice(-40);
  const summaryMsg = [
    SUMMARY_PREFIX,
    clip(summary, SUMMARY_MAX_CHARS).trim(),
    files.length ? `\nИзменённые в этой задаче файлы:\n${files.map((f) => `- ${f}`).join('\n')}` : '',
    '\nПродолжай задачу.',
  ]
    .filter(Boolean)
    .join('\n');
  const next = [
    ...(system ? [system] : []),
    { role: 'user', content: clip(task?.content, TASK_MAX_CHARS) },
    { role: 'assistant', content: `${COMPACT_MARK} Работа над задачей идёт; продолжу по сводке.` },
    { role: 'user', content: summaryMsg },
    ...tail,
  ];
  messages.splice(0, messages.length, ...next);
  return { taskIdx: system ? 1 : 0 };
}

module.exports = { COMPACT_PROMPT, SUMMARY_PREFIX, COMPACT_MARK, shouldCompact, buildCompactRequest, applyCompaction, messagesChars };
