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
  for(const id of ['codex','claude','codex']) {
    await open();
    await select('#sourceGroups [data-source='+id+'] button');
    await wait("document.querySelector('#clients').open && !document.querySelector('#clientLive').hidden && document.querySelector('#clientsTitle').textContent.toLowerCase().includes('"+id+"')");
    await wait("document.querySelector('#clientScreen .clientTerminal:not([hidden]) .xterm-rows').textContent.trim().length>5");
    await click('#clientsBack');
  }
  assert(await agent("window.subscriptionClients.running('codex') && window.subscriptionClients.running('claude')"));
  for(const id of ['codex','claude']){
    await open();
    await select('#sourceGroups [data-source='+id+'] button');
    await click('#clientStop');
    await wait("!window.subscriptionClients.running('"+id+"')");
    await click('#clientsBack');
  }
  assert.equal(await agent("window.schaiSystem.getConfig().then(cfg=>cfg.model==='external-api' && cfg.externalProvider.id)"),first);
  console.log('PASS simultaneous clients and retained API selection');
};
