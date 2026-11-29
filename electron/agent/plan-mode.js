'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { isDocumentPath } = require('./document-reader');

const PLAN_TOOLS = new Set(['list_folder', 'read_file', 'glob_files', 'grep_files', 'ask_user']);

function planningTools(definitions) {
  return definitions.filter((tool) => PLAN_TOOLS.has(tool.name));
}

function parsePlanCommand(ctx) {
  const match = String(ctx.text || '').match(/^\/plan(?:\s|$)/);
  if (!match) return null;
  if (ctx.toolProfile !== 'system' || ctx.project?.type === 'ssh' || !ctx.workspace) {
    throw new Error('Откройте локальный проект в системной вкладке Schai GPT.');
  }
  const text = ctx.text.slice(match[0].length).trim();
  if (!text) throw new Error('Используйте /plan задача, чтобы получить план без изменений проекта.');
  return text;
}

async function scopePlanningCall(step, workspace) {
  if (!PLAN_TOOLS.has(step.tool)) throw new Error('Режим планирования разрешает только чтение файлов проекта.');
  if (step.tool === 'ask_user') return step;
  const root = await fs.realpath(workspace);
  const target = await fs.realpath(path.resolve(root, typeof step.args?.path === 'string' ? step.args.path : '.'));
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('В режиме планирования доступны только файлы проекта.');
  }
  if (step.tool === 'read_file') {
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 2_000_000 || isDocumentPath(target)) {
      throw new Error('В режиме планирования можно читать текстовые файлы проекта до 2 МБ.');
    }
  }
  return { ...step, args: { ...step.args, path: target } };
}

module.exports = { parsePlanCommand, planningTools, scopePlanningCall };
