'use strict';
(()=>{
  const {add,frame,button,copyButton,markdown,table,link,media,urlOf}=window.SchaiMarkdown;

  function mail(parent,part){
    const {box,head}=frame(parent,part.incoming?'Входящее письмо':'Черновик письма','rich-mail');
    const fields=add(box,'div','mail-fields');
    const inputs={};
    const draft={...part};
    for(const [key,label] of Object.entries({from:'От',to:'Кому',cc:'Копия',subject:'Тема'})){
      if(!draft[key] && (key==='from'||part.incoming))continue;
      const row=add(fields,'label','mail-field');
      add(row,'span','',label);
      const input=inputs[key]=add(row,'input');
      input.value=draft[key]||'';
      input.readOnly=true;
      row.hidden=!input.value;
    }
    const body=add(box,'div','rich-body');
    const editor=add(box,'textarea','mail-editor');
    editor.setAttribute('aria-label','Текст черновика');
    editor.value=part.text||'';
    editor.hidden=true;
    const show=()=>{body.replaceChildren(); markdown(body,editor.value);};
    show();
    if(!part.incoming)button(head,'Изменить',btn=>{
      const editing=editor.hidden;
      for(const [key,input] of Object.entries(inputs)){
        if(key==='from')continue;
        input.readOnly=!editing;
        input.parentNode.hidden=!editing&&!input.value;
      }
      editor.hidden=!editing;
      body.hidden=editing;
      btn.textContent=editing?'Просмотр':'Изменить';
      if(editing)editor.focus();else show();
    }).title='Изменения доступны до закрытия чата';
    copyButton(head,()=>editor.value,'Копировать текст');
    if(!part.incoming)copyButton(head,()=>[...Object.values(inputs).filter(i=>i.value)
      .map(i=>i.previousElementSibling.textContent+': '+i.value),'',editor.value].join('\n'),'Письмо целиком');
  }
  function shop(parent,part){
    const list=add(parent,'div','rich-products');
    for(const item of part.items){
      const {box,head}=frame(list,String(item.store||'Товар'));
      if(Number.isFinite(item.priceRub))add(head,'strong','',item.priceRub.toLocaleString('ru')+' ₽');
      const body=add(box,'div','rich-body');
      link(body,item.url,item.name);
      if(item.snippet)add(body,'p','',item.snippet);
      if(item.rating)add(body,'small','','★ '+item.rating);
      if(urlOf(item.image))media(body,'image',item.image,'Фото');
    }
  }
  function search(parent,part){
    const music=part.service==='YAMUSIC_SEARCH';
    const base=music?'https://music.yandex.ru/search?text=':'https://rutube.ru/search/?query=';
    link(add(parent,'p'),base+encodeURIComponent(part.text),(music?'Яндекс Музыка':'RUTUBE')+' · '+part.text+' ↗');
  }
  function chart(parent,part){
    const d=part.chart;
    const labels=Array.isArray(d.labels)?d.labels.slice(0,1000).map(v=>String(v??'')):[];
    const sets=Array.isArray(d.series)?d.series.filter(s=>Array.isArray(s?.values)).slice(0,12):[];
    const {box,head}=frame(parent,part.title,'rich-chart');
    const all=sets.flatMap(s=>s.values.slice(0,labels.length).filter(Number.isFinite));
    if(!all.length)return add(box,'p','rich-body','Нет числовых данных');
    if(d.unit)add(head,'small','',d.unit);
    const colors=['#9082ff','#28b39e','#ed8651','#458ee2','#dd6192','#ad952c'];
    const color=i=>colors[i%colors.length];
    const svg=(p,tag,attrs={})=>{
      const e=document.createElementNS('http://www.w3.org/2000/svg',tag);
      for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);
      p.append(e);
      return e;
    };
    const root=svg(box,'svg',{viewBox:'0 0 600 224',role:'img','aria-label':part.title});
    const label=(x,y,text,anchor='middle')=>{
      svg(root,'text',{x,y,fill:'currentColor','font-size':13,'text-anchor':anchor}).textContent=text;
    };
    const legend=add(box,'div','rich-legend');
    function key(i,name){const item=add(legend,'span');add(item,'b','','● ').style.color=color(i);item.append(name);}
    const fmt=n=>n.toLocaleString('ru',{maximumSignificantDigits:5});
    const pie=d.type==='pie' && sets.length===1 && all.every(n=>n>=0) && all.some(n=>n>0);
    if(pie){
      const total=all.reduce((a,b)=>a+b,0);
      let start=0;
      labels.forEach((name,i)=>{
        const v=sets[0].values[i];
        if(!(Number.isFinite(v)&&v>0))return;
        const pct=v*100/total;
        svg(root,'circle',{cx:300,cy:112,r:84,fill:'none',stroke:color(i),'stroke-width':36,
          pathLength:100,'stroke-dasharray':pct+' '+(100-pct),'stroke-dashoffset':-start,transform:'rotate(-90 300 112)'});
        key(i,name+' · '+fmt(pct)+'%');
        start+=pct;
      });
      label(300,116,fmt(total));
    }else{
      const high=Math.max(0,...all),low=Math.min(0,...all);
      const y=n=>185-(n-low)*166/(high-low||1);
      const width=508/labels.length,x=i=>74+(i+.5)*width;
      for(let k=0;k<=4;k++){
        const v=low+(high-low||1)*k/4;
        svg(root,'path',{d:'M70 '+y(v)+'h515',stroke:'currentColor',opacity:.13});
        label(63,y(v)+4,fmt(v),'end');
      }
      labels.forEach((v,i)=>{if(i%Math.ceil(labels.length/6)===0)label(x(i),209,v.slice(0,9));});
      sets.forEach(({name,values},j)=>{
        key(j,String(name||'Ряд '+(j+1)));
        let line='';
        labels.forEach((_,i)=>{
          const n=values[i];
          if(!Number.isFinite(n)){line+=' ';return;}
          if(d.type==='bar'){
            const w=width*.76/sets.length;
            svg(root,'rect',{x:x(i)-width*.38+w*j,y:Math.min(y(0),y(n)),width:w*.92,height:Math.abs(y(0)-y(n)),fill:color(j)});
          }else{
            line+=(!i||!Number.isFinite(values[i-1])?'M':'L')+x(i)+' '+y(n);
            if(labels.length<50)svg(root,'circle',{cx:x(i),cy:y(n),r:3,fill:color(j)});
          }
        });
        if(line.trim()){
          if(d.type==='area')for(const segment of line.split('M').slice(1)){
            const points=segment.trim().split('L');
            svg(root,'path',{d:'M'+segment+'L'+points.at(-1).split(' ')[0]+' '+y(0)+'L'+points[0].split(' ')[0]+' '+y(0)+'Z',fill:color(j),opacity:.14});
          }
          svg(root,'path',{d:line,fill:'none',stroke:color(j),'stroke-width':2.5});
        }
      });
    }
    const details=add(box,'details','rich-body');
    add(details,'summary','',d.labels.length>labels.length||d.series.length>sets.length?'Данные графика (показана часть)':'Данные графика');
    const data=table(details);
    const row=add(add(data,'thead'),'tr');
    for(const name of ['Метка',...sets.map(s=>s.name||'Значение')])add(row,'th','',name);
    const body=add(data,'tbody');
    labels.forEach((name,i)=>{
      const tr=add(body,'tr');
      add(tr,'td','',name);
      for(const s of sets)add(tr,'td','numeric',Number.isFinite(s.values[i])?s.values[i]:'—');
    });
    if(urlOf(d.googleUrl))link(details,d.googleUrl,'Источник ↗');
    else if(typeof d.source==='string')add(details,'small','',d.source);
  }
  window.RichCards={mail,shop,search,chart};
})();
