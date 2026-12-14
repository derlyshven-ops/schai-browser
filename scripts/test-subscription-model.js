'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const clients=require('../electron/agent/subscription-cli');
const s=require('../electron/agent/subscription-model');
const messages=[{role:'system',content:'Schai instructions'}, {role:'user',content:'маяк'}, {role:'assistant',content:'Принято'}, {role:'user',content:'Нажми кнопку'}];
const tool='<tool_call>{"name":"browser_click","arguments":{"ref":"e1"}}</tool_call>';
for (const id of ['codex','claude']) {
  const codex=id==='codex';
  const model=codex?'gpt-test':'sonnet';
  const key='subscription:'+id+':'+model;
  test(id+' uses stdin, existing history and Schai tools with no separate chat', async t=>{
    t.mock.method(clients,'resolve',()=>id);
    const calls=[];
    const answer=await s.chat('.',key,{messages},async(file,args,opts)=>{
      calls.push(args);
      if(calls.length===1) return codex?{ok:true,out:'',stderr:'Logged in using ChatGPT'}:
        {ok:true,out:JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty'})};
      assert.equal(args[args.indexOf('--model')+1],model);
      assert.doesNotMatch(args.join(' '),/маяк/);
      assert.deepEqual(JSON.parse(opts.input.split('\n').at(-1)),messages);
      assert(args.includes(codex?'--ephemeral':'--no-session-persistence'));
      if (codex) assert(args.includes('shell_tool') && args.includes('read-only') && args.includes('--ignore-user-config'));
      else assert.equal(args[args.indexOf('--tools')+1],'');
      const value=codex?{type:'item.completed',item:{type:'agent_message',text:tool}}:{subtype:'success',result:tool};
      return {ok:true,out:JSON.stringify(value)};
    });
    assert.equal(answer.content,tool);
    assert.equal(calls.length,2);
  });
  test(id+' rejects API billing and does not submit the prompt', async t=>{
    t.mock.method(clients,'resolve',()=>id);
    let calls=0;
    await assert.rejects(s.chat('.',key,{messages},async(_file,_args,opts)=>{
      calls++;
      assert(!opts.input);
      return {ok:true,out:codex?'Logged in using API key':JSON.stringify({loggedIn:true,authMethod:'api_key',apiProvider:'firstParty'})};
    }),e=>e.noRetry && e.message.includes('не отправлен'));
    assert.equal(calls,1);
  });
  test(id+' never prints raw logs or returns failed output as a valid reply',()=>{
    assert.throws(()=>s.decode(id,{ok:false,out:'sensitive',stderr:'429'}),e=>!e.message.includes('sensitive')&&e.message.includes('лимит'));
  });
}
test('untrusted provider and model names never become flags',()=>{
  for (const key of ['subscription:codex:--help','subscription:claude:../../anything','subscription:exec','subscription:constructor','subscription:codex:a:b']) assert.throws(()=>s.parse(key));
});
test('Codex completes before process teardown, only on a final successful JSONL turn',()=>{
  const {readCompletedTurn}=require('../electron/agent/turn-stream');
  const {PassThrough}=require('node:stream');
  const start={type:'turn.started'};
  const item={type:'item.completed',item:{type:'agent_message',text:'Ответ ✓'}};
  const end={type:'turn.completed'};
  const comment={...item,item:{...item.item,phase:'commentary'}};
  for(const events of [[start,item],[start,item,{type:'turn.failed'},end],[start,comment,end],[start,end],[item,end],[start,item,null,end],[start,item,end]]){
    let hits=0;
    const stdout=new PassThrough();
    readCompletedTurn(stdout,out=>{
      hits++;
      assert.equal(s.decode('codex',{ok:true,out}).content,'Ответ ✓');
    });
    for(const event of events){
      for(const byte of Buffer.from(JSON.stringify(event)))stdout.write(Buffer.from([byte]));
      assert.equal(hits,0);
      stdout.write('\r\n');
    }
    const expected=events.length===3&&events[0]===start&&events[1]===item&&events[2]===end?1:0;
    assert.equal(hits,expected);
    stdout.end(expected ? JSON.stringify(end)+'\n' : '');
    assert.equal(hits,expected);
  }
});

const {session,openTransport}=require('../electron/agent/codex-turn');
const {toolDefs}=require('../electron/agent/tools');
const {runAgentLoop}=require('../electron/agent/agent-loop');
const {resultIssue}=require('../electron/agent/command-outcome');

async function rpc(endpoint,id,method,params,headers={}) {
  return fetch(endpoint.url,{method:'POST',headers:{'Content-Type':'application/json',
    Authorization:'Bearer '+endpoint.token,...headers},body:JSON.stringify({jsonrpc:'2.0',method,id,params})});
}

test('native catalog is scoped, authenticated and rejects duplicate or internal requests',async t=>{
  let calls=0;
  const defs=toolDefs();
  const ep=await openTransport(defs,async()=>{calls++;return {content:[]};});
  t.after(()=>ep.close());
  const body={name:'read_file',arguments:{path:'test.txt'}};
  assert.equal((await rpc(ep,1,'tools/call',body,{Authorization:'Bearer invalid'})).status,403);
  assert.equal((await rpc(ep,1,'tools/call',body,{Origin:'https://example.org'})).status,403);
  const list=await (await rpc(ep,2,'tools/list',{})).json();
  assert.deepEqual(list.result.tools.map(d=>d.name),defs.map(d=>d.name));
  for(const d of list.result.tools) assert.equal(d.inputSchema.type,'object');
  for(const request of [{name:'not_registered'},{...body,arguments:{__sandbox:true}}])
    assert((await (await rpc(ep,3,'tools/call',request)).json()).error);
  assert((await (await rpc(ep,4,'tools/call',body)).json()).result);
  assert((await (await rpc(ep,4,'tools/call',body)).json()).error);
  assert.equal(calls,1);
});

test('native task spans failed SSH, read, screenshot and verification in a single Schai loop',async t=>{
  let starts=0;
  const defs=toolDefs().filter(d=>['ssh_exec','read_file','browser_screenshot'].includes(d.name));
  const order=[];
  const turn=session(defs,async({endpoint})=>{
    starts++;
    const request=async(id,name,args)=> (await (await rpc(endpoint,id,'tools/call',{name,arguments:args})).json()).result;
    const a=await request(1,'ssh_exec',{hostId:'qa',command:'false'});
    assert.equal(a.isError,true);
    assert.match(a.content[0].text,/partial/);
    const b=await request(2,'read_file',{path:'probe.txt'});
    assert.equal(b.isError,false);
    assert.match(b.content[0].text,/probe result/);
    const c=await request(3,'browser_screenshot',{});
    assert.deepEqual(c.content[1],{type:'image',mimeType:'image/jpeg',data:'dGVzdA=='});
    return {content:'Verified'};
  });
  t.after(()=>turn.close());
  const events=[];
  await runAgentLoop({toolProfile:'system',text:'Check',onEvent:e=>events.push(e)},
    {modelInfo:{id:'subscription:codex'},config:{},systemPrompt:'test',sessionTools:true,nativeTools:defs,maxRounds:6},{
      askModel:turn.ask,toolDefs:()=>defs,async runToolStep({step}){
        order.push(step.tool);
        const responses={ssh_exec:{code:28,stdout:'partial'},read_file:{content:'probe result'},browser_screenshot:{base64:'dGVzdA=='}};
        return {result:responses[step.tool]};
      }
    });
  assert.equal(starts,1);
  assert.deepEqual(order,['ssh_exec','read_file','browser_screenshot']);
  assert.equal(events.find(e=>e.type==='assistant').content,'Verified');
});

test('cancel closes the scoped channel and cannot replay a pending tool',async()=>{
  let endpoint;
  const controller=new AbortController();
  const turn=session([],async({endpoint:e,signal})=>{
    endpoint=e;
    setImmediate(()=>controller.abort());
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return {content:'late'};
  });
  await assert.rejects(turn.ask({messages,signal:controller.signal}),e=>e.noRetry);
  assert(turn.done);
  await assert.rejects(rpc(endpoint,4,'tools/list',{}));
  await assert.rejects(turn.ask({messages}),e=>e.noRetry);
});

test('resolved errors from different tool families are never marked successful',()=>{
  for(const value of [{ok:false},{success:false},{isError:true},{error:'failed'}])assert(resultIssue('fixture',value));
  for(const value of [{ok:true},{success:true},{error:null},{text:'error in data'}])assert.equal(resultIssue('fixture',value),'');
});

test('unresolved plan is checked once even with a previously unseen task description',async()=>{
  const replies=['<tool_call>{"name":"todo_write","arguments":{"todos":[{"content":"QA","status":"pending"}]}}</tool_call>',
    'Готово.','Проверить результат невозможно без исходных данных.'];
  const events=[],prompts=[];
  let actions=0;
  await runAgentLoop({toolProfile:'system',text:'XYZ',onEvent:e=>events.push(e)},
    {modelInfo:{id:'fixture'},config:{},systemPrompt:'test',maxRounds:7},{
      async askModel({messages}){prompts.push(messages.at(-1).content);return {content:replies.shift()};},
      toolDefs:()=>toolDefs().filter(t=>t.name==='todo_write'),
      async runToolStep(){actions++;return {result:{total:1,completed:0,ok:true}};}
    });
  assert.equal(prompts.length,3);
  assert.match(prompts[2],/открыты шаги/);
  assert.equal(actions,1);
  assert.match(events.find(e=>e.type==='assistant').content,/невозможно/);
});
