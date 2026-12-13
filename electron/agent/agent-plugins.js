'use strict';

const { teamDefinition, normalizeTasks, runTeamReview, boardSummary } = require('./team-review');
const { createMcpDiscovery } = require('./mcp-discovery');

const PLUGINS = Object.freeze({
  'analysis': { label: 'Расширенный анализ', enabled: true },
  'agent-team': { label: 'Команда субагентов', enabled: true },
  'mcp-discovery': { label: 'Поиск инструментов MCP', enabled: false },
});
const PLUGIN_TOOLS = new Set(['deep_analysis',teamDefinition.name, 'mcp_find_tools', 'mcp_use_tool']);

function pluginSettings(config) {
  return Object.fromEntries(Object.entries(PLUGINS).map(([id, defaults]) => [
    id, typeof config.agentPlugins?.[id] === 'boolean' ? config.agentPlugins[id] : defaults.enabled,
  ]));
}

async function openAgentPlugins(ctx, config, { runReview, confirmMcp, engineId, analyze }) {
  const enabled = pluginSettings(config);
  const team = !!runReview && !!ctx.conversationId && enabled['agent-team'];
  const discovery = !ctx.planOnly && enabled['mcp-discovery'];
  const tools = new Map();
  const analysis = enabled.analysis && analyze && !ctx.planOnly && ctx.conversationId && !ctx.conversationId.startsWith('cloud:') && ctx.project?.type!=='ssh';
  if (!analysis && !team && !discovery) return { tools, close: async () => {} };

  const { Context } = await import('@deepseek-ai/cordis');
  const root = new Context();
  root.provide('schaiTools', tools);
  function install(factory) {
    return root.plugin(Object.assign((plugin) => {
      const capabilities = factory();
      for (const entry of capabilities.tools) plugin.schaiTools.set(entry.definition.name, entry);
      return () => {
        for (const entry of capabilities.tools) tools.delete(entry.definition.name);
        capabilities.close?.();
      };
    }, { inject: ['schaiTools'] }));
  }
  try {
    if (analysis) {
      const used = new Set();
      await install(()=>({tools:[{
        label:'Расширенный анализ',
        definition:{
          name:'deep_analysis',
          description:'Независимая проверка сложного плана, программного решения или многошаговой задачи. Передай вопрос и необходимые факты без секретов. Используй вывод в текущем ответе, действия и проверку результата выполни сам.',
          parameters:{type:'object',properties:{question:{type:'string'},kind:{type:'string',enum:['code','plan']}},required:['question','kind']},
        },
        async execute({question,kind}) {
          const mode=kind==='code' && ctx.project?.path?'dsh':'hermes';
          if (used.has(mode) || typeof question!=='string' || !question.trim() || question.length>12000)
            throw Error('Проверьте запрос. Доступна одна проверка каждого типа за ход.');
          used.add(mode);
          const result=await analyze(mode,question);
          if (result==='Запуск отменён.') throw Error(result);
          return {result:result.split('\n\nСессия ')[0],summary:'Дополнительный анализ завершён'};
        },
      }]}));
    }
    if (team) {
      let teamStarted = false;
      await install(() => ({ tools: [{
        definition: teamDefinition,
        label: 'Команда субагентов',
        async execute(args) {
          if (teamStarted) throw new Error('Команда уже была запущена для этого сообщения.');
          const tasks = normalizeTasks(args.tasks);
          teamStarted = true;
          const board = await runTeamReview({
            userDataPath: ctx.userDataPath,
            conversationId: ctx.conversationId,
            workspace: ctx.workspace,
            engineId,
            replaceUnfinished: !!ctx.teamOnly,
            signal: ctx.signal,
            onProgress: (content) => ctx.onEvent({ type: 'status', content: 'Команда · ' + content }),
            runReview,
          }, tasks);
          return { result: board, summary: boardSummary(board) };
        },
      }] }));
    }
    if (discovery) await install(() => createMcpDiscovery(ctx, confirmMcp));
  } catch (error) {
    await root.fiber.dispose();
    throw error;
  }
  return { tools, close: () => root.fiber.dispose() };
}

module.exports = { PLUGINS, PLUGIN_TOOLS, pluginSettings, openAgentPlugins };
