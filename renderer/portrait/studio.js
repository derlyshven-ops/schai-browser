import {FaceLandmarker} from './vendor/vision_bundle.mjs';
import {createPortrait} from './mesh.js';
import {parseMotion,poseAt,cameraPose} from './motion.js';

import {analyseSpeech,shapes} from './lips.js';

const ui=id=>document.getElementById(id);
const studio=window.studio, canvas=ui('face'), camera=ui('webcam');
const fx=[
  ['yaw','Поворот',-180,180],['pitch','Кивок',-90,90],['roll','Наклон',-180,180],
  ['smile','Улыбка',-1,1],['mouth','Открытие рта',0,1],['blink','Закрыть глаза',0,1],
  ['brow','Брови',-1,1],['lookX','Взгляд ↔',-1,1],['lookY','Взгляд ↕',-1,1],
];
const keysNear=t=>keys.find(k=>Math.abs(t-k.time)<.001);
const fmt=n=>n.toFixed(2).replace('.',',');
let original;
let keys=[], time=0, duration=5, model, portrait, busy=false, cancelled=false, playId=0, source, audioCtx;
const maxDuration=120;
let head=true, track=null, corrections=new Map();
let audio=null, stream=null, camId=0, capture=null, recorder=null, savedUrl;
function status(msg,error=false) { ui('status').textContent=msg; ui('status').classList.toggle('error',error); }
const listen=(id,fn)=>ui(id).addEventListener('click',async()=>{
  try {await fn();} catch(e){problem(e);}
});
function problem(e) {
  const text=(e?.message||String(e)).replace(/^Error invoking remote method '[^']+': (?:\w+Error|Error): /,'');
  status(/[а-яА-ЯёЁ]/.test(text)?text:'Не удалось выполнить действие. Попробуйте ещё раз.',true);
  console.error(text);
}
function progress(label) {ui('progress').textContent=label;}
function controls() {
  const ready=!!portrait && !stream && !recorder;
  for(const id of ['export','play','key','reset','time','duration','neutral','apply','speak','audio','sliders'])ui(id).inert=!ready;
  for(const id of ['play','key','reset','export','apply','speak','audio','time','duration','neutral','mute'])ui(id).disabled=!ready;
  ui('remove').disabled=!ready||!keysNear(time);
  for(const id of ['scene','prev','next'])ui(id).disabled=!ready;
  for(const id of ['timeline','views','modes','sync'])ui(id).inert=!ready;
  ui('views').hidden=!head||!ready;
  canvas.classList.toggle('orbit',head&&ready);
  ui('timeline').toggleAttribute('is-disabled',!ready);
  ui('full').disabled=!!stream||!!recorder;
  ui('sliders').inert=!ready;
  ui('mouth').disabled=!!audio;
  ui('mouth').title=audio?'Редактируйте форму губ в разделе «Голос»':'';
  ui('motion').inert=!ready;
  updateHistory();
  ui('record').hidden=!stream;
  ui('camera').disabled=!portrait || !!recorder;
  ui('mic').disabled=!portrait || !!stream;
  ui('photo').disabled=ui('clear').disabled=ui('character').disabled=!!stream||!!recorder;
  ui('camera').textContent=stream?'Выключить':'Включить камеру';
  ui('record').textContent=capture?'Закончить':'Записать мимику';
  ui('mic').textContent=recorder?'■ Остановить':'● Записать голос';
  ui('empty').hidden=!!portrait;
  ui('clear').hidden=ui('name').hidden=ui('resolution-label').hidden=!portrait;
}
async function task(label,fn,canCancel=false) {
  if(busy)return;
  busy=true;cancelled=false;stopPlay();
  for(const node of document.querySelectorAll('header,.left > :not(#stage),.right,#empty,#views'))node.inert=true;
  ui('wait').hidden=false;ui('cancel').hidden=!canCancel;
  progress(label);
  try {await fn();}
  finally {
    ui('wait').hidden=true;
    for(const node of document.querySelectorAll('header,.left > :not(#stage),.right,#empty,#views'))node.inert=false;
    busy=false;controls();
  }
}
async function loadModel() {
  if(model)return model;
  const asset=name=>new URL('./vendor/'+name,location.href).href;
  model=await FaceLandmarker.createFromOptions({
    wasmLoaderPath:asset('vision_wasm_internal.js'),wasmBinaryPath:asset('vision_wasm_internal.wasm')
  },{baseOptions:{modelAssetPath:asset('face_landmarker.task'),delegate:'CPU'},
    numFaces:2,outputFaceBlendshapes:true,outputFacialTransformationMatrixes:true,runningMode:'IMAGE'});
  return model;
}
function square(side=640) {
  const c=document.createElement('canvas'); c.width=c.height=side;return c;
}
function framePhoto(bitmap) {
  const {width:w,height:h}=bitmap;
  const probe=square();
  const scale=640/Math.max(w,h);
  probe.getContext('2d').drawImage(bitmap,(640-w*scale)/2,(640-h*scale)/2,w*scale,h*scale);
  const heads=model.detect(probe).faceLandmarks;
  if(!heads.length)throw Error('Лицо не найдено. Используйте чёткий портрет анфас, без очков и маски.');
  if(heads.length>1)throw Error('На фото несколько лиц. Обрежьте фото до одного человека.');
  const pts=heads[0];
  const x=(pts[234].x+pts[454].x-1)*320/scale+w/2;
  const y=(pts[10].y+pts[152].y-1)*320/scale+h/2;
  const height=(pts[152].y-pts[10].y)*640/scale;
  const side=Math.min(Math.max(height*1.75, Math.min(w,h)*.45),Math.min(w,h));
  if(height<60 || height>side*.96)throw Error('Нужен портрет крупным планом, с видимыми лбом и подбородком.');
  const out=square();
  out.getContext('2d').drawImage(bitmap,Math.max(0,Math.min(w-side,x-side*.5)),
    Math.max(0,Math.min(h-side,y-side*.48)),side,side,0,0,640,640);
  const faces=model.detect(out).faceLandmarks;
  if(faces.length!==1 || [10,152,234,454].some(i=>[faces[0][i].x,faces[0][i].y].some(v=>v<0||v>1)))
    throw Error('Выберите другое фото. Лицо должно помещаться в квадрат целиком.');
  const next=createPortrait(canvas,out,faces[0],FaceLandmarker.FACE_LANDMARKS_TESSELATION);
  original=out;return next;
}
async function loadPhoto(file) {
  if(stream||recorder||busy)return;
  if(file && (!/^image\/(jpeg|webp|png)$/.test(file.type) || file.size>20*1024*1024))
    throw Error('Выберите JPG, PNG или WebP до 20 МБ.');
  await task('Ищем лицо на устройстве…',async()=>{
    const bitmap=await createImageBitmap(file || await (await fetch('./example.png')).blob()).catch(()=>{throw Error('Не удалось открыть фото. Попробуйте другой файл.');});
    try {
      await loadModel().catch(()=>{throw Error('Не удалось загрузить модель лица. Проверьте доступность WebGL 2.');});
      const next=framePhoto(bitmap);
      portrait?.dispose(); portrait=next;
      ui('name').textContent=file?'Ваш портрет':'Пример · вымышленное лицо';
      past.length=future.length=0;
      if(!file) keys=parseMotion('Улыбнись, моргни и поверни голову слегка вправо',duration).keys;
      redrawKeys(); seek(0);
      status(head?'Потяните за лицо или нажмите «Профиль». Форма ушей, волос и затылка приблизительна.':'Фото готово. Для полного поворота выберите «3D-голова».');
    } finally { bitmap.close(); }
  });
}
function redrawKeys() {
  ruler();
  ui('keys').replaceChildren();
  const step=Math.max(1,Math.ceil(keys.length/48));
  keys.forEach((key,i)=>{
    if(i%step && i!==keys.length-1)return;
    const button=document.createElement('button');
    button.title='Поза · '+fmt(key.time)+' с'; button.ariaLabel=button.title;
    button.style.left=(100*key.time/duration)+'%';button.dataset.time=key.time;
    button.onclick=()=>{stopPlay();seek(key.time);};
    ui('keys').append(button);
  });
}
function adjustDuration(length) {
  keys.forEach(k=>k.time=k.time*length/duration);
  time=time*length/duration; duration=length;
  ui('time').max=duration;ui('duration').value=duration;
  redrawKeys();seek(time);
}
const frameAt=t=>Math.min(duration*24-1,Math.round(t*24));
const draw=value=>head?portrait.drawHead(value):portrait.draw(value);
const shapeLabels={REST:'Покой',MBP:'М, Б, П · сомкнуть',FV:'Ф, В · зубы',A:'А',E:'Э',I:'И',O:'О',U:'У',S:'С, З',SH:'Ш, Ж',T:'Т, Д',L:'Л',R:'Р',K:'К, Г'};
for(const id of Object.keys(shapes))ui('viseme').add(new Option(shapeLabels[id]||id,id));

