'use strict';

const assert = require('node:assert/strict');

// The login transition belongs to the human. Only the two menu clicks belong
// to the agent. Keep a different tab in front while the user sends "готово".
const html = String.raw`<!doctype html><meta charset="utf-8"><title>Console</title>
<main><h1>Вход через VK ID</h1><input type="password" value="UNREADABLE"></main>
<script>
window.steps=[];
window.login=()=>{
  document.querySelector("main").innerHTML=Array.from({length:80},(_,i)=>'<button>Приложение '+i+'</button>').join('')+
    '<div aria-haspopup="menu" aria-label="Меню профиля" tabindex=0 onclick="menu()">Профиль</div>';
};
function menu(){
  steps.push("menu");
  document.querySelector("main").innerHTML='<button onclick="verify()">Верификация пользователя</button>';
}
function verify(){
  steps.push("verify");
  document.querySelector("main").innerHTML='<h1>Подтвердите личность</h1><input autocomplete="one-time-code" value="UNREADABLE">';
}
</script>`;

function respond(messages) {
  if(messages.length===1) return 'OK';
  const text=messages.at(-1).content;
  assert.doesNotMatch(text,/UNREADABLE/);
  if(text.includes('Вход через VK ID')) return 'Войдите через VK ID и напишите «готово».';
  assert.match(text,/пройти верификацию/);
  if(text.includes('Подтвердите личность')) return 'Подтвердите личность в консоли.';
  const m=text.match(/"(e\d+) (?:div|button) (?:Меню профиля|Верификация пользователя)/);
  assert(m, 'expected fresh page element, got '+text.slice(0,130));
  return '<tool_call>'+JSON.stringify({name:'browser_click',arguments:{ref:m[1]}})+'</tool_call>';
}

async function exercise({agent, shell, page, address, sleep}) {
  const origin=new URL(address).origin;
  const js=JSON.stringify;
  const provider={id:'new',name:'Browser QA',url:origin+'/v1',model:'page-test',toolProtocol:'text',apiKey:'test-local-only'};
  await agent('window.schaiSystem.saveExternalProvider('+js(provider)+').then(()=>true)');
  await agent('window.schaiSystem.setModel("external-api")');
  await agent('window.schaiSystem.setApproval("auto")');
  await agent('window.schaiSystem.newConversation().then(c=>{activeId=c.id;return true})');
  await shell('window.schai.createTab('+js(origin+'/console')+')');
  const tab=await page('/console');
  await shell('window.schai.openSystemAgent()');
  const id=await agent('window.schaiSystem.listTabs().then(a=>a.find(t=>t.url.endsWith("/console")).id)');
  await agent('window.schaiSystem.ask('+js({text:'Нужно в Русторе пройти верификацию пользователя.',tabId:id})+')');
  assert.equal(await tab('steps.length'),0);
  await tab('login()');
  await shell('window.schai.createTab('+js(address+'?other')+')');
  await sleep(400);
  await shell('window.schai.openSystemAgent()');
  await agent('window.schaiSystem.ask({text:"готово"})');
  assert.deepEqual(await tab('steps'),['menu','verify']);
  assert(await agent('Array.from(document.querySelectorAll(".agent-page-link")).some(b=>b.dataset.tabId==='+js(id)+')'));
  assert.equal(await agent('window.schaiSystem.showPage("missing-tab")'),false);
  assert.equal(await agent('window.schaiSystem.showPage('+js(id)+')'),true);
  console.log('PASS installed browser login, other tab, resume, two clicks and user handoff');
}
module.exports={html,respond,exercise};
