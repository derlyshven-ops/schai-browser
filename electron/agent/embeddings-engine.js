'use strict';

/**
 * Neural embeddings via @xenova/transformers (all-MiniLM-L6-v2, 384-d).
 * Lazy-loads the model once; falls back to dense hashed projection if unavailable.
 */

const crypto = require('crypto');

const DIM = 384;
let pipelinePromise = null;
let backend = 'pending';

function l2Normalize(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i += 1) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) out[i] = vec[i] / norm;
  return out;
}

function hashEmbed(text) {
  const vec = new Float32Array(DIM);
  const tokens = String(text || '')
    .toLowerCase()
    .split(/[^a-zа-яё0-9_]+/i)
    .filter((t) => t.length >= 2);
  if (!tokens.length) return l2Normalize(vec);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const h = crypto.createHash('sha256').update(tok).digest();
    for (let d = 0; d < DIM; d += 1) {
      const byte = h[d % h.length];
      vec[d] += ((byte / 255) * 2 - 1) / Math.sqrt(tokens.length);
    }
    if (i + 1 < tokens.length) {
      const bigram = `${tok}_${tokens[i + 1]}`;
      const h2 = crypto.createHash('sha256').update(bigram).digest();
      for (let d = 0; d < DIM; d += 1) {
        const byte = h2[d % h2.length];
        vec[d] += ((byte / 255) * 2 - 1) * 0.5 / Math.sqrt(tokens.length);
      }
    }
  }
  return l2Normalize(vec);
}

async function getPipeline() {
  if (pipelinePromise) return pipelinePromise;
  pipelinePromise = (async () => {
    try {
      const { pipeline, env } = require('@xenova/transformers');
      // Keep cache inside userData-friendly default; allow offline after first download.
      env.allowLocalModels = true;
      env.useBrowserCache = false;
      const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
        quantized: true,
      });
      backend = 'minilm-l6-v2';
      return extractor;
    } catch (err) {
      backend = `hash-fallback:${err.message || err}`;
      return null;
    }
  })();
  return pipelinePromise;
}

async function embedText(text, { maxChars = 2000 } = {}) {
  const input = String(text || '').slice(0, maxChars);
  if (!input.trim()) return new Float32Array(DIM);
  const extractor = await getPipeline();
  if (!extractor) return hashEmbed(input);
  try {
    const output = await extractor(input, { pooling: 'mean', normalize: true });
    const data = output?.data || output;
    const arr = data instanceof Float32Array ? data : new Float32Array(data);
    if (arr.length >= DIM) return arr.slice(0, DIM);
    const padded = new Float32Array(DIM);
    padded.set(arr);
    return l2Normalize(padded);
  } catch {
    backend = 'hash-fallback:runtime';
    return hashEmbed(input);
  }
}

function cosineDense(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let score = 0;
  for (let i = 0; i < a.length; i += 1) score += a[i] * b[i];
  return score;
}

function getBackend() {
  return backend;
}

function embeddingDim() {
  return DIM;
}

module.exports = {
  embedText,
  cosineDense,
  getBackend,
  embeddingDim,
  hashEmbed,
};
