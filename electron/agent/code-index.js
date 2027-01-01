'use strict';

/**
 * Codebase index with neural embeddings (MiniLM) + symbol boost.
 * Persists vectors under <workspace>/.schai/index/
 */

const fsp = require('fs/promises');
const fs = require('fs');
const path = require('path');
const { isSecretRead } = require('./permissions');
const { loadIgnoreRules, isIgnored } = require('./ignore');
const { embedText, cosineDense, getBackend, embeddingDim } = require('./embeddings-engine');

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'out-build',
  'build',
  '.next',
  'coverage',
  'app.asar.unpacked',
  'chrome-win64',
  'dist-mac',
  'SchaiMacBuild',
]);
const TEXT_EXT = new Set([
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.json',
  '.md',
  '.css',
  '.html',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.cs',
  '.php',
  '.rb',
  '.sh',
  '.ps1',
  '.yml',
  '.yaml',
  '.toml',
  '.txt',
  '.svg',
  '.sql',
]);

/** @type {Map<string, any>} */
const INDEXES = new Map();
const CACHE_VERSION = 2;

function isIndexedFile(file) {
  return TEXT_EXT.has(path.extname(file).toLowerCase());
}

// Index only regular files under the workspace, including when restoring cached entries.
function indexablePath(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || !isIndexedFile(relative)) return false;
  const file = path.resolve(root, relative);
  if (path.relative(root, file) !== relative || relative.startsWith('..' + path.sep) ||
      isSecretRead('read_file', { path: file })) return false;
  try {
    const canonical = fs.realpathSync(file);
    return canonical === path.join(fs.realpathSync(root), relative) &&
      !isSecretRead('read_file', { path: canonical }) && fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function indexDir(root) {
  return path.join(root, '.schai', 'index');
}

function cachePath(root) {
  return path.join(indexDir(root), 'embeddings-v1.json');
}

async function walkFiles(root, rules, maxFiles = 4000) {
  const out = [];
  async function walk(dir) {
    if (out.length >= maxFiles) return;
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      if (ent.name.startsWith('.') && ent.name !== '.schai') continue;
      const full = path.join(dir, ent.name);
      if (isSecretRead('read_file', { path: full })) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        if (isIgnored(root, full, rules)) continue;
        await walk(full);
      } else {
        if (!ent.isFile() || !isIndexedFile(ent.name)) continue;
        if (isIgnored(root, full, rules)) continue;
        out.push(full);
      }
    }
  }
  await walk(root);
  return out;
}

function extractSymbols(text) {
  const sym = new Set();
  const re =
    /\b(?:function|class|const|let|var|def|fn|type|interface|enum|struct|impl|mod)\s+([A-Za-z_][\w]*)/g;
  let m;
  while ((m = re.exec(text))) sym.add(m[1]);
  return [...sym];
}

function chunkForEmbed(relative, text) {
  const head = text.slice(0, 1600);
  const symbols = extractSymbols(text).slice(0, 40).join(' ');
  return `${relative}\n${symbols}\n${head}`;
}

async function loadCache(root) {
  try {
    const raw = await fsp.readFile(cachePath(root), 'utf8');
    const cache = JSON.parse(raw);
    if (cache.version !== CACHE_VERSION || !Array.isArray(cache.docs)) return null;
    cache.docs = cache.docs.filter(doc => indexablePath(root, doc?.relative));
    return cache;
  } catch {
    return null;
  }
}

async function saveCache(root, payload) {
  const dir = indexDir(root);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(cachePath(root), JSON.stringify(payload), 'utf8');
}

async function buildIndex(workspace, { force = false } = {}) {
  const root = path.resolve(workspace);
  const rules = loadIgnoreRules(root);
  const files = await walkFiles(root, rules);
  const cache = !force ? await loadCache(root) : null;
  const cachedDocs = new Map((cache?.docs || []).map((d) => [d.relative, d]));

  const docs = [];
  let embedded = 0;
  let reused = 0;

  for (const file of files) {
    try {
      const relative = path.relative(root, file);
      if (!indexablePath(root, relative)) continue;
      const st = await fsp.stat(file);
      if (st.size > 500 * 1024) continue;
      const text = await fsp.readFile(file, 'utf8');
      const mtimeMs = st.mtimeMs;
      const prev = cachedDocs.get(relative);
      let embedding;
      if (prev && prev.mtimeMs === mtimeMs && Array.isArray(prev.embedding)) {
        embedding = Float32Array.from(prev.embedding);
        reused += 1;
      } else {
        embedding = await embedText(chunkForEmbed(relative, text));
        embedded += 1;
      }
      docs.push({
        path: file,
        relative,
        text: text.slice(0, 160000),
        symbols: extractSymbols(text),
        mtimeMs,
        embedding,
      });
    } catch {
      /* skip */
    }
  }

  const idx = {
    root,
    builtAt: Date.now(),
    docs,
    kind: getBackend().startsWith('minilm') ? 'neural-embeddings' : 'dense-embeddings',
    backend: getBackend(),
    dim: embeddingDim(),
    stats: { embedded, reused, files: docs.length },
  };
  INDEXES.set(root, idx);

  await saveCache(root, {
    version: CACHE_VERSION,
    builtAt: idx.builtAt,
    backend: idx.backend,
    dim: idx.dim,
    docs: docs.map((d) => ({
      relative: d.relative,
      mtimeMs: d.mtimeMs,
      symbols: d.symbols,
      embedding: Array.from(d.embedding),
    })),
  });

  return {
    root,
    fileCount: docs.length,
    builtAt: idx.builtAt,
    kind: idx.kind,
    backend: idx.backend,
    embedded,
    reused,
  };
}

