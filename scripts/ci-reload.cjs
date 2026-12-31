const {app,BrowserWindow}=require('electron');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {browserSnapshot}=require(path.resolve('electron/browser/page-agent'));
const {createServer}=require('node:http');
app.setPath('userData',fs.mkdtempSync(path.join(__dirname,'profile-')));
let release,signal;
const pending=new Promise(resolve=>signal=resolve);
let latest=false;
const server=createServer((req,res)=>{
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
 if(req.url==='/frame')return res.end(latest?'Отгружено 12 коробок':'Отгружено 1 коробка');
 const body='<title>Реестр</title><main>'+(latest?'ЯСЕНЬ-41, остаток 35 коробок':'ДУБ-72, остаток 4 коробки')+'<iframe src="/frame"></iframe></main>';
 if(latest){release=()=>res.end(body);signal();return;}
 res.end(body);
});
async function main(){
 await app.whenReady();
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const w=new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
 try{
  await w.loadURL('http://127.0.0.1:'+server.address().port+'/report');
  if(w.webContents.isLoading())await once(w.webContents,"did-stop-loading");
  const before=await browserSnapshot(w.webContents);
  assert.match(before.text,/ДУБ-72/);
  latest=true;
  const done=once(w.webContents,'did-finish-load');
  w.webContents.reload();
  await pending;
  const loading=w.webContents.isLoadingMainFrame();
  assert.ok(loading);
  const result=await browserSnapshot(w.webContents).catch(e=>e.message);
  assert.match(result,/Страница изменилась/);
  release();
  await done;
  if(w.webContents.isLoading())await once(w.webContents,"did-stop-loading");
  const after=await browserSnapshot(w.webContents);
  assert.equal(before.url,after.url);
  assert.match(after.text,/ЯСЕНЬ-41/);
  assert.match(after.frameText,/12 коробок/);
  assert.doesNotMatch(JSON.stringify(after),/ДУБ-72/);
  const report={platform:process.platform,arch:process.arch,source:process.versions.electron,loading,result,before:before.text,after:after.text,frame:after.frameText};
  fs.writeFileSync(path.join(__dirname,'reload.json'),JSON.stringify(report,null,2));
  console.log(report);
 }finally{w.destroy();server.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>app.exit(process.exitCode||0));
