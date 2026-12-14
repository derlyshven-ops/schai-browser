'use strict';
(()=>{
const md=window.markdownit({html:false,linkify:true,breaks:true,maxNesting:40});
const {partsFor}=window.SchaiParts;
function add(parent,tag,cls,text) {
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  if(parent)parent.append(el);
  return el;
}
function button(parent,label,handler) {
  const el=add(parent,'button','rich-action',label);
  el.type='button';
  el.onclick=e=>{e.stopPropagation();handler(el);};
  return el;
}
function copyButton(parent,get,label='Копировать') {
  return button(parent,label,async el=>{
    try { await navigator.clipboard.writeText(get()); el.textContent='Скопировано ✓'; }
    catch { el.textContent='Нет доступа к буферу'; }
    setTimeout(()=>{el.textContent=label;},1800);
  });
}
function frame(parent,title,cls=''){
  const box=add(parent,'section','rich-card '+cls);
  const head=add(box,'header','rich-header');
  add(head,'strong','',title);
  return {box,head};
}
function urlOf(raw) {
  try {
    const u=new URL(raw);
    if(['https:','http:'].includes(u.protocol) && !u.username && !u.password)return u.href;
  } catch {}
}
function openSafeUrl(value) {
  const url=urlOf(value);
  if(!url)return;
  if(window.schaiSystem?.openInBrowser)void window.schaiSystem.openInBrowser({url});
  else void window.schai?.createTab(url);
}
function link(parent,href,text) {
  const url=urlOf(href);
  if(!url && /^mailto:[^?\s@]+@[^?\s@]+/i.test(href)) {
    const address=href.slice(7).split('?')[0];
    const btn=button(parent,text??address,()=>{
      let draft=btn.nextElementSibling;
      if(draft?.classList.contains('mail-inline'))return draft.remove();
      draft=add(null,'div','mail-inline');
      btn.after(draft);
      window.RichCards.mail(draft,{to:address});
    });
    btn.classList.add('msg-link');
    btn.title='Подготовить письмо для '+address;
    return btn;
  }
  if(!url)return add(parent,'span','',text);
  const a=add(parent,'a','msg-link',text);
  a.href=url;
  a.title=url;
  a.rel='noreferrer noopener';
  a.onclick=e=>{e.preventDefault();e.stopPropagation();openSafeUrl(url);};
  a.onauxclick=e=>{e.preventDefault();if(e.button===1)openSafeUrl(url);};
  return a;
}
function media(parent,kind,raw,title) {
  const url=urlOf(raw);
  if(!url)return add(parent,'span','',title||'Файл недоступен');
  const type=({image:'img',video:'video',audio:'audio'})[kind];
  const box=add(parent,'span','rich-media');
  const label=title||({image:'Изображение',video:'Видео',audio:'Аудио'})[kind];
  link(box,url,label);
  if(!type||!url.startsWith('https:'))return;
  // No remote requests (including mail tracking pixels) until explicit interaction.
  button(box,'Показать',btn=>{
    btn.remove();
    const el=add(box,type,'msg-media');
    el.referrerPolicy='no-referrer';
    el.controls=true;
    el.alt=label;
    el.onerror=()=>{el.remove();add(box,'small','','Откройте файл по ссылке');};
    el.src=url;
  });
}
function mediaKind(href) {
  const path=String(href).split(/[?#]/)[0];
  if(/\.(?:png|jpe?g|gif|webp|avif)$|\/skills-images\//i.test(path))return 'image';
  if(/\.(?:mp4|webm|mov)$|\/skills-videos\//i.test(path))return 'video';
  if(/\.(?:mp3|m4a|ogg|wav|flac)$/i.test(path))return 'audio';
}
function codeBlock(parent,language,raw,pending=false) {
  const code=raw.replace(/\n$/,'');
  const names={js:'JavaScript',ts:'TypeScript',jsx:'JSX',tsx:'TSX',py:'Python',sh:'Shell',html:'HTML',css:'CSS',json:'JSON',sql:'SQL',md:'Markdown',cpp:'C++',yaml:'YAML'};
  const title=Object.hasOwn(names,language)?names[language]:language||'Код';
  const {box,head}=frame(parent,title,'rich-code');
  if(!pending)copyButton(head,()=>code);
  const node=add(add(box,'pre'),'code');
  node.dataset.lang=language;
  if(!language||pending||code.length>50000){node.textContent=code;return;}
  let last=0;
  const re=/(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\b(?:const|let|var|return|if|else|for|def|function|class|import|from|export|async|await|try|throw|while|select|where|order|by|as|true|false|null|none)\b)|(\b\d+(?:\.\d+)?\b)/gi;
  for(const m of code.matchAll(re)){
    node.append(code.slice(last,m.index));
    add(node,'span',m[1]?'syn-comment':m[2]?'syn-string':m[3]?'syn-word':'syn-number',m[0]);
    last=m.index+m[0].length;
  }
  node.append(code.slice(last));
}
function table(parent) {
  const {box,head}=frame(parent,'Таблица','rich-table');
  const wrap=add(box,'div','md-table-wrap');
  wrap.tabIndex=0;
  const el=add(wrap,'table','md-table');
  copyButton(head,()=>Array.from(el.rows,r=>Array.from(r.cells,c=>{
    const value=c.textContent.replace(/[\t\r\n]+/g,' ');
    return /^\s*[=+@-]/.test(value)&&!/^[-+]\d+(?:[.,]\d+)?$/.test(value)?"'"+value:value;
  }).join('\t')).join('\n'));
  return el;
}
function prepare(text) {
  const lines=text.split('\n');
  let fence='',inTable=false;
  const result=[];
  // Schai web also accepts two pipe rows without a markdown separator.
  const cells=line=>line?.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/)||[];
  const sep=line=>line && line.includes('-') && /^[\s:|\-]+$/.test(line);
  const escapePipes=line=>line.replace(/`[^`]+`/g,s=>s.replace(/(?<!\\)\|/g,'\\|'));
  for(let i=0;i<lines.length;i++){
    let line=lines[i];
    const mark=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(mark||fence){
      if(!fence)fence=mark[1];else if(mark&&mark[1].startsWith(fence)&&!mark[2].trim())fence='';
      inTable=false;
      result.push(line);
      continue;
    }
    line=line.replace(/^(\s*)•\s+/,'$1- ');
    if(!line.includes('|'))inTable=false;
    if(line.includes('|') && !/^(?: {4}|\t)/.test(line)) {
      const row=escapePipes(line);
      const next=escapePipes(lines[i+1]||'');
      const n=cells(row).length;
      if(!inTable && n>=2 && n<=60 && !sep(row) && cells(next).length===n &&
         (sep(next)|| (cells(next).filter(v=>v.trim()).length>1 && !row.includes('||') && !next.includes('||')))) {
        if(result.at(-1)?.trim())result.push('');
        result.push(row);
        if(!sep(next))result.push('|'+Array(n).fill('---').join('|')+'|');
        inTable=true;
        continue;
      }
      if(inTable)line=row;
    }
    result.push(line);
  }
  return result.join('\n');
}
function markdown(parent,text,streaming=false){
  const tokens=md.parse(prepare(text),{});
  // Create only known DOM tags. No raw HTML, markup handlers or arbitrary attributes.
  const stack=[parent];
  const walk=tokens=>{
    for(const t of tokens) {
      const top=stack.at(-1);
      if(t.hidden)continue;
      if(t.type==='inline'){walk(t.children);continue;}
      if(t.type==='fence'||t.type==='code_block'){
        if(/^(email|mail)$/i.test(t.info.trim())){
          const draft=window.SchaiParts.mail(t.content.trim());
          if(draft){window.RichCards.mail(top,draft);continue;}
        }
        codeBlock(top,t.info.trim().split(/\s+/)[0],t.content,streaming);
        continue;
      }
      if(t.type==='text'){
        if(top.tagName==='LI' && !top.childNodes.length && /^\[[ xX]\] /.test(t.content)){
          const check=add(top,'input','rich-check');check.type='checkbox';check.disabled=true;check.checked=t.content[1]!==' ';
          top.append(t.content.slice(4));
        }else top.append(t.content);
        continue;
      }
      if(t.type==='code_inline'){add(top,'code','',t.content);continue;}
      if(t.type==='image'){media(top,'image',t.attrGet('src'),t.content);continue;}
      if(t.type==='hardbreak'||t.type==='softbreak'){add(top,'br');continue;}
      if(t.type==='hr'){add(top,'hr');continue;}
      if(t.nesting===-1){
        const closed=stack.pop();
        if(closed.tagName==='TD' && !closed.style.textAlign && /^[−+-]?[\d\s.,]+\s*(?:%|₽|шт|мин|сек|мс)?$/i.test(closed.textContent))closed.classList.add('numeric');
        if(closed.tagName==='A'){
          const kind=mediaKind(closed.href);
          if(kind) {const p=closed.parentNode;closed.remove();media(p,kind,closed.href,closed.textContent);}
        }
      }else if(t.nesting===1){
        let el;
        if(t.type==='link_open')el=link(top,t.attrGet('href'),'');
        else if(t.tag==='table')el=table(top);
        else if(/^(?:h[1-6]|p|strong|em|s|ul|ol|li|blockquote|thead|tbody|tr|th|td)$/.test(t.tag))el=add(top,t.tag);
        else el=add(top,'span');
        if(t.tag==='ol' && t.attrGet('start'))el.start=Number(t.attrGet('start'));
        if(t.tag==='th'||t.tag==='td'){
          const align=t.attrGet('style')?.match(/^text-align:(left|center|right)$/)?.[1];
          if(align)el.style.textAlign=align;
          if(t.tag==='th')el.scope='col';
        }
        stack.push(el);
      }
    }
  };
  walk(tokens);
}
function renderPart(el,part,{streaming=false}={}) {
  el.classList.add('md','msg-md');
  if(part.type==='hidden')return;
  if(part.type==='text') {
    const text=part.text;
    if(/^\s*[{[]/.test(text)){
      try{JSON.parse(text);return codeBlock(el,'json',text,streaming);}catch{}
    }
    if(/^\s*<(?:html|head|!doctype|div|style|section|main|body)\b/i.test(text))return codeBlock(el,'html',text,streaming);
    return markdown(el,text,streaming);
  }
  if(part.type==='media')return media(el,part.kind,part.url);
  if(part.type==='mail')return window.RichCards.mail(el,part);
  if(part.type==='chart')return window.RichCards.chart(el,part);
  if(part.type==='shop')return window.RichCards.shop(el,part);
  if(part.type==='search')return window.RichCards.search(el,part);
  const {box,head}=frame(el,part.title);
  if(part.type==='plan'){
    add(head,'small','',part.status+' · '+part.steps.filter(s=>s.status==='done').length+'/'+part.steps.length);
    const list=add(box,'ol','rich-list');
    const states={done:'✓',pending:'○',running:'◉',failed:'×',skipped:'–'};
    for(const step of part.steps){
      const li=add(list,'li',step.status);
      add(li,'span','',states[step.status]||'○');
      li.append(step.label);
      if(step.detail)add(li,'small','',step.detail);
    }
    if(part.summary)markdown(add(box,'div','rich-body'),part.summary);
    return;
  }
  if(part.type==='ssh'){
    add(head,'small','',part.status);
    codeBlock(box,'Shell',part.command);
    if(part.text)add(box,'pre','',part.text);
    return;
  }
  if(part.text)markdown(add(box,'div','rich-body'),part.text);
  if(part.type==='draft')copyButton(head,()=>part.text);
  if(part.type==='card')link(add(box,'footer','rich-body'),'https://schai.ru/persona-gpt','Открыть Schai.ru ↗');
}
function render(el,text,opts={}) {
  el.replaceChildren();
  for(const part of partsFor({role:'assistant',content:text}))renderPart(el,part,opts);
}
function usageFooter(usage, model) {
  if (!usage) return 'токены: —';
  const name = model?.label || 'Schai GPT';
  const price = model?.priceLabel || '';
  const classic = !model || model.id === 'schai-gpt';
  if (!usage.authed && (!usage.mode || usage.mode === 'unknown')) {
    return usage.label || 'Токены: войдите на schai.ru';
  }
  if (usage.mode === 'unlimited') {
    return classic ? `${name}: безлимит` : price ? `${name}: ${price}` : name;
  }
  if (usage.mode === 'empty') {
    return `${name}: токены закончились — пополните на schai.ru`;
  }
  const head = price ? `${name}: ${price}` : name;
  const rem = usage.remaining;
  if (rem != null && Number.isFinite(Number(rem))) {
    const n = Number(rem).toLocaleString('ru-RU');
    const until = String(usage.label || '').match(/до\s+(\S+)/)?.[1];
    if (usage.mode === 'paid') {
      return until ? `${head} · ${n} ток. до ${until}` : `${head} · ${n} ток.`;
    }
    return `${head} · осталось ${n} ток.`;
  }
  const rest = String(usage.label || '')
    .replace(/^Schai GPT:\s*/i, '')
    .replace(/^Токены:\s*/i, '');
  return rest && rest !== usage.label ? `${name}: ${rest}` : head;
}
window.SchaiMarkdown={render,renderPart,usageFooter,openSafeUrl,frame,button,copyButton,link,markdown,table,media,add,urlOf};
})();
