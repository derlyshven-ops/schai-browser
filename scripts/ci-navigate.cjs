'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(__dirname,'profile-'));
const report={source:require('node:child_process').execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim(),platform:process.platform,electron:process.versions.electron,requests:[]};
const liveName='navigate.json';
const save=()=>fs.writeFileSync(path.join(__dirname,liveName),JSON.stringify(report,null,2));
async function checkAgent(){
 const {executeTool,toolDefs}=require(path.resolve('electron/agent/tools'));
 const {runAgentLoop}=require(path.resolve('electron/agent/agent-loop'));

 const {app,BrowserWindow}=require('electron');
 app.setPath('userData',dir);
 await app.whenReady();
 const server=require('node:http').createServer((req,res)=>{
   report.requests.push(req.url);
   res.writeHead(req.url==='/go'?302:200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',...(req.url==='/go'?{Location:'/warehouse'}:{})});
   if(req.url==='/go')return res.end();
   if(req.url==='/warehouse')return res.end('<title>Склад Лён</title><main>Партия FLAX-827. Остаток 62 упаковки, отгрузка 19 упаковок.</main><script>history.pushState({}, "", "/warehouse?zone=north#balance")</script>');
   if(req.url==='/archive')return res.end('<title>Архив</title><main>Партия MOSS-025. Остаток 18 упаковок.</main>');
   res.end('<title>Сводка</title><main>Партия RYE-056. Остаток 21 упаковка.</main>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 const neighbor=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 const tabs=[];
 for(const [id,win,route] of [['fixture',w,'/summary'],['neighbor',neighbor,'/archive']]){
   const wc=win.webContents;
   await win.loadURL(base+route);
   const t={id,title:wc.getTitle(),url:wc.getURL(),wc,view:win};
   tabs.push(t);
   wc.on('page-title-updated',(_event,title)=>{t.title=title;});
   wc.on('did-navigate',(_event,url)=>{t.url=url;});
   wc.on('did-navigate-in-page',(_event,url)=>{t.url=url;});
 }
 const [tab,other]=tabs;
 const main=fs.readFileSync(path.resolve('electron/main.js'),'utf8');
 const take=(a,b)=>main.slice(main.indexOf(a),main.indexOf(b,main.indexOf(a)));
 const liveWebContents=t=>t.wc,maybeRepairGoogleCookiesForUrl=async()=>{},urlNeedsAutoMask=()=>false,loadConfig=()=>({mask:{}}),userData=()=>dir;
 const guardNavigation=async address=>({ok:address===base+'/go'});
 const {loadUrlInTab,waitTabQuiet}=eval('(()=>{'+take('async function loadUrlInTab(', 'async function createTab(')+take('async function waitTabQuiet(', 'function attachAgentPanelEvents(')+'\nreturn {loadUrlInTab,waitTabQuiet};})()');
 const helpers=require(path.resolve('electron/browser/agent-tabs')).createAgentTabs({
  initial:tab,list:()=>tabs,find:id=>tabs.find(t=>t.id===id),webContents:t=>t.wc,
  open:()=>{throw Error('New tab disabled in test');},navigate:loadUrlInTab,
  ready:async t=>waitTabQuiet(t,8000),denyReason:require(path.resolve('electron/browser/page-control')).denyReasonForUrl
 });
 helpers.getCurrentTabId=()=>tab.id;
 const browserTurn=require(path.resolve('electron/agent/browser-turn'));
 const task='В текущей вкладке перейди по адресу '+base+'/go. Сохрани остальные вкладки. Сравни партии на странице до и после перехода. Укажи прежний и конечный адреса, включая параметры и якорь, заголовки страниц, номера партий и остатки. На сколько упаковок отличается текущий остаток от прежнего? Сколько было до отгрузки у новой партии? Покажи оба расчёта.';
 report.task=task;
 const definitions=toolDefs().filter(t=>['browser_navigate','browser_info','browser_tabs','browser_switch','browser_page_text','browser_snapshot','browser_click','browser_wait'].includes(t.name));
 const tools=definitions.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
 const events=[];
 report.steps=[];report.answers=[];report.model='cursor/composer-2.5-fast';

 try{
   const ctx={conversationId:'redirect-fixture',toolProfile:'system',workspace:dir,userDataPath:dir,text:task,helpers,history:[],onEvent:e=>events.push(e)};
   ctx.pagePlan=browserTurn.beginPage(ctx,'test');
   report.selection=ctx.pagePlan?.target?.id||null;save();
   assert.equal(ctx.pagePlan?.target?.id,tab.id);
   ctx.tabContext=await ctx.helpers.switchTab(ctx.pagePlan.target.id);
   await runAgentLoop(ctx,{classic:false,modelInfo:{id:report.model,label:'Cursor Composer'},config:{stream:false},
     systemPrompt:browserTurn.pagePrompt(definitions,true),environment:{activeTab:tab.title+' — '+tab.url,os:'Windows x64'},nativeTools:tools,maxRounds:6},
   {toolDefs:()=>definitions,askModel:async({messages,tools})=>{
     report.inputs??=[];
     report.inputs.push({messages:messages.map(({role,content,tool_calls,tool_call_id})=>({role,content,tool_calls,tool_call_id})),tools});
     const answer=report.inputs.length===1?{role:'assistant',content:null,tool_calls:[{id:'nav1',type:'function',function:{name:'browser_navigate',arguments:JSON.stringify({url:base+'/go',newTab:false})}}]}:{content:'Снимки переданы для проверки.'};
     report.answers.push(answer);save();
     return answer;
   },runToolStep:async({step})=>{
     assert.ok(definitions.some(t=>t.name===step.tool));
     const result=await executeTool(step.tool,step.args,ctx);
     report.steps.push({...step,result});save();
     return {...step,result};
   }});
   report.answer=events.filter(e=>e.type==='assistant').at(-1)?.content||'';
   report.final=helpers.listTabs();
   save();
   console.log(report.steps.map(s=>s.tool),report.answer);
   assert.equal(tab.wc.getURL(),base+'/warehouse?zone=north#balance');
   assert.equal(other.wc.getURL(),base+'/archive');
   assert.equal(report.requests.filter(x=>x==='/go').length,1);
   assert.equal(report.steps.filter(s=>s.tool==='browser_navigate').length,1);
   assert.ok(report.steps.some(s=>s.tool==='browser_snapshot' && s.result.text.includes('FLAX-827')));
   const before=await executeTool('browser_info',{},ctx);
   assert.equal(before.url,tab.wc.getURL());
   assert.equal(before.title,tab.wc.getTitle());
   report.info=before;
   assert.equal(report.steps[0].result.text,'Партия RYE-056. Остаток 21 упаковка.');
   assert.equal(report.steps.at(-1).result.text,'Партия FLAX-827. Остаток 62 упаковки, отгрузка 19 упаковок.');
   assert.equal(report.steps[1].result.url,tab.wc.getURL());
   assert.equal(report.inputs.length,2);
   assert.match(JSON.stringify(report.inputs[1]),/zone=north#balance/);
   save();
   console.log('PASS');
 }finally{w.destroy();neighbor.destroy();server.close();}
}
checkAgent().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>require('electron').app.exit(process.exitCode||0));
