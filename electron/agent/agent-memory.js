'use strict';

const fs = require('fs');
const path = require('path');

function memoryPath(userDataPath) {
  return path.join(userDataPath, 'agent-memory.json');
}

function emptyMemory() {
  return {
    version: 1,
    displayName: '',
    notes: '',
    facts: [],
    updatedAt: 0,
  };
}

function loadMemory(userDataPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(memoryPath(userDataPath), 'utf8'));
    return {
      ...emptyMemory(),
      ...raw,
      facts: Array.isArray(raw.facts) ? raw.facts.map(String).filter(Boolean).slice(0, 80) : [],
      notes: String(raw.notes || '').slice(0, 8000),
      displayName: String(raw.displayName || '').slice(0, 120),
    };
  } catch {
    return emptyMemory();
  }
}

function saveMemory(userDataPath, patch = {}) {
  const current = loadMemory(userDataPath);
  const next = {
    ...current,
    ...patch,
    version: 1,
    facts: Array.isArray(patch.facts)
      ? patch.facts.map(String).filter(Boolean).slice(0, 80)
      : current.facts,
    notes:
      patch.notes !== undefined ? String(patch.notes || '').slice(0, 8000) : current.notes,
    displayName:
      patch.displayName !== undefined
        ? String(patch.displayName || '').slice(0, 120)
        : current.displayName,
    updatedAt: Date.now(),
  };
  fs.mkdirSync(userDataPath, { recursive: true });
  fs.writeFileSync(memoryPath(userDataPath), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function memoryPromptBlock(userDataPath) {
  const mem = loadMemory(userDataPath);
  const lines = [];
  if (mem.displayName) lines.push(`Имя пользователя: ${mem.displayName}`);
  if (mem.notes) lines.push(`Заметки о пользователе:\n${mem.notes}`);
  if (mem.facts.length) {
    lines.push('Локальные факты (хранятся только на ПК пользователя):');
    for (const fact of mem.facts.slice(-40)) lines.push(`- ${fact}`);
  }
  if (!lines.length) {
    return 'Память пользователя пока пуста. Важные устойчивые факты сохраняй через memory_write.';
  }
  return (
    'Локальная память пользователя (только на этом ПК, не на сервере Schai):\n' +
    lines.join('\n')
  );
}

function addFact(userDataPath, fact) {
  const mem = loadMemory(userDataPath);
  const value = String(fact || '').trim();
  if (!value) return mem;
  const facts = [...mem.facts.filter((f) => f !== value), value].slice(-80);
  return saveMemory(userDataPath, { facts });
}

module.exports = {
  loadMemory,
  saveMemory,
  memoryPromptBlock,
  addFact,
};
