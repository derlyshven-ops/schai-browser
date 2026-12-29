'use strict';
// With no arguments use the source helper under Node. In CI run the installed
// helper using the bundled Electron runtime, even if system voices are present.
const assert=require('node:assert/strict');
const path=require('node:path');
const {bundledVoice,synthesize}=require('../electron/director/portrait-voice');
const test=require('node:test');
const resources=process.argv[2]?path.resolve(process.argv[2],'director'):path.resolve(__dirname,'../vendor');
const executable=process.argv[3]?path.resolve(process.argv[3]):process.execPath;

test('offline speech CLI generates distinct, non-silent RU and EN WAV files',async()=>{
  let last;
  for(const line of ['Привет! Как дела?', 'Hello, my friend!', '-o /test <audio> [[test]]']){
    const bytes=await bundledVoice(line,new AbortController().signal,resources,executable);
    const wave=Buffer.from(bytes);
    assert.equal(wave.toString('ascii',0,4),'RIFF');
    assert.equal(wave.readUInt32LE(24),22050);
    assert.equal(wave.readUInt32LE(40),wave.length-44);
    assert(wave.length>6000);
    let loud=0;
    for(let i=44;i<wave.length;i+=2)if(Math.abs(wave.readInt16LE(i))>250)loud++;
    assert(loud>500);
    if(last)assert(!wave.equals(last));
    last=wave;
  }
});
test('rejects invalid input and shutdown cannot trigger a second voice',async()=>{
  await assert.rejects(bundledVoice(' ',undefined,resources,executable));
  await assert.rejects(synthesize('я'.repeat(201),undefined,resources));
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(bundledVoice('Hello',controller.signal,resources,executable));
  await assert.rejects(synthesize('Hello',controller.signal,resources));
});
