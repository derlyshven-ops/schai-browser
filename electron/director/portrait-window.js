'use strict';
const {app, BrowserWindow, session, dialog, protocol} = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const {pathToFileURL} = require('node:url');
const {locateBlender} = require('./service');
const {createPortraitExporter} = require('./portrait-export');
const {synthesize,synthesizeTimed} = require('./portrait-voice');

// Write beside the destination and replace only after a complete write.
// An auto-appended extension must never silently replace an existing file.
async function saveOutput(chosen,suffix,data,signal) {
  const target=chosen.toLowerCase().endsWith(suffix) ? chosen : chosen+suffix;
  const temp=await fs.mkdtemp(path.join(path.dirname(target),'.schai-output-'));
  const file=path.join(temp,'output'+suffix);
  const output={saved:false,cleanupFailed:false,target};
  try {
    await fs.writeFile(file,data,{mode:0o600,flag:'wx',flush:true});
    // Atomic commit point. Before this, cancellation preserves the old file.
    if(!signal?.aborted) {
      if(target===chosen)await fs.rename(file,target);
      else await fs.link(file,target);
      output.saved=true;
    }
  } finally {
    // A busy filesystem after the atomic commit cannot undo a completed save.
    try {await fs.rm(temp,{recursive:true,force:true,maxRetries:5});}
    catch {output.cleanupFailed=true;}
  }
  return output;
}

const ORIGIN = 'schai-portrait://studio';
const PAGE = ORIGIN + '/index.html';
const files = new Set(['index.html','studio.css','studio.js','motion.js','mesh.js','head.js','lips.js','example.png',
  'vendor/vision_bundle.mjs','vendor/vision_wasm_internal.js','vendor/vision_wasm_internal.wasm','vendor/face_landmarker.task']);
const mime = {html:'text/html; charset=utf-8',js:'text/javascript',mjs:'text/javascript',css:'text/css',png:'image/png',wasm:'application/wasm'};
const agentUrl = pathToFileURL(path.join(__dirname,'../../renderer/system-agent.html')).href;
protocol.registerSchemesAsPrivileged([{scheme:'schai-portrait',privileges:{
  standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true
}}]);

