'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { planPage, beginPage, compactPage, pagePrompt, deniesControl } = require('../electron/agent/browser-turn');
const { runAgentLoop, splitDependentBatch } = require('../electron/agent/agent-loop');
const { toolDefs } = require('../electron/agent/tools');
const { BROWSER_TOOLS } = require('../electron/agent/tool-profiles');
const defs=toolDefs().filter(t=>BROWSER_TOOLS.has(t.name));
const task='Нужно в Русторе пройти верификацию пользователя, чтобы продолжать публиковать приложения';
const consoleTab={id:'a',title:'Console',url:'https://console.rustore.ru/app'};
const other={id:'b',title:'Новости',url:'https://schai.ru/feed',selected:true};
function ctx(text=task,tabs=[other,consoleTab]){
  return {conversationId:'chat',project:{id:'p'},text,toolProfile:'system',onEvent(){},
    helpers:{listTabs:()=>tabs,getActiveTab:()=>consoleTab}};
}
test('match requested site, explicit tab wins, other sites stay private',()=>{
  assert.equal(planPage(ctx()).target.id,'a');
  assert.equal(planPage({...ctx(),explicitTabId:'b'}).target.id,'b');
  assert(!planPage(ctx(task,[other])).target);
  assert(!planPage(ctx(task,[{...consoleTab,url:'https://rustore.ru.example.org'}])).target);
  assert(!planPage(ctx(task,[consoleTab,{...consoleTab,id:'c'}])).target);
});
test('reading this page always gets a fresh observation, even without a verb like click',()=>{
  for(const input of ['На этой странице найди типы установщиков','Что на открытой странице?', 'Summarize this page']){
    assert.equal(planPage(ctx(input)).target.id,'b');
    assert.equal(planPage({...ctx(input),explicitTabId:'a'}).target.id,'a');
  }
  assert.equal(planPage(ctx('На этой странице исправь код в файле')),null);
});
test('explicit references to the current tab select its snapshot, without selecting arbitrary tabs',()=>{
  for (const input of [
    'Посмотри открытую вкладку и сверь накладную',
    'На текущей вкладке сколько коробок?',
    'Проверь активную вкладку',
    'Что в этой вкладке?',
    'Что показывает открытая вкладка?',
  ]) {
    assert.equal(planPage(ctx(input)).target.id,other.id);
    assert.equal(planPage({...ctx(input),explicitTabId:consoleTab.id}).target.id,consoleTab.id);
    assert.equal(planPage(ctx(input,[consoleTab])).target,undefined);
  }
  assert.ok(!planPage(ctx('Какие вкладки открыты?')).target);
  assert.ok(!planPage(ctx('Покажи список открытых вкладок'))?.target);
  assert.equal(planPage(ctx('На текущей вкладке исправь код в файле')),null);
});
test('a site mentioned in a question cannot override the current tab',()=>{
  const github = {id:'gh',title:'GitHub',url:'https://github.com/'};
  const current = {id:'docs',title:'Docs',url:'https://docs.example.org/',selected:true};
  const c = ctx('Прочитай текущую вкладку и найди упоминания GitHub', [current, github]);
  c.helpers.getCurrentTabId = () => current.id;
  assert.equal(planPage(c).target.id, current.id);
  c.text = 'Прочитай эту страницу в браузере и найди GitHub';
  assert.equal(planPage(c).target.id, current.id);
  assert.equal(planPage({...c,explicitTabId:github.id}).target.id, github.id);
});

test('source questions require a read and method names are not file references',async()=>{
  for (const question of ['объясни реализацию', 'покажи её реализацию', 'объясни, как она работает',
    'объясни, что она делает', 'что делает функция', 'что она возвращает', 'объясни, как функция calc работает']) {
    const file = question === 'объясни, что она делает' ? 'src/first folder/calc.js' : 'src/calc.js';
    const c = ctx('Найди по индексу кода функцию, укажи путь и ' + question, []);
    c.workspace = process.cwd();
    const events = [];
    c.onEvent = event => events.push(event);
    const answer = 'В ' + file + ' метод Math.max ограничивает значение a/b (формула a / b).';
    const replies = [
      '<tool_call>{"name":"codebase_search","arguments":{"query":"calc"}}</tool_call>',
      answer,
      '<tool_call>{"name":"read_file","arguments":' + JSON.stringify({ path: file }) + '}</tool_call>',
      answer,
    ];
    const calls = [];
    await runAgentLoop(c, {classic:true,modelInfo:{id:'test'},config:{},systemPrompt:'test',maxRounds:5},{
      toolDefs,
      askModel: async()=>({content:replies.shift()}),
      runToolStep: async({step})=>{
        calls.push(step.tool);
        return {result: step.tool === 'codebase_search'
          ? {hits:[{relative:file}]}
          : {path:file, content:'return Math.max(0, a/b);'}};
      },
    });
    assert.deepEqual(calls, ['codebase_search','read_file']);
    assert.equal(events.find(e=>e.type==='assistant').content,answer);
  }
});

