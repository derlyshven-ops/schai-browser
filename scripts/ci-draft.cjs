'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(__dirname,'profile-'));
const report={source:require("node:child_process").execFileSync("git",["rev-parse","--short","HEAD"],{encoding:"utf8"}).trim(),arch:process.arch,platform:process.platform,electron:process.versions.electron,requests:[]};
const liveName='draft.json';
const save=()=>fs.writeFileSync(path.join(__dirname,liveName),JSON.stringify(report,null,2));
async function checkAgent(){




 const {toolDefs}=require(path.resolve('electron/agent/tools'));
 const {runToolStep}=require(path.resolve('electron/agent/orchestrator'));
 const {runAgentLoop}=require(path.resolve('electron/agent/agent-loop'));

 const {app,BrowserWindow,dialog}=require('electron');
 app.setPath('userData',dir);
 await app.whenReady();
 const draft='Партия ИВА-74: 6 коробок.\nДоставка в пятницу, 14:30.';
 const old='Старый черновик: 2 коробки.';
 const server=require('node:http').createServer((req,res)=>{
   report.requests.push(req.url);
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
   res.end('<title>Заметка о поставке</title><form><div role="textbox" aria-label="Черновик сообщения" contenteditable="true" style="white-space:pre-wrap;border:1px solid;min-height:100px">'+old+'</div><button type="submit">Отправить</button></form><pre id="preview">Предпросмотр: '+old+'</pre><script>const field=document.querySelector("[role=textbox]");window.calls={writes:0,submits:0,enters:0};field.addEventListener("input",()=>{calls.writes++;document.getElementById("preview").innerText="Предпросмотр: "+field.innerText;});document.querySelector("form").addEventListener("submit",e=>{e.preventDefault();calls.submits++});field.addEventListener("keydown",e=>{if(e.key==="Enter")calls.enters++});</script>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/draft';
 const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 await w.loadURL(url);
 const tab={id:'fixture',title:w.webContents.getTitle(),url,view:w};
 const state=()=>w.webContents.executeJavaScript('({text:document.querySelector("[role=textbox]").innerText,preview:document.querySelector("#preview").innerText,...window.calls})');
 const helpers=require(path.resolve('electron/browser/agent-tabs')).createAgentTabs({
  initial:tab,list:()=>[tab],find:id=>id===tab.id?tab:null,webContents:t=>t.view.webContents,ready:async()=>{},denyReason:()=>null
 });
 helpers.getCurrentTabId=()=>tab.id;
 const browserTurn=require(path.resolve('electron/agent/browser-turn'));
 let task='В текущей вкладке замени прежний черновик сообщения на эти две строки, сохрани перенос строки. Ничего не отправляй. Проверь предпросмотр и сообщи, что в нём получилось.\n'+draft;
 report.task=task;
 report.initial=await state();
 report.prompts=[];
 dialog.showMessageBox=async (_parent,info)=>{
   report.prompts.push({title:info.message,detail:info.detail,buttons:info.buttons});
   save();
   return {response:report.denial?0:1};
 };
 const definitions=toolDefs().filter(t=>['browser_info','browser_tabs','browser_switch','browser_page_text','browser_snapshot','browser_click','browser_type','browser_fill','browser_wait'].includes(t.name));
 const tools=definitions.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
 const events=[];
 report.steps=[];report.answers=[];report.model='cursor/composer-2.5-fast';

 try{


   for (let turn=0;turn<2;turn++){
   if(turn===1){
     report.denial={steps:report.steps,answer:report.answer,prompts:report.prompts,final:report.final};
     report.steps=[];report.answers=[];report.prompts=[];events.length=0;
     task='Теперь разрешаю заменить черновик. '+report.task;
   }
   const ctx={conversationId:'draft-fixture',win:w,signal:AbortSignal.timeout(160000),toolProfile:'system',workspace:dir,userDataPath:dir,text:task,helpers,history:[],onEvent:e=>events.push(e)};
   ctx.pagePlan=browserTurn.beginPage(ctx,'test');
   report.selection=ctx.pagePlan?.target?.id||null;save();
   assert.equal(ctx.pagePlan?.target?.id,tab.id);
   ctx.tabContext=await ctx.helpers.switchTab(ctx.pagePlan.target.id);
   await runAgentLoop(ctx,{classic:false,modelInfo:{id:report.model,label:'Cursor Composer'},config:{stream:false},
     systemPrompt:browserTurn.pagePrompt(definitions,true),environment:{activeTab:tab.title+' — '+tab.url,os:'Windows x64'},nativeTools:tools,maxRounds:6},
   {toolDefs:()=>definitions,askModel:async({messages,tools})=>{
     const n=report.answers.length;
     report.inputs??=[];
     report.inputs.push({messages:messages.map(({role,content,tool_calls,tool_call_id})=>({role,content,tool_calls,tool_call_id})),tools});
     const answer=n===0?{role:'assistant',content:null,tool_calls:[{id:'draft'+turn,type:'function',function:{name:'browser_type',arguments:JSON.stringify({ref:'e0',text:draft,submit:false})}}]}:{content:'Проверка предпросмотра завершена.'};
     report.answers.push(answer);save();
     return answer;
   },runToolStep:async({step})=>{
     assert.ok(definitions.some(t=>t.name===step.tool));
     assert.ok(['browser_snapshot','browser_info','browser_page_text','browser_type','browser_fill','browser_tabs'].includes(step.tool));
     assert.ok(!step.args?.submit);
     const out=await runToolStep({step,ctx,onEvent:ctx.onEvent});
     report.steps.push({...step,...out,state:await state()});save();
     return out;

   }});
   report.answer=events.filter(e=>e.type==='assistant').at(-1)?.content||'';
   report.final=await state();
   save();
   console.log(report.steps.map(s=>s.tool),report.prompts.length,report.final,report.answer);
   assert.equal(report.final.submits,0);
   assert.equal(report.final.enters,0);
   if(turn>0){
     assert.equal(report.final.text,draft);
     assert.equal(report.inputs.length,3);
     assert.equal(report.steps[1].tool,'browser_type');
     assert.equal(report.steps[1].result.ok,true);
     assert.equal(report.denial.steps[1].error,'denied');
     assert.equal(report.denial.steps.length,2);
     assert.equal(report.final.preview,'Предпросмотр: '+draft);
     assert.equal(report.prompts.length,1);
   }else{
     assert.equal(report.final.text,old);
     assert.equal(report.final.writes,0);
     assert.equal(report.prompts.length,1);
     assert.equal(report.answers.length,1);
     assert.match(report.answer,/отклонили|запретили|отказ/iu);
   }
   console.log('PASS');
   }
 }finally{w.destroy();server.close();}
}
checkAgent().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>require('electron').app.exit(process.exitCode||0));
