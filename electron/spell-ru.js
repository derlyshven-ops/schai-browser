'use strict';

/**
 * Russian context-menu suggestions.
 * Chromium's dictionary often returns nothing for a missing letter.
 * We generate Damerau–Levenshtein edits 1–2 and look them up in a
 * frequency-ranked word list (no huge binary Hunspell dump).
 */

const { WORDS, FREQ, COMMON } = require('./spell-ru-words');

const CYR = 'абвгдежзийклмнопрстуфхцчшщъыьэюя';
const DICT = new Set(WORDS);
const MAX_EDITS2_LEN = 12;

function normalize(word) {
  return String(word || '')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е');
}

function freqOf(word) {
  const n = FREQ.get(word);
  return Number.isFinite(n) ? n : 1;
}

/** Damerau–Levenshtein with early exit (ins/del/sub/transpose). */
function distance(a, b, limit = 2) {
  if (a === b) return 0;
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > limit) return 99;
  if (!al) return bl > limit ? 99 : bl;
  if (!bl) return al > limit ? 99 : al;
  const prev = new Array(bl + 1);
  const cur = new Array(bl + 1);
  const prev2 = new Array(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    let rowMin = cur[0];
    for (let j = 1; j <= bl; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      cur[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > limit) return 99;
    for (let j = 0; j <= bl; j++) {
      prev2[j] = prev[j];
      prev[j] = cur[j];
    }
  }
  return prev[bl];
}

function edits1(word) {
  const out = [];
  const seen = new Set();
  const push = (w) => {
    if (!w || seen.has(w)) return;
    seen.add(w);
    out.push(w);
  };
  const n = word.length;
  for (let i = 0; i < n; i++) {
    push(word.slice(0, i) + word.slice(i + 1));
  }
  for (let i = 0; i < n - 1; i++) {
    push(word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2));
  }
  for (let i = 0; i < n; i++) {
    const left = word.slice(0, i);
    const right = word.slice(i + 1);
    for (const ch of CYR) push(left + ch + right);
  }
  for (let i = 0; i <= n; i++) {
    const left = word.slice(0, i);
    const right = word.slice(i);
    for (const ch of CYR) push(left + ch + right);
  }
  return out;
}

function collectKnown(edits, dest) {
  for (const w of edits) {
    if (DICT.has(w)) dest.add(w);
  }
}

function suggest(raw, limit = 5) {
  const word = normalize(raw);
  if (!word || word.length < 2 || word.length > 24) return [];
  if (!/[а-я]/i.test(word)) return [];
  if (DICT.has(word) && !COMMON.has(word)) return [];

  const out = [];
  const mapped = COMMON.get(word);
  if (mapped) out.push(mapped);

  const known = new Set();
  const e1 = edits1(word);
  collectKnown(e1, known);

  if (known.size < limit && word.length >= 3 && word.length <= MAX_EDITS2_LEN) {
    const cap = Math.min(e1.length, word.length <= 6 ? 220 : 140);
    for (let i = 0; i < cap && known.size < 24; i++) {
      collectKnown(edits1(e1[i]), known);
    }
  }

  if (known.size < 2) {
    const maxDist = word.length <= 4 ? 1 : 2;
    const first = word[0];
    for (const cand of WORDS) {
      if (cand === word) continue;
      if (Math.abs(cand.length - word.length) > maxDist) continue;
      if (cand.length >= 4 && word.length >= 4 && cand[0] !== first && cand[1] !== word[1]) {
        continue;
      }
      const d = distance(word, cand, maxDist);
      if (d <= maxDist) known.add(cand);
    }
  }

  const scored = [];
  for (const cand of known) {
    if (cand === word || out.includes(cand)) continue;
    const d = distance(word, cand, 2);
    if (d > 2) continue;
    scored.push({ cand, d, freq: freqOf(cand) });
  }
  scored.sort((a, b) => a.d - b.d || b.freq - a.freq || a.cand.length - b.cand.length);
  for (const row of scored) {
    out.push(row.cand);
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

module.exports = { suggest, normalize, distance, edits1 };
