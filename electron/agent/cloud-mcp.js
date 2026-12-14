'use strict';

// Cloud MCP uses the signed-in Schai account. Never turn a cloud entry into
// a local URL/stdio transport, and never export its credentials to the renderer.
const { createHash }=require('node:crypto');
const { loadTokens }=require('./auth');
const { ensureFreshTokens,userIdFromJwt }=require('./schai-session');
const owner=tokens=>{
  const id=userIdFromJwt(tokens?.access_token);
  return id && (!tokens.user_id || id===tokens.user_id) ? id : null;
};
const line=(s,max)=>String(s||'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,max);
const cloudId=(uid,row)=>'schai:'+createHash('sha256')
  .update(JSON.stringify([uid,row.id,row.name,row.url])).digest('hex').slice(0,32);
const changed='Аккаунт Schai изменился. Обновите список MCP.';

function createCloudMcp({read=loadTokens,fresh=ensureFreshTokens,request=fetch}={}) {
  async function send(dir,uid,body,signal,samokat=false,session) {
    if (!uid || owner(read(dir))!==uid) throw Error(changed);
    const tokens=session || await fresh(dir);
    if (owner(tokens)!==uid || owner(read(dir))!==uid) throw Error(changed);
    const timeout=AbortSignal.timeout(body ? 120000 : samokat ? 5000 : 12000);
    const route=samokat?'samokat':body?'mcp/call':'mcp/servers';
    const res=await request('https://schai.ru/api/'+route,{
      method:body?'POST':'GET',redirect:'error',cache:'no-store',
      headers:{Authorization:'Bearer '+tokens.access_token,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined,
      signal:signal?AbortSignal.any([signal,timeout]):timeout,
    });
    if (res.status===401 || res.status===403) throw Error('Войдите в Schai.ru для подключения MCP.');
    if (!res.ok) throw Error('Сервис MCP Schai.ru недоступен ('+res.status+').');
    const result=await res.json();
    if (owner(read(dir))!==uid) throw Error(changed);
    if (samokat) return result;
    if (!result?.ok || result.isError) throw Error('Schai.ru не смог выполнить запрос MCP. Проверьте подключение на сайте.');
    return result;
  }
  async function servers(dir,uid,signal) {
    if (!uid || owner(read(dir))!==uid) throw Error(changed);
    const session=await fresh(dir);
    const [{servers},shop]=await Promise.all([
      send(dir,uid,null,signal,false,session),
      send(dir,uid,null,signal,true,session).catch(()=>null)
    ]);
    signal?.throwIfAborted();
    if (owner(read(dir))!==uid) throw Error(changed);
    if (!Array.isArray(servers)) throw Error('Не удалось прочитать список MCP Schai.ru.');
    const rows=shop?.connected===true ? [...servers,{
      id:'samokat', name:'samokat', enabled:true, tools:shop.tools,
    }] : servers;
    return rows.filter(row=>typeof row?.id==='string' && row.id && typeof row.name==='string')
      .map(row=>({
        id:cloudId(uid,row), remoteId:row.id,name:line(row.name,100),cloud:true,
        enabled:row.enabled===true, error:!!row.lastError,
        tools:(Array.isArray(row.tools)?row.tools:[]).filter(t=>typeof t?.name==='string' && t.name.length<=128 && t.name)
          .map(t=>({name:t.name,description:line(t.description,420),
            inputSchema:t.inputSchema && typeof t.inputSchema==='object' ? t.inputSchema : {type:'object'}})),
      }));
  }
  async function list(dir,signal) {
    const uid=owner(read(dir));
    if (!uid) return {servers:[],message:'Войдите в Schai.ru в этом браузере, чтобы увидеть ваши MCP-серверы.'};
    const rows=await servers(dir,uid,signal);
    return {servers:rows.map(({remoteId,...row})=>row),message:rows.length?'':'На Schai.ru пока нет подключённых MCP-серверов.'};
  }
  async function call(dir,id,name,args,signal,allowed=()=>true) {
    const uid=owner(read(dir));
    const row=(await servers(dir,uid,signal)).find(s=>s.id===id);
    if (!row?.enabled || !allowed(id)) throw Error('Сервер отключён или изменился. Обновите список MCP.');
    if (!row.tools.some(t=>t.name===name)) throw Error('Инструмент недоступен на этом сервере.');
    if (!args || typeof args!=='object' || Array.isArray(args) || JSON.stringify(args).length>16000)
      throw Error('Проверьте аргументы MCP.');
    const session=await fresh(dir);
    if (!allowed(id)) throw Error('MCP сервер выключен');
    const result=await send(dir,uid,{server:row.remoteId,tool:name,arguments:args},signal,false,session);
    if (result.confirmation) throw Error('Сервис требует отдельного подтверждения на Schai.ru. Операция не подтверждена.');
    if (result.tool!==name || (result.server!==row.name && result.server!==row.remoteId)) throw Error('Schai.ru вернул ответ другого инструмента.');
    return {content:[{type:'text',text:String(result.text||'').slice(0,50000)}],isError:false};
  }
  return {list,call};
}
module.exports={createCloudMcp,...createCloudMcp()};
