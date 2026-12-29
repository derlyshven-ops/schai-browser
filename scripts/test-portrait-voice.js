'use strict';
// With no arguments use the source helper under Node. In CI run the installed
// helper using the bundled Electron runtime, even if system voices are present.
const assert=require('node:assert/strict');
const path=require('node:path');
const {bundledVoice,synthesize,synthesizeTimed}=require('../electron/director/portrait-voice');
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
  await assert.rejects(synthesize('я'.repeat(1401),undefined,resources));
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(bundledVoice('Hello',controller.signal,resources,executable));
  await assert.rejects(synthesize('Hello',controller.signal,resources));
  await assert.rejects(synthesizeTimed('Hello',controller.signal,resources,executable));
  await assert.rejects(synthesizeTimed('a'.repeat(1401),undefined,resources,executable),/1400/);
});

test('RU and EN timing matches the actual PCM, including inter-sentence silence',async()=>{
  const {analyseSpeech,shapes}=require('../renderer/portrait/lips.js');
  for (const line of ['Мама, папа. Фон, вода, ухо и игла!', 'Mom and Pop. Feet, tea, book, top, two.']) {
    const {wav,cues}=await synthesizeTimed(line,undefined,resources,executable);
    assert(wav instanceof Uint8Array);
    const wave=Buffer.from(wav);
    const rate=wave.readUInt32LE(24);
    const samples=Float32Array.from({length:(wave.length-44)/2},(_,i)=>wave.readInt16LE(44+2*i)/32768);
    const {at}=analyseSpeech(samples,rate,cues);
    let pause=false, vowels=0;
    for (const shape of ['A','MBP','FV','I','U','REST']) assert(cues.some(c=>c.shape===shape),shape);
    for (const [i,cue] of cues.entries()) {
      const {time,shape,phoneme}=cue, end=cues[i+1]?.time ?? samples.length/rate;
      assert(time>=0 && time<=samples.length/rate && (!i || time>cues[i-1].time));
      assert(Object.hasOwn(shapes,shape));
      assert.equal(typeof phoneme,'string');
      if (/^[bmp]/.test(phoneme)) {
        assert.equal(shape,'MBP');
        assert.deepEqual(at(time),shapes.MBP);
        const frame=Math.floor(time*24);
        assert(Math.max(at(frame/24).press,at((frame+1)/24).press)>.95,'lip closure at 24 fps');
      }
      if (/^[fv]/.test(phoneme)) assert.equal(shape,'FV');
      const peak=(start,stop)=>samples.subarray(Math.ceil(start*rate),Math.floor(stop*rate))
        .reduce((best,v)=>Math.max(best,Math.abs(v)),0);
      if (shape==='REST' && end-time>.25) {
        assert(peak(time+.04,end-.04)<.003);
        assert.deepEqual(at((time+end)/2),shapes.REST);
        pause=true;
      } else if (shape==='A' && end-time>.08) {
        assert(peak(time,end)>.1);
        assert(at((time+end)/2).mouth>.7);
        vowels++;
      }
    }
    assert(pause && vowels>=2);
  }
});

test('long lines retain the final sentence and overlong audio fails without truncation',async()=>{
  const line='Hello world, my name is James. '.repeat(44)+' Bob.';
  const {wav,cues}=await synthesizeTimed(line.padEnd(1400),undefined,resources,executable);
  const seconds=(wav.length-44)/44100;
  assert(seconds>100 && seconds<=120);
  assert(cues.some(c=>c.time>100 && c.phoneme==='b'));
  assert(Math.abs(cues.at(-1).time-seconds)<.002);
  await assert.rejects(synthesizeTimed('1 '.repeat(700),undefined,resources,executable),/120/);
});
