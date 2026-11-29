'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { findGitRoot, runGit } = require('./git-service');

async function createProjectWorktree({ sourcePath, userDataPath, name }) {
  const slug = String(name || '').trim().toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 48) {
    throw new Error('Используйте до 48 латинских букв, цифр или дефисов в имени рабочей копии.');
  }
  const root = findGitRoot(await fs.realpath(sourcePath));
  if (!root) throw new Error('Активная папка не является Git-репозиторием.');
  const head = await runGit(root, ['rev-parse', '--verify', 'HEAD']);
  const commit = head.stdout.trim();
  if (!head.ok || !/^[a-f0-9]{40,64}$/i.test(commit)) throw new Error('В проекте нужен хотя бы один коммит.');
  const filters = await runGit(root, ['config', '--name-only', '--get-regexp', '^filter[.].*[.](smudge|process|required)$']);
  if (!filters.ok && filters.code !== 1) throw new Error('Не удалось проверить настройки фильтров Git.');
  if (filters.stdout.split(/\r?\n/).filter(Boolean).some((key) => !key.startsWith('filter.lfs.'))) {
    throw new Error('В Git настроены внешние фильтры. Создайте рабочую копию в терминале проекта.');
  }
  const dataDir = await fs.realpath(userDataPath);
  const pool = path.join(dataDir, 'git-worktrees');
  await fs.mkdir(pool, { recursive: true, mode: 0o700 });
  if (await fs.realpath(pool) !== pool) throw new Error('Каталог рабочих копий должен находиться в профиле Schai.');
  const directory = await fs.mkdtemp(path.join(pool, slug + '-'));
  const branch = 'schai/' + path.basename(directory).toLowerCase();
  const result = await runGit(root, [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false',
    '-c', 'submodule.recurse=false',
    '-c', 'filter.lfs.process=',
    '-c', 'filter.lfs.smudge=',
    '-c', 'filter.lfs.required=false',
    'worktree', 'add', '-b', branch, directory, commit,
  ], { timeout: 120_000 });
  if (!result.ok) {
    const emptyRemoved = await fs.rmdir(directory).then(() => true, () => false);
    if (!emptyRemoved) throw new Error(`Git не завершил создание рабочей копии. Проверьте папку ${directory}.`);
    throw new Error('Git не смог создать рабочую копию.');
  }
  return { path: directory, branch, commit };
}

module.exports = { createProjectWorktree };