test('a second unverified path cannot be hidden by a verified path containing spaces', async () => {
  const file = 'src/first folder/calc.js';
  for (const answer of [file + ' и src/other.js', file + ' и src/other.toml', '[' + file + '](src/other)']) {
    const c = ctx('Найди по индексу кода функцию и укажи путь', []);
    c.workspace = process.cwd();
    const events = [];
    c.onEvent = event => events.push(event);
    const replies = ['<tool_call>{"name":"codebase_search","arguments":{"query":"calc"}}</tool_call>'];
    await runAgentLoop(c, {classic:true,modelInfo:{id:'test'},config:{},systemPrompt:'test',maxRounds:4},{
      toolDefs,
      askModel: async () => ({content:replies.shift() || answer}),
      runToolStep: async () => ({result:{hits:[{relative:file}]}}),
    });
    assert.match(events.find(e=>e.type==='assistant').content, /Не удалось подтвердить/);
  }
});

test('a background target cannot stand in for an unavailable current tab',()=>{
  const c=ctx('Проверь активную вкладку');
  c.helpers.getCurrentTabId=()=> 'blank-tab';
  assert.ok(planPage(c).blocked);
  assert.equal(planPage({...c,explicitTabId:'a'}).target.id,'a');
  c.helpers.getCurrentTabId=()=> 'a';
  assert.equal(planPage(c).target.id,'a');
});

test('a list-only request never submits a page snapshot, even after a model asks for one',async()=>{
  const c=ctx('Покажи список вкладок, не читай открытую вкладку');
  c.pagePlan=planPage(c);
  assert.equal(c.pagePlan.listOnly,true);
  assert.equal(c.pagePlan.target,null);
  const calls=[];
  const messages=[];
  await runAgentLoop(c,{
    classic:false,modelInfo:{id:'test'},config:{stream:false},systemPrompt:pagePrompt(defs,false),maxRounds:4,
  },{
    toolDefs:()=>defs,
    askModel:async input=>{
      messages.push(input.messages.at(-1).content);
      return {content:messages.length===1?'<tool_call>{"name":"browser_snapshot","arguments":{}}</tool_call>':'Две вкладки.'};
    },
    runToolStep:async ({step})=>{
      calls.push(step.tool);
      return {tool:step.tool,result:{tabs:c.helpers.listTabs()}};
    },
  });
  assert.deepEqual(calls,['browser_tabs']);
  assert.match(messages[0],/browser_tabs/);
  assert.doesNotMatch(messages[0],/browser_snapshot/);
  assert.ok(planPage(ctx('Не открывай активную вкладку')).blocked);
});

