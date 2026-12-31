'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
// Capture the installed sidebar's own request in an isolated profile. Only
// loopback fixture data is saved, so model verification can run outside CI.
const executable=path.resolve(process.argv[2]);
const reportPath=path.resolve(process.argv[3]);
const mode=process.platform;
const reloadDelayMs=2350;
const summaries=[
  {name:'left',route:'/left',title:'Север — карточка QA',code:'NORTH-418',amount:'2740'},
  {name:'right',route:'/right',title:'Юг — карточка QA',code:'SOUTH-726',amount:'5310'},
  {name:'reloaded',route:'/right',title:'Юг — карточка QA',code:'SPRING-943',amount:'6895'},
  {name:'bookmark',route:'/harbor-fixture',title:'Порт — карточка QA',code:'HARBOR-862',amount:'3125'},
];
let revision=0;
let slowReload=false;
let reloadReceived;
const server=http.createServer((req,res)=>{
  const found=req.url==='/right' && revision ? summaries[2] : summaries.find(entry=>entry.route===req.url);
  if(!found){res.writeHead(404).end();return;}
  const header={'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'};
  const form = req.url === '/right' ? `
    <table><tr><td>Тариф</td><td><select>
      <option ${revision ? '' : 'selected'}>Базовый</option>
      <option ${revision ? 'selected' : ''} value="INTERNAL-ID">Премиум 150</option>
    </select></td></tr></table>
    <label><input type="checkbox" ${revision ? 'checked' : ''}>Подбор анкоров 950 ₽</label>
    <label><input type="checkbox" ${revision ? '' : 'checked'}>Ускорение индексации 550 ₽</label>
    <input type="password" value="NO-PASSWORD"><input value="NO-TEXT">
    <label style="opacity:0"><input type="checkbox" checked>NO-HIDDEN-LABEL</label>
    <input type="checkbox" checked aria-label="NO-ARIA-LABEL">` : '';
  const html=`<!doctype html><meta charset="utf-8"><title>${found.title}</title><main><h1>${found.title}</h1><p>Контрольный код: ${found.code}</p><p>Сумма: ${found.amount} рублей.</p>${form}</main>`;
  if(req.url==='/right' && slowReload){
    reloadReceived?.();
    setTimeout(()=>{if(!res.destroyed)res.writeHead(200,header).end(html);},reloadDelayMs);
  }else res.writeHead(200,header).end(html);
});

