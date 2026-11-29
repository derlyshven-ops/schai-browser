'use strict';

const SUBAGENT_TOOL = 'delegate_review';

// Adapted from the separate-context wording in DeepSeek Harness tool-subagent.
// See THIRD_PARTY_NOTICES.md.
const reviewDefinition = {
  name: SUBAGENT_TOOL,
  description: 'Делегируй самостоятельную проверку субагенту, который работает в отдельном контексте. Субагент читает файлы текущего проекта и возвращает наблюдения. Передай цель, нужные файлы и критерии проверки.',
  parameters: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'Короткое название проверки для пользователя.' },
      prompt: { type: 'string', description: 'Полное самостоятельное задание. Субагент не видит историю текущего чата.' },
    },
    required: ['description', 'prompt'],
  },
};

function normalizeReview(args) {
  const description = String(args?.description || '').trim().replace(/\s+/g, ' ').slice(0, 110);
  const prompt = String(args?.prompt || '').trim();
  if (!description || !prompt || prompt.length > 8000) throw new Error('Нужны название и задание субагента до 8000 символов.');
  return { description, prompt };
}

function canDelegate(ctx) {
  return ctx.toolProfile === 'system' && !ctx.planOnly && !ctx.reviewOnly &&
    ctx.project?.type !== 'ssh' && !!ctx.workspace;
}

module.exports = { SUBAGENT_TOOL, reviewDefinition, normalizeReview, canDelegate };
