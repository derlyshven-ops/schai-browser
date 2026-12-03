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
  let prepared = null;
  function prepare(text) {
    const question = String(text || '').trim().slice(0, 4000);
    if (!question) return;
    prepared = {
      question,
      at: Date.now(),
      context: Promise.resolve(window.schaiBrowser?.contextForQuestion?.(question)).catch(() => null),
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
      const url = new URL(typeof input === 'string' ? input : input?.url || input, location.href);
      if (url.origin === location.origin && chatPaths.has(url.pathname) &&
          String(init?.method).toUpperCase() === 'POST' && typeof init.body === 'string') {
        const body = JSON.parse(init.body);
        const latest = Array.isArray(body.messages) ? body.messages.at(-1) : null;
        const question = withoutAutomaticSearch(
          latest?.role === 'user' ? String(latest.content || '') : typeof body.text === 'string' ? body.text : '',
        ).slice(0, 4000);
        let timer;
        const maxWait = new Promise((resolve) => { timer = setTimeout(resolve, 1800); });
        let page;
        try {
          if (question) {
            const fromComposer = prepared?.question === question && Date.now() - prepared.at < 60_000;
            page = await Promise.race([
              fromComposer ? prepared.context : window.schaiBrowser?.contextForQuestion?.(question),
              maxWait,
            ]);
          }
        } finally {
          clearTimeout(timer);
        }
        if (page?.block && !init.signal?.aborted) {
          const content = (value) => withoutAutomaticSearch(String(value)) + '\n\n' + page.block;
          if (typeof body.text === 'string') body.text = content(body.text);
          if (latest?.role === 'user') latest.content = content(latest.content);
          if (!page.keepWebSearch) body.webSearch = false;
          rewritten = { ...init, body: JSON.stringify(body) };
        }
      }
    } catch {
      // A context read should never prevent the original chat request.
    }
    return request.call(this, input, rewritten);
  };
}

module.exports = { installPanelChatContext };
