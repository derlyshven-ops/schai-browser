'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(__dirname,'profile-'));
const report={source:require("node:child_process").execFileSync("git",["rev-parse","--short","HEAD"],{encoding:"utf8"}).trim(),arch:process.arch,platform:process.platform,electron:process.versions.electron,requests:[]};
const liveName='sheets.json';
const save=()=>fs.writeFileSync(path.join(__dirname,liveName),JSON.stringify(report,null,2));
async function checkAgent(){




 const {toolDefs}=require(path.resolve('electron/agent/tools'));
 const {runToolStep}=require(path.resolve('electron/agent/orchestrator'));
 const {runAgentLoop}=require(path.resolve('electron/agent/agent-loop'));

 const {app,dialog}=require('electron');
 app.setPath('userData',dir);
 await app.whenReady();
 const {xlsxCreate}=require(path.resolve('electron/agent/office-docs'));
 const {buildSystemPrompt}=require(path.resolve('electron/agent/agent-loop'));
 const file='Отчёт.xlsx';
 const workspace=path.join(dir,'work');
 fs.mkdirSync(workspace);
 const filepath=path.join(workspace,file);
 const header=['Канал','Статус','Показы','Клики','Выручка'];
 const workbook=xlsxCreate([
  {name:'Архив ноябрь',rows:[header,['Север','Оплачен',100,70,69999]]},
  {name:'Декабрь 2026',rows:[header,
   ['Север','Оплачен',100,5,1000.25],['Север','Оплачен',400,15,700.5],
   ['Юг','Оплачен',200,12,1150],['Запад','Оплачен',0,0,0],
   ['Юг','Отменён',1000,500,99999],['Итого','Оплачен',1700,532,102849.75]]},
  {name:'Декабрь 2025',rows:[header,['Юг','Оплачен',4000,400,200000]]}
 ]);
 const original=workbook.toBuffer();
 fs.writeFileSync(filepath,original);
 const {saveConfig}=require(path.resolve('electron/agent/config'));
 const privateDir=path.join(workspace,'secrets');
 fs.mkdirSync(privateDir);
 const privateFile=path.join(privateDir,file);
 fs.writeFileSync(privateFile,original);
 const task='В файле «Отчёт.xlsx» перечисли все листы по порядку, затем проверь столбцы и посчитай только по листу «Декабрь 2026» для статуса «Оплачен». Для каждого канала и в целом укажи выручку, клики, показы и CTR (клики / показы). При нулевых показах отметь, что CTR не определён. Исключи строку «Итого». Файл не меняй.';
 report.task=task;
 report.prompts=[];
 dialog.showMessageBox=async (_parent,info)=>{
   report.prompts.push({title:info.message,detail:info.detail});
   save();
   return {response:1};
 };
 const definitions=toolDefs().filter(t=>['sheet_overview','sheet_tabs','sheet_read','sheet_query','sheet_find'].includes(t.name));
 const tools=definitions.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
 const events=[];
 report.steps=[];report.answers=[];report.model='cursor/composer-2.5-fast';

 try{
   const ctx={conversationId:'sheet-fixture',signal:AbortSignal.timeout(200000),toolProfile:'system',workspace,userDataPath:dir,text:task,helpers:{},history:[],onEvent:e=>events.push(e)};
   report.denials=[];
   for(const mode of ['manual','auto']){
     saveConfig(dir,{agentApproval:mode});
     const result=await runToolStep({step:{tool:'sheet_tabs',args:{file:privateFile,action:'list'}},ctx,onEvent:ctx.onEvent});
     assert.equal(result.error,'denied');
     assert.equal(report.prompts.length,1);
     report.denials.push({mode,dialog:report.prompts[0]});
     report.prompts.length=0;
   }
   saveConfig(dir,{agentApproval:'manual'});
   await runAgentLoop(ctx,{classic:false,modelInfo:{id:report.model,label:'Cursor Composer'},config:{stream:false},
     systemPrompt:buildSystemPrompt({profile:'system',toolDefs:definitions,native:true,environment:{os:process.platform==='win32'?'Windows x64':'macOS'}}),environment:{os:process.platform==='win32'?'Windows x64':'macOS'},nativeTools:tools,maxRounds:6},
   {toolDefs:()=>definitions,askModel:async({messages,tools})=>{
     const n=report.answers.length;
     report.inputs??=[];report.inputs.push({messages:messages.map(({role,content,tool_calls,tool_call_id})=>({role,content,tool_calls,tool_call_id})),tools});save();
     const args={file,sheet:'Декабрь 2026'};
     const query={filters:[{column:'Статус',op:'=',value:'Оплачен'}],group_by:['Канал'],aggregates:[
       {fn:'sum',column:'Выручка',as:'Выручка'},{fn:'sum',column:'Клики',as:'Клики'},
       {fn:'sum',column:'Показы',as:'Показы'},{fn:'ratio',column:'Клики',of:'Показы',as:'CTR'}
     ]};
     const call=(name,parameters)=>({id:name,type:'function',function:{name,arguments:JSON.stringify(parameters)}});
     const answer=n===0?{role:'assistant',content:null,tool_calls:[call('sheet_tabs',{file,action:'list'}),call('sheet_overview',args)]}:
       n===1?{role:'assistant',content:null,tool_calls:[call('sheet_query',{...args,query})]}:{content:'Данные переданы для проверки.'};

     assert.ok(answer);
     report.answers.push(answer);save();
     return answer;
   },runToolStep:async({step})=>{
     assert.ok(definitions.some(t=>t.name===step.tool));
     if(step.tool==='sheet_tabs')assert.equal(step.args.action,'list');
     assert.ok(!step.args.file || step.args.file===file);
     assert.ok(!step.args?.submit);
     const out=await runToolStep({step,ctx,onEvent:ctx.onEvent});
     report.steps.push({...step,...out});save();
     return out;

   }});
   report.answer=events.filter(e=>e.type==='assistant').at(-1)?.content||'';
   report.unchanged=fs.readFileSync(filepath).equals(original);
   save();
   console.log(report.steps.map(s=>[s.tool,s.error,s.result?.changed]),report.prompts,report.answer);
   assert.ok(report.unchanged);
   assert.ok(report.steps.every(s=>!s.result?.changed && !s.error));
   assert.ok(report.steps.some(s=>s.tool==='sheet_tabs' && s.args.action==='list'));
   assert.ok(report.steps.some(s=>s.tool==='sheet_overview'));
   assert.ok(report.steps.every(s=>s.tool!=='sheet_query'||s.args.sheet==='Декабрь 2026'));
   assert.equal(report.prompts.length,0);
   assert.ok(report.steps.some(s=>s.tool==='sheet_query'));
   const text=report.steps.at(-1).result.text;
   assert.match(text,/Запад \| 1 \| 0 \| 0 \| 0 \| —/);
   assert.match(text,/Север \| 2 \| 1\s700,75 \| 20 \| 500 \| 0,04 \(=4%\)/);
   assert.match(text,/Юг \| 1 \| 1\s150 \| 12 \| 200 \| 0,06 \(=6%\)/);
   assert.match(text,/Выручка = 2\s850,75; Клики = 32; Показы = 700; CTR = 0,0457 \(=4,5714%\)/);
   assert.match(text,/строки «Итого» \(7\) не учитывал/);
   assert.equal(report.inputs.length,3);
   console.log('PASS');
 }finally{}
}
checkAgent().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>require('electron').app.exit(process.exitCode||0));
