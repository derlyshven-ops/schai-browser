'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {create,plan}=require('../electron/agent/automation');
const {incoming,gateway,credentials}=require('../electron/agent/messengers');
const {openAgentPlugins}=require('../electron/agent/agent-plugins');
function dir(t){
  const d=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'schai-auto-'));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  return d;
}
test('intervals, local time, encryption, reload, non-overlap and provider changes',async t=>{
  const pathName=dir(t);
  let model='A',calls=0;
  const cfg={model:()=>model,ask:async()=>{calls++;return 'report';}};
  const {dispatch}=create(pathName,cfg);
  const now=new Date(2026,11,20,13,10);
  assert.equal(plan({prompt:'p',daily:'12:00'},+now).next,+new Date(2026,11,21,12));
  assert.throws(()=>plan({prompt:'test',minutes:1}));
  assert.throws(()=>plan({prompt:'test',daily:'24:40'}));
  const {jobs:[job]}=await dispatch({action:'create',minutes:10,prompt:'PRIVATE_MARKER'});
  const run=()=>dispatch({action:'run',id:job.id});
  await Promise.all([run(),run()]);
  assert.equal(calls,1);
  assert(!fs.readFileSync(path.join(pathName,'automation.bin')).includes('PRIVATE_MARKER'));
  assert.equal((await create(pathName,cfg).dispatch({action:'state'})).jobs[0].answer,'report');
  model='B';
  assert.equal((await run()).jobs[0].enabled,false);
  assert.equal(calls,1);
  assert.equal((await dispatch({action:'delete',id:job.id})).jobs.length,0);
});
test('learning is optional, scoped to projects, stores no task or tool contents',async t=>{
  const a=create(dir(t));
  const steps=[{ok:true,tool:'git_status',args:'hidden'},{ok:true,tool:'git_diff'}];
  const learn=()=>a.learn('one','git private',steps);
  learn();assert(!a.hint('one','git'));
  await a.dispatch({action:'learn',enabled:true});
  learn();learn();
  const {skills:[s]}=await a.dispatch({action:'state'});
  assert.equal(s.count,2);
  assert(!/hidden|private/.test(JSON.stringify(s)));
  assert(a.hint('one','git').includes('git_diff'));
  assert(!a.hint('two','git'));
  assert(!a.hint('one','процесс'));
  await a.dispatch({action:'forget',id:s.id});
  assert(!a.hint('one','git'));
});
test('personal chat allowlist and sender checks',()=>{
  const tg={chat:{type:'private',id:11},from:{id:11},text:'hello'};
  assert.equal(incoming('telegram',tg,'11'),'hello');
  assert(!incoming('telegram',tg,'13'));
  assert(!incoming('telegram',{...tg,from:{id:5}},'11'));
  assert(!incoming('telegram',{...tg,chat:{type:'group',id:11}},'11'));
  assert(!incoming('max',{sender:{user_id:11},recipient:{chat_type:'chat'},body:{text:'bad'}},'11'));
});
test('MAX real loopback webhook with mocked upstream rejects incorrect secret and duplicates',async t=>{
  const calls=[];
  const bot=gateway({save:()=>{},ask:async()=> 'answer',fetcher:async(url,o)=>{
    calls.push({url,body:JSON.parse(o.body)});return Response.json({success:true});
  }});
  t.after(()=>bot.stop('max'));
  const link=credentials({kind:'max',user:'11',token:'local-test-only-123',url:'https://example.org/schai/max'});
  await bot.start('max',link,true);
  const send=secret=>fetch('http://127.0.0.1:18473/schai/max',{method:'POST',headers:{'x-max-bot-api-secret':secret},
    body:JSON.stringify({update_type:'message_created',timestamp:Date.now(),message:{sender:{user_id:11},recipient:{chat_type:'dialog'},body:{mid:'123',text:'hello'}}})});
  assert.equal((await send('wrong')).status,403);
  for(let i=0;i<2;i++)assert.equal((await send(link.secret)).status,200);
  assert.equal(calls.length,2);
  assert.equal(calls[1].body.text,'answer');
});
test('Telegram mock skips backlog, responds to private message, advances cursor',async t=>{
  const sent=[];
  let count=0;
  const link=credentials({kind:'telegram',user:'11',token:'local-test-only-123'});
  const bot=gateway({save(){},ask:async()=> 'answer',fetcher:async(url,options)=>{
    if(url.endsWith('/getUpdates')){
      if(count++)return new Promise((_,reject)=>options.signal.addEventListener('abort',reject,{once:true}));
      return Response.json({ok:true,result:[0,1].map(i=>({update_id:i+1,message:{date:i?Math.ceil(Date.now()/1000):0,
        chat:{type:'private',id:11},from:{id:11},text:'hi'}}))});
    }
    if(url.endsWith('/sendMessage'))sent.push(JSON.parse(options.body));
    return Response.json({ok:true});
  }});
  t.after(()=>bot.stop('telegram'));
  await bot.start('telegram',link);
  await new Promise(r=>setImmediate(r));
  assert.equal(link.offset,3);
  assert.deepEqual(sent,[{chat_id:'11',text:'answer'}]);
});
test('one Schai tool dispatches plans and code separately and requests approval for schedules',async t=>{
  const ctx={userDataPath:dir(t),conversationId:'local',project:{path:'project'}};
  const plugin=await openAgentPlugins(ctx,{}, {analyze:async mode=>mode,confirmMcp:async()=>false});
  t.after(()=>plugin.close());
  const ask=kind=>plugin.tools.get('deep_analysis').execute({kind,question:'inspect'});
  assert.equal((await ask('plan')).result,'hermes');
  assert.equal((await ask('code')).result,'dsh');
  await assert.rejects(ask('code'));
  await assert.rejects(plugin.tools.get('schedule_task').execute({prompt:'test',minutes:30}),/отменено/);
});
test('published Harness todo plugin projects sessions and rejects duplicate tasks',async()=>{
  const {executeExtraTool}=require('../electron/agent/tools-extra');
  let event;
  const result=await executeExtraTool('todo_write',{todos:[{title:'a',done:true},'b']},{onEvent:e=>{event=e;}});
  assert.equal(event.type,'todo');
  assert.equal(result.completed,1);
  assert.deepEqual(event.todos,result.todos);
  await assert.rejects(executeExtraTool('todo_write',{todos:['a','a']}),/duplicate/);
});

