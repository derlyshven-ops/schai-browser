'use strict';

/**
 * Инструкции проекта из AGENTS.md (открытый формат, его читают Codex, Cursor и др.).
 * Собираем файлы от корня проекта (папка с .git) до рабочей папки и добавляем в промпт агента.
 *
 * Discovery rules are adapted from OpenAI Codex (https://github.com/openai/codex),
 * codex-rs/core/src/agents_md.rs: AGENTS.override.md takes precedence over AGENTS.md in each
 * directory, files are concatenated root → cwd, the walk stops at the project root, total size
 * is capped at 32 KiB. Copyright 2025 OpenAI. Licensed under the Apache License, Version 2.0
 * (see electron/THIRD_PARTY_NOTICES.md). Modified by Schai: user-level file in ~/.schai, CLAUDE.md as a
 * fallback name, Russian prompt block.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const NAMES = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md'];
const ROOT_MARKERS = ['.git'];
const MAX_TOTAL_BYTES = 32 * 1024;
const MAX_DEPTH = 40;

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Корень проекта: ближайшая вверх папка с .git; без него — только сама папка. */
function projectRoot(cwd) {
  let dir = path.resolve(cwd);
  for (let i = 0; i < MAX_DEPTH; i += 1) {
    if (ROOT_MARKERS.some((m) => fs.existsSync(path.join(dir, m)))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.resolve(cwd);
}

function docInDir(dir) {
  for (const name of NAMES) {
    const p = path.join(dir, name);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* нет файла */
    }
  }
  return null;
}

/** Пути файлов инструкций: корень → … → cwd. Домашнюю папку и / как «проект» не берём. */
function discover(cwd) {
  if (!cwd || !isDir(cwd)) return [];
  const target = path.resolve(cwd);
  const home = os.homedir();
  if (target === home || target === path.parse(target).root) return [];
  const root = projectRoot(target);
  const chain = [];
  let dir = target;
  for (let i = 0; i < MAX_DEPTH; i += 1) {
    chain.unshift(dir);
    if (dir === root) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return chain.map(docInDir).filter(Boolean);
}

function userDoc() {
  const p = path.join(os.homedir(), '.schai', 'AGENTS.md');
  try {
    return fs.statSync(p).isFile() ? p : null;
  } catch {
    return null;
  }
}

/** [{ path, text }] в пределах 32 КБ на все файлы. */
function load(cwd) {
  const files = [userDoc(), ...discover(cwd)].filter(Boolean);
  let remaining = MAX_TOTAL_BYTES;
  const out = [];
  for (const p of files) {
    if (remaining <= 0) break;
    let buf;
    try {
      buf = fs.readFileSync(p);
    } catch {
      continue;
    }
    const truncated = buf.length > remaining;
    const text = buf.subarray(0, remaining).toString('utf8');
    if (!text.trim()) continue;
    out.push({ path: p, text: truncated ? `${text}\n…[обрезано: лимит 32 КБ на инструкции]` : text });
    remaining -= Math.min(buf.length, remaining);
  }
  return out;
}

function promptBlock(cwd) {
  const docs = load(cwd);
  if (!docs.length) return '';
  const body = docs.map((d) => `--- ${d.path} ---\n${d.text.trim()}`).join('\n\n');
  return (
    '[Инструкции проекта — AGENTS.md]\n' +
    'Следуй им при работе с файлами этого проекта. Если ниже по дереву (в подпапке, где правишь файлы) есть свой ' +
    'AGENTS.md — прочитай его: он уточняет правила для своей папки. Прямые указания пользователя в чате важнее.\n' +
    body
  );
}

module.exports = { discover, load, promptBlock, projectRoot, MAX_TOTAL_BYTES };
