'use strict';

(() => {
  const $=id=>document.getElementById(id);
  const api=window.schaiSystem;
  const dialog=$('modelSources');
  const groups=$('sourceGroups');
  const launcher=$('sourceButton');
  const status=$('sourceNotice');

  let changing=false;
  const category=id=>id?.startsWith('subscription:') ? id.split(':')[1] : ({'external-api':'api','schai-cursor':'cursor',delegat:'team'})[id] || 'schai';
  const titles={schai:'Schai',api:'Свой API',cursor:'Cursor',team:'Организация',codex:'ChatGPT',claude:'Claude'};
  function sync(models,id) {
    const source=category(id);
    const item=models.find(m=>m.id===id);
    const label=source==='api' ? item?.description : item?.label;
    launcher.dataset.source=source;
    const name=source==='api' ? item?.label?.replace(/^Свой API · /,'') : '';
    $('sourceName').textContent=name ? 'API · '+name : titles[source];
    $('sourceModel').textContent=label || id;
    $('sourceName').hidden=source==='schai' && label?.startsWith('Schai');
    const personal=item?.kind==='subscription';
    const tokens=$('statusTokens');
    if(tokens) tokens.textContent=personal||source==='api' ? item?.priceLabel : $('billingTokensText')?.textContent || '';
    $('openTariffsBtn')?.toggleAttribute('hidden',personal||source==='api');
    $('billingTokens')?.toggleAttribute('hidden',personal||source==='api');
    launcher.title=[item?.label,item?.priceLabel,item?.description].filter(Boolean).join(' · ');
    $('statusModel')?.replaceChildren(personal ? titles[source]+' · '+label : item?.label || id);
  }
  function section(source,hint) {
    const block=document.createElement('section');
    block.dataset.source=source;
    const title=document.createElement('h3');
    title.textContent=titles[source];
    const note=document.createElement('small');
    note.textContent=hint;
    block.append(title,note);
    groups.append(block);
    return block;
  }
  function row(block,name,detail,selected,action) {
    const button=document.createElement('button');
    button.type='button';
    button.setAttribute('aria-pressed',String(!!selected));
    const label=document.createElement('span');
    label.textContent=name;
    const note=document.createElement('small');
    note.textContent=detail;
    button.append(label,note);
    button.onclick=async()=>{
      if (changing) return;
      changing=true;
      status.textContent='';
      groups.inert=true;
      try {
        await action();
        dialog.close();
      } catch (error) {
        status.textContent=error.message.replace(/^.*?Error: /,'');
      } finally {
        groups.inert=false;
        changing=false;
      }
    };
    block.append(button);
    return button;
  }
  async function choose(id,provider) {
    if (busy && runInFlight) throw Error('Дождитесь ответа или остановите текущую задачу.');
    if (provider) await api.changeExternalProvider({action:'select',id:provider.id,activate:true});
    else await api.setModel(id);
    await refreshProviderControls();
    requestAnimationFrame(()=>document.getElementById('composerInput')?.focus());
  }
  async function render() {
    groups.replaceChildren();
    status.textContent='Загружаем доступные модели…';
    const [cfg,ready]=await Promise.all([api.getConfig(),api.clientStatus()]);
    if (!dialog.open) return;
    status.textContent='';
    sync(cfg.models,cfg.model);
    const models=cfg.models.filter(m=>!m.modality || m.modality==='chat');
    const local=section('schai','Токены вашего тарифа Schai');
    for (const model of models.filter(m=>category(m.id)==='schai')) {
      const option=row(local,model.label,model.priceLabel,cfg.model===model.id,()=>choose(model.id));
      option.dataset.model=model.id;
      option.title=model.description || model.label;
    }
    for (const [id,name] of [['codex','Codex'],['claude','Claude Code']]) {
      const block=section(id,'Личный аккаунт · через '+name);
      for(const m of models.filter(m=>m.client===id)) {
        const option=row(block,m.label,m.model?'':'По умолчанию',cfg.model===m.id,()=>choose(m.id));
        option.dataset.model=m.id;
      }
      const settings=row(block,ready[id]?'Мой аккаунт':'Установить клиент','',false,()=>{
        dialog.close();
        $('clientsOpen').click();
      });
      settings.className='manageAccount';
      block.insertBefore(settings,block.querySelector('button'));
    }
    api.clientStatus(true).then(accounts=>{
      for (const id of ['codex','claude']) {
        const el=groups.querySelector('[data-source="'+id+'"] .manageAccount span');
        if(el) el.textContent=({ready:'✓ Аккаунт подключён',login:'Войти в аккаунт',install:'Установить клиент'})[accounts[id]];
      }
    }).catch(()=>{});
    const external=section('api','Оплата у выбранного провайдера');
    for (const provider of cfg.externalProviders || []) {
      const selected=cfg.model==='external-api' && cfg.externalProvider?.id===provider.id;
      const button=row(external,provider.model,provider.name,selected,()=>choose('external-api',provider));
      button.dataset.provider=provider.id;
    }
    row(external,'＋ Добавить подключение','',false,async()=>{
      await refreshSetup();
      providerSelect.value='new';
      providerSelect.dispatchEvent(new Event('change'));
      setDrawerOpen(true);
      dialog.close();
      providerPreset.scrollIntoView({block:'center'});
      providerPreset.focus();
    });
    for (const m of models.filter(m=>['cursor','team'].includes(category(m.id)))) {
      row(section(category(m.id),m.priceLabel),m.label,'',m.id===cfg.model,()=>choose(m.id));
    }
  }
  async function open(source) {
    dialog.showModal();
    try {
      await render();
      if(source) groups.querySelector('[data-source="'+source+'"] button')?.focus();
    } catch(e) { status.textContent=e.message; }
  }
  launcher.onclick=()=>open();
  $('sourcesClose').onclick=()=>dialog.close();
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  window.SchaiModelSources={sync,open,switching:()=>changing};
})();
