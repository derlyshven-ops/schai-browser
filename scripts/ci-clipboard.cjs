const {app,BrowserWindow,dialog,nativeImage} = require('electron');
const {createServer} = require('node:http');

const assert = require('node:assert/strict');

const fs = require('node:fs');
const path = require('node:path');
const cwd=process.cwd();
const Module=require('node:module');
const stage=path.dirname(__filename);
const profile=fs.mkdtempSync(path.join(stage,'browser-profile-'));
app.setPath('userData',profile);
const fakeHome=fs.mkdtempSync(path.join(stage,'isolated-'));
fs.mkdirSync(path.join(fakeHome,'Desktop'));
const history=[],evidence=[];
const counters=new Map();
function alias(value) {
  if (!value) return undefined;
  if (!counters.has(value)) counters.set(value, 'Счётчик '+(counters.size+1));
  return counters.get(value);
}
const calls=[];
const fixture={source:'test folder'};
const writes=[];
const target='notes.txt';
const text='Проверка 231.\r\nИтого: 12 845 ₽.\n';

let ask;
const load=Module._load;
Module._load=function(id,parent,...args){
  const lib=load.call(this,id,parent,...args);
  if(parent?.filename === path.resolve('electron/agent/orchestrator.js')){
    if(id==='./config') return {...lib,loadConfig:()=>({model:'schai-cursor',stream:false,agentApproval:'manual'})};
    if(id==='./schai-session') return {...lib,ensureFreshTokens:async()=>({access_token:'synthetic-session'}),getUsageSnapshot:async()=>null,cursorEngineAvailable:async()=>true,delegatAvailable:async()=>false};
    if(id==='./integrations-api')return {...lib,googleStatus:async()=>null};
    if(id==='./schai-api') return {...lib,chatPremium:opts=>ask(opts.messages),chatClassic:opts=>ask(opts.messages)};
    if(id==='./tools') return {...lib,executeTool:async(name,args,ctx)=>{
      assert.ok(['read_file','clipboard_write'].includes(name));
      if(name==='read_file')assert.equal(path.resolve(ctx.workspace,args.path),path.join(ctx.workspace,target));
      if(name==='clipboard_write')assert.equal(args.text,text);
      calls.push({name,args});
      return lib.executeTool(name,args,ctx);
    }};
    if(id==='./agent-plugins') return {...lib,openAgentPlugins:async(ctx,cfg,options)=>{
      const plugins=await lib.openAgentPlugins(ctx,cfg,options);
      for(const [key,plugin] of plugins.tools) plugin.execute=async()=>{throw Error('Only the guide is available in this test.')};
      return plugins;
    }};
  }
  if(id==='electron' && parent?.filename === path.resolve('electron/agent/tools.js'))return {...lib,clipboard:{writeText:text=>writes.push(text)}};
  if(id==='os' && parent?.filename === path.resolve('electron/agent/tools.js')) return {...lib,homedir:()=>fakeHome};
  return lib;
};
const instance=require(path.resolve('electron/agent/orchestrator'));
Module._load=load;
async function check() {
  await app.whenReady();
  const workspace=fs.mkdtempSync(path.join(stage,'workspace-'));
  for(const folder of ['мой','мой первый файл 2026']){
    fs.mkdirSync(path.join(workspace,folder));
    fs.writeFileSync(path.join(workspace,folder,'config'),folder==='мой'?'Другая папка.':text);
  }
  fs.writeFileSync(path.join(workspace,target),text);
  const ctx={toolProfile:'system',helpers:{},userDataPath:profile,workspace,signal:AbortSignal.timeout(270000)};
  const other=path.join(workspace,'открытый документ.txt');
  fs.writeFileSync(other,'TEST_VIEWER');
  ctx.ideContext={viewer:{path:path.join(workspace,target),kind:'text'},tabs:[{active:true,path:path.join(workspace,target),preview:'TEST_PREVIEW'}]};
  const report={platform:process.platform,arch:process.arch,source:process.versions.electron,fixture,calls,writes,model:'cursor/composer-2.5-fast',history,evidence,answers:[]};
  const save=()=>fs.writeFileSync(path.join(stage,'clipboard.json'),JSON.stringify(report,null,2));
  ask=async messages=>{
    const serialized=JSON.stringify(messages);
    assert.ok(!serialized.includes('Проверка 231'));
    assert.ok(!serialized.includes('synthetic-session'));
    console.log('MODEL_INPUT',report.prompts.length+1,serialized.includes('12 845'),serialized.includes('TEST_VIEWER'),serialized.includes('TEST_PREVIEW'));
    assert.ok(!serialized.includes('TEST_VIEWER'));
    assert.ok(!serialized.includes('TEST_PREVIEW'));
    assert.ok(!serialized.includes('12 845'));
    assert.ok(!serialized.includes('открытый документ.txt'));
    report.contextChecked=true;
    assert.ok(report.prompts.length<2);
    const review=serialized.includes('Ты stop-hook');
    report.prompts.push({review,hasContent:serialized.includes('12 845')});
    return {content:'<tool_call>'+JSON.stringify({name:'read_file',arguments:{path:'notes.txt'}})+'</tool_call>'};
  };
  report.prompts=[];
  ctx.history=[];
  ctx.attachments=[];
  ctx.conversationId='test-debugging';
  ctx.text='Скопируй содержимое файла notes.txt в буфер обмена';
  report.revision=require('node:child_process').execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim();
  assert.ok(report.revision);
  report.version=require(path.resolve('package.json')).version;

  report.request=ctx.text;

  report.dialogs=[];
  save();
  dialog.showMessageBox=async (_parent,opts)=>{
    report.dialogs.push({message:opts.message,detail:opts.detail});
    return {response:0,checkboxChecked:false};
  };
  ctx.onEvent=e=>{
    if(e.type==='assistant') report.summary=e.content;
    if(e.type==='tool_start') history.push(e.tool);
    if(e.type==='tool_result') evidence.push({tool:e.tool,ok:e.ok,summary:e.summary,result:e.result});
    save();
  };
  await instance.handleUserMessage(ctx);

    save();
    console.log(report.summary);
    assert.deepEqual(history,['read_file','clipboard_write']);
    assert.equal(report.dialogs.length,2);
    assert.ok(report.dialogs[0].detail.includes('локально'));
    assert.ok(report.dialogs[1].detail.includes('Символов: 32'));
    for (const prompt of report.dialogs)assert.ok(prompt.detail.includes('notes.txt'));
    assert.deepEqual(writes,[text]);
    assert.ok(!JSON.stringify(evidence).includes('12 845'));
    assert.ok(!fs.readFileSync(path.join(profile,'agent-audit.log'),'utf8').includes('12 845'));
    assert.equal(evidence[1].result.characters,text.length);
    report.auditChecked=true;
    assert.equal(report.prompts.length,1);
    assert.equal(report.prompts[0].hasContent,false);
    assert.equal(report.version,'0.45.255');
    save();
    assert.ok(Buffer.from(writes[0]).equals(fs.readFileSync(path.join(workspace,target))));
    assert.equal(evidence[1].result.written,true);
    assert.match(report.summary,/скопирован|буфер/iu);

}
check().catch(err=>{console.error(err.stack);process.exitCode=1;}).finally(()=>{app.exit(process.exitCode||0);});
