'use strict';

/**
 * apply_patch — правка нескольких файлов одним патчем (добавить / удалить / изменить / переименовать).
 *
 * Portions of this file are derived from OpenAI Codex (https://github.com/openai/codex),
 * codex-rs/apply-patch (parser.rs, streaming_parser.rs, seek_sequence.rs, file_update.rs,
 * text_file.rs). Copyright 2025 OpenAI. Licensed under the Apache License, Version 2.0
 * (see electron/THIRD_PARTY_NOTICES.md). Modified by Schai: ported from Rust to JavaScript, the whole
 * patch is computed before anything is written (all-or-nothing), Russian error messages.
 *
 * Формат патча:
 *   *** Begin Patch
 *   *** Add File: path/new.js        — далее строки с «+»
 *   *** Delete File: path/old.js
 *   *** Update File: path/file.js
 *   *** Move to: path/renamed.js     — необязательно
 *   @@ function example() {          — строка-якорь (необязательно)
 *    контекст
 *   -удалить
 *   +добавить
 *   *** End of File                  — необязательно: блок в конце файла
 *   *** End Patch
 */

const BEGIN_PATCH = '*** Begin Patch';
const END_PATCH = '*** End Patch';
const ADD_FILE = '*** Add File: ';
const DELETE_FILE = '*** Delete File: ';
const UPDATE_FILE = '*** Update File: ';
const MOVE_TO = '*** Move to: ';
const EOF_MARKER = '*** End of File';
const CHANGE_CONTEXT = '@@ ';
const EMPTY_CHANGE_CONTEXT = '@@';

class PatchError extends Error {}

const HUNK_HEADERS_HINT = "Допустимые заголовки: '*** Add File: путь', '*** Delete File: путь', '*** Update File: путь'";

/* ----------------------------------------------------------------- parser */

function newChunk(changeContext = null) {
  return { changeContext, oldLines: [], newLines: [], contextIdx: [], isEndOfFile: false };
}

function pushContext(chunk, line) {
  chunk.contextIdx.push([chunk.oldLines.length, chunk.newLines.length]);
  chunk.oldLines.push(line);
  chunk.newLines.push(line);
}

