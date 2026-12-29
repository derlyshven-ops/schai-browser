'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {pathToFileURL}=require('node:url');

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'schai-portrait-life-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const handlers={}, signals=[], sent=[];
  let win, save;
  class Window extends EventEmitter {
    constructor(){
      super();
      win=this;
      this.webContents=Object.assign(new EventEmitter(),{
        send:event=>sent.push(event),setWindowOpenHandler(){},isDestroyed:()=>false,
        getURL:()=>this.url,
      });
    }
    isDestroyed(){return false;}
    setMenu(){}
    show(){}
    isVisible(){return true;}
    isMinimized(){return false;}
    loadURL(url){this.url=url;this.webContents.mainFrame={url};}
  }
  const dependencies={
    'electron':{app:{isPackaged:false},BrowserWindow:Window,dialog:{showSaveDialog:async()=>({filePath:save})},
      protocol:{registerSchemesAsPrivileged(){}},session:{fromPartition:()=>({
        protocol:{handle(){}},webRequest:{onBeforeRequest(){}},setPermissionCheckHandler(){},setPermissionRequestHandler(){}
      })}},
    './service':{locateBlender:()=>'/fixture'},
    './portrait-export':{createPortraitExporter:()=>({cancel:async()=>{},finish:async()=>Buffer.from('sample')})},
    './portrait-scene':{createPortraitScene:({signal})=>wait(signal)},
    './portrait-voice':{synthesize:(_,signal)=>wait(signal)}
  };
  function wait(signal){
    const deferred=Promise.withResolvers();
    signals.push({signal,...deferred});
    return deferred.promise;
  }
  const folder=path.resolve(__dirname,'../electron/director');
  const source=await fs.readFile(path.join(folder,'portrait-window.js'),'utf8');
  const mod={};
  const compile=require('node:vm').compileFunction(source,['require','module','__dirname']);
  compile(id=>dependencies[id]??require(id),mod,folder);
  const api=mod.exports.registerPortrait({handle:(name,fn)=>{handlers[name]=fn;},isAgent:()=>true});
  const frame={url:pathToFileURL(path.resolve(folder,'../../renderer/system-agent.html')).href};
  await handlers['schai:portrait-open']({sender:{mainFrame:frame},senderFrame:frame});
  const event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
  return {api,win,sent,dir,signals,setSave:value=>{save=value;},call:key=>handlers['schai:portrait'](event,key)};
}
test('a hidden or minimized portrait editor must suspend capture', async t=>{
  const {api,win,sent}=await fixture(t);
  win.emit('minimize');win.emit('hide');
  assert.deepEqual(sent,['schai:portrait-suspend','schai:portrait-suspend']);
  await api.shutdown();
});
for(const closeFirst of [true,false])test('quit waits for child close and cleanup, editor already closed = '+closeFirst,async t=>{
  const {api,win,signals,call}=await fixture(t);
  const calls=Promise.allSettled([call('scene'),call('voice')]);
  if(closeFirst)win.emit('closed');
  assert.equal(api.active(),true);
  let done=false;
  const pending=api.shutdown().then(()=>{done=true;});
  assert.equal(signals.length,2);
  assert.ok(signals.every(entry=>entry.signal.aborted));
  signals[0].reject(Error('cancelled'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  signals[1].reject(Error('cancelled'));
  await Promise.all([calls,pending]);
  assert.equal(api.active(),false);
});
test('failed writes and an implicit .mp4 extension preserve an existing file',async t=>{
  const {dir,api,setSave,call}=await fixture(t);
  const target=path.join(dir,'sample.mp4');
  await fs.writeFile(target,'original');
  await call('finish');
  setSave(target.slice(0,-4));
  await assert.rejects(call('save'));
  setSave(target);
  const write=t.mock.method(fs,'writeFile',async()=>{throw Error('disk full');});
  await assert.rejects(call('save'),/disk full/);
  write.mock.restore();
  assert.equal(await fs.readFile(target,'utf8'),'original');
  assert.equal((await call('save')).saved,true);
  assert.equal(await fs.readFile(target,'utf8'),'sample');
  assert.deepEqual(await fs.readdir(dir),['sample.mp4']);
  await api.shutdown();
});

for(const before of [true,false])test('cancelling a project save '+(before?'before':'after')+' atomic commit',async t=>{
  const {dir,api,setSave,call,signals}=await fixture(t);
  const target=path.join(dir,'example.blend');
  await fs.writeFile(target,'old');
  setSave(target);
  const method=before?'writeFile':'rename', original=fs[method];
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  const mock=t.mock.method(fs,method,async(...args)=>{
    await original(...args);
    entered.resolve();
    await release.promise;
  });
  const saving=call('scene');
  signals[0].resolve(Buffer.from('new'));
  await entered.promise;
  await call('cancel');
  release.resolve();
  const result=await saving;
  mock.mock.restore();
  if(before)assert.equal(result.saved,false);
  else {assert.equal(result.saved,true);assert.equal(result.opened,false);}
  assert.equal(await fs.readFile(target,'utf8'),before?'old':'new');
  assert.deepEqual(await fs.readdir(dir),['example.blend']);
  await api.shutdown();
});

for(const scene of [true,false])test('cleanup error after commit preserves '+(scene?'project':'movie')+' success',async t=>{
  const {dir,api,setSave,call,signals}=await fixture(t);
  const target=path.join(dir,scene?'sample.blend':'sample.mp4');
  setSave(target);
  await fs.writeFile(target,'old');
  const mock=t.mock.method(fs,'rm',async()=>{
    await call('cancel');
    throw Object.assign(new Error('busy'),{code:'EBUSY'});
  });
  let result;
  try {
    if(scene){
      const saving=call('scene');
      signals[0].resolve(Buffer.from('sample'));
      result=await saving;
      assert.equal(result.opened,false);
    } else {
      await call('finish');
      result=await call('save');
    }
  } finally {mock.mock.restore();}
  assert.equal(result.saved,true);
  assert.equal(result.cleanupFailed,true);
  assert.equal(await fs.readFile(target,'utf8'),'sample');
  const source=await fs.readFile(path.resolve(__dirname,'../renderer/portrait/studio.js'),'utf8');
  const format=require('node:vm').runInNewContext('('+source.slice(source.indexOf('function saveMessage('),source.indexOf("listen('save',"))+')');
  const text=format(result,scene?'scene':'movie');
  assert.match(text,scene?/Проект сохранён/:/Видео сохранено/);
  assert.match(text,/временная папка/);
  assert.doesNotMatch(text,/отменено/);
  await api.shutdown();
});

test('a delayed first movie save cannot confirm the next clip or close via Escape',async t=>{
  const {dir,api,setSave,call}=await fixture(t);
  const source=await fs.readFile(path.resolve(__dirname,'../renderer/portrait/studio.js'),'utf8');
  const handlers={}, result={open:true,close(){this.open=false;}};
  const nodes={result,save:{},back:{},saved:{}};
  let count=0;
  const sandbox={savedUrl:'blob:A',listen:(k,fn)=>handlers[k]=fn,ui:id=>nodes[id],
    studio:{save:()=>{count++;return call('save');}},releaseMovie(){}};
  require('node:vm').runInNewContext(source.slice(source.indexOf('let savingMovie='),source.indexOf('function suspendMedia()')),sandbox);
  const a=path.join(dir,'a.mp4'), b=path.join(dir,'b.mp4');
  setSave(a);
  await call('finish');
  const entered=Promise.withResolvers(), release=Promise.withResolvers(), remove=fs.rm;
  const slow=t.mock.method(fs,'rm',async(...args)=>{
    entered.resolve();await release.promise;return remove(...args);
  });
  const writing=handlers.save();
  await entered.promise;
  let prevented=false;
  result.oncancel({preventDefault(){prevented=true;}});
  handlers.back();
  await handlers.save();
  assert.ok(prevented&&nodes.save.disabled&&nodes.back.disabled&&result.open);
  assert.equal(count,1);
  // Also simulate an unexpected programmatic replacement of the result.
  sandbox.savedUrl='blob:B';nodes.saved.textContent='';
  release.resolve();
  await writing;
  slow.mock.restore();
  assert.equal(nodes.saved.textContent,'');
  assert.ok(!nodes.save.disabled&&!nodes.back.disabled);
  setSave(b);
  await call('finish');
  await handlers.save();
  assert.equal(count,2);
  assert.equal(nodes.saved.textContent,'Видео сохранено.');
  assert.deepEqual((await fs.readdir(dir)).sort(),['a.mp4','b.mp4']);
  await api.shutdown();
});
