'use strict';
const {app}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'schai-fixture-'));
app.setPath('userData',dir);
async function run(){
 await app.whenReady();
 const {upsertHost}=require(path.resolve('electron/agent/ssh-store'));
 const {executeTool,toolDefs}=require(path.resolve('electron/agent/tools'));
 const {buildSystemPrompt}=require(path.resolve('electron/agent/agent-loop'));
 const ctx={toolProfile:'system',userDataPath:dir,workspace:dir,helpers:{}};
 const definitions=toolDefs().filter(t=>['ssh_list','ssh_exec','sftp_list','system_info'].includes(t.name));
 const tools=definitions.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
 const prompt=buildSystemPrompt({profile:'system',toolDefs:definitions,native:true,environment:{os:'Windows x64'}});
 for(const [name,id] of [['Архив','fixture-17'],['Schai','fixture-38']]){
   upsertHost(dir,{id,name,host:id+'.invalid',port:22,username:'fixture',password:'synthetic-only'});
 }
 const {hosts}=await executeTool('ssh_list',{},ctx);
 assert.equal(hosts.length,2);
 assert.deepEqual(hosts.map(h=>h.name),['Архив','Schai']);
 assert.ok(hosts.every(h=>!('password' in h)&&!('privateKey' in h)&&!('passphrase' in h)));
 const output={source:require('node:child_process').execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim(),platform:process.platform,arch:process.arch,count:hosts.length,hosts:hosts.map(({id,name})=>({id,name})),tools,prompt};
 assert.ok(!JSON.stringify(output).includes('synthetic-only'));
 fs.writeFileSync(path.join(__dirname,'profiles.json'),JSON.stringify(output,null,2));
}
run().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>app.exit(process.exitCode||0));
