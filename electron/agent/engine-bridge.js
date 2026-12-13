'use strict';
// Only model text crosses this boundary. Local actions go through Schai's normal tool loop.
const http = require('node:http');
const {randomBytes} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const active = new Map();
function content(value) {
  if (typeof value==='string') return value;
  if (Array.isArray(value)) return value.map(x=>x.text || content(x.content)).join('\n');
  return '';
}
function answer(res,anthropic,body,text) {
  const msg = {id:'msg_schai',type:'message',role:'assistant',model:body.model,content:[],
    usage:{input_tokens:0,output_tokens:0},stop_reason:null};
  const base = {id:'chatcmpl-schai',created:Math.floor(Date.now()/1000),model:body.model,object:'chat.completion'};
  const message = {role:'assistant',content:text};
  if (!body.stream) {
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify(anthropic?{...msg,content:[{type:'text',text}],stop_reason:'end_turn'}:
      {...base,choices:[{message,index:0,finish_reason:'stop'}]}));
  }
  res.writeHead(200,{'content-type':'text/event-stream'});
  if (!anthropic) {
    for (const [delta,finish_reason] of [[message,null],[{},'stop']])
      res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})+'\n\n');
    return res.end('data: [DONE]\n\n');
  }
  const out=(type,fields={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n');
  out('message_start',{message:msg});
  out('content_block_start',{index:0,content_block:{type:'text',text:''}});
  out('content_block_delta',{index:0,delta:{type:'text_delta',text}});
  out('content_block_stop',{index:0});
  out('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:0}});
  out('message_stop');
  res.end();
}
async function connect(home,ask,signal) {
  if (active.has(home)) throw Error('Дождитесь окончания текущей проверки.');
  const server=http.createServer(async(req,res)=>{
    const h=req.headers;
    if (req.method!=='POST' || h.origin || (h.authorization!=='Bearer '+token && h['x-api-key']!==token))
      return res.writeHead(403).end();
    try {
      let raw='';
      req.setEncoding('utf8');
      for await (const part of req) {
        if (raw.length+part.length>2e6) return res.writeHead(413).end();
        raw+=part;
      }
      const input=JSON.parse(raw);
      const messages=[{role:'system',content:content(input.system)},...input.messages.map(m=>({
        role:m.role,content:content(m.content)
      }))].filter(m=>m.content);
      messages.unshift({role:'system',content:'Ты внутренний аналитик Schai GPT. Дай текстовый результат. Действия выполняет основной агент Schai. Не имитируй вызовы инструментов.'});
      const text=await ask(messages,signal);
      if (!text) throw Error('Нет ответа');
      answer(res,req.url.includes('/messages'),input,text);
    } catch {res.writeHead(400).end();}
  });
  const prev=ports.get(home);
  const token=prev?.token||randomBytes(32).toString('hex');
  active.set(home,server);
  const close=()=>{active.delete(home);server.close();server.closeAllConnections();};
  try {
    await new Promise((ok,fail)=>server.once('error',fail).listen(prev?.port||0,'127.0.0.1',ok));
    const port=server.address().port;
    const entry={token,port};
    ports.set(home,entry);
    setTimeout(()=>{if(ports.get(home)===entry && !active.has(home)) ports.delete(home);},900000).unref();
    const url='http://127.0.0.1:'+port;
    const env = {DEEPSEEK_BASE_URL:url, DEEPSEEK_API_KEY:token, OPENAI_BASE_URL:url+'/v1',OPENAI_API_KEY:token};
    await fs.writeFile(path.join(home,'config.yaml'),'gateway:\n  unmanaged_idle_exit_seconds: 5\nmodel:\n  default: schai\n  provider: custom\n  base_url: '+url+'/v1\n  api_key: '+token+'\n',{mode:0o600});
    return {env,close};
  } catch(e) {close();throw e;}
}
const ports=new Map();
module.exports={connect};
