'use strict';

/**
 * Site capabilities from schai.ru Persona GPT:
 * - /api/skills/web-search
 * - /api/persona-gpt/orchestrate  (server-side n8n / “Jarvis” router)
 * - skillId on Persona + persona-gpt chat-stream
 *
 * Mirrors request shapes from PersonaGptContent (site frontend).
 */

const { isAbortError, abortError } = require('./http-fetch');

const SITE = 'https://schai.ru';

/** Skills the site auto-activates via orchestrator `use_skill`. */
const AUTO_SKILLS = Object.freeze(['health', 'fitness', 'nutrition', 'calorie', 'teacher']);

/** Known chat modes passed as skillId (server attaches skill system prompt). */
const KNOWN_SKILLS = Object.freeze([
  { id: 'health', label: 'Здоровье' },
  { id: 'fitness', label: 'Фитнес' },
  { id: 'nutrition', label: 'Питание' },
  { id: 'calorie', label: 'Калории' },
  { id: 'teacher', label: 'Учитель' },
  { id: 'documents', label: 'Документы' },
]);

function listKnownSkills() {
  return KNOWN_SKILLS.map((s) => ({ ...s }));
}

function normalizeSkillId(raw) {
  if (raw == null || raw === '' || raw === false) return null;
  const id = String(raw).trim().toLowerCase();
  if (!id || id === 'null' || id === 'none' || id === 'auto') return null;
  return id;
}

function isMediaRequest(text) {
  const t = String(text || '').toLowerCase();
  return [
    /(?:найди|покажи|включи|поставь|врубай|давай|скинь|пришли|кинь|подбери|посоветуй)\s.{0,30}(?:видео|ролик|клип|трейлер|фильм|кино|мультфильм|мультик|комеди|обзор\s+видео)/,
    /(?:найди|покажи|включи|поставь|врубай|давай|скинь|пришли|кинь|подбери|посоветуй)\s.{0,20}(?:музык|трек|песн|альбом|плейлист|мелоди|комп[оа]зиц)/,
    /(?:хочу|дай)\s.{0,15}(?:послушать|посмотреть|глянуть|фильм|кино)/,
    /(?:видео|ролик|клип|трейлер|фильм|кино|мультфильм|мультик)\s+(?:про|о|об|на тему|по)\s/,
    /(?:музык|трек|песн|альбом)\s+(?:от|группы|артиста|исполнител)/,
    /поставь\s+(?:музык|трек|песн)/,
    /включи\s+(?:музык|трек|песн|видео|ролик)/,
    /(?:видеообзор|видео.?обзор)\b/,
  ].some((re) => re.test(t));
}

function needsWebSearch(text) {
  const t = String(text || '').toLowerCase();
  const pricePatterns = [
    /сколько стои/,
    /какая цена/,
    /цена на/,
    /цены на/,
    /ценник/,
    /почём/,
    /по чём/,
    /стоимость/,
    /прайс/,
    /купить .{2,}/,
    /где купить/,
    /где заказать/,
    /сколько стоят/,
  ];
  const factPatterns = [
    /когда (?:будет|было|состоится|выйдет|вышл|откроет|закроет)/,
    /какой сегодня/,
    /какая сегодня/,
    /курс (?:доллара|евро|биткоин|валют)/,
    /новости /,
    /последние новости/,
    /что (?:нового|случилось|произошло)/,
    /погода /,
    /прогноз погоды/,
    /температура в /,
    /результат(?:ы)? /,
    /счёт матча/,
    /кто выиграл/,
    /расписание /,
    /когда (?:ближайш|следующ)/,
    /адрес /,
    /телефон /,
    /график работы/,
    /часы работы/,
    /режим работы/,
    /как доехать/,
    /как добраться/,
    /маршрут /,
    /рецепт /,
    /состав /,
    /инструкция /,
    /дозировка /,
    /отзывы /,
    /рейтинг /,
    /обзор /,
    /сравнение /,
    /лучший /,
    /лучшая /,
    /лучшие /,
    /топ[\s-]?\d/,
    /акци[ия] /,
    /скидк[аи] /,
    /промокод/,
    /распродажа/,
    /аналог(?:и)? /,
    /замен[аы] /,
    /альтернатив/,
  ];
  if ([...pricePatterns, ...factPatterns].some((re) => re.test(t))) return true;
  if (/(?:найди в интернете|поищи в сети|свежие (?:новости|данные)|погугли)/i.test(t)) {
    return true;
  }
  return false;
}

