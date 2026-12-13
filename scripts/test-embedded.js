'use strict';
const path=require('node:path');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {runtimeCommand}=require('../electron/agent/local-runtimes');
const userDataPath=process.argv[2]?path.resolve(process.argv[2]):fs.mkdtempSync(path.join(require('os').tmpdir(),'schai-embedded-'));
const cwd=fs.mkdtempSync(path.join(require('os').tmpdir(),'schai-task-'));
async function check(id) {
  const ctx={toolProfile:'system',conversationId:'local',project:{path:cwd},userDataPath,onEvent(){},
    modelRequest:async messages=>messages.some(m=>m.content.includes('PING'))?'SCHAI-PONG':'Test'};
  const run=text=>runtimeCommand({...ctx,text:'/'+id+' '+text,signal:AbortSignal.timeout(300000)},async()=>true);
  console.log(id,(await run('version')).split('\n')[1]);
  const answer=await run('run SCHAI-PING');
  assert.match(answer,/SCHAI-PONG/);
  const session=answer.split(' · ').at(-1).trim();
  assert.match(await run('resume '+session+' PING-2'),/SCHAI-PONG/);
  console.log(id,'task and resume passed');
}
Promise.allSettled(['hermes','dsh'].map(check)).then(rows=>{
  for (const row of rows) if(row.reason){console.error(row.reason);process.exitCode=1;}
});
