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
