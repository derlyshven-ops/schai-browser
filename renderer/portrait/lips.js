// All tracks use seconds on the decoded PCM timeline. The same sampler serves
// playback, arbitrary seeks and offline frame export.
const pose = (mouth, round = 0, wide = 0, press = 0, teeth = 0) =>
  Object.freeze({ mouth, round, wide, press, teeth });

export const shapes = Object.freeze({
  REST: pose(0),
  MBP: pose(0, 0, 0, 1),
  FV: pose(.09, 0, .26, .34, 1),
  A: pose(.93, .05, .12),
  E: pose(.55, 0, .56, 0, .29),
  I: pose(.28, 0, .96, 0, .54),
  O: pose(.64, .82),
  U: pose(.29, 1),
  S: pose(.12, 0, .54, 0, .9),
  SH: pose(.22, .48, 0, 0, .64),
  T: pose(.19, 0, .27, 0, .49),
  L: pose(.37, 0, .27, 0, .46),
  R: pose(.32, .29, .08, 0, .21),
  K: pose(.33, 0, .1)
});
const controls = Object.keys(shapes.REST);
const clamp = value => Math.min(1, Math.max(0, value));

// English diphthongs have one eSpeak onset but two lip targets. Keep derived
// targets private so that the original phoneme times remain available to edit.
function targets(cues, duration) {
  const events = [];
  if (cues[0]?.time > 0) events.push({ time: 0, shape: 'REST' });
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i], end = cues[i+1]?.time ?? duration;
    const span = end - cue.time;
    // A short stop between consonants needn't force the whole jaw to relax.
    if (cue.shape === 'REST' && i && i+1 < cues.length && span < .04) continue;
    events.push(cue);
    if (span < .09 || !cue.phoneme) continue;
    const sound = cue.phoneme.replace(/[ˈˌː]/gu, '');
    const tail = /^(aɪ|eɪ|ɔɪ)$/u.test(sound) ? 'I' : /^(aʊ|oʊ)$/u.test(sound) ? 'U' : null;
    if (tail && ['A','E','O'].includes(cue.shape)) events.push({ time: cue.time + span * .65, shape: tail });
  }
  return events;
}

// Ease towards the next target while still speaking the current sound.
// A bilabial already needs full contact at onset, even for a short /p/.
function sampler(events, duration, levels) {
  const keys = [];
  for (let i = 0; i < events.length; i++) {
    const { time, shape } = events[i];
    let lag = 0;
    if (i) {
      const prev = events[i-1];
      // Keep contact through the first 3/4 of short stops. At 24 fps a
      // typical 34 ms /p/ could otherwise open and close between two frames.
      const lead = Math.min(shape === 'MBP' ? .072 : .048, (time - prev.time) * (prev.shape === 'MBP' ? .25 : .48));
      keys.push({ time: time - lead, value: shapes[prev.shape] });
      lag = shape === 'MBP' ? -Math.min(.02, lead * .6) :
        Math.min(.028, ((events[i+1]?.time ?? duration) - time) * .35);
    }
    keys.push({ time: time + lag, value: shapes[shape] });
  }
  return t => {
    if (!(t >= 0 && t < duration) || !keys.length) return { ...shapes.REST };
    let lo = 0, hi = keys.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid].time <= t) lo = mid;
      else hi = mid;
    }
    const a = keys[lo], b = keys[hi];
    const result = { ...a.value };
    if (b) {
      const x = clamp((t - a.time) / (b.time - a.time));
      const weight = x*x*(3 - 2*x);
      for (const c of controls) result[c] += (b.value[c] - a.value[c]) * weight;
    }
    if (levels) {
      const frame = t / hop, index = Math.floor(frame);
      const level = levels[index], next = levels[index+1] ?? level;
      result.mouth *= .54 + .46 * (level + (next - level) * (frame - index));
    }
    return result;
  };
}

