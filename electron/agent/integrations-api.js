'use strict';

/**
 * Schai.ru integrations used by Desktop Agent:
 * - Yandex Metrika (status / query / manage)
 * - Google assistant connection status
 * - Yandex RSYa reports
 * - Morning briefing (mail + calendar + metrika summary)
 */

// SCHAI_SITE_ORIGIN — только для проверок на тестовом сайте (https://dev.schai.ru).
const SITE = String(process.env.SCHAI_SITE_ORIGIN || 'https://schai.ru').replace(/\/+$/, '');
const { loadTokens } = require('./auth');
const { ensureFreshTokens, syncSessionFromBrowser } = require('./schai-session');
const { schaiFetch } = require('./http-fetch');

async function withAuth(userDataPath, helpers = {}) {
  let tokens = loadTokens(userDataPath);
  if (!tokens?.access_token && typeof helpers.listWebContents === 'function') {
    try {
      await syncSessionFromBrowser({
        userDataPath,
        listWebContents: helpers.listWebContents,
      });
      tokens = loadTokens(userDataPath);
    } catch {
      /* keep previous */
    }
  }
  try {
    tokens = (await ensureFreshTokens(userDataPath)) || tokens;
  } catch {
    tokens = loadTokens(userDataPath);
  }
  const accessToken = tokens?.access_token || '';
  if (!accessToken) {
    const err = new Error(
      'Нет авторизации schai.ru. Войдите в аккаунт Schai в этом браузере, затем повторите.'
    );
    err.code = 'NOT_AUTHED';
    throw err;
  }
  return { tokens, accessToken };
}

