'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const fs = require('fs');

const execFileAsync = promisify(execFile);

async function runGit(cwd, args, { timeout = 60000 } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      timeout,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return { ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || err.message || err),
      code: err.code,
    };
  }
}

function findGitRoot(start) {
  let dir = path.resolve(start || process.cwd());
  for (let i = 0; i < 40; i += 1) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

async function status(workspace) {
  const root = findGitRoot(workspace);
  if (!root) return { ok: false, error: 'NOT_A_GIT_REPO', root: null };
  const porcelain = await runGit(root, ['status', '--porcelain=v1', '-b']);
  if (!porcelain.ok) return { ok: false, error: porcelain.stderr, root };
  const lines = porcelain.stdout.split(/\r?\n/).filter(Boolean);
  const branchLine = lines[0] || '';
  const branch = (branchLine.match(/^##\s+([^\s.]+)/) || [])[1] || '';
  const files = lines.slice(1).map((line) => ({
    code: line.slice(0, 2),
    path: line.slice(3).trim(),
  }));
  return { ok: true, root, branch, files, raw: porcelain.stdout };
}

async function diff(workspace, { staged = false, file = null } = {}) {
  const root = findGitRoot(workspace);
  if (!root) return { ok: false, error: 'NOT_A_GIT_REPO' };
  const args = ['diff', '--no-color'];
  if (staged) args.push('--cached');
  if (file) args.push('--', file);
  const out = await runGit(root, args);
  return { ok: out.ok, root, diff: out.stdout || out.stderr, error: out.ok ? null : out.stderr };
}

async function commit(workspace, message) {
  const root = findGitRoot(workspace);
  if (!root) return { ok: false, error: 'NOT_A_GIT_REPO' };
  const msg = String(message || '').trim();
  if (!msg) return { ok: false, error: 'EMPTY_MESSAGE' };
  const add = await runGit(root, ['add', '-A']);
  if (!add.ok) return { ok: false, error: add.stderr };
  const out = await runGit(root, ['commit', '-m', msg]);
  return { ok: out.ok, root, stdout: out.stdout, stderr: out.stderr };
}

async function log(workspace, limit = 20) {
  const root = findGitRoot(workspace);
  if (!root) return { ok: false, error: 'NOT_A_GIT_REPO' };
  const out = await runGit(root, [
    'log',
    `-${Math.min(50, Math.max(1, Number(limit) || 20))}`,
    '--pretty=format:%h|%an|%ar|%s',
  ]);
  const commits = String(out.stdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, author, when, ...rest] = line.split('|');
      return { hash, author, when, subject: rest.join('|') };
    });
  return { ok: out.ok, root, commits, error: out.ok ? null : out.stderr };
}

async function createPr(workspace, { title, body = '', base, head } = {}) {
  const root = findGitRoot(workspace);
  if (!root) return { ok: false, error: 'NOT_A_GIT_REPO' };
  const args = ['pr', 'create', '--title', String(title || 'Update'), '--body', String(body || '')];
  if (base) args.push('--base', String(base));
  if (head) args.push('--head', String(head));
  try {
    const { stdout, stderr } = await execFileAsync('gh', args, {
      cwd: root,
      timeout: 120000,
      windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    });
    return { ok: true, root, url: String(stdout || '').trim(), stderr: String(stderr || '') };
  } catch (err) {
    return {
      ok: false,
      root,
      error: String(err.stderr || err.message || err),
    };
  }
}

async function branch(workspace) {
  const root = findGitRoot(workspace);
  if (!root) return { ok: false, error: 'NOT_A_GIT_REPO' };
  const out = await runGit(root, ['branch', '--show-current']);
  return { ok: out.ok, root, branch: (out.stdout || '').trim(), error: out.ok ? null : out.stderr };
}

module.exports = {
  findGitRoot,
  status,
  diff,
  commit,
  log,
  createPr,
  branch,
  runGit,
};