function getIndex(workspace) {
  return INDEXES.get(path.resolve(workspace)) || null;
}

async function ensureIndex(workspace) {
  const existing = getIndex(workspace);
  if (existing && Date.now() - existing.builtAt < 5 * 60 * 1000) return existing;
  const root = path.resolve(workspace);
  const cache = await loadCache(root);
  if (cache?.docs?.length && !existing) {
    // hydrate quickly from disk, then refresh in background if stale
    const docs = [];
    for (const d of cache.docs) {
      docs.push({
        path: path.join(root, d.relative),
        relative: d.relative,
        text: '',
        symbols: d.symbols || [],
        mtimeMs: d.mtimeMs,
        embedding: Float32Array.from(d.embedding || []),
      });
    }
    const idx = {
      root,
      builtAt: cache.builtAt || 0,
      docs,
      kind: String(cache.backend || '').startsWith('minilm')
        ? 'neural-embeddings'
        : 'dense-embeddings',
      backend: cache.backend || 'cache',
      dim: cache.dim || embeddingDim(),
      stats: { embedded: 0, reused: docs.length, files: docs.length },
    };
    INDEXES.set(root, idx);
    if (Date.now() - (cache.builtAt || 0) > 30 * 60 * 1000) {
      setImmediate(() => {
        void buildIndex(root).catch(() => {});
      });
    }
    return idx;
  }
  await buildIndex(workspace);
  return getIndex(workspace);
}

async function searchIndex(workspace, query, { limit = 20 } = {}) {
  let idx = getIndex(workspace);
  if (!idx) {
    await ensureIndex(workspace);
    idx = getIndex(workspace);
  }
  if (!idx) return { hits: [], indexed: false, kind: null };
  const q = String(query || '').trim();
  if (!q) return { hits: [], indexed: true, kind: idx.kind, backend: idx.backend };
  const qVec = await embedText(q);
  const qLower = q.toLowerCase();
  const qTokens = qLower.split(/[^a-zа-яё0-9_]+/i).filter((t) => t.length >= 2);
  const hits = [];

  for (const doc of idx.docs) {
    let score = cosineDense(qVec, doc.embedding);
    if (doc.relative.toLowerCase().includes(qLower)) score += 0.12;
    for (const s of doc.symbols || []) {
      const sl = s.toLowerCase();
      if (sl === qLower || qTokens.includes(sl)) score += 0.18;
    }
    if (score < 0.15) continue;
    let snippet = '';
    if (doc.text) {
      for (const line of doc.text.split('\n')) {
        const low = line.toLowerCase();
        if (qTokens.some((t) => low.includes(t))) {
          snippet = line.trim().slice(0, 220);
          break;
        }
      }
      if (!snippet) snippet = doc.text.split('\n').find((l) => l.trim())?.trim().slice(0, 220) || '';
    }
    hits.push({
      path: doc.path,
      relative: doc.relative,
      score: Number(score.toFixed(4)),
      snippet,
      symbols: (doc.symbols || []).slice(0, 8),
    });
  }
  hits.sort((a, b) => b.score - a.score);
  return {
    hits: hits.filter(hit => indexablePath(idx.root, hit.relative)).slice(0, limit),
    indexed: true,
    kind: idx.kind,
    backend: idx.backend,
    fileCount: idx.docs.length,
  };
}

function suggestCompletions(workspace, prefix, { limit = 40 } = {}) {
  const idx = getIndex(workspace);
  if (!idx || !prefix || prefix.length < 2) return [];
  const p = prefix.toLowerCase();
  const bag = new Map();
  for (const doc of idx.docs) {
    for (const s of doc.symbols || []) {
      if (s.toLowerCase().startsWith(p)) bag.set(s, (bag.get(s) || 0) + 3);
    }
  }
  return [...bag.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([t]) => t);
}

module.exports = {
  isIndexedFile,
  buildIndex,
  ensureIndex,
  getIndex,
  searchIndex,
  suggestCompletions,
};
