'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {spawn} = require('node:child_process');

// Never interpolate speech or filenames in a command. Only use installed voices.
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

async function synthesize(text, signal) {
  if (typeof text !== 'string' || !text.trim() || text.length > 200) throw Error('Введите короткую реплику до 200 символов.');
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
    if (audio.length < 256 || audio.length > 8*1024*1024 || audio.toString('ascii',0,4)!=='RIFF') throw Error('Не удалось создать озвучку.');
    return new Uint8Array(audio);
  } finally { await fs.rm(dir,{force:true,recursive:true,maxRetries:4}); }
}
module.exports={synthesize};
