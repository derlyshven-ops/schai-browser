'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
// Exercise the isolated desktop editor with synthetic media and no external network.
const executable=path.resolve(process.argv[2]);
async function until(fn,label,timeout=35000){
  const deadline=Date.now()+timeout;
  let last;
  while(Date.now()<deadline){
    try {last=await fn();if(last)return last;} catch(err){last=err.message;}
    await delay(125);
  }
  throw Error(label+' — '+String(last??'no result'));
}

class CDP {
  constructor(socket){
    this.ws=socket;
    this.counter=0;
    this.pending=new Map();
    this.listeners=new Map();
    socket.addEventListener('message',event=>{
      const data=JSON.parse(event.data);
      if(data.id){
        const entry=this.pending.get(data.id);
        if(!entry)return;
        this.pending.delete(data.id);
        if(data.error)entry.reject(Error(data.error.message));
        else entry.resolve(data.result);
      }else this.listeners.get(data.method)?.(data.params);
    });
    socket.addEventListener('close',()=>{
      for(const entry of this.pending.values())entry.reject(Error('CDP closed'));
      this.pending.clear();
    });
  }
  async call(method,params={}){
    const id=++this.counter;
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout: '+method));},90000);
      this.pending.set(id,{
        resolve:value=>{clearTimeout(timeout);resolve(value);},
        reject:error=>{clearTimeout(timeout);reject(error);},
      });
      try{this.ws.send(JSON.stringify({id,method,params}));}
      catch(error){clearTimeout(timeout);this.pending.delete(id);reject(error);}
    });
  }
  async eval(expression){
    const data=await this.call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(data.exceptionDetails)throw Error(data.exceptionDetails.exception?.description || data.exceptionDetails.text);
    return data.result.value;
  }
  close(){this.ws.close();}
}

async function reservedPort(){
  const probe=net.createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  return port;
}

