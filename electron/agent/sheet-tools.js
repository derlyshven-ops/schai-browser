'use strict';

// Таблицы для ИИ во вкладке Schai (18.10.2026), по образцу «Делегата» (sheet_tools.py) и серверного
// sheetAgent.ts schai.ru: обзор с профилем столбцов, поиск, чтение с адресами, расчёты КОДОМ (фильтр,
// группировка, суммы — ИИ не считает в уме), безопасная запись (формулы не затираем, «до/после», проверка
// ✅/❌), вкладки, оформление, откат.
//
// Одни и те же инструменты для двух источников:
//   • Google Таблица (ссылка, id или название) → сервер schai.ru /api/assistant/sheet-op (там Google-доступ);
//   • файл на этом Mac (.xlsx/.xlsm/.csv/.tsv) → считаем здесь же (office-docs.js).

const fs = require('fs');
const path = require('path');
const office = require('./office-docs');

const LOCAL_EXT = /\.(xlsx|xlsm|csv|tsv|xls|numbers|ods)$/i;
const MAX_TEXT = 30000;

// «Текущая таблица» — чтобы «а теперь посчитай по месяцам» работало без повторной ссылки.
const current = new Map(); // userDataPath → { file, name, local }
const lastWrite = new Map(); // локальный путь → путь резервной копии до последней записи (для отката)
const converted = new Map(); // старый формат (.xls/.numbers/.ods) → новый .xlsx рядом, куда идут правки

function remember(ud, ref) {
  if (ref?.file) current.set(ud || '', ref);
}

function resolveFile(ud, file, expand, hints = {}) {
  const raw = String(file || '').trim();
  const viewer = hints.viewer && LOCAL_EXT.test(hints.viewer) && fs.existsSync(hints.viewer) ? hints.viewer : '';
  if (!raw) {
    // Без file: открытая слева таблица, иначе та, с которой работали последней.
    if (viewer) return { file: viewer, name: path.basename(viewer), local: true };
    const cur = current.get(ud || '');
    if (!cur) throw new Error('Не указана таблица: дай ссылку на Google Таблицу, её название или путь к .xlsx/.csv');
    return cur;
  }
  const looksPath = /^(~|\/|\.{1,2}\/)/.test(raw) || (LOCAL_EXT.test(raw) && !/^https?:/i.test(raw));
  if (looksPath) {
    let p = expand ? expand(raw) : path.resolve(raw);
    if (!fs.existsSync(p) && !path.isAbsolute(raw) && !raw.startsWith('~')) {
      // Короткое имя «Продажи.xlsx»: открытый файл, папка проекта, Рабочий стол, Загрузки, Документы.
      const home = require('os').homedir();
      const base = path.basename(raw).toLowerCase();
      const cand = [viewer, ...[hints.workspace, path.join(home, 'Desktop'), path.join(home, 'Downloads'), path.join(home, 'Documents')].filter(Boolean).map((d) => path.join(d, raw))];
      const hit = cand.find((c) => c && fs.existsSync(c) && (c === viewer ? path.basename(c).toLowerCase() === base : true));
      if (hit) p = expand ? expand(hit) : hit;
    }
    if (!fs.existsSync(p)) throw new Error(`Файл не найден: ${p}. Дай полный путь (например, из открытого файла) или ссылку на Google Таблицу.`);
    if (!LOCAL_EXT.test(p)) throw new Error('Локально поддерживаются .xlsx, .xlsm, .csv, .tsv, а также .xls, .numbers, .ods (через конвертацию)');
    return { file: p, name: path.basename(p), local: true };
  }
  return { file: raw, name: raw, local: false };
}

// ── чтение локальной таблицы ─────────────────────────────────────────────────────────────────

function parseDelimited(text, sep) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

function detectSep(text, ext) {
  if (/\.tsv$/i.test(ext)) return '\t';
  const head = String(text).split(/\r?\n/).slice(0, 5).join('\n');
  const score = (c) => (head.match(new RegExp(c === '\t' ? '\t' : `\\${c}`, 'g')) || []).length;
  return ['\t', ';', ','].sort((a, b) => score(b) - score(a))[0];
}

/** → { name, sheets, grid[r][c]={shown,raw,f}, kind, commaDecimal } */
function loadLocal(filePath, sheet) {
  if (/\.(csv|tsv)$/i.test(filePath)) {
    const text = fs.readFileSync(filePath, 'utf8');
    const sep = detectSep(text, filePath);
    const rows = parseDelimited(text, sep);
    const grid = rows.map((r) => r.map((v) => (v === '' ? undefined : { shown: v, raw: v, f: '' })));
    return { name: path.basename(filePath), sheets: [path.basename(filePath)], grid, kind: 'csv', sep, commaDecimal: sep === ';' };
  }
  const pkg = office.Pkg.load(filePath);
  const g = office.xlsxGrid(pkg, sheet);
  return { ...g, kind: 'xlsx', commaDecimal: false, pkg };
}

// ── общие помощники (как в sheetAgent.ts schai.ru, чтобы ИИ видел одинаковое) ──────────────────

const col = (i) => office.numToCol(i + 1);
const text = (cell) => (cell ? String(cell.shown ?? '') : '');

