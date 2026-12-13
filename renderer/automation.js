'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const modal=$('automation'),box=$('autoContent'),notice=$('autoNotice');
  const api=input=>window.schaiSystem.automation(input);
  let pane,revision=0,timer,sort='cpu';
  function el(tag,text,parent=box){
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    parent.append(node);
    return node;
  }
  function button(title,parent,click) {
    const b=el('button',title,parent);
    b.type='button';
    b.onclick=async()=>{
      b.disabled=true;
      try {await click();}catch(e){error(e);} finally {b.disabled=false;}
    };
    return b;
  }
  function field(parent,type,label) {
    const input=el('input',null,parent);
    input.type=type;
    input.placeholder=label;
    input.setAttribute('aria-label',label);
    input.autocomplete='off';
    return input;
  }
  function error(e){notice.textContent=String(e.message||e).split('Error: ').at(-1);}
  const date=t=>new Date(t).toLocaleString('ru',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  async function change(input){
    await api(input);
    if(modal.open) await show(pane);
  }
  function check(parent,label,on){
    const wrap=el('label',null,parent);
    const input=field(wrap,'checkbox',label);
    input.checked=!!on;
    wrap.append(label);
    return input;
  }
  function jobs(state) {
    const panel=el('article');
    el('strong','Новый отчёт',panel);
    const prompt=el('textarea',null,panel);
    prompt.maxLength=2000;
    prompt.placeholder='Например, объясни, какие процессы сильнее всего нагружают компьютер';
    const row=el('div',null,panel);
    const repeat=el('select',null,row);
    for(const [value,label] of [['day','Ежедневно в'],['interval','Интервал в минутах']])el('option',label,repeat).value=value;
    const time=field(row,'time','Время запуска');
    time.value='09:00';
    const interval=field(row,'number','Минуты');
    interval.hidden=true;interval.min=5;interval.max=43200;interval.value=60;
    repeat.onchange=()=>{interval.hidden=repeat.value==='day';time.hidden=!interval.hidden;};
    const resources=check(panel,'Передавать модели имена процессов, PID и нагрузку');
    el('p','Задания используют выбранную модель, пока Schai открыт. Запросы могут быть платными. Результаты появятся здесь.',panel);
    button('Создать задание',panel,()=>change({action:'create',prompt:prompt.value,resources:resources.checked,
      ...interval.hidden?{daily:time.value}:{minutes:Number(interval.value)}})).className='primary';
    const head=el('div');
    el('strong','Мои задания · '+state.jobs.length,head);
    button('Обновить',head,()=>show(pane));
    for(const j of state.jobs){
      const card=el('article');
      el('strong',j.prompt,card);
      el('p',(j.daily?'Ежедневно в '+j.daily:'Каждые '+j.minutes+' мин.')+' · '+
        (j.running?'В работе':j.enabled?'Следующий запуск '+date(j.next):'На паузе'),card);
      if(j.answer) {
        const details=el('details',null,card);
        el('summary','Последний ответ · '+date(j.last),details);
        el('pre',j.answer,details);
      }
      const row=el('div',null,card);
      button('Запустить',row,()=>change({action:'run',id:j.id})).disabled=j.running;
      button(j.enabled?'Пауза':'Возобновить',row,()=>change({action:'toggle',id:j.id}));
      button('Удалить',row,()=>{if(confirm('Удалить задание и ответ?'))return change({action:'delete',id:j.id});});
    }
  }
  function skills(state) {
    const panel=el('article');
    const learn=check(panel,'Запоминать успешные последовательности действий',state.learning);
    el('p','Schai учитывает частоту использования инструментов в похожих задачах того же проекта. Сохраняются категория и названия инструментов. Подтверждения действий остаются в силе.',panel);
    learn.onchange=()=>change({action:'learn',enabled:learn.checked}).catch(error);
    const names={code:'Разработка',system:'Система',browser:'Браузер',git:'Git',document:'Документы'};
    for(const s of state.skills){
      const row=el('article');
      el('strong',names[s.topic]+' · '+s.count+' раз · '+date(s.last),row);
      el('p',s.tools.join(' → '),row);
      button('Забыть',row,()=>change({action:'forget',id:s.id}));
    }
    if(!state.skills.length) el('p','Здесь появятся последовательности из двух и более успешных действий.');
  }
  function bots(state){
    el('p','Бот отвечает только указанному пользователю в личном чате, пока Schai открыт. По умолчанию доступен только текстовый диалог.');
    button('Инструкция · Делегат, боты и расписание',box,()=>window.schaiSystem.openInBrowser({url:'https://browser.schai.ru/delegat.html'}));
    for (const kind of ['telegram','max']){
      const panel=el('article');
      el('strong',kind==='max'?'MAX':'Telegram',panel);
      const link=state.links.find(l=>l.kind===kind);
      if(link){
        el('p','ID '+link.user+' · '+link.status,panel);
        if(link.phone){
          el('strong','Работа с телефона включена до выхода из Schai',panel);
          el('p','Чат «'+link.phone.title+'» · /help — команды · /status — память ПК · /save — записать ответ в новый TXT в «Документы» · /stop — отменить задачу.',panel);
          if(link.phone.page)el('p','/page — снимок вкладки «'+link.phone.page+'»',panel);
          if(link.phone.file)el('p','/file — копия файла «'+link.phone.file+'»',panel);
          button('Выключить работу с телефона',panel,()=>change({action:'phoneOff',kind}));
        }else{
          el('strong','Работа с телефона',panel);
          el('p','До выхода из Schai этот ID сможет без запросов на ПК создавать отдельные чаты, проверять память и сохранять новые TXT в «Документы». Терминал и управление приложениями недоступны.',panel);
          const select=el('select',null,panel);
          select.setAttribute('aria-label','Снимок текста вкладки');
          el('option','Без страницы',select).value='';
          window.schaiSystem.listTabs().then(rows=>{
            for(const tab of rows){
              const option=el('option',tab.title+' · '+new URL(tab.url).hostname,select);
              option.value=tab.id;
              option.dataset.url=tab.url;
            }
          }).catch(()=>{});
          const file=check(panel,'Добавить TXT, MD или CSV с компьютера',false);
          el('p','По желанию выберите материалы без личных данных. Schai запомнит копию при включении. По команде /page или /file текст получит выбранная модель, ответ увидит владелец ID. До 16 000 символов.',panel);
          button('Включить для ID '+link.user,panel,()=>change({action:'phoneOn',kind,user:link.user,
            tabId:select.value,url:select.selectedOptions[0]?.dataset.url,pickFile:file.checked})).className='primary';
        }
        button('Отключить бота',panel,()=>change({action:'disconnect',kind}));
        continue;
      }
      const max=kind==='max';
      el('p',max?'1. В «MAX для бизнеса» откройте «Чат-боты» → настройки вашего бота и скопируйте токен.':
        '1. Напишите @BotFather в Telegram, отправьте /newbot и скопируйте токен нового бота. Используйте отдельного бота без вебхука.',panel);
      const token=field(panel,'password','Токен бота');
      el('p',max?'2. Укажите свой числовой ID из поля sender.user_id личного сообщения боту.':
        '2. Получите команду и отправьте её своему боту. Если знаете свой числовой ID, его можно ввести вручную.',panel);
      const pairing=el('div',null,panel);
      const user=field(panel,'text','Ваш числовой ID');
      user.inputMode='numeric';
      const url=max?field(panel,'url','https://домен/schai/max'):null;
      if(max){
        pairing.remove();
        const info=el('p','3. Нужен публичный HTTPS-адрес. Направьте запросы с /schai/max на http://127.0.0.1:18473/schai/max на этом компьютере. Сохраните заголовок X-Max-Bot-Api-Secret. Schai зарегистрирует вебхук при подключении.',panel);
        url.before(info);
      }else{
        const steps=el('div',null,pairing);
        const request=button('Получить код',pairing,async()=>{
          notice.textContent='';
          steps.replaceChildren();
          const value=token.value;
          const {command,username}=await api({action:'telegramCode',token:value});
          if(token.value!==value || !panel.isConnected)return;
          el('p','Отправьте @'+username+' в течение 5 минут. Никому больше не показывайте этот код.',steps);
          const copy=field(steps,'text','Команда для Telegram');
          copy.readOnly=true;
          copy.value=command;
          button('Скопировать',steps,()=>navigator.clipboard.writeText(command));
          button('Проверить код',steps,async()=>{
            const match=await api({action:'telegramCheck',token:value});
            if(token.value!==value || !panel.isConnected)return;
            user.value=match.user;
            steps.replaceChildren();
            el('p','ID найден. Проверьте его и нажмите «Подключить Telegram».',steps);
            notice.textContent='';
          });
        });
        pairing.prepend(request);
        token.oninput=()=>{steps.replaceChildren();user.value='';};
      }
      button(max?'Подключить MAX':'Подключить Telegram',panel,()=>change({action:'connect',kind,token:token.value,user:user.value,url:url?.value})).className='primary';
    }
  }
  async function monitor(n) {
    const stats=await api({action:'resources'});
    if(n!==revision || !modal.open)return;
    const pos=box.scrollTop;
    box.replaceChildren();
    const metrics=el('div');
    for(const [name,value] of [['ЦП',stats.cpu+'%'],['Свободно ОЗУ',stats.freeGB+' / '+stats.memoryGB+' ГБ'],['Свободно на диске',stats.diskFreeGB+' ГБ']]) {
      const card=el('article',null,metrics);el('small',name,card);el('strong',value,card);
    }
    const table=el('table');
    const header=el('tr',null,table);
    for(const [label,k] of [['Процесс','name'],['PID','pid'],['ЦП, %','cpu'],['ОЗУ, МБ','mb']]){
      button(label+(sort===k?' ↓':''),el('th',null,header),()=>{sort=k;return show(pane);});
    }
    for(const p of stats.rows.sort((a,b)=>sort==='name'?a.name.localeCompare(b.name):b[sort]-a[sort]).slice(0,100)){
      const row=el('tr',null,table);
      for(const t of [p.name+(p.hung?' · не отвечает':''),p.pid,p.cpu,p.mb])el('td',t,row);
    }
    box.scrollTop=pos;
    timer=setTimeout(()=>monitor(n).catch(error),3500);
  }
  async function show(next) {
    pane=next;
    const n=++revision;
    clearTimeout(timer);
    notice.textContent='';
    box.replaceChildren();
    for(const b of modal.querySelectorAll('[data-pane]'))b.setAttribute('aria-pressed',String(b.dataset.pane===next));
    try {
      if(pane==='monitor')return await monitor(n);
      const state=await api({action:'state'});
      if(revision===n)({jobs,skills,bots})[pane](state);
    } catch(e){error(e);}
  }
  for(const b of modal.querySelectorAll('[data-pane]'))b.onclick=()=>show(b.dataset.pane);
  for(const id of ['autoRail','automationOpen']) $(id).onclick=()=>{modal.showModal();void show('jobs');};
  $('setupBots').onclick=()=>{
    $('closeSetupBtn').click();
    modal.showModal();
    void show('bots');
  };
  $('autoClose').onclick=()=>modal.close();
  modal.onclose=()=>{clearTimeout(timer);++revision;box.replaceChildren();};
})();
