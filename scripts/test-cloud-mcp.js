'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const cloud=require('../electron/agent/cloud-mcp');
const registry=require('../electron/agent/mcp-registry');
const {createMcpDiscovery}=require('../electron/agent/mcp-discovery');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'schai-mcp-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const state={user:'first',calls:[],servers:[{id:'source',name:'Example',enabled:true,url:'https://private.invalid/token',
    hasAuth:true,auth:'private-value',tools:[{name:'forecast',description:'Weather',inputSchema:{type:'object'}}]}]};
  const read=()=>state.user?{user_id:state.user,access_token:'demo.'+Buffer.from(JSON.stringify({sub:state.user})).toString('base64url')+'.test'}:null;
  const client=cloud.createCloudMcp({read,fresh:async()=>read(),request:async(url,init)=>{
    assert.equal(init.headers.Authorization,'Bearer '+read().access_token);
    assert.equal(init.redirect,'error');
    if(state.expired) return Response.json({ok:false},{status:401});
    if(url==='https://schai.ru/api/samokat') return Response.json({connected:!!state.shop,tools:[{name:'find'}]});
    if(url==='https://schai.ru/api/mcp/servers')return Response.json({ok:true,servers:state.servers});
    assert.equal(url,'https://schai.ru/api/mcp/call');
    const body=JSON.parse(init.body);
    state.calls.push(body);
    if(state.switchDuringCall)state.user='other';
    return Response.json({ok:true,text:'18 C',tool:body.tool,server:'Example',confirmation:state.confirmation});
  }});
  t.mock.method(cloud,'list',client.list);
  t.mock.method(cloud,'call',client.call);
  return {state,dir};
}

test('account MCP discovery, tool schemas, calls and per-device switch',async t=>{
  const {dir,state}=fixture(t);
  const view=await registry.listMarketplace(dir);
  assert.doesNotMatch(JSON.stringify(view),/private|demo\.|source"/);
  const id=view.servers[0].id;
  assert.match(id,/^schai:/);
  assert.deepEqual(view.servers[0].tools,['forecast']);
  const summary=await registry.probeServer(dir);
  assert.equal(summary.servers[0].serverId,id);
  const probe=await registry.probeServer(dir,id);
  assert.equal(probe.tools[0].inputSchema.type,'object');
  const data=await registry.callServerTool(dir,id,'forecast',{city:'Москва'});
  assert.equal(data.content[0].text,'18 C');
  assert.deepEqual(state.calls,[{server:'source',tool:'forecast',arguments:{city:'Москва'}}]);
  const plugin=createMcpDiscovery({userDataPath:dir},async()=>true);
  const [search,invoke]=plugin.tools.map(t=>t.execute);
  const {result}=await search({query:'weather'});
  assert.equal(result.tools[0].serverId,id);
  await invoke({key:result.tools[0].key,arguments:{}});
  assert.equal(state.calls.length,2);
  registry.setEnabled(dir,id,false);
  assert(!JSON.stringify(registry.loadEnabled(dir)).includes('private'));
  assert.equal((await registry.probeServer(dir)).servers.length,0);
  await assert.rejects(invoke({key:result.tools[0].key,arguments:{}}),/выключен/);
  await assert.rejects(registry.callServerTool(dir,id,'forecast',{}),/выключен/);
  registry.setEnabled(dir,id,true);
  state.servers[0].enabled=false;
  await assert.rejects(registry.callServerTool(dir,id,'forecast',{}),/отключён/);
  assert.equal(state.calls.length,2);
  plugin.close();
});

test('no transfer between accounts, no credential fallback, no implicit confirmation',async t=>{
  const {dir,state}=fixture(t);
  const id=(await registry.listMarketplace(dir)).servers[0].id;
  const call=(tool='forecast')=>registry.callServerTool(dir,id,tool,{});
  await assert.rejects(call('unknown'),/недоступен/);
  state.user='other';
  await assert.rejects(call(),/изменился/);
  state.user='first';
  state.expired=true;
  assert.match((await registry.listMarketplace(dir)).message,/Войдите/);
  await assert.rejects(call(),/Войдите/);
  state.expired=false;
  state.shop=true;
  assert.equal((await registry.listMarketplace(dir)).servers.length,2);
  assert.equal(state.calls.length,0);
  state.confirmation={id:'demo'};
  await assert.rejects(call(),/отдельного подтверждения/);
  state.switchDuringCall=true;
  await assert.rejects(call(),/изменился/);
  state.user=null;
  registry.addServer(dir,{name:'offline',url:'https://example.invalid'});
  const menu=await registry.listMarketplace(dir);
  assert.deepEqual(menu.servers.map(s=>s.name),['offline']);
  registry.setEnabled(dir,menu.servers[0].id,false);
  assert.equal((await registry.probeServer(dir)).servers.length,0);
});
