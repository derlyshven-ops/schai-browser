'use strict';

const { randomUUID } = require('node:crypto');
const registry = require('./mcp-registry');
const { serverIdentity, listRemoteTools, callRemoteTool } = require('./mcp-client');

const searchDefinition = {
  name: 'mcp_find_tools',
  description: 'Найди инструмент на уже подключённом MCP-сервере по имени или назначению. Если нашли нужный, вызови mcp_use_tool с возвращённым ключом и аргументами по схеме. Поиск на внешнем сервере требует подтверждения.',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string' }, serverId: { type: 'string', description: 'Необязательный ID из списка серверов MCP.' } },
    required: ['query'],
  },
};

const invokeDefinition = {
  name: 'mcp_use_tool',
  description: 'Вызови MCP-инструмент по ключу из mcp_find_tools в текущем задании. Перед передачей аргументов пользователю будет показан запрос подтверждения.',
  parameters: {
    type: 'object',
    properties: { key: { type: 'string' }, arguments: { type: 'object' } },
    required: ['key', 'arguments'],
  },
};

const singleLine = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);

// Load on demand and retain invocation keys only inside the calling agent's scope.
function createMcpDiscovery(ctx, confirm, { loadEnabled = dir=>registry.connections(dir,ctx.signal), list = listRemoteTools, call = callRemoteTool } = {}) {
  const offers = new Map();
  const enabledServers = async () => ((await loadEnabled(ctx.userDataPath)).servers || []).filter((server) => server.enabled !== false);
  async function approve(title, detail) {
    ctx.signal?.throwIfAborted();
    if (!(await confirm({ title, detail }))) throw new Error('Пользователь отклонил запрос MCP.');
    ctx.signal?.throwIfAborted();
  }

  async function search({ query, serverId }) {
    if (typeof query !== 'string' || !query.trim() || query.length > 120) {
      throw new Error('Укажите поисковый запрос до 120 символов.');
    }
    const servers = await enabledServers();
    let local=0;
    const selected = servers.filter(server=>(!serverId || server.id===serverId) && (server.cloud || ++local<=4));
    if (!selected.length) return { result: { tools: [] }, summary: 'Подключите сервер в панели «MCP».' };
    await approve('Разрешить поиск инструментов MCP?', selected.map((server) => singleLine(server.name || server.id, 100)).join('\n'));
    const snapshot = new Map((await enabledServers()).map(s=>[serverIdentity(s),s]));
    const results = await Promise.allSettled(selected.map((server) =>
      snapshot.has(serverIdentity(server)) ? (server.cloud ? snapshot.get(serverIdentity(server)).tools : list(server)) : Promise.reject(new Error('Настройки сервера изменились.'))
    ));
    ctx.signal?.throwIfAborted();
    const terms = query.toLowerCase().trim().split(/\s+/);
    const matches = results.flatMap((result, i) => {
      if (result.status === 'rejected' || !Array.isArray(result.value)) return [];
      return result.value.slice(0, 250).flatMap((tool) => {
        if (!tool || typeof tool.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(tool.name)) return [];
        const description = singleLine(tool.description, 240);
        const text = [tool.name, description, selected[i].name].join(' ').toLowerCase();
        const score = terms.filter((term) => text.includes(term)).length;
        if (!score) return [];
        return [{ server: selected[i], name: tool.name, description, inputSchema: tool.inputSchema, score }];
      });
    }).sort((a, b) => b.score - a.score);
    const tools = [];
    for (const match of matches.slice(0, 5)) {
      const key = randomUUID();
      const schema = JSON.stringify(match.inputSchema || { type: 'object' });
      offers.set(key, { server: match.server, name: match.name });
      tools.push({
        key, serverId: match.server.id, name: match.name, description: match.description,
        inputSchema: schema.length <= 1800 ? JSON.parse(schema) : undefined,
      });
    }
    while (offers.size > 24) offers.delete(offers.keys().next().value);
    const unavailable = selected.filter((_, i) => results[i].status === 'rejected').map((server) => server.id);
    return {
      result: { tools, unavailable },
      summary: ['Найдено инструментов: ' + tools.length, unavailable.length ? 'серверов без ответа: ' + unavailable.length : ''].filter(Boolean).join(' · '),
    };
  }

  async function invoke({ key, arguments: args }) {
    const offer = offers.get(key);
    if (!offer) throw new Error('Сначала найдите инструмент MCP в текущем задании.');
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Нужен объект аргументов.');
    const preview = JSON.stringify(args, null, 2);
    if (preview.length > 2400) throw new Error('Сократите аргументы до 2400 символов для подтверждения.');
    const getServer = async () => (await enabledServers()).find((server) => serverIdentity(server) === serverIdentity(offer.server));
    if (!(await getServer())) throw new Error('Сервер MCP выключен или изменился. Повторите поиск.');
    await approve('Разрешить вызов инструмента MCP?', singleLine(offer.server.name || offer.server.id, 100) + ' / ' + offer.name + '\n\n' + preview);
    const server = await getServer();
    if (!server) throw new Error('Сервер MCP выключен или изменился. Повторите поиск.');
    const result = server.cloud
      ? await registry.callServerTool(ctx.userDataPath,server.id,offer.name,args,ctx.signal)
      : await call(server, offer.name, args);
    ctx.signal?.throwIfAborted();
    if (result?.isError) throw new Error('Сервер сообщил об ошибке инструмента MCP.');
    return { result, summary: 'Ответ сервера получен.' };
  }

  return {
    tools: [
      { definition: searchDefinition, label: 'Поиск инструментов MCP', execute: search },
      { definition: invokeDefinition, label: 'Вызов инструмента MCP', execute: invoke },
    ],
    close: () => offers.clear(),
  };
}

module.exports = { createMcpDiscovery };
