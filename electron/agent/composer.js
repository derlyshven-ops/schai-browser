'use strict';

const fsp = require('fs/promises');
const path = require('path');
const checkpoints = require('./checkpoints');
const { normalizeEscapedContent, wouldCorruptExistingHtml } = require('./build-intent');

function pathTools() {
  // Lazy require to avoid circular dependency with tools.js
  return require('./tools');
}

/**
 * Parse multi-file patches from model output.
 * Supported formats:
 * 1) *** Begin Patch / *** Update File: path / *** End Patch (Cursor-like)
 * 2) ```path\n...\n``` fenced blocks with path info
 * 3) JSON { files: [{ path, content }] }
 */
function parseComposerPlan(text) {
  const raw = String(text || '');
  const files = [];

  // JSON plan
  try {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const data = JSON.parse(trimmed);
      const list = Array.isArray(data) ? data : data.files || data.edits || [];
      for (const item of list) {
        if (item?.path && item.content != null) {
          files.push({
            path: String(item.path),
            content: String(item.content),
            mode: item.mode || 'write',
          });
        }
      }
      if (files.length) return { files, format: 'json' };
    }
  } catch {
    /* not json */
  }

  // Cursor-like patch blocks
  const patchRe =
    /\*\*\*\s*Update File:\s*(.+?)\s*\n([\s\S]*?)(?=\*\*\*\s*(?:Update File:|End Patch)|$)/gi;
  let m;
  while ((m = patchRe.exec(raw))) {
    const filePath = m[1].trim();
    const body = m[2]
      .split('\n')
      .map((line) => {
        if (line.startsWith('+') && !line.startsWith('+++')) return line.slice(1);
        if (line.startsWith('-') && !line.startsWith('---')) return null;
        if (line.startsWith(' ')) return line.slice(1);
        return line;
      })
      .filter((line) => line != null)
      .join('\n');
    files.push({ path: filePath, content: body, mode: 'write' });
  }
  if (files.length) return { files, format: 'patch' };

  // Fenced blocks: ```lang path=... or ```path
  const fenceRe = /```([^\n]*)\n([\s\S]*?)```/g;
  while ((m = fenceRe.exec(raw))) {
    const meta = String(m[1] || '').trim();
    const content = m[2];
    let filePath = '';
    const pathEq = meta.match(/(?:path|file)\s*[:=]\s*(\S+)/i);
    if (pathEq) filePath = pathEq[1];
    else if (/[\\/]|\.\w+$/.test(meta.split(/\s+/).pop() || '')) {
      filePath = meta.split(/\s+/).pop();
    }
    if (filePath && content.trim()) {
      files.push({ path: filePath.replace(/^["']|["']$/g, ''), content, mode: 'write' });
    }
  }
  return { files, format: files.length ? 'fence' : 'none' };
}

function unifiedDiff(before, after, filePath) {
  const a = String(before || '').split('\n');
  const b = String(after || '').split('\n');
  const lines = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const max = Math.max(a.length, b.length);
  // Simple line diff (not LCS) — good enough for review UI
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push(` ${a[i]}`);
      i += 1;
      j += 1;
      continue;
    }
    if (i < a.length && (j >= b.length || a[i] !== b[j])) {
      lines.push(`-${a[i]}`);
      i += 1;
      continue;
    }
    if (j < b.length) {
      lines.push(`+${b[j]}`);
      j += 1;
    }
    if (lines.length > 4000 + max) break;
  }
  return lines.join('\n');
}

async function buildApplyPreview(edits, workspace) {
  const { assertAllowedPath, expandUserPath } = pathTools();
  const preview = [];
  for (const edit of edits) {
    const abs = assertAllowedPath(expandUserPath(edit.path, workspace), workspace);
    let before = '';
    let existed = false;
    try {
      before = await fsp.readFile(abs, 'utf8');
      existed = true;
    } catch {
      before = '';
    }
    const after = normalizeEscapedContent(String(edit.content ?? ''));
    preview.push({
      path: abs,
      relative: path.relative(workspace || abs, abs) || abs,
      existed,
      before,
      after,
      diff: unifiedDiff(before, after, path.basename(abs)),
      changed: before !== after,
    });
  }
  return preview;
}

async function applyEdits(userDataPath, edits, workspace, { checkpointLabel } = {}) {
  const preview = await buildApplyPreview(edits, workspace);
  const files = preview.map((p) => p.path);
  const checkpoint = await checkpoints.createCheckpoint(userDataPath, {
    label: checkpointLabel || 'composer-apply',
    files,
  });
  const applied = [];
  for (const item of preview) {
    if (!item.changed && item.existed) {
      applied.push({ path: item.path, ok: true, skipped: true });
      continue;
    }
    if (item.existed && wouldCorruptExistingHtml(item.before, item.after)) {
      applied.push({
        path: item.path,
        ok: false,
        skipped: true,
        error: 'Отклонён обрезанный HTML — не затираю готовый файл',
      });
      continue;
    }
    await fsp.mkdir(path.dirname(item.path), { recursive: true });
    await fsp.writeFile(item.path, item.after, 'utf8');
    applied.push({ path: item.path, ok: true, skipped: false });
  }
  const rejected = applied.filter((a) => a.error);
  if (rejected.length && !applied.some((a) => a.ok && !a.skipped)) {
    throw new Error(rejected[0].error || 'Запись отклонена: обрезанный HTML');
  }
  return { checkpointId: checkpoint.id, applied, preview };
}

module.exports = {
  parseComposerPlan,
  buildApplyPreview,
  applyEdits,
  unifiedDiff,
};
