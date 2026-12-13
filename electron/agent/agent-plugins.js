'use strict';

const { teamDefinition, normalizeTasks, runTeamReview, boardSummary } = require('./team-review');
const { createMcpDiscovery } = require('./mcp-discovery');

const guides=['systematic-debugging','test-driven-development','requesting-code-review','simplify-code','spike'];
const PLUGINS = Object.freeze({
  'analysis': { label: 'Расширенный анализ', enabled: true },
  'agent-team': { label: 'Команда субагентов', enabled: true },
  'mcp-discovery': { label: 'Поиск инструментов MCP', enabled: false },
});
const PLUGIN_TOOLS = new Set(['development_guide','schedule_task','deep_analysis',teamDefinition.name, 'mcp_find_tools', 'mcp_use_tool']);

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
  const analysis = enabled.analysis && analyze && !ctx.planOnly && ctx.conversationId && ctx.project?.type!=='ssh';
  const schedule=analyze && !ctx.planOnly && ctx.conversationId;
  if (!schedule && !analysis && !team && !discovery) return { tools, close: async () => {} };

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
    if (schedule) await install(()=>({tools:[{
      label:'Задание по расписанию',
      definition:{name:'schedule_task',description:'Только по явной просьбе о регулярном текстовом отчёте. Без действий на ПК. Укажи время daily в формате ЧЧ:ММ или интервал minutes от 5 минут. Для отчёта о нагрузке выбери resources.',
        parameters:{type:'object',properties:{prompt:{type:'string'},daily:{type:'string'},minutes:{type:'number'},resources:{type:'boolean'}},required:['prompt']}},
      async execute(args){
        const {plan,get}=require('./automation');
        const job=plan(args);
        const detail=[job.prompt,job.daily?'Каждый день в '+job.daily:'Каждые '+job.minutes+' мин.',
          'Пока открыт Schai. Возможны расходы на запросы к модели.',
          job.resources?'Модель получит имена процессов, PID и данные о нагрузке.':''].join('\n');
        if (!(await confirmMcp({title:'Создать регулярное задание?',detail}))) throw Error('Создание отменено.');
        ctx.signal?.throwIfAborted();
        const state=await get(ctx.userDataPath).dispatch({...job,action:'create'});
        return {result:{next:new Date(state.jobs[0].next).toISOString()},summary:'Создано. Ответы будут в разделе «Автоматизация».'};
      },
    }]}));
    if (analysis) {
      await install(()=>({tools:[{
        label:'Методика разработки',
        definition:{name:'development_guide',description:'Загрузи встроенную методику для диагностики ошибки, TDD, ревью, упрощения кода или проверки гипотезы. Применяй подходящие шаги с разрешениями Schai.',
          parameters:{type:'object',properties:{name:{type:'string',enum:guides}},required:['name']}},
        async execute({name}) {
          if (!guides.includes(name)) throw Error('Выберите встроенную методику.');
          const body=await require('node:fs/promises').readFile(require('node:path').join(__dirname,'guides',name+'.md'),'utf8');
          return {result:body,summary:'Загружено · '+name};
        },
      }]}));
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
