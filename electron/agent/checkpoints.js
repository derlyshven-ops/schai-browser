'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

function rootDir(userDataPath) {
  return path.join(userDataPath, 'ide-checkpoints');
}

function ensureRoot(userDataPath) {
  const dir = rootDir(userDataPath);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function createCheckpoint(userDataPath, { label = '', files = [] } = {}) {
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const dir = path.join(ensureRoot(userDataPath), id);
  fs.mkdirSync(dir, { recursive: true });
  const snapshot = [];
  for (const filePath of files) {
    const abs = path.resolve(String(filePath || ''));
    let content = null;
    let existed = false;
    try {
      content = await fsp.readFile(abs, 'utf8');
      existed = true;
    } catch {
      content = null;
      existed = false;
    }
    const safeName = Buffer.from(abs).toString('base64url');
    if (existed) await fsp.writeFile(path.join(dir, `${safeName}.txt`), content, 'utf8');
    snapshot.push({ path: abs, existed, store: existed ? `${safeName}.txt` : null });
  }
  const meta = {
    id,
    label: String(label || 'checkpoint'),
    createdAt: Date.now(),
    files: snapshot,
  };
  await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

function listCheckpoints(userDataPath) {
  const root = ensureRoot(userDataPath);
  const out = [];
  for (const name of fs.readdirSync(root)) {
    const metaPath = path.join(root, name, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(metaPath, 'utf8')));
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function restoreCheckpoint(userDataPath, id) {
  const dir = path.join(ensureRoot(userDataPath), id);
  const metaPath = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaPath)) throw new Error('Checkpoint не найден');
  const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
  const restored = [];
  for (const file of meta.files || []) {
    if (!file.existed) {
      try {
        await fsp.unlink(file.path);
        restored.push({ path: file.path, action: 'deleted' });
      } catch {
        restored.push({ path: file.path, action: 'missing' });
      }
      continue;
    }
    const body = await fsp.readFile(path.join(dir, file.store), 'utf8');
    await fsp.mkdir(path.dirname(file.path), { recursive: true });
    await fsp.writeFile(file.path, body, 'utf8');
    restored.push({ path: file.path, action: 'restored' });
  }
  return { id, restored };
}

module.exports = {
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
};
