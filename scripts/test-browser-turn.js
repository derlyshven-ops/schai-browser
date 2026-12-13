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
test('do not send two precomputed clicks before seeing updated references',()=>{
  const batch=splitDependentBatch([{name:'browser_click'},{name:'browser_click'}]);
  assert.equal(batch.run.length,1);assert.equal(batch.deferred.length,1);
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