// A 32 ms Hann window at 16 kHz resolves vowel bands to 31.25 Hz. Resample
// by averaging each input interval and reuse all FFT storage for the clip.
const hop = .016;
const size = 512;
function spectrum(samples, rate) {
  const re = new Float64Array(size), im = new Float64Array(size);
  const cos = new Float64Array(size), sin = new Float64Array(size);
  const reverse = new Uint16Array(size);
  for (let i = 0; i < size; i++) {
    cos[i] = Math.cos(2*Math.PI*i/size);
    sin[i] = Math.sin(2*Math.PI*i/size);
    reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * (size >> 1));
  }
  return time => {
    const step = rate / 16000, first = time*rate - size/2*step;
    for (let i = 0; i < size; i++) {
      const start = Math.floor(first + i*step);
      const end = Math.max(start+1, Math.floor(first + (i+1)*step));
      let sample = 0;
      for (let j = start; j < end; j++) sample += samples[j] || 0;
      re[reverse[i]] = sample / (end - start) * (.5 - .5*cos[i]);
    }
    im.fill(0);
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (2*half);
      for (let i = 0; i < size; i += half*2) {
        for (let j = 0; j < half; j++) {
          const a = i+j, b = a+half, w = j*stride;
          const r = re[b]*cos[w] + im[b]*sin[w];
          const f = im[b]*cos[w] - re[b]*sin[w];
          re[b] = re[a]-r; im[b] = im[a]-f;
          re[a] += r; im[a] += f;
        }
      }
    }
    // Ignore DC and low rumble. Compare energy near F1 and F2 with the
    // frication bands. This is an acoustic estimate, not a transcription.
    let total = 0, low = 0, open = 0, back = 0, front = 0, hiss = 0, high = 0;
    for (let i = 3; i < Math.min(size/2, rate/62.5); i++) {
      const power = re[i]*re[i] + im[i]*im[i];
      total += power;
      if (i < 14) low += power;             // < 440 Hz
      else if (i < 22) back += power;       // 440–690 Hz
      else if (i < 30) open += power;       // 690–940 Hz
      else if (i < 43) back += power;       // 940–1340 Hz
      else if (i >= 55 && i < 96) front += power;
      else if (i >= 96 && i < 144) hiss += power;
      else if (i >= 144) high += power;
    }
    let shape = 'E';
    if (high > .29*total) shape = 'S';
    else if (hiss + high > .38*total) shape = 'SH';
    else if (hiss + high > .18*total && low < .35*total) shape = 'FV';
    else if (front > .1*total) shape = low > back + open ? 'I' : 'E';
    else if (open > .34*total && low < .36*total) shape = 'A';
    else if (low > .36*total && back + open > .05*total) shape = 'U';
    else if (back > .38*total) shape = 'O';
    return { shape, rms: Math.sqrt(total * 16/3) / size };
  };
}

function estimate(samples, rate, duration) {
  const analyse = spectrum(samples, rate);
  const frames = Array.from({length: Math.ceil(duration/hop)}, (_, i) => analyse(i*hop));
  const sorted = frames.map(f => f.rms).sort((a,b) => a-b);
  const peak = Math.max(.001, sorted[Math.floor(sorted.length*.95)]);
  const floor = sorted[Math.floor(sorted.length*.1)];
  const gate = Math.max(.002, peak*.02, floor < peak*.3 ? floor*1.8 : 0);
  const levels = [], cues = [];
  for (let i = 0; i < frames.length; i++) {
    const { shape, rms } = frames[i];
    const prev = frames[i-1] ?? frames[i], next = frames[i+1] ?? frames[i];
    levels.push(Math.sqrt(clamp((prev.rms + 2*rms + next.rms) / (4*peak))));
    // Suppress isolated one-frame fluctuations in the spectrum.
    const stable = prev.shape === next.shape ? prev.shape : shape;
    const label = rms <= gate ? 'REST' : stable;
    if (label !== cues.at(-1)?.shape) cues.push({time: i*hop, shape: label, phoneme: ''});
  }
  for (let i = 1; i+1 < cues.length; i++) {
    const gap = cues[i+1].time - cues[i].time;
    if (cues[i].shape === 'REST' && gap >= .032 && gap <= .096) cues[i].shape = 'MBP';
  }
  return { cues, levels };
}

export function analyseSpeech(samples, rate, cues) {
  if (!samples?.length || !Number.isFinite(rate) || rate <= 0) {
    return { at: () => ({ ...shapes.REST }), cues: [] };
  }
  const duration = samples.length / rate;
  let levels;
  if (!Array.isArray(cues) || !cues.length || !cues.every((cue, i) =>
    Number.isFinite(cue?.time) && cue.time >= 0 && cue.time <= duration + .001 &&
    (!i || cue.time > cues[i-1].time) && Object.hasOwn(shapes, cue.shape))) {
    ({ cues, levels } = estimate(samples, rate, duration));
  }
  return { at: sampler(targets(cues, duration), duration, levels), cues };
}
