'use strict';

/**
 * OpenAI-compatible streaming parser for chat.completions
 */

const { schaiFetch, isAbortError, abortError } = require('./http-fetch');

async function streamChatCompletion({ endpoint, headers, body, onDelta, signal, request = schaiFetch }) {
  const res = await request(endpoint, {
    method: 'POST',
    headers: { ...headers, Accept: 'text/event-stream' },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Schai API ${res.status}: ${errText.slice(0, 400)}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream') && !contentType.includes('stream')) {
    // Fallback to non-stream JSON
    const data = await res.json();
    return data.choices?.[0]?.message || { role: 'assistant', content: '' };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  /** @type {any[]} */
  const toolCalls = [];

  const abortRead = () => {
    try {
      reader.cancel();
    } catch (_) {
      /* ignore */
    }
  };
  if (signal?.aborted) {
    abortRead();
    throw abortError();
  }
  signal?.addEventListener?.('abort', abortRead, { once: true });

  try {
  while (true) {
    if (signal?.aborted) {
      abortRead();
      throw abortError();
    }
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = done ? '' : parts.pop() || '';
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') continue;
      let json;
      try {
        json = JSON.parse(data);
      } catch (_) {
        continue;
      }
      if (json.error) throw new Error('API прервал поток ответа');
      {
        const delta = json.choices?.[0]?.delta || {};
        if (delta.content) {
          content += delta.content;
          if (onDelta) onDelta(delta.content, content);
        }
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCalls[idx]) {
              toolCalls[idx] = {
                id: tc.id || `call_${idx}`,
                type: 'function',
                function: { name: '', arguments: '' },
              };
            }
            if (tc.id) toolCalls[idx].id = tc.id;
            if (tc.function?.name) toolCalls[idx].function.name += tc.function.name;
            if (tc.function?.arguments) {
              toolCalls[idx].function.arguments += tc.function.arguments;
            }
          }
        }
      }
    }
    if (done) break;
  }

  const message = { role: 'assistant', content };
  if (toolCalls.length) message.tool_calls = toolCalls;
  return message;
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw abortError();
    throw err;
  } finally {
    signal?.removeEventListener?.('abort', abortRead);
  }
}

async function chatCompletion({ endpoint, headers, body, stream, onDelta, signal, request = schaiFetch }) {
  if (stream) {
    try {
      return await streamChatCompletion({ endpoint, headers, body, onDelta, signal, request });
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw abortError();
      // retry non-stream once
      if (request !== schaiFetch || String(err.message || '').includes('API')) throw err;
    }
  }

  const res = await request(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, stream: false }),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Schai API ${res.status}: ${errText.slice(0, 400)}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message || { role: 'assistant', content: '' };
}

module.exports = { chatCompletion, streamChatCompletion };
