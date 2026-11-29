'use strict';

/**
 * Schai MCP Host — JSON-RPC 2.0 over stdio (Content-Length + NLJSON) and HTTP/SSE.
 * Supports: initialize, tools/*, resources/*, prompts/*, ping, notifications.
 */

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const readline = require('readline');

let rpcSeq = 1;
const PROTOCOL = '2024-11-05';
const CLIENT_INFO = { name: 'schai-desktop-mcp-host', version: '0.45.3' };

class McpSession extends EventEmitter {
  constructor(server) {
    super();
    this.server = server;
    this.child = null;
    this.pending = new Map();
    this.initialized = false;
    this.serverInfo = null;
    this.capabilities = null;
    this.tools = [];
    this.resources = [];
    this.prompts = [];
    this.buffer = Buffer.alloc(0);
    this.mode = null; // 'cl' | 'nl'
  }

  start() {
    if (this.child) return;
    const cmd = this.server.command || this.server.cmd;
    const args = this.server.args || [];
    if (!cmd) throw new Error('MCP stdio: нужен command');
    this.child = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(this.server.env || {}) },
      windowsHide: true,
      shell: !!this.server.shell,
      cwd: this.server.cwd || undefined,
    });
    this.child.stdout.on('data', (chunk) => this.#onStdout(chunk));
    this.child.stderr.on('data', (d) => this.emit('log', String(d)));
    this.child.on('exit', (code) => {
      this.child = null;
      this.initialized = false;
      this.emit('exit', code);
    });
  }

  #onStdout(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    // Prefer Content-Length framing when detected
    if (this.mode !== 'nl' && /Content-Length:/i.test(this.buffer.slice(0, 80).toString('utf8'))) {
      this.mode = 'cl';
    }
    if (this.mode === 'cl') {
      this.#drainContentLength();
      return;
    }
    // newline JSON fallback
    this.mode = this.mode || 'nl';
    const text = this.buffer.toString('utf8');
    const lines = text.split(/\r?\n/);
    this.buffer = Buffer.from(lines.pop() || '', 'utf8');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        this.#dispatch(JSON.parse(trimmed));
      } catch {
        /* ignore */
      }
    }
  }

  #drainContentLength() {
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
      try {
        this.#dispatch(JSON.parse(body));
      } catch {
        /* ignore */
      }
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
    if (msg.method) {
      this.emit('notification', msg);
      // respond to server→client requests we understand
      if (msg.id != null && msg.method === 'ping') {
        this.#write({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
      if (msg.id != null && msg.method === 'roots/list') {
        this.#write({
          jsonrpc: '2.0',
          id: msg.id,
          result: { roots: this.server.roots || [] },
        });
      }
    }
  }

  #write(msg) {
    this.start();
    const json = JSON.stringify(msg);
    if (this.mode === 'cl') {
      this.child.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    } else {
      this.child.stdin.write(`${json}\n`);
    }
  }

  request(method, params = {}) {
    this.start();
    const id = rpcSeq++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.#write({ jsonrpc: '2.0', id, method, params });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`MCP timeout: ${method}`));
        }
      }, 45000);
    });
  }

  async initialize() {
    if (this.initialized) return this.serverInfo;
    const result = await this.request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {
        roots: { listChanged: true },
        sampling: {},
      },
      clientInfo: CLIENT_INFO,
    });
    this.serverInfo = result?.serverInfo || null;
    this.capabilities = result?.capabilities || {};
    this.#write({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.initialized = true;
    return result;
  }

  async listTools() {
    await this.initialize();
    const result = await this.request('tools/list', {});
    this.tools = result?.tools || [];
    return this.tools;
  }

  async callTool(name, args = {}) {
    await this.initialize();
    return this.request('tools/call', { name, arguments: args });
  }

  async listResources() {
    await this.initialize();
    if (!this.capabilities?.resources) return [];
    const result = await this.request('resources/list', {});
    this.resources = result?.resources || [];
    return this.resources;
  }

  async readResource(uri) {
    await this.initialize();
    return this.request('resources/read', { uri });
  }

  async listPrompts() {
    await this.initialize();
    if (!this.capabilities?.prompts) return [];
    const result = await this.request('prompts/list', {});
    this.prompts = result?.prompts || [];
    return this.prompts;
  }

  async getPrompt(name, args = {}) {
    await this.initialize();
    return this.request('prompts/get', { name, arguments: args });
  }

  async ping() {
    await this.initialize();
    return this.request('ping', {});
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

async function mcpHttpRequest(server, method, params = {}) {
  const url = server.url || server.endpoint;
  if (!url) throw new Error('MCP HTTP: нужен url');
  const id = rpcSeq++;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(server.headers || {}),
  };
  if (server.sessionId) headers['Mcp-Session-Id'] = server.sessionId;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const session = res.headers.get('mcp-session-id');
  if (session) server.sessionId = session;
  const text = await res.text();
  if (text.includes('data:')) {
    const lines = text.split(/\r?\n/).filter((l) => l.startsWith('data:'));
    let lastResult = null;
    for (const line of lines) {
      const payload = line.replace(/^data:\s*/, '');
      if (!payload || payload === '[DONE]') continue;
      try {
        const msg = JSON.parse(payload);
        if (msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error));
        if (msg.result !== undefined) lastResult = msg.result;
        if (msg.id === id && msg.result !== undefined) return msg.result;
      } catch (err) {
        if (err.message && !err.message.includes('JSON')) throw err;
      }
    }
    return lastResult;
  }
  const msg = JSON.parse(text || '{}');
  if (msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error));
  return msg.result ?? msg;
}

