'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {spawn} = require('node:child_process');

// Never interpolate speech or filenames in a command. Prefer an installed system voice.
const winSpeech = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -AssemblyName System.Speech",
  "$s=New-Object System.Speech.Synthesis.SpeechSynthesizer",
  "$line=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))",
  "$voice=$s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $env:SCHAI_LANG } | Select-Object -First 1",
  "if (!$voice) {exit 23}",
  "$s.SelectVoice($voice.VoiceInfo.Name)",
  "$s.SetOutputToWaveFile($env:SCHAI_WAV)",
  "try { $s.Speak($line) } finally { $s.Dispose() }"
].join('; ');

const tooLong = 'Реплика длиннее 120 секунд. Сократите текст.';
function checkInput(text, signal) {
  if (typeof text !== 'string' || !text.trim() || text.length > 1400) throw Error('Введите реплику до 1400 символов.');
  signal?.throwIfAborted();
}

// System voices may add metadata between the PCM format and sample chunks.
function validateWave(wav) {
  if (wav.length < 256 || wav.length > 24*1024*1024 || wav.toString('ascii',0,4) !== 'RIFF' ||
      wav.toString('ascii',8,12) !== 'WAVE') throw Error('Не удалось создать озвучку.');
  let bytesPerSecond = 0;
  for (let pos=12; pos+8<=wav.length;) {
    const kind=wav.toString('ascii',pos,pos+4), size=wav.readUInt32LE(pos+4);
    pos+=8;
    if (pos+size>wav.length) break;
    if (kind==='fmt ' && size>=16) bytesPerSecond=wav.readUInt32LE(pos+8);
    if (kind==='data' && bytesPerSecond && size) {
      if (size>120*bytesPerSecond) throw new RangeError(tooLong);
      return size/bytesPerSecond;
    }
    pos+=size+(size%2);
  }
  throw Error('Не удалось создать озвучку.');
}

async function systemVoice(text, signal) {
  const mac = process.platform === 'darwin';
  const lang = /[а-яё]/iu.test(text) ? 'ru' : 'en';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'schai-voice-'));
  const output = path.join(dir,'line.wav');
  try {
    const exe = mac ? '/usr/bin/say' : path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const args = mac ? ['-v', lang === 'ru' ? 'Milena' : 'Samantha','--file-format=WAVE','--data-format=LEI16@24000','-o',output] :
      ['-NoProfile','-NonInteractive','-Command',winSpeech];
    const env = mac ? {LANG:'en_US.UTF-8',PATH:'/usr/bin:/bin'} :
      {SystemRoot:process.env.SystemRoot,windir:process.env.SystemRoot,TEMP:dir,TMP:dir,SCHAI_WAV:output,SCHAI_LANG:lang};
    const code = await new Promise((resolve,reject)=>{
      const child=spawn(exe,args,{env,cwd:dir,windowsHide:true,timeout:20000,signal,stdio:['pipe','ignore','ignore']});
      // Abort can emit 'error' before the process has released its WAV.
      let failure;
      child.once('error', error=>{failure=error;});
      child.once('close', code=>failure?reject(failure):resolve(code));
      child.stdin.on('error',()=>{});
      const line = text.replace(/[\[\]\x00-\x1f]/g,' ').trim();
      child.stdin.end(mac ? line : Buffer.from(line).toString('base64')+'\n');
    });
    if (code !== 0) throw Error('На устройстве недоступен голос для этого языка. Запишите реплику или добавьте аудио.');
    const audio = await fs.readFile(output);
    validateWave(audio);
    return new Uint8Array(audio);
  } finally { await fs.rm(dir,{force:true,recursive:true,maxRetries:4}); }
}
// The fallback is a separate offline CLI. The phrase travels over stdin,
// never through a command line, shell, environment variable or network.
async function synthesizeTimed(text,signal,resources,executable=process.execPath) {
  checkInput(text,signal);
  const helper=path.join(resources,'portrait-voice','speak.mjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'schai-speech-'));
  try {
    const env={ELECTRON_RUN_AS_NODE:'1',TMP:dir,TEMP:dir,TMPDIR:dir};
    if(process.platform==='win32') {
      env.SystemRoot=env.windir=process.env.SystemRoot;
      env.PATH=path.join(env.SystemRoot,'System32')+';'+env.SystemRoot;
    }
    await new Promise((resolve,reject)=>{
      const child=spawn(executable,[helper,'--timing'],{env,cwd:dir,windowsHide:true,stdio:['pipe','ignore','ignore'],timeout:15000,signal});
      let failed=false;
      child.once('error',()=>{failed=true;});
      child.once('close',code=>{
        if (signal?.aborted) reject(signal.reason);
        else if (code===24) reject(new RangeError(tooLong));
        else if (failed || code!==0) reject(Error('Не удалось озвучить. Запишите голос или добавьте аудио.'));
        else resolve();
      });
      child.stdin.on('error',()=>{});
      child.stdin.end(text);
    });
    signal?.throwIfAborted();
    const wav=await fs.readFile(path.join(dir,'line.wav'));
    const duration=validateWave(wav);
    const cues=JSON.parse(await fs.readFile(path.join(dir,'line.json'),'utf8'));
    if (!Array.isArray(cues) || !cues.length || !cues.every(({time,shape,phoneme},i)=>
      Number.isFinite(time) && time>=0 && time<=duration && (!i || time>cues[i-1].time) &&
      typeof shape==='string' && typeof phoneme==='string')) throw Error('Ошибка разметки речи.');
    signal?.throwIfAborted();
    return {wav:new Uint8Array(wav),cues};
  } finally {await fs.rm(dir,{recursive:true,force:true,maxRetries:5});}
}
async function bundledVoice(text,signal,resources,executable) {
  return (await synthesizeTimed(text,signal,resources,executable)).wav;
}
async function synthesize(text,signal,resources) {
  checkInput(text,signal);
  try {return await systemVoice(text,signal);}
  catch(err) {
    if(signal?.aborted||!resources||err instanceof RangeError)throw err;
    return bundledVoice(text,signal,resources);
  }
}
module.exports={synthesize,synthesizeTimed,bundledVoice};
