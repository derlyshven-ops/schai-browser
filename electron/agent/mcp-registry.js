'use strict';

const fs = require('fs');
const path = require('path');
const {
  listRemoteTools,
  callRemoteTool,
  describeServer,
  listRemoteResources,
  readRemoteResource,
  listRemotePrompts,
  getRemotePrompt,
} = require('./mcp-client');

const CATALOG = [
  {
    id: 'filesystem',
    name: 'Filesystem',
    description: 'Доступ к файлам workspace через MCP-совместимый адаптер',
    kind: 'builtin',
  },
  {
    id: 'git',
    name: 'Git',
    description: 'Статус, diff, commit через встроенный git-service',
    kind: 'builtin',
  },
  {
    id: 'metrika',
    name: 'Yandex Metrika',
    description: 'Отчёты Метрики через schai.ru',
    kind: 'schai',
  },
  {
    id: 'google',
    name: 'Google Assistant',
    description: 'Статус Google / брифинг schai.ru',
    kind: 'schai',
  },
  {
    id: 'browser',
    name: 'Browser tools',
    description: 'Инструменты веб-агента для активной вкладки',
    kind: 'builtin',
  },
  {
    id: 'custom-sse',
    name: 'Custom MCP (SSE/HTTP)',
    description: 'Внешний MCP host: stdio/SSE, tools/resources/prompts',
    kind: 'external',
  },
];

function storePath(userDataPath) {
  return path.join(userDataPath, 'mcp-enabled.json');
}

function loadEnabled(userDataPath) {
  try {
    const p = storePath(userDataPath);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    /* empty */
  }
  return {
    enabled: ['filesystem', 'git', 'metrika', 'google', 'browser'],
    servers: [],
  };
}

function saveEnabled(userDataPath, data) {
  fs.writeFileSync(storePath(userDataPath), JSON.stringify(data, null, 2), 'utf8');
  return data;
}

function listMarketplace(userDataPath) {
  const state = loadEnabled(userDataPath);
  return {
    catalog: CATALOG.map((item) => ({
      ...item,
      enabled: state.enabled.includes(item.id),
    })),
    servers: state.servers || [],
  };
}

function setEnabled(userDataPath, id, enabled) {
  const state = loadEnabled(userDataPath);
  const set = new Set(state.enabled || []);
  if (enabled) set.add(id);
  else set.delete(id);
  state.enabled = [...set];
  return saveEnabled(userDataPath, state);
}

function addServer(userDataPath, server) {
  const state = loadEnabled(userDataPath);
  const entry = {
    id: server.id || `mcp-${Date.now().toString(36)}`,
    name: server.name || 'Custom MCP',
    url: server.url || '',
    command: server.command || '',
    args: server.args || [],
    transport: server.transport || (server.command ? 'stdio' : 'http'),
    enabled: true,
  };
  state.servers = [...(state.servers || []).filter((s) => s.id !== entry.id), entry];
  return saveEnabled(userDataPath, state);
}

async function probeServer(userDataPath, serverId) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  const info = await describeServer(server);
  return { ok: true, serverId, ...info };
}

async function callServerTool(userDataPath, serverId, toolName, args) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  if (server.enabled === false) throw new Error('MCP сервер выключен');
  return callRemoteTool(server, toolName, args || {});
}

async function listServerResources(userDataPath, serverId) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  return listRemoteResources(server);
}

async function readServerResource(userDataPath, serverId, uri) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  return readRemoteResource(server, uri);
}

async function listServerPrompts(userDataPath, serverId) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  return listRemotePrompts(server);
}

async function getServerPrompt(userDataPath, serverId, name, args) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  return getRemotePrompt(server, name, args || {});
}

module.exports = {
  listMarketplace,
  setEnabled,
  addServer,
  loadEnabled,
  probeServer,
  callServerTool,
  listServerResources,
  readServerResource,
  listServerPrompts,
  getServerPrompt,
  CATALOG,
};
