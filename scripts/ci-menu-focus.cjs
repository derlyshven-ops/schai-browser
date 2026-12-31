'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {app,BrowserWindow,Menu}=require('electron');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {createServer}=require('node:http');
const stage=__dirname;
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'schai-focus-'));
app.setPath('userData',dir);
app.setPath('sessionData',dir);
process.env.SCHAI_E2E='1';
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
const report={states:[],popups:[],revision:require('node:child_process').execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim()};
const save=()=>fs.writeFileSync(path.join(stage,process.argv[2]+'.json'),JSON.stringify(report,null,2));
const popup=Menu.prototype.popup;
Menu.prototype.popup=function(opts){
 report.popups.push(this.items.map(item=>item.label));
 opts?.callback?.();
};
const secret=require(path.resolve('electron/secret-store.js'));
secret.userDataCandidates=()=>[dir];
const server=createServer((req,res)=>{
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
 res.end('<title>Склад Липа</title><main><h1>Склад Липа</h1><p>Накладная LIME-493. Остаток: 37 коробок. Отгружено: 14 коробок.</p></main>');
});
const until=async(fn,label,timeout=7500)=>{
 const end=Date.now()+timeout;
 let last;
 while(Date.now()<end){
   try{last=await fn();if(last)return last}catch(err){last=err.message}
   await delay(40);
 }
 throw Error(label+': '+String(last));
};
async function run(){
 await app.whenReady();
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/inventory';
 const win=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/renderer/index.html')),'shell');
 const wc=win.webContents;
 const evaluate=script=>wc.executeJavaScript(script);
 await until(()=>evaluate('document.getElementById("firstVisit")?.open'),'guest welcome');
 await evaluate('document.querySelector("#firstVisit [data-next]").click();document.querySelector("#firstVisit [data-next]").click();document.querySelector("#firstVisit [data-guest]").click();true');
 await until(()=>evaluate('!document.getElementById("firstVisit").open && window.schai.getState().then(s=>s.activeUrl==="schai://agent")'),'guest');
 const id=await evaluate('window.schai.createTab('+JSON.stringify(url)+')');
 const view=await until(()=>win.contentView.children.find(v=>v.webContents?.getURL()===url),'page');
 await until(()=>view.webContents.executeJavaScript('document.body?.innerText.includes("LIME-493")'),'inventory');
 const sendKey=async(keyCode,modifiers=[])=>{
   wc.sendInputEvent({type:'keyDown',keyCode,modifiers});
   if(!modifiers.length && keyCode.length===1)wc.sendInputEvent({type:'char',keyCode:keyCode.toLowerCase()});
   wc.sendInputEvent({type:'keyUp',keyCode,modifiers});
   await delay(160);
 };
 const state=async label=>{
   const result=await evaluate('({focus:document.activeElement?.id,modal:!document.getElementById("bookmarksModal").classList.contains("hidden"),search:document.getElementById("bookmarksModalSearch").value,find:document.getElementById("findInput").value,findOpen:!document.getElementById("findBar").classList.contains("hidden")})');
   report.states.push({label,...result,visible:view.getVisible(),popups:report.popups.length});
   save();
   return report.states.at(-1);
 };
 await evaluate('window.schai.bookmarksAdd({url:'+JSON.stringify(url)+',title:"Липа — склад"})');
 await sendKey('F',[process.platform==='darwin'?'meta':'control']);
 await until(()=>evaluate('document.activeElement?.id==="findInput"'),'page search');
 await state('find');
 await evaluate('document.getElementById("bookmarksSearchBtn").click();true');
 await until(()=>evaluate('document.activeElement?.id==="bookmarksModalSearch"'),'bookmarks');
 await state('bookmarks');
 await sendKey('L');
 await sendKey('F',[process.platform==='darwin'?'meta':'control']);
 await sendKey('F3');
 const afterKey=await state('key');
 await sendKey('Escape');
 const afterEsc=await state('escape');
 await evaluate('document.getElementById("menuBtn").click();true');
 await delay(140);
 const afterMenu=await state('menu');
 console.log(JSON.stringify(report.states));
 assert.equal(afterKey.focus,'bookmarksModalSearch');
 assert.equal(afterKey.find,'');
 assert.equal(afterKey.search,'l');
 assert.equal(afterEsc.modal,false);
 assert.equal(afterMenu.visible,true);
 assert.equal(afterMenu.popups,1);
 assert.equal(await evaluate('window.schai.getState().then(s=>s.activeTabId)'),id);
 report.page=await view.webContents.executeJavaScript('document.body.innerText');
 await sendKey('Escape');
 const normal=await state('normal');
 assert.equal(normal.findOpen,false);
 assert.equal(normal.visible,true);
 assert.equal(normal.modal,false);
 const {browserPageText}=require(path.resolve('electron/browser/page-agent'));
 const page=await browserPageText(view.webContents);
 assert.match(page.text,/LIME-493/);
 assert.match(page.text,/37 коробок/);
 assert.match(page.text,/14 коробок/);
 report.text=page.text;
 report.platform=process.platform;
 report.arch=process.arch;
 report.electron=process.versions.electron;
 save();
}
require(path.resolve('electron/main.js'));
run().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>{save();server.close();Menu.prototype.popup=popup;app.exit(process.exitCode||0)});