class McpHttpSession {
  constructor(server) {
    this.server = { ...server };
    this.initialized = false;
    this.capabilities = null;
    this.tools = [];
    this.resources = [];
    this.prompts = [];
  }

  async initialize() {
    if (this.initialized) return;
    const result = await mcpHttpRequest(this.server, 'initialize', {
      protocolVersion: PROTOCOL,
      capabilities: { roots: { listChanged: true }, sampling: {} },
      clientInfo: CLIENT_INFO,
    });
    this.capabilities = result?.capabilities || {};
    try {
      await mcpHttpRequest(this.server, 'notifications/initialized', {});
    } catch {
      /* some servers ignore */
    }
    this.initialized = true;
    return result;
  }

  async listTools() {
    await this.initialize();
    const result = await mcpHttpRequest(this.server, 'tools/list', {});
    this.tools = result?.tools || [];
    return this.tools;
  }

  async callTool(name, args = {}) {
    await this.initialize();
    return mcpHttpRequest(this.server, 'tools/call', { name, arguments: args });
  }

  async listResources() {
    await this.initialize();
    const result = await mcpHttpRequest(this.server, 'resources/list', {});
    this.resources = result?.resources || [];
    return this.resources;
  }

  async readResource(uri) {
    await this.initialize();
    return mcpHttpRequest(this.server, 'resources/read', { uri });
  }

  async listPrompts() {
    await this.initialize();
    const result = await mcpHttpRequest(this.server, 'prompts/list', {});
    this.prompts = result?.prompts || [];
    return this.prompts;
  }

  async getPrompt(name, args = {}) {
    await this.initialize();
    return mcpHttpRequest(this.server, 'prompts/get', { name, arguments: args });
  }
}

/** @type {Map<string, McpSession|McpHttpSession>} */
const sessions = new Map();

function serverIdentity(server) {
  return JSON.stringify([server.id, server.name, server.url, server.endpoint, server.transport, server.command, server.args, server.headers]);
}

function getSession(server) {
  const id = server.id || server.name || server.command || server.url || 'default';
  const previous = sessions.get(id);
  if (previous && serverIdentity(previous.server) === serverIdentity(server)) return previous;
  previous?.stop?.();
  const transport = server.transport || (server.command ? 'stdio' : 'http');
  const session = transport === 'stdio' || server.command ? new McpSession(server) : new McpHttpSession(server);
  sessions.set(id, session);
  return session;
}

async function listRemoteTools(server) {
  return getSession(server).listTools();
}

async function callRemoteTool(server, name, args) {
  return getSession(server).callTool(name, args);
}

async function listRemoteResources(server) {
  return getSession(server).listResources();
}

async function readRemoteResource(server, uri) {
  return getSession(server).readResource(uri);
}

async function listRemotePrompts(server) {
  return getSession(server).listPrompts();
}

async function getRemotePrompt(server, name, args) {
  return getSession(server).getPrompt(name, args);
}

async function describeServer(server) {
  const session = getSession(server);
  await session.initialize();
  const [tools, resources, prompts] = await Promise.all([
    session.listTools().catch(() => []),
    session.listResources().catch(() => []),
    session.listPrompts().catch(() => []),
  ]);
  return {
    ok: true,
    transport: server.transport || (server.command ? 'stdio' : 'http'),
    serverInfo: session.serverInfo || null,
    capabilities: session.capabilities || {},
    tools,
    resources,
    prompts,
  };
}

function stopSession(serverId) {
  const s = sessions.get(serverId);
  if (s?.stop) s.stop();
  sessions.delete(serverId);
}

function stopAllSessions() {
  for (const [id, s] of sessions.entries()) {
    if (s?.stop) s.stop();
    sessions.delete(id);
  }
}

module.exports = {
  McpSession,
  McpHttpSession,
  McpStdioClient: McpSession,
  serverIdentity,
  listRemoteTools,
  callRemoteTool,
  listRemoteResources,
  readRemoteResource,
  listRemotePrompts,
  getRemotePrompt,
  describeServer,
  mcpHttpRequest,
  getSession,
  stopSession,
  stopAllSessions,
};
