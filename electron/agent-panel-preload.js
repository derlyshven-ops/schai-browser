'use strict';

/**
 * Preload for the agent-slot WebContentsView (schai.ru persona-gpt).
 * Always expose window.schaiBrowser: this file is attached only to the
 * panel view. Do not eval the page world from this preload.
 */

const { exposeSchaiBrowser } = require('./schai-browser-bridge');
const { contextBridge } = require('electron');
const { installPanelChatContext } = require('./browser/panel-chat-context');

exposeSchaiBrowser('https://schai.ru/');
contextBridge.executeInMainWorld({ func: installPanelChatContext });

// The hosted panel may still render its legacy manual tab skill. Only hide
// those two decorations. The context bridge and permission stay independent.
function simplifyPanel(root) {
  const selector = 'span.rounded-full > span.truncate, button.rounded-xl > div > span.font-semibold';
  const labels = Array.from(root.querySelectorAll(selector));
  if (root.matches?.(selector)) labels.unshift(root);
  for (const label of labels) {
    const group = label.parentElement;
    if (label.textContent.trim() === 'Вкладка' && group.matches('span.inline-flex.rounded-full') &&
        group.firstElementChild?.matches('span[aria-hidden]') && group.children.length === 2) {
      group.style.display = 'none';
    }
    if (label.textContent.trim() === 'Работа с вкладкой браузера' &&
        group.parentElement?.matches('button.rounded-xl.text-left') &&
        group.firstElementChild?.matches('span[aria-hidden]')) {
      group.parentElement.style.display = 'none';
    }
  }
}
function watchPanel() {
  simplifyPanel(document);
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node.nodeType === 1) simplifyPanel(node);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchPanel, { once: true });
else watchPanel();