test('disabled control, local work, files and planning keep the normal tool policy',()=>{
  for(const extras of [{planOnly:true},{attachments:[{}]},{canControlPage:()=>false},{ideContext:{viewer:{path:'a.md'}}},{reviewOnly:true}]){
    assert.equal(planPage({...ctx(),...extras}),null);
  }
  for(const input of ['готово','исправь код браузера','открой файл на сайте и сохрани в папке','как дела?']){
    assert.equal(planPage(ctx(input)),null);
  }
});
test('a browser turn links to the same chat and identity, invalidates on cross-site redirect',()=>{
  const c=ctx(); beginPage(c,'one');
  c.onEvent({type:'tool_result',ok:true,tool:'browser_snapshot'});
  assert.equal(beginPage(ctx('готово'),'two'),null);
  assert.equal(beginPage({...ctx('готово'),conversationId:'chat2'},'one'),null);
  assert(beginPage(ctx('готово',[other]),'one').blocked);
  assert(beginPage(ctx('готово',[{...other,id:'a'}]),'one').blocked);
  const next=beginPage(ctx('готово'),'one');
  assert.equal(next.target.id,'a');
  assert.equal(next.task,task);
});
test('older local chats can resume from history even without an in-memory pin',()=>{
  const p=planPage({...ctx('продолжай'),history:[{role:'user',content:task},{role:'assistant',content:'browser_snapshot: Console. Войдите и напишите готово'}]});
  assert.equal(p.task,task);assert.equal(p.target.id,'a');
});
test('compact snapshot retains last menu, drops secret field and query parameters',()=>{
  const items=Array.from({length:81},(_,i)=>({tag:'button',ref:'e'+i,text:'entry'.repeat(30)}));
  items[0]={ref:'e0',tag:'input',type:'password',value:'private',text:'private',sensitive:true};
  items[80]={ref:'e80',tag:'div',label:'Меню профиля',href:'https://test.org/?private'};
  const view=JSON.stringify(compactPage({url:'https://test.org/?private',items}));
  assert.doesNotMatch(view,/private/);assert.match(view,/e80 div Меню профиля/);assert(view.length<14000);
  assert(pagePrompt(defs,false).length<5500);
});
test('a compact snapshot keeps frame text separate and reports missing frames without exposing URLs',()=>{
  const snapshot = {
    items:[], text:'Остаток 44 коробки', frameText:'Отгружено 17 коробок',
    iframes:[{reachable:true,url:'https://example.org/a?private'},{reachable:false,url:'https://example.org/b?private'}],
  };
  const view = compactPage(snapshot);
  assert.equal(view.text,snapshot.text);
  assert.equal(view.frameText,snapshot.frameText);
  assert.equal(view.iframeCount,2);
  assert.equal(view.unreadableFrames,1);
  assert.doesNotMatch(JSON.stringify(view),/private/);
  const long = compactPage({...snapshot, text:'Склад '.repeat(500), frameText:'Поставка '.repeat(500),
    items:Array.from({length:550},(_,i)=>({tag:'button',ref:'e'+i,text:'Открыть заказ'.repeat(10)}))});
  assert.match(long.text,/Склад/);
  assert.match(long.frameText,/Поставка/);
  assert.ok(long.frameTextTruncated);
  assert.ok(JSON.stringify(long).length<=13500);
  assert.match(long.items.at(-1),/e549/);
});
test('serialized snapshots keep valid JSON, source text and the final ref under the size limit',()=>{
  const {serializeResult}=require('../electron/agent/agent-loop');
  for (const count of [110,300,360]) {
    const items = Array.from({length:count},(_,i)=>({tag:'a',ref:'e'+i,text:'Открыть заказ'.repeat(10)}));
    const snapshot = {items, text:'Строка\n\n'.repeat(300), frameText:'"\n'.repeat(1000),iframes:[{reachable:true}]};
    const encoded=serializeResult('browser_snapshot','view1',snapshot);
    const json=encoded.slice(encoded.indexOf('\n')+1,encoded.lastIndexOf('\n'));
    const view=JSON.parse(json);
    assert.ok(json.length<=13500);
    assert.ok(view.text && view.frameText && view.frameTextTruncated);
    assert.match(view.items.at(-1),new RegExp('^e'+(count-1)+' '));
  }
  const view=compactPage({items:[],text:'Остаток',frameText:'Сверка',textTruncated:true,frameTextTruncated:true});
  assert.ok(view.textTruncated && view.frameTextTruncated);
});
test('do not send two precomputed clicks before seeing updated references',()=>{
  const batch=splitDependentBatch([{name:'browser_click'},{name:'browser_click'}]);
  assert.equal(batch.run.length,1);assert.equal(batch.deferred.length,1);
});
test('page text reads current frames and discards data collected during navigation', async () => {
  const { browserPageText } = require('../electron/browser/page-agent');
  let url = 'https://example.org/archive';
  let frameText = 'Ноябрь: 7340 ₽';
  let navigateDuringRead = false;
  const frame = {
    url: 'https://prices.example.net/current',
    isDestroyed: () => false,
    async executeJavaScript() {
      if (navigateDuringRead) url = 'https://example.org/december';
      return { url: this.url, title: 'Тарифы', text: frameText };
    },
  };
  const mainFrame = {};
  mainFrame.framesInSubtree = [mainFrame, frame];
  const webContents = {
    mainFrame,
    getURL: () => url,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    async executeJavaScript() { return { url, title: 'Прайс', text: 'Услуги компании' }; },
  };

  assert.match((await browserPageText(webContents)).text, /7340/);
  frameText = 'Декабрь: 2520 ₽';
  const updated = await browserPageText(webContents);
  assert.match(updated.frameText, /2520/);
  assert.doesNotMatch(updated.text, /7340/);

  navigateDuringRead = true;
  await assert.rejects(browserPageText(webContents), /Страница изменилась во время чтения/);
  mainFrame.framesInSubtree = [mainFrame];
  const next = await browserPageText(webContents);
  assert.equal(next.url, 'https://example.org/december');
  assert.doesNotMatch(JSON.stringify(next), /7340|2520|prices.example.net/);
});
test('a same-URL reload cannot mix the old document with the new embedded frame',async()=>{
  const {EventEmitter}=require('node:events');
  const {browserSnapshot}=require('../electron/browser/page-agent');
  const wc=new EventEmitter();
  const url='https://example.org/orders';
  wc.getURL=()=>url;
  wc.isDestroyed=()=>false;
  wc.isLoadingMainFrame=()=>false;
  wc.mainFrame={};
  let reads=0;
  wc.executeJavaScript=async code=>{
    if (!code.includes('const composers = items.filter')) return true;
    reads++;
    if (reads===1) wc.emit('did-start-navigation',{url,isMainFrame:true});
    return { url, title:'Склад', text:reads===1?'Старый остаток':'Новый остаток', items:[] };
  };
  const result=await browserSnapshot(wc);
  assert.equal(result.text,'Новый остаток');
  assert.equal(reads,2);
  assert.equal(wc.listenerCount('did-start-navigation'),0);
});

