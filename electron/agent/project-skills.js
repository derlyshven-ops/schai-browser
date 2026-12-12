'use strict';

const fs = require('node:fs/promises');
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = require('node:fs').constants;
const path = require('node:path');
const { parse: parseYaml } = require('yaml');

const ROOTS = [['.dsh', 'skills'], ['.agents', 'skills'], ['.hermes', 'skills']];
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_BYTES = 12 * 1024;
const MAX_LIST_ENTRIES = 200;

// Adapted from DeepSeek Harness skill-filesystem/src/index.ts (MIT). See THIRD_PARTY_NOTICES.md.
function parseFrontmatter(raw) {
  const firstLineEnd = raw.indexOf('\n');
  if (firstLineEnd < 0 || raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return null;
  const start = firstLineEnd + 1;
  const closing = findClosingFrontmatter(raw, start);
  if (!closing) return null;
  let data;
  try {
    data = parseYaml(raw.slice(start, closing.start), { maxAliasCount: 0 });
  } catch (_) {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return { data, body: raw.slice(closing.bodyStart).trim() };
}

function findClosingFrontmatter(raw, start) {
  let lineStart = start;
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart);
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '');
    if (line === '---') {
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 };
    }
    if (nextNewline < 0) return null;
    lineStart = nextNewline + 1;
  }
}

async function directoryInside(workspace, segments) {
  let dir = workspace;
  for (const segment of segments) {
    dir = path.join(dir, segment);
    try {
      if (!(await fs.lstat(dir)).isDirectory() || await fs.realpath(dir) !== dir) return null;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }
  return dir;
}

async function readSkillFile(file) {
  try {
    if (await fs.realpath(file) !== file) return null;
    const handle = await fs.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_SKILL_BYTES) return null;
      const buffer = Buffer.alloc(MAX_SKILL_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_SKILL_BYTES || await fs.realpath(file) !== file) return null;
      return buffer.subarray(0, length).toString('utf8');
    } finally {
      await handle.close();
    }
  } catch (err) {
    if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(err.code)) return null;
    throw err;
  }
}

async function lookupSkill(workspace, name) {
  for (const segments of ROOTS) {
    const root = await directoryInside(workspace, segments);
    if (!root) continue;
    const folder = await directoryInside(root, [name]);
    const candidates = folder ? [path.join(folder, 'SKILL.md'), path.join(root, name + '.md')] : [path.join(root, name + '.md')];
    for (const file of candidates) {
      const raw = await readSkillFile(file);
      if (!raw) continue;
      const parsed = parseFrontmatter(raw.replace(/^\uFEFF/, ''));
      if (!parsed || parsed.data.name !== name || !parsed.body) continue;
      const flag = parsed.data['user-invocable'];
      if (flag !== undefined && ![true, 'true', 'yes', 'on', '1', 1].includes(typeof flag === 'string' ? flag.toLowerCase() : flag)) {
        return null;
      }
      const description = typeof parsed.data.description === 'string' ? parsed.data.description.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
      return { name, description, body: parsed.body };
    }
  }
  return null;
}

async function listSkills(workspace) {
  const names = new Set();
  for (const segments of ROOTS) {
    const root = await directoryInside(workspace, segments);
    if (!root) continue;
    let seen = 0;
    for await (const entry of await fs.opendir(root)) {
      if (++seen > MAX_LIST_ENTRIES) break;
      const name = entry.isFile() && entry.name.endsWith('.md') ? entry.name.slice(0, -3) : entry.isDirectory() ? entry.name : '';
      if (name.length <= 64 && SKILL_NAME.test(name)) names.add(name);
    }
  }
  const entries = [];
  for (const name of [...names].sort()) {
    const skill = await lookupSkill(workspace, name).catch(() => null);
    if (skill) entries.push(skill.description ? `${skill.name} — ${skill.description}` : skill.name);
  }
  return entries;
}

async function resolveProjectSkill({ text, workspace, project, toolProfile, signal }) {
  const input = String(text || '').trim();
  if (!/^\/skills?(?:\s|$)/.test(input)) return null;
  if (toolProfile !== 'system' || project?.type === 'ssh' || !workspace) {
    throw new Error('Команды /skills и /skill доступны в Schai GPT с открытой локальной папкой.');
  }
  signal?.throwIfAborted();
  const localRoot = await fs.realpath(workspace);
  if (input === '/skills') {
    const names = await listSkills(localRoot);
    return {
      response: names.length
        ? ['Навыки проекта', '', ...names.map((name) => `- ${name}`), '', 'Запуск через /skill имя задача.'].join('\n')
        : 'В проекте нет доступных навыков. Добавьте .dsh/skills/имя/SKILL.md, .agents/skills/имя/SKILL.md или .hermes/skills/имя/SKILL.md.',
    };
  }
  const match = input.match(/^\/skill\s+([a-z0-9-]{1,64})\s+([\s\S]+)$/);
  if (!match || !SKILL_NAME.test(match[1])) throw new Error('Используйте /skill имя задача. Список навыков открывается командой /skills.');
  const [, name, task] = match;
  const skill = await lookupSkill(localRoot, name);
  if (!skill) throw new Error(`Навык «${name}» отсутствует или недоступен в этой папке проекта.`);
  signal?.throwIfAborted();
  return { name, task, body: skill.body };
}

module.exports = { resolveProjectSkill };