function toNumber(v, commaDecimal = true) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v ?? '').trim();
  if (!s) return null;
  const pct = /%\s*$/.test(s);
  s = s.replace(/[\s  ]/g, '').replace(/[₽$€]|руб\.?|р\.$/gi, '').replace(/%$/, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else if (commaDecimal || /^-?\d+,\d+$/.test(s)) s = s.replace(',', '.');
  if (!/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? (pct ? n / 100 : n) : null;
}

function toIsoDate(v) {
  const s = String(v ?? '').trim();
  let m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

const isTexty = (c) => c && text(c).trim() && toNumber(text(c)) === null && !toIsoDate(text(c)) && !c.f;

/** Объединённые ячейки: значение левой верхней — во все ячейки объединения (шапки «Январь» над двумя столбцами, категории на несколько строк). */
function fillMerges(grid, merges = []) {
  if (!merges.length) return grid;
  const g = grid.map((r) => (r ? r.slice() : []));
  for (const m of merges) {
    const top = (g[m.r1 - 1] || [])[m.c1 - 1];
    if (!top) continue;
    for (let r = m.r1; r <= m.r2; r += 1) {
      while (g.length < r) g.push([]);
      for (let c = m.c1; c <= m.c2; c += 1) {
        if (r === m.r1 && c === m.c1) continue;
        if (!g[r - 1][c - 1] || !text(g[r - 1][c - 1]).trim()) g[r - 1][c - 1] = { ...top, merged: true };
      }
    }
  }
  return g;
}

/** Строка-заголовок отчёта («Отчёт по кампаниям, Q1»): одно значение на всю ширину. */
function isTitleRow(row) {
  const vals = (row || []).filter((c) => c && text(c).trim());
  return vals.length > 0 && new Set(vals.map((c) => text(c).trim())).size === 1 && (vals.length === 1 || vals.some((c) => c.merged));
}

function detectHeaderRow(grid) {
  let best = 0;
  let bestScore = -1;
  for (let r = 0; r < Math.min(grid.length, 12); r += 1) {
    if (isTitleRow(grid[r])) continue;
    const score = (grid[r] || []).filter(isTexty).length;
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

// \b не работает с кириллицей — граница слова явно.
const TOTAL_RE = /^(итого|всего|total|сумма|итог)(?=$|[\s:.,(])/iu;

/**
 * Таблица из сетки: шапка может быть в 2–3 строки («Январь» над «Показы | Клики») — тогда имя столбца
 * «Январь · Показы»; объединения раскрыты; строки «Итого» и заголовок отчёта отдельно.
 */
function buildTable(src) {
  const grid = fillMerges(src.grid, src.merges);
  let h = detectHeaderRow(grid);
  // Шапка вверх: строка над найденной тоже из текста (и не заголовок отчёта) — это верхний ярус шапки.
  let top = h;
  while (top > 0 && h - top < 2 && !isTitleRow(grid[top - 1]) && (grid[top - 1] || []).filter(isTexty).length >= 2) top -= 1;
  // Шапка вниз: следующая строка тоже вся из текста, а под ней уже числа — нижний ярус.
  while (
    h + 1 < grid.length &&
    h - top < 2 &&
    (grid[h + 1] || []).filter(isTexty).length >= 2 &&
    (grid[h + 1] || []).filter((c) => c && text(c).trim()).every((c) => isTexty(c)) &&
    (grid[h + 2] || []).some((c) => c && !isTexty(c) && text(c).trim())
  ) h += 1;
  const width = Math.max(0, ...grid.map((r) => (r ? r.length : 0)));
  const header = Array.from({ length: width }, (_, c) => {
    const parts = [];
    for (let r = top; r <= h; r += 1) {
      const v = text((grid[r] || [])[c]).trim();
      if (v && !parts.includes(v)) parts.push(v);
    }
    return parts.join(' · ');
  });
  // Одинаковые имена — с буквой столбца, чтобы ИИ различал.
  const seen = {};
  header.forEach((x, i) => {
    if (!x) return;
    const k = x.toLowerCase();
    seen[k] = (seen[k] || 0) + 1;
  });
  header.forEach((x, i) => {
    if (x && seen[x.toLowerCase()] > 1) header[i] = `${x} (${col(i)})`;
  });
  const hiddenRows = new Set((src.hiddenRows || []).map((r) => r - 1));
  const rows = [];
  const totalRows = [];
  for (let r = h + 1; r < grid.length; r += 1) {
    const row = grid[r] || [];
    if (!row.some((c) => c && text(c).trim())) continue;
    if (row.slice(0, 3).some((c) => c && !c.merged && TOTAL_RE.test(text(c).trim()))) {
      totalRows.push(r);
      continue;
    }
    rows.push({ rowIndex: r, cells: row, hidden: hiddenRows.has(r) });
  }
  return {
    headerRow: h,
    headerTop: top,
    header,
    width,
    rows,
    totalRows,
    commaDecimal: src.commaDecimal,
    hiddenCols: new Set((src.hiddenCols || []).map((c) => c - 1)),
    hiddenRowCount: rows.filter((r) => r.hidden).length,
    mergeCount: (src.merges || []).length,
  };
}

/** Столбец по букве или по названию. Несколько подходящих — ошибка со списком (раньше молча брался первый). */
function resolveColumn(t, ref) {
  const s = String(ref || '').trim();
  if (!s) return null;
  if (/^[A-Za-z]{1,3}$/.test(s) && !t.header.some((x) => x.toLowerCase() === s.toLowerCase())) {
    const i = office.colToNum(s) - 1;
    return i < t.width ? i : null;
  }
  const low = s.toLowerCase().replace(/[«»"]/g, '').trim();
  const exact = t.header.findIndex((x) => x.toLowerCase() === low);
  if (exact >= 0) return exact;
  for (const test of [(x) => x.startsWith(low), (x) => x.includes(low), (x) => low.includes(x)]) {
    const hits = t.header.map((x, i) => (x && test(x.toLowerCase()) ? i : -1)).filter((i) => i >= 0);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      const err = new Error(`«${s}» подходит к нескольким столбцам: ${hits.map((i) => `${col(i)} «${t.header[i]}»`).join(', ')} — укажи точнее или букву столбца.`);
      err.ambiguous = true;
      throw err;
    }
  }
  return null;
}

function cmpValue(t, row, c) {
  const cell = row.cells[c];
  const shown = text(cell).trim();
  const iso = toIsoDate(shown);
  const num = iso ? null : typeof cell?.raw === 'number' ? cell.raw : toNumber(shown, t.commaDecimal);
  return { shown, iso, num };
}

function matchFilter(t, row, c, op, value) {
  const { shown, iso, num } = cmpValue(t, row, c);
  const o = String(op || '=').trim().toLowerCase();
  const vs = String(value ?? '').trim();
  if (o === 'empty') return shown === '';
  if (o === 'not_empty') return shown !== '';
  if (o === 'contains') return shown.toLowerCase().includes(vs.toLowerCase());
  if (o === 'not_contains') return !shown.toLowerCase().includes(vs.toLowerCase());
  if (o === 'in') return vs.split('|').map((x) => x.trim().toLowerCase()).includes(shown.toLowerCase());
  const viso = toIsoDate(vs);
  const vnum = viso ? null : toNumber(vs, t.commaDecimal);
  let cmp = null;
  if (iso && viso) cmp = iso < viso ? -1 : iso > viso ? 1 : 0;
  else if (num !== null && vnum !== null) cmp = Math.abs(num - vnum) < 1e-9 ? 0 : num < vnum ? -1 : 1;
  if (cmp === null) {
    if (o === '=' || o === '==') return shown.toLowerCase() === vs.toLowerCase();
    if (o === '!=' || o === '<>') return shown.toLowerCase() !== vs.toLowerCase();
    return false;
  }
  return { '=': cmp === 0, '==': cmp === 0, '!=': cmp !== 0, '<>': cmp !== 0, '>': cmp > 0, '>=': cmp >= 0, '<': cmp < 0, '<=': cmp <= 0 }[o] ?? false;
}

function fmtNum(v) {
  if (!Number.isFinite(v)) return '—';
  const r = Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;
  return r.toLocaleString('ru-RU', { maximumFractionDigits: 4 });
}

function fileLine(ref, src) {
  return `Таблица «${ref.name}»${src.sheets.length > 1 ? `, вкладка «${src.name}»` : ''} (${ref.file})`;
}

// ── профиль столбцов (что в каких столбцах — чтобы ИИ не угадывал по сырому тексту) ──────────────

function colType(cells) {
  const vals = cells.filter((c) => c && (text(c).trim() || c.f));
  if (!vals.length) return 'пусто';
  if (vals.filter((c) => c.f).length >= vals.length * 0.5) return 'формула';
  const share = (pred) => vals.filter(pred).length / vals.length;
  if (share((c) => /%\s*$/.test(text(c))) >= 0.6) return 'процент';
  if (share((c) => /[₽$€]|руб/i.test(text(c))) >= 0.6) return 'деньги';
  if (share((c) => toIsoDate(text(c))) >= 0.7) return 'дата';
  if (share((c) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(text(c).trim())) >= 0.7) return 'время';
  if (share((c) => typeof c.raw === 'number' || toNumber(text(c)) !== null) >= 0.8) return 'число';
  if (share((c) => ['да', 'нет', 'true', 'false', 'yes', 'no', '+', '-'].includes(text(c).trim().toLowerCase())) >= 0.8) return 'да/нет';
  return 'текст';
}

function profile(src) {
  const t = buildTable(src);
  const lines = [];
  for (let c = 0; c < Math.min(t.width, 60); c += 1) {
    const cells = t.rows.map((r) => r.cells[c]);
    const nonempty = cells.filter((x) => x && text(x).trim());
    if (!t.header[c] && !nonempty.length) continue;
    const type = colType(cells);
    let range = '';
    if (['число', 'процент', 'деньги'].includes(type)) {
      const nums = nonempty.map((x) => (typeof x.raw === 'number' ? x.raw : toNumber(text(x)))).filter((n) => n !== null);
      const f = (n) => (type === 'процент' ? `${fmtNum(n * 100)}%` : fmtNum(n));
      if (nums.length) range = `от ${f(Math.min(...nums))} до ${f(Math.max(...nums))}`;
    } else if (type === 'дата' || type === 'время') {
      const s = nonempty.map((x) => toIsoDate(text(x)) || text(x)).sort();
      if (s.length) range = `${s[0]}…${s[s.length - 1]}`;
    } else if (type === 'формула') {
      const f = cells.find((x) => x?.f)?.f || '';
      range = f ? `напр. ${f.slice(0, 50)}` : '';
    } else if (nonempty.length) {
      const uniq = [...new Set(nonempty.map((x) => text(x).trim().slice(0, 30)))];
      range = `${uniq.length} разных: ${uniq.slice(0, 3).map((u) => `«${u}»`).join(', ')}`;
    }
    lines.push(`${col(c)}${t.hiddenCols.has(c) ? ' (скрыт)' : ''}: ${t.header[c] ? `«${t.header[c]}»` : '(без заголовка)'} — ${type}, заполнено ${nonempty.length}/${t.rows.length}${range ? `, ${range}` : ''}`);
  }
  return { t, lines };
}

// ── операции над локальным файлом ─────────────────────────────────────────────────────────────

function localOverview(ref, sheet) {
  const first = loadLocal(ref.file, sheet);
  const names = sheet ? [first.name] : first.sheets.slice(0, 12);
  const blocks = [];
  for (const name of names) {
    const src = name === first.name ? first : loadLocal(ref.file, name);
    const { t, lines } = profile(src);
    blocks.push(
      `Вкладка «${src.name}»: строк данных ${t.rows.length}, шапка ${t.headerTop !== t.headerRow ? `в строках ${t.headerTop + 1}–${t.headerRow + 1} (многоуровневая, имена столбцов склеены через «·»)` : `в строке ${t.headerRow + 1}`}` +
        `${t.totalRows.length ? `, строки «Итого»: ${t.totalRows.map((r) => r + 1).join(', ')}` : ''}${t.mergeCount ? `, объединений ячеек: ${t.mergeCount}` : ''}` +
        `${t.hiddenRowCount ? `, скрытых строк: ${t.hiddenRowCount} (в расчётах учитываются, как в Excel)` : ''}${src.truncated ? ' (показана часть — лист очень большой)' : ''}\n` +
        (lines.map((l) => `  ${l}`).join('\n') || '  (пусто)')
    );
  }
  return {
    text:
      `Таблица «${ref.name}» (${ref.file}), вкладок ${first.sheets.length}: ${first.sheets.map((s) => `«${s}»`).join(', ')}\n\n${blocks.join('\n\n')}\n\n` +
      'Расчёты — sheet_query (считает код), поиск — sheet_find, ячейки с адресами — sheet_read.',
  };
}

function localFind(ref, { text: needle, sheet, exact, limit }) {
  const q = String(needle || '').trim();
  if (!q) throw new Error('sheet_find: что искать (text)');
  const first = loadLocal(ref.file, sheet);
  const names = sheet ? [first.name] : first.sheets;
  const max = Math.min(Number(limit) || 50, 300);
  const hits = [];
  const low = q.toLowerCase();
  const qNum = toNumber(q);
  for (const name of names) {
    const src = name === first.name ? first : loadLocal(ref.file, name);
    const t = buildTable(src);
    src.grid.forEach((row, r) => {
      (row || []).forEach((cell, c) => {
        if (!cell || hits.length >= max) return;
        const s = text(cell).trim();
        const ok = exact
          ? s.toLowerCase() === low || (qNum !== null && (cell.raw === qNum || toNumber(s) === qNum))
          : s.toLowerCase().includes(low) || (cell.f && cell.f.toLowerCase().includes(low));
        if (!ok) return;
        const ctx = (row || [])
          .map((x, i) => (x && text(x).trim() && i !== c ? `${t.header[i] || col(i)}: ${text(x).slice(0, 40)}` : ''))
          .filter(Boolean)
          .slice(0, 5)
          .join('; ');
        hits.push(`«${src.name}»!${col(c)}${r + 1}${t.header[c] && r !== t.headerRow ? ` [${t.header[c]}]` : ''} = ${s.slice(0, 80)}${cell.f ? ` (${cell.f})` : ''}${ctx ? ` — строка: ${ctx}` : ''}`);
      });
    });
  }
  return {
    text: hits.length
      ? `Найдено «${q}» в ${ref.name}: ${hits.length}${hits.length >= max ? '+' : ''}\n${hits.join('\n')}`
      : `«${q}» в таблице «${ref.name}» не найдено${sheet ? ` (вкладка «${sheet}»)` : ''}.`,
  };
}

function localRead(ref, { sheet, range, formulas }) {
  const src = loadLocal(ref.file, sheet);
  const m = /^([A-Z]+)?(\d+)?(?::([A-Z]+)?(\d+)?)?$/i.exec(String(range || 'A1:Z60').replace(/\$/g, '').trim());
  if (!m) throw new Error(`Непонятный диапазон «${range}» — нужен вид A1:H40`);
  const c1 = m[1] ? office.colToNum(m[1]) - 1 : 0;
  const r1 = m[2] ? Number(m[2]) - 1 : 0;
  const c2 = m[3] ? office.colToNum(m[3]) - 1 : m[1] && !range?.includes(':') ? c1 : 25;
  const r2 = m[4] ? Number(m[4]) - 1 : m[2] && !range?.includes(':') ? r1 : r1 + 59;
  const lines = [];
  for (let r = r1; r <= Math.min(r2, src.grid.length - 1); r += 1) {
    const cells = [];
    for (let c = c1; c <= c2; c += 1) {
      const cell = (src.grid[r] || [])[c];
      if (!cell || (!text(cell).trim() && !cell.f)) continue;
      cells.push(`${col(c)}${r + 1}=${formulas && cell.f ? cell.f : text(cell).slice(0, 120)}${!formulas && cell.f ? ' ƒ' : ''}`);
    }
    if (cells.length) lines.push(cells.join(' | '));
  }
  let out = lines.join('\n') || '(диапазон пуст)';
  if (out.length > MAX_TEXT) out = `${out.slice(0, MAX_TEXT)}\n… (обрезано — читай меньший диапазон)`;
  return { text: `${fileLine(ref, src)}!${range || 'A1:Z60'}${formulas ? ' (формулы)' : ' (ƒ — в ячейке формула)'}:\n${out}` };
}

function localQuery(ref, { sheet, spec }) {
  const src = loadLocal(ref.file, sheet);
  const t = buildTable(src);
  spec = spec || {};
  const unknown = [];
  const colOf = (r) => {
    const i = resolveColumn(t, r);
    if (i === null) unknown.push(r);
    return i;
  };
  let rows = t.rows;
  for (const f of spec.filters || []) {
    const c = colOf(f.column);
    if (c !== null) rows = rows.filter((r) => matchFilter(t, r, c, f.op, f.value));
  }
  const groupCols = (spec.group_by || []).map((g) => colOf(g));
  const aggs = (spec.aggregates || []).map((a) => ({
    fn: String(a.fn || 'sum').toLowerCase(),
    c: a.column ? colOf(a.column) : null,
    of: a.of ? colOf(a.of) : null,
    label: a.as || `${String(a.fn || 'sum').toLowerCase()}${a.column ? `(${t.header[resolveColumn(t, a.column) ?? -1] || a.column})` : ''}${a.of ? `/${t.header[resolveColumn(t, a.of) ?? -1] || a.of}` : ''}`,
  }));
  if (unknown.length) {
    throw new Error(`Не нашёл столбцы: ${unknown.map((u) => `«${u}»`).join(', ')}. Столбцы: ${t.header.map((h, i) => `${col(i)}${h ? ` «${h}»` : ''}`).join(', ')}.`);
  }
  const out = [fileLine(ref, src), `Строк в данных: ${t.rows.length}, подошло под фильтры: ${rows.length}.`];
  const notes = [];
  if (t.totalRows.length) notes.push(`строки «Итого» (${t.totalRows.map((r) => r + 1).join(', ')}) не учитывал`);
  if (!aggs.length && !groupCols.length) {
    const show = (spec.columns || []).map((c) => colOf(c)).filter((c) => c !== null);
    const use = show.length ? show : Array.from({ length: t.width }, (_, i) => i);
    let list = rows;
    if (spec.sort?.by) {
      const sc = colOf(spec.sort.by);
      if (sc !== null) {
        const dir = spec.sort.dir === 'asc' ? 1 : -1;
        list = [...rows].sort((a, b) => {
          const x = cmpValue(t, a, sc);
          const y = cmpValue(t, b, sc);
          const xv = x.iso ?? x.num ?? x.shown;
          const yv = y.iso ?? y.num ?? y.shown;
          return (xv < yv ? -1 : xv > yv ? 1 : 0) * dir;
        });
      }
    }
    const limit = Math.min(Math.max(1, Number(spec.limit) || 50), 200);
    out.push(`| строка | ${use.map((c) => t.header[c] || col(c)).join(' | ')} |`);
    for (const r of list.slice(0, limit)) out.push(`| ${r.rowIndex + 1} | ${use.map((c) => text(r.cells[c]).slice(0, 60)).join(' | ')} |`);
    if (list.length > limit) out.push(`…показал ${limit} из ${list.length}`);
    if (notes.length) out.push(`Заметки: ${notes.join('; ')}.`);
    return { text: out.join('\n') };
  }
  let skipped = 0;
  const nums = (rs, c) => {
    const xs = [];
    for (const r of rs) {
      const v = cmpValue(t, r, c);
      if (v.num !== null) xs.push(v.num);
      else if (v.shown !== '') skipped += 1;
    }
    return xs;
  };
  const compute = (rs) =>
    aggs.map((a) => {
      if (a.fn === 'count') return a.c === null ? rs.length : rs.filter((r) => text(r.cells[a.c]).trim()).length;
      if (a.c === null) return NaN;
      if (a.fn === 'count_distinct') return new Set(rs.map((r) => text(r.cells[a.c]).trim()).filter(Boolean)).size;
      const xs = nums(rs, a.c);
      if (a.fn === 'ratio') {
        const den = a.of === null ? 0 : nums(rs, a.of).reduce((p, q) => p + q, 0);
        return den ? xs.reduce((p, q) => p + q, 0) / den : NaN;
      }
      if (!xs.length) return NaN;
      if (a.fn === 'sum') return xs.reduce((p, q) => p + q, 0);
      if (a.fn === 'avg' || a.fn === 'mean') return xs.reduce((p, q) => p + q, 0) / xs.length;
      if (a.fn === 'min') return Math.min(...xs);
      if (a.fn === 'max') return Math.max(...xs);
      if (a.fn === 'median') {
        const s = [...xs].sort((p, q) => p - q);
        const m = Math.floor(s.length / 2);
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
      }
      return NaN;
    });
  const groups = new Map();
  for (const r of rows) {
    const key = groupCols.map((c) => (c === null ? '' : text(r.cells[c]).trim() || '(пусто)'));
    const k = key.join('\u0001');
    const g = groups.get(k) || { key, rows: [] };
    g.rows.push(r);
    groups.set(k, g);
  }
  let table = [...groups.values()].map((g) => ({ key: g.key, n: g.rows.length, vals: compute(g.rows) }));
  const total = compute(rows);
  const sortBy = spec.sort?.by ? String(spec.sort.by).toLowerCase() : '';
  const dir = spec.sort?.dir === 'asc' ? 1 : -1;
  if (sortBy) {
    const ai = aggs.findIndex((a) => a.label.toLowerCase() === sortBy || a.label.toLowerCase().includes(sortBy));
    if (ai >= 0) table.sort((x, y) => ((x.vals[ai] || 0) - (y.vals[ai] || 0)) * dir);
    else table.sort((x, y) => (x.key.join() < y.key.join() ? -1 : 1) * dir);
  } else if (aggs.length) table.sort((x, y) => (y.vals[0] || 0) - (x.vals[0] || 0));
  const limit = Math.min(Math.max(1, Number(spec.limit) || 50), 300);
  const more = table.length - limit;
  table = table.slice(0, limit);
  const pctCol = (c) => {
    if (c === null) return false;
    const filled = t.rows.map((r) => text(r.cells[c]).trim()).filter(Boolean);
    return filled.length > 0 && filled.filter((s) => /%\s*$/.test(s)).length / filled.length > 0.5;
  };
  const show = (a, v) => {
    if (Number.isNaN(v)) return '—';
    if (['sum', 'avg', 'mean', 'min', 'max', 'median'].includes(a.fn) && pctCol(a.c)) return `${fmtNum(v * 100)}%`;
    if (a.fn === 'ratio' && Math.abs(v) <= 1.5) return `${fmtNum(v)} (=${fmtNum(v * 100)}%)`;
    return fmtNum(v);
  };
  if (groupCols.length) {
    out.push(`| ${[...groupCols.map((c) => (c === null ? '?' : t.header[c] || col(c))), 'строк', ...aggs.map((a) => a.label)].join(' | ')} |`);
    for (const row of table) out.push(`| ${[...row.key, String(row.n), ...row.vals.map((v, i) => show(aggs[i], v))].join(' | ')} |`);
    if (more > 0) out.push(`…ещё ${more} групп`);
  }
  out.push(`ИТОГО по подошедшим строкам: ${aggs.map((a, i) => `${a.label} = ${show(a, total[i])}`).join('; ')}`);
  if (skipped) notes.push(`${skipped} непустых ячеек не похожи на числа — пропустил`);
  if (notes.length) out.push(`Заметки: ${notes.join('; ')}.`);
  out.push('Числа посчитаны кодом по всем строкам — в ответе бери их отсюда, не пересчитывай.');
  return { text: out.join('\n') };
}

function backupDirFor(ud) {
  return ud ? path.join(ud, 'doc-backups') : path.join(require('os').tmpdir(), 'schai-doc-backups');
}

function writeCsv(ref, src, startCol, startRow, values) {
  const grid = src.grid.map((r) => (r || []).map((c) => (c ? text(c) : '')));
  values.forEach((row, i) =>
    row.forEach((v, j) => {
      const r = startRow + i;
      const c = startCol + j;
      while (grid.length <= r) grid.push([]);
      while (grid[r].length <= c) grid[r].push('');
      grid[r][c] = v == null ? '' : String(v);
    })
  );
  const q = (s) => (/[",\n\r;\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return grid.map((r) => r.map((s) => q(String(s))).join(src.sep)).join('\n') + '\n';
}

function localWrite(ref, { sheet, startCell, values, mode, overwriteFormulas }, ud) {
  if (!Array.isArray(values) || !values.length) throw new Error('values — строки значений, напр. [["текст", 10]]');
  values = values.map((r) => (Array.isArray(r) ? r : [r]));
  const cells = values.reduce((n, r) => n + r.length, 0);
  if (cells > 5000) throw new Error(`Слишком много ячеек за раз (${cells} > 5000) — разбей запись`);
  const src = loadLocal(ref.file, sheet);
  let startCol = 0;
  let startRow;
  if (mode === 'append') {
    const last = src.grid.reduce((m, row, i) => ((row || []).some((c) => c && (text(c).trim() || c.f)) ? i : m), -1);
    startRow = last + 1;
    if (startCell) startCol = office.colToNum(/^[A-Z]+/i.exec(startCell)?.[0] || 'A') - 1;
  } else {
    const m = /^([A-Z]{1,3})(\d+)$/i.exec(String(startCell || '').replace(/\$/g, '').trim());
    if (!m) throw new Error('start_cell — одна ячейка вида E10 (или mode:"append")');
    startCol = office.colToNum(m[1]) - 1;
    startRow = Number(m[2]) - 1;
  }
  const width = Math.max(...values.map((r) => r.length));
  const a1 = `${col(startCol)}${startRow + 1}:${col(startCol + width - 1)}${startRow + values.length}`;
  // Формулы не затираем молча (как в Делегате): числом формула перестанет пересчитываться.
  const formulaCells = [];
  let overwritten = 0;
  values.forEach((row, i) =>
    row.forEach((_, j) => {
      const cell = (src.grid[startRow + i] || [])[startCol + j];
      if (cell?.f) formulaCells.push(`${col(startCol + j)}${startRow + i + 1}`);
      if (cell && text(cell).trim()) overwritten += 1;
    })
  );
  if (formulaCells.length && !overwriteFormulas) {
    throw new Error(
      `В ${formulaCells.slice(0, 6).join(', ')} формулы — не перезаписываю (числом формула перестанет пересчитываться). ` +
        'Заменять формулы — только если пользователь прямо попросил эти ячейки или чинишь формулу с ошибкой (overwrite_formulas:true).'
    );
  }
  let saved;
  let editNotes = [];
  if (src.kind === 'csv') {
    const out = path.join(require('os').tmpdir(), `schai-csv-${Date.now()}.csv`);
    fs.writeFileSync(out, writeCsv(ref, src, startCol, startRow, values));
    saved = office.saveFile(out, { target: ref.file, original: ref.file, backupDir: backupDirFor(ud) });
  } else {
    const pkg = src.pkg;
    const cellsMap = {};
    values.forEach((row, i) => row.forEach((v, j) => (cellsMap[`${col(startCol + j)}${startRow + i + 1}`] = v == null ? '' : v)));
    if (mode === 'append') editNotes.push(...office.extendTables(pkg, src.name, startRow + 1, startRow + values.length));
    editNotes.push(...office.xlsxEdit(pkg, [{ op: 'set', sheet: src.name, cells: cellsMap }]).slice(1));
    saved = office.saveDoc(pkg, 'xlsx', { target: ref.file, original: ref.file, backupDir: backupDirFor(ud) });
  }
  if (saved.backup) lastWrite.set(saved.path, saved.backup);
  // Перечитываем и сверяем каждую ячейку: ✅ записалось как задумано, ❌ — нет.
  const after = loadLocal(saved.path, src.kind === 'csv' ? undefined : src.name);
  const bad = [];
  values.forEach((row, i) =>
    row.forEach((v, j) => {
      const cell = (after.grid[startRow + i] || [])[startCol + j];
      const want = v == null ? '' : String(v);
      const got = want.startsWith('=') ? cell?.f || '' : text(cell);
      const okNum = typeof v === 'number' && (cell?.raw === v || toNumber(got) === v);
      if (!(got === want || okNum || (want === '' && !cell))) bad.push(`${col(startCol + j)}${startRow + i + 1}: ждали «${want.slice(0, 30)}», в файле «${String(got).slice(0, 30)}»`);
    })
  );
  return {
    text:
      `${bad.length ? '❌' : '✅'} Записано в «${src.name}»!${a1}: ${cells} ячеек${overwritten ? `, из них ${overwritten} были непустыми` : ''}. Файл: ${saved.path}` +
      `${saved.fallback ? `\n${saved.fallback}` : ''}${saved.backup ? '\nПрежняя версия сохранена — откат: sheet_undo.' : ''}` +
      `${bad.length ? `\nНе совпало после перечитывания:\n${bad.slice(0, 10).join('\n')}` : '\nПроверка: перечитал — всё на месте.'}` +
      `${editNotes.length ? `\n${editNotes.join('\n')}` : ''}`,
    path: saved.path,
  };
}

function localTabs(ref, { action, title, newTitle, allowDelete }, ud) {
  if (/\.(csv|tsv)$/i.test(ref.file)) throw new Error('У CSV нет вкладок — сохрани как .xlsx (office_edit create), если нужны листы');
  const pkg = office.Pkg.load(ref.file);
  const a = String(action || '').toLowerCase();
  let msg = '';
  if (a === 'add') {
    const r = office.xlsxEdit(pkg, [{ op: 'add_sheet', name: title || newTitle, rows: [] }]);
    msg = r.join('; ');
  } else if (a === 'rename') {
    const r = office.renameSheet(pkg, title, newTitle);
    msg = `Лист «${r.from}» переименован в «${r.to}»${r.formulasUpdated ? `, обновлено ссылок в формулах: ${r.formulasUpdated}` : ''}`;
  } else if (a === 'delete') {
    if (!allowDelete) throw new Error('Удалять лист — только по прямой просьбе пользователя (allow_delete:true). Спроси подтверждение.');
    msg = `Лист «${office.deleteSheet(pkg, title)}» удалён (формулы других листов на него не ссылались)`;
  } else if (a === 'list' || !a) {
    return { text: `Вкладки «${ref.name}»: ${office.workbookSheets(pkg).map((s, i) => `${i + 1}. «${s.name}»`).join(', ')}` };
  } else throw new Error('action: list | add | rename | delete');
  const saved = office.saveDoc(pkg, 'xlsx', { target: ref.file, original: ref.file, backupDir: backupDirFor(ud) });
  if (saved.backup) lastWrite.set(saved.path, saved.backup);
  return { text: `✅ ${msg}. Файл: ${saved.path}${saved.fallback ? `\n${saved.fallback}` : ''}`, path: saved.path };
}

function localFormat(ref, opts, ud) {
  if (/\.(csv|tsv)$/i.test(ref.file)) throw new Error('В CSV нет оформления — сохрани как .xlsx (office_edit create)');
  const pkg = office.Pkg.load(ref.file);
  const r = office.formatRange(pkg, opts.sheet, opts.range, opts);
  const saved = office.saveDoc(pkg, 'xlsx', { target: ref.file, original: ref.file, backupDir: backupDirFor(ud) });
  if (saved.backup) lastWrite.set(saved.path, saved.backup);
  return { text: `✅ Оформление применено к «${r.sheet}»!${opts.range} (${r.cells} ячеек). Файл: ${saved.path}`, path: saved.path };
}

function localStructure(ref, opts, ud) {
  if (/\.(csv|tsv)$/i.test(ref.file)) throw new Error('У CSV нет структуры листа — сохрани как .xlsx (office_edit create)');
  const pkg = office.Pkg.load(ref.file);
  const msg = office.structureEdit(pkg, opts.sheet, opts);
  const saved = office.saveDoc(pkg, 'xlsx', { target: ref.file, original: ref.file, backupDir: backupDirFor(ud) });
  if (saved.backup) lastWrite.set(saved.path, saved.backup);
  return { text: `✅ ${msg}. Файл: ${saved.path}${saved.backup ? '\nОткат: sheet_undo.' : ''}`, path: saved.path };
}

function localUndo(ref) {
  const backup = lastWrite.get(ref.file);
  if (!backup || !fs.existsSync(backup)) throw new Error('Отменять нечего: в этом сеансе таблицу не меняли (копии до правки нет)');
  fs.copyFileSync(backup, ref.file);
  lastWrite.delete(ref.file);
  return { text: `↩︎ Последняя правка отменена: «${ref.name}» возвращена к версии до неё.`, path: ref.file };
}

// ── Google Таблицы через schai.ru ─────────────────────────────────────────────────────────────

async function remote(ctx, body) {
  const integrations = require('./integrations-api');
  const { accessToken } = await integrations.withAuth(ctx.userDataPath, ctx.helpers || {});
  let data;
  try {
    data = await integrations.apiFetch('/api/assistant/sheet-op', { method: 'POST', accessToken, body });
  } catch (err) {
    if (err?.status === 404 || /<!DOCTYPE|not found/i.test(String(err?.message || ''))) {
      throw new Error(
        'Инструменты Google Таблиц ещё не включены на сервере schai.ru. Пока: прочитать — google_sheets action:"read", записать диапазон — google_sheets action:"update".'
      );
    }
    throw err;
  }
  if (!data?.ok) throw new Error(data?.error || 'Сервер не выполнил операцию с таблицей');
  if (data.file) remember(ctx.userDataPath, { file: data.file.url || data.file.id, name: data.file.name || data.file.id, local: false, tab: data.file.tab });
  return { text: data.text || 'Готово', file: data.file || null };
}

// ── вход для tools.js ─────────────────────────────────────────────────────────────────────────

const OPS = {
  sheet_overview: 'overview',
  sheet_find: 'find',
  sheet_read: 'read',
  sheet_query: 'query',
  sheet_write: 'write',
  sheet_tabs: 'tabs',
  sheet_format: 'format',
  sheet_undo: 'undo',
  sheet_structure: 'structure',
};

function parseSpec(q) {
  if (q && typeof q === 'object') return q;
  if (typeof q === 'string' && q.trim()) {
    try {
      return JSON.parse(q);
    } catch {
      throw new Error('query — JSON: {"filters":[{"column":"Город","op":"=","value":"Москва"}],"group_by":["Месяц"],"aggregates":[{"fn":"sum","column":"Выручка"}],"sort":{"by":"sum(Выручка)","dir":"desc"},"limit":20}');
    }
  }
  return {};
}

async function run(name, args = {}, ctx = {}, { expand } = {}) {
  const op = OPS[name];
  if (!op) throw new Error(`Неизвестный инструмент таблиц ${name}`);
  const ud = ctx.userDataPath || '';
  let ref = resolveFile(ud, args.file || args.url || args.path, expand, { viewer: ctx.ideContext?.viewer?.path || '', workspace: ctx.workspace || '' });
  const sheet = args.sheet ? String(args.sheet) : undefined;
  if (!ref.local) {
    const body = { op, file: ref.file, sheet };
    if (op === 'find') Object.assign(body, { text: args.text, exact: !!args.exact, limit: args.limit });
    if (op === 'read') Object.assign(body, { range: args.range, formulas: !!args.formulas });
    if (op === 'query') body.query = parseSpec(args.query);
    if (op === 'write') Object.assign(body, { start_cell: args.start_cell, values: args.values, mode: args.mode, overwrite_formulas: !!args.overwrite_formulas });
    if (op === 'tabs') Object.assign(body, { action: args.action, title: args.title || sheet, new_title: args.new_title, allow_delete: !!args.allow_delete });
    // Google Таблицы: структура — операцией structure на schai.ru (Sheets API сам сдвигает ссылки и пересчитывает).
    if (op === 'structure') {
      for (const k of ['action', 'at', 'count', 'range', 'by', 'dir', 'header', 'cols', 'width', 'cell']) if (args[k] !== undefined) body[k] = args[k];
      try {
        return { source: 'google', ...(await remote(ctx, body)) };
      } catch (err) {
        if (/Неизвестная операция|structure/i.test(String(err?.message || '')) && !/action:/.test(String(err?.message || ''))) {
          throw new Error('Вставка/удаление строк, сортировка и прочая структура для Google Таблиц ещё не включены на сервере schai.ru (в работе). Сейчас — только для .xlsx на Mac; для Google можно прочитать, посчитать и записать через sheet_write.');
        }
        throw err;
      }
    }
    if (op === 'format') Object.assign(body, { range: args.range, bold: args.bold, italic: args.italic, background: args.background, text_color: args.text_color, number_format: args.number_format, freeze_header: args.freeze_header, auto_width: args.auto_width });
    return { source: 'google', ...(await remote(ctx, body)) };
  }
  // Старые форматы (.xls, .numbers, .ods): читаем через копию .xlsx, правим — в новом .xlsx рядом.
  let convNote = '';
  const conv = require('./office-convert');
  if (conv.SHEET_CONVERT.test(ref.file)) {
    const forWrite = WRITE_TOOLS.has(name) && name !== 'sheet_undo' && !(name === 'sheet_tabs' && /^(list|)$/i.test(String(args.action || '')));
    // Повторные правки того же исходника — в тот же новый .xlsx, а не в «(2)», «(3)»…
    const prev = converted.get(ref.file);
    const xlsx = forWrite && prev && fs.existsSync(prev) ? prev : await conv.toXlsx(ref.file, { forWrite });
    if (forWrite) converted.set(ref.file, xlsx);
    convNote = forWrite
      ? `Исходный «${ref.name}» — старый формат, его не перезаписывал: правки в новом файле ${xlsx}. Дальше работай с ним.\n`
      : `«${ref.name}» открыт через конвертацию в .xlsx (исходник не тронут).\n`;
    ref = { file: xlsx, name: forWrite ? path.basename(xlsx) : ref.name, local: true };
  }
  remember(ud, ref);
  let r;
  if (op === 'overview') r = localOverview(ref, sheet);
  else if (op === 'find') r = localFind(ref, { text: args.text, sheet, exact: !!args.exact, limit: args.limit });
  else if (op === 'read') r = localRead(ref, { sheet, range: args.range, formulas: !!args.formulas });
  else if (op === 'query') r = localQuery(ref, { sheet, spec: parseSpec(args.query) });
  else if (op === 'write') r = localWrite(ref, { sheet, startCell: args.start_cell, values: args.values, mode: args.mode, overwriteFormulas: !!args.overwrite_formulas }, ud);
  else if (op === 'tabs') r = localTabs(ref, { action: args.action, title: args.title || sheet, newTitle: args.new_title, allowDelete: !!args.allow_delete }, ud);
  else if (op === 'format') r = localFormat(ref, { sheet, range: args.range, bold: args.bold, italic: args.italic, background: args.background, textColor: args.text_color, numberFormat: args.number_format }, ud);
  else if (op === 'structure') r = localStructure(ref, { ...args, sheet }, ud);
  else r = localUndo(ref);
  if (convNote) r = { ...r, text: convNote + r.text };
  return { source: 'local', file: { path: r.path || ref.file, name: ref.name }, ...r };
}

/** Короткий профиль локальной таблицы — для блока «открытый файл» (ИИ сразу знает, что где лежит). */
function quickProfile(filePath) {
  const ref = { file: filePath, name: path.basename(filePath), local: true };
  try {
    return localOverview(ref).text;
  } catch {
    return '';
  }
}

const WRITE_TOOLS = new Set(['sheet_write', 'sheet_tabs', 'sheet_format', 'sheet_undo', 'sheet_structure']);

module.exports = { run, quickProfile, OPS, WRITE_TOOLS, toNumber, buildTable, profile, loadLocal };
