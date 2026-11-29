'use strict';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function isAbortError(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR') return true;
  return /^(aborted|AbortError|The operation was aborted)/i.test(String(err.message || err));
}

function abortError(message = 'aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function isTransientNetwork(err) {
  if (isAbortError(err)) return false;
  const msg = String(err?.message || err || '');
  return /fetch failed|Failed to fetch|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|network|CERT|UNABLE_TO|socket|TLS/i.test(
    msg
  );
}

/**
 * Chromium net.fetch first (same TLS as the browser), then Node fetch with retries.
 * Node fetch() often throws bare "fetch failed" on RU networks / VPN / MITM.
 */
async function schaiFetch(url, options = {}, { retries = 2 } = {}) {
  if (options.signal?.aborted) throw abortError();
  let lastErr;
  try {
    const { net } = require('electron');
    if (typeof net?.fetch === 'function') {
      return await net.fetch(url, options);
    }
  } catch (err) {
    if (isAbortError(err) || options.signal?.aborted) throw abortError();
    lastErr = err;
  }
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (options.signal?.aborted) throw abortError();
    try {
      return await fetch(url, options);
    } catch (err) {
      if (isAbortError(err) || options.signal?.aborted) throw abortError();
      lastErr = err;
      if (attempt < retries) await sleep(400 * (attempt + 1));
    }
  }
  const raw = String(lastErr?.message || lastErr || 'fetch failed');
  if (isTransientNetwork(lastErr)) {
    throw new Error(`Сеть недоступна (${raw}). Проверьте интернет, VPN или повторно войдите на schai.ru.`);
  }
  throw lastErr instanceof Error ? lastErr : new Error(raw);
}

module.exports = { schaiFetch, isTransientNetwork, isAbortError, abortError };
