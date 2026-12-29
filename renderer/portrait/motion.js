// Local portrait tracks in viewer coordinates. Angles are degrees, times are seconds.
const neutral = { yaw: 0, pitch: 0, roll: 0, blink: 0, mouth: 0, smile: 0, brow: 0, lookX: 0, lookY: 0 };
const channels = Object.keys(neutral);
const clamp = (x, min = 0, max = 1) => Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : 0;

function bounded(pose) {
  const result = {};
  for (const key of channels) {
    const limit = key === 'pitch' ? 90 : ['yaw', 'roll'].includes(key) ? 180 : 1;
    result[key] = clamp(pose[key], key === 'blink' || key === 'mouth' ? 0 : -limit, limit);
  }
  return result;
}

export function poseAt(keys, time) {
  if (!keys?.length) return { ...neutral };
  const next = keys.findIndex(key => key.time >= time);
  if (next <= 0) return bounded(keys[next === 0 ? 0 : keys.length - 1].pose);
  const a = keys[next - 1], b = keys[next];
  const t = clamp((time - a.time) / (b.time - a.time));
  const mix = t * t * (3 - 2 * t);
  const pose = {};
  for (const key of channels) pose[key] = a.pose[key] + (b.pose[key] - a.pose[key]) * mix;
  return bounded(pose);
}

// A pulse returns to the previous pose. Other channels persist until explicitly changed.
function gesture(text) {
  const amount = /слегка|чуть|немного|slight|gently|a little/.test(text) ? 0.45 : 1;
  const horizontal = /вправо|направо|праву|правый|\bright\b/.test(text) ? 1 :
    /влево|налево|леву|левый|\bleft\b/.test(text) ? -1 : 0;
  const vertical = /вверх|подними|поднять|\b(up|raise)\b/.test(text) ? -1 :
    /вниз|опусти|опустить|\b(down|lower)\b/.test(text) ? 1 : 0;
  const move = (label, change, pulse = 0) => ({ label, change, pulse });
  if (/нейтрал|исходн|расслаб|\b(reset|neutral|relax)\b/.test(text)) return move('нейтрально', neutral);
  if (/в камеру|в объектив|на зрителя|прямо|по центру|\b(camera|straight|center|centre)\b/.test(text))
    return move('в камеру', { yaw: 0, pitch: 0, roll: 0, lookX: 0, lookY: 0 });
  if (/морг[нау]|мигни|мигнуть|\b(?:blink|wink)(?:s|ed|ing)?\b/.test(text)) return move('моргание', { blink: 1 }, 0.12);
  if (/кив[ноа]|кивк|\bnod(?:s|ding|ded)?\b/.test(text)) return move('кивок', { pitch: 12 * amount }, 0.32);
  if (/бров|\b(?:eye)?brows?\b/.test(text))
    return move('брови', { brow: (vertical > 0 || /сдвинь|нахмур/.test(text) ? -1 : 1) * amount });
  if (/улыб|\b(?:smiles?|smiling|grins?|grinning)\b/.test(text)) return move('улыбка', { smile: 0.9 * amount });
  if (/груст|хмур|печал|\b(?:frowns?|frowning|sad|sadly)\b/.test(text)) return move('грусть', { smile: -0.8 * amount, brow: -0.5 * amount });
  if (/удив|\bsurpris/.test(text)) return move('удивление', { brow: amount, mouth: 0.55 * amount });
  const closed = /закр|зажмур|\b(close|shut)/.test(text);
  if (closed || /откр|\bopen/.test(text)) {
    if (/глаз|\beye/.test(text)) return move('глаза', { blink: closed ? 1 : 0 });
    if (/рот|рта|\bmouth/.test(text)) return move('рот', { mouth: closed ? 0 : amount });
  }
  const degrees = text.match(/(\d{1,3})\s*(?:°|градус|deg)/);
  const angle = fallback => degrees ? Number(degrees[1]) : fallback * amount;
  if (/затыл|спиной|back view/.test(text)) return move('затылок', { yaw: 180, pitch: 0, roll: 0 });
  if (/профил|profile/.test(text)) return move('профиль', { yaw: (horizontal || 1) * 90, pitch: 0, roll: 0 });
  if (horizontal || vertical) {
    if (/смотр|взгляд|взгля|глаз|глянь|\b(look|glance|gaze|eyes)/.test(text))
      return move('взгляд', { lookX: horizontal * amount, lookY: vertical * amount });
    if (horizontal && /наклон|склон|\b(tilt|lean)/.test(text))
      return move('наклон', { roll: horizontal * angle(12) });
    if (/повер|повор|голов|лицо|оберни|развер|\b(turn|head|face)/.test(text))
      return move('поворот', { yaw: horizontal * angle(15), pitch: vertical * angle(12) });
  }
  return null;
}

