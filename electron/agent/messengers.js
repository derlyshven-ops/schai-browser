'use strict';
const http = require('node:http');
const {randomBytes,timingSafeEqual} = require('node:crypto');
const maxApi='https://platform-api2.max.ru';
function incoming(kind,m,user) {
  if (!m || m.sender?.is_bot || m.from?.is_bot) return '';
  if (kind==='telegram') {
    if (m.chat?.type!=='private' || String(m.from?.id)!==user || String(m.chat.id)!==user) return '';
    return String(m.text||'').trim().slice(0,6000);
  }
  if (m.recipient?.chat_type!=='dialog' || String(m.sender?.user_id)!==user) return '';
  return String(m.body?.text||'').trim().slice(0,6000);
}
function credentials(input) {
  const user=String(input.user||'').trim(),token=String(input.token||'').trim();
  if (!/^[1-9]\d{0,15}$/.test(user) || !Number.isSafeInteger(Number(user))) throw Error('Нужен числовой ID пользователя.');
  if (!['telegram','max'].includes(input.kind) || !/^[\w:.-]{15,512}$/.test(token)) throw Error('Проверьте токен.');
  const link={user,token,since:Date.now()};
  if (input.kind==='max') {
    const url=new URL(input.url);
    if (url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/schai/max')
      throw Error('Нужен публичный адрес https://домен/schai/max');
    Object.assign(link,{url:url.href,secret:randomBytes(32).toString('hex'),seen:[]});
  }
  return link;
}
function gateway({ask,save,fetcher=fetch,phone=()=>null}) {
  const live=new Map();
  async function api(kind,link,endpoint,method='GET',body,signal) {
    const tg=kind==='telegram';
    const res=await fetcher((tg?'https://api.telegram.org/bot'+link.token:maxApi)+endpoint,{
      method,redirect:'error',headers:{'Content-Type':'application/json',...tg?{}:{Authorization:link.token}},
      body:body&&JSON.stringify(body),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(35000)]):AbortSignal.timeout(15000)});
    if(!res.ok) throw Error('API '+res.status);
    const data=await res.json();
    if (data.ok===false || data.success===false) throw Error('API');
    return data;
  }
  let challenge;
  async function telegramPair(input) {
    if (live.has('telegram')) throw Error('Сначала отключите текущего бота.');
    const link=credentials({kind:'telegram',token:input.token,user:'1'});
    if (input.action==='telegramCode') {
      const [me,hook]=await Promise.all([
        api('telegram',link,'/getMe'),api('telegram',link,'/getWebhookInfo'),
      ]).catch(()=>{throw Error('Не удалось проверить бота. Проверьте токен и сеть.');});
      if (hook.result?.url) throw Error('У бота уже есть вебхук. Создайте отдельного бота в @BotFather.');
      const username=me.result?.username;
      if (!/^[A-Za-z0-9_]{5,32}$/.test(username||'')) throw Error('Не удалось определить имя бота.');
      const command='/start '+randomBytes(12).toString('base64url');
      const ticket={command,token:link.token,expires:Date.now()+300000};
      challenge=ticket;
      setTimeout(()=>{if(challenge===ticket) challenge=null;},300000).unref();
      return {command,username};
    }
    const ticket=challenge;
    if (!ticket || ticket.token!==link.token || Date.now()>=ticket.expires)
      throw Error('Запросите новый код для этого бота.');
    const {result}=await api('telegram',link,'/getUpdates','POST',{timeout:0,limit:100,allowed_updates:['message']})
      .catch(()=>{throw Error('Не удалось прочитать команду. Проверьте сеть и отключите другие подключения этого бота.');});
    if (challenge!==ticket || Date.now()>=ticket.expires) throw Error('Запросите новый код.');
    for (const {message} of result) {
      const user=String(message?.from?.id||'');
      if (user && incoming('telegram',message,user)===ticket.command) {
        challenge=null;
        return {user};
      }
    }
    throw Error('Команда пока не получена. Отправьте её боту в личном чате и повторите проверку.');
  }
  function stop(kind) {
    if (kind==='telegram') challenge=null;
    const current=live.get(kind);
    live.delete(kind);
    current?.ac.abort();
    current?.server?.close();
    current?.server?.closeAllConnections();
  }
  async function start(kind,link,register=false) {
    stop(kind);
    const current={ac:new AbortController(),status:'Подключение',queue:Promise.resolve(),pending:0};
    live.set(kind,current);
    const signal=current.ac.signal;
    let batch=new AbortController();
    function receive(message,timestamp) {
      const text=incoming(kind,message,link.user);
      if (!text || signal.aborted) return;
      const session=phone(kind);
      if(session && (session.info().user!==link.user || !(timestamp>=session.enabledAt)))return;
      const stop=session && text==='/stop';
      if(current.pending >= (stop ? 9 : 8))return;
      if(stop){batch.abort();batch=new AbortController();}
      const task=AbortSignal.any([signal,batch.signal,...(session ? [session.signal] : [])]);
      current.pending++;
      current.queue=current.queue.then(async()=>{
        if(task.aborted || session!==phone(kind))return;
        const runSignal=AbortSignal.any([task,AbortSignal.timeout(120000)]);
        let result;
        try {
          if(stop) result='Задачи из этого чата остановлены.';
          else if(session) result=await session.run(text,runSignal);
          else result=await ask([{role:'system',content:'Текстовый диалог Schai GPT. Нет доступа к компьютеру, файлам и управлению заданиями.'},
            ...(current.history||[]),{role:'user',content:text}],runSignal);
        }catch{
          if(task.aborted)return;
          result='Не удалось выполнить задачу. Проверьте модель, подключение и настройки Schai на ПК.';
        }
        if(task.aborted || session!==phone(kind))return;
        const reply=result.slice(0,3900);
        const telegram=kind==='telegram';
        await api(kind,link,telegram?'/sendMessage':'/messages?user_id='+link.user,'POST',
          telegram?{chat_id:link.user,text:reply}:{text:reply},task);
        if(!session)current.history=[...(current.history||[]),{role:'user',content:text},{role:'assistant',content:reply}].slice(-8);
        current.status='Ответ отправлен';
      }).catch(()=>{if(!task.aborted)current.status='Ошибка ответа'}).finally(()=>current.pending--);
    }
    if(kind==='telegram') {
      await api(kind,link,'/getMe','GET',undefined,signal);
      current.status='Подключён';
      void (async()=>{
        while(!signal.aborted) {
          try {
            const {result}=await api(kind,link,'/getUpdates','POST',{offset:link.offset??-1,timeout:20,allowed_updates:['message']},signal);
            for(const row of result) {
              if (signal.aborted || row.update_id<(link.offset||0)) continue;
              link.offset=row.update_id+1;
              save();
              if(row.message?.date*1000>=link.since) receive(row.message,row.message.date*1000);
            }
            if(current.status==='Ошибка подключения') current.status='Подключён';
          } catch {
            current.status='Ошибка подключения';
            await require('node:timers/promises').setTimeout(8000,null,{signal,ref:false}).catch(()=>{});
          }
        }
      })();
      return;
    }
    const server=current.server=http.createServer(async(req,res)=>{
      const secret=Buffer.from(req.headers['x-max-bot-api-secret']||'');
      const expected=Buffer.from(link.secret);
      if (req.method!=='POST'||req.url!=='/schai/max'||secret.length!==expected.length||!timingSafeEqual(secret,expected))
        return res.writeHead(403).end();
      try {
        let raw='';
        req.setEncoding('utf8');
        for await (const part of req) {
          raw+=part;
          if(raw.length>100000) return res.writeHead(413).end();
        }
        const event=JSON.parse(raw);
        const mid=event.message?.body?.mid;
        if (event.update_type==='message_created' && typeof mid==='string' && mid.length<200 &&
            !link.seen.includes(mid) && event.timestamp>=link.since && incoming('max',event.message,link.user)) {
          link.seen=[...link.seen,mid].slice(-256);
          save();
          receive(event.message,event.timestamp);
        }
        res.writeHead(200).end();
      } catch {res.writeHead(400).end();}
    });
    await new Promise((ok,fail)=>server.once('error',fail).listen(18473,'127.0.0.1',ok));
    if(register) await api(kind,link,'/subscriptions','POST',{url:link.url,secret:link.secret,update_types:['message_created']},signal);
    current.status='Webhook · 127.0.0.1:18473';
  }
  return {start,stop,telegramPair,status:kind=>live.get(kind)?.status||'Отключён',
    async remove(kind,link) {
      if(kind==='max') await api(kind,link,'/subscriptions?url='+encodeURIComponent(link.url),'DELETE');
      stop(kind);
    }};
}
module.exports={gateway,incoming,credentials};
