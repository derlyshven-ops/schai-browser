// SPDX-License-Identifier: GPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import initialize from './espeak-ng.js';

async function run() {
  let text='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin) {
    text+=chunk;
    if(text.length>200)throw Error();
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
  const chunks=[];
  voice.synthesize(text,samples=>{
    if(size>rate*12)return true;
    chunks.push(Buffer.from(samples.buffer,samples.byteOffset,samples.byteLength));
    size+=samples.length;
    return size>rate*12;
  });
  if(size<128||size>rate*13)throw Error();
  const head=Buffer.alloc(44);
  head.write('RIFF',0);head.write('WAVEfmt ',8);head.write('data',36);
  for(const [at,n] of [[4,size*2+36],[16,16],[24,rate],[28,rate*2],[40,size*2]])head.writeUInt32LE(n,at);
  for(const [at,n] of [[20,1],[22,1],[32,2],[34,16]])head.writeUInt16LE(n,at);
  await writeFile('line.wav',Buffer.concat([head,...chunks]),{mode:0o600,flag:'wx'});
}
run().catch(()=>{process.exitCode=1;});
