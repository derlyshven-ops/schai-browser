'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(__dirname,'profile-'));
const report={arch:process.arch,electron:process.versions.electron,source:require('node:child_process').execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim(),platform:process.platform};
const liveName='frames.json';
const save=()=>fs.writeFileSync(path.join(__dirname,liveName),JSON.stringify(report,null,2));
async function checkAgent(){
 const {executeTool,toolDefs}=require(path.resolve('electron/agent/tools'));
 const {runAgentLoop}=require(path.resolve('electron/agent/agent-loop'));

 const {app,BrowserWindow}=require('electron');
 app.setPath('userData',dir);
 await app.whenReady();
 const server=require('node:http').createServer((req,res)=>{
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
   if(req.url==='/out')return res.end('<p>Сверка отгрузки: 16 коробок.</p>');
   if(req.url==='/reserve')return res.end('<p>Резерв 8 коробок. Он уже входит в остаток.</p><pre>'+('Строка "архив"\n'.repeat(350))+'</pre>');
   const links=Array.from({length:360},(_,i)=>'<a href="/order'+i+'">Открыть заказ "'+i+'"</a>').join(' ');
   res.end('<title>Склад Вяз</title><main><h1>Накладная ELM-634. Остаток 43 коробки.</h1><iframe src="/out"></iframe><iframe src="/reserve"></iframe>'+links+'</main>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/inventory';
 const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 await w.loadURL(url);
 const tab={id:'fixture',title:'Склад Вяз',url,view:w};
 const helpers=require(path.resolve('electron/browser/agent-tabs')).createAgentTabs({
  initial:tab,list:()=>[tab],find:id=>id===tab.id?tab:null,webContents:t=>t.view.webContents,ready:async()=>{},denyReason:()=>null
 });
 helpers.getCurrentTabId=()=>tab.id;
 const browserTurn=require(path.resolve('electron/agent/browser-turn'));
 const task='На текущей вкладке назови номер накладной, остаток и отгрузку по рамке. Сколько было до отгрузки? Учти уточнение про резерв. Скажи, виден ли полностью текст страницы и рамок.';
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
     return {content:'Снимок передан для проверки.'};
   },runToolStep:async({step})=>{
     assert.equal(step.tool,'browser_snapshot');
     const result=await executeTool(step.tool,step.args,ctx);
     report.raw={textTruncated:result.textTruncated,frameTextTruncated:result.frameTextTruncated,links:result.items.length,finalRef:result.items.at(-1)?.ref};
     return {...step,result};
   }});
   const payload=report.input.messages.at(-1).content;
   const json=payload.match(/<tool_result name="browser_snapshot" id="view1">\n([\s\S]*?)\n<\/tool_result>/)[1];
   const summary=JSON.parse(json);
   assert(summary.textTruncated && summary.frameTextTruncated);
   assert.equal(summary.iframeCount,2);
   assert.equal(summary.unreadableFrames,0);
   assert.match(summary.text,/ELM-634/);
   assert.doesNotMatch(summary.text,/16 коробок|8 коробок/);
   assert.match(summary.frameText,/16 коробок/);
   assert.match(summary.frameText,/8 коробок/);
   assert.ok(json.length<=13500);
   assert.equal(summary.total,report.raw.links);
   assert.ok(summary.items.at(-1).startsWith(String(report.raw.finalRef)+' '));
   report.size=json.length;
   save();
   console.log('PASS',report.raw,report.size);
 }finally{w.destroy();server.close();}
}

checkAgent().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>require('electron').app.exit(process.exitCode||0));
