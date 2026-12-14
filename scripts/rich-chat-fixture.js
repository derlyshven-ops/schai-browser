'use strict';
const assert=require('node:assert/strict');
const {displayChat}=require('../electron/agent/cloud-format');
const sample=[
  '### Сводка по проектам',
  '| Проект | Готово | Статус |','|---|---:|---|','| [Schai](https://schai.ru) | 12 | **Проверено** |','| Desktop | 7 | В работе |','',
  '__SCHAI_MAILCARD__:'+JSON.stringify({to:'team@example.org',subject:'Релиз Schai',text:'Коллеги, добрый день!\n\nПроверьте, пожалуйста, [сборку](https://browser.schai.ru/).'}),
  '~~~js','const sum = (a, b) => a + b;','~~~','',
].join('\n');
module.exports=async function({agent}){
  const parts=displayChat({messages:[{role:'assistant',content:sample}]}).messages[0].parts;
  const checks=await agent('('+function(sample,parts){
    const result=[];
    const test=document.createElement('div');
    const render=text=>window.SchaiMarkdown.render(test,text);
    render(sample);
    const saved=test.innerHTML;
    test.replaceChildren();
    for(const part of parts)window.SchaiMarkdown.renderPart(test,part);
    result.push(saved===test.innerHTML,test.querySelector('tbody strong')?.textContent==='Проверено',
      test.querySelectorAll('a').length===2,test.querySelector('.syn-word')?.textContent==='const',
      test.querySelector('.mail-field input')?.value==='team@example.org');
    const edit=test.querySelector('.rich-mail button');
    edit.click();
    const editor=test.querySelector('textarea');
    editor.value='Правка письма';
    edit.click();
    result.push(test.querySelector('.rich-mail .rich-body').textContent==='Правка письма');
    render('A | B\n1 | 2\n\n- [x] Готово\n\n> Текст\n\n<iframe src="file:///"></iframe>\n\n[Нет](javascript:alert(1)) ![Фото](https://example.org/img.png)');
    result.push(test.querySelectorAll('td').length===2,!!test.querySelector('input:checked'),!!test.querySelector('blockquote'),
      !test.querySelector('script,iframe,img,a[href^="javascript:"]'),!!test.querySelector('.rich-media button'));
    render('__DATACHART__:{"type":"bar","labels":["Янв","Фев"],"series":[{"name":"Рост","values":[-5,2]}]}');
    result.push(test.querySelectorAll('svg rect').length===2,test.querySelectorAll('details tbody tr').length===2);
    render('~~~json\n{"name":"Schai"}\n~~~');
    result.push(test.querySelector('pre')?.textContent==='{"name":"Schai"}');
    if (typeof renderMessage === 'function' && typeof clearTranscript === 'function' && typeof els !== 'undefined' && els.transcript) {
      clearTranscript();
      for (const code of [0,28]) {
        renderMessage({type:'tool_start',tool:'ssh_exec',label:'SSH'});
        renderMessage({type:'tool_result',tool:'ssh_exec',ok:true,content:'SSH exit='+code+'\nprobe'});
      }
      const states=[...els.transcript.querySelectorAll('.state')].map(el=>el.textContent);
      clearTranscript();
      if(states.join(',')!=='готово,ошибка') throw Error('Unexpected SSH states '+states.join(','));
    }
    return result;
  }.toString()+')('+JSON.stringify(sample)+','+JSON.stringify(parts)+')');
  assert.deepEqual(checks,Array(14).fill(true));
  console.log('PASS rich chat local and cloud rendering, mail, tables, code, charts, links');
};
module.exports.sample=sample;
