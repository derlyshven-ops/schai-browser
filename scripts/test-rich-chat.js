'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {partsFor,displayChat}=require('../electron/agent/cloud-format');
const {parseToolCalls}=require('../electron/agent/agent-loop');
const {publicAssistantText}=require('../electron/agent/stream-filter');
const parts=content=>partsFor({role:'assistant',content});
test('mail cards in JSON, old base64, incoming mail and plain drafts',()=>{
  const mail=JSON.stringify({subject:'Связь',text:'Привет!',to:'a@test.org'});
  for(const raw of [mail,Buffer.from(mail).toString('base64')]){
    const p=parts('__SCHAI_MAILCARD__:'+raw)[0];
    assert.equal(p.type,'mail');
    assert.equal(p.subject,'Связь');
  }
  assert.equal(parts('📧 Письмо\nОт: a@test.org\nТема: Привет\n\nОтвет\n\nid: 123')[0].text,'Ответ');
  assert.equal(parts('Кому: foo\nТема: Письмо\n\nТекст')[0].type,'mail');
});
test('examples, names and tool-like strings in cards are inert',()=>{
  const call='{"name":"list_folder","arguments":{}}';
  for(const text of ['{"name":"Schai"}','~~~json\n'+call+'\n~~~','Пример\n~~~powershell\nGet-ChildItem\n~~~\nГотово',
    '~~~html\n<div class="hero">Тест</div>\n~~~','__DATACHART__:{"series":['+call+']}',
    ['```json','{"name":"Шаблон"}','```'].join('\n')]){
    assert.deepEqual(parseToolCalls(text),{calls:[],prose:text});
    assert.equal(publicAssistantText(text),text);
  }
  const mixed='~~~txt\n__SCHAI_PLAN__:a\n~~~';
  assert.equal(parts(mixed)[0].text,mixed);
  const out=parseToolCalls(mixed+'\n<tool_call>'+call+'</tool_call>');
  assert.equal(out.calls.length,1);
  assert.equal(out.prose,mixed);
});
test('preserve synced attachments, hide internal results and degrade invalid cards',()=>{
  const chat=displayChat({messages:[{role:'assistant',content:'__SCHAI_TOOLRESULT__:bad\n__SCHAI_MAILCARD__:bad\nТекст',imageUrl:'https://example.org/f.jpg'}]});
  assert.deepEqual(chat.messages[0].parts.map(p=>p.type),['card','text','media']);
  assert.deepEqual(parts('Найдено [RUTUBE_SEARCH:музыка] ещё').map(p=>p.type),['text','search','text']);
});
test('return to last selected conversation for each project', t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const db=require('../electron/agent/conversations');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'schai-chat-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const local=db.createConversation(root,'one',{projectId:'desktop'});
  db.createConversation(root,'two',{projectId:'desktop'});
  db.setActiveConversation(root,local.id);
  const ssh=db.createConversation(root,'server',{projectId:'ssh'});
  assert.equal(db.ensureActiveConversation(root,{projectId:'desktop'}).id,local.id);
  assert.equal(db.ensureActiveConversation(root,{projectId:'ssh'}).id,ssh.id);
});
