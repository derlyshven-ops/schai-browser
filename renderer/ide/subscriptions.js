'use strict';

(() => {
  const api = window.schaiSystem;
  const $ = id=>document.getElementById(id);
  const dialog = $('clients');
  const screen = $('clientScreen');
  const clients = {
    codex: ['ChatGPT · Codex','Выберите Sign in with ChatGPT. Доступ зависит от вашего плана ChatGPT.'],
    claude: ['Claude Code','Для работы по подписке выберите аккаунт Claude с доступом к Claude Code.'],
  };
  let active, busy=false;
  const sessions=new Map();
  function display(current) {
    active=current;
    for (const entry of sessions.values()) entry.container.hidden=entry!==current;
    layout(!!current);
    if (!current) return;
    $('clientWorkspace').textContent=current.session.cwd;
    $('clientsOpen').textContent='Вернуться · '+clients[current.id][0];
    fit();
    if (dialog.open) current.term.focus();
  }
  const notice = text=>{ $('clientNotice').textContent = text; };
  const disable = value=>{
    busy = value;
    for (const button of $('clientCards').querySelectorAll('button')) button.disabled=value;
  };
  function fit() {
    if (!dialog.open || !active || screen.clientWidth<100 || screen.clientHeight<40) return;
    active.fit.fit();
  }
  new ResizeObserver(fit).observe(screen);
  function layout(live) {
    dialog.classList.toggle('running',live);
    $('clientLive').hidden=!live;
    $('clientPicker').hidden=live;
    $('clientsTitle').textContent=live ? clients[active.id][0] : 'Мои подписки';
  }
  async function picker() {
    layout(false);
    const ready = await api.clientStatus();
    $('clientCards').replaceChildren();
    for (const [id,[name,hint]] of Object.entries(clients)) {
      const card=document.createElement('article');
      card.dataset.client=id;
      const title=document.createElement('strong');
      title.textContent=name;
      const info=document.createElement('span');
      info.textContent=hint;
      const buttons=document.createElement('footer');
      for (const mode of sessions.has(id) ? ['return'] : ready[id] ? ['start','resume'] : ['install']) {
        const button=document.createElement('button');
        button.className='btn-ghost';
        button.dataset.mode=mode;
        button.textContent={return:'Вернуться',start:'Открыть',resume:'История',install:'Установить'}[mode];
        button.onclick=()=>run(id,mode);
        buttons.append(button);
      }
      card.append(title,info,buttons);
      $('clientCards').append(card);
    }
  }
  function clear(message,current=active) {
    if (current) {
      sessions.delete(current.id);
      current.term.dispose();
      current.container.remove();
      if (active!==current) return;
    }
    active=null;
    $('clientsOpen').textContent='Мои подписки';
    layout(false);
    notice(message);
    if (dialog.open) void picker();
  }
  async function run(id,mode) {
    if (busy) return;
    if (sessions.has(id)) return display(sessions.get(id));
    if (active) return;
    disable(true);
    notice('');
    try {
      if (mode==='install') {
        notice('Загружаем и проверяем пакет '+clients[id][0]+'… Можно вернуться к чату.');
        await api.clientInstall(id);
        await picker();
        notice('Клиент установлен. Нажмите «Открыть», чтобы начать.');
        return;
      }
      notice('Запускаем '+clients[id][0]+'…');
      const session=await api.termCreate({client:id,mode});
      const term=new window.Terminal({fontSize:14,cursorBlink:true,scrollback:3000,
        fontFamily:'Menlo, Consolas, monospace',theme:{background:'#10141c',foreground:'#e3e9f2'}});
      const container=document.createElement('div');
      container.className='clientTerminal';
      screen.append(container);
      active={id,session,term,container,fit:new window.FitAddon.FitAddon()};
      sessions.set(id,active);
      layout(true);
      notice('');
      term.loadAddon(active.fit);
      term.open(container);
      display(active);
      term.onData(data=>api.termWrite(session.id,data).catch(()=>{}));
      term.onResize(({cols,rows})=>api.termResize(session.id,cols,rows).catch(()=>{}));
      term.attachCustomKeyEventHandler(e=>{
        if (e.key.toLowerCase()==='c' && (e.metaKey || e.ctrlKey) && term.hasSelection()) {
          if (e.type==='keydown') navigator.clipboard.writeText(term.getSelection()).catch(()=>notice('Скопируйте выделенный текст через меню «Правка».'));
          return false;
        }
        return true;
      });
      term.resize(100,26);
      if (session.initialOutput) term.write(session.initialOutput);
      fit();
      if (dialog.open) term.focus();
    } catch (error) {
      if (active) await api.termKill(active.session.id).catch(()=>{});
      clear(error.message.replace(/^Error invoking remote method .*?Error: /,''));
    } finally { disable(false); }
  }
  api.onClientProgress(({id,bytes,total})=>{
    if (busy && !active) notice('Загружаем '+clients[id][0]+' · '+Math.floor(bytes/1048576)+
      (total ? ' из '+Math.ceil(total/1048576) : '')+' МБ. Можно вернуться к чату.');
  });
  api.onTermEvent(event=>{
    const current=[...sessions.values()].find(s=>s.session.id===event.id);
    if (!current) return;
    if (event.type==='data') current.term.write(event.text);
    if (event.type==='exit') clear(event.code ? 'Клиент завершил работу с кодом '+event.code : 'Сеанс завершён.',current);
  });
  window.subscriptionClients={
    running:id=>sessions.has(id),
    open:async id=>{
      dialog.showModal();
      if (busy) return;
      if (sessions.has(id)) return display(sessions.get(id));
      display(null);
      $('clientsOpen').textContent='Мои подписки';
      await picker();
      if ((await api.clientStatus())[id]) await run(id,'start');
      else $('clientCards').querySelector('[data-client="'+id+'"] button')?.focus();
    }
  };
  $('clientStop').onclick=async()=>{
    const previous=active;
    if (!previous) return;
    await api.termKill(previous.session.id).catch(()=>{});
    if (active===previous) clear('Сеанс завершён.');
  };
  $('clientsOpen').onclick=async()=>{
    dialog.showModal();
    if (active) { fit(); active.term.focus(); }
    else if (!busy) await picker();
  };
  $('clientsBack').onclick=()=>dialog.close();
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  dialog.addEventListener('cancel',e=>{ if (active) e.preventDefault(); });
})();
