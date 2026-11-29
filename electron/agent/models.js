'use strict';

/**
 * Models catalog for Schai Desktop (aligned with schai.ru Persona GPT).
 * priceLabel — cost vs Schai GPT (1×), from schai.ru/p/tariffs:
 *   chat Nx = max(1, round((3·in + out) / (3·in_base + out_base)))
 *   where base is gpt-4o-mini; USD table lives in the tariffs page bundle.
 * Unknown cabinet rows: «цена с кабинета», do not invent.
 * Image/video tokens via cabinet l(usd·rate): Flux $0.03 → ~57k; Veo Fast 5с $0.80 → ~1.5M;
 * Kling Std 5с $0.63 → ~1.2M; Banana = gemini-3.1-flash-image-preview $0.068 → ~130k;
 * GPT Image: cabinet x() fallback 80k (id not in d/c) ≈ OpenAI medium $0.042.
 * Gemini 3.1 Pro / Kimi: not on tariffs table; Nx from official $/1M via u().
 */

const CHAT_MODELS = [
  {
    id: 'schai-gpt',
    label: 'Schai GPT',
    kind: 'classic',
    modality: 'chat',
    priceLabel: '1× токены',
    description: 'Базовая модель для текста и задач на ПК',
  },
  {
    // Модели Cursor по ключу владельца (его подписка). Показывается только аккаунту с подключённым
    // движком «Schai Cursor» (main.js → cursorEngineAvailable). На сервере: schai-cursor → cursor/<модель движка>.
    id: 'schai-cursor',
    label: 'Schai Cursor',
    kind: 'premium',
    modality: 'chat',
    priceLabel: 'подписка Cursor',
    description: 'Модели Cursor по вашему ключу — модель выбирается в настройках Schai Cursor на schai.ru',
    cursorOnly: true,
  },
  {
    // Бот-делегат мессенджера schai.ru → ИИ-агент корпоративного портала на сервере клиента
    // (electron/agent/delegat.js). Показывается только аккаунту, у которого есть диалог с @delegat.
    id: 'delegat',
    label: 'Делегат',
    kind: 'delegat',
    modality: 'chat',
    priceLabel: 'корпоративный ИИ',
    description: 'ИИ-агент корпоративного портала — как бот @delegat в мессенджере; ответ за 2–5 мин',
    delegatOnly: true,
  },
  {
    id: 'gpt-5.4',
    label: 'GPT 5.4',
    kind: 'premium',
    modality: 'chat',
    priceLabel: '~21× токены',
    description: 'Премиум · OpenAI',
  },
  {
    id: 'gpt-5.5',
    label: 'GPT 5.5',
    kind: 'premium',
    modality: 'chat',
    priceLabel: '~43× токены',
    description: 'Премиум · OpenAI',
  },
  {
    id: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~1× токены',
    description: 'Премиум · OpenRouter',
  },
  {
    id: 'gpt-5.6-terra',
    label: 'GPT-5.6 Terra',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~9× токены',
    description: 'Премиум · OpenRouter',
  },
  {
    id: 'gpt-5.6-sol',
    label: 'GPT-5.6 Sol',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~43× токены',
    description: 'Премиум · OpenRouter',
  },
  {
    id: 'claude-opus-5',
    label: 'Claude Opus 5',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~38× токены',
    description: 'Премиум · OpenRouter',
  },
  {
    id: 'claude-fable-5',
    label: 'Claude Fable 5',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~76× токены',
    description: 'Премиум · OpenRouter',
  },
  {
    id: 'grok-4.5',
    label: 'Grok 4.5',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~11× токены',
    description: 'Премиум · OpenRouter',
  },
  {
    id: 'gemini-3.1-pro',
    label: 'Gemini 3.1 Pro',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~17× токены',
    description: 'Премиум · OpenRouter',
  },
  {
    id: 'kimi-k2.7-code',
    label: 'Kimi K2.7 Code',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~7× токены',
    description: 'Премиум · код',
  },
  {
    id: 'kimi-k3',
    label: 'Kimi K3',
    kind: 'openrouter',
    modality: 'chat',
    priceLabel: '~23× токены',
    description: 'Премиум · Moonshot',
  },
  {
    id: 'schai-image',
    label: 'Banana',
    kind: 'premium',
    modality: 'image',
    priceLabel: '~130 тыс токенов / картинка',
    description: 'Рисование Banana через /api/skills/image (как на сайте)',
  },
  {
    id: 'gpt-image',
    label: 'GPT Image',
    kind: 'premium',
    modality: 'image',
    priceLabel: '~80 тыс токенов / картинка',
    description: 'Режим рисования · site skills/image',
  },
  {
    id: 'flux-pro',
    label: 'Flux Pro',
    kind: 'openrouter',
    modality: 'image',
    priceLabel: '~57 тыс токенов / картинка',
    description: 'Режим рисования · site skills/image',
  },
  {
    id: 'schai-video',
    label: 'Schai Video',
    kind: 'premium',
    modality: 'video',
    priceLabel: '~1,5 млн токенов / ролик',
    description: 'Видео через /api/skills/video (4/6/8 с)',
  },
  {
    id: 'kling-video',
    label: 'Kling Video',
    kind: 'openrouter',
    modality: 'video',
    priceLabel: '~1,2 млн токенов / ролик',
    description: 'Режим видео · site skills/video',
  },
];

function getModel(id) {
  const key = String(id || 'schai-gpt').trim() || 'schai-gpt';
  if (key === 'banana' || key === 'nano-banana') {
    return CHAT_MODELS.find((m) => m.id === 'schai-image') || CHAT_MODELS[0];
  }
  return CHAT_MODELS.find((m) => m.id === key) || CHAT_MODELS[0];
}

function isClassicModel(id) {
  return getModel(id).kind === 'classic';
}

function isDelegatModel(id) {
  return getModel(id).kind === 'delegat';
}

function isPremiumModel(id) {
  const kind = getModel(id).kind;
  return kind === 'premium' || kind === 'openrouter';
}

function isImageModel(id) {
  return getModel(id).modality === 'image';
}

function isVideoModel(id) {
  return getModel(id).modality === 'video';
}

function formatModelOption(model) {
  const price = model.priceLabel ? ` · ${model.priceLabel}` : '';
  return `${model.label}${price}`;
}

function modelsByModality() {
  return {
    chat: CHAT_MODELS.filter((m) => m.modality === 'chat'),
    image: CHAT_MODELS.filter((m) => m.modality === 'image'),
    video: CHAT_MODELS.filter((m) => m.modality === 'video'),
  };
}

module.exports = {
  CHAT_MODELS,
  getModel,
  isClassicModel,
  isDelegatModel,
  isPremiumModel,
  isImageModel,
  isVideoModel,
  formatModelOption,
  modelsByModality,
};
