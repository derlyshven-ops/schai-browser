'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {analyseSpeech, shapes} = require('../renderer/portrait/lips.js');

function bounded(pose) {
  assert.deepEqual(Object.keys(pose).sort(), ['mouth','press','round','teeth','wide']);
  for (const value of Object.values(pose)) assert.ok(Number.isFinite(value) && value >= 0 && value <= 1);
}

test('phoneme onsets drive coarticulation, closure, pauses and deterministic seeks', () => {
  for (const shape of Object.values(shapes)) bounded(shape);
  const cues = [
    {time: .12, shape: 'A', phoneme: 'ɑ'},
    {time: .32, shape: 'MBP', phoneme: 'p'},
    {time: .35, shape: 'O', phoneme: 'o'},
    {time: .52, shape: 'U', phoneme: 'u'},
    {time: .63, shape: 'I', phoneme: 'i'},
    {time: .76, shape: 'FV', phoneme: 'f'},
    {time: .86, shape: 'REST', phoneme: ''}
  ];
  const track = analyseSpeech(new Float32Array(24000), 24000, cues);
  assert.deepEqual(track.cues, cues);
  const {at} = track;
  for (const time of [-1, 0, .92, 1, 2, NaN, Infinity]) assert.deepEqual(at(time),shapes.REST);
  const first = at(.21);
  assert.ok(first.mouth > .8);
  assert.ok(at(.285).mouth > 0 && at(.285).mouth < first.mouth && at(.285).press > .5);
  assert.deepEqual(at(.32), shapes.MBP);
  assert.deepEqual(at(.335), shapes.MBP);
  assert.ok(at(.42).round > .7 && at(.57).round > at(.42).round);
  assert.ok(at(.42).mouth > at(.57).mouth);
  assert.ok(at(.69).wide > .85 && at(.69).round < .1);
  assert.ok(at(.8).teeth > .9 && at(.8).mouth < .15);
  assert.deepEqual(at(.21), first);
  for (let n = 0; n < 1000; n++) bounded(at(n/1000));
});

test('English diphthongs glide without introducing synthetic phoneme cues', () => {
  const cues = [{time:0, shape:'A', phoneme:'ˈaɪ'}, {time:.4,shape:'O',phoneme:'oʊ'}];
  const {at,cues:reported} = analyseSpeech(new Float32Array(8000),8000,cues);
  assert.deepEqual(reported,cues);
  assert.ok(at(.3).wide > at(.1).wide);
  assert.ok(at(.9).round > at(.5).round && at(.9).mouth < at(.5).mouth);
});

function tone(rate, frequencies, amplitude = .17) {
  return Float32Array.from({length: rate}, (_, i) =>
    frequencies.reduce((x, hz) => x + amplitude*Math.sin(2*Math.PI*hz*i/rate), 0));
}

test('untimed speech distinguishes vowel bands and frication at equal levels', () => {
  for (const rate of [16000,22050,24000,44100,48000]) {
    const expected = {A:[800,1200], O:[500,970], U:[300,880], I:[300,2400], S:[5000,6000], SH:[3200,3800]};
    for (const [shape, frequencies] of Object.entries(expected)) {
      const {at,cues} = analyseSpeech(tone(rate, frequencies),rate);
      const label = cues.findLast(c => c.time <= .5);
      assert.equal(label.shape,shape,rate+' Hz');
      assert.equal(label.phoneme,'');
      const frame = at(.5);
      bounded(frame);
      for (const channel of Object.keys(frame)) assert.ok(Math.abs(frame[channel] - shapes[shape][channel]) < .04);
    }
  }
});

test('untimed speech respects silence, quiet passages and invalid inputs', () => {
  const rate = 24000, samples = tone(rate,[780,1200]);
  samples.fill(0,0,rate*.1);
  samples.fill(0,rate*.6);
  for (let i=rate*.35;i<rate*.6;i++) samples[i] *= .1;
  const {at} = analyseSpeech(samples,rate,[{time:-1,shape:'A'}]);
  assert.ok(at(.2).mouth > at(.45).mouth && at(.45).mouth > .25);
  assert.deepEqual(at(.9),shapes.REST);
  assert.deepEqual(at(0),shapes.REST);
  for (const [data, frequency] of [[[],rate],[samples,0],[samples,NaN],[null,rate],[new Float32Array(1000),rate]]) {
    assert.deepEqual(analyseSpeech(data,frequency).at(0),shapes.REST);
  }
});
