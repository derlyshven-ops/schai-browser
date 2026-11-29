'use strict';

const FORMATS = {
  'chat-completions': '/chat/completions',
  responses: '/responses',
  'anthropic-messages': '/messages',
};

function normalizeFormat(value) {
  return Object.hasOwn(FORMATS, value) ? value : 'chat-completions';
}

function setEndpoint(url, format) {
  let prefix = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages)$/, '');
  if (!prefix && ['api.openai.com', 'api.anthropic.com'].includes(url.hostname)) prefix = '/v1';
  url.pathname = prefix + FORMATS[format];
}

function functionCall(id, name, args) {
  return { id, type: 'function', function: { name, arguments: args } };
}

// Adapted from splitSystemPrompt in DeepSeek Harness llm-pi-ai. See THIRD_PARTY_NOTICES.md.
function splitSystemPrompt(messages) {
  let end = 0;
  while (messages[end]?.role === 'system') end++;
  return {
    system: messages.slice(0, end).map((message) => message.content).filter(Boolean).join('\n\n'),
    history: messages.slice(end),
  };
}

function responsesBody({ model, messages, tools }) {
  const { system, history } = splitSystemPrompt(messages);
  const input = history.flatMap((message) => {
    if (message._providerItems) return message._providerItems;
    if (message.role === 'tool') return [{ type: 'function_call_output', call_id: message.tool_call_id, output: message.content }];
    return [{ role: message.role, content: message.content || '' }];
  });
  return {
    model,
    input,
    ...(system ? { instructions: system } : {}),
    ...(tools?.length ? {
      tools: tools.map(({ function: tool }) => ({ type: 'function', ...tool, strict: false })),
      include: ['reasoning.encrypted_content'],
    } : {}),
    store: false,
  };
}

function anthropicBody({ model, messages, tools }) {
  const { system, history } = splitSystemPrompt(messages);
  const turns = [];
  for (const message of history) {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    let content;
    if (message._providerItems) content = message._providerItems;
    else if (message.role === 'tool') {
      content = [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content || '(нет вывода)' }];
    } else if (message.content) content = [{ type: 'text', text: message.content }];
    if (!content?.length) continue;
    if (turns.at(-1)?.role === role) turns.at(-1).content.push(...content);
    else turns.push({ role, content: [...content] });
  }
  return {
    model,
    messages: turns,
    max_tokens: 8192,
    ...(system ? { system } : {}),
    ...(tools?.length ? { tools: tools.map(({ function: tool }) => ({
      name: tool.name, description: tool.description, input_schema: tool.parameters,
    })) } : {}),
  };
}

function responsesMessage(data) {
  if (data.status !== 'completed' || !Array.isArray(data.output)) throw new Error('Responses API не завершил ответ');
  const calls = data.output.filter((item) => item.type === 'function_call')
    .map((item) => functionCall(item.call_id, item.name, item.arguments));
  const content = data.output.flatMap((item) => item.type === 'message' ? item.content || [] : [])
    .map((block) => block.type === 'output_text' ? block.text : block.type === 'refusal' ? block.refusal : '')
    .filter(Boolean).join('\n');
  return { role: 'assistant', content, tool_calls: calls, _providerItems: data.output };
}

function anthropicMessage(data) {
  if (!Array.isArray(data.content)) throw new Error('Messages API вернул некорректный ответ');
  const calls = data.content.filter((part) => part.type === 'tool_use')
    .map((part) => functionCall(part.id, part.name, JSON.stringify(part.input)));
  if (calls.length && data.stop_reason !== 'tool_use') throw new Error('Messages API не завершил вызов инструмента');
  const content = data.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
  return { role: 'assistant', content, tool_calls: calls, _providerItems: data.content };
}

async function chatByFormat({ format, request, endpoint, apiKey, model, messages, tools, signal, onDelta }) {
  const anthropic = format === 'anthropic-messages';
  const makeBody = anthropic ? anthropicBody : responsesBody;
  const res = await request(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(anthropic
        ? { 'anthropic-version': '2023-06-01', ...(apiKey ? { 'x-api-key': apiKey } : {}) }
        : apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(makeBody({ model, messages, tools })),
    signal,
  });
  const parse = anthropic ? anthropicMessage : responsesMessage;
  const reply = parse(await res.json());
  if (reply.content) onDelta?.(reply.content, reply.content);
  return reply;
}

module.exports = { normalizeFormat, setEndpoint, chatByFormat };