test('Telegram pairing verifies a private sender, token and single-use code',async t=>{
  let messages=[],url='';
  const token='mock-only-1234567890';
  const {dispatch}=create(dir(t),{fetcher:async endpoint=>{
    const method=endpoint.split('/').at(-1);
    const result=method==='getMe'?{username:'SchaiTestBot'}:method==='getWebhookInfo'?{url}:messages;
    return {ok:true,json:async()=>({ok:true,result})};
  }});
  const check=()=>dispatch({action:'telegramCheck',token});
  const {command,username}=await dispatch({action:'telegramCode',token});
  assert.equal(username,'SchaiTestBot');
  await assert.rejects(dispatch({action:'telegramCheck',token:token+'0'}));
  const message={from:{id:123},chat:{id:123,type:'private'},text:command};
  messages=[{message:{...message,chat:{id:123,type:'group'}}},{message:{...message,text:'wrong'}}];
  await assert.rejects(check());
  messages.push({message});
  assert.deepEqual(await check(),{user:'123'});
  await assert.rejects(check());
  assert.deepEqual((await dispatch({action:'state'})).links,[]);
  url='https://example.com/hook';
  await assert.rejects(dispatch({action:'telegramCode',token}),/вебхук/);
});

test('Schai public catalog, legacy built-in model fallback and custom provider isolation',t=>{
  const {modelsByModality,isPremiumModel}=require('../electron/agent/models');
  const {loadConfig}=require('../electron/agent/config');
  const d=dir(t), file=path.join(d,'schai-config.json');
  const ids=modelsByModality().chat.filter(m=>!m.cursorOnly&&!m.delegatOnly).map(m=>m.id);
  assert.deepEqual(ids,['schai-gpt','gpt-astra','gpt-6.2-sol','gpt-6-sol','grok-4.7','gemini-4-argon','gemini-3.8-flash']);
  assert(ids.slice(1).every(isPremiumModel));
  fs.writeFileSync(file,JSON.stringify({model:'gpt-5.5'}));
  assert.equal(loadConfig(d).model,'schai-gpt');
  fs.writeFileSync(file,JSON.stringify({model:'external-provider'}));
  assert.equal(loadConfig(d).model,'external-provider');
});

test('Schai profile recovery retries once and respects other navigation',()=>{
  const {watchProfile}=require('../electron/browser/profile-recovery');
  const wc=new (require('node:events').EventEmitter)();
  const pending=[],loads=[];
  let url;
  Object.assign(wc,{getURL:()=>url,isDestroyed:()=>false,isLoadingMainFrame:()=>false,loadURL:async target=>loads.push(target)});
  watchProfile(wc,fn=>pending.push(fn));
  const navigate=(next,status=200)=>{
    url=next;
    wc.emit('did-start-navigation',{},url,false,true);
    wc.emit('did-navigate',{},url,status);
  };
  const profile='https://schai.ru/profile', rescue='https://schai.ru/rescue.html';
  navigate(rescue);
  navigate('https://other.example/profile',502);
  navigate(profile+'?_fresh=123');
  navigate(rescue);
  assert.equal(pending.length,1);
  pending.shift()();
  navigate(profile,502);
  navigate(rescue);
  assert.equal(pending.length,0);
  navigate('https://other.example');
  navigate(profile,503);
  navigate('https://other.example');
  pending.shift()();
  assert.deepEqual(loads,[profile]);
});

