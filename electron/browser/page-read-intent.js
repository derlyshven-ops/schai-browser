'use strict';

/** User wants a summary / read of the active browser tab (RU + EN). */
function looksLikeReadTabTask(text) {
  const t = String(text || '').trim();
  if (t.length < 8) return false;
  return (
    /прочитай.{0,48}(?:открыт|вкладк|страниц|сайт|стать)/i.test(t) ||
    /(?:что|о\s*ч[её]м).{0,48}(?:написано|на\s+страниц|на\s+вкладк|на\s+сайте|в\s+статье|в\s+тексте)/i.test(t) ||
    /(?:кратко|коротко|простыми\s+словами).{0,48}(?:страниц|вкладк|сайт|стать|написано)/i.test(t) ||
    /(?:перескаж|расскаж|опиш).{0,48}(?:страниц|вкладк|сайт|стать|открыт)/i.test(t) ||
    /(?:read|summari[sz]e|describe).{0,32}(?:this|the|open).{0,16}(?:page|tab|site|article)/i.test(t) ||
    /what(?:'s|\s+is).{0,24}(?:on|in).{0,16}(?:this|the|open).{0,16}(?:page|tab|site)/i.test(t)
  );
}

function formatPageContextBlock(snap) {
  if (!snap?.textPreview) return '';
  const title = String(snap.title || '').trim().slice(0, 160);
  const url = String(snap.url || '').trim().slice(0, 500);
  const body = String(snap.textPreview || '').trim().slice(0, 12000);
  if (!body) return '';
  return (
    `[Контекст открытой вкладки${title ? ` «${title}»` : ''}${url ? ` (${url})` : ''}:\n` +
    `${body}]`
  );
}

module.exports = { looksLikeReadTabTask, formatPageContextBlock };
