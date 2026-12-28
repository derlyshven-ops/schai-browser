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

  const composer = '[data-composer-input="true"]';
  const preparedLifetimeMs = 1800;
  const ordinaryTimeoutMs = 1800;
  const pageTimeoutMs = 6000;
  let prepared = null;

  function readContext(question) {
    return Promise.resolve().then(() => window.schaiBrowser?.contextForQuestion?.(question)).catch(() => null);
  }

  function prepare(text) {
    const question = String(text || '').trim().slice(0, 4000);
    if (!question) return;
    prepared = {
      question,
      at: Date.now(),
      context: readContext(question),
    };
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.target?.matches?.(composer)) {
      prepare(event.target.value);
    }
  }, true);
  document.addEventListener('click', (event) => {
    if (!event.target?.closest?.('button[aria-label="Отправить"],button[title="Отправить"]')) return;
    const input = [...document.querySelectorAll(composer)].find((element) => element.value?.trim() && element.getClientRects().length);
    prepare(input?.value);
  }, true);
  window.addEventListener('schai:desktop-ask', (event) => prepare(event.detail?.text), true);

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
        const question = withoutAutomaticSearch(
          latest?.role === 'user' ? String(latest.content || '') : typeof body.text === 'string' ? body.text : '',
        ).slice(0, 4000);
        if (question) {
          const fromComposer = prepared?.question === question && Date.now() - prepared.at < preparedLifetimeMs;
          const context = fromComposer ? prepared.context : readContext(question);
          if (prepared?.question === question) prepared = null;
          const timeoutMs = window.schaiBrowser?.questionUsesPage?.(question) ? pageTimeoutMs : ordinaryTimeoutMs;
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
          if (page?.block && !signal?.aborted) {
            const content = (value) => withoutAutomaticSearch(String(value)) + '\n\n' + page.block;
            if (typeof body.text === 'string') body.text = content(body.text);
            if (latest?.role === 'user') latest.content = content(latest.content);
            if (!page.keepWebSearch) body.webSearch = false;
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
