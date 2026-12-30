'use strict';

// This runs in the webpage world of the dedicated Schai GPT panel only.
function installPanelChatContext() {
  const request = window.fetch;
  const chatPaths = new Set([
    '/api/persona-gpt/chat-stream',
    '/api/persona/api/chat/message',
    '/api/persona/api/chat/message/stream',
  ]);

  function withoutAutomaticSearch(content) {
    return content.split(/\n\n\[СЕГОДНЯ [^\n]*результаты поиска в интернете\./i, 1)[0].trim();
  }

  const ordinaryTimeoutMs = 1800;
  const pageTimeoutMs = 6000;

  function readContext(question) {
    return Promise.resolve().then(() => window.schaiBrowser?.contextForQuestion?.(question)).catch(() => null);
  }

  function messageText(content) {
    if (typeof content === 'string') return withoutAutomaticSearch(content);
    if (!Array.isArray(content)) return '';
    return content.map(part => typeof part?.text === 'string' ? withoutAutomaticSearch(part.text) : '').join('\n');
  }

  window.fetch = async function (input, init) {
    let rewritten = init;
    try {
      const requestInput = input instanceof Request ? input : null;
      const url = new URL(requestInput?.url || input, location.href);
      const method = String(init?.method ?? requestInput?.method).toUpperCase();
      const signal = init?.signal ?? requestInput?.signal;
      if (url.origin === location.origin && chatPaths.has(url.pathname) && method === 'POST' && !signal?.aborted) {
        const rawBody = init?.body ?? (requestInput ? await requestInput.clone().text() : null);
        if (typeof rawBody !== 'string') return request.call(this, input, init);
        const body = JSON.parse(rawBody);
        const latest = Array.isArray(body.messages) ? body.messages.at(-1) : null;
        const inputText = messageText(body.text);
        const message = latest?.role === 'user' ? messageText(latest.content) : '';
        const fullQuestion = [...new Set([message, inputText].filter(Boolean))].join('\n');
        const question = fullQuestion.slice(0, 4000);
        if (question) {
          const context = readContext(question);
          const usesPage = window.schaiBrowser?.questionUsesPage?.(question);
          const timeoutMs = usesPage ? pageTimeoutMs : ordinaryTimeoutMs;
          let timer;
          let stopWaiting;
          const maxWait = new Promise((resolve) => {
            stopWaiting = () => resolve(null);
            timer = setTimeout(stopWaiting, timeoutMs);
            if (signal?.aborted) stopWaiting();
            else signal?.addEventListener?.('abort', stopWaiting, { once: true });
          });
          let page;
          try {
            page = await Promise.race([
              context,
              maxWait,
            ]);
          } finally {
            clearTimeout(timer);
            signal?.removeEventListener?.('abort', stopWaiting);
          }
          const suppress = window.schaiBrowser?.suppressWebSearch?.(fullQuestion) || (page?.block && !page.keepWebSearch);
          const block = page?.block || (usesPage && suppress
            ? '[Снимок открытой вкладки недоступен. Сообщи об этом и не угадывай содержимое страницы.]' : '');
          if ((block || suppress) && !signal?.aborted) {
            const content = (value) => withoutAutomaticSearch(String(value)) + (block ? '\n\n' + block : '');
            if (typeof body.text === 'string') body.text = content(body.text);
            if (latest?.role === 'user' && typeof latest.content === 'string') latest.content = content(latest.content);
            if (latest?.role === 'user' && Array.isArray(latest.content)) {
              const parts = latest.content.filter(part => typeof part?.text === 'string');
              for (const part of parts) part.text = withoutAutomaticSearch(part.text);
              if (parts.length) parts.at(-1).text = content(parts.at(-1).text);
            }
            if (suppress) body.webSearch = false;
            rewritten = { ...init, body: JSON.stringify(body) };
          }
        }
      }
    } catch {
      // A context read should never prevent the original chat request.
    }
    return request.call(this, input, rewritten);
  };
}

module.exports = { installPanelChatContext };