async function test(){
  const testDir=await fs.mkdtemp(path.join(os.tmpdir(),'schai-local-portrait-'));
  const port=await reservedPort();
  const browser=spawn(executable,[
    '--user-data-dir='+testDir,'--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1','--use-angle=swiftshader','--mute-audio','--disable-background-networking',
    // Keep the hidden CI window's synthetic media clock running.
    '--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows',
    '--use-fake-device-for-media-stream','--proxy-server=http://127.0.0.1:1',
    ...(process.argv[3]?[path.resolve(process.argv[3])]:[]),
  ],{env:{...process.env,SCHAI_E2E:'1'},stdio:['ignore','ignore','pipe'],windowsHide:true});
  let browserOutput='';
  browser.stderr.on('data',chunk=>{browserOutput=(browserOutput+String(chunk)).slice(-1900);});
  const browserClosed=new Promise(resolve=>browser.once('close',resolve));
  const tabs=[];
  const connect=async(predicate,label)=>{
    const target=await until(async()=>{
      if(browser.exitCode!==null)throw Error('Browser exited: '+browserOutput);
      const response=await fetch('http://127.0.0.1:'+port+'/json/list');
      const pages=await response.json();
      return pages.find(predicate);
    },label,25000);
    const ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
    const session=new CDP(ws);
    tabs.push(session);
    return session;
  };
  let page;
  try {
    const shell=await connect(t=>t.url.endsWith('/renderer/index.html'),'browser');
    await until(()=>shell.eval('document.querySelector("#firstVisit")?.open'),'first visit');
    await shell.eval('document.querySelector("#firstVisit [data-next]").click();document.querySelector("#firstVisit [data-next]").click();document.querySelector("#firstVisit [data-guest]").click()');
    const agent=await connect(t=>t.url.endsWith('/renderer/system-agent.html'),'Schai GPT');
    await until(()=>agent.eval('document.readyState==="complete" && typeof window.schaiSystem?.openDirector==="function"'),'entry');
    assert.match(await agent.eval('document.querySelector("[data-director-open]").textContent'),/Blender/);
    await agent.eval('document.querySelector("[data-director-open]").click()');
    page=await connect(t=>t.url==='schai-portrait://studio/index.html','Blender photo');
    const run=expression=>page.eval(expression);
    const click=id=>run('document.getElementById('+JSON.stringify(id)+').click()');
    const ready=()=>until(()=>run('document.querySelector("#wait")?.hidden && !document.querySelector("#export").disabled'),'face mesh',105000);
    await ready();
    await page.call('DOM.enable');
    const doc=await page.call('DOM.getDocument');
    const input=await page.call('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#image'});
    await page.call('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[path.resolve(__dirname,'../renderer/portrait/example.png')]});
    await until(()=>run('document.querySelector("#name").textContent==="Ваш портрет"'),'photo input');
    await ready();
    const blocked=await run('fetch("https://example.invalid/portrait").then(()=>false,()=>true)');
    assert.equal(blocked,true);
    async function capture(name){
      const clip=await run('({x:0,y:0,width:innerWidth,height:innerHeight,scale:1/devicePixelRatio})');
      const image=await page.call('Page.captureScreenshot',{clip});
      await fs.writeFile(path.join(process.env.PORTRAIT_OUTPUT,name+'.png'),Buffer.from(image.data,'base64'));
    }
    if(process.env.PORTRAIT_OUTPUT)await capture('studio');
    await page.call('Emulation.setDeviceMetricsOverride',{width:822,height:580,deviceScaleFactor:1,mobile:false});
    if(process.env.PORTRAIT_OUTPUT)await capture('small');
    assert.equal(await run('document.body.scrollWidth<=innerWidth && document.querySelector("#export").getBoundingClientRect().right<=innerWidth'),true);
    await page.call('Emulation.clearDeviceMetricsOverride');
    await click('reset');
    await run('const choose=(id,value)=>{const e=document.getElementById(id);e.value=value;e.dispatchEvent(new Event(id==="duration"?"change":"input"));};choose("duration","2");choose("time","1");choose("smile",".65");choose("yaw","8");');
    assert.equal(await run('document.querySelectorAll("#keys button").length'),2);
    assert.equal(await run('Math.abs(document.querySelector("#keys button:last-child").getBoundingClientRect().x-document.querySelector("#cursor i").getBoundingClientRect().x)<10'),true);
    await click('undo');
    await click('redo');
    await click('remove');
    assert.equal(await run('document.querySelectorAll("#keys button").length'),1);
    await click('help');
    assert.equal(await run('document.querySelector("#guide").open'),true);
    await click('dismiss');
    await run('choose("duration","120");choose("time","12");document.querySelectorAll("[data-view]")[1].click()');
    assert.deepEqual(await run('[+document.querySelector("#yaw").value,+document.querySelector("#time").max]'),[90,120]);
    if(process.env.PORTRAIT_OUTPUT)await capture('profile');
    await run('document.querySelectorAll("[data-view]")[2].click()');
    assert.equal(await run('+document.querySelector("#yaw").value'),180);
    await click('flat');
    assert.equal(await run('+document.querySelector("#yaw").max'),18);
    await click('volume');
    assert.equal(await run('+document.querySelector("#yaw").value'),180);
    await click('spin');
    await until(()=>run('document.getElementById("play").ariaLabel==="Пауза"'),'turntable');
    await click('play');
    for(const [t,yaw] of [[0,-180],[60,0],[120,180]]){
      await run('choose("time",'+t+')');
      assert.equal(await run('+document.querySelector("#yaw").value'),yaw);
    }
    await run('choose("time",60)');
    const point=await run('(()=>{const r=document.getElementById("face").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
    await page.call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
    await page.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x+84,y:point.y,buttons:1,button:'left'});
    await page.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+84,y:point.y,button:'left',buttons:0,clickCount:1});
    assert.ok(await run('+document.getElementById("yaw").value')>18);
    await click('reset');
    console.log('PASS 120s timeline, 360 degree rotation, photo toggle and drag');
    console.log('PASS offline photo import, local detection and keyframes',process.platform);
    await run('document.querySelector("[data-panel=capture]").click()');
    await click('camera');
    await until(()=>run('!!document.querySelector("#webcam").srcObject && !document.querySelector("#record").hidden'),'synthetic camera');
    await run('const activeTrack=document.getElementById("webcam").srcObject.getTracks()[0];const suspend=()=>{Object.defineProperty(document,"hidden",{configurable:true,value:true});document.dispatchEvent(new Event("visibilitychange"));delete document.hidden;};suspend()');
    assert.equal(await run('document.querySelector("#webcam").srcObject===null && activeTrack.readyState==="ended"'),true);
    await run('const device=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);let late;const lateStream=document.createElement("canvas").captureStream();navigator.mediaDevices.getUserMedia=()=>new Promise(r=>{late=r});');
    await click('camera');
    await run('suspend();late(lateStream);navigator.mediaDevices.getUserMedia=device');
    await until(()=>run('lateStream.getTracks()[0].readyState==="ended" && !document.getElementById("camera").disabled && document.getElementById("wait").hidden'),'camera was hidden during permission prompt');
    console.log('PASS stopped active and pending camera on suspend');
    await run('choose("duration","8")');
    // A virtual camera with the synthetic face tests the full landmark-to-track path.
    await run('const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); const input=document.createElement("canvas");input.width=input.height=640;const image=new Image();image.src="./example.png";const sourceTimer=setInterval(()=>{if(image.naturalWidth)input.getContext("2d").drawImage(image,0,0,640,640)},60);const fixture=input.captureStream(15); navigator.mediaDevices.getUserMedia=async()=>fixture;');
    await click('camera');
    await until(()=>run('document.querySelector("#tracking").textContent.includes("Лицо в кадре")'),'live tracking');
    // The virtual camera can be slow on a software-only Windows runner.
    // Record for 8 s and verify the saved poses, not the refresh rate.
    await run('const cameraStarted=performance.now()');
    await click('record');
    await until(()=>run('document.querySelector("#webcam").srcObject===null'),'capture');
    const captured=await run('({count:document.querySelectorAll("#keys button").length,elapsed:Math.round(performance.now()-cameraStarted),status:document.querySelector("#status").textContent})');
    console.log('Virtual capture',captured);
    assert.match(captured.status,/Мимика записана/);
    assert.ok(captured.count>2);
    assert.ok(captured.elapsed>=7900);
    await run('clearInterval(sourceTimer);navigator.mediaDevices.getUserMedia=original;choose("duration","2");document.querySelector("[data-panel=sound]").click()');
    await click('mic');
    await until(()=>run('document.querySelector("#mic").textContent.includes("Остановить")'),'mic');
    await delay(550);await click('mic');await until(()=>run('!document.getElementById("audioInfo").hidden'),'audio');
    await ready();
    console.log('PASS virtual webcam, facial motion recording, virtual microphone');
    await run('document.querySelector("[data-panel=motion]").click();choose("instruction","Улыбнись, моргни и скажи «Hello»")');
    await click('apply');
    await run('suspend()');
    await ready();
    assert.equal(await run('document.getElementById("play").ariaLabel'),'Воспроизвести');
    console.log('PASS no autoplay after suspend during speech');
    await click('apply');
    await until(()=>run('document.getElementById("play").ariaLabel==="Пауза"'),'local speech and motion',26000);
    await click('play');
    await ready();
    assert.equal(await run('document.getElementById("speech").value'),'Hello');
    if(process.env.PORTRAIT_OUTPUT)await capture('motion');
    await run('document.querySelector("[data-panel=sound]").click();choose("time",0)');
    assert.match(await run('document.querySelector("#syncType").textContent'),/синтезатора/);
    assert.equal(await run('document.querySelector("#nextSound").disabled'),false);
    await click('nextSound');
    await run('const lip=document.querySelector("#viseme");lip.value="MBP";lip.dispatchEvent(new Event("change"));');
    await click('next');
    assert.equal(await run('lip.value'),'');
    await click('prev');
    assert.equal(await run('lip.value'),'MBP');
    await click('resetSync');
    assert.equal(await run('lip.value'),'');
    console.log('PASS timed voice and manual 24 fps lip corrections');
    await run(`
      choose('time',0);
      const viewButtons=document.getElementById('views');
      const face=document.getElementById('face');
      const encode=face.toDataURL.bind(face);
      const untouched=encode('image/jpeg',.95);
      lip.value="A";
      lip.dispatchEvent(new Event("change"));
      const corrected=encode('image/jpeg',.95);
      const beforeExport=document.querySelector('#keys').innerHTML;
      let probe=null;
      face.toDataURL=(...args)=>{
        const frame=encode(...args);
        if(!probe) {
          viewButtons.querySelector('[data-view="90"]').click();
          document.getElementById('spin').click();
          probe=[viewButtons.inert,untouched!==corrected,frame===corrected,
            document.querySelector('#keys').innerHTML===beforeExport,
            +document.getElementById('yaw').value===0];
        }
        return frame;
      };
    `);
    const start=Date.now();
    await click('export');
    await until(()=>run('document.getElementById("result").open && document.getElementById("movie").readyState>=1'),'Blender MP4',90000);
    assert.deepEqual(await run('delete face.toDataURL;probe'),[true,true,true,true,true]);
    console.log('PASS preserved lip correction and locked 3D controls during export');
    console.log('MP4 export ms',Date.now()-start);
    const info=await run('(()=>{let v=document.querySelector("#movie");return [v.videoWidth,v.videoHeight,v.duration,v.src.startsWith("blob:")]})()');
    assert.equal(info[0],640);assert.equal(info[1],640);assert(info[2]>=1.98 && info[2]<10.2 && info[3]);
    if(process.env.PORTRAIT_OUTPUT) {
      const data=await run('fetch(document.querySelector("#movie").src).then(r=>r.blob()).then(b=>new Promise(resolve=>{const f=new FileReader();f.onload=()=>resolve(f.result.split(",")[1]);f.readAsDataURL(b)}))');
      await fs.writeFile(path.join(process.env.PORTRAIT_OUTPUT,'portrait.mp4'),Buffer.from(data,'base64'));
    }
    await click('back');
    if(process.argv[3] && process.env.PORTRAIT_SCENE_TEST){
      assert.equal(await run('document.getElementById("scene").click();viewButtons.inert'),true);
      await until(()=>run('document.getElementById("status").textContent.includes("Проект сохранён")'),'scene',90000);
      await delay(4500);
      await click('full');
      await until(()=>run('document.getElementById("status").textContent.includes("Открывается полный")'),'full GUI');
      await delay(4500);
    }
    await click('mute');
    await run('document.querySelector("[data-panel=motion]").click()');
    assert.deepEqual(await run('const mouthRange=document.getElementById("mouth");[mouthRange.disabled,mouthRange.title]'),[false,'']);
    await run('choose("mouth",.64)');
    assert.equal(await run('document.getElementById("mouthValue").textContent'),'64%');
    console.log('PASS editable mouth immediately after mute');
    await click('clear');
    assert.equal(await run('document.querySelector("#export").disabled'),true);
    console.log('PASS local speech, Blender MP4 preview, clear, offline',info);
  }catch(e){
    console.error(browserOutput);if(page)console.log(await page.eval('document.querySelector("#tracking")?.textContent+document.querySelector("#webcam")?.readyState'));
    if(page)console.error(await page.eval('document.querySelector("#status")?.textContent+" / "+document.querySelector("#progress")?.textContent').catch(()=>null));
    throw e;
  }finally{
    tabs.forEach(c=>c.close());browser.kill();await Promise.race([browserClosed,delay(2600)]);
    if(browser.exitCode===null && browser.signalCode===null)browser.kill('SIGKILL');
    await fs.rm(testDir,{force:true,recursive:true,maxRetries:5});
  }
}
test().catch(e=>{console.error(e);process.exitCode=1;});
