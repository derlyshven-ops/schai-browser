'use strict';
const assert=require('node:assert/strict');

module.exports=async ({agent,sleep,provider,preview})=>{
  const click=selector=>agent('document.querySelector('+JSON.stringify(selector)+').click();true');
  const wait=async expr=>{
    for (let i=0;i<150;i++) {
      if (await agent(expr)) return;
      await sleep(200);
    }
    throw Error(expr+' '+await agent("document.querySelector('#sourceNotice').textContent+' '+document.querySelector('#clientNotice').textContent"));
  };
  const open=async()=>{
    await click('#sourceButton');
    await wait("document.querySelector('#modelSources').open && !!document.querySelector('#sourceGroups [data-source=api] button')");
  };
  const add=p=>agent('window.schaiSystem.saveExternalProvider('+JSON.stringify(p)+').then(p=>p.id)');
  const first=await add(provider);
  const another=await add({...provider,name:'Second',model:'second-test'});
  await open();
  assert(await agent("document.querySelectorAll('#sourceGroups [data-provider]').length===2 && !document.querySelector('#modelSources').textContent.includes('test-local-only')"));
  if(preview) await preview();
  const select=async selector=>{
    await click(selector);
    await wait("!document.querySelector('#modelSources').open");
  };
  await select('[data-model="schai-gpt"]');
  assert(await agent("window.schaiSystem.getConfig().then(cfg=>cfg.model==='schai-gpt')"));
  for(const id of [first,another,first]) {
    await open();
    await select('[data-provider="'+id+'"]');
    assert.equal(await agent("window.schaiSystem.getConfig().then(cfg=>cfg.model==='external-api' && cfg.externalProvider.id)"),id);
    assert(await agent("document.querySelector('#sourceButton').dataset.source==='api'"));
  }
  console.log('PASS model picker switched between Schai and two API providers');
  const before = await agent('activeId');
  await agent("els.input.value='Черновик';true");
  const count=await agent("window.schaiSystem.termList().then(a=>a.length)");
  for (const id of ['codex','claude:sonnet','claude:opus','claude:haiku','claude','codex']) {
    await open();
    await select('#sourceGroups [data-model="subscription:'+id+'"]');
    assert.equal(await agent("window.schaiSystem.getConfig().then(cfg=>cfg.model)"),'subscription:'+id);
    assert.equal(await agent("els.model.value"),'subscription:'+id);
    assert.equal(await agent("document.querySelector('#sourceButton').dataset.source"),id.split(':')[0]);
    assert.equal(await agent('activeId'),before);
    assert.equal(await agent('els.input.value'),'Черновик');
    assert(await agent("!document.querySelector('#clients').open && !document.querySelector('#clientScreen .xterm')"));
    assert.equal(await agent("window.schaiSystem.termList().then(a=>a.length)"),count);
  }
  await agent("els.input.value='';true");
  await open();
  await select('[data-provider="'+first+'"]');
  assert.equal(await agent("window.schaiSystem.getConfig().then(cfg=>cfg.model==='external-api' && cfg.externalProvider.id)"),first);
  console.log('PASS subscriptions preserve Schai chat, draft, API and terminal count');
};
