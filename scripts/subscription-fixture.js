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
  await click('#clientsOpen');
  await wait("document.querySelectorAll('#clientCards article').length===2",'clients');
  for(const id of ['codex','claude']) {
    const select='[data-client="'+id+'"] ';
    if(install) {
      if(await agent("!!document.querySelector('"+select+"[data-mode=install]')")) {
        await click(select+'[data-mode=install]');
        await wait("!document.querySelector('#clientCards button:disabled')",'installation '+id,3600);
        assert(await agent("!!document.querySelector('"+select+"[data-mode=start]')"),await agent("document.querySelector('#clientNotice').textContent"));
      } else {
        await agent("window.schaiSystem.clientInstall('"+id+"').then(()=>true)");
      }
    }
    const before=await agent('window.schaiSystem.termList().then(a=>a.length)');
    await click(select+'[data-mode=start]');
    await wait("!!document.querySelector('#clientScreen .xterm')",'terminal '+id);
    await wait("document.querySelector('#clientScreen .xterm-rows').textContent.trim().length>5",'interactive output '+id,300);
    assert.equal(await agent("window.schaiSystem.termList().then(a=>a.length)"),before);
    await click('#clientsBack');
    assert(await agent("!document.querySelector('#clients').open"));
    await click('#clientsOpen');
    assert(await agent("document.querySelector('#clients').open && !document.querySelector('#clientLive').hidden"));
    await click('#clientStop');
    await wait("!document.querySelector('#clientScreen .xterm')",'close '+id);
    console.log('PASS interactive '+id+' client, hide, return and close');
  }
  await click('#clientsBack');
};