test('an already pending reload cannot publish mixed page and frame data', async () => {
  const { EventEmitter } = require('node:events');
  const { readStablePage } = require('../electron/browser/cdp-pierce');
  const wc = new EventEmitter();
  const url = 'https://example.org/orders';
  wc.getURL = () => url;
  wc.mainFrame = {};
  let loading = true;
  wc.isLoadingMainFrame = () => loading;
  let reads = 0;
  const capture = async () => {
    reads++;
    if (reads === 1) {
      loading = false;
      wc.emit('did-navigate', {}, url);
      return { url, text: 'Старый остаток', frameText: 'Новая поставка' };
    }
    return { url, text: 'Новый остаток', frameText: 'Новая поставка' };
  };
  await assert.rejects(readStablePage(wc, capture), /изменилась/);
  assert.equal(reads, 0);
  loading = false;
  assert.equal((await readStablePage(wc, capture)).text, 'Новый остаток');
  assert.equal(reads, 2);
  assert.equal(wc.listenerCount('did-start-navigation'), 0);
  assert.equal(wc.listenerCount('did-navigate'), 0);
});

test('navigation to another address or repeated reloads discard the snapshot without reading indefinitely',async()=>{
  const {EventEmitter}=require('node:events');
  const {readStablePage}=require('../electron/browser/cdp-pierce');
  const url='https://example.org/orders';
  const wc=new EventEmitter();
  wc.getURL=()=>url;
  wc.isDestroyed=()=>false;
  wc.isLoadingMainFrame=()=>false;
  for (const next of ['https://example.org/other',url]) {
    let reads=0;
    await assert.rejects(readStablePage(wc,async()=>{
      reads++;
      wc.emit('did-start-navigation',{url:next,isMainFrame:true});
      return {url,text:'Устаревшее значение'};
    }),/изменилась/);
    assert.equal(reads,next===url?2:1);
    assert.equal(wc.listenerCount('did-start-navigation'),0);
  }
  const result=await readStablePage(wc,async()=>{
    wc.emit('did-start-navigation',{url:'https://example.org/subframe',isMainFrame:false});
    return {url,text:'Основная страница'};
  });
  assert.equal(result.text,'Основная страница');
});

test('a late text read cannot remove the frame references of a newer snapshot',async()=>{
  const {EventEmitter}=require('node:events');
  const {browserPageText,browserSnapshot}=require('../electron/browser/page-agent');
  const {inspectPierceRef}=require('../electron/browser/cdp-pierce');
  const wc=new EventEmitter();
  const url='https://example.org/orders';
  wc.getURL=()=>url;
  wc.isDestroyed=()=>false;
  wc.isLoadingMainFrame=()=>false;
  wc.mainFrame={};
  wc.mainFrame.framesInSubtree=[wc.mainFrame];
  let resume;
  const gate=new Promise(resolve=>{resume=resolve;});
  let initial=true;
  wc.executeJavaScript=async()=>{
    if (initial) {
      initial=false;
      await gate;
    }
    return {url,items:[],text:'Заказы'};
  };
  const text=browserPageText(wc);
  wc.emit('did-start-navigation',{url,isMainFrame:true});
  wc.debugger={
    isAttached:()=>true,
    async sendCommand(command){
      if(command==='Page.getFrameTree')return {frameTree:{frame:{id:'main',url},childFrames:[
        {frame:{id:'child',parentId:'main',url:url+'/frame'}},
      ]}};
      if(command==='Runtime.evaluate')return {result:{value:{items:[{text:'Сверить',tag:'button',x:40,y:80}]}}};
      return {};
    },
  };
  const snapshot=await browserSnapshot(wc);
  const ref=snapshot.items.find(item=>item.text==='Сверить').ref;
  resume();
  await text;
  assert.equal(inspectPierceRef(wc,ref)?.tag,'button');
});
test('a failed initial observation cannot be presented to the model as the current page',async()=>{
  const c=ctx('Посмотри открытую вкладку');
  c.pagePlan=planPage(c);
  let asked=false;
  await assert.rejects(runAgentLoop(c,{
    classic:false,modelInfo:{id:'test'},config:{stream:false},systemPrompt:pagePrompt(defs,false),
  },{
    toolDefs:()=>defs,
    askModel:async()=>{asked=true;return {content:'Готово'};},
    runToolStep:async()=>({error:'Страница изменилась во время чтения.'}),
  }),/изменилась/);
  assert.equal(asked,false);
});

