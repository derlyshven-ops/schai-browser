'use strict';

/**
 * Desktop-local page driver for the website chat panel.
 * The site LLM (Натусик / Schai GPT) often answers in words and never
 * calls page_*. When the AI panel is open (unless the user turned control
 * off), main intercepts the chat POST and types/clicks on the active tab.
 * No executeJavaScript into the agent panel.
 */

const PERSONA_GPT_CHAT_RE =
  /\/api\/persona-gpt\/(orchestrate|agent-step|chat-stream|draft)\b/i;

const driveDedupe = { text: '', at: 0 };

function isPersonaGptChatUrl(url) {
  return PERSONA_GPT_CHAT_RE.test(String(url || ''));
}

function uploadDataText(details) {
  const parts = details && Array.isArray(details.uploadData) ? details.uploadData : [];
  const chunks = [];
  for (const part of parts) {
    if (part && part.bytes) chunks.push(Buffer.from(part.bytes));
  }
  if (!chunks.length) return '';
  return Buffer.concat(chunks).toString('utf8');
}

function lastUserTextFromBody(body) {
  if (!body || typeof body !== 'object') return '';
  if (typeof body.task === 'string' && body.task.trim()) return body.task.trim();
  if (typeof body.userText === 'string' && body.userText.trim()) return body.userText.trim();
  if (typeof body.prompt === 'string' && body.prompt.trim()) return body.prompt.trim();
  if (typeof body.input === 'string' && body.input.trim()) return body.input.trim();
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || (m.role !== 'user' && m.role !== 'human')) continue;
    const c = m.content;
    if (typeof c === 'string') return c.trim();
    if (Array.isArray(c)) {
      return c
        .map((p) => (typeof p === 'string' ? p : p && p.text ? String(p.text) : ''))
        .join(' ')
        .trim();
    }
  }
  return '';
}

function extractChatUserText(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    return lastUserTextFromBody(JSON.parse(s));
  } catch (_) {
    return '';
  }
}

function shouldDriveNow(text) {
  const t = String(text || '').trim();
  if (t.length < 2 || t.length > 8000) return false;
  const now = Date.now();
  if (t === driveDedupe.text && now - driveDedupe.at < 2500) return false;
  driveDedupe.text = t;
  driveDedupe.at = now;
  return true;
}

function parsePageDriveIntent(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 8000) return { kind: '' };

  const quoted =
    raw.match(/[«„"]([^»“"]{1,400})[»“"]/) ||
    raw.match(/'([^']{1,400})'/) ||
    raw.match(/"([^"]{1,400})"/);
  let typed = quoted ? String(quoted[1] || '').trim() : '';

  const navYandex = /яндекс|yandex|ya\.ru/i.test(raw);
  const navGoogle = /\bgoogle\b|гугл/i.test(raw);
  const typeVerb =
    /напиши|набер|введ|напечата|запрос|type\b|search\s+for|найди|поищи/i.test(raw);
  const clickVerb = /нажм|кликн|открой\s+(кнопк|ссылк)|click\s+on|выбери/i.test(raw);
  const onPage = /на\s+страниц|в\s+поле|в\s+поиск|вкладк/i.test(raw);

  if (typeVerb || (typed && (navYandex || navGoogle || onPage))) {
    if (!typed) {
      typed = raw
        .replace(/^(пожалуйста[,!]?\s*)+/i, '')
        .replace(
          /^(напиши\s+(запрос\s+)?(в\s+\S+\s+)?|запрос\s+в\s+\S+\s+|найди\s+(в\s+\S+\s+)?|поищи\s+|набери\s+|введи\s+|напечатай\s+|type\s+|search\s+for\s+)/i,
          ''
        )
        .replace(/^(в\s+)?(яндекс[еа]?|yandex|google|гугл[еа]?)\s*/i, '')
        .replace(/^["«„']+|["»“']+$/g, '')
        .trim();
    }
    if (typed) {
      return {
        kind: 'type',
        text: typed,
        submit: true,
        navigateHint: navYandex ? 'yandex' : navGoogle ? 'google' : '',
      };
    }
  }

  if (clickVerb) {
    const name =
      typed ||
      raw.replace(/^(нажми|кликни|открой|выбери|click)(?:\s+на)?\s+/i, '').trim();
    if (name) return { kind: 'click', text: name, navigateHint: '' };
  }

  return { kind: '' };
}

function fieldScore(el) {
  const blob = `${el.role || ''} ${el.name || ''} ${el.text || ''} ${el.tag || ''}`.toLowerCase();
  let s = 0;
  if (el.role === 'searchbox') s += 100;
  if (el.role === 'textbox' || el.role === 'combobox') s += 40;
  if (el.tag === 'input' || el.tag === 'textarea') s += 25;
  if (/search|query|\bq\b|найд|запрос|искать|searchbox/.test(blob)) s += 50;
  if (el.visible) s += 10;
  return s;
}

function pickSearchField(elements) {
  const ranked = (elements || [])
    .map((el) => ({ el, s: fieldScore(el) }))
    .filter((row) => row.s >= 40)
    .sort((a, b) => b.s - a.s);
  return ranked[0]?.el || null;
}

function pickClickTarget(elements, needle) {
  const want = String(needle || '')
    .toLowerCase()
    .trim();
  if (!want) return null;
  let best = null;
  let bestS = 0;
  for (const el of elements || []) {
    if (!/^e[0-9]+$/.test(String(el?.ref || ''))) continue;
    const t = String(el.name || el.text || '').toLowerCase();
    if (!t) continue;
    let s = 0;
    if (t === want) s = 100;
    else if (t.includes(want)) s = 60;
    else if (want.includes(t) && t.length >= 3) s = 40;
    if (el.visible) s += 8;
    if (s > bestS) {
      bestS = s;
      best = el;
    }
  }
  return bestS >= 40 ? best : null;
}

async function drivePage(webContents, text, pageControl) {
  const intent = parsePageDriveIntent(text);
  if (!intent.kind) return { ok: false, skipped: 'not-page-intent' };

  let snap = await pageControl.readPage(webContents);
  let elements = snap?.elements || [];
  if (intent.kind === 'type' && !pickSearchField(elements)) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    snap = await pageControl.readPage(webContents);
    elements = snap?.elements || [];
  }

  if (intent.kind === 'type') {
    const field = pickSearchField(elements);
    if (!field) {
      return { ok: false, error: 'На странице нет поля для ввода' };
    }
    const typed = await pageControl.typeRef(webContents, field.ref, intent.text, {
      submit: intent.submit !== false,
    });
    return {
      ok: true,
      kind: 'type',
      ref: field.ref,
      text: intent.text,
      label: `ввод «${String(intent.text).slice(0, 48)}»`,
      typed,
    };
  }

  const target = pickClickTarget(elements, intent.text);
  if (!target) {
    return { ok: false, error: `На странице нет «${intent.text}»` };
  }
  await pageControl.clickRef(webContents, target.ref);
  return {
    ok: true,
    kind: 'click',
    ref: target.ref,
    text: intent.text,
    label: `клик «${String(target.name || intent.text).slice(0, 48)}»`,
  };
}

module.exports = {
  PERSONA_GPT_CHAT_RE,
  isPersonaGptChatUrl,
  uploadDataText,
  lastUserTextFromBody,
  extractChatUserText,
  shouldDriveNow,
  parsePageDriveIntent,
  pickSearchField,
  pickClickTarget,
  drivePage,
};