async function until(fn,label,timeout=15000){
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
      const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout: '+method));},12000);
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
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const testDir=await fs.mkdtemp(path.join(os.tmpdir(),'schai-tab-bookmarks-'+mode+'-'));
  const port=await reservedPort();
  const browser=spawn(executable,[
    '--user-data-dir='+testDir,'--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1','--disable-gpu',
  ],{env:{...process.env,SCHAI_E2E:'1'},stdio:['ignore','ignore','pipe'],windowsHide:true});
  let browserOutput='';
  browser.stderr.on('data',chunk=>{browserOutput=(browserOutput+String(chunk)).slice(-1200);});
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
  let stage='startup';
  const captures=[];
  const bookmarkChecks=[];
  try{
    const shell=await connect(target=>target.url.endsWith('/renderer/index.html'),'Окно Schai');
    stage='first launch';
    await until(()=>shell.eval('typeof window.schai?.setAgentOpen === "function"'),'shell preload');
    await until(()=>shell.eval('document.getElementById("firstVisit")?.open'),'first anonymous launch');
    await until(()=>shell.eval('document.readyState==="complete" && window.schai.getState().then(s=>s.activeUrl==="schai://agent")'),'стартовая вкладка Schai GPT');
    assert.equal(await shell.eval('document.querySelector("#firstVisit [data-next]").click();document.getElementById("firstVisit").dataset.step'),'1');
    assert.equal(await shell.eval('document.querySelectorAll("#firstVisit [data-answer]")[1].click();document.querySelector("#firstVisit [data-reply]").textContent.includes("онлайн")'),true);
    await shell.eval('document.querySelector("#firstVisit [data-next]").click();document.querySelector("#firstVisit [data-guest]").click()');
    await until(()=>shell.eval('!document.getElementById("firstVisit").open'),'guest browsing');
    assert.equal(await shell.eval('window.schai.claimWelcome()'),false);
    console.log('PASS first visit, interactive demo, guest access and no second tour',mode);
    const localChat=await connect(target=>target.url.endsWith('/renderer/system-agent.html'),'Schai GPT');
    await until(()=>localChat.eval('document.readyState==="complete" && typeof window.schaiSystem?.listTabs==="function"'),'local chat ready');
    assert.equal(await localChat.eval(`!('openDirector' in window.schaiSystem) &&
      !document.querySelector('[data-director-open],.director-entry') && !!document.querySelector('#chatList')`),true);
    console.log('PASS local chat without retired editor',mode);
    // The full-screen Schai GPT tab intentionally has no side panel.
    // Open a regular fixture before requesting a panel, even on a slow startup.
    stage='opening first page';
    const {id:left}=await shell.eval(`window.schai.createTab(${JSON.stringify(origin+'/left')}).then(id=>({id}))`);
    await until(()=>shell.eval(`window.schai.getState().then(s=>s.activeTabId===${JSON.stringify(left)} && s.activeUrl===${JSON.stringify(origin+'/left')})`),'первая страница активна');
    stage='opening panel';
    await until(()=>shell.eval('window.schai.setAgentOpen(true).then(()=>true)'),'open panel');
    const panel=await connect(target=>/^https:\/\/(?:www\.)?schai\.ru\/(?:persona-gpt|login|auth)/.test(target.url),'Настоящая боковая панель Schai');
    await until(()=>panel.eval('typeof window.schaiBrowser?.contextForQuestion === "function"'),'preload панели');
    await until(()=>shell.eval('window.schai.getState().then(s=>s.webAgentPanel && !s.agentPanelFailure)'),'панель активна');
    stage='stabilizing panel';
    await until(()=>panel.eval('document.readyState === "complete" && typeof window.schaiBrowser?.contextForQuestion === "function"'),'panel document');
    await delay(750);
    console.log('Panel',mode,await panel.eval('location.origin + location.pathname'));
    let pending=null;
    await panel.call('Fetch.enable',{patterns:[{urlPattern:'https://schai.ru/api/persona-gpt/chat-stream*',requestStage:'Request'}]});
    panel.listeners.set('Fetch.requestPaused',request=>{
      if(!pending || !request.request.url.includes('?schai-tab-fixture=')){
        panel.call('Fetch.continueRequest',{requestId:request.requestId}).catch(()=>{});
        return;
      }
      const transfer=pending;
      panel.call('Fetch.fulfillRequest',{requestId:request.requestId,responseCode:200,
        responseHeaders:[{name:'Content-Type',value:'application/json'}],body:'e30='})
        .then(()=>transfer.resolve(JSON.parse(request.request.postData)),transfer.reject);
    });
    const question='Прочитай текущую открытую вкладку. Назови ровно контрольный код, сумму в рублях и заголовок страницы.';
    async function capture(entry,{nativeRequest=false}={}){
      stage='capturing '+entry.name;
      const payload={messages:[{role:'user',content:question}],webSearch:true};
      const endpoint='/api/persona-gpt/chat-stream?schai-tab-fixture='+entry.name;
      const init={method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)};
      const transfer=new Promise((resolve,reject)=>{pending={resolve,reject};});
      let timer;
      try{
        const [sent]=await Promise.all([
          Promise.race([transfer,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Panel request was not intercepted')),10000);})]),
          panel.eval(nativeRequest?`window.fetch(new Request(new URL(${JSON.stringify(endpoint)},location.href),${JSON.stringify(init)})).then(r=>r.ok)`:
            `window.fetch(${JSON.stringify(endpoint)},${JSON.stringify(init)}).then(r=>r.ok)`),
        ]);
        assert.equal(sent.webSearch,false,`No attached page context for ${entry.name}: ${JSON.stringify(sent)}`);
        const text=sent.messages.at(-1).content;
        assert.match(text,new RegExp(entry.code));
        assert.match(text,new RegExp(entry.amount));
        assert(text.includes(entry.title));
        for(const other of summaries.filter(s=>s.name!==entry.name))assert(!text.includes(other.code),other.code);
        const snapshot=JSON.parse(text.slice(text.lastIndexOf('\n')+1));
        assert.equal(snapshot.url,origin+entry.route);
        assert.doesNotMatch(text,/NO-PASSWORD|NO-TEXT|NO-HIDDEN-LABEL|NO-ARIA-LABEL|INTERNAL-ID/);
        if(entry.route==='/right'){
          const after=entry.name==='reloaded';
          const choice=label=>snapshot.formControls.find(item=>item.label===label);
          assert.deepEqual(choice('Тариф').selected,[after?'Премиум 150':'Базовый']);
          assert.equal(choice('Подбор анкоров 950 ₽').state,after?'отмечено':'не отмечено');
          assert.equal(choice('Ускорение индексации 550 ₽').state,after?'не отмечено':'отмечено');
          console.log('PASS selected tariff and checkbox state',mode,entry.name);
        }else assert.equal(snapshot.formControls,undefined);
        captures.push({name:entry.name,expected:entry,sent});
        console.log('PASS actual panel request',mode,entry.name,entry.code);
      }finally{clearTimeout(timer);pending=null;}
    }
    stage='creating tabs';
    const {id:right}=await shell.eval(`window.schai.createTab(${JSON.stringify(origin+'/right')}).then(id=>({id}))`);
    assert(left && right && left!==right);
    const leftPage=await connect(target=>target.url===origin+'/left','Первая вкладка');
    const rightPage=await connect(target=>target.url===origin+'/right','Вторая вкладка');
    await until(()=>leftPage.eval('document.body?.innerText.includes("NORTH-418")'),'первая карточка загружена');
    await until(()=>rightPage.eval('document.body?.innerText.includes("SOUTH-726")'),'вторая карточка загружена');
    await shell.eval(`window.schai.switchTab(${JSON.stringify(left)})`);
    await until(()=>shell.eval(`window.schai.getState().then(s=>s.activeTabId===${JSON.stringify(left)})`),'переключение на Север');
    await capture(summaries[0]);
    await shell.eval(`window.schai.switchTab(${JSON.stringify(right)})`);
    await until(()=>shell.eval(`window.schai.getState().then(s=>s.activeTabId===${JSON.stringify(right)})`),'переключение на Юг');
    await capture(summaries[1],{nativeRequest:true});

    stage='reloading current tab';
    revision=1;
    slowReload=true;
    const loading=new Promise(resolve=>{reloadReceived=resolve;});
    await shell.eval('window.schai.reload().then(()=>true)');
    let reloadTimer;
    try{await Promise.race([loading,new Promise((_,reject)=>{reloadTimer=setTimeout(()=>reject(Error('Не пришёл запрос перезагрузки')),4000);})]);}
    finally{clearTimeout(reloadTimer);}
    await capture(summaries[2]);
    assert.equal(await shell.eval('window.schai.getState().then(s=>s.activeTabId)'),right);

    stage='checking bookmark search';
    const fixtureBookmarks=[
      {title:'Сапфир — архив',url:origin+'/left'},
      {title:'Сапфир — Порт',url:origin+'/harbor-fixture'},
      {title:'Аметист — логистика',url:origin+'/right'},
    ];
    for(const bookmark of fixtureBookmarks)await shell.eval(`window.schai.bookmarksAdd(${JSON.stringify(bookmark)})`);
    await until(()=>shell.eval('document.getElementById("bookmarksSearchBtn")?.disabled === false'),'кнопка поиска');
    console.log('Fixture bookmark count',mode,await shell.eval(`window.schai.bookmarksList().then(rows=>({all:rows.length,fixture:rows.filter(b=>b.url.startsWith(${JSON.stringify(origin)})).length}))`));
    const open='document.getElementById("bookmarksSearchBtn").click()';
    // With page search open, a modal must receive its own typing and Escape.
    await shell.eval('openFindBar()');
    await until(()=>shell.eval('document.activeElement?.id==="findInput"'),'поиск по странице');
    await shell.eval(open);
    async function waitForBookmarkModal(label){
      await until(async()=>{
        const state=await shell.eval(`({active:document.activeElement?.id,hidden:document.getElementById("bookmarksModal").classList.contains("hidden"),total:document.querySelectorAll(".bm-modal-main").length,fixture:[...document.querySelectorAll(".bm-modal-main")].filter(b=>b.title.startsWith(${JSON.stringify(origin)})).length})`);
        if(state.hidden || state.fixture!==3 || state.active!=='bookmarksModalSearch')throw Error(JSON.stringify(state));
        return state;
      },label,4500);
    }
    await waitForBookmarkModal('закладки и фокус');
    const letter = { key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76 };
    await shell.call('Input.dispatchKeyEvent', { type: 'keyDown', ...letter, text: 'l' });
    await shell.call('Input.dispatchKeyEvent', { type: 'keyUp', ...letter });
    await until(()=>shell.eval('document.getElementById("bookmarksModalSearch").value==="l"'),'ввод в закладки');
    assert.equal(await shell.eval('document.getElementById("findInput").value'),'');
    await shell.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await shell.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until(()=>shell.eval('document.getElementById("bookmarksModal").classList.contains("hidden")'),'Escape закрывает закладки');
    assert.equal(await shell.eval('document.activeElement.id'),'bookmarksSearchBtn');
    assert.equal(await shell.eval('document.getElementById("findBar").classList.contains("hidden")'),false);
    await shell.eval('document.getElementById("findCloseBtn").click()');
    await shell.eval(open);
    await waitForBookmarkModal('закладки после завершения поиска по странице');
    async function filter(query){
      return shell.eval(`(() => {const input=document.getElementById('bookmarksModalSearch');input.value=${JSON.stringify(query)};input.dispatchEvent(new Event('input',{bubbles:true}));return [...document.querySelectorAll('.bm-modal-main strong')].map(e=>e.textContent)})()`);
    }
    for(const [query, expected] of [['  сАПФИР ',['Сапфир — архив','Сапфир — Порт']],['/harbor-fixture',['Сапфир — Порт']],['no-such-bookmark',[]]]){
      const names=await filter(query);
      assert.deepEqual(names.slice().sort(),expected.slice().sort());
      bookmarkChecks.push({query,names});
    }
    assert.equal(await shell.eval('document.querySelector(".bm-modal-empty").textContent'),'Ничего не найдено');
    await shell.eval('document.getElementById("bookmarksModalSearch").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    assert.equal(await shell.eval('document.activeElement?.id'),'bookmarksSearchBtn');
    assert.equal(await shell.eval('window.schai.getState().then(s=>s.activeTabId)'),right);
    await shell.eval(open);
    await waitForBookmarkModal('повторное открытие');
    assert.deepEqual(await filter('/harbor-fixture'),['Сапфир — Порт']);
    const pressKey = async (key, code) => {
      for (const type of ['keyDown', 'keyUp'])
        await shell.call('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
    };
    await filter('Сапфир');
    await pressKey('Enter', 13);
    assert.equal(await shell.eval('document.activeElement.id'), 'bookmarksModalSearch');
    assert.equal(await shell.eval('window.schai.getState().then(s=>s.activeTabId)'), right);
    await pressKey('ArrowDown', 40);
    const firstMatch = await shell.eval('document.activeElement.title');
    assert.ok([origin+'/left', origin+'/harbor-fixture'].includes(firstMatch));
    await pressKey('ArrowDown', 40);
    assert.notEqual(await shell.eval('document.activeElement.title'), firstMatch);
    await pressKey('ArrowUp', 38);
    assert.equal(await shell.eval('document.activeElement.title'), firstMatch);
    await pressKey('ArrowUp', 38);
    assert.equal(await shell.eval('document.activeElement.id'), 'bookmarksModalSearch');
    await filter('/harbor-fixture');
    await pressKey('Enter', 13);
    console.log('PASS bookmark keyboard search, ambiguous matches, arrow navigation and Enter', mode);
    await until(()=>shell.eval(`window.schai.getState().then(s=>s.activeUrl===${JSON.stringify(origin+'/harbor-fixture')})`),'открытие найденной закладки');
    const harbor=await connect(target=>target.url===origin+'/harbor-fixture','страница из закладки');
    await until(()=>harbor.eval('document.body?.innerText.includes("HARBOR-862")'),'данные из закладки');
    await until(()=>shell.eval(`window.schai.getState().then(s=>s.webAgentPanel && s.tabs.some(t=>t.active && !t.loading && t.url===${JSON.stringify(origin+'/harbor-fixture')}))`),'закладка загружена и панель активна');
    await capture(summaries[3]);
    await panel.call('Fetch.disable');
    console.log('PASS bookmark title, URL, empty search, focus return, reopen and opening the result',mode);

    const report={platform:mode,reloadDelayMs,captures,bookmarkChecks};
    await fs.writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
  }catch(error){
    console.error('Stage:',stage,mode);
    throw error;
  }finally{
    for(const tab of tabs)tab.close();
    browser.kill();
    await Promise.race([browserClosed,delay(3000)]);
    if(browser.exitCode===null&&browser.signalCode===null)browser.kill('SIGKILL');
    server.closeAllConnections();
    server.close();
    await fs.rm(testDir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
test().catch(error=>{console.error(error.stack);process.exitCode=1;});
