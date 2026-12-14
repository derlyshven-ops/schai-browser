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

const cloud = require('./cloud-mcp');
const isCloud = id => typeof id==='string' && /^schai:[a-f0-9]{32}$/.test(id);
const availableHere=(dir,id)=>!(loadEnabled(dir).cloudDisabled || []).includes(id);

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

async function connections(dir,signal) {
  let online;
  try {
    online=await cloud.list(dir,signal);
  } catch(error) {
    signal?.throwIfAborted();
    online={servers:[],message:error.message.startsWith('Войдите') ? error.message : 'Не удалось загрузить MCP Schai.ru. Повторите проверку.'};
  }
  const state=loadEnabled(dir);
  const disabled=new Set(state.cloudDisabled || []);
  const servers=online.servers.map(s=>({...s,siteEnabled:s.enabled,enabled:s.enabled && !disabled.has(s.id)}));
  return {message:online.message,servers:[...servers,...(state.servers||[]).filter(s=>!isCloud(s.id)).map(s=>({...s,cloud:false}))]};
}

async function listMarketplace(userDataPath) {
  const {servers,message}=await connections(userDataPath);
  const state = loadEnabled(userDataPath);
  return {
    message,
    catalog: CATALOG.map((item) => ({
      ...item,
      enabled: state.enabled.includes(item.id),
    })),
    servers: servers.map(s=>({
      id:s.id,name:s.name,enabled:s.enabled!==false,cloud:s.cloud,siteEnabled:s.siteEnabled,
      tools:s.cloud ? s.tools.map(t=>t.name) : undefined, error:!!s.error
    })),
  };
}

function setEnabled(userDataPath, id, enabled) {
  const state = loadEnabled(userDataPath);
  if (isCloud(id)) {
    const disabled=new Set(state.cloudDisabled || []);
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    state.cloudDisabled=[...disabled];
  } else if ((state.servers || []).some(s=>s.id===id)) {
    state.servers.find(s=>s.id===id).enabled=enabled;
  } else {
    if (!CATALOG.some(item=>item.id===id)) throw Error('Неизвестный сервер MCP');
    const set = new Set(state.enabled || []);
    if (enabled) set.add(id);
    else set.delete(id);
    state.enabled = [...set];
  }
  saveEnabled(userDataPath,state);
  return {ok:true};
}

function addServer(userDataPath, server) {
  const state = loadEnabled(userDataPath);
  if (isCloud(server.id) || CATALOG.some(item=>item.id===server.id)) throw Error('Недопустимый ID MCP');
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

async function probeServer(userDataPath, serverId,signal) {
  if (!serverId || isCloud(serverId)) {
    const {servers,message}=await connections(userDataPath,signal);
    if (!serverId) return {message,servers:servers.filter(s=>s.enabled!==false).map(s=>({
      serverId:s.id,name:s.name,source:s.cloud?'Schai.ru':'local',
      tools:s.cloud?s.tools.slice(0,60).map(t=>t.name):undefined,
    }))};
    const s=servers.find(s=>s.id===serverId);
    if (!s?.enabled) throw Error(message || 'Сервер Schai.ru выключен или недоступен.');
    return {ok:true,serverId,tools:s.tools};
  }
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  if (server.enabled===false) throw Error('MCP сервер выключен');
  const info = await describeServer(server);
  return { ok: true, serverId, ...info };
}

async function callServerTool(userDataPath, serverId, toolName, args,signal) {
  if (isCloud(serverId)) {
    if (!availableHere(userDataPath,serverId)) throw Error('MCP сервер выключен');
    return cloud.call(userDataPath,serverId,toolName,args || {},signal,id=>availableHere(userDataPath,id));
  }
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server) throw new Error('MCP сервер не найден');
  if (server.enabled === false) throw new Error('MCP сервер выключен');
  return callRemoteTool(server, toolName, args || {});
}

async function listServerResources(userDataPath, serverId) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server || server.enabled===false) throw new Error('MCP сервер выключен или не найден');
  return listRemoteResources(server);
}

async function readServerResource(userDataPath, serverId, uri) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server || server.enabled===false) throw new Error('MCP сервер выключен или не найден');
  return readRemoteResource(server, uri);
}

async function listServerPrompts(userDataPath, serverId) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server || server.enabled===false) throw new Error('MCP сервер выключен или не найден');
  return listRemotePrompts(server);
}

async function getServerPrompt(userDataPath, serverId, name, args) {
  const state = loadEnabled(userDataPath);
  const server = (state.servers || []).find((s) => s.id === serverId);
  if (!server || server.enabled===false) throw new Error('MCP сервер выключен или не найден');
  return getRemotePrompt(server, name, args || {});
}

module.exports = {
  connections,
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
