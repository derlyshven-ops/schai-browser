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