test('false denial on login resume triggers a fresh read, then one click only',async()=>{
  const refusal='У меня сейчас нет доступного действия для открытия меню';
  assert(deniesControl(refusal));
  assert(deniesControl('У меня сейчас нет доступа к браузерным действиям в этой сессии'));
  const seen=[],events=[];
  const c=ctx('готово');c.pagePlan={target:consoleTab,task,again:true};c.onEvent=e=>events.push(e);
  const call='<tool_call>{"name":"browser_click","arguments":{"ref":"e9"}}</tool_call>';
  const replies=[refusal,call,call,'Подтвердите личность в окне.'];
  await runAgentLoop(c,{classic:true,modelInfo:{id:'schai-gpt'},config:{},systemPrompt:pagePrompt(defs,false),userText:task,maxRounds:5},{
    toolDefs:()=>defs,
    async runToolStep({step}){
      seen.push(step.tool);
      return {tool:step.tool,result:step.tool==='browser_snapshot'?{items:[{ref:'e9',label:'Меню'}]}:{ok:true}};
    },
    async askModel({text}){
      assert(seen.length>0);assert.match(text,/Русторе/);return {content:replies.shift()};
    }
  });
  assert.deepEqual(seen,['browser_snapshot','browser_snapshot','browser_click','browser_snapshot']);
  assert.match(events.find(e=>e.type==='assistant').content,/Подтвердите/);
});

test('Composer field aliases preserve false and empty strings, malformed batch cannot clear a field',async()=>{
  const {normalizeAgentToolCall}=require('../electron/agent/stream-filter');
  const {executeTool}=require('../electron/agent/tools');
  const {args}=normalizeAgentToolCall({tool:'browser_fill',args:{fields:[
    {ref:'e0',text:'Анна'},{ref:'e1',checkbox:true},{ref:'e2',checked:false},{ref:'e3',text:''},{ref:'e4',option:'Москва'}
  ]}});
  assert.deepEqual(args.fields.map(f=>f.value),['Анна',true,false,'','Москва']);
  await assert.rejects(executeTool('browser_fill',{fields:[{ref:'e1'}]},
    {toolProfile:'system',helpers:{getActiveWebContents:()=>({isDestroyed:()=>true})}}),/Значения не изменены/);
});
test('disabled page control blocks the new keyboard and navigation tool',()=>{
  assert.equal(require('../electron/agent/tool-profiles').isSidebarToolAllowed('browser_control',false),false);
});

test('premium chat retains the browser protocol and latest observation after many actions',async t=>{
  const http=require('../electron/agent/http-fetch');
  let payload;
  t.mock.method(http,'schaiFetch',async (_url,opts)=>{
    assert.equal(opts.headers['X-Schai-Desktop'],'1');
    payload=JSON.parse(opts.body);
    return new Response('data: {"delta":"OK"}\n\ndata: [DONE]\n\n');
  });
  const api=require.resolve('../electron/agent/schai-api');
  const prior=require.cache[api];
  delete require.cache[api];
  t.after(()=>{delete require.cache[api];if(prior)require.cache[api]=prior;});
  const {chatPremium}=require(api);
  const prompt={role:'system',content:pagePrompt(defs,false)};
  const history=Array.from({length:40},(_,i)=>({role:i%2?'user':'assistant',content:'Step '+i}));
  await chatPremium({accessToken:'fixture',messages:[prompt,...history]});
  assert.deepEqual(payload.messages,[prompt,...history.slice(-27)]);
  await chatPremium({accessToken:'fixture',messages:history});
  assert.deepEqual(payload.messages,history.slice(-28));
});
test('VK Cloud task reuses a verified host or opens a new tab before inference',async()=>{
  const goal='можешь зайти на вк клауд и посчитать на сколько мне денег хватит до какого числа? т е когда оплачивать тариф';
  const cloud={id:'vk',url:'https://msk.cloud.vk.ru/app/billing'};
  assert.equal(planPage(ctx(goal,[other,cloud])).target.id,'vk');
  assert.equal(planPage(ctx(goal,[{...cloud,url:'https://msk.cloud.vk.ru.example.org/'}])).target,null);
  assert.equal(planPage(ctx('Не заходи на сайт и не открывай VK Cloud'))?.openUrl||'','');
  const c=ctx(goal,[other]);
  c.helpers.getActiveTab=()=>cloud;
  c.pagePlan=planPage(c);
  const seen=[];
  await runAgentLoop(c,{classic:false,modelInfo:{id:'subscription:codex'},config:{},systemPrompt:pagePrompt(defs,false),userText:goal,maxRounds:2},{
    toolDefs:()=>defs,
    async runToolStep({step}){
      seen.push(step.tool);
      if(step.tool==='browser_navigate')assert.deepEqual(step.args,{url:'https://msk.cloud.vk.ru/app/',newTab:true});
      return {tool:step.tool,result:step.tool==='browser_snapshot'?{items:[],text:'Баланс 100, расход 10 в день'}:cloud};
    },
    async askModel({messages}){
      assert.deepEqual(seen,['browser_navigate','browser_snapshot']);
      assert.match(messages.at(-1).content,/Баланс/);
      return {content:'Денег хватит на 10 дней.'};
    },
  });
  assert.equal(seen.length,2);
});
test('all registered tools are discoverable without a keyword, unavailable tools stay hidden',()=>{
  const {catalog,describe,guidance}=require('../electron/agent/tool-catalog');
  const tools=toolDefs(),index=catalog(tools);
  const registry=new Map(tools.map(d=>[d.name,d]));
  for(const d of tools){
    assert(index.split('\n').some(line=>line.startsWith(d.name+'(')),d.name);
    assert.deepEqual(describe(registry,{names:[d.name]}).tools[0].parameters,d.parameters);
  }
  assert(!guidance([],false).includes('browser'));
  assert(describe(new Map(),{names:['run_terminal']}).tools[0].error);
});

