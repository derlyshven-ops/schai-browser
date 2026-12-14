'use strict';
const assert=require('node:assert/strict');
const http=require('node:http');

module.exports=async ({agent,sleep})=>{
  const server=http.createServer(async (req,res)=>{
    const parts=[];
    for await(const part of req) parts.push(part);
    const {method,id,params}=JSON.parse(Buffer.concat(parts));
    const result=method==='tools/list'?{tools:[{name:'echo',description:'Echo',inputSchema:{type:'object'}}]}:
      method==='tools/call'?{content:[{type:'text',text:params.arguments.value}]}:{capabilities:{}};
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({jsonrpc:'2.0',id,result}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const url='http://127.0.0.1:'+server.address().port+'/mcp';
    const wait=async expr=>{
      for(let i=0;i<100;i++){
        if(await agent(expr)) return;
        await sleep(150);
      }
      throw Error('MCP '+expr+' '+await agent("document.getElementById('mcpProbeStatus').textContent"));
    };
    await agent("document.getElementById('setupMcp').click()");
    await wait("document.querySelector('.panel-page.active[data-panel=mcp]')?.offsetHeight>0 && document.querySelector('#mcpList').textContent.includes('Войдите')");
    await agent("document.getElementById('mcpLocal').open=true; document.getElementById('mcpName').value='Example';document.getElementById('mcpUrl').value="+JSON.stringify(url)+";document.getElementById('mcpAddBtn').click()");
    await wait("document.querySelector('#mcpList input')?.checked && document.querySelector('#mcpProbeStatus').textContent.includes('tools 1')");
    const id=await agent('window.schaiSystem.mcpList().then(d=>d.servers[0].id)');
    const call='window.schaiSystem.mcpCall('+JSON.stringify(id)+',"echo",{value:"hello"}).then(r=>r.content[0].text,()=>"disabled")';
    assert.equal(await agent(call),'hello');
    await agent("document.querySelector('#mcpList input').click()");
    await wait("window.schaiSystem.mcpList().then(d=>!d.servers[0].enabled)");
    assert.equal(await agent(call),'disabled');
    await agent("window.SchaiLayout.save({panels:false,panelTab:'terminal'}).then(()=>true)");
    console.log('PASS MCP panel, disconnected account, local discovery, echo and disable');
  } finally { server.close(); }
};