test('Phone session isolates the local chat, reads chosen copies and writes only fresh TXT files',async t=>{
  const {phoneSession}=require('../electron/agent/phone-session');
  const chats=require('../electron/agent/conversations');
  const d=dir(t), old=chats.createConversation(d,'local');
  chats.appendMessage(d,old.id,{role:'user',content:'private history'});
  let changed,model='schai-gpt';
  const phone=phoneSession({dir:d,documents:d,kind:'telegram',user:'99',model:()=>model,
    page:{text:'test page',title:'page'},file:{text:'test file',title:'fixture.txt'},
    changed:id=>changed=id,ask:async messages=>{
      assert(!JSON.stringify(messages).includes('private history'));
      return 'answer '+messages.at(-1).content;
    }});
  const call=text=>phone.run(text,new AbortController().signal);
  assert.match(await call('/page summarize'),/test page/);
  assert.match(await call('/file summarize'),/test file/);
  assert.match(await call('/status'),/ГБ/);
  assert.match(await call('/save ../../something'),/\.txt/);
  assert.match(await call('/save'),/\.txt/);
  const files=fs.readdirSync(d).filter(f=>f.endsWith('.txt'));
  assert.equal(files.length,2);
  assert(files.every(f=>/^Schai-Telegram-[a-f0-9-]+\.txt$/.test(f)));
  assert.match(fs.readFileSync(path.join(d,files[0]),'utf8'),/test file/);
  assert.equal(chats.listConversations(d).activeId,old.id);
  assert.equal(chats.getConversation(d,changed).messages.length,10);
  assert.match(await call('/new'),/новый чат/);
  assert.match(await call('/save'),/Сначала/);
  model='other';
  assert.match(await call('hello'),/изменилась/);
  phone.close();
  await assert.rejects(call('/status'),/aborted/);
});

for (const kind of ['telegram','max']) test(kind+' desktop mode needs an explicit local grant and rejects stale messages', async t=>{
  const d=dir(t), sent=[];
  let pending;
  const service=create(d,{model:()=>1, ask:async messages=>'reply '+messages.at(-1).content,
    fetcher:async (url,opts)=>{
      if(url.endsWith('/getUpdates'))return new Promise((resolve,reject)=>{
        pending=rows=>resolve(Response.json({ok:true,result:rows}));
        opts.signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true});
      });
      if(url.endsWith('/sendMessage')||url.includes('/messages?'))sent.push(JSON.parse(opts.body).text);
      return Response.json({ok:true,success:true});
    }});
  t.after(()=>service.stop());
  const state=await service.dispatch({action:'connect',kind,user:'99',token:'mock-only-token-1234',url:'https://example.org/schai/max'});
  assert(!state.links[0].phone);
  await assert.rejects(service.dispatch({action:'phoneOn',kind}));
  assert.throws(()=>service.enablePhone(kind,'11',{documents:d}));
  const info=service.enablePhone(kind,'99',{documents:d});
  assert.equal(info.links[0].phone.user,'99');
  const link=JSON.parse(require('../electron/secret-store').decryptString(d,fs.readFileSync(path.join(d,'automation.bin')))).links[kind];
  assert(!link.phone);
  let seq=0;
  async function send(text,id=99,ts=Date.now()+2000){
    seq++;
    if(kind==='telegram')pending([{update_id:seq,message:{date:Math.floor(ts/1000),from:{id},chat:{type:'private',id},text}}]);
    else await fetch('http://127.0.0.1:18473/schai/max',{method:'POST',headers:{'x-max-bot-api-secret':link.secret},
      body:JSON.stringify({update_type:'message_created',timestamp:ts,message:{sender:{user_id:id},recipient:{chat_type:'dialog'},body:{mid:String(seq),text}}})});
    await new Promise(r=>setImmediate(r));
  }
  await send('/status',33);
  await send('/status',99,1000);
  assert.equal(sent.length,0);
  await send('/status');
  await send('create draft');
  await send('/save');
  assert.match(sent[0],/ГБ/);
  assert.equal(sent[1],'reply create draft');
  assert.match(sent[2],/\.txt/);
  await service.dispatch({action:'phoneOff',kind});
  await send('/status');
  assert.equal(sent[3],'reply /status');
});