// A small local nearest-neighbour classifier for indirect requests. Explicit
// controls win. Unknown and ambiguous cues produce no movement.
function trigrams(text) {
  const grams = new Set();
  for (const word of text.match(/[a-zа-я]{4,}/g) ?? []) {
    for (let i = 0; i <= word.length - 3; i++) grams.add(word.slice(i, i + 3));
  }
  return grams;
}
const examples = Object.entries({
  'улыбнись': ['сделай веселое лицо','выгляди радостно','радостное выражение','обрадуйся','подними уголки губ','look happy','cheer up','happy expression'],
  'нахмурься': ['огорчись','выгляди расстроенным','опусти уголки губ','сделай сердитое лицо','сердитое выражение','look angry','look upset'],
  'удивись': ['изобрази восторг','сделай изумленное лицо','выгляди пораженным','покажи изумление','look amazed','show astonishment'],
  'кивни': ['покажи согласие','согласись головой','дай знак согласия','приветственный кивок','show agreement'],
  'моргни': ['хлопни ресницами','взмах ресниц','хлопай глазами','bat your eyelashes'],
  'нейтрально': ['успокойся','верни обычное выражение','вернись в начало','спокойное лицо','resting face']
}).map(([command, phrases]) => [command, phrases.map(trigrams)]);
function inferGesture(text) {
  const query = trigrams(text);
  if (query.size < 4) return null;
  const ranked = examples.map(([command, samples]) => {
    const scores = samples.map(sample => {
      let matches = 0;
      for (const term of sample) if (query.has(term)) matches++;
      return matches / Math.sqrt(query.size * sample.size);
    });
    return { command, score: Math.max(...scores) };
  }).sort((a,b) => b.score - a.score);
  return ranked[0].score >= 0.68 && ranked[0].score - ranked[1].score >= 0.14
    ? gesture(ranked[0].command) : null;
}

