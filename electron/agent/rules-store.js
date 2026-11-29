'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

function schaiDir(workspace) {
  return path.join(path.resolve(workspace || process.cwd()), '.schai');
}

function defaultState() {
  return {
    rules: [
      'Пиши код в стиле репозитория. Не добавляй лишние зависимости без нужды.',
      'Отвечай по-русски, если пользователь пишет по-русски.',
    ],
    memories: [],
    hooks: {
      beforeApply: [],
      afterApply: [],
      beforeCommit: [],
    },
  };
}

async function ensure(workspace) {
  const dir = schaiDir(workspace);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'rules.json');
  if (!fs.existsSync(file)) {
    const state = defaultState();
    await fsp.writeFile(file, JSON.stringify(state, null, 2), 'utf8');
    return state;
  }
  try {
    return { ...defaultState(), ...JSON.parse(await fsp.readFile(file, 'utf8')) };
  } catch {
    return defaultState();
  }
}

async function load(workspace) {
  return ensure(workspace);
}

async function save(workspace, patch = {}) {
  const current = await ensure(workspace);
  const next = {
    ...current,
    ...patch,
    hooks: { ...current.hooks, ...(patch.hooks || {}) },
  };
  const file = path.join(schaiDir(workspace), 'rules.json');
  await fsp.writeFile(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function promptBlock(state) {
  if (!state) return '';
  const lines = [];
  if (state.rules?.length) {
    lines.push('Правила проекта (.schai/rules):');
    for (const r of state.rules) lines.push(`- ${r}`);
  }
  if (state.memories?.length) {
    lines.push('Память проекта:');
    for (const m of state.memories.slice(0, 30)) lines.push(`- ${m}`);
  }
  return lines.join('\n');
}

async function runHooks(workspace, phase, ctx = {}) {
  const state = await load(workspace);
  const list = state.hooks?.[phase] || [];
  const results = [];
  for (const cmd of list) {
    if (!cmd) continue;
    results.push({ phase, command: cmd, note: 'hook registered (execute via terminal manually in MVP)' });
  }
  return { phase, results, ctx };
}

module.exports = {
  load,
  save,
  promptBlock,
  runHooks,
  schaiDir,
};