function pose(t) {
  const value=poseAt(keys,t);
  if(!track || t>=audio.duration)return value;
  // Manual corrections use the same 24 fps frame number in all three outputs.
  const edit=corrections.get(frameAt(t));
  return Object.assign(value,edit?shapes[edit]:track.at(t));
}
function cueAt(t){
  let lo=0,hi=track.cues.length;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(track.cues[mid].time<=t+.000001)lo=mid+1;else hi=mid;
  }
  return lo-1;
}
function showSound(){
  if(!track)return;
  const index=cueAt(time), cue=track.cues[index];
  const edit=corrections.get(frameAt(time));
  ui('viseme').disabled=time>=audio.duration||frameAt(time)/24>=audio.duration;
  ui('viseme').value=edit||'';
  ui('phoneme').textContent=fmt(time)+' с · '+(time>=audio.duration?'Конец речи':
    edit?shapeLabels[edit]+' ✎':cue?.phoneme||shapeLabels[cue?.shape]||'Пауза');
  ui('resetSync').disabled=!corrections.size;
  ui('prevSound').disabled=index<0||index===0&&time<=cue.time+.001;
  ui('nextSound').disabled=index>=track.cues.length-1;
}
listen('nextSound',()=>{stopPlay();seek(track.cues[cueAt(time)+1].time);});
listen('prevSound',()=>{
  stopPlay();
  const index=cueAt(time);
  seek(track.cues[time>track.cues[index].time+.001?index:index-1].time);
});
ui('viseme').onfocus=stopPlay;
ui('viseme').onchange=()=>{
  const id=ui('viseme').value;
  stopPlay();
  const frame=frameAt(time);
  if(id)corrections.set(frame,id);else corrections.delete(frame);
  seek(frame/24);
};
listen('resetSync',()=>{stopPlay();corrections.clear();seek(time);});
function seek(t) {
  time=Math.min(duration,Math.max(0,t));
  ui('cursor').style.setProperty('--pos',time/duration*100+'%');
  ui('time').value=time;ui('clock').textContent=fmt(time);
  const original=pose(time);
  if(portrait)draw(original);
  showSound();
  for (const [prop,,,max] of fx) {
    const slider=ui(prop);
    slider.value=original[prop];
    const at=(+slider.value-slider.min)/(slider.max-slider.min)*100,zero=-slider.min/(slider.max-slider.min)*100;
    slider.style.setProperty('--a',Math.min(at,zero)+'%'); slider.style.setProperty('--b',Math.max(at,zero)+'%');
    ui(prop+'Value').textContent=max===1?Math.round(original[prop]*100)+'%':Math.round(+slider.value)+'°';
  }
  for(const b of ui('keys').children)b.classList.toggle('on',Math.abs(+b.dataset.time-time)<.001);
  ui('remove').disabled=!keysNear(time)||!!stream||!!recorder;
}
function addPose(value,prop) {
  mark(prop);
  stopPlay();
  const existing=keysNear(time);
  if(existing)existing.pose=value;
  else {
    if(!keys.length && time>0)keys.push({time:0,pose:poseAt([],0)});
    keys.push({time,pose:value});keys.sort((a,b)=>a.time-b.time);
    redrawKeys();
  }
  seek(time);
}
function stopPlay(){
  cancelAnimationFrame(playId);playId=0;
  if(source){source.stop();source.disconnect();source=null;}
  ui('play').textContent='▶';ui('play').ariaLabel='Воспроизвести';
}
function context(){return audioCtx??=new AudioContext();}
async function play() {
  if(playId)return stopPlay();
  if(!portrait)return;
  if(time>=duration-.001)seek(0);
  const offset=time, generation=mediaGeneration;
  if(audio && offset<audio.duration) {
    const ctx=context();await ctx.resume();
    if(generation!==mediaGeneration||busy||stream||recorder||playId||!portrait||!audio)return;
    source=ctx.createBufferSource();source.buffer=audio;source.connect(ctx.destination);source.start(0,offset);
  }
  const clock=source?()=>audioCtx.currentTime:()=>performance.now()/1000;
  const start=clock();
  ui('play').textContent='Ⅱ';ui('play').ariaLabel='Пауза';
  function tick() {
    seek(offset+clock()-start);
    if(time>=duration)return stopPlay();
    playId=requestAnimationFrame(tick);
  }
  tick();
}
function setAudio(buffer,cues) {
  stopPlay();audio=buffer;wave();
  corrections.clear();
  track=buffer?analyseSpeech(buffer.getChannelData(0),buffer.sampleRate,cues):null;

  ui('sync').hidden=!buffer;
  ui('syncType').textContent=cues?.length&&track.cues===cues?'Встроенная озвучка · время звуков из синтезатора':'Формы губ определены приблизительно по записи.';
  ui('audioInfo').hidden=!buffer;
  if(buffer) {
    ui('audioName').textContent='Голос · '+fmt(buffer.duration)+' с';
    if(buffer.duration>duration)adjustDuration(Math.ceil(buffer.duration));
  }
  seek(0);
}
async function readAudio(bytes,cues) {
  const decoded=await new OfflineAudioContext(1,1,24000).decodeAudioData(bytes).catch(()=>{throw Error('Не удалось прочитать звук. Попробуйте WAV или MP3.');});
  if(!decoded.duration || decoded.duration>maxDuration+.04) throw Error('Нужна запись до двух минут. Сократите реплику или выберите другой файл.');
  const mono=new AudioBuffer({length:Math.min(maxDuration*24000,decoded.length),sampleRate:24000});
  const channel=mono.getChannelData(0);
  for(let n=0;n<decoded.numberOfChannels;n++) {
    const data=decoded.getChannelData(n);
    for(let i=0;i<channel.length;i++)channel[i]+=data[i]/decoded.numberOfChannels;
  }
  setAudio(mono,cues);
  status(cues && track.cues!==cues?'Не удалось прочитать метки речи. Оцениваем формы по звуку.':'Аудио готово. Нажмите ▶ для проверки.');
}
function wav() {
  if(!audio)return undefined;
  const bytes=new Uint8Array(44+duration*48000),view=new DataView(bytes.buffer);
  const str=(offset,s)=>bytes.set(new TextEncoder().encode(s),offset);
  str(0,'RIFF');str(8,'WAVEfmt ');str(36,'data');
  for(const [offset,value] of [[4,bytes.length-8],[16,16],[24,24000],[28,48000],[40,bytes.length-44]])view.setUint32(offset,value,true);
  for(const [offset,value] of [[20,1],[22,1],[32,2],[34,16]])view.setUint16(offset,value,true);
  const channel=audio.getChannelData(0);
  for(let i=0;i<channel.length;i++)view.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,channel[i]))*32767),true);
  return bytes;
}
async function speak(text) {
  if(!text.trim())throw Error('Введите короткую реплику.');
  if(ui('voiceType').value==='timed'){
    const timed=await studio.timed(text.trim());
    return readAudio(timed.wav.buffer,timed.cues);
  }
  const bytes=await studio.voice(text.trim());
  await readAudio(bytes.buffer);
}
function selectPanel(id) {
  if(stream)stopCamera();
  if(recorder)endMic();
  document.querySelector('.scroll').scrollTop=0;
  for(const button of document.querySelectorAll('[data-panel]')){
    const active=id===button.dataset.panel;
    button.setAttribute('aria-pressed',String(active));
    ui(button.dataset.panel).hidden=!active;
  }
}
let mediaGeneration=0;
async function devices(type) {
  const generation=mediaGeneration;
  let input;
  try {
    input=await navigator.mediaDevices.getUserMedia(type==='video' ?
      {video:{width:{ideal:640},height:{ideal:480},frameRate:{ideal:24}},audio:false} :
      {video:false,audio:true});
  } catch {
    throw Error(type==='video'?'Проверьте доступ Schai к камере в настройках системы и закройте другие видеозвонки.':'Проверьте доступ к микрофону в настройках системы.');
  }
  if(generation!==mediaGeneration){
    input.getTracks().forEach(t=>t.stop());
    throw Error('Окно было скрыто. Включите камеру или микрофон заново.');
  }
  return input;
}
function endMic(){
  if(!recorder || recorder.state==='inactive')return;
  recorder.stop();
  for(const track of recorder.stream.getTracks())track.stop();
}
async function mic() {
  if(recorder)return endMic();
  if(stream||!portrait)return;
  await task('Доступ к микрофону…',async()=>{
    const input=await devices('audio'), pieces=[];
    try {
      recorder=new MediaRecorder(input);
      recorder.ondataavailable=e=>{if(e.data.size)pieces.push(e.data);};
      const stopTimer=setTimeout(endMic,maxDuration*1000-350);
      recorder.onstop=async()=>{
        clearTimeout(stopTimer);
        for(const track of input.getTracks())track.stop();
        recorder=null;
        try {
          await task('Подготовка голоса…',async()=>readAudio(await new Blob(pieces).arrayBuffer()));
        } catch(e){problem(e);}
      };
      recorder.start();status('Микрофон включён. Остановите запись, когда закончите.');
    } catch(e) {input.getTracks().forEach(t=>t.stop());recorder=null;throw e;}
  });
}
function endCapture() {
  const result=capture;
  capture=null;
  if(result?.frames.length>1) {
    mark();keys=result.frames; redrawKeys(); seek(0);
    status('Мимика записана. Нажмите ▶ для просмотра.');
  } else if(result)status('Не удалось записать мимику. Посмотрите прямо в камеру.',true);
}
function stopCamera() {
  cancelAnimationFrame(camId);camId=0;
  if(!stream)return;
  stream.getTracks().forEach(t=>t.stop());stream=null;
  camera.pause();camera.srcObject=null;camera.hidden=true;
  if(!capture)status('Камера выключена.');
  endCapture();
  ui('tracking').textContent='Видео с камеры не сохраняется.';
  controls();seek(time);
}
async function toggleCamera() {
  if(stream)return stopCamera();
  if(!portrait||recorder)return;
  await task('Доступ к камере…',async()=>{
    stream=await devices('video');
    try {
      const track=stream.getVideoTracks()[0];
      track.onended=()=>{if(stream?.getVideoTracks()[0]===track)stopCamera();};
      camera.hidden=false;
      camera.srcObject=stream;await camera.play();
      if(!stream)return;
      status('Камера включена. Нажмите «Записать мимику».');
      let lastTime=-1;
      const tick=()=>{
        if(!stream)return;
        try {
          const t=capture?(performance.now()-capture.start)/1000:0;
          if(capture && t>=duration)return stopCamera();
          if(camera.readyState>=2 && camera.currentTime!==lastTime) {
            lastTime=camera.currentTime;
            const result=model.detect(camera);
            const value=result.faceLandmarks.length===1?cameraPose(result):null;
            if(value) {
              if(capture)capture.frames.push({time:t,pose:value});
              draw(value);
            }
            ui('tracking').textContent=!value?'В кадре должно быть одно лицо.':
              capture?'Идёт запись · '+fmt(t)+' из '+duration+' с':'Лицо в кадре. Повторяем движения.';
          }
          camId=requestAnimationFrame(tick);
        } catch(e){stopCamera();problem(e);}
      };
      tick();
    } catch(e){stopCamera();throw e;}
  });
}
function releaseMovie() {
  ui('movie').pause();ui('movie').removeAttribute('src');ui('movie').load();
  if(savedUrl)URL.revokeObjectURL(savedUrl);
  savedUrl=null;
  void studio.discard();
}
async function render() {
  if(!portrait||stream||recorder)return;
  await task('Подготовка кадров…',async()=>{
    try {
      await studio.start({duration,wav:wav()});
      for(let index=0;index<duration*24;index++) {
        if(cancelled)throw Error('Экспорт отменён.');
        draw(pose(index/24));
        // Chromium schedules asynchronous JPEG encoding during idle frames,
        // which can take a second each while occluded. Yield on IPC per frame.
        const encoded=canvas.toDataURL('image/jpeg',.95).split(',')[1];
        if(!encoded)throw Error('Не удалось создать кадр.');
        const jpeg=Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) :
          Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
        await studio.frame({index,jpeg});
        progress('Кадр '+(index+1)+' из '+duration*24);
      }
      progress('Blender собирает MP4…');
      const data=await studio.finish();
      if(cancelled)throw Error('Экспорт отменён.');
      savedUrl=URL.createObjectURL(new Blob([data],{type:'video/mp4'}));
      ui('movie').src=savedUrl;ui('saved').textContent='';
      ui('result').showModal();status('Готово. Сохраните ролик на компьютер.');
    } catch(e) {
      await studio.cancel();
      if(cancelled)status('Экспорт отменён.');else throw e;
    } finally { seek(time); }
  },true);
}
for(const [prop,label,min,max] of fx) {
  const row=document.createElement('label');
  row.textContent=label;
  const range=document.createElement('input'),out=document.createElement('output');
  range.id=prop; range.type='range';range.min=min;range.max=max;range.step=max===1?.01:1;range.value=0;
  range.setAttribute('aria-label',label);
  out.id=prop+'Value';
  range.oninput=()=>addPose({...poseAt(keys,time),[prop]:Number(range.value)},prop);
  range.ondblclick=()=>addPose({...poseAt(keys,time),[prop]:0});
  row.append(range,out);ui('sliders').append(row);
}
for(let d=2;d<=maxDuration;d++)ui('duration').add(new Option(d+' с',String(d)));
ui('duration').value=duration;
ui('duration').onchange=()=>{
  stopPlay();
  const target=+ui('duration').value;
  if(audio?.duration>target) {
    ui('duration').value=duration;
    return status('Запись длиннее ролика. Уберите звук или выберите большую длительность.',true);
  }
  mark();adjustDuration(target);
};
ui('time').oninput=()=>{stopPlay();seek(+ui('time').value);};
for (const b of document.querySelectorAll('[data-panel]'))b.onclick=()=>selectPanel(b.dataset.panel);
listen('photo',()=>ui('image').click());
listen('clear',()=>{
  stopPlay();portrait?.dispose();portrait=null;original=null;past.length=0;future.length=0;
  canvas.getContext('2d').clearRect(0,0,640,640);
  keys=[];setAudio(null);redrawKeys();controls();
  ui('speech').value=ui('instruction').value='';
  status('Фото и звук убраны. Добавьте новый портрет.');
});
listen('demo',()=>loadPhoto());
ui('image').onchange=()=>{
  const file=ui('image').files[0];ui('image').value='';
  if(file)void loadPhoto(file).catch(problem);
};
document.ondragover=e=>{e.preventDefault();ui('stage').classList.add('drag');};
document.ondragleave=()=>ui('stage').classList.remove('drag');
document.ondrop=e=>{
  e.preventDefault();ui('stage').classList.remove('drag');
  if(e.dataTransfer.files[0]&&!ui('result').open)void loadPhoto(e.dataTransfer.files[0]).catch(problem);
};
listen('play',play);
listen('key',()=>{addPose(poseAt(keys,time));status('Ключевой кадр · '+fmt(time)+' с');});
listen('neutral',()=>addPose(poseAt([],time)));
listen('remove',()=>{stopPlay();mark();const key=keysNear(time);keys=keys.filter(k=>k!==key);redrawKeys();seek(time);});
listen('reset',()=>{stopPlay();mark();keys=[];redrawKeys();seek(0);status('Движение сброшено.');});
listen('example',()=>{ui('instruction').value='Слегка улыбнись, моргни и поверни голову вправо';});
listen('apply',async()=>{
  const generation=mediaGeneration;
  stopPlay();
  const parsed=parseMotion(ui('instruction').value,duration);
  if(!parsed.keys.length&&!parsed.speech)throw Error('Попробуйте «кивни», «улыбнись», «моргни» или «поверни голову вправо».');
  if(parsed.keys.length) {mark();keys=parsed.keys;redrawKeys();seek(0);}
  status(parsed.summary);
  if(parsed.speech) {
    ui('speech').value=parsed.speech;
    await task('Озвучка на устройстве…',()=>speak(parsed.speech));
  }
  if(generation===mediaGeneration)await play();
});
listen('speak',async()=>{
  await task('Озвучка на устройстве…',()=>speak(ui('speech').value));
  ui('sync').scrollIntoView({block:'nearest'});
});
listen('audio',()=>ui('audioFile').click());
ui('audioFile').onchange=()=>{
  const file=ui('audioFile').files[0];ui('audioFile').value='';
  if(!file)return;
  if(file.size>32*1024*1024)return status('Выберите аудиофайл до 32 МБ.',true);
  void task('Подготовка записи…',async()=>readAudio(await file.arrayBuffer())).catch(problem);
};
listen('mute',()=>{setAudio(null);controls();status('Звук убран.');});
listen('mic',mic);
listen('camera',toggleCamera);
listen('record',()=>{
  if(!stream)return;
  if(capture)return stopCamera();
  capture={start:performance.now(),frames:[]};controls();
  status('Записываем движения в течение '+duration+' с.');
});
listen('character',async()=>{stopPlay();if(!await studio.character())status('Вкладка персонажа не открыта.',true);});
listen('export',render);
listen('cancel',async()=>{cancelled=true;ui('cancel').hidden=true;progress('Остановка…');await studio.cancel();});
let savingMovie=false;
listen('back',()=>{if(!savingMovie)ui('result').close();});
ui('result').oncancel=event=>{if(savingMovie)event.preventDefault();};
ui('result').onclose=releaseMovie;
function saveMessage(result,kind) {
  let message='Сохранение отменено.';
  if(result?.saved)message=kind==='movie'?'Видео сохранено.':
    result.opened?'Проект сохранён. Blender открывает сцену.':
    'Проект сохранён. Откройте файл .blend в полном Blender.';
  if(result?.cleanupFailed)message+=' В папке назначения осталась временная папка .schai-output-.';
  return message;
}
listen('save',async()=>{
  if(savingMovie||!savedUrl||!ui('result').open)return;
  const clip=savedUrl;
  savingMovie=true;
  ui('save').disabled=ui('back').disabled=true;
  ui('saved').textContent='Сохраняем видео…';
  let message;
  try {message=saveMessage(await studio.save(),'movie');}
  catch {message='Не удалось сохранить видео. Выберите другое имя или папку.';}
  finally {
    savingMovie=false;
    ui('save').disabled=ui('back').disabled=false;
    if(clip===savedUrl&&ui('result').open)ui('saved').textContent=message;
  }
});
function suspendMedia(){
  mediaGeneration++;
  ui('movie').pause();
  stopPlay();stopCamera();endMic();
}
studio.onSuspend(suspendMedia);
document.addEventListener('visibilitychange',()=>{if(document.hidden)suspendMedia();});
window.addEventListener('pagehide',()=>{
  suspendMedia();portrait?.dispose();model?.close();audioCtx?.close();
});
const past=[],future=[];
let previousEdit='',editTime=0;
const snapshot=()=>structuredClone({keys,time,duration});
function updateHistory(){
  ui('undo').disabled=!past.length||!!stream||!!recorder;
  ui('redo').disabled=!future.length||!!stream||!!recorder;
}
function mark(prop='') {
  const now=performance.now();
  if(!prop||prop!==previousEdit||(prop!=='orbit'&&now-editTime>500)) {
    past.push(snapshot());if(past.length>36)past.shift();
  }
  previousEdit=prop;editTime=now;future.length=0;updateHistory();
}
function restore(from,to){
  if(!from.length||busy||stream||recorder||!portrait)return;
  stopPlay();previousEdit='';to.push(snapshot());
  const saved=from.pop();
  keys=saved.keys;time=saved.time;duration=saved.duration;
  adjustDuration(Math.max(duration,Math.ceil(audio?.duration||0)));
  updateHistory();
}
function wave() {
  const view=ui('wave'),ctx=view.getContext('2d');
  ui('audioLane').classList.toggle('active',!!audio);
  ctx.clearRect(0,0,view.width,view.height);
  if(!audio)return;
  const samples=audio.getChannelData(0);
  ctx.fillStyle='#6ed9c5';
  const positions=Math.ceil(view.width/6);
  const block=duration*24000/positions;
  for(let i=0;i<positions;i++){
    const start=Math.floor(block*i),end=Math.min(samples.length,Math.floor(block*(i+1)));
    if(start>=end)break;
    let peak=0;
    for(let k=start;k<end;k++)peak=Math.max(peak,Math.abs(samples[k]));
    const h=Math.max(1,Math.min(21,Math.sqrt(peak)*23));
    ctx.fillRect(i*6,24-h,4,2*h);
  }
}
function ruler(){
  const marks=ui('scale'), step=[1,2,5,10,15,20,30,60].find(n=>n*marks.clientWidth/duration>=40)||60;
  const spaces=Math.floor(duration/step);
  marks.style.setProperty('--unit',(100*step/duration/5)+'%');
  marks.replaceChildren();
  for(let i=0;i<=spaces;i++){
    const label=document.createElement('span');
    label.textContent=(Math.min(duration,i*step))+'с';
    label.style.position='absolute';label.style.left=Math.min(100,100*i*step/duration)+'%';
    marks.append(label);
  }
  wave();
}
function stepFrame(dir) {stopPlay();seek((Math.round(time*24)+dir)/24);}
async function makeScene() {
  if(!portrait||stream||recorder)return;
  await task('Подготовка 3D-сетки…',async()=>{
    const geometry=value=>head?portrait.headGeometry(value):portrait.geometry(value);
    const {uv,triangles,materialIndices,palette}=geometry({});
    const frames=[];
    for(let i=0;i<duration*24;i++){
      if(cancelled)return status('Экспорт отменён.');
      const {vertices}=geometry(pose(i/24));
      const xyz=new Float32Array(vertices.length*3);
      for(let j=0;j<vertices.length;j++)xyz.set(vertices[j],j*3);
      frames.push(xyz);
      if(i%24===0)progress('Готовим 3D-сцену · '+(i/24+1)+' из '+duration+' с');
      if(i%24===0)await new Promise(resolve=>setTimeout(resolve,0));
    }
    const photo=await new Promise(resolve=>original.toBlob(resolve,'image/jpeg',.96));
    if(!photo)throw Error('Не удалось подготовить текстуру.');
    const jpeg=new Uint8Array(await photo.arrayBuffer());
    if(cancelled)return status('Экспорт отменён.');
    progress('Сборка проекта Blender…');
    try {
      const result=await studio.scene({duration,jpeg,wav:wav(),frames,uv,triangles,materialIndices,palette});
      status(saveMessage(result,'scene'),!!result?.cleanupFailed);
    }catch(e){if(!cancelled)throw e;status('Экспорт отменён.');}
  },true);
}
listen('scene',makeScene);
listen('full',()=>task('Запуск Blender…',async()=>{
  if(await studio.full())status('Открывается полный редактор Blender. Чтобы перенести портрет, нажмите «В 3D-сцену».');
}));
listen('undo',()=>restore(past,future));
listen('redo',()=>restore(future,past));
listen('prev',()=>stepFrame(-1));
listen('next',()=>stepFrame(1));
listen('help',()=>ui('guide').showModal());
listen('dismiss',()=>ui('guide').close());
listen('expand',()=>document.fullscreenElement?document.exitFullscreen():ui('stage').requestFullscreen());
listen('face',()=>{if(!head&&document.fullscreenElement&&!busy&&!stream&&!recorder)ui('play').click();});
function mode(volume){
  stopPlay();head=volume;
  for(const [prop,,min,max] of fx)if(max>1){
    ui(prop).min=head?min:-18;ui(prop).max=head?max:18;
  }
  ui('volume').setAttribute('aria-pressed',String(head));
  ui('flat').setAttribute('aria-pressed',String(!head));
  ui('hint').textContent=head?'Потяните за голову, чтобы повернуть её':'С исходным фоном · повороты до 18°';
  controls();seek(time);
  status(head?'Форма затылка, ушей и волос приблизительна.':'Для поворотов больше 18° переключитесь на «3D-голова». Ключи сохранены.');
}
listen('volume',()=>mode(true));
listen('flat',()=>mode(false));
for(const button of document.querySelectorAll('[data-view]')){
  button.onclick=()=>{
    if(!portrait||busy||stream||recorder||!head)return;
    addPose({...poseAt(keys,time),yaw:+button.dataset.view,pitch:0,roll:0});
    status(button.textContent+' · поза сохранена на '+fmt(time)+' с. Сдвиньте указатель времени и задайте следующую позу.');
  };
}
listen('spin',()=>{
  if(!portrait||busy||stream||recorder||!head)return;
  stopPlay();mark();
  const start=poseAt([],0);
  keys=[{time:0,pose:{...start,yaw:-180}},{time:duration,pose:{...start,yaw:180}}];
  redrawKeys();seek(0);status('Оборот на 360°. Вернуть прежнюю анимацию можно кнопкой ↶.');
  return play();
});
let drag;
canvas.onpointerdown=e=>{
  if(!head||!portrait||stream||recorder||busy||e.button!==0||drag)return;
  stopPlay();
  canvas.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,pose:poseAt(keys,time)};
};
canvas.onpointermove=e=>{
  if(!drag||e.pointerId!==drag.id||busy||stream||recorder)return;
  const scale=230/Math.min(canvas.clientHeight,canvas.clientWidth);
  const yaw=Math.max(-180,Math.min(180,drag.pose.yaw+(e.clientX-drag.x)*scale));
  const pitch=Math.max(-90,Math.min(90,drag.pose.pitch+(e.clientY-drag.y)*scale));
  addPose({...drag.pose,yaw,pitch},'orbit');
};
canvas.onlostpointercapture=()=>{drag=null;previousEdit='';};
ui('audioLane').onclick=e=>{
  if(!portrait||busy||stream||recorder)return;
  selectPanel('sound');
  if(!audio)return;
  const rect=ui('audioLane').getBoundingClientRect();
  if(e.detail){stopPlay();seek((e.clientX-rect.left)*duration/rect.width);}
  ui('sync').scrollIntoView({block:'nearest'});
};
for(const button of document.querySelectorAll('[data-pose]'))button.onclick=()=>{
  if(!portrait||busy)return;
  ui('instruction').value=button.dataset.pose;
  ui('apply').click();
};
ui('keys').addEventListener('click',e=>{
  if(!portrait||busy||stream||e.target!==ui('keys'))return;
  stopPlay();seek(duration*e.offsetX/ui('keys').clientWidth);
});
document.addEventListener('keydown',event=>{
  if(!portrait||busy||stream||recorder||event.target.matches('textarea,input,select')||document.querySelector('dialog[open]'))return;
  if(event.code==='Space' && (document.fullscreenElement || !event.target.matches('button')))ui('play').click();
  else if(event.code==='ArrowLeft')stepFrame(-1);
  else if(event.code==='ArrowRight')stepFrame(1);
  else if(event.code==='KeyZ'&&(event.metaKey||event.ctrlKey))ui(event.shiftKey?'redo':'undo').click();
  else return;
  event.preventDefault();
});
new ResizeObserver(ruler).observe(ui('scale'));


controls();seek(0);
loadPhoto().catch(problem);
