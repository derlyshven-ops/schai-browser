'use strict';
const {app,BrowserWindow}=require('electron');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createServer}=require('node:http');
const {browserPageText,browserSnapshot}=require(path.resolve('electron/browser/page-agent'));
const {clickPierceRef,inspectPierceRef}=require(path.resolve('electron/browser/cdp-pierce'));
const {readPage}=require(path.resolve('electron/browser/page-control'));
app.setPath('userData',fs.mkdtempSync(path.join(__dirname,'profile-')));
const report={platform:process.platform,arch:process.arch,electron:process.versions.electron,source:require('node:child_process').execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim(),cases:[]};
const save=()=>fs.writeFileSync(path.join(__dirname,process.argv[2]+'.json'),JSON.stringify(report,null,2));
let version=1;
const server=createServer((req,res)=>{
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
 res.end(req.url==='/frame'?'<button onclick="document.body.dataset.done=1">Сверить №'+version+'</button>':'<title>Проверка</title><main>Снимок '+version+'<iframe src="/frame"></iframe></main>');
});
async function run(){
 await app.whenReady();
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/check';
 const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 try{
   await w.loadURL(url);
   const wc=w.webContents;
   for(const [kind,read] of [['agent',browserSnapshot],['panel',readPage]]){
     const raw=wc.executeJavaScript.bind(wc);
     let resume;
     const entered=new Promise(resolve=>{
       wc.executeJavaScript=async (...args)=>{
         const result=await raw(...args);
         if(result?.text?.includes('Снимок')&&!resume){
           await new Promise(continueRead=>{resume=continueRead;resolve()});
         }
         return result;
       };
     });
     const delayed=browserPageText(wc);
     await entered;
     wc.executeJavaScript=raw;
     version++;
     const loaded=once(wc,'did-finish-load');
     wc.reload();
     await loaded;
     const fresh=await read(wc);
     const ref=(fresh.items||fresh.elements).find(item=>item.iframe && String(item.text).includes('Сверить №'+version))?.ref;
     const item={kind,ref,prior:ref&&inspectPierceRef(wc,ref)};
     report.cases.push(item);save();
     assert.ok(ref);
     assert.ok(item.prior);
     resume();
     const text=await delayed;
     assert.match(text.text,new RegExp('Снимок '+version));
     item.after=inspectPierceRef(wc,ref);
     save();
     assert.deepEqual(item.after,item.prior);
     item.click=await clickPierceRef(wc,ref);
     assert.equal(item.click.ok,true);
     const frame=wc.mainFrame.framesInSubtree[1];
     for(let i=0;i<25;i++){
       if(await frame.executeJavaScript('document.body.dataset.done')) break;
       await new Promise(resolve=>setTimeout(resolve,60));
     }
     item.done=await frame.executeJavaScript('document.body.dataset.done');
     save();
     assert.equal(item.done,'1');
   }
   console.log('PASS', report.cases.map(c=>[c.kind,c.ref,c.done]));
 }finally{w.destroy();server.close();}
}
run().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>app.exit(process.exitCode||0));