async function apiFetch(path, { method = 'GET', accessToken, body } = {}) {
  const res = await schaiFetch(`${SITE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  if (!res.ok) {
    const msg =
      (data && (data.error || data.message || data.detail)) ||
      text.slice(0, 240) ||
      `HTTP ${res.status}`;
    const err = new Error(String(msg));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function metrikaStatus(userDataPath, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers);
  const status = await apiFetch('/api/metrika/status', { accessToken });
  if (status?.ok === false || typeof status?.connected !== 'boolean' ||
      ('needsReconnect' in status && typeof status.needsReconnect !== 'boolean')) {
    throw new Error('Не удалось определить статус подключения Яндекс.Метрики.');
  }
  // Сервер может хранить токен, который уже требует повторной авторизации.
  return { ...status, connected: status.connected && !status.needsReconnect };
}

function formatMetrikaStatus(status) {
  const counter = status?.counterName || status?.counterId || status?.counter_id;
  const suffix = counter ? ` · счётчик ${counter}` : '';
  if (status?.needsReconnect) {
    return `Яндекс.Метрика требует повторной авторизации${suffix}. Отчёты недоступны. Переподключите её на schai.ru → Личный помощник → Метрика.`;
  }
  if (status?.connected) return `Яндекс.Метрика подключена${suffix}`;
  return 'Яндекс.Метрика не подключена. Подключите на schai.ru → Личный помощник → Метрика.';
}

async function metrikaCounters(userDataPath, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers.listWebContents);
  return apiFetch('/api/metrika/counters', { accessToken });
}

async function metrikaQuery(userDataPath, args = {}, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers.listWebContents);
  const body = {
    metric: args.metric || undefined,
    groupBy: args.groupBy || undefined,
    period: args.period || undefined,
    goal: args.goal || undefined,
    segment: args.segment || undefined,
    filterUtm: args.filterUtm || undefined,
  };
  return apiFetch('/api/metrika/query', { method: 'POST', accessToken, body });
}

async function metrikaManage(userDataPath, args = {}, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers.listWebContents);
  return apiFetch('/api/metrika/manage', {
    method: 'POST',
    accessToken,
    body: args && typeof args === 'object' ? args : {},
  });
}

async function googleStatus(userDataPath, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers.listWebContents);
  return apiFetch('/api/google/status', { accessToken });
}

const GOOGLE_WORKSPACE_URLS = {
  docs: 'https://docs.google.com/document/u/0/',
  drive: 'https://drive.google.com/drive/u/0/my-drive',
  sheets: 'https://docs.google.com/spreadsheets/u/0/',
  slides: 'https://docs.google.com/presentation/u/0/',
};

/**
 * Open / inspect Google Docs/Drive/Sheets via connected Schai Google account.
 * Document editing itself is done with browser_* tools on the opened page.
 */
async function googleDocs(userDataPath, args = {}, helpers = {}) {
  const action = String(args.action || 'open').toLowerCase();
  const status = await googleStatus(userDataPath, helpers);
  const needsReconnect = status?.needsReconnect === true;
  const connected = status?.connected === true && !needsReconnect;
  if (!connected) {
    const hint = needsReconnect
      ? 'Доступ Google отозван. Переподключите Google в Личном помощнике на schai.ru.'
      : 'Google не подключён. Подключите Google в Личном помощнике на schai.ru.';
    return { ...status, ok: false, connected: false, needsReconnect, hint, error: hint };
  }
  if (action === 'status') return { ...status, connected: true };

  const target = String(args.target || 'docs').toLowerCase();
  const url =
    (args.url && String(args.url).trim()) ||
    GOOGLE_WORKSPACE_URLS[target] ||
    GOOGLE_WORKSPACE_URLS.docs;

  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Нужна http(s) ссылка на документ Google');
  }

  const navigate = args.newTab === false ? helpers.navigateActive : helpers.openUrl;
  if (typeof navigate !== 'function') throw new Error('Открытие вкладки недоступно.');
  const opened = await navigate.call(helpers, url);
  if (!opened?.url) throw new Error('Браузер не подтвердил открытие страницы Google.');
  return {
    ok: true,
    connected: true,
    opened: opened.url,
    target,
    action,
    status,
    hint: 'Проверьте содержимое вкладки через browser_snapshot перед работой с документом.',
  };
}

/**
 * Google Sheets через schai.ru (scope spreadsheets уже у подключённого аккаунта):
 *   create    { title, rows }                → новая таблица (+url)
 *   append    { spreadsheetId|url, rows }    → дозапись строк
 *   overwrite { spreadsheetId|url, rows, tab } → перезапись вкладки
 *   update    { spreadsheetId|url, range, values } → точечный диапазон (A1-нотация)
 *   read      { query }                      → значения всех вкладок
 *   list      { query }                      → список таблиц на Диске
 *   recent    {}                             → последняя таблица
 */
function sheetIdFrom(value) {
  const raw = String(value || '').trim();
  const m = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  return m ? m[1] : raw;
}

function normalizeRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => (Array.isArray(r) ? r : typeof r === 'object' && r ? Object.values(r) : [r]))
    .map((r) => r.map((c) => (c == null ? '' : typeof c === 'number' ? c : String(c))));
}

async function googleSheets(userDataPath, args = {}, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers);
  const action = String(args.action || 'create').toLowerCase();
  const rows = normalizeRows(args.rows || args.values);
  if (action === 'list') {
    const q = String(args.query || args.title || '').trim();
    const data = await apiFetch(`/api/assistant/drive-files?kind=sheet${q ? `&q=${encodeURIComponent(q)}` : ''}`, { accessToken });
    return { ok: true, action, files: (data.files || []).slice(0, 20) };
  }
  if (action === 'recent') {
    const data = await apiFetch('/api/assistant/recent-doc?kind=sheet', { accessToken });
    return { ...data, action };
  }
  if (action === 'read') {
    const query = String(args.query || args.spreadsheetId || args.url || args.title || '').trim();
    if (!query) throw new Error('Нужен query: название таблицы, ссылка или spreadsheetId');
    const data = await apiFetch('/api/assistant/sheet-read', {
      method: 'POST',
      accessToken,
      body: { query, maxRows: args.maxRows },
    });
    return { ...data, action };
  }
  if (action === 'update') {
    const spreadsheetId = sheetIdFrom(args.spreadsheetId || args.url);
    if (!spreadsheetId) throw new Error('Нужен spreadsheetId или ссылка на таблицу');
    if (!args.range) throw new Error('Нужен range, например "Лист1!A1:C10"');
    const data = await apiFetch('/api/assistant/sheet-write', {
      method: 'POST',
      accessToken,
      body: { spreadsheetId, range: String(args.range), values: rows },
    });
    return { ...data, action, spreadsheetId };
  }
  // Until /api/assistant/sheet-create is deployed on schai.ru, fall back to the
  // existing LLM-backed /api/assistant/gdoc (kind=sheet) with the rows spelled out.
  const gdocFallback = async (kind, payload) => {
    const data = await apiFetch('/api/assistant/gdoc', { method: 'POST', accessToken, body: { kind: 'sheet', ...payload } });
    return { ...data, via: 'gdoc' };
  };
  const rowsAsText = (list) => list.map((r) => r.join(' | ')).join('\n');
  const notDeployed = (err) => err && (err.status === 404 || /<!DOCTYPE|not found/i.test(String(err.message || '')));

  if (action === 'create') {
    if (!rows.length) throw new Error('Нужны rows: первая строка — заголовки, дальше данные');
    const title = String(args.title || 'Таблица');
    let data;
    try {
      data = await apiFetch('/api/assistant/sheet-create', {
        method: 'POST',
        accessToken,
        body: { action: 'create', title, rows },
      });
    } catch (err) {
      if (!notDeployed(err)) throw err;
      data = await gdocFallback('sheet', {
        action: 'create',
        title,
        prompt:
          `Создай таблицу с названием «${title}». Используй РОВНО эти строки и значения, ничего не добавляй и не меняй ` +
          `(первая строка — заголовки):\n${rowsAsText(rows)}`,
      });
      if (data?.docId && !data.spreadsheetId) data.spreadsheetId = data.docId;
      if (data?.spreadsheetId && !data.url) data.url = `https://docs.google.com/spreadsheets/d/${data.spreadsheetId}/edit`;
      data.title = data.title || title;
    }
    if (data?.url && helpers.openUrl && args.open !== false) {
      try {
        await helpers.openUrl(data.url);
      } catch (_) {
        /* opening is a courtesy */
      }
    }
    return { ...data, action };
  }
  if (action === 'append' || action === 'overwrite') {
    const spreadsheetId = sheetIdFrom(args.spreadsheetId || args.url);
    if (!spreadsheetId) throw new Error('Нужен spreadsheetId или ссылка на таблицу');
    if (!rows.length) throw new Error('Нужны rows');
    let data;
    try {
      data = await apiFetch('/api/assistant/sheet-create', {
        method: 'POST',
        accessToken,
        body: { action, spreadsheetId, rows, tab: args.tab || undefined },
      });
    } catch (err) {
      if (!notDeployed(err)) throw err;
      data = await gdocFallback('sheet', {
        action: 'edit',
        docId: spreadsheetId,
        prompt:
          (action === 'overwrite'
            ? 'Замени содержимое таблицы РОВНО на эти строки (первая — заголовки):\n'
            : 'Добавь в конец таблицы РОВНО эти строки, существующие данные не меняй:\n') + rowsAsText(rows),
      });
      if (!data.url) data.url = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
    }
    return { ...data, action, spreadsheetId };
  }
  throw new Error(`Неизвестное action «${action}». Доступно: create | append | overwrite | update | read | list | recent`);
}

