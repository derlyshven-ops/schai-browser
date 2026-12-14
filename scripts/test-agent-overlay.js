'use strict';
// Run with electron scripts/test-agent-overlay.js (no live web accounts).
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises');
const agent=require('../electron/browser/page-agent');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'schai-cursor-'));
app.setPath('userData',dir);
app.on('quit',()=>{fs.rmSync(dir,{force:true,recursive:true,maxRetries:3});});
const page='<!doctype html><meta charset="utf-8"><title>Тест формы</title>'+
  '<link rel="stylesheet" href="/form.css"><main><small>ТЕСТОВАЯ СТРАНИЦА</small><h1>Вход</h1>'+
  '<label>Электронная почта<input type="email" autocomplete="off"></label>'+
  '<label>Пароль<input type="password" autocomplete="off"></label><button>Далее</button></main>';
const css='body{margin:0;display:grid;place-items:center;min-height:100vh;background:#eff2f7;font:14px system-ui;color:#161c2b}'+
  'main{background:white;padding:32px;width:min(320px,70vw);border-radius:18px}small{letter-spacing:.14em;color:#7b8499}'+
  'input,button{display:block;margin:7px 0 14px;border:1px solid #d5dae6;border-radius:8px;width:100%;box-sizing:border-box;height:40px}'+
  'button{background:#3278eb;color:white;font:600 15px system-ui}';
async function test(){
  const server=require('node:http').createServer((req,res)=>{
    if(req.url==='/form.css'){res.setHeader('Content-Type','text/css');return res.end(css);}
    if(req.url!=='/plain')res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'"+(req.url==='/trusted'?"; require-trusted-types-for 'script'":''));
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(page);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const win=new BrowserWindow({width:960,height:620,useContentSize:true,show:false,webPreferences:{backgroundThrottling:false}});
  const wc=win.webContents;
  const inspect=()=>wc.executeJavaScript('('+function(){
    const host=document.getElementById('schai-agent-overlay');
    const root=host?.shadowRoot;
    if(!root)return null;
    const cursor=root.querySelector('.cursor');
    const svg=cursor.querySelector('svg');
    const rect=svg.getBoundingClientRect();
    const button=document.querySelector('button').getBoundingClientRect();
    return {width:rect.width,height:rect.height,position:getComputedStyle(cursor).position,opacity:getComputedStyle(cursor).opacity,
      badge:getComputedStyle(root.querySelector('.badge')).opacity,
      target:document.elementFromPoint(button.x+10,button.y+10)?.tagName,
      x:rect.x,y:rect.y,docWidth:document.documentElement.scrollWidth,viewport:innerWidth};
  }.toString()+')()');
  async function capture(name){
    if(!process.env.SCHAI_SCREENSHOTS)return;
    await wait(100);
    const img=await wc.capturePage();
    fs.writeFileSync(path.join(process.env.SCHAI_SCREENSHOTS,name+'.png'),img.toPNG());
  }
  try {
    for(const mode of ['strict','trusted','plain']){
      await win.loadURL('http://127.0.0.1:'+server.address().port+'/'+mode);
      await agent.setAgentVisionLive(wc,true);
      await agent.setAgentAttached(wc,true);
      await wait(180);
      const initial=await inspect();
      if(mode==='strict'){
        await capture('idle');
        const target={isDestroyed:()=>false,getURL:()=>wc.getURL(),debugger:wc.debugger,
          capturePage:async()=>{throw Error('UnknownVizError');}};
        const wasAttached=wc.debugger.isAttached();
        const frame=await agent.browserScreenshot(target);
        assert.equal(wc.debugger.isAttached(),wasAttached);
        assert(frame.width>100 && frame.width<=1280 && frame.height>100 && frame.bytes>1000);
        assert.equal(frame.mime,'image/jpeg');
        let calls=0;
        await assert.rejects(agent.browserScreenshot({...target,getURL:()=>String(calls++)}),/изменилась/);
        console.log('PASS isolated viewport recovery and navigation guard');
      }
      console.log(mode,initial);
      assert(initial);
      assert.equal(initial.width,28);
      assert.equal(initial.height,28);
      assert.equal(initial.position,'fixed');
      assert.equal(initial.opacity,'0');
      assert.equal(initial.badge,'0');
      for(const zoom of [1,0.8,1.25,2]){
        wc.setZoomFactor(zoom);
        await wait(60);
        const point=await wc.executeJavaScript('(()=>{const b=document.querySelector("button").getBoundingClientRect();return [b.x+10,b.y+10]})()');
        await agent.moveOverlayCursor(wc,...point,{click:true,ms:160});
        let moving=await inspect();
        // A hidden window may miss the last animation frame under load.
        for(let i=0;i<12 && (Math.abs(moving.x+4.78-point[0])>=0.1 ||
            Math.abs(moving.y+3.15-point[1])>=0.1);i++){
          await wait(25);
          moving=await inspect();
        }
        if(mode==='strict'&&zoom===1)await capture('working');
        assert(Math.abs(moving.width-28)<0.05);
        assert(Math.abs(moving.height-28)<0.05);
        assert.equal(moving.opacity,'1');
        assert.equal(moving.target,'BUTTON');
        assert(moving.docWidth<=moving.viewport);
        assert(Math.abs(moving.x+4.78-point[0])<0.1 && Math.abs(moving.y+3.15-point[1])<0.1);
        await agent.clearAgentOverlay(wc);
        assert.equal((await inspect()).opacity,'0');
      }
      wc.setZoomFactor(1);
      await agent.setAgentAttached(wc,false);
      await agent.stopPageAgentWork(wc);
      // Detached styles must not expose any raw overlay nodes.
      await wc.executeJavaScript('document.getElementById("schai-agent-overlay").shadowRoot.adoptedStyleSheets=[]');
      assert.equal((await inspect()).width,0);
    }
    console.log('PASS overlay size, visibility, click-through and cleanup');
  } finally{win.destroy();server.close();}
}
app.whenReady().then(test).then(()=>app.quit(),err=>{console.error(err);app.exit(1);});
