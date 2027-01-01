'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {app,dialog}=require('electron');
const {execFileSync}=require('node:child_process');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'schai-six-'));
app.setPath('userData',dir);
const ctx={userDataPath:dir,workspace:path.join(dir,'work'),toolProfile:'system',helpers:{},onEvent(){},signal:AbortSignal.timeout(90000)};
const root=path.resolve('electron/agent');
const load=name=>require(path.join(root,name));
const report={source:execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim(),platform:process.platform,arch:process.arch,electron:process.versions.electron,steps:{},prompts:[],polls:[],rpc:[]};
const save=()=>fs.writeFileSync(path.join(__dirname,'six.json'),JSON.stringify(report,null,2));
const fixtureURL='https://media.example.test/boat.mp4';
const video='Белый бумажный кораблик на синей воде';
global.fetch=async(url,opts)=>{
 const target=new URL(url);
 if(target.hostname==='mcp.example.test'){
  const data=JSON.parse(opts.body);
  report.rpc.push(data.method);
  const tools=[{name:'stock_lookup',description:'Остаток товара по артикулу',inputSchema:{type:'object',properties:{sku:{type:'string'}},required:['sku']}},{name:'price_lookup',description:'Цена',inputSchema:{type:'object'}}];
  return Response.json({jsonrpc:'2.0',id:data.id,result:data.method==='tools/list'?{tools}:{}});
 }
 assert.equal(target.hostname,'schai.ru');
 assert.equal(opts.headers.Authorization,'Bearer fixture-only');
 if(target.pathname==='/api/skills/video' && opts.method==='POST'){
  report.video=JSON.parse(opts.body);
  return Response.json({ok:true,taskId:'test-boat',status:'pending',duration:8});
 }
 assert.equal(target.pathname+target.search,'/api/skills/video/status?taskId=test-boat');
 const status=report.polls.length?'completed':'processing';
 report.polls.push(status);
 return Response.json({ok:true,status,video_url:fixtureURL,charged_pt:42});
};
const cp=require('node:child_process');
const old=cp.execFile;
const {promisify}=require('node:util');
let unreachable=false;
const stub=()=>{throw Error('Only stubbed diagnostic output is allowed')};
stub[promisify.custom]=async(cmd,args)=>{
 const data={ipconfig:'Test adapter',route:'Test route',netsh:'Direct access (no proxy server).',netstat:'No records',ping:'Reply from 1.1.1.1: bytes=32 time=20ms TTL=50\r\n'.repeat(3)+'Packets: Sent = 3, Received = 3, Lost = 0'};
 if(cmd==='ping' && unreachable)return {stdout:'Reply from 192.168.0.1: Destination host unreachable.\r\n'.repeat(3)+'Packets: Sent = 3, Received = 3, Lost = 0',stderr:''};
 if(cmd==='curl')throw Object.assign(Error('Could not resolve host: api.ipify.org'),{code:6,stderr:'Could not resolve host: api.ipify.org'});
 assert.ok(cmd in data);
 return {stdout:data[cmd],stderr:''};
};
const sessions=load('schai-session');
sessions.ensureFreshTokens=async()=>({access_token:'fixture-only'});
sessions.loadTokens=()=>({access_token:'fixture-only'});
const os=require('node:os');
const originalInterfaces=os.networkInterfaces;
os.networkInterfaces=()=>({fixture:[{family:'IPv4',address:'192.0.2.10',internal:false}]});
require(path.resolve('node_modules/@xenova/transformers')).env.allowRemoteModels=false;
cp.execFile=stub;
const {toolDefs}=load('tools');
const {runToolStep}=load('orchestrator');
cp.execFile=old;
dialog.showMessageBox=async(_parent,detail)=>{
 report.prompts.push(detail.message);
 return {response:0};
};
async function main(){
 await app.whenReady();
 fs.mkdirSync(ctx.workspace);
 const file='offer.docx';
 const doc=load('office-docs').docxCreate(['# Орион','## Архив','| Код | Цена |','| --- | --- |','| P-22 | 7340 ₽ |','## Действующее предложение','| Код | Цена |','| --- | --- |','| P-22 | 2850 ₽ |'].join('\n')).toBuffer();
 fs.writeFileSync(path.join(ctx.workspace,file),doc);
 fs.writeFileSync(path.join(ctx.workspace,'offer.md'),'original');
 fs.mkdirSync(path.join(ctx.workspace,'src'));
 fs.writeFileSync(path.join(ctx.workspace,'src','quote.js'),'export function netQuote(gross, discount) {\n  const adjusted = gross - discount;\n  return adjusted < 0 ? 0 : adjusted;\n}\n');
 const mcp=load('mcp-discovery').createMcpDiscovery(ctx,async()=>{report.prompts.push('MCP');return true;},{loadEnabled:async()=>({servers:[{id:'stock',name:'Склад',url:'https://mcp.example.test',transport:'http'}]})});
 ctx.pluginTools=new Map(mcp.tools.map(t=>[t.definition.name,t]));
 const defs=toolDefs().concat(mcp.tools.map(t=>t.definition));
 const names=['doc_overview','doc_export','read_file','codebase_search','network_diagnostics','mcp_find_tools','generate_video','sheet_read','system_info','mcp_list_tools','generate_image'];
 report.tools=defs.filter(t=>names.includes(t.name)).map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
 const run=async(tool,args)=>{
  const result=await runToolStep({step:{tool,args},ctx,onEvent:ctx.onEvent});
  assert.ok(!result.error,result.error);
  const value=JSON.parse(JSON.stringify(result.result).replaceAll(JSON.stringify(ctx.workspace).slice(1,-1),'WORKSPACE'));
  report.steps[tool]={args,result:value};
  save();
  return result.result;
 };
 const overview=await run('doc_overview',{file});
 assert.match(overview.text,/Действующее предложение/);
 const saved=await run('doc_export',{file,format:'md'});
 assert.equal(path.basename(saved.path),'offer (2).md');
 assert.equal(fs.readFileSync(path.join(ctx.workspace,'offer.md'),'utf8'),'original');
 assert.deepEqual(fs.readFileSync(path.join(ctx.workspace,file)),doc);
 report.markdown=fs.readFileSync(saved.path,'utf8');
 assert.match(report.markdown,/2850/);
 const code=await run('codebase_search',{query:'netQuote'});
 assert.equal(code.hits[0].relative,path.join('src','quote.js'));
 await run('read_file',{path:code.hits[0].relative});
 const found=await run('mcp_find_tools',{query:'stock_lookup'});
 assert.equal(found.tools.length,1);
 assert.equal(found.tools[0].name,'stock_lookup');
 assert.deepEqual(report.rpc,['initialize','notifications/initialized','tools/list']);
 if(process.platform==='win32'){
  const network=await run('network_diagnostics',{});
  assert.equal(network.ping.replies,3);
  assert.equal(network.forwardingEnabled,null);
  assert.equal(network.systemProxyEnabled,null);
  assert.match(network.urlCheck,/не установлена/);
  assert.equal(network.externalIp,null);
  unreachable=true;
  const denied=await runToolStep({step:{tool:'network_diagnostics',args:{}},ctx,onEvent:ctx.onEvent});
  assert.equal(denied.result.ping.replies,0);
  assert.match(denied.result.ipCheck,/Нет ответов/);
  report.unreachable=denied.result.ipCheck;
 }
 const clip=await run('generate_video',{prompt:video,duration:8});
 assert.equal(clip.charged_pt,42);
 assert.equal(clip.url,fixtureURL);
 assert.deepEqual(report.polls,['processing','completed']);
 assert.equal(report.video.duration,8);
 report.ok=true;
 save();
 console.log('PASS',Object.keys(report.steps));
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>{os.networkInterfaces=originalInterfaces;app.exit(process.exitCode||0)});
