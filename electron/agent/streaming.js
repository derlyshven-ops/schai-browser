'use strict';

/**
 * OpenAI-compatible streaming parser for chat.completions
 */

const { schaiFetch, isAbortError, abortError } = require('./http-fetch');

async function streamChatCompletion({ endpoint, headers, body, onDelta, onActivity, signal, request = schaiFetch }) {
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
    const choice = data.choices?.[0];
    if (choice?.message?.tool_calls?.length && ['length', 'content_filter'].includes(choice.finish_reason)) {
      throw new Error('Вызов инструмента в ответе API усечён');
    }
    return choice?.message || { role: 'assistant', content: '' };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason;
  let streamFinished = false;
  const toolCalls = new Map();
  const abortRead = () => { void reader.cancel().catch(() => {}); };
  if (signal?.aborted) {
    abortRead();
    throw abortError();
  }
  signal?.addEventListener?.('abort', abortRead, { once: true });

  try {
    while (!streamFinished) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw abortError();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (buffer.length > 2_000_000) throw new Error('Слишком большой пакет ответа API');
      const parts = buffer.split('\n');
      buffer = done ? '' : parts.pop() || '';
      for (const line of parts) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (data === '[DONE]') {
          streamFinished = true;
          break;
        }
        let json;
        try {
          json = JSON.parse(data);
        } catch (_) {
          continue;
        }
        if (json.error) throw new Error('API прервал поток ответа');
        const choice = json.choices?.[0];
        const delta = choice?.delta;
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (typeof delta?.content === 'string') {
          content += delta.content;
          onDelta?.(delta.content, content);
        }
        if (typeof delta?.reasoning_content === 'string') {
          reasoning += delta.reasoning_content;
          onActivity?.();
        }
        for (const part of delta?.tool_calls || []) {
          const index = part.index ?? 0;
          if (!Number.isInteger(index) || index < 0 || index >= 32) throw new Error('Слишком много вызовов инструментов');
          const call = toolCalls.get(index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (part.id) call.id = part.id;
          if (part.type) call.type = part.type;
          call.function.name += part.function?.name || '';
          call.function.arguments += part.function?.arguments || '';
          if (call.function.arguments.length > 250_000) throw new Error('Слишком большой аргумент инструмента');
          toolCalls.set(index, call);
          onActivity?.();
        }
        if (reasoning.length + content.length > 1_000_000) throw new Error('Слишком длинный ответ API');
      }
      if (done) break;
    }
    if (toolCalls.size && ((!streamFinished && finishReason !== 'tool_calls') || ['length', 'content_filter'].includes(finishReason))) {
      throw new Error('Поток завершился до подтверждения вызова инструмента');
    }
    const message = { role: 'assistant', content };
    if (reasoning) message.reasoning_content = reasoning;
    if (toolCalls.size) message.tool_calls = [...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    return message;
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw abortError();
    throw err;
  } finally {
    signal?.removeEventListener?.('abort', abortRead);
    await reader.cancel().catch(() => {});
  }
}

async function chatCompletion({ endpoint, headers, body, stream, onDelta, onActivity, signal, request = schaiFetch }) {
  if (stream) {
    try {
      return await streamChatCompletion({ endpoint, headers, body, onDelta, onActivity, signal, request });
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
  const choice = data.choices?.[0];
  if (choice?.message?.tool_calls?.length && ['length', 'content_filter'].includes(choice.finish_reason)) {
    throw new Error('Вызов инструмента в ответе API усечён');
  }
  return choice?.message || { role: 'assistant', content: '' };
}

module.exports = { chatCompletion, streamChatCompletion };
