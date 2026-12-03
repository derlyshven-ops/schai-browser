'use strict';

/**
 * Preload for the agent-slot WebContentsView (schai.ru persona-gpt).
 * Always expose window.schaiBrowser: this file is attached only to the
 * panel view. Do not eval the page world from this preload.
 */

const { exposeSchaiBrowser } = require('./schai-browser-bridge');
const { ipcRenderer, contextBridge } = require('electron');
const { installPanelChatContext } = require('./browser/panel-chat-context');

exposeSchaiBrowser('https://schai.ru/');
contextBridge.executeInMainWorld({ func: installPanelChatContext });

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
