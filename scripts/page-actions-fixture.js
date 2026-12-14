'use strict';
const assert=require('node:assert/strict');

function createScenario() {
  let count=0;
  const html='<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="style-src-elem &apos;none&apos;"><title>Form</title>'+
    '<input aria-label="Имя"><select aria-label="Город"><option>Омск</option><option>Москва</option></select>'+
    '<label><input type="checkbox">Новости</label><textarea placeholder="Комментарий"></textarea>'+
    '<button onmouseover="document.body.dataset.over=1;window.overlaySize=document.getElementById(&apos;schai-agent-overlay&apos;)?.shadowRoot?.querySelector(&apos;.cursor svg&apos;)?.getBoundingClientRect().width" onclick="event.preventDefault()">Справка</button>'+
    '<button onclick="history.pushState({}, \'\', \'/state\')">Шаг</button>'+
    '<a target="_blank" href="/popup">Сведения</a><div style="height:2400px"></div>'+
    '<script>window.keys=[];addEventListener("keydown",e=>keys.push(e.key))</script>';
  const reply=(messages)=>{
    if(messages.length===1)return 'OK';
    const body=messages.at(-1).content;
    const ref=label=>{
      const hits=[...body.matchAll(/"(e\d+) ([^"\n]*)"/g)].filter(m=>m[2].includes(label));
      assert(hits.length,'no '+label+' in '+body.slice(-750));
      return hits.at(-1)[1];
    };
    const call=(name,args)=>'<tool_call>'+JSON.stringify({name,arguments:args})+'</tool_call>';
    const act=(action,args={})=>call('browser_control',{action,...args});
    assert(!body.includes('<tool_result name="browser_control"') || !body.includes('{"error":'),body.slice(0,200));
    switch(count++){
      case 0:return call('browser_fill',{fields:[{ref:ref('Имя'),value:'Анна'},{ref:ref('Город'),value:'Москва'},{ref:ref('Новости'),value:true}]});
      case 1:return call('browser_type',{ref:ref('Комментарий'),text:'Тест 42'});
      case 2:return act('key',{key:'Escape'});
      case 3:return act('hover',{ref:ref('Справка')});
      case 4:return act('scroll',{dy:540});
      case 5:assert.match(body,/"scrollY":[1-9]/);return call('browser_click',{ref:ref('Шаг')});
      case 6:assert.match(body,/\/state/);return act('back');
      case 7:assert.match(body,/\/form/);return act('forward');
      case 8:assert.match(body,/\/state/);return call('browser_click',{ref:ref('Сведения')});
      case 9:{
        const popup=body.match(/"openedTabs":\[\{"id":"([^"]+)"/);
        if(!popup)return call('browser_tabs',{});
        count++;
        return call('browser_switch',{tabId:popup[1]});
      }
      case 10:{
        const tabs=JSON.parse(body.split('\n')[1]).tabs;
        const popup=tabs.find(t=>t.url.endsWith('/popup'));
        assert(popup,'popup missing');
        return call('browser_switch',{tabId:popup.id});
      }
      case 11:assert.match(body,/Новая страница/);return act('reload');
      case 12:assert.match(body,/Новая страница/);return 'Форма проверена.';
      default:throw Error('extra step');
    }
  };
  async function exercise({agent,shell,page,address,sleep}){
    const origin=new URL(address).origin, js=JSON.stringify;
    await shell('window.schai.createTab('+js(origin+'/form')+')');
    const tab=await page('/form');
    await shell('window.schai.openSystemAgent()');await sleep(500);
    await agent('window.schaiSystem.newConversation().then(c=>{activeId=c.id;return true})');
    const id=await agent('window.schaiSystem.listTabs().then(a=>a.find(t=>t.url.endsWith("/form")).id)');
    await agent('window.schaiSystem.ask('+js({text:'На этой странице заполни форму и проверь переходы, затем открой сведения.',tabId:id})+')');
    assert.equal(count,13);
    assert.deepEqual(await tab('[document.querySelector("input").value,document.querySelector("select").value,document.querySelectorAll("input")[1].checked,document.querySelector("textarea").value,keys.includes("Escape"),document.body.dataset.over]'),['Анна','Москва',true,'Тест 42',true,'1']);
    assert(Math.abs((await tab('window.overlaySize'))-28)<0.05,'Agent cursor must remain 28px on a strict page');
    console.log('PASS bounded cursor under strict style policy');
    console.log('PASS browser fill, select, checkbox, typing, key, hover, scroll, back, forward, popup, switch and reload');
  }
  return {exercise,reply,html,popup:'<!doctype html><meta charset=utf-8><title>Новая страница</title><h1>Новая страница</h1>'};
}
module.exports={createScenario};
