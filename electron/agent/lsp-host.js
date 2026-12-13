'use strict';

/**
 * Minimal multi-language LSP host (stdio + Content-Length framing).
 * Auto-spawns: typescript-language-server / tsserver, pyright, gopls, rust-analyzer.
 */

const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

let rpcId = 1;

function which(cmd) {
  try {
    const isWin = process.platform === 'win32';
    const out = execFileSync(isWin ? 'where' : 'which', [cmd], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return String(out || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) || null;
  } catch {
    return null;
  }
}

function languageIdForPath(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  const map = {
    '.ts': 'typescript',
    '.tsx': 'typescriptreact',
    '.js': 'javascript',
    '.jsx': 'javascriptreact',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.py': 'python',
    '.pyw': 'python',
    '.go': 'go',
    '.rs': 'rust',
    '.json': 'json',
  };
  return map[ext] || null;
}

function serverKeyForLang(languageId) {
  if (!languageId) return null;
  if (languageId.startsWith('typescript') || languageId.startsWith('javascript')) return 'typescript';
  if (languageId === 'python') return 'python';
  if (languageId === 'go') return 'go';
  if (languageId === 'rust') return 'rust';
  return null;
}

function resolveServerCommand(key) {
  if (key === 'typescript') {
    const tls = which('typescript-language-server');
    if (tls) return { command: tls, args: ['--stdio'], key };
    // npx fallback (slow first time)
    const npx = which('npx') || which('npx.cmd');
    if (npx) return { command: npx, args: ['-y', '--package=typescript@5.9.3', '--package=typescript-language-server@6.1.0', 'typescript-language-server', '--stdio'], key };
    return null;
  }
  if (key === 'python') {
    const pyright = which('pyright-langserver') || which('basedpyright-langserver');
    if (pyright) return { command: pyright, args: ['--stdio'], key };
    const pylsp = which('pylsp');
    if (pylsp) return { command: pylsp, args: [], key };
    const npx = which('npx') || which('npx.cmd');
    if (npx) {
      return {
        command: npx,
        args: ['-y', '--package=pyright', 'pyright-langserver', '--stdio'],
        key: 'python',
      };
    }
    return null;
  }
  if (key === 'go') {
    const gopls = which('gopls');
    if (gopls) return { command: gopls, args: [], key };
    return null;
  }
  if (key === 'rust') {
    const ra = which('rust-analyzer');
    if (ra) return { command: ra, args: [], key };
    return null;
  }
  return null;
}

class LspConnection extends EventEmitter {
  constructor(spec, workspaceRoot) {
    super();
    this.spec = spec;
    this.workspaceRoot = workspaceRoot;
    this.child = null;
    this.buffer = Buffer.alloc(0);
    this.pending = new Map();
    this.initialized = false;
    this.documents = new Map();
    this.diagnostics = new Map();
  }

  start() {
    if (this.child) return;
    this.child = spawn(this.spec.command, this.spec.args || [], {
      cwd: this.workspaceRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
      windowsHide: true,
      shell: false,
    });
    this.child.stdout.on('data', (chunk) => this.#onData(chunk));
    this.child.stderr.on('data', (d) => this.emit('log', String(d)));
    this.child.on('exit', () => {
      this.child = null;
      this.initialized = false;
      this.emit('exit');
    });
  }

  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buffer.slice(0, headerEnd).toString('utf8');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }
      const len = Number(match[1]);
      const total = headerEnd + 4 + len;
      if (this.buffer.length < total) return;
      const body = this.buffer.slice(headerEnd + 4, total).toString('utf8');
      this.buffer = this.buffer.slice(total);
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        continue;
      }
      this.#dispatch(msg);
    }
  }

  #dispatch(msg) {
    if (msg.id != null && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'textDocument/publishDiagnostics') {
      const uri = msg.params?.uri;
      if (uri) {
        this.diagnostics.set(uri, msg.params.diagnostics || []);
        this.emit('diagnostics', { uri, diagnostics: msg.params.diagnostics || [] });
      }
    }
  }

  send(msg) {
    this.start();
    const json = JSON.stringify(msg);
    const payload = `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`;
    this.child.stdin.write(payload);
  }

  request(method, params) {
    const id = rpcId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`LSP timeout: ${method}`));
        }
      }, 20000);
    });
  }

  notify(method, params) {
    this.send({ jsonrpc: '2.0', method, params });
  }

  async initialize() {
    if (this.initialized) return;
    this.start();
    const rootUri = pathToUri(this.workspaceRoot);
    await this.request('initialize', {
      processId: process.pid,
      rootUri,
      rootPath: this.workspaceRoot,
      capabilities: {
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: false },
          completion: {
            completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'] },
          },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          definition: { linkSupport: true },
          publishDiagnostics: { relatedInformation: true },
        },
        workspace: { workspaceFolders: true },
      },
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.workspaceRoot) }],
      initializationOptions: {},
    });
    this.notify('initialized', {});
    this.initialized = true;
  }

  async ensureDocument(filePath, text, languageId) {
    await this.initialize();
    const uri = pathToUri(filePath);
    const existing = this.documents.get(uri);
    if (!existing) {
      this.documents.set(uri, { version: 1, text });
      this.notify('textDocument/didOpen', {
        textDocument: {
          uri,
          languageId,
          version: 1,
          text: String(text ?? ''),
        },
      });
      return uri;
    }
    const version = existing.version + 1;
    this.documents.set(uri, { version, text });
    this.notify('textDocument/didChange', {
      textDocument: { uri, version },
      contentChanges: [{ text: String(text ?? '') }],
    });
    return uri;
  }

  async completion(filePath, text, languageId, position) {
    const uri = await this.ensureDocument(filePath, text, languageId);
    const result = await this.request('textDocument/completion', {
      textDocument: { uri },
      position,
    });
    const items = Array.isArray(result) ? result : result?.items || [];
    return items.slice(0, 80).map((item) => ({
      label: item.label,
      kind: item.kind,
      detail: item.detail || '',
      insertText: item.insertText || item.label,
      documentation:
        typeof item.documentation === 'string'
          ? item.documentation
          : item.documentation?.value || '',
    }));
  }

  async hover(filePath, text, languageId, position) {
    const uri = await this.ensureDocument(filePath, text, languageId);
    const result = await this.request('textDocument/hover', {
      textDocument: { uri },
      position,
    });
    const contents = result?.contents;
    if (!contents) return { value: '' };
    if (typeof contents === 'string') return { value: contents };
    if (contents.value) return { value: contents.value };
    if (Array.isArray(contents)) {
      return {
        value: contents
          .map((c) => (typeof c === 'string' ? c : c.value || ''))
          .filter(Boolean)
          .join('\n'),
      };
    }
    return { value: '' };
  }

  async definition(filePath, text, languageId, position) {
    const uri = await this.ensureDocument(filePath, text, languageId);
    const result = await this.request('textDocument/definition', {
      textDocument: { uri },
      position,
    });
    const locs = Array.isArray(result) ? result : result ? [result] : [];
    return locs.map((loc) => {
      const target = loc.targetUri || loc.uri;
      const range = loc.targetRange || loc.range;
      return {
        uri: target,
        path: uriToPath(target),
        line: (range?.start?.line ?? 0) + 1,
        character: (range?.start?.character ?? 0) + 1,
      };
    });
  }

  getDiagnostics(filePath) {
    return this.diagnostics.get(pathToUri(filePath)) || [];
  }

  stop() {
    try {
      this.child?.kill();
    } catch {
      /* ignore */
    }
    this.child = null;
    this.initialized = false;
  }
}

