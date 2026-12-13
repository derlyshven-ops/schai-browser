'use strict';

// Public chat choices mirror schai.ru/src/lib/chatModelCatalog.ts.
// Keep account-specific engines separate. The server controls billing.
const CHAT_MODELS = [
  {
    id: 'schai-gpt',
    label: 'Schai GPT',
    kind: 'classic',
    modality: 'chat',
    priceLabel: '1× токены',
    description: 'GPT-6 Luna · базовая модель Schai для текста и задач на ПК',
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
  ...[
    ['gpt-astra', 'GPT Astra', 'OpenAI'],
    ['gpt-6.2-sol', 'GPT-6.2 Sol', 'OpenAI'],
    ['gpt-6-sol', 'GPT-6 Sol', 'OpenAI'],
    ['grok-4.7', 'Grok 4.7', 'xAI'],
    ['gemini-4-argon', 'Gemini 4 Argon', 'Google'],
    ['gemini-3.8-flash', 'Gemini 3.8 Flash', 'Google'],
  ].map(([id, label, vendor]) => ({
    id, label, kind: 'premium', modality: 'chat',
    priceLabel: 'Премиум',
    description: vendor + ' · списание по тарифу Schai',
  })),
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