const {commandIssue}=require('../electron/agent/command-outcome');
test('commands distinguish transport, pending sessions, missing exits and completed exits',()=>{
  for(const [tool,key] of [['ssh_exec','code'],['run_terminal','exitCode'],['exec_command','exit_code'],['write_stdin','exit_code']]){
    assert.match(commandIssue(tool,{running:false,[key]:28}),/28/);
    assert.match(commandIssue(tool,{running:false,[key]:null}),/без кода/);
    assert.equal(commandIssue(tool,{running:false,[key]:0}),'');
  }
  assert.equal(commandIssue('exec_command',{running:true}),'');
  assert.equal(commandIssue('run_terminal',{stdout:'ok'}),'');
  assert.equal(commandIssue('browser_snapshot',{code:28}),'');
});

async function diagnosticTurn(first,answers){
  const commands=[],prompts=[],events=[];
  const c=ctx('На сервере проверь, работают ли боты?',[]);
  c.onEvent=e=>events.push(e);
  const command=command=>'<tool_call>'+JSON.stringify({name:'ssh_exec',arguments:{hostId:'example',command}})+'</tool_call>';
  const replies=[command('direct-check'),...answers.map(a=>a==='proxy-check'?command(a):a)];
  await runAgentLoop(c,{classic:true,modelInfo:{id:'schai-gpt'},config:{},systemPrompt:'test',userText:c.text,maxRounds:7},{
    toolDefs:()=>toolDefs().filter(t=>t.name==='ssh_exec'),
    async runToolStep({step}){
      commands.push(step.args.command);
      return commands.length===1?first:{result:{code:0,stdout:'HTTP 200'}};
    },
    async askModel({text}){prompts.push(text);return {content:replies.shift()||'unexpected'};}
  });
  return {commands,prompts,answer:events.find(e=>e.type==='assistant')?.content};
}

test('SSH partial failure retains evidence and prompts one independent check without a reviewer',async()=>{
  const {commands,prompts,answer}=await diagnosticTurn({result:{code:28,stdout:'partial',stderr:'timeout'},error:'exit 28'},
    ['Связь не подтверждена.','proxy-check','Бот доступен через прокси.']);
  assert.deepEqual(commands,['direct-check','proxy-check']);
  for(const text of ['partial','timeout','28'])assert(prompts[1].includes(text));
  assert.match(prompts[2],/прокси/);
  assert.match(answer,/доступен/);
});

test('denying a page action stops the turn before retries or other pending actions', async () => {
  for (const name of ['browser_type', 'browser_fill', 'browser_click', 'browser_control']) {
    const c = ctx('Заполни черновик на текущей вкладке');
    c.pagePlan = planPage(c);
    const calls = [];
    const answers = [];
    c.onEvent = event => {
      if (event.type === 'assistant') answers.push(event.content);
    };
    await runAgentLoop(c, {
      classic: false, modelInfo: { id: 'cursor/composer-2.5-fast' }, config: {},
      systemPrompt: pagePrompt(defs, true), maxRounds: 4,
      nativeTools: defs.map(t => ({ type: 'function', function: t })),
    }, {
      toolDefs: () => defs,
      async askModel() {
        calls.push('model');
        return { tool_calls: [
          { id: 'a', type: 'function', function: { name, arguments: '{"ref":"e0","text":"Черновик"}' } },
          { id: 'b', type: 'function', function: { name: 'browser_snapshot', arguments: '{}' } },
        ] };
      },
      async runToolStep({ step }) {
        calls.push(step.tool);
        if (step.tool === 'browser_snapshot') return { result: { items: [{ ref: 'e0' }] } };
        return { error: 'denied' };
      },
    });
    assert.deepEqual(calls, ['browser_snapshot', 'model', name]);
    assert.equal(answers.length, 1);
    assert.match(answers[0], /Вы отклонили.*Действие не выполнено.*Задача остановлена/);
  }
});

