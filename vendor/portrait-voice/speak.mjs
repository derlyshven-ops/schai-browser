// SPDX-License-Identifier: GPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import initialize from './espeak-ng.js';

// The bundled voices emit IPA with stress, length and palatalization marks.
function viseme(phoneme, previous) {
  if (!phoneme) return 'REST';
  const sound = phoneme.replace(/[ˈˌːʲ]/gu, '').replace(/^j(?=.)/u, '');
  if (!sound) return previous ?? 'REST'; // isolated Russian soft sign
  if (/^[mbp]/u.test(sound)) return 'MBP';
  if (/^[fv]/u.test(sound)) return 'FV';
  if (/^(tʃ|dʒ|[ʃʒɕʑ])/u.test(sound)) return 'SH';
  if (/^(ts|dz|[sz])/u.test(sound)) return 'S';
  if (/^[tdnθð]/u.test(sound)) return 'T';
  if (/^[lɭɫ]/u.test(sound)) return 'L';
  if (/^[rɹɾ]/u.test(sound)) return 'R';
  if (/^[aɑæɐʌ]/u.test(sound)) return 'A';
  if (/^[eɛəɜɚ]/u.test(sound)) return 'E';
  if (/^[iɪɨyj]/u.test(sound)) return 'I';
  if (/^[oɔɒ]/u.test(sound)) return 'O';
  if (/^[uʊw]/u.test(sound)) return 'U';
  return 'K';
}

async function run() {
  let text='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin) {
    text+=chunk;
    if(text.length>1400)throw Error();
  }
  text=text.replace(/[<>\[\]\x00-\x1f]/g,' ').trim();
  if(!text)throw Error();
  const data=await readFile(new URL('./espeak-ng.data',import.meta.url));
  const engine=await initialize({getPreloadedPackage:()=>data.buffer.slice(data.byteOffset,data.byteOffset+data.length)});
  const voice=new engine.eSpeakNGWorker();
  if(voice.set_voice(/[а-яё]/iu.test(text)?'ru':'en-us')!==0)throw Error();
  voice.set_rate(155);
  const rate=voice.get_samplerate();
  if(rate!==22050)throw Error();
  let size=0;
  const chunks=[], cues=[];
  voice.synthesize(text,(samples,events)=>{
    size+=samples.length;
    if(size>rate*120)return true;
    chunks.push(Buffer.from(samples.buffer,samples.byteOffset,samples.byteLength));
    // audio_position is absolute in this PCM stream, including clause pauses.
    for(const {type,id, audio_position} of events) {
      if(type!=='phoneme')continue;
      const time=audio_position/1000;
      // eSpeak often ends a pause and starts the next sound in the same ms.
      if(cues.at(-1)?.time===time)cues.pop();
      cues.push({time,shape:viseme(id,cues.at(-1)?.shape),phoneme:id});
    }
    return false;
  });
  if(size>rate*120){process.exitCode=24;return;}
  if(size<128)throw Error();
  const head=Buffer.alloc(44);
  head.write('RIFF',0);head.write('WAVEfmt ',8);head.write('data',36);
  for(const [at,n] of [[4,size*2+36],[16,16],[24,rate],[28,rate*2],[40,size*2]])head.writeUInt32LE(n,at);
  for(const [at,n] of [[20,1],[22,1],[32,2],[34,16]])head.writeUInt16LE(n,at);
  const options={mode:0o600,flag:'wx'};
  await writeFile('line.wav',Buffer.concat([head,...chunks]),options);
  if(process.argv.includes('--timing'))await writeFile('line.json',JSON.stringify(cues),options);
}
run().catch(()=>{process.exitCode=1;});
