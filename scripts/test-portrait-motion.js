'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { parseMotion, poseAt, lipEnvelope, cameraPose } = require('../renderer/portrait/motion.js');

const zero = { yaw: 0, pitch: 0, roll: 0, blink: 0, mouth: 0, smile: 0, brow: 0, lookX: 0, lookY: 0 };
function checkPose(pose) {
  assert.deepEqual(Object.keys(pose).sort(), Object.keys(zero).sort());
  for (const [key, value] of Object.entries(pose)) {
    const limit = key === 'pitch' ? 90 : ['yaw', 'roll'].includes(key) ? 180 : 1;
    assert.ok(Number.isFinite(value) && Math.abs(value) <= limit, key);
    if (key === 'mouth' || key === 'blink') assert.ok(value >= 0);
  }
}
function parse(input, duration = 5) {
  const result = parseMotion(input, duration);
  let last = -1;
  for (const { time, pose } of result.keys) {
    assert.ok(time > last && time >= 0 && time <= duration, input);
    last = time;
    checkPose(pose);
  }
  if (result.keys.length || result.speech) assert.ok(result.summary);
  return result;
}

test('Russian directions compose, face the viewer again and separate speech', () => {
  const { keys, speech } = parse('Поверни голову вправо, улыбнись, посмотри в камеру и произнеси приветствие');
  assert.ok(keys.some(({ pose }) => pose.yaw > 0 && pose.smile > 0));
  assert.equal(poseAt(keys, 5).yaw, 0);
  assert.ok(poseAt(keys, 5).smile > 0);
  assert.equal(speech, 'Привет!');
});
test('English commands, opposite directions and quoted dialogue', () => {
  const { keys, speech } = parse('Turn your head left, look up, tilt right and say "Blink, then smile!"');
  const pose = poseAt(keys, 5);
  assert.ok(pose.yaw < 0 && pose.lookY < 0 && pose.roll > 0);
  assert.ok(keys.every(({ pose }) => !pose.blink && !pose.smile));
  assert.equal(speech, 'Blink, then smile!');
  assert.equal(parse('Скажи: «Добрый день, мир!»').speech, 'Добрый день, мир!');
  assert.equal(parse('Скажи Привет, мир!').speech, 'Привет, мир!');
});
test('absolute cues have local attack, peak and release', () => {
  const { keys } = parse('На 1 секунде моргни, на 3 кивни');
  assert.deepEqual(poseAt(keys, 0.5), zero);
  assert.equal(poseAt(keys, 1).blink, 1);
  assert.deepEqual(poseAt(keys, 2), zero);
  assert.ok(poseAt(keys, 3).pitch > 0);
  assert.deepEqual(poseAt(keys, 4), zero);
  assert.ok(poseAt(parse('At 1.5s blink, at 3 seconds smile').keys, 1.5).blink);
  assert.ok(poseAt(parse('На второй секунде моргни').keys, 2).blink);
  assert.ok(poseAt(parse('На 1,5 с моргни').keys, 1.5).blink);
});
test('pauses hold the previous pose and relative timing works', () => {
  const { keys } = parse('На 1 секунде улыбнись, пауза 2 секунды, поверни голову влево');
  assert.deepEqual(poseAt(keys, 1), poseAt(keys, 3));
  assert.ok(poseAt(keys, 5).yaw < 0);
  const relative = parse('Моргни на 1 секунде, через 2 секунды кивни').keys;
  assert.equal(poseAt(relative, 1).blink, 1);
  assert.ok(poseAt(relative, 3).pitch > 0);
});
test('ignore unsupported instructions and negations without turning them into motion', () => {
  for (const text of ['', 'Покажи дом', 'не улыбайся, не моргай', "Don't blink or smile", 'не говори «Привет»']) {
    assert.deepEqual(parse(text).keys, []);
    assert.equal(parse(text).speech, '');
  }
  const { keys } = parse('Не поворачивай голову, слегка улыбнись и не моргай');
  assert.ok(poseAt(keys, 5).smile > 0);
  assert.ok(keys.every(({ pose }) => !pose.blink && !pose.yaw));
});
test('interpolate, hold endpoints and keep bounds for short and simultaneous cues', () => {
  const keys = [{ time: 1, pose: zero }, { time: 2, pose: { ...zero, lookX: -1, yaw: 18 } }];
  assert.deepEqual(poseAt([], 1), zero);
  assert.deepEqual(poseAt(keys, -1), zero);
  assert.deepEqual(poseAt(keys, 1.5), { ...zero, lookX: -0.5, yaw: 9 });
  assert.deepEqual(poseAt(keys, 8), keys[1].pose);
  parse('Blink, nod, smile, look down, frown', 0.2);
  const simultaneous = poseAt(parse('at 1s blink, at 1s smile').keys, 1);
  assert.ok(simultaneous.blink && simultaneous.smile);
});
test('mono PCM drives a bounded, smoothed envelope and closes outside the clip', () => {
  const rate = 16000;
  const samples = Float32Array.from({ length: rate }, (_, i) =>
    i > rate / 4 && i < rate / 2 ? Math.sin(i / 10) * 0.25 : 0);
  const mouth = lipEnvelope(samples, rate);
  for (const t of [-1, 0, 0.1, 0.9, 1, 3]) assert.equal(mouth(t), 0);
  assert.ok(mouth(0.4) > 0.5 && mouth(0.4) <= 1);
  assert.ok(mouth(0.505) > 0 && mouth(0.55) < mouth(0.505));
  assert.equal(lipEnvelope([], 0)(0), 0);
  assert.equal(lipEnvelope(new Float32Array(rate), rate)(0.5), 0);
});
function camera(scores, matrix) {
  const categories = Object.entries(scores).map(([categoryName, score]) => ({ categoryName, score }));
  return cameraPose({ faceBlendshapes: [{ categories }], facialTransformationMatrixes: [{ data: matrix }] });
}
test('MediaPipe blend shapes and column-major head rotation use viewer coordinates', () => {
  const c = Math.cos(0.2), s = Math.sin(0.2);
  const pose = camera({ eyeBlinkLeft: 1, eyeBlinkRight: 1, mouthSmileLeft: 1, mouthSmileRight: 1,
    jawOpen: 0.7, browInnerUp: 0.9, eyeLookInRight: 0.9, eyeLookOutLeft: 0.9, eyeLookDownLeft: 0.6 },
    [c,0,-s,0, 0,1,0,0, s,0,c,0, 1,2,3,1]);
  checkPose(pose);
  assert.ok(pose.yaw > 11 && pose.yaw < 12 && pose.blink > 0.8 && pose.mouth > 0.5);
  assert.ok(pose.smile > 0 && pose.brow > 0 && pose.lookX > 0 && pose.lookY > 0);
  assert.ok(camera({}, [1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1]).pitch > 11);
  assert.ok(camera({}, [c,-s,0,0, s,c,0,0, 0,0,1,0, 0,0,0,1]).roll > 11);
  checkPose(camera({ jawOpen: 3, eyeBlinkLeft: NaN, mouthFrownLeft: 4 }, Array(16).fill(NaN)));
});
test('missing detection gives null and landmarks can supply head rotation', () => {
  assert.equal(cameraPose(null), null);
  assert.equal(cameraPose({ faceLandmarks: [] }), null);
  const landmarks = [];
  landmarks[33] = { x: 0.3, y: 0.4, z: -0.05 };
  landmarks[263] = { x: 0.7, y: 0.5, z: 0.05 };
  const pose = cameraPose({ faceLandmarks: [landmarks] });
  checkPose(pose);
  assert.ok(pose.roll > 0 && pose.yaw > 0);
});
test('natural phrasing, pauses, repetitions and a cue at the clip boundary', () => {
  const { keys } = parse('Моргни два раза, посмотри налево и направо');
  assert.equal(keys.filter(k => k.pose.blink === 1).length, 2);
  assert.ok(keys.some(k => k.pose.lookX < 0) && poseAt(keys, 5).lookX > 0);
  assert.deepEqual(poseAt(parse('Пауза на две секунды, кивни').keys, 2), zero);
  assert.equal(poseAt(parse('Моргни на 5 секунде').keys, 5).blink, 1);
  assert.deepEqual(parse('На 6 секунде моргни').keys, []);
  assert.deepEqual(parse('open browser, маленький киви').keys, []);
  assert.deepEqual(parse('At 1s blink', 0).keys, []);
});
test('speech can include negations, conjunctions and punctuation', () => {
  const { keys, speech } = parse('Не говори «Нет», произнеси «Не моргай и не улыбайся!»');
  assert.equal(speech, 'Не моргай и не улыбайся!');
  assert.deepEqual(keys, []);
  assert.equal(parse("Say 'Yes, and no.' and blink").speech, 'Yes, and no.');
  assert.equal(parse('Скажи Здравствуйте, друзья!').speech, 'Здравствуйте, друзья!');
});