function buildContextualSearchQuery(text, history = []) {
  const q = String(text || '').trim();
  if (!q) return q;
  const shortFollowUp =
    q.length < 48 &&
    /^(а |и |ну |ещё|еще|подробнее|а сколько|а как|а где|второй|третий|другой|а что)/i.test(q);
  if (!shortFollowUp) return q;
  const prevUser = [...(history || [])]
    .reverse()
    .find((m) => m?.role === 'user' && String(m.content || '').trim());
  const prev = String(prevUser?.content || '')
    .replace(/\n\n\[(?:СЕГОДНЯ|Результаты поиска)[\s\S]*$/i, '')
    .trim()
    .slice(0, 160);
  if (!prev) return q;
  return `${prev} — ${q}`.slice(0, 240);
}

async function siteFetchJson(path, { method = 'GET', accessToken, body, apiKey, signal } = {}) {
  const headers = {};
  if (body != null) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (apiKey) headers['X-API-Key'] = apiKey;
  const res = await fetch(`${SITE}${path}`, {
    method,
    headers,
    body: body != null ? JSON.stringify(body) : undefined,
    signal,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 400) };
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Server-side orchestrator (n8n-backed on schai.ru).
 * Returns { tool, args, chip, steps, ran } — same shape as the site.
 */
async function siteOrchestrate({
  accessToken,
  messages,
  currentSkill = null,
  googleConnected = false,
  pendingDraftKind = null,
  signal = null,
} = {}) {
  if (!accessToken) return { tool: null, ran: false };
  const thread = (messages || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({
      role: m.role,
      content: String(m.content || '').trim(),
    }))
    .filter((m) => m.content.length > 0)
    .slice(-6);
  const { ok, data } = await siteFetchJson('/api/persona-gpt/orchestrate', {
    method: 'POST',
    accessToken,
    signal,
    body: {
      messages: thread,
      googleConnected: !!googleConnected,
      currentSkill: currentSkill || null,
      pendingDraftKind: pendingDraftKind || null,
    },
  });
  if (!ok || !data || typeof data !== 'object') return { tool: null, ran: false };
  return data;
}

async function siteWebSearch({ query, accessToken = null, limit = 8, signal = null } = {}) {
  const q = String(query || '').trim();
  if (!q) return null;
  const { ok, data } = await siteFetchJson('/api/skills/web-search', {
    method: 'POST',
    accessToken,
    signal,
    body: { query: q, lang: 'ru', limit, format: 'text' },
  });
  if (!ok || !data) return null;
  return data;
}

async function siteMarketplaceSearch({ query, accessToken, maxPriceRub, minPriceRub, signal = null } = {}) {
  const q = String(query || '').trim();
  if (!q || !accessToken) return null;
  const body = { query: q };
  if (Number.isFinite(Number(maxPriceRub)) && Number(maxPriceRub) > 0) {
    body.maxPriceRub = Number(maxPriceRub);
  }
  if (Number.isFinite(Number(minPriceRub)) && Number(minPriceRub) > 0) {
    body.minPriceRub = Number(minPriceRub);
  }
  const { ok, data } = await siteFetchJson('/api/skills/marketplace', {
    method: 'POST',
    accessToken,
    signal,
    body,
  });
  if (!ok || !data?.ok) return null;
  return data;
}

/**
 * Site image generator — POST /api/skills/image
 * Body: { prompt, aspectRatio? }. Returns { ok, url }.
 * Do not pass desktop catalog model ids (Banana/schai-image/flux-pro) — server rejects them.
 */
async function siteGenerateImage({ prompt, accessToken, aspectRatio = null } = {}) {
  const p = String(prompt || '').trim();
  if (p.length < 3) {
    return { ok: false, error: 'Нужен prompt (минимум 3 символа)' };
  }
  if (!accessToken) {
    return { ok: false, error: 'Нужна авторизация на schai.ru' };
  }
  const body = { prompt: p.slice(0, 2000) };
  const ratio = String(aspectRatio || '').trim();
  if (ratio) body.aspectRatio = ratio;
  const { ok, status, data } = await siteFetchJson('/api/skills/image', {
    method: 'POST',
    accessToken,
    body,
  });
  if (!ok || !data?.ok || !data?.url) {
    return {
      ok: false,
      error: String(data?.error || data?.details || `HTTP ${status}`),
      details: data?.details || null,
    };
  }
  return { ok: true, url: String(data.url), kind: 'image' };
}

function normalizeVideoDuration(raw) {
  const n = Number(raw);
  if (n === 4 || n === 6 || n === 8) return n;
  // Server default 5s is currently rejected by Veo — pin to supported 4s.
  return 4;
}

/**
 * Site video generator — POST /api/skills/video + poll GET /api/skills/video/status?taskId=
 * Duration must be 4, 6 or 8 seconds for current models.
 */
async function siteGenerateVideo({
  prompt,
  accessToken,
  duration = 4,
  onProgress = null,
  timeoutMs = 8 * 60 * 1000,
} = {}) {
  const p = String(prompt || '').trim();
  if (p.length < 3) {
    return { ok: false, error: 'Нужен prompt (минимум 3 символа)' };
  }
  if (!accessToken) {
    return { ok: false, error: 'Нужна авторизация на schai.ru' };
  }
  const body = {
    prompt: p.slice(0, 2000),
    duration: normalizeVideoDuration(duration),
  };
  const created = await siteFetchJson('/api/skills/video', {
    method: 'POST',
    accessToken,
    body,
  });
  if (!created.ok || !created.data?.ok || !created.data?.taskId) {
    return {
      ok: false,
      error: String(created.data?.error || created.data?.details || `HTTP ${created.status}`),
    };
  }
  const taskId = String(created.data.taskId);
  const started = Date.now();
  let lastStatus = String(created.data.status || 'pending');
  let durationReported = Number.isFinite(created.data.duration) && created.data.duration > 0
    ? created.data.duration : body.duration;
  let charge = Number.isFinite(created.data.charged_pt) && created.data.charged_pt >= 0
    ? created.data.charged_pt : null;
  if (typeof onProgress === 'function') {
    onProgress({ taskId, status: lastStatus, elapsed: 0 });
  }

  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 4000));
    const polled = await siteFetchJson(
      `/api/skills/video/status?taskId=${encodeURIComponent(taskId)}`,
      { method: 'GET', accessToken }
    );
    const data = polled.data || {};
    lastStatus = String(data.status || lastStatus);
    if (Number.isFinite(data.duration) && data.duration > 0) durationReported = data.duration;
    if (Number.isFinite(data.charged_pt) && data.charged_pt >= 0) charge = data.charged_pt;
    if (typeof onProgress === 'function') {
      onProgress({
        taskId,
        status: lastStatus,
        elapsed: Number(data.elapsed) || Math.round((Date.now() - started) / 1000),
      });
    }
    const url =
      data.url ||
      data.videoUrl ||
      data.video_url ||
      data.outputUrl ||
      data.result?.url ||
      data.data?.url ||
      null;
    if (!polled.ok || data.ok === false || ['failed', 'error', 'cancelled', 'canceled'].includes(lastStatus)) {
      return {
        ok: false,
        error: String(data.error || data.details || `Видео: ${lastStatus}`),
        taskId,
        status: lastStatus,
      };
    }
    if (url && ['completed', 'succeeded', 'done'].includes(data.status)) {
      const parsed = URL.canParse(url) ? new URL(url) : null;
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        return { ok: false, error: 'Сервис вернул некорректную ссылку на видео.', taskId, status: lastStatus };
      }
      return {
        ok: true,
        url: String(url),
        kind: 'video',
        taskId,
        status: lastStatus,
        model: data.model || created.data.model || null,
        duration: durationReported,
        charged_pt: charge,
      };
    }
  }
  return {
    ok: false,
    error: `Таймаут генерации видео (taskId=${taskId}, status=${lastStatus})`,
    taskId,
    status: lastStatus,
  };
}

