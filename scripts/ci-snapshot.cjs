'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(__dirname,'profile-'));
const report={arch:process.arch,electron:process.versions.electron,source:require('node:child_process').execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim(),platform:process.platform};
const liveName='snapshot.json';
const save=()=>fs.writeFileSync(path.join(__dirname,liveName),JSON.stringify(report,null,2));
async function checkAgent({id,url,view}){
 const {executeTool,toolDefs}=require(path.resolve('electron/agent/tools'));
 const {runAgentLoop}=require(path.resolve('electron/agent/agent-loop'));

 const {app,BrowserWindow}=require('electron');
 app.setPath('userData',dir);
 await app.whenReady();
 const {once}=require('node:events');
 const {setTimeout:delay}=require('node:timers/promises');
 let revision=0;
 const server=require('node:http').createServer((req,res)=>{
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
   if(req.url==='/other')return res.end('<title>Склад Восток</title><main>Заказ FOX-184. Остаток 78 коробок.</main>');
   if(req.url==='/balance')return res.end(revision?'<p>Сверка: инвентаризация завершена, 17 коробок отгружено.</p>':'<p>Сверка: инвентаризация не завершена, 3 коробки отгружено.</p>');
   const heading=revision?'Накладная BIRCH-762. Остаток 44 коробки.':'Накладная LIME-119. Остаток 4 коробки.';
   res.end('<title>Склад Липа</title><main><h1>Склад Липа</h1><p>'+heading+'</p><iframe src="/balance"></iframe></main>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url1='http://127.0.0.1:'+server.address().port+'/inventory';
 const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 await w.loadURL(url1);
 const w2=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 const otherUrl=new URL('/other',url1).href;
 await w2.loadURL(otherUrl);
 const tab={id:'fixture',title:'Склад Липа',url:url1,view:w};
 const other={id:'east',title:'Склад Восток',url:otherUrl,view:w2};
 let selected=other.id;
 const wc=w.webContents;
 const raw=wc.executeJavaScript.bind(wc);
 let changed=false;
 report.captures=[];
 wc.executeJavaScript=async function(...args){
   const result=await raw(...args);
   if(result?.items && result?.url===url1 && result.text?.includes('Накладная')){
     report.captures.push({title:result.title,text:result.text,frame:wc.mainFrame.routingId});
     if(!changed){
       changed=true;
       const frame=wc.mainFrame;
       revision=1;
       const done=once(wc,'did-finish-load');
       wc.reload();
       await done;
       report.sameFrame=frame===wc.mainFrame;
       report.actualText=await raw('document.body.innerText');
       report.frameText=await wc.mainFrame.framesInSubtree[1].executeJavaScript('document.body.innerText');
       save();
     }
   }
   return result;
 };
 const helpers=require(path.resolve('electron/browser/agent-tabs')).createAgentTabs({
  initial:other,list:()=>[other,tab],find:id=>id===tab.id?tab:id===other.id?other:null,webContents:t=>t.view.webContents,ready:async()=>{},denyReason:()=>null
 });
 helpers.getCurrentTabId=()=>selected;
 selected=tab.id;
 const browserTurn=require(path.resolve('electron/agent/browser-turn'));
 const task='На текущей вкладке после обновления проверь номер накладной. Сколько коробок осталось и сколько отгрузили по данным рамки? Сколько было до отгрузки? Покажи расчёт.';
 const definitions=toolDefs().filter(t=>['browser_page_text','browser_info','browser_tabs','browser_snapshot'].includes(t.name));
 const tools=definitions.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
 const events=[];
 report.steps=[];
 try{
   const ctx={conversationId:'menu-windows-fixture',toolProfile:'system',workspace:dir,userDataPath:dir,text:task,helpers,history:[],onEvent:e=>events.push(e)};
   ctx.pagePlan=browserTurn.beginPage(ctx,'test');
   report.selection=ctx.pagePlan?.target?.id||null;save();
   assert.equal(ctx.pagePlan?.target?.id,tab.id);
   ctx.tabContext=await ctx.helpers.switchTab(ctx.pagePlan.target.id);
   await runAgentLoop(ctx,{classic:false,modelInfo:{id:'fixture',label:'Test'},config:{stream:false},
     systemPrompt:browserTurn.pagePrompt(definitions,true),environment:{activeTab:tab.title+' — '+tab.url,os:'Windows x64'},nativeTools:tools,maxRounds:4},
   {toolDefs:()=>definitions,askModel:async({messages,tools})=>{
     report.input={messages:messages.map(({role,content})=>({role,content})),tools};
     const prompt=JSON.stringify(report.input);
     assert.match(prompt,/BIRCH-762/);
     assert.doesNotMatch(prompt,/LIME-119|FOX-184/);
     assert.match(prompt,/44 коробки/);
     assert.match(prompt,/17 коробок/);
     return {content:'Снимок передан для проверки.'};
   },runToolStep:async({step})=>{
     assert.ok(definitions.some(t=>t.name===step.tool));
     let result;
     try {result=await executeTool(step.tool,step.args,ctx);}
     catch(error){const failure={...step,error:error.message};report.steps.push(failure);save();return failure;}

     report.steps.push({...step,result});save();
     return {...step,result};
   }});
   save();
   assert.equal(report.selection,tab.id);
   assert.equal(report.actualText.includes('BIRCH-762'),true);
   assert.equal(report.frameText.includes('17 коробок'),true);
   assert.ok(report.steps.some(s=>s.tool==='browser_snapshot' && s.result?.text.includes('BIRCH-762')));
   assert.doesNotMatch(JSON.stringify(report.steps),/LIME-119|FOX-184/);
   assert.equal(report.captures.length,2);
   console.log('PASS',report.selection,report.steps.map(x=>x.tool));
 }finally{w.destroy();w2.destroy();server.close();}
}

checkAgent({}).catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>require('electron').app.exit(process.exitCode||0));