test('SSH refusal stops before another model call, including pending actions', async () => {
  for (const sshRefusal of ['host', 'action', 'key']) {
    const r = await diagnosticTurn({ error: 'denied', sshRefusal }, ['Связь не подтверждена.']);
    assert.equal(r.prompts.length, 1);
    assert.equal(r.commands.length, 1);
    assert.match(r.answer, /Вы отклонили.*Задача остановлена/);
  }
  const tools = toolDefs().filter(t => ['sftp_write', 'ssh_exec'].includes(t.name));
  const events = [];
  const c = ctx('Обнови файл на сервере', []);
  c.onEvent = event => events.push(event);
  const seen = [];
  await runAgentLoop(c, {
    classic: false, modelInfo: { id: 'cursor/composer-2.5-fast' }, config: {}, systemPrompt: 'test',
    nativeTools: tools.map(t => ({ type: 'function', function: t })), maxRounds: 4,
  }, {
    toolDefs: () => tools,
    async askModel() {
      seen.push('model');
      return { tool_calls: [
        { id: 'a', type: 'function', function: { name: 'sftp_write', arguments: JSON.stringify({
          hostId: 'fixture', path: 'sample.txt', content: 'sample',
        }) } },
        { id: 'b', type: 'function', function: { name: 'ssh_exec', arguments: JSON.stringify({
          hostId: 'fixture', command: 'wc -c sample.txt',
        }) } },
      ] };
    },
    async runToolStep({ step }) {
      seen.push(step.tool);
      return { error: 'denied', sshRefusal: 'action' };
    },
  });
  assert.deepEqual(seen, ['model', 'sftp_write']);
  assert.match(events.find(e => e.type === 'assistant').content, /Вы отклонили действие по SSH/);
});

test('do not loop or retry a conclusive command result',async()=>{
  const server = await diagnosticTurn({error:'denied'},['Сервер отказал в доступе.']);
  assert.equal(server.prompts.length,2);
  assert.match(server.answer,/Сервер отказал/);
  const success = await diagnosticTurn({result:{code:0}},['Связь не подтверждена.']);
  assert.equal(success.prompts.length,2);
  const r=await diagnosticTurn({result:{code:28}},['Связь не подтверждена.','Нет данных, связь не подтверждена.']);
  assert.equal(r.prompts.length,3);
  assert.equal(r.commands.length,1);
});

test('the two chat surfaces use automatic browser context and only settings exposes preferences', () => {
  const read = name => require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer', name), 'utf8');
  const agent = read('system-agent.html');
  assert.doesNotMatch(agent + read('system-agent.js'), /agentTargetTab|refreshAgentTabs|data-open-setup|id="openSetupBtn"|id="autoRail"/);
  assert.doesNotMatch(read('index.html') + read('app.js'), /agentPageTarget|openLocalAgent|agentPageHeadToggle/);
  const drawer = agent.slice(agent.indexOf('id="setupDrawer"')).split('</aside>')[0];
  for (const id of ['clientsOpen','automationOpen','setupPc','setupMemory','setupSsh','setupModels']) {
    assert.equal(agent.split('id="' + id + '"').length, 2);
    assert(drawer.includes('id="' + id + '"'));
  }
  for (const section of ['editor','explorer','panels'])
    assert.equal(agent.split('data-layout-toggle="' + section + '"').length, 2);
  assert.equal(planPage(ctx('Что на этой странице?')).target.id, other.id);
  assert.equal(planPage(ctx(task)).target.id, consoleTab.id);
  assert.equal(planPage({...ctx(task),canControlPage:()=>false}), null);
});

test('delayed or stale settings cannot save empty notes or overwrite loaded memory', async () => {
  const js = require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer/system-agent.js'), 'utf8');
  const pending = [], writes = [];
  let save;
  const els = { drawer: { hidden: true, querySelectorAll: () => [] }, backdrop: {},
    openSetupBtn: { setAttribute() {} }, memoryName: { value: '' }, memoryNotes: { value: '' },
    saveMemoryBtn: { addEventListener(_event, cb) { save = cb; } } };
  const context = { els, document: { getElementById: () => ({}) }, appendStatus() {},
    window: { schaiSystem: { getConfig: () => new Promise(resolve => pending.push(resolve)),
      sshList: async () => [], saveMemory: async data => writes.push(data) } },
    renderSetup: (_, memory) => {
      els.memoryName.value = memory.displayName;
      els.memoryNotes.value = memory.notes;
    } };
  require('node:vm').runInNewContext(
    js.slice(js.indexOf('let setupRevision ='), js.indexOf('let externalProviders =')) +
    js.slice(js.indexOf('function lockSetup('), js.indexOf('function renderSetup(')) +
    js.slice(js.indexOf('els.saveMemoryBtn.addEventListener'), js.indexOf('function showSshAuth(')), context);
  context.setDrawerOpen(true);
  const slow = context.refreshSetup();
  assert(els.memoryName.disabled && els.memoryNotes.disabled && els.saveMemoryBtn.disabled);
  await save();
  assert.equal(writes.length, 0);
  context.setDrawerOpen(false);
  context.setDrawerOpen(true);
  const fresh = context.refreshSetup();
  pending[1]({ memory: { displayName: 'Current', notes: 'Keep this' } });
  await fresh;
  els.memoryName.value = 'Updated';
  pending[0]({ memory: { displayName: 'Old', notes: 'Outdated' } });
  await slow;
  await save();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].displayName, 'Updated');
  assert.equal(writes[0].notes, 'Keep this');
});

