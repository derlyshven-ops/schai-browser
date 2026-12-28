'use strict';
const assert=require('node:assert/strict');
module.exports=async function exercise({agent,sleep,install=false}) {
  const click=selector=>agent('document.querySelector('+JSON.stringify(selector)+').click();true');
  const wait=async (condition,label,max=160)=>{
    for (let i=0;i<max;i++) {
      if (await agent(condition)) return;
      await sleep(200);
    }
    throw Error('Timeout '+label+' '+await agent("document.querySelector('#clientNotice').textContent"));
  };
  await click('#topSettingsBtn');
  await wait("!document.getElementById('setupDrawer').hidden", 'settings');
  await click('#clientsOpen');
  await wait("document.querySelectorAll('#clientCards article').length===2",'clients');
  for (const id of ['codex','claude']) {
    const select='[data-client="'+id+'"] ';
    if (install && await agent("!!document.querySelector('"+select+"[data-mode=install]')")) {
      await click(select+'[data-mode=install]');
      await wait("!document.querySelector('#clientCards button:disabled')",'installation '+id,3600);
    }
    assert(await agent("!!document.querySelector('"+select+"button:is([data-mode=login],[data-mode=use])')"));
    assert(await agent("!document.querySelector('#clientScreen .xterm')"));
    assert(await agent('window.schaiSystem.termCreate({client:"'+id+'",mode:"start"}).then(()=>false,()=>true)'));
    console.log('PASS account status without terminal '+id);
  }
  await click('#clientsBack');
};