const ordinals = ['нулевой','первой','второй','третьей','четвертой','пятой','шестой','седьмой','восьмой','девятой','десятой'];
const numbers = { одну: 1, две: 2, три: 3, четыре: 4, пять: 5, one: 1, two: 2, three: 3, four: 4, five: 5 };
const timing = /(?:^|\s)(на|в|через|at|after)\s+(?!\d+\s*(?:градус|°|deg))(?:(\d+(?:\.\d+)?|[а-я]+ой|третьей|одну|две|три|четыре|пять|one|two|three|four|five)(?:\s*(?:секунд[а-я]*|сек|с|s(?:ec(?:onds?)?)?))?|секунду)(?=\s|$)/;
const pause = /(?:^|\s)(?:пауза|подожди|жди|wait|pause)(?=\s|$)(?:\s+(?:на|for))?\s*(\d+(?:\.\d+)?|одну|две|три|четыре|пять|one|two|three|four|five)?/;
const negative = /(^|\s)(не|без|никогда|no|not|never|without|don['’]?t)(?=\s)/;

// Capture speech first so that commands, negations and punctuation within a quote stay literal.
// An unquoted line ends at a sequencing conjunction, semicolon or newline.
const dialogue = /(?<!\p{L})(?:скажи|произнеси|говори|озвучь|say|speak)(?!\p{L})[ \t:—-]*(?:[«"“„]([^»"”“]*)[»"”“]|'([^']*)'|([^;\n]*?)(?=$|[;\n]|,?\s+(?:затем|потом|далее|и|then|and)\s))/giu;

function cues(input, speech) {
  const quotes = [];
  const text = input.replaceAll('\0', '').replace(dialogue, (_, quoted, single, plain) => {
    const line = quoted ?? single ?? plain.trim();
    quotes.push(plain && /^приветствие[.!]?$/i.test(line) ? 'Привет!' : line);
    return '\0' + (quotes.length - 1);
  }).replace(/(\d),(?=\d)/g, '$1.')
    .replace(/(^|\s)(?:затем|потом|далее|и|then|and)\s+/gi, ';');
  const result = [];
  let pending;
  for (const raw of text.split(/(?:[;,\n]|[.!?](?=\s))+/)) {
    let part = raw.trim().toLowerCase().replaceAll('ё', 'е').replace(/[.!?:]+$/, '');
    if (!part) continue;
    if (negative.test(part)) {
      pending = undefined;
      continue;
    }
    const quote = part.match(/\0(\d+)/);
    if (quote) {
      const line = quotes[Number(quote[1])];
      if (line) speech.push(line);
      continue;
    }
    if (/поприветствуй|\bgreet\b/.test(part)) {
      speech.push(part.includes('greet') ? 'Hello!' : 'Привет!');
      continue;
    }
    const hold = part.match(pause);
    if (hold) {
      result.push({ wait: numbers[hold[1]] ?? Number(hold[1] ?? 1), ...pending });
      pending = undefined;
      continue;
    }
    // Don't take «на 90 градусов» for an absolute timestamp.
    const cue = part.match(timing);
    if (cue) {
      const word = cue[2] ?? '1';
      const seconds = numbers[word] ?? (/^\d/.test(word) ? Number(word) : ordinals.indexOf(word));
      if (seconds >= 0) {
        pending = /через|after/.test(cue[1]) ? { after: seconds } : { at: seconds };
        part = part.replace(cue[0], '').trim();
      }
    }
    // Carry the previous verb across "look left and right" and similar commands.
    const previous = result.at(-1)?.change;
    if (/^(налево|направо|влево|вправо|вниз|вверх|left|right|down|up)$/.test(part) && previous) {
      if ('lookX' in previous) part = 'look ' + part;
      else if ('yaw' in previous) part = 'turn ' + part;
      else if ('roll' in previous) part = 'tilt ' + part;
    }
    const action = gesture(part) ?? inferGesture(part);
    if (action) {
      result.push({ ...action, ...pending });
      if (action.pulse && /дважды|два раза|2 раза|\btwice\b/.test(part)) {
        result.push({ ...action, after: action.pulse * 3 });
      }
      pending = undefined;
    }
  }
  return result;
}

// Space untimed actions between consecutive absolute cues, reserving the requested pauses.
function schedule(actions, duration) {
  const events = [];
  let cursor = 0;
  for (let i = 0; i < actions.length;) {
    let j = i + 1;
    while (j < actions.length && actions[j].at === undefined) j++;
    const group = actions.slice(i, j);
    const start = group[0].at ?? cursor;
    const end = Math.min(actions[j]?.at ?? duration, duration);
    let free = end - start, count = 0;
    for (const action of group) {
      free -= (action.wait || 0) + (action.after || 0);
      if (action.wait === undefined && action.at === undefined && action.after === undefined) count++;
    }
    const step = Math.max(0, free / (count + 1));
    cursor = start;
    for (const action of group) {
      cursor += action.after ?? (action.at === undefined && action.wait === undefined ? step : 0);
      if (action.wait !== undefined) cursor += action.wait;
      if (cursor <= duration) events.push({ ...action, time: cursor });
    }
    i = j;
  }
  return events.sort((a, b) => a.time - b.time);
}

export function parseMotion(text, duration) {
  const speech = [], keys = [], labels = [];
  const actions = cues(String(text ?? ''), speech);
  const events = Number.isFinite(duration) && duration > 0 ? schedule(actions, duration) : [];
  const pose = { ...neutral };
  const add = (time, value) => {
    if (keys.at(-1)?.time === time) keys.pop();
    keys.push({ time, pose: bounded(value) });
  };
  for (let i = 0; i < events.length;) {
    const { time } = events[i];
    const peak = {};
    let release = 0, attack = 0;
    while (events[i]?.time === time) {
      const action = events[i++];
      if (!action.change) continue;
      labels.push(action.label);
      if (action.pulse) Object.assign(peak, action.change);
      else Object.assign(pose, action.change);
      release = Math.max(release, action.pulse);
      attack = Math.max(attack, action.pulse || 0.55);
    }
    if (!keys.length) add(0, neutral);
    const previous = keys.at(-1);
    if (attack && time - attack > previous.time) add(time - attack, previous.pose);
    add(time, { ...pose, ...peak });
    if (release && time < duration) {
      const next = events[i]?.time ?? duration;
      add(Math.min(time + release, time + (next - time) / 2), pose);
    }
  }
  if (!labels.length) keys.length = 0;
  else if (keys.at(-1).time < duration) add(duration, pose);
  if (speech.length) labels.push('речь');
  return { keys, speech: speech.join(' '), summary: labels.join(' → ') };
}

// Precompute short RMS windows once. Attack is faster than release to avoid jaw chatter.
export function lipEnvelope(samples, rate) {
  if (!samples?.length || !Number.isFinite(rate) || rate <= 0) return () => 0;
  const width = Math.max(1, Math.round(rate * 0.02));
  const levels = new Float32Array(Math.ceil(samples.length / width));
  let level = 0;
  for (let i = 0; i < levels.length; i++) {
    const start = i * width, end = Math.min(start + width, samples.length);
    let power = 0;
    for (let j = start; j < end; j++) power += samples[j] * samples[j];
    const rms = Math.sqrt(power / (end - start));
    const target = clamp((rms - 0.008) * 5);
    level += (target - level) * (target > level ? 0.8 : 0.36);
    levels[i] = level < 0.005 ? 0 : level;
  }
  return seconds => {
    const sample = seconds * rate;
    if (!(sample >= 0 && sample < samples.length)) return 0;
    const x = sample / width, i = Math.floor(x);
    return levels[i] + ((levels[i + 1] ?? 0) - levels[i]) * (x - i);
  };
}

const degrees = (y, x) => Math.atan2(y, x) * 180 / Math.PI;

export function cameraPose(result) {
  const categories = result?.faceBlendshapes?.[0]?.categories;
  const points = result?.faceLandmarks?.[0];
  const m = result?.facialTransformationMatrixes?.[0]?.data;
  if (!categories?.length && !points?.length && m?.length !== 16) return null;
  const scores = new Map(categories?.map(c => [c.categoryName, clamp(c.score)]));
  const score = name => scores.get(name) || 0;
  const pair = name => (score(name + 'Left') + score(name + 'Right')) / 2;
  const pose = {
    ...neutral,
    blink: pair('eyeBlink'),
    mouth: score('jawOpen'),
    smile: pair('mouthSmile') - pair('mouthFrown'),
    brow: Math.max(score('browInnerUp'), pair('browOuterUp')) - pair('browDown'),
    lookX: (score('eyeLookInRight') + score('eyeLookOutLeft') -
      score('eyeLookInLeft') - score('eyeLookOutRight')) / 2,
    lookY: pair('eyeLookDown') - pair('eyeLookUp'),
  };
  // MediaPipe uses column-major axes, +Y up and +Z towards the camera.
  if (m?.length === 16 && Math.hypot(m[8], m[9], m[10]) > 0) {
    pose.yaw = degrees(m[8], m[10]);
    pose.pitch = degrees(-m[9], Math.hypot(m[8], m[10]));
    pose.roll = degrees(-m[1], m[5]);
  } else if (points?.[33] && points[263]) {
    // Approximate from outer eye corners when the optional matrix was omitted.
    const a = points[33], b = points[263];
    pose.yaw = degrees(b.z - a.z, Math.hypot(b.x - a.x, b.y - a.y));
    pose.roll = degrees(b.y - a.y, b.x - a.x);
    if (points[10] && points[152]) pose.pitch = degrees(points[152].z - points[10].z, points[152].y - points[10].y);
  }
  return bounded(pose);
}