function formatSearchInjection(searchData) {
  const text = String(searchData?.text || '').trim();
  const count = Number(searchData?.count || 0);
  if (!text || count <= 0) return '';
  const today = new Date().toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return (
    `\n\n[СЕГОДНЯ ${today}. Ниже — СВЕЖИЕ результаты поиска в интернете. ` +
    'ВАЖНО: твои собственные знания устарели на годы. Про новинки, актуальные модели, цены, даты и события ' +
    'отвечай ТОЛЬКО по этим результатам, а НЕ по памяти. ' +
    'Если нужного в результатах нет — честно скажи. ' +
    'Ссылайся на источники]:\n' +
    text
  );
}

function formatMarketplaceMessage(query, data) {
  const products = Array.isArray(data?.products) ? data.products : [];
  if (!products.length) {
    return String(data?.comment || `По запросу «${query}» товаров не нашлось.`);
  }
  const lines = products.slice(0, 8).map((p, i) => {
    const price =
      p.price != null
        ? `${Number(p.price).toLocaleString('ru-RU')} ₽`
        : p.priceText || '';
    const link = p.url || p.link || '';
    return `${i + 1}. ${p.name || 'Товар'}${price ? ` — ${price}` : ''}${link ? `\n   ${link}` : ''}`;
  });
  const comment = data.comment ? `\n\n${data.comment}` : '';
  return `Подборка по «${query}»:\n${lines.join('\n')}${comment}`;
}

