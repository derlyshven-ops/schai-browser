'use strict';
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const net=require('node:net');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.join(os.tmpdir(),'schai-director-windows-ci');
const exe=path.resolve(process.argv[2]);const resources=path.join(path.dirname(exe),'resources');const extract=require('@electron/asar').extractFile;const fss=require('node:fs');for(const file of ['electron/main.js','electron/web-preload.js','electron/director/contract.js','electron/director/service.js','electron/director/preload.js'])assert(extract(path.join(resources,'app.asar'),path.join(...file.split('/'))).equals(fss.readFileSync(file)),file);assert(fss.readFileSync(path.join(resources,'director','director-scene.py')).equals(fss.readFileSync('electron/director/director-scene.py')));const expectBlender=process.argv[3]==='installed';
const foreign='https://example.invalid/fixture';
const route='https://schai.ru/persona-gpt?studio=director';
class CDP{
 constructor(ws){this.ws=ws;this.i=0;this.pending=new Map();this.handlers=new Map();ws.addEventListener('message',e=>{const d=JSON.parse(e.data);if(d.id){const p=this.pending.get(d.id);if(p){this.pending.delete(d.id);clearTimeout(p.t);d.error?p.reject(Error(d.error.message)):p.resolve(d.result);}}else this.handlers.get(d.method)?.(d.params);});}
 call(method,params={},ms=15000){const id=++this.i;return new Promise((resolve,reject)=>{const t=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout '+method));},ms);this.pending.set(id,{resolve,reject,t});this.ws.send(JSON.stringify({id,method,params}));});}
 async eval(expression,ms=15000){const r=await this.call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},ms);if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
 close(){this.ws.close();}
}
async function until(fn,label,limit=30000){const end=Date.now()+limit;let x;while(Date.now()<end){try{x=await fn();if(x)return x;}catch(e){x=e.message;}await delay(150);}throw Error(label+': '+String(x));}
async function run(){
 assert.equal(process.platform,'win32');assert.equal(process.env.GITHUB_ACTIONS,'true');await fs.mkdir(root,{recursive:true});
 const profile=await fs.mkdtemp(path.join(root,'packaged-profile-'));
 const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 const args=['--user-data-dir='+profile,'--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1','--disable-gpu','--proxy-server=http://127.0.0.1:1','schai://director'];
 await fs.writeFile(path.join(profile,'schai-config.json'),JSON.stringify({workspace:profile,autoUpdate:false,importOnboardingSeen:true,bundledClaudeSeeded:true,bundledVpnSeeded:true,osNotifyPrimed:true}));
 const env={...process.env,SCHAI_E2E:'1'};if(expectBlender)delete env.SCHAI_E2E;delete env.GITHUB_TOKEN;delete env.GH_TOKEN;delete env.ACTIONS_RUNTIME_TOKEN;
 const proc=spawn(exe,args,{env,stdio:['ignore','ignore','pipe']});
 const tabs=[];let tail='';const procClosed=new Promise(r=>proc.once('close',r));
 proc.stderr.on('data',x=>tail=(tail+String(x)).slice(-1200));
 const list=async()=>{assert.equal(proc.exitCode,null,'App exited '+tail);return await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();};
 const connect=async(predicate,label)=>{const target=await until(async()=>{return (await list()).find(predicate)},label);const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((res,rej)=>{ws.addEventListener('open',res,{once:true});ws.addEventListener('error',rej,{once:true});});const c=new CDP(ws);tabs.push(c);return c;};
 try {
  const shell=await connect(t=>t.url.endsWith('/renderer/index.html'),'shell');
  let state=await until(async()=>{const s=await shell.eval('window.schai?.getState()');return s?.tabs?.find(t=>t.url===route) ? s.tabs.map(t=>({url:t.url,id:t.id})) : null;},'Deep link route opened');
  console.log('DEEP_LINK_OK',JSON.stringify(state));
  await shell.eval('window.schai.switchTab('+JSON.stringify(state.find(t=>t.url===route).id)+')');
  console.log('ACTIVE_TEST_TAB');
  const c=await connect(t=>t.url===route,'Director page CDP');
  c.handlers.set('Fetch.requestPaused',p=>{
   if(p.request.url===route||p.request.url===foreign)c.call('Fetch.fulfillRequest',{requestId:p.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from('<!doctype html><title>Director synthetic package fixture</title><body>Director local fixture</body>').toString('base64')}).catch(()=>{});
   else c.call('Fetch.failRequest',{requestId:p.requestId,errorReason:'BlockedByClient'}).catch(()=>{});
  });
  await c.call('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
  await c.call('Page.navigate',{url:route});
  await until(()=>c.eval('document.title==="Director synthetic package fixture" && typeof window.schaiDirector==="object"'),'actual packaged route preload');
  const cap=await c.eval('window.schaiDirector.capability()');assert.equal(cap.available,expectBlender,'Blender discovery incorrect');if(!expectBlender)assert.equal(cap.reason,'blender-not-installed');assert.equal(cap.version,1);assert.equal(typeof cap.installUrl,'string');
  console.log('PACKAGED_CAPABILITY_OK',JSON.stringify(cap));
  await shell.eval('window.schai.switchTab('+JSON.stringify(state.find(t=>t.url===route).id)+')');
  console.log('CURRENT_ACTIVE',await shell.eval('window.schai.getState().then(s=>({activeTabId:s.activeTabId,tabs:s.tabs.map(t=>({id:t.id,url:t.url}))}))'));
  const invalid=await c.eval('window.schaiDirector.render({path:"invalid"})');assert.equal(invalid.code,'invalid-project');
  console.log('PACKAGED_SCHEMA_OK');
  await c.eval(`(()=>{const f=document.createElement('iframe');f.id='fixture-frame';f.src=${JSON.stringify(route)};document.body.append(f);return true;})()`);
  await until(()=>c.eval('document.getElementById("fixture-frame")?.contentDocument?.title==="Director synthetic package fixture"'),'same-route iframe loaded');
  assert.equal(await c.eval('typeof document.getElementById("fixture-frame").contentWindow.schaiDirector'),'undefined');console.log('PACKAGED_IFRAME_DENIED');
  await c.eval('document.getElementById("fixture-frame").remove()');
  const P={version:1,duration:2,fps:24,keys:[{time:0,pose:{headYaw:0,headPitch:0,lookX:0,lookY:0,brow:0,blink:0,smile:0,leftArm:0,rightArm:0,bodyTurn:0}},{time:1,pose:{headYaw:10,headPitch:0,lookX:0.5,lookY:0,brow:0,blink:1,smile:0,leftArm:20,rightArm:0,bodyTurn:0}}]};
  if(!expectBlender){
   const missing=await c.eval(`window.schaiDirector.render(${JSON.stringify(P)})`);assert.equal(missing.ok,false);assert.equal(missing.code,'blender-not-installed');console.log('PACKAGED_MISSING_BLENDER_OK');
   await c.call('Page.navigate',{url:foreign});await until(()=>c.eval('location.href==='+JSON.stringify(foreign)),'foreign page');assert.equal(await c.eval('typeof window.schaiDirector'),'undefined');console.log('PACKAGED_FOREIGN_DENIED');
   const warm=spawn(exe,['--user-data-dir='+profile,'schai://director'],{env,stdio:'ignore'});await new Promise((r,j)=>{warm.once('close',r);warm.once('error',j)});
   const next=await until(async()=>{const s=await shell.eval('window.schai.getState()');return s.tabs.find(t=>t.url===route)},'warm deep link');assert(next);console.log('PACKAGED_WARM_DEEP_LINK_OK');
   return;
  }
  await c.eval(`(()=>{window.__directorQA='waiting';window.schaiDirector.render(${JSON.stringify(P)}).then(async r=>{
   if(!r.ok){window.__directorQA=r;return;}
   const bytes=r.video instanceof Uint8Array?r.video:new Uint8Array(r.video);const url=URL.createObjectURL(new Blob([bytes],{type:r.mime}));
   const v=document.createElement('video');document.body.append(v);v.src=url;v.addEventListener('loadedmetadata',()=>{window.__directorQA={ok:true,width:v.videoWidth,height:v.videoHeight,duration:v.duration,bytes:r.byteLength};URL.revokeObjectURL(url);});
   v.addEventListener('error',()=>{window.__directorQA={ok:false,code:'decode'};});
  }).catch(e=>{window.__directorQA={ok:false,code:String(e)};});return true;})()`);
  console.log('READY_FOR_NATIVE_CONFIRM',proc.pid);
  const button=spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',path.resolve('scripts/director-ci-consent.ps1'),'-BrowserPid',String(proc.pid)],{stdio:'inherit'});const result=await new Promise((r,j)=>{button.once('close',r);button.once('error',j)});if(result!==0){console.log('RENDER_STATE_AFTER_CONSENT_FAILURE',JSON.stringify(await c.eval('window.__directorQA')));throw Error('Actual native consent did not succeed');}
  let reply;
  try {reply=await until(async()=>{const q=await c.eval('window.__directorQA');return q==='waiting'?null:q;},'native confirmation and render',300000);}
  catch(e){const cancelled=await c.eval('window.schaiDirector.cancel()');console.log('PACKAGED_NATIVE_CANCEL',JSON.stringify(cancelled));reply=await until(async()=>{const q=await c.eval('window.__directorQA');return q==='waiting'?null:q;},'cancel result',15000);}
  console.log('PACKAGED_RENDER_RESULT',JSON.stringify(reply));
  if(reply.ok){assert.equal(reply.width,640);assert.equal(reply.height,640);assert.ok(Math.abs(reply.duration-2)<0.1);console.log('PACKAGED_RENDER_OK');}
  else {throw Error('Render did not succeed '+JSON.stringify(reply));}
 } finally {
  tabs.forEach(t=>t.close());proc.kill('SIGTERM');
  await Promise.race([procClosed,delay(3000)]);if(proc.exitCode===null)proc.kill('SIGKILL');
  // Remove only this synthetic profile, never ordinary user's files.
  await fs.rm(profile,{force:true,recursive:true,maxRetries:3}).catch(()=>{});
 }
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
