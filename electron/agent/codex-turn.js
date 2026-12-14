'use strict';

// Per-request loopback MCP transport. This module never executes tools.
// Each request suspends until the existing Schai agent loop has checked
// the profile, approval and sandbox and returned the corresponding result.
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const failure = message => Object.assign(new Error(message), { noRetry: true });

async function openTransport(definitions, onCall) {
  const token = randomBytes(32).toString('hex');
  const tools = new Map(definitions.map(({name,description,parameters}) =>
    [name,{name,description,inputSchema:parameters || {type:'object',properties:{}}}]));
  const seen = new Set();
  let host;
  const server = http.createServer({maxHeaderSize:8192, requestTimeout:10000}, async (req,res) => {
    function end(status) { res.writeHead(status).end(); }
    if (req.headers.host !== host || req.headers.origin || req.headers.authorization !== 'Bearer '+token ||
        req.url !== '/mcp') return end(403);
    if (req.method !== 'POST') return end(405);
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return end(415);
    try {
      const chunks=[];
      let bytes=0;
      for await (const chunk of req) {
        if ((bytes+=chunk.length)>256000) return end(413);
        chunks.push(chunk);
      }
      const {jsonrpc,method,params,id}=JSON.parse(Buffer.concat(chunks));
      if (jsonrpc!=='2.0') return end(400);
      if (id==null) return end(202);
      if (!Number.isSafeInteger(id) && !(typeof id==='string' && id.length<=128)) return end(400);
      function send(data) {
        res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
        res.end(JSON.stringify({jsonrpc:'2.0',id,...data}));
      }
      const result=value=>send({result:value});
      if (method==='initialize') return result({protocolVersion:params.protocolVersion,
        capabilities:{tools:{}},serverInfo:{name:'schai',version:'1.0.0'}});
      if (method==='ping') return result({});
      if (method==='tools/list') return result({tools:[...tools.values()]});
      if (method!=='tools/call') return send({error:{code:-32601,message:'Unknown method'}});
      const args=params.arguments ?? {};
      if (seen.has(id) || seen.size>=64 || !tools.has(params.name) ||
          typeof args!=='object' || Array.isArray(args) || Object.hasOwn(args,'__sandbox') ||
          Object.hasOwn(args,'__proto__')) return send({error:{code:-32602,message:'Invalid tool request'}});
      seen.add(id);
      const reply=await onCall(params.name,args);
      if (!res.destroyed) result(reply);
    } catch { if (!res.headersSent) end(400); }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{host='127.0.0.1:'+server.address().port;resolve();});
  });
  return {url:'http://'+host+'/mcp',token,close(){server.close();server.closeAllConnections();}};
}

function session(definitions, launch, onIntent) {
  let pending, waiting, endpoint, finished, running, controller;
  const queue=[];
  let count=0;
  const cancelReply={isError:true,content:[{type:'text',text:'Cancelled'}]};
  function pump() {
    if (!waiting) return;
    const {resolve,reject}=waiting;
    if (finished) {
      waiting=null;
      if (finished.error) reject(finished.error);
      else resolve(finished.answer);
    } else if (queue.length) {
      waiting=null;
      pending=queue.shift();
      resolve({content:'',tool_calls:[pending.call]});
    }
  }
  function close(error=failure('Задача остановлена.'),answer) {
    if (finished) return;
    finished={error:answer ? null : error,answer};
    controller?.abort();
    endpoint?.close();
    pending?.reply(cancelReply);
    pending=null;
    for (const item of queue.splice(0)) item.reply(cancelReply);
    pump();
  }
  async function start(messages) {
    controller=new AbortController();
    try {
      endpoint=await openTransport(definitions,(name,args)=>new Promise(reply=>{
        if (finished) return reply(cancelReply);
        queue.push({reply,call:{type:'function',id:'schai_'+ ++count,
          function:{name,arguments:JSON.stringify(args)}}});
        pump();
      }));
      if (finished) return endpoint.close();
      const answer=await launch({endpoint,messages,signal:controller.signal,onIntent});
      if (pending || queue.length) throw failure('Сессия прервана во время действия. Проверьте результат перед повтором.');
      close(null,answer);
    } catch (e) {
      close(Object.assign(e,{noRetry:true}));
    }
  }
  async function ask({messages,signal}) {
    signal?.throwIfAborted();
    if (finished?.error) throw finished.error;
    if (waiting) throw failure('Одновременно запрошено два шага.');
    if (pending) {
      const result=messages.at(-1);
      if (result?.role!=='tool' || result.tool_call_id!==pending.call.id)
        throw failure('Не удалось сопоставить ответ инструмента с действием.');
      const text=result.content;
      const isError=!!result.failed || /^(\{"error":|Недоступный инструмент|Вызов отложен)/.test(text);
      const content=[{type:'text',text}];
      if (result.screenshot && !isError) {
        content.push({type:'image',mimeType:'image/jpeg',data:result.screenshot});
        delete result.screenshot;
      }
      pending.reply({content,isError});
      pending=null;
    }
    const abort=()=>close(failure('Ожидание ответа ChatGPT прервано.'));
    signal?.addEventListener('abort',abort,{once:true});
    try {
      if (!running) running=start(messages);
      return await new Promise((resolve,reject)=>{waiting={resolve,reject};pump();});
    } finally { signal?.removeEventListener('abort',abort); }
  }
  return {ask,close,get done(){return !!finished;}};
}
module.exports={session,openTransport};
