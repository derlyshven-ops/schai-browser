'use strict';

/**
 * Preload for the agent-slot WebContentsView (schai.ru persona-gpt).
 * Always expose window.schaiBrowser: this file is attached only to the
 * panel view. Do not eval the page world from this preload.
 */

const { exposeSchaiBrowser } = require('./schai-browser-bridge');
const { ipcRenderer } = require('electron');

exposeSchaiBrowser('https://schai.ru/');

function installPageSkillCloseButton() {
  let closed = false;
  const sync = () => {
    const labels = [...document.querySelectorAll('span')].filter(
      (el) => el.childNodes.length === 1 && String(el.textContent || '').trim() === 'Вкладка'
    );
    for (const label of labels) {
      const chip = label.parentElement;
      if (!chip || !String(chip.textContent || '').includes('Вкладка')) continue;
      if (closed) {
        chip.style.display = 'none';
        continue;
      }
      if (chip.querySelector('[data-schai-page-skill-close]')) continue;
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = '✕';
      close.title = 'Закрыть навык «Вкладка»';
      close.setAttribute('aria-label', 'Отключить навык «Вкладка»');
      close.setAttribute('data-schai-page-skill-close', 'true');
      close.className =
        'ml-0.5 rounded-full px-1 text-[var(--text-muted)] hover:bg-[rgba(0,0,0,0.25)] hover:text-[var(--text-main)]';
      close.addEventListener(
        'click',
        async (event) => {
          event.preventDefault();
          event.stopPropagation();
          try {
            const result = await ipcRenderer.invoke('schai:set-agent-page-control', false);
            if (result?.ok) {
              closed = true;
              chip.style.display = 'none';
            }
          } catch (_) {
            /* keep the chip visible if desktop rejected the action */
          }
        },
        true
      );
      chip.appendChild(close);
    }
  };
  const start = () => {
    // Show the chip only while the panel may really act on the page (not merely read it).
    ipcRenderer
      .invoke('schai:page-status')
      .then((status) => {
        if (status && status.pageControl === false) {
          closed = true;
          sync();
        }
      })
      .catch(() => {});
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setInterval(async () => {
      if (!closed) return;
      try {
        const status = await ipcRenderer.invoke('schai:page-status');
        if (status?.pageControl) {
          closed = false;
          for (const label of document.querySelectorAll('span')) {
            if (label.childNodes.length !== 1 || String(label.textContent || '').trim() !== 'Вкладка') {
              continue;
            }
            if (label.parentElement) label.parentElement.style.display = '';
          }
          sync();
        }
      } catch (_) {
        /* panel may be navigating */
      }
    }, 1500);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}

installPageSkillCloseButton();

function looksLikeReadTabTask(text) {
  const t = String(text || '').trim();
  if (t.length < 8) return false;
  return (
    /прочитай.{0,48}(?:открыт|вкладк|страниц|сайт|стать)/i.test(t) ||
    /(?:что|о\s*ч[её]м).{0,48}(?:написано|на\s+страниц|на\s+вкладк|на\s+сайте)/i.test(t) ||
    /(?:кратко|коротко|простыми\s+словами).{0,48}(?:страниц|вкладк|сайт|стать)/i.test(t) ||
    /(?:перескаж|расскаж|опиш).{0,48}(?:страниц|вкладк|сайт|стать|открыт)/i.test(t)
  );
}

function installReadTabComposerHook() {
  let enriching = false;
  document.addEventListener(
    'keydown',
    async (event) => {
      if (enriching || event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      const el = event.target;
      if (!el?.matches?.('[data-composer-input="true"]')) return;
      const text = String(el.value || '').trim();
      if (!looksLikeReadTabTask(text)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      enriching = true;
      try {
        let payload = text;
        const snap = await ipcRenderer.invoke('schai:page-read-snapshot');
        if (snap?.ok && snap.textPreview) {
          const title = String(snap.title || '').trim().slice(0, 160);
          const url = String(snap.url || '').trim().slice(0, 500);
          payload =
            `[Контекст открытой вкладки${title ? ` «${title}»` : ''}${url ? ` (${url})` : ''}:\n` +
            `${String(snap.textPreview).slice(0, 12000)}]\n\n${text}`;
        }
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )?.set;
        if (setter) setter.call(el, payload);
        else el.value = payload;
        el.dispatchEvent(
          new InputEvent('input', { bubbles: true, data: payload, inputType: 'insertText' })
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          })
        );
      } finally {
        enriching = false;
      }
    },
    true
  );
}

// No keyword templates (owner 07.10.2026): the panel's model gets the open tab as priority
// context (workContext.openTab) and decides itself whether to page_read it.