function registerPortrait({handle, isAgent, openCharacter, getMain, e2e}) {
  let current, partition;
  // Includes work from any previously closed editor, until child processes
  // have exited and the job's private temporary files have been removed.
  const pending=new Set();
  function track(work) {
    pending.add(work);
    const done=()=>pending.delete(work);
    work.then(done,done);
    return work;
  }
  function localSession() {
    if (partition) return partition;
    partition = session.fromPartition('schai-portrait-local',{cache:false});
    partition.protocol.handle('schai-portrait',async request=>{
      const name = request.url.slice(ORIGIN.length+1);
      if (request.url !== ORIGIN+'/'+name || !files.has(name)) return new Response(null,{status:404});
      try {
        const body = await fs.readFile(path.join(__dirname,'../../renderer/portrait',name));
        return new Response(body,{headers:{'Content-Type':mime[name.split('.').pop()]||'application/octet-stream',
          'Content-Security-Policy':"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; media-src blob:; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          'Cache-Control':'no-store'}});
      } catch {return new Response(null,{status:404});}
    });
    partition.webRequest.onBeforeRequest((req,done)=>done({cancel:!req.url.startsWith(ORIGIN+'/') && !req.url.startsWith('blob:'+ORIGIN+'/') && !req.url.startsWith('data:')}));
    const owns = wc => !!current && !current.win.isDestroyed() && wc === current.win.webContents && wc.getURL()===PAGE && (e2e || (current.win.isVisible() && !current.win.isMinimized()));
    partition.setPermissionCheckHandler((wc,perm)=>perm==='media' && owns(wc));
    partition.setPermissionRequestHandler((wc,perm,respond,details)=>{
      respond(perm==='media' && owns(wc) && details.isMainFrame!==false &&
        details.mediaTypes?.length===1 && ['audio','video'].includes(details.mediaTypes[0]));
    });
    return partition;
  }
  function dispose(job) {
    if(current===job) current=null;
    job.result=null;
    job.abort.abort();
    return track(job.encoder.cancel());
  }
  async function launch(job,scene) {
    if(job.launching)return false;
    job.launching=true;
    try {
      await require('./blender-ui').openBlender(job.executable,path.join(app.getPath('userData'),'Blender','4.5'),scene);
      return true;
    } finally {job.launching=false;}
  }
  handle('schai:portrait-open',async event=>{
    if(!isAgent(event) || event.senderFrame!==event.sender.mainFrame || event.senderFrame?.url!==agentUrl)
      throw Error('Откройте Blender из Schai GPT.');
    if (current && !current.win.isDestroyed()) {
      const win=current.win;
      if(win.isMinimized())win.restore();
      if(!e2e){ win.show(); win.focus(); }
      return true;
    }
    const win=new BrowserWindow({
      title:'Blender · Schai GPT',width:1176,height:834,minWidth:820,minHeight:620,show:false,
      autoHideMenuBar:true,backgroundColor:'#101116',
      webPreferences:{preload:path.join(__dirname,'portrait-preload.js'),session:localSession(),
        sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}
    });
    const root = app.isPackaged ? process.resourcesPath : undefined;
    const job=current={win,executable:locateBlender(process.platform,root),dir:root?path.join(root,'director'):__dirname,abort:new AbortController(),encoder:createPortraitExporter({
      blenderPath:locateBlender(process.platform,root),
      scriptPath:path.join(root ? path.join(root,'director'):__dirname,'portrait-export.py')
    })};
    const stopMedia=()=>{
      if(!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('schai:portrait-suspend');
    };
    win.on('hide',stopMedia);
    win.on('minimize',stopMedia);
    win.setMenu(null);
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    win.webContents.on('render-process-gone',()=>win.destroy());
    win.once('closed',()=>void dispose(job).catch(()=>{}));
    try {await win.loadURL(PAGE);if(!win.isDestroyed()&&!e2e)win.show();return true;}
    catch(error){if(!win.isDestroyed()) win.destroy();throw error;}
  });
  handle('schai:portrait',async(event,action,payload)=>{
    const job=current;
    if(!job || job.win.isDestroyed() || job.win.webContents!==event.sender ||
       event.senderFrame!==event.sender.mainFrame || event.senderFrame?.url!==PAGE)
      throw Error('Недоступно вне редактора.');
    switch(action) {
      case 'full':return launch(job);
      case 'scene': {
        if(job.scene)throw Error('Сцена уже готовится.');
        const controller=job.scene=new AbortController();
        const abort=()=>controller.abort();
        job.abort.signal.addEventListener('abort',abort,{once:true});
        try {
          const {createPortraitScene}=require('./portrait-scene');
          const data=await track(createPortraitScene({blenderPath:job.executable,
            scriptPath:path.join(job.dir,'portrait-scene.py'),signal:controller.signal},payload));
          if(controller.signal.aborted || job!==current)return false;
          const dest=await dialog.showSaveDialog(job.win,{defaultPath:'Schai-portrait.blend',
            title:'Сохранить проект с фото и звуком и открыть в Blender',filters:[{name:'Blender',extensions:['blend']}]});
          if(dest.canceled||!dest.filePath||controller.signal.aborted||job!==current)return false;
          const {saved,cleanupFailed,target}=await track(saveOutput(dest.filePath,'.blend',data,controller.signal));
          const opened=saved && !controller.signal.aborted && job===current &&
            await launch(job,target).catch(()=>false);
          return {saved,opened,cleanupFailed};
        } finally {
          job.abort.signal.removeEventListener('abort',abort);job.scene=null;
        }
      }
      case 'character': {
        const main=getMain();
        if(!main || main.isDestroyed())throw Error('Откройте окно Schai.');
        const id=await openCharacter();
        if(id){main.show(); main.focus();}
        return !!id;
      }
      case 'timed':
      case 'voice':
        if(job.busyVoice)throw Error('Подождите, идёт озвучка.');
        job.busyVoice=true;
        try {return await track((action==='timed'?synthesizeTimed:synthesize)(payload,job.abort.signal,app.isPackaged?job.dir:path.resolve(__dirname,'../../vendor')));} finally {job.busyVoice=false;}
      case 'start':job.result=null;return job.encoder.start(payload);
      case 'frame':return job.encoder.frame(payload);
      case 'cancel':job.scene?.abort();return job.encoder.cancel();
      case 'finish':job.result=await job.encoder.finish(); return job.result;
      case 'discard':job.result=null;return true;
      case 'save': {
        const data=job.result;
        if(!data || job.saving)return false;
        job.saving=true;
        try {
          const dest=await dialog.showSaveDialog(job.win,{defaultPath:'Schai-portrait.mp4',filters:[{name:'MP4',extensions:['mp4']}]});
          if(dest.canceled || !dest.filePath || current!==job || data!==job.result)return false;
          const {saved,cleanupFailed}=await track(saveOutput(dest.filePath,'.mp4',data,job.abort.signal));
          return {saved,cleanupFailed};
        } finally {job.saving=false;}
      }
      default:throw Error('Неизвестное действие');
    }
  });
  return {
    active:()=>!!current || pending.size>0,
    async shutdown(){
      if(current)dispose(current);
      await Promise.allSettled([...pending]);
    }
  };
}
module.exports={registerPortrait};