test('indirect cues infer a pose offline and reject unrelated or negated requests', () => {
  assert.ok(poseAt(parse('Радостное выражение лица').keys, 5).smile > 0);
  assert.ok(poseAt(parse('Пожалуйста, сделай сердитое лицо').keys, 5).smile < 0);
  assert.ok(parse('Дай знак согласия головой').keys.some(key => key.pose.pitch > 0));
  assert.equal(parse('Не хлопай глазами').keys.length, 0);
  assert.equal(parse('Подбери ночное освещение').keys.length, 0);
});

test('three dimensional poses and explicit degrees are independent of time cues', () => {
  assert.equal(poseAt(parse('В профиль влево').keys, 5).yaw, -90);
  assert.equal(poseAt(parse('Поверни голову вправо на 125 градусов').keys, 5).yaw, 125);
  assert.equal(poseAt(parse('В 12 секунд поверни голову влево на 120°', 60).keys,12).yaw, -120);
  assert.equal(poseAt(parse('Покажи затылок').keys,5).yaw,180);
  assert.equal(poseAt(parse('Поверни голову вверх на 160 градусов').keys,5).pitch,-90);
  assert.equal(poseAt([{time:0,pose:{...zero,yaw:-180}},{time:120,pose:{...zero,yaw:180}}],60).yaw,0);
});
