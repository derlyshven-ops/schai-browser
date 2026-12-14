'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {createRequire}=require('node:module');
const {EventEmitter}=require('node:events');
const filename=require.resolve('../electron/updater');
const localRequire=createRequire(filename);
const day=86400000;

// Simulate multiple browser processes sharing a profile and a controllable clock.
// The network boundary is replaced with a verified-metadata fixture.
function launch(t,platform,clock,dir) {
  const timers=new Set();
  const powerMonitor=new EventEmitter();
  const events=[];
  const autoUpdater=Object.assign(new EventEmitter(),{setFeedURL(){}});
  const app={getVersion:()=>'1.0.0',getPath:()=>dir,isPackaged:false};
  const context={
    require(name) {
      if(name==='electron')return {app,Notification:{isSupported:()=>false},powerMonitor};
      if(name==='electron-updater')return {autoUpdater};
      return localRequire(name);
    },
    __dirname:path.dirname(filename),module:{exports:{}},process:{platform,arch:'arm64',env:{},execPath:process.execPath},
    URL,Buffer,console,
    Date:class extends Date {
      constructor(...args){super(...(args.length?args:[clock.now]));}
      static now(){return clock.now;}
    },
    setTimeout(fn,delay){const entry={fn,at:clock.now+delay};timers.add(entry);return entry;},
    clearTimeout(entry){timers.delete(entry);},
    probe:async()=>{
      clock.requests++;
      return {meta:{version:'1.1.0',zip:'https://browser.schai.ru/desktop/Schai-1.1.0-mac-arm64.zip'},source:'test'};
    }
  };
  vm.runInNewContext(fs.readFileSync(filename,'utf8')+'\nfetchSignedUpdateMeta = probe;',context);
  const api=context.module.exports;
  api.initUpdater({userDataPath:dir,onEvent:e=>events.push(e)});
  const tick=async ms=>{
    clock.now+=ms;
    for (const timer of [...timers]) if(timer.at<=clock.now && timers.delete(timer)) await timer.fn();
  };
  return {api,events,tick,powerMonitor};
}
for (const platform of ['darwin','win32']) {
  test(platform+' daily check survives relaunch, wake, snooze and manual checks',async t=>{
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'schai-daily-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const clock={now:Date.now(),requests:0};
    let run=launch(t,platform,clock,dir);
    await run.tick(400);
    assert.equal(clock.requests,1);
    assert.equal(run.events.at(-1).state,'available');
    await run.tick(1000);
    run.api.snoozeUpdate(dir,'1.1.0');
    run=launch(t,platform,clock,dir);
    run.powerMonitor.emit('resume');
    await run.tick(day-1001);
    assert.equal(clock.requests,1);
    assert(!run.events.some(e=>e.showDialog));
    await run.tick(1);
    assert.equal(clock.requests,2);
    assert.equal(run.events.at(-1).showDialog,false);
    await run.tick(1000);
    assert.equal(run.events.at(-1).reminder,true);
    assert.equal(clock.requests,2);
    run=launch(t,platform,clock,dir);
    assert.equal(run.events.at(-1).showDialog,false);
    await run.api.checkForUpdates(dir,{force:true});
    assert.equal(clock.requests,3);
    require('../electron/agent/config').saveConfig(dir,{autoUpdate:false});
    await run.tick(day);
    run.powerMonitor.emit('resume');
    assert.equal(clock.requests,3);
    await run.api.checkForUpdates(dir,{force:true});
    assert.equal(clock.requests,4);
  });
}
