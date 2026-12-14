'use strict';

function createAgentTabs({ initial, list, find, webContents, open, navigate, ready, leave, denyReason }) {
  let targetId = initial?.id;

  function tabInfo(tab) {
    if (!tab || tab.isIncognito || tab.isMask || tab.isNtp || tab.isSystemAgent) return null;
    const url = webContents(tab)?.getURL() || tab.url || '';
    if (!/^https?:\/\//i.test(url) || denyReason(url)) return null;
    return { id: tab.id, title: tab.customTitle || tab.title || '', url };
  }

  function target(id = targetId) {
    if (!id) return null;
    const tab = find(id);
    if (!tabInfo(tab)) throw new Error('Вкладка закрыта или недоступна. Выберите вкладку через browser_tabs и browser_switch.');
    return tab;
  }

  async function select(id) {
    if (typeof id !== 'string' || !id) throw new Error('Укажите ID вкладки из browser_tabs.');
    const tab = target(id);
    await ready(tab);
    const info = tabInfo(tab);
    if (!info || !/^https?:\/\//i.test(webContents(tab)?.getURL() || '')) throw new Error('Страница не загрузилась или недоступна агенту.');
    if (targetId && targetId !== tab.id) await leave?.(find(targetId));
    if (find(id) !== tab || !tabInfo(tab)) throw new Error('Вкладка больше недоступна.');
    targetId = tab.id;
    return info;
  }

  function assertUrl(url) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || denyReason(url)) {
      throw new Error('Агент может открывать только доступные страницы HTTP(S).');
    }
  }

  async function openUrl(url) {
    assertUrl(url);
    return select(await open(url));
  }

  return {
    listTabs: () => list().map(tabInfo).filter(Boolean).map((tab) => ({ ...tab, selected: tab.id === targetId })),
    getActiveTab: () => tabInfo(targetId ? find(targetId) : null),
    isTargetHidden: () => target()?.view?.getVisible?.() === false,
    getActiveWebContents: () => {
      const wc = webContents(target());
      if (!wc || !/^https?:\/\//i.test(wc.getURL())) return null;
      return wc;
    },
    switchTab: select,
    openUrl,
    async navigateActive(url, id = targetId) {
      assertUrl(url);
      if (!id) return openUrl(url);
      const tab = target(id);
      await ready(tab);
      if (!(await navigate(tab, url))) throw new Error('Не удалось открыть страницу.');
      return select(id);
    },
  };
}

module.exports = { createAgentTabs };