test('page permission reflects the stored choice with a hidden agent panel', () => {
  const read = name => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', name), 'utf8');
  const main = read('electron/main.js');
  const app = read('renderer/app.js');
  const vm = require('node:vm');
  const checkbox = {};
  let config = {};
  const context = {
    peekConfig: () => config,
    shouldShowAgentPanelView: () => false,
    document: { getElementById: id => id === 'agentPageToggle' ? checkbox : id === 'agentPageStatus' ? {} : null },
  };
  vm.runInNewContext(main.slice(main.indexOf('function agentPageControlUserOff('),
    main.indexOf('function agentPageReadEnabled(')) +
    app.slice(app.indexOf('function renderAgentPageButton('), app.indexOf('\n}', app.indexOf('function renderAgentPageButton(')) + 2), context);
  assert(main.includes('agentPagePermission: !agentPageControlUserOff()'));
  assert(app.includes("state.agentPagePermission === true ? 'checked'"));
  for (const expected of [true, false, false, true]) {
    config = { agentPageControlUserSet: true, agentPageControl: expected };
    assert.equal(context.agentPageControlEnabled(), false);
    context.renderAgentPageButton({ agentPagePermission: !context.agentPageControlUserOff(), agentPageControl: false });
    assert.equal(checkbox.checked, expected);
  }
});

test('panel waits for an explicit slow reload only while the original page remains active', async () => {
  const source = require('node:fs').readFileSync(require.resolve('../electron/main.js'), 'utf8');
  const fn = source.slice(source.indexOf('async function pageContextForQuestion('), source.indexOf('const lastPageDrive'));
  const tab = { chatContextNavigation: 1 };
  let now, current, url, reads = 0;
  const wc = {
    getURL: () => url, isDestroyed: () => false, isLoadingMainFrame: () => now < 2350,
  };
  async function ask(change = () => {}, question = 'Что на этой странице?') {
    now = 0;
    current = tab;
    url = 'https://example.test/card';
    const read = require('node:vm').runInNewContext('(' + fn.trim() + ')', {
      ...require('../electron/browser/page-read-intent'), URL,
      activeTab: () => current, liveWebContents: () => wc,
      Date: { now: () => now }, waitMs: async ms => { now += ms; if (now === 300) change(); },
      pageControl: {
        denyReasonForUrl: () => false,
        readChatContext: async () => { reads++; return { selection: '', headings: [], textPreview: 'CARD-2350' }; },
      },
    });
    return read(question);
  }
  assert.match((await ask()).block, /CARD-2350/);
  assert.equal(now, 2350);
  assert.equal(await ask(undefined, 'Привет!'), null);
  assert.equal(now, 900);
  assert.equal(await ask(() => { current = {}; }), null);
  assert.equal(await ask(() => { tab.chatContextNavigation++; }), null);
  assert.equal(await ask(() => { url = 'https://other.test/card'; }), null);
  assert.equal(await ask(() => { url = 'https://example.test/other'; }), null);
  assert.equal(await ask(() => { url += '?id=2'; }), null);
  assert.equal(reads, 1);
});

test('a stalled page read only extends explicit questions and stops waiting on abort', async () => {
  const { installPanelChatContext } = require('../electron/browser/panel-chat-context');
  const { questionUsesPage } = require('../electron/browser/page-read-intent');
  const pending = new Map();
  const window = {
    addEventListener() {},
    fetch: async (_, init) => init,
    schaiBrowser: { questionUsesPage, contextForQuestion: () => new Promise(() => {}) },
  };
  require('node:vm').runInNewContext('(' + installPanelChatContext.toString() + ')()', {
    window, location: new URL('https://schai.ru/'), URL, Request,
    document: { addEventListener() {} },
    setTimeout(fn, ms) { pending.set(fn, ms); return fn; },
    clearTimeout(fn) { pending.delete(fn); },
  });
  for (const [text, ms, abort] of [['Привет!', 1800, false], ['Что на этой странице?', 6000, true]]) {
    const controller = new AbortController();
    const init = { method: 'POST', body: JSON.stringify({ text }), signal: controller.signal };
    const result = window.fetch('/api/persona-gpt/chat-stream', init);
    assert.deepEqual([...pending.values()], [ms]);
    if (abort) controller.abort();
    else pending.keys().next().value();
    assert.equal(await result, init);
    assert.equal(pending.size, 0);
  }
});