async function rsyaQuery(userDataPath, args = {}, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers.listWebContents);
  return apiFetch('/api/rsya/query', {
    method: 'POST',
    accessToken,
    body: args && typeof args === 'object' ? args : {},
  });
}

async function assistantBriefing(userDataPath, helpers = {}) {
  const { accessToken } = await withAuth(userDataPath, helpers.listWebContents);
  return apiFetch('/api/assistant/briefing', { accessToken });
}

function formatMetrikaQuery(result) {
  if (!result) return 'Пустой ответ Метрики';
  if (result.error) {
    if (result.error === 'METRIKA_NOT_CONNECTED' || result.error === 'NO_COUNTER') {
      return 'Яндекс.Метрика не подключена или не выбран счётчик. Откройте schai.ru → Личный помощник → Метрика.';
    }
    if (result.error === 'NEEDS_RECONNECT') {
      return 'Токен Метрики истёк — переподключите её на schai.ru.';
    }
    return `Ошибка Метрики: ${result.error}`;
  }
  const unit = result.unit || '';
  const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
  const seg = result.segmentName ? ` · сегмент «${result.segmentName}»` : '';
  const head = `${result.counterName ? result.counterName + ' · ' : ''}${
    result.metricLabel || result.metric || 'отчёт'
  }${result.dimensionLabel ? ` по ${result.dimensionLabel}` : ''}${seg}${
    result.periodLabel ? ` · ${result.periodLabel}` : ''
  }`;
  if (result.table?.rows?.length) {
    return [head, '', result.table.headers.join(' | '), ...result.table.rows.map((row) => row.join(' | '))].join(
      '\n'
    );
  }
  const lines = [head, ''];
  if (Array.isArray(result.rows) && result.rows.length) {
    lines.push(`Итого: ${fmt(result.total)}${unit}`, '');
    for (const [i, row] of result.rows.slice(0, 40).entries()) {
      lines.push(`${i + 1}. ${row.name} — ${fmt(row.value)}${unit}`);
    }
  } else if (result.total != null) {
    lines.push(`${fmt(result.total)}${unit}`);
  } else {
    lines.push(JSON.stringify(result, null, 2).slice(0, 4000));
  }
  return lines.join('\n');
}

module.exports = {
  metrikaStatus,
  formatMetrikaStatus,
  metrikaCounters,
  metrikaQuery,
  metrikaManage,
  googleStatus,
  googleDocs,
  googleSheets,
  GOOGLE_WORKSPACE_URLS,
  rsyaQuery,
  assistantBriefing,
  formatMetrikaQuery,
  withAuth,
  apiFetch,
};