function siteCapabilitiesPromptBlock({ webSearch, skillId, orchestratorOn }) {
  const skillLabel =
    skillId && KNOWN_SKILLS.find((s) => s.id === skillId)?.label
      ? `${skillId} (${KNOWN_SKILLS.find((s) => s.id === skillId).label})`
      : skillId || 'auto (оркестратор / без режима)';
  return [
    'Возможности schai.ru (как на сайте Persona GPT):',
    webSearch
      ? '• Интернет-поиск ВКЛЮЧЁН: свежие факты/цены/новости ищи через серверный поиск (результаты могут быть вложено в запрос или подтянет бэкенд).'
      : '• Интернет-поиск выключен в настройках.',
    `• Скилл / режим: ${skillLabel}. Авто-скиллы: ${AUTO_SKILLS.join(', ')}, documents.`,
    orchestratorOn
      ? '• Сайтный оркестратор (/api/persona-gpt/orchestrate) уже отработал до чата — учитывай его чипы/контекст, не дублируй лишний поиск.'
      : '',
    'Локальные desktop-tools (страница, файлы, Метрика) работают параллельно и имеют приоритет для действий в браузере/ПК.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Resolve webSearch/skillId for this user turn.
 * Site n8n orchestrator runs only when allowOrchestrator is true
 * (marketplace / Metrika / Docs) — knowledge questions skip it.
 * May fully handle some tools and skip the LLM.
 */
async function prepareSiteChatTurn({
  text,
  history = [],
  config = {},
  tokens = {},
  googleConnected = false,
  executeTool = null,
  ctx = null,
  onEvent = null,
  classic = false,
  allowOrchestrator = false,
} = {}) {
  const webSearchDefault = config.webSearch !== false;
  const useSkills = config.useSiteSkills !== false;
  const useOrch = config.useSiteOrchestrator !== false && allowOrchestrator;
  let skillId = useSkills ? normalizeSkillId(config.skillId) : null;
  let forceWebSearch = false;
  let handledMessage = '';
  let orchRan = false;
  const notes = [];

  if (useOrch && tokens?.access_token) {
    try {
      onEvent?.({ type: 'status', content: 'Оркестратор schai.ru…' });
      const thread = [
        ...(history || []),
        { role: 'user', content: String(text || '') },
      ];
      const decision = await siteOrchestrate({
        accessToken: tokens.access_token,
        messages: thread,
        currentSkill: skillId,
        googleConnected,
        signal: ctx?.signal || null,
      });
      orchRan = Boolean(decision?.ran || decision?.tool || (decision?.steps && decision.steps.length));
      const steps =
        Array.isArray(decision?.steps) && decision.steps.length
          ? decision.steps
          : decision?.tool
            ? [{ tool: decision.tool, args: decision.args, chip: decision.chip }]
            : [];

      for (const step of steps) {
        if (ctx?.signal?.aborted) throw abortError();
        const tool = String(step?.tool || '');
        const args = (step?.args && typeof step.args === 'object' ? step.args : {}) || {};
        const chip = step?.chip;
        if (chip?.label) {
          onEvent?.({
            type: 'status',
            content: `${chip.icon ? chip.icon + ' ' : ''}${chip.label}`.trim(),
          });
        }

        if (tool === 'use_skill' && useSkills) {
          const sid = normalizeSkillId(args.skill);
          // Site only auto-activates this whitelist via orchestrator.
          skillId = sid && AUTO_SKILLS.includes(sid) ? sid : null;
          notes.push(`режим-скилл: ${skillId || 'сброс'}`);
          continue;
        }

        if (tool === 'web_search') {
          forceWebSearch = true;
          notes.push('оркестратор: веб-поиск');
          break;
        }

        if (tool === 'metrika_query' && typeof executeTool === 'function' && ctx) {
          try {
            const result = await executeTool('metrika_query', args, ctx);
            handledMessage =
              typeof result === 'string'
                ? result
                : require('./integrations-api').formatMetrikaQuery(result);
            break;
          } catch (err) {
            notes.push(`metrika_query: ${err.message || err}`);
          }
        }

        if (tool === 'metrika_manage' && typeof executeTool === 'function' && ctx) {
          try {
            const result = await executeTool('metrika_manage', args, ctx);
            handledMessage =
              typeof result === 'string' ? result : JSON.stringify(result).slice(0, 4000);
            break;
          } catch (err) {
            notes.push(`metrika_manage: ${err.message || err}`);
          }
        }

        if (tool === 'find_product') {
          const q = String(args.query || '').trim();
          if (q) {
            const data = await siteMarketplaceSearch({
              query: q,
              accessToken: tokens.access_token,
              maxPriceRub: args.maxPriceRub,
              minPriceRub: args.minPriceRub,
              signal: ctx?.signal || null,
            });
            if (data) {
              handledMessage = formatMarketplaceMessage(q, data);
              break;
            }
          }
          notes.push('find_product: нет результатов');
          break;
        }

        if (tool === 'find_video' || tool === 'find_music') {
          if (
            tool === 'find_music' &&
            /коллекц|чарт|на странице|на вкладке|открыт(?:ой|ая|ую)/i.test(String(text || ''))
          ) {
            notes.push('find_music: задача про страницу / коллекцию — отдаю браузерному агенту');
            break;
          }
          const q = String(args.query || text || '').trim();
          const url =
            tool === 'find_video'
              ? `https://rutube.ru/search/?query=${encodeURIComponent(q)}`
              : `https://music.yandex.ru/search?text=${encodeURIComponent(q)}`;
          if (typeof executeTool === 'function' && ctx) {
            try {
              if (ctx.toolProfile === 'web') {
                await executeTool('browser_navigate', { url }, ctx);
              } else {
                await executeTool('open_url', { url }, ctx);
              }
            } catch (_) {
              /* still report link */
            }
          }
          handledMessage =
            tool === 'find_video'
              ? `Открыл поиск видео по «${q}»:\n${url}`
              : `Открыл поиск музыки по «${q}»:\n${url}`;
          break;
        }

        if (tool === 'google_status' || tool === 'open_document' || tool === 'create_google_doc') {
          if (typeof executeTool === 'function' && ctx) {
            try {
              const result = await executeTool(
                'google_docs',
                {
                  action: 'open',
                  target: args.kind === 'sheet' ? 'sheets' : 'docs',
                  url: args.url,
                },
                ctx
              );
              handledMessage =
                (result && result.hint) ||
                `Открыл Google Workspace. Дальше правьте страницу через browser_* tools.\n${JSON.stringify(result).slice(0, 1200)}`;
              break;
            } catch (err) {
              notes.push(`google: ${err.message || err}`);
            }
          }
        }

        // Site-only tools (mail drafts, schai social, agent-step kits, etc.):
        // keep going into chat with a hint — full UI handlers live on schai.ru.
        if (tool) {
          notes.push(
            `оркестратор предложил «${tool}» — продолжаю чат с флагами сайта` +
              (Object.keys(args).length ? ` (${JSON.stringify(args).slice(0, 160)})` : '')
          );
        }
      }
    } catch (err) {
      if (isAbortError(err) || ctx?.signal?.aborted) throw err;
      notes.push(`оркестратор недоступен: ${err.message || err}`);
    }
  }

  const skillSuppressesWebSearch = Boolean(skillId);
  // Toggle ON ≈ site «поиск разрешён». Search only when the question needs fresh facts
  // (prices, news, weather) or the orchestrator asked for it — not every chat.
  const wantSearch =
    ((webSearchDefault && needsWebSearch(text)) || forceWebSearch) &&
    !skillSuppressesWebSearch &&
    !isMediaRequest(text);

  // Classic path: site injects /api/skills/web-search into the user text and
  // keeps Persona webSearch:false to avoid a second literal search.
  // Premium: /api/persona-gpt/chat-stream honors webSearch (startGpt55StreamJob) — no client prefetch.
  let searchInjection = '';
  const shouldPrefetch = wantSearch && classic;

  if (shouldPrefetch) {
    try {
      onEvent?.({ type: 'status', content: 'Ищу в интернете…' });
      const query = buildContextualSearchQuery(text, history);
      const data = await siteWebSearch({
        query,
        accessToken: tokens?.access_token || null,
        signal: ctx?.signal || null,
      });
      searchInjection = formatSearchInjection(data);
      if (searchInjection) notes.push('веб-поиск: результаты вложены');
    } catch (err) {
      if (isAbortError(err) || ctx?.signal?.aborted) throw err;
      notes.push(`веб-поиск: ${err.message || err}`);
    }
  }

  // Classic: never ask Persona to search again after client prefetch (site parity).
  const apiWebSearch = classic ? false : wantSearch;

  return {
    handled: Boolean(handledMessage),
    assistantMessage: handledMessage,
    webSearch: apiWebSearch,
    skillId: useSkills ? skillId : null,
    searchInjection,
    orchRan,
    notes,
    promptBlock: siteCapabilitiesPromptBlock({
      webSearch: wantSearch,
      skillId: useSkills ? skillId : null,
      orchestratorOn: useOrch && orchRan,
    }),
  };
}

module.exports = {
  SITE,
  AUTO_SKILLS,
  KNOWN_SKILLS,
  listKnownSkills,
  normalizeSkillId,
  isMediaRequest,
  needsWebSearch,
  buildContextualSearchQuery,
  siteOrchestrate,
  siteWebSearch,
  siteMarketplaceSearch,
  siteGenerateImage,
  siteGenerateVideo,
  normalizeVideoDuration,
  formatSearchInjection,
  siteCapabilitiesPromptBlock,
  prepareSiteChatTurn,
};
