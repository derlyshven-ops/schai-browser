'use strict';

// Same wire formats in local replies, the sidebar and synced history.
// Never interpret a card as an instruction, or decode markers inside code.
(()=>{
  const str=(v,n=20000)=>typeof v==='string'?v.slice(0,n).trim():'';
  const array=v=>Array.isArray(v)?v:[];
  const fallback=()=>({type:'card',title:'Материал из чата',text:'Не удалось прочитать карточку. Откройте исходное сообщение на Schai.ru.'});
  const decode=v=>JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(v),c=>c.charCodeAt(0))));
  const status={pending:'Ожидает',running:'В работе',done:'Выполнено',failed:'Ошибка',cancelled:'Отменено',expired:'Истекло',declined:'Отклонено',launched:'Запущено'};
  function card(kind,value) {
    if (kind==='ACTCHIP') return {type:'card',title:'Действие',text:value.split('|').slice(1).join(' ')};
    if (kind==='SCHAI_ACTION') return {type:'card',title:'Подключение сервиса',text:'Продолжите настройку на Schai.ru.'};
    let d;
    try { d=/^[{[]/.test(value)?JSON.parse(value):decode(value); } catch {}
    if (kind==='SCHAI_TOOLRESULT') return {type:'hidden',text:str(d?.summary,1000)};
    if (!d||typeof d!=='object') return fallback();
    if (kind==='SCHAI_MAILCARD' && typeof d.text==='string') {
      return {type:'mail',to:str(d.to),from:str(d.mailbox),cc:str(d.cc),subject:str(d.subject),text:str(d.text)};
    }
    if (kind==='SSHCMD' && str(d.command)) return {
      type:'ssh',title:str(d.server)||'Сервер',command:str(d.command),status:status[d.status]||'Команда SSH',
      text:[str(d.reason),str(d.output),str(d.error)].filter(Boolean).join('\n')
    };
    if(kind==='SCHAI_DRAFT') {
      const title=({post:'Публикация',article:'Статья',product:'Товар',reply:'Ответ'})[d.kind] || 'Черновик';
      const text=[str(d.content)||str(d.text),str(d.fullDescription)||str(d.shortDescription),
        ...array(d.blocks).map(b=>str(b?.content)||str(b?.url)),Number.isFinite(d.priceRub)?d.priceRub+' ₽':''].filter(Boolean).join('\n\n');
      return {type:'draft',title:str(d.title)||str(d.peerName)||title,text};
    }
    if(['SCHAI_PLAN','SCHAI_PLAN_PROPOSAL','SKILLPLAN'].includes(kind)){
      const plan=kind==='SKILLPLAN'?d.plan:d;
      const steps=array(plan?.steps||plan?.items).slice(0,100).map(step=>({
        label:str(step?.label)||str(step?.title)||str(step),
        detail:str(step?.detail)||str(step?.note),
        status:['pending','running','done','failed','skipped'].includes(step?.status)?step.status:'pending',
      })).filter(step=>step.label);
      if(!steps.length)return fallback();
      return {type:'plan',title:str(plan.title)||str(plan.goal)||'План работы',steps,
        status:plan.stopped?'Остановлено':plan.finished?'Завершено':status[plan.status]|| (kind==='SCHAI_PLAN_PROPOSAL'?'Предложение':'План работы'),
        summary:str(plan.summary)};
    }
    if(kind==='DATACHART') return {type:'chart',chart:d,title:str(d.title)||'График'};
    if(kind==='SKILLCHART') return array(d.charts).slice(0,12).map(c=>({
      type:'chart',title:str(c?.metric)||'Динамика',chart:{type:'line',unit:str(c?.unit),
        labels:array(c?.points).map(p=>str(p?.t)),series:[{name:str(c?.metric),values:array(c?.points).map(p=>p?.v)}]}}));
    if(kind==='SKILLS')return array(d.skills).slice(0,24).map(s=>({type:'draft',title:str(s?.title)||str(s?.label)||str(s?.skillId)||'Навык',
      text:str(s?.summary)||str(s?.text)||str(s?.opener)}));
    if(kind==='BRIEFING')return {type:'draft',title:'Сводка',text:[str(d.mail?.text),
      ...array(d.calendar).map(e=>str(e?.title)),d.weather?.now!=null?[str(d.weather.city),d.weather.now+'°',str(d.weather.text)].join(' '):'',
      ...array(d.stocks).map(s=>str(s?.ticker)+' '+(s?.price??'—'))].filter(Boolean).join('\n')};
    return fallback();
  }
  function mail(text) {
    const incoming=text.startsWith('📧 Письмо');
    const source=text.replace(/^📧 Письмо[^\n]*\n/,'');
    const head=source.match(/^((?:(?:От|Кому|Копия|Тема|From|To|Cc|Subject):[^\n]*\n)+)\n([\s\S]+)$/i);
    if(!head)return;
    const field=name=>head[1].match(new RegExp('^(?:'+name+'):[ \\t]*(.*)$','im'))?.[1]?.trim()||'';
    if(!incoming && !field('Тема|Subject'))return;
    return {type:'mail',incoming,from:field('От|From'),to:field('Кому|To'),cc:field('Копия|Cc'),subject:field('Тема|Subject'),
      text:incoming?head[2].split(/\n— Спроси, что ответить|\nid: \S+\s*$/)[0].trim():head[2].trim()};
  }
  const marker=/^\s*__((?:SCHAI_[A-Z0-9_]+|SSHCMD|DATACHART|SKILLCHART|SKILLPLAN|SKILLS|BRIEFING|ACTCHIP))__:\s*(.*)$/;
  function partsFor(message) {
    const text=String(message.content||'');
    if(message.role!=='assistant')return [{type:'text',text}];
    const parts=[],buffer=[];
    function flush(){
      const raw=buffer.splice(0).join('\n');
      if(raw.trim())parts.push(mail(raw.trim())||{type:'text',text:raw});
    }
    let fence=null;
    for(const line of text.replace(/\r\n?/g,'\n').split('\n')) {
      const delim=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if(delim||fence) {
        if(!fence) fence=delim[1];
        else if(delim && delim[1].startsWith(fence)&&!delim[2].trim()) fence=null;
        buffer.push(line);
        continue;
      }
      const extra=/\[(SHOP_CARDS|OZON_CARDS|RUTUBE_SEARCH|YAMUSIC_SEARCH):([^\]]+)\]/g;
      if(!line.includes(String.fromCharCode(96)) && extra.test(line) && !marker.test(line)){
        extra.lastIndex=0;
        let last=0;
        for(const hit of line.matchAll(extra)){
          buffer.push(line.slice(last,hit.index));
          flush();
          try {
            if(hit[1].endsWith('_SEARCH'))parts.push({type:'search',service:hit[1],text:hit[2].trim()});
            else {
              const items=array(decode(hit[2])).filter(i=>i && typeof i.name==='string').slice(0,24);
              parts.push(items.length?{type:'shop',items,text:items.map(i=>i.name).join(', ')}:fallback());
            }
          }catch{parts.push(fallback());}
          last=hit.index+hit[0].length;
        }
        buffer.push(line.slice(last));
        continue;
      }
      const m=line.match(marker);
      if(m) {
        flush();
        try {
          const piece=card(m[1],m[2].trim());
          if(Array.isArray(piece))parts.push(...piece);else parts.push(piece);
        } catch { if(m[1]!=='SCHAI_TOOLRESULT')parts.push(fallback()); }
      } else buffer.push(line);
    }
    flush();
    return parts;
  }
  function summary(p) {
    if(p.type==='plan')return [p.title,...p.steps.map(s=>s.label),p.summary].join('\n');
    if(p.type==='mail')return [p.from,p.to,p.subject,p.text].filter(Boolean).join('\n');
    if(p.type==='chart')return [p.title,JSON.stringify(p.chart).slice(0,5000)].join('\n');
    return [p.title,p.command,p.text].filter(Boolean).join('\n');
  }
  const api={partsFor,summary,decode,mail};
  if(typeof module!=='undefined' && module.exports)module.exports=api;
  else window.SchaiParts=api;
})();
