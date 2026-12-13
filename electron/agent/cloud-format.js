'use strict';

// Keep cloud storage and idempotency keys intact. Only display and model history
// receive a projection of the website's structured messages.
const labels = {
  PLAN:'План работы', PLAN_PROPOSAL:'Предложенный план', DRAFT:'Черновик',
  MAILCARD:'Письмо', SSHCMD:'Команда SSH', ACTION:'Подключение сервиса',
};
const marker = /(?:__SCHAI_([A-Z0-9_]+?)__|__(SSHCMD)__):([^\s]*)/g;
const plain = (s,n=400) => typeof s==='string' ? s.trim().slice(0,n) : '';

function partsFor(message) {
  const text=String(message.content || '');
  if(message.role!=='assistant') return [{type:'text',text}];
  const parts=[];
  let offset=0;
  for (const match of text.matchAll(marker)) {
    const before=text.slice(offset,match.index).trim();
    if(before)parts.push({type:'text',text:before});
    offset=match.index+match[0].length;
    const kind=match[1]||match[2];
    let data=null;
    if(match[3].length<150000){
      try { data=JSON.parse(Buffer.from(match[3],'base64').toString('utf8')); } catch {}
    }
    if(kind==='TOOLRESULT'){
      const summary=plain(data?.summary,1000);
      if(summary)parts.push({type:'hidden',text:summary});
      continue;
    }
    if((kind==='PLAN'||kind==='PLAN_PROPOSAL') && Array.isArray(data?.steps)){
      const steps=data.steps.slice(0,40).map(step=>({
        label:plain(step?.label)||plain(step?.title)||plain(step),
        status:['pending','running','done','failed','skipped'].includes(step?.status)?step.status:'pending',
      })).filter(step=>step.label);
      if(steps.length){
        parts.push({type:'plan',title:plain(data.title,180)||labels[kind],steps,
          status:data.stopped?'Остановлено':data.finished?'Завершено':kind==='PLAN_PROPOSAL'?'Предложение':'План работы',
          summary:plain(data.summary,1200)});
        continue;
      }
    }
    const title=Object.hasOwn(labels,kind)?labels[kind]:'Материал из чата';
    parts.push({type:'card',title,text:plain(data?.subject)||plain(data?.title)||plain(data?.text,1200)||'Подробности доступны в Schai GPT на сайте.'});
  }
  const end=text.slice(offset);
  if(end.trim()||!offset)parts.push({type:'text',text:offset?end.trim():end});
  return parts;
}

function cloudHistory(messages) {
  return messages.slice(-24).map(m=>({role:m.role,content:partsFor(m).map(p=>
    p.type==='plan'?[p.title,...p.steps.map(s=>s.label),p.summary].join('\n'):p.text
  ).filter(Boolean).join('\n')})).filter(m=>m.content);
}

function displayChat(chat){
  return {...chat,messages:chat.messages.map(m=>{
    const parts=partsFor(m).filter(p=>p.type!=='hidden');
    return {...m,content:'',parts};
  })};
}
module.exports={partsFor,cloudHistory,displayChat};
