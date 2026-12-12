'use strict';

const { COMPACT_MARK } = require('./compaction');

function readNativeCalls(message) {
  const toolCalls = message?.tool_calls;
  if (!Array.isArray(toolCalls) || !toolCalls.length) return [];
  if (toolCalls.length > 32) throw new Error('Слишком много вызовов инструментов в одном ответе');
  const ids = new Set();
  return toolCalls.map((call) => {
    const id = call?.id;
    const name = call?.function?.name;
    const json = call?.function?.arguments;
    if (call?.type !== 'function' || typeof id !== 'string' || !id || id.length > 256 ||
        ids.has(id) || !/^[a-zA-Z0-9_-]{1,64}$/.test(name || '') ||
        typeof json !== 'string' || json.length > 250_000) {
      throw new Error('API вернул некорректное описание вызова инструмента');
    }
    ids.add(id);
    let args;
    try { args = JSON.parse(json); } catch (_) { /* reported to model */ }
    const invalidArgs = !args || typeof args !== 'object' || Array.isArray(args);
    const native = { id, type: 'function', function: { name, arguments: json } };
    return { name, args: invalidArgs ? {} : args, invalidArgs, native };
  });
}

function nativeAssistantMessage(message, calls) {
  const reasoning = message.reasoning_content;
  if (typeof reasoning === 'string' && reasoning.length > 1_000_000) throw new Error('Слишком длинный ответ API');
  return {
    role: 'assistant',
    content: message.content || null,
    tool_calls: calls.map((call) => call.native),
    ...(Array.isArray(message.reasoning_details) ? { reasoning_details: message.reasoning_details } : {}),
    ...(message._providerItems ? { _providerItems: message._providerItems } : {}),
    ...(typeof reasoning === 'string' ? { reasoning_content: reasoning } : {}),
  };
}

function projectNativeMessages(messages, keepRecent = 6) {
  return messages.flatMap((message, index) => {
    if (message.native) {
      if (index < messages.length - keepRecent && message.pruned) {
        return message.native.map((part) => part.role === 'tool' && part.content.length > 400
          ? { ...part, content: part.content.slice(0, 300) + '\n…[старый результат свёрнут]' }
          : part);
      }
      return message.native;
    }
    const role = message.content.startsWith(COMPACT_MARK) ? 'user' : message.role;
    return [{ role, content: message.content }];
  });
}

module.exports = { readNativeCalls, nativeAssistantMessage, projectNativeMessages };