function pathToUri(filePath) {
  let p = path.resolve(filePath).replace(/\\/g, '/');
  if (!p.startsWith('/')) p = `/${p}`;
  return `file://${encodeURI(p)}`;
}

function uriToPath(uri) {
  try {
    const u = new URL(uri);
    let p = decodeURIComponent(u.pathname);
    if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p;
  } catch {
    return uri;
  }
}

/** @type {Map<string, LspConnection>} */
const connections = new Map();

function connKey(workspace, serverKey) {
  return `${path.resolve(workspace)}::${serverKey}`;
}

async function getConnection(workspace, serverKey) {
  const key = connKey(workspace, serverKey);
  if (connections.has(key)) return connections.get(key);
  const spec = resolveServerCommand(serverKey);
  if (!spec) return null;
  const conn = new LspConnection(spec, path.resolve(workspace));
  connections.set(key, conn);
  try {
    await conn.initialize();
  } catch (err) {
    connections.delete(key);
    conn.stop();
    throw err;
  }
  return conn;
}

async function withServer(workspace, filePath, fn) {
  const languageId = languageIdForPath(filePath);
  const serverKey = serverKeyForLang(languageId);
  if (!serverKey) return null;
  const conn = await getConnection(workspace, serverKey);
  if (!conn) return null;
  return fn(conn, languageId);
}

async function lspCompletion(workspace, filePath, text, position) {
  return (
    (await withServer(workspace, filePath, (conn, languageId) =>
      conn.completion(filePath, text, languageId, position)
    )) || []
  );
}

async function lspHover(workspace, filePath, text, position) {
  return (
    (await withServer(workspace, filePath, (conn, languageId) =>
      conn.hover(filePath, text, languageId, position)
    )) || { value: '' }
  );
}

async function lspDefinition(workspace, filePath, text, position) {
  return (
    (await withServer(workspace, filePath, (conn, languageId) =>
      conn.definition(filePath, text, languageId, position)
    )) || []
  );
}

async function lspDidOpen(workspace, filePath, text) {
  return withServer(workspace, filePath, (conn, languageId) =>
    conn.ensureDocument(filePath, text, languageId)
  );
}

function lspStatus(workspace) {
  const root = path.resolve(workspace || process.cwd());
  const keys = ['typescript', 'python', 'go', 'rust'];
  return keys.map((key) => {
    const spec = resolveServerCommand(key);
    const live = connections.has(connKey(root, key));
    return {
      key,
      available: !!spec,
      command: spec ? `${spec.command} ${(spec.args || []).join(' ')}`.trim() : null,
      running: live,
    };
  });
}

function shutdownAll() {
  for (const conn of connections.values()) conn.stop();
  connections.clear();
}

module.exports = {
  languageIdForPath,
  lspCompletion,
  lspHover,
  lspDefinition,
  lspDidOpen,
  lspStatus,
  shutdownAll,
  pathToUri,
  uriToPath,
};