/** Модели иногда присылают патч внутри heredoc (<<'EOF' … EOF) или в ```-блоке — снимаем обёртку. */
function unwrapPatch(text) {
  let lines = String(text || '').trim().split(/\r?\n/);
  if (lines.length && /^```/.test(lines[0].trim()) && /^```\s*$/.test(lines[lines.length - 1].trim())) {
    lines = lines.slice(1, -1);
  }
  const first = (lines[0] || '').trim();
  if (lines.length >= 4 && /^(apply_patch\s+)?<<\s*(['"]?)EOF\2$/.test(first) && /EOF$/.test(lines[lines.length - 1].trim())) {
    lines = lines.slice(1, -1);
  }
  return lines;
}

function parsePatch(text) {
  const lines = unwrapPatch(text);
  if ((lines[0] || '').trim() !== BEGIN_PATCH) {
    throw new PatchError("Первая строка патча должна быть '*** Begin Patch'");
  }
  if ((lines[lines.length - 1] || '').trim() !== END_PATCH) {
    throw new PatchError("Последняя строка патча должна быть '*** End Patch'");
  }
  const hunks = [];
  let mode = 'started';
  let hunkLine = 0;

  const fail = (message, n) => {
    throw new PatchError(`Ошибка в патче, строка ${n}: ${message}`);
  };
  const ensureUpdateNotEmpty = (line, n) => {
    const last = hunks[hunks.length - 1];
    if (!last || last.type !== 'update' || mode !== 'update') return;
    if (!last.chunks.length) fail(`блок изменений для '${last.path}' пуст`, hunkLine);
    const c = last.chunks[last.chunks.length - 1];
    if (!c.oldLines.length && !c.newLines.length) {
      fail(line === END_PATCH ? 'блок изменений без строк' : `неожиданная строка '${line}': каждая строка должна начинаться с ' ', '+' или '-'`, n);
    }
  };
  const header = (trimmed, n) => {
    if (trimmed === END_PATCH) {
      ensureUpdateNotEmpty(trimmed, n);
      mode = 'ended';
      return true;
    }
    for (const [marker, type] of [[ADD_FILE, 'add'], [DELETE_FILE, 'delete'], [UPDATE_FILE, 'update']]) {
      if (!trimmed.startsWith(marker)) continue;
      ensureUpdateNotEmpty(trimmed, n);
      const p = trimmed.slice(marker.length).trim();
      if (!p) fail('не указан путь к файлу', n);
      if (type === 'add') hunks.push({ type, path: p, contents: '' });
      else if (type === 'delete') hunks.push({ type, path: p });
      else hunks.push({ type, path: p, movePath: null, chunks: [] });
      mode = type;
      hunkLine = n;
      return true;
    }
    return false;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const n = i + 1;
    const line = lines[i].replace(/\r$/, '');
    const trimmed = line.trim();
    if (mode === 'ended') {
      if (trimmed) fail(`текст после '*** End Patch': '${trimmed}'`, n);
      continue;
    }
    if (mode === 'started' || mode === 'delete') {
      if (header(trimmed, n)) continue;
      fail(`'${trimmed}' — не заголовок блока. ${HUNK_HEADERS_HINT}`, n);
    }
    if (mode === 'add') {
      if (header(trimmed, n)) continue;
      if (line.startsWith('+')) {
        hunks[hunks.length - 1].contents += `${line.slice(1)}\n`;
        continue;
      }
      fail(`в новом файле каждая строка должна начинаться с '+', получено '${trimmed}'. ${HUNK_HEADERS_HINT}`, n);
    }
    // mode === 'update'
    const upd = line.replace(/\s+$/, '');
    if (header(upd, n)) continue;
    const hunk = hunks[hunks.length - 1];
    const chunks = hunk.chunks;
    const last = chunks[chunks.length - 1];
    if (last && last.isEndOfFile) {
      if (!upd) continue;
      if (upd !== EMPTY_CHANGE_CONTEXT && !upd.startsWith(CHANGE_CONTEXT)) {
        fail(`после '*** End of File' ожидается новый блок '@@', получено '${line}'`, n);
      }
    }
    if (!chunks.length && hunk.movePath == null && upd.startsWith(MOVE_TO)) {
      hunk.movePath = upd.slice(MOVE_TO.length).trim();
      continue;
    }
    if ((upd === EMPTY_CHANGE_CONTEXT || upd.startsWith(CHANGE_CONTEXT)) && last && !last.oldLines.length && !last.newLines.length) {
      fail(`неожиданная строка '${line}': каждая строка должна начинаться с ' ', '+' или '-'`, n);
    }
    if (upd === EMPTY_CHANGE_CONTEXT) {
      chunks.push(newChunk());
      continue;
    }
    if (upd.startsWith(CHANGE_CONTEXT)) {
      chunks.push(newChunk(upd.slice(CHANGE_CONTEXT.length)));
      continue;
    }
    if (upd === EOF_MARKER) {
      if (!last || (!last.oldLines.length && !last.newLines.length)) fail('блок изменений без строк', n);
      last.isEndOfFile = true;
      continue;
    }
    const target = () => {
      if (!chunks.length) chunks.push(newChunk());
      return chunks[chunks.length - 1];
    };
    if (line === '') {
      pushContext(target(), '');
      continue;
    }
    if (line.startsWith(' ')) {
      pushContext(target(), line.slice(1));
      continue;
    }
    if (line.startsWith('+')) {
      target().newLines.push(line.slice(1));
      continue;
    }
    if (line.startsWith('-')) {
      target().oldLines.push(line.slice(1));
      continue;
    }
    if (last && (last.oldLines.length || last.newLines.length)) {
      fail(`ожидался новый блок '@@', получено '${line}'`, n);
    }
    fail(`неожиданная строка '${line}': каждая строка должна начинаться с ' ', '+' или '-'`, n);
  }
  if (mode !== 'ended') throw new PatchError("Последняя строка патча должна быть '*** End Patch'");
  return hunks;
}

/* ---------------------------------------------------------- seek_sequence */

const PUNCT_MAP = new Map([
  ...'‐‑‒–—―−'.split('').map((c) => [c, '-']),
  ...'‘’‚‛'.split('').map((c) => [c, "'"]),
  ...'“”„‟'.split('').map((c) => [c, '"']),
  ...'            　'.split('').map((c) => [c, ' ']),
]);

function normalisePunct(s) {
  let out = '';
  for (const ch of s.trim()) out += PUNCT_MAP.get(ch) || ch;
  return out;
}

/**
 * Найти последовательность строк pattern в lines начиная с start. Сравнение всё мягче:
 * точно → без пробелов в конце → без пробелов по краям → с заменой «умных» кавычек и тире.
 * eof — сначала пробуем конец файла.
 */
function seekSequence(lines, pattern, start, eof) {
  if (!pattern.length) return start;
  if (pattern.length > lines.length) return -1;
  const searchStart = eof ? Math.max(lines.length - pattern.length, start) : start;
  const last = lines.length - pattern.length;
  const passes = [(s) => s, (s) => s.replace(/\s+$/, ''), (s) => s.trim(), normalisePunct];
  for (const norm of passes) {
    const pat = pattern.map(norm);
    for (let i = searchStart; i <= last; i += 1) {
      let ok = true;
      for (let j = 0; j < pat.length; j += 1) {
        if (norm(lines[i + j]) !== pat[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
  }
  return -1;
}

/* ------------------------------------------------------------ source file */

/** Строки файла с их окончаниями (\n, \r\n, \r) — чтобы не испортить переводы строк. */
function parseSource(contents) {
  const lines = [];
  let preferred = null;
  const re = /\r\n|\r|\n/g;
  let start = 0;
  let m;
  while ((m = re.exec(contents))) {
    preferred = preferred || m[0];
    lines.push({ text: contents.slice(start, m.index), ending: m[0] });
    start = m.index + m[0].length;
  }
  if (start < contents.length) lines.push({ text: contents.slice(start), ending: null });
  return { lines, preferred: preferred || '\n' };
}

function computeReplacements(originalLines, filePath, chunks) {
  const replacements = [];
  let lineIndex = 0;
  for (const chunk of chunks) {
    if (chunk.changeContext != null) {
      const idx = seekSequence(originalLines, [chunk.changeContext], lineIndex, false);
      if (idx < 0) throw new PatchError(`Не нашёл строку-якорь '${chunk.changeContext}' в ${filePath}`);
      lineIndex = idx + 1;
    }
    if (!chunk.oldLines.length) {
      replacements.push([originalLines.length, 0, chunk.newLines.slice()]);
      continue;
    }
    let pattern = chunk.oldLines;
    let newSlice = chunk.newLines;
    let found = seekSequence(originalLines, pattern, lineIndex, chunk.isEndOfFile);
    if (found < 0 && pattern[pattern.length - 1] === '') {
      pattern = pattern.slice(0, -1);
      if (newSlice[newSlice.length - 1] === '') newSlice = newSlice.slice(0, -1);
      found = seekSequence(originalLines, pattern, lineIndex, chunk.isEndOfFile);
    }
    if (found < 0) {
      throw new PatchError(
        `Не нашёл в ${filePath} строки, которые нужно заменить:\n${chunk.oldLines.join('\n')}\n` +
          'Прочитай файл заново (read_file) и возьми строки точно как в файле.'
      );
    }
    // Строки контекста оставляем как в оригинале (с их окончаниями), меняем только между ними.
    let oldStart = 0;
    let newStart = 0;
    for (const [oldCtx, newCtx] of chunk.contextIdx) {
      if (oldCtx >= pattern.length || newCtx >= newSlice.length) break;
      if (oldStart !== oldCtx || newStart !== newCtx) {
        replacements.push([found + oldStart, oldCtx - oldStart, newSlice.slice(newStart, newCtx)]);
      }
      oldStart = oldCtx + 1;
      newStart = newCtx + 1;
    }
    if (oldStart !== pattern.length || newStart !== newSlice.length) {
      replacements.push([found + oldStart, pattern.length - oldStart, newSlice.slice(newStart)]);
    }
    lineIndex = found + pattern.length;
  }
  replacements.sort((a, b) => a[0] - b[0]);
  return replacements;
}

function applyChunks(original, filePath, chunks) {
  const src = parseSource(original);
  const replacements = computeReplacements(src.lines.map((l) => l.text), filePath, chunks);
  const out = [];
  let idx = 0;
  for (const [start, oldLen, segment] of replacements) {
    while (idx < start) out.push(src.lines[idx++]);
    idx += oldLen;
    for (const text of segment) out.push({ text, ending: src.preferred });
  }
  while (idx < src.lines.length) out.push(src.lines[idx++]);
  return { content: out.map((l) => l.text + (l.ending || src.preferred)).join(''), replacements };
}

/* ------------------------------------------------------------------- plan */

function countLines(s) {
  if (!s) return 0;
  return s.split('\n').length - (s.endsWith('\n') ? 1 : 0);
}

function stats(chunks) {
  let added = 0;
  let removed = 0;
  for (const c of chunks) {
    const ctx = c.contextIdx.length;
    added += c.newLines.length - ctx;
    removed += c.oldLines.length - ctx;
  }
  return { added, removed };
}

/**
 * Рассчитать все изменения, ничего не записывая.
 * io: { resolve(p) → абсолютный путь (бросает, если нельзя), read(abs) → текст | null, exists(abs) }
 */
function planPatch(patchText, io) {
  const hunks = parsePatch(patchText);
  if (!hunks.length) throw new PatchError('В патче нет ни одного файла');
  const changes = [];
  const touched = new Map(); // abs → текущее содержимое внутри патча (несколько блоков на один файл)
  const current = (abs) => (touched.has(abs) ? touched.get(abs) : io.read(abs));
  for (const h of hunks) {
    const abs = io.resolve(h.path);
    if (h.type === 'add') {
      changes.push({ action: 'add', path: abs, before: current(abs), after: h.contents, added: countLines(h.contents), removed: 0 });
      touched.set(abs, h.contents);
    } else if (h.type === 'delete') {
      const before = current(abs);
      if (before == null) throw new PatchError(`Нельзя удалить ${abs}: файла нет`);
      changes.push({ action: 'delete', path: abs, before, after: null, added: 0, removed: countLines(before) });
      touched.set(abs, null);
    } else {
      const before = current(abs);
      if (before == null) throw new PatchError(`Файл не найден: ${abs}. Для нового файла используй '*** Add File:'`);
      const { content } = applyChunks(before, abs, h.chunks);
      const moveTo = h.movePath ? io.resolve(h.movePath) : null;
      changes.push({ action: moveTo && moveTo !== abs ? 'move' : 'update', path: abs, movePath: moveTo, before, after: content, ...stats(h.chunks) });
      if (moveTo && moveTo !== abs) {
        touched.set(abs, null);
        touched.set(moveTo, content);
      } else touched.set(abs, content);
    }
  }
  return changes;
}

/** Короткий unified-diff для показа пользователю (без внешних библиотек). */
function miniDiff(before, after, context = 2, maxLines = 80) {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s += 1;
  let ea = a.length - 1;
  let eb = b.length - 1;
  while (ea >= s && eb >= s && a[ea] === b[eb]) {
    ea -= 1;
    eb -= 1;
  }
  const out = [`@@ строка ${s + 1}`];
  for (let i = Math.max(0, s - context); i < s; i += 1) out.push(` ${a[i]}`);
  for (let i = s; i <= ea; i += 1) out.push(`-${a[i]}`);
  for (let i = s; i <= eb; i += 1) out.push(`+${b[i]}`);
  for (let i = ea + 1; i < Math.min(a.length, ea + 1 + context); i += 1) out.push(` ${a[i]}`);
  if (out.length > maxLines) return [...out.slice(0, maxLines), `… ещё ${out.length - maxLines} строк`].join('\n');
  return out.join('\n');
}

module.exports = { parsePatch, planPatch, applyChunks, seekSequence, miniDiff, PatchError };
