'use strict';

// Формулы Excel для агента (18.10.2026): сдвиг ссылок (протянутые «общие» формулы, вставка/удаление
// строк и столбцов, сортировка) и вычисление частых функций — чтобы после правки итоги в файле были
// верными, а не «пересчитаются, когда откроете в Excel». Неизвестную функцию честно не считаем —
// ячейка остаётся со старым значением и попадает в список «не пересчитал».

const COL_RE = '\\$?[A-Za-z]{1,3}';
const ROW_RE = '\\$?\\d{1,7}';
const SHEET_RE = "(?:'(?:[^']|'')+'|[\\p{L}_][\\p{L}\\p{N}_.]*)!";
// Ссылка: [Лист!]A1[:B2] | [Лист!]A:C | [Лист!]1:5. Не часть имени функции (LOG10() и не внутри слова.
const REF_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_.$])(${SHEET_RE})?(?:(${COL_RE}${ROW_RE})(?::(${COL_RE}${ROW_RE}))?|(${COL_RE}):(${COL_RE})|(${ROW_RE}):(${ROW_RE}))(?![\\p{L}\\p{N}_(!])`,
  'gu'
);

function colToNum(col) {
  let n = 0;
  for (const ch of String(col).replace(/\$/g, '').toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function numToCol(n) {
  let s = '';
  let x = Number(n);
  while (x > 0) {
    const m = (x - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function parseCellRef(ref) {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/.exec(ref);
  if (!m) return null;
  return { colAbs: !!m[1], col: colToNum(m[2]), rowAbs: !!m[3], row: Number(m[4]) };
}

function fmtCellRef(p) {
  if (p.col < 1 || p.row < 1) return '#REF!';
  return `${p.colAbs ? '$' : ''}${numToCol(p.col)}${p.rowAbs ? '$' : ''}${p.row}`;
}

function sheetNameOf(prefix) {
  if (!prefix) return null;
  const s = prefix.slice(0, -1);
  return s.startsWith("'") ? s.slice(1, -1).replace(/''/g, "'") : s;
}

/** Применить fn ко всем ссылкам формулы вне строковых литералов. fn(match) → строка-замена. */
function mapRefs(formula, fn) {
  const src = String(formula || '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const q = src.indexOf('"', i);
    const chunk = q < 0 ? src.slice(i) : src.slice(i, q);
    out += chunk.replace(REF_RE, (...args) => {
      const [m, sheetPfx, a1, a2, c1, c2, r1, r2] = args;
      return fn({ m, sheetPfx: sheetPfx || '', sheet: sheetNameOf(sheetPfx), a1, a2, c1, c2, r1, r2 });
    });
    if (q < 0) break;
    const end = src.indexOf('"', q + 1);
    // "" внутри строки — экранированная кавычка
    let e = end;
    while (e >= 0 && src[e + 1] === '"') e = src.indexOf('"', e + 2);
    out += e < 0 ? src.slice(q) : src.slice(q, e + 1);
    i = e < 0 ? src.length : e + 1;
  }
  return out;
}

/** Сдвинуть относительные ссылки на dRow/dCol (как Excel при протягивании/копировании). */
function translate(formula, dRow, dCol) {
  if (!dRow && !dCol) return formula;
  return mapRefs(formula, (r) => {
    const mv = (ref) => {
      const p = parseCellRef(ref);
      if (!p) return ref;
      return fmtCellRef({ ...p, row: p.rowAbs ? p.row : p.row + dRow, col: p.colAbs ? p.col : p.col + dCol });
    };
    if (r.a1) return `${r.sheetPfx}${mv(r.a1)}${r.a2 ? `:${mv(r.a2)}` : ''}`;
    if (r.c1) {
      const mc = (c) => (c.startsWith('$') ? c : numToCol(colToNum(c) + dCol));
      return `${r.sheetPfx}${mc(r.c1)}:${mc(r.c2)}`;
    }
    const mr = (x) => (x.startsWith('$') ? x : String(Number(x) + dRow));
    return `${r.sheetPfx}${mr(r.r1)}:${mr(r.r2)}`;
  });
}

/**
 * Вставка (count>0) или удаление (count<0) строк/столбцов на листе targetSheet начиная с at (1-based).
 * thisSheet — лист, где лежит формула (ссылки без «Лист!» относятся к нему).
 * Ссылки на удалённые ячейки → #REF!, диапазоны сжимаются.
 */
function shiftForStructure(formula, { thisSheet, targetSheet, axis, at, count }) {
  return mapRefs(formula, (r) => {
    const sheet = r.sheet || thisSheet;
    if (sheet !== targetSheet) return r.m;
    const del = count < 0;
    const n = Math.abs(count);
    const shiftIdx = (v) => (del ? (v >= at + n ? v - n : v >= at ? null : v) : v >= at ? v + n : v);
    const shiftRange = (a, b) => {
      if (!del) return [a >= at ? a + n : a, b >= at ? b + n : b];
      const end = at + n - 1;
      if (a >= at && b <= end) return null; // весь диапазон удалён
      const na = a > end ? a - n : a >= at ? at : a;
      const nb = b > end ? b - n : b >= at ? at - 1 : b;
      return nb < na ? null : [na, nb];
    };
    if (r.a1) {
      const p1 = parseCellRef(r.a1);
      const p2 = r.a2 ? parseCellRef(r.a2) : null;
      const key = axis === 'row' ? 'row' : 'col';
      if (!p2) {
        const v = shiftIdx(p1[key]);
        if (v === null) return `${r.sheetPfx}#REF!`;
        return `${r.sheetPfx}${fmtCellRef({ ...p1, [key]: v })}`;
      }
      const rng = shiftRange(p1[key], p2[key]);
      if (!rng) return `${r.sheetPfx}#REF!`;
      return `${r.sheetPfx}${fmtCellRef({ ...p1, [key]: rng[0] })}:${fmtCellRef({ ...p2, [key]: rng[1] })}`;
    }
    if (r.c1 && axis === 'col') {
      const rng = shiftRange(colToNum(r.c1), colToNum(r.c2));
      if (!rng) return `${r.sheetPfx}#REF!`;
      const d1 = r.c1.startsWith('$') ? '$' : '';
      const d2 = r.c2.startsWith('$') ? '$' : '';
      return `${r.sheetPfx}${d1}${numToCol(rng[0])}:${d2}${numToCol(rng[1])}`;
    }
    if (r.r1 && axis === 'row') {
      const rng = shiftRange(Number(r.r1.replace('$', '')), Number(r.r2.replace('$', '')));
      if (!rng) return `${r.sheetPfx}#REF!`;
      const d1 = r.r1.startsWith('$') ? '$' : '';
      const d2 = r.r2.startsWith('$') ? '$' : '';
      return `${r.sheetPfx}${d1}${rng[0]}:${d2}${rng[1]}`;
    }
    return r.m;
  });
}

/** Сдвиг адреса/диапазона без формулы (mergeCell ref, sqref, ref таблицы). null — удалён целиком. */
function shiftArea(area, opts) {
  const parts = String(area || '').split(/\s+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const res = shiftForStructure(p, { ...opts, thisSheet: opts.targetSheet });
    if (!res.includes('#REF!')) out.push(res);
  }
  return out.length ? out.join(' ') : null;
}

// ── вычисление ──────────────────────────────────────────────────────────────────────────────

class XlError {
  constructor(code) {
    this.code = code;
  }
  toString() {
    return this.code;
  }
}
const ERR = {
  div0: new XlError('#DIV/0!'),
  na: new XlError('#N/A'),
  value: new XlError('#VALUE!'),
  ref: new XlError('#REF!'),
  name: new XlError('#NAME?'),
  num: new XlError('#NUM!'),
};
class Unsupported extends Error {}

function tokenize(src) {
  const s = String(src).replace(/^=/, '');
  const toks = [];
  let i = 0;
  const re = new RegExp(`^(?:${SHEET_RE})?(?:${COL_RE}${ROW_RE}(?::${COL_RE}${ROW_RE})?|${COL_RE}:${COL_RE}|${ROW_RE}:${ROW_RE})`, 'u');
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let str = '';
      while (j < s.length) {
        if (s[j] === '"' && s[j + 1] === '"') {
          str += '"';
          j += 2;
        } else if (s[j] === '"') break;
        else str += s[j++];
      }
      toks.push({ t: 'str', v: str });
      i = j + 1;
      continue;
    }
    if (ch === '#') {
      const m = /^#(?:DIV\/0!|N\/A|VALUE!|REF!|NAME\?|NUM!|NULL!)/.exec(s.slice(i));
      if (!m) throw new Unsupported('ошибка в формуле');
      toks.push({ t: 'err', v: new XlError(m[0]) });
      i += m[0].length;
      continue;
    }
    const rest = s.slice(i);
    const prev = toks[toks.length - 1];
    const refM = re.exec(rest);
    if (refM && !/^[\p{L}\p{N}_(]/u.test(rest.slice(refM[0].length)) && !(prev && prev.t === 'ref')) {
      toks.push({ t: 'ref', v: refM[0] });
      i += refM[0].length;
      continue;
    }
    const num = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(rest);
    if (num) {
      toks.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const fn = /^[\p{L}_][\p{L}\p{N}_.]*(?=\()/u.exec(rest);
    if (fn) {
      toks.push({ t: 'fn', v: fn[0].toUpperCase().replace(/^_XLFN\./, '').replace(/^_XLWS\./, '') });
      i += fn[0].length;
      continue;
    }
    const bool = /^(TRUE|FALSE)(?![\p{L}\p{N}_])/iu.exec(rest);
    if (bool) {
      toks.push({ t: 'bool', v: bool[0].toUpperCase() === 'TRUE' });
      i += bool[0].length;
      continue;
    }
    const name = /^[\p{L}_][\p{L}\p{N}_.]*/u.exec(rest);
    if (name) {
      toks.push({ t: 'name', v: name[0] });
      i += name[0].length;
      continue;
    }
    const op = /^(<>|<=|>=|[-+*/^&=<>%(),;:{}])/.exec(rest);
    if (!op) throw new Unsupported(`символ «${ch}»`);
    toks.push({ t: 'op', v: op[0] === ';' ? ',' : op[0] });
    i += op[0].length;
  }
  return toks;
}

// Рекурсивный разбор с приоритетами Excel: сравнение < & < плюс/минус < умножить/делить < ^ < унарный < %.
function parse(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
  const take = () => toks[p++];
  const expect = (v) => {
    if (!isOp(v)) throw new Unsupported(`ожидалось «${v}»`);
    p += 1;
  };
  function cmp() {
    let l = concat();
    while (peek() && peek().t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) l = { k: 'bin', op: take().v, l, r: concat() };
    return l;
  }
  function concat() {
    let l = add();
    while (isOp('&')) {
      take();
      l = { k: 'bin', op: '&', l, r: add() };
    }
    return l;
  }
  function add() {
    let l = mul();
    while (isOp('+') || isOp('-')) l = { k: 'bin', op: take().v, l, r: mul() };
    return l;
  }
  function mul() {
    let l = pow();
    while (isOp('*') || isOp('/')) l = { k: 'bin', op: take().v, l, r: pow() };
    return l;
  }
  function pow() {
    let l = unary();
    while (isOp('^')) {
      take();
      l = { k: 'bin', op: '^', l, r: unary() };
    }
    return l;
  }
  function unary() {
    if (isOp('-')) {
      take();
      return { k: 'neg', e: unary() };
    }
    if (isOp('+')) {
      take();
      return unary();
    }
    let e = atom();
    while (isOp('%')) {
      take();
      e = { k: 'pct', e };
    }
    return e;
  }
  function atom() {
    const t = take();
    if (!t) throw new Unsupported('обрыв формулы');
    if (t.t === 'num') return { k: 'lit', v: t.v };
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'bool') return { k: 'lit', v: t.v };
    if (t.t === 'err') return { k: 'lit', v: t.v };
    if (t.t === 'ref') return { k: 'ref', v: t.v };
    if (t.t === 'name') return { k: 'name', v: t.v };
    if (t.t === 'fn') {
      expect('(');
      const args = [];
      if (!isOp(')')) {
        for (;;) {
          if (isOp(',') || isOp(')')) args.push({ k: 'lit', v: null });
          else args.push(cmp());
          if (isOp(',')) {
            take();
            continue;
          }
          break;
        }
      }
      expect(')');
      return { k: 'fn', name: t.v, args };
    }
    if (t.t === 'op' && t.v === '(') {
      const e = cmp();
      expect(')');
      return e;
    }
    if (t.t === 'op' && t.v === '{') throw new Unsupported('массивы-константы');
    throw new Unsupported(`неожиданное «${t.v}»`);
  }
  const ast = cmp();
  if (p < toks.length) throw new Unsupported('лишнее в конце формулы');
  return ast;
}

// Значения: number | string | boolean | null (пусто) | XlError | {range: [[...]]}
const isErr = (v) => v instanceof XlError;
const isRange = (v) => v && typeof v === 'object' && Array.isArray(v.range);

function num(v) {
  if (isErr(v)) throw v;
  if (isRange(v)) v = v.range[0]?.[0] ?? null;
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(String(v).replace(',', '.').replace(/\s/g, ''));
  if (Number.isFinite(n)) return n;
  throw ERR.value;
}
function str(v) {
  if (isErr(v)) throw v;
  if (isRange(v)) v = v.range[0]?.[0] ?? null;
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(Math.round(v * 1e10) / 1e10);
  return String(v);
}
function bool(v) {
  if (isErr(v)) throw v;
  if (isRange(v)) v = v.range[0]?.[0] ?? null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (v === null || v === '') return false;
  const s = String(v).toUpperCase();
  if (s === 'TRUE') return true;
  if (s === 'FALSE') return false;
  throw ERR.value;
}
function flat(args) {
  const out = [];
  for (const a of args) {
    if (isRange(a)) for (const row of a.range) for (const v of row) out.push({ v, fromRange: true });
    else out.push({ v: a, fromRange: false });
  }
  return out;
}
function numbers(args) {
  const out = [];
  for (const { v, fromRange } of flat(args)) {
    if (isErr(v)) throw v;
    if (typeof v === 'number') out.push(v);
    else if (!fromRange && v !== null && v !== '') out.push(num(v));
  }
  return out;
}
function criteria(c) {
  const s = isErr(c) ? c : c === null ? '' : c;
  if (typeof s === 'number') return (v) => typeof v === 'number' ? v === s : String(v ?? '') !== '' && Number(String(v).replace(',', '.')) === s;
  const m = /^(<>|>=|<=|=|>|<)?(.*)$/s.exec(String(s));
  const op = m[1] || '=';
  const rhs = m[2];
  const rn = rhs !== '' && Number.isFinite(Number(rhs.replace(',', '.'))) ? Number(rhs.replace(',', '.')) : null;
  const wild = /[*?]/.test(rhs) ? new RegExp(`^${rhs.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i') : null;
  return (v) => {
    if (isErr(v)) return false;
    const vn = typeof v === 'number' ? v : v !== null && v !== '' && Number.isFinite(Number(String(v).replace(',', '.'))) ? Number(String(v).replace(',', '.')) : null;
    if (rn !== null && vn !== null) {
      return { '=': vn === rn, '<>': vn !== rn, '>': vn > rn, '<': vn < rn, '>=': vn >= rn, '<=': vn <= rn }[op];
    }
    const a = str(v).toLowerCase();
    const b = rhs.toLowerCase();
    if (op === '=') return wild ? wild.test(str(v)) : rhs === '' ? v === null || v === '' : a === b;
    if (op === '<>') return wild ? !wild.test(str(v)) : rhs === '' ? !(v === null || v === '') : a !== b;
    if (rn !== null) return false;
    return { '>': a > b, '<': a < b, '>=': a >= b, '<=': a <= b }[op];
  };
}
function cells(v) {
  if (isRange(v)) return v.range.flat();
  return [v];
}
function dateSerial(y, m, d) {
  return Date.UTC(y, m - 1, d) / 86400000 + 25569;
}
function fromSerial(n) {
  const d = new Date(Math.round((n - 25569) * 86400000));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}
function roundTo(x, d, mode = 'half') {
  const f = 10 ** d;
  const v = x * f;
  const r = mode === 'up' ? Math.sign(v) * Math.ceil(Math.abs(v) - 1e-9) : mode === 'down' ? Math.trunc(v) : Math.sign(v) * Math.round(Math.abs(v) + 1e-9);
  return r / f;
}
function lookupIndex(range, key, exact) {
  const list = range;
  if (exact) return list.findIndex((v) => (typeof key === 'number' && typeof v === 'number' ? v === key : str(v).toLowerCase() === str(key).toLowerCase()));
  let best = -1;
  for (let i = 0; i < list.length; i += 1) {
    const v = list[i];
    if (v === null || v === '') continue;
    const le = typeof key === 'number' && typeof v === 'number' ? v <= key : str(v).toLowerCase() <= str(key).toLowerCase();
    if (le) best = i;
    else break;
  }
  return best;
}

const FN = {
  SUM: (a) => numbers(a).reduce((p, q) => p + q, 0),
  AVERAGE: (a) => {
    const xs = numbers(a);
    if (!xs.length) throw ERR.div0;
    return xs.reduce((p, q) => p + q, 0) / xs.length;
  },
  MIN: (a) => {
    const xs = numbers(a);
    return xs.length ? Math.min(...xs) : 0;
  },
  MAX: (a) => {
    const xs = numbers(a);
    return xs.length ? Math.max(...xs) : 0;
  },
  COUNT: (a) => flat(a).filter(({ v }) => typeof v === 'number').length,
  COUNTA: (a) => flat(a).filter(({ v }) => v !== null && v !== '').length,
  COUNTBLANK: (a) => flat(a).filter(({ v }) => v === null || v === '').length,
  PRODUCT: (a) => numbers(a).reduce((p, q) => p * q, 1),
  MEDIAN: (a) => {
    const xs = numbers(a).sort((p, q) => p - q);
    if (!xs.length) throw ERR.num;
    const m = Math.floor(xs.length / 2);
    return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
  },
  ROUND: ([x, d]) => roundTo(num(x), num(d)),
  ROUNDUP: ([x, d]) => roundTo(num(x), num(d), 'up'),
  ROUNDDOWN: ([x, d]) => roundTo(num(x), num(d), 'down'),
  INT: ([x]) => Math.floor(num(x)),
  TRUNC: ([x, d]) => roundTo(num(x), d === undefined ? 0 : num(d), 'down'),
  ABS: ([x]) => Math.abs(num(x)),
  SQRT: ([x]) => {
    const v = num(x);
    if (v < 0) throw ERR.num;
    return Math.sqrt(v);
  },
  POWER: ([x, y]) => num(x) ** num(y),
  MOD: ([x, y]) => {
    const d = num(y);
    if (!d) throw ERR.div0;
    const v = num(x);
    return v - d * Math.floor(v / d);
  },
  IF: ([c, a, b]) => (bool(c) ? (a === undefined ? true : a) : b === undefined ? false : b),
  IFERROR: ([v, alt]) => (isErr(v) ? alt : v),
  IFNA: ([v, alt]) => (isErr(v) && v.code === '#N/A' ? alt : v),
  AND: (a) => flat(a).every(({ v }) => v === null || bool(v)),
  OR: (a) => flat(a).some(({ v }) => v !== null && bool(v)),
  NOT: ([v]) => !bool(v),
  ISBLANK: ([v]) => v === null || v === undefined,
  ISNUMBER: ([v]) => typeof v === 'number',
  ISTEXT: ([v]) => typeof v === 'string',
  ISERROR: ([v]) => isErr(v),
  ISNA: ([v]) => isErr(v) && v.code === '#N/A',
  N: ([v]) => (typeof v === 'number' ? v : 0),
  SUMIF: ([r, c, s]) => {
    const rr = cells(r);
    const ss = s === undefined ? rr : cells(s);
    const ok = criteria(c);
    return rr.reduce((p, v, i) => (ok(v) && typeof ss[i] === 'number' ? p + ss[i] : p), 0);
  },
  COUNTIF: ([r, c]) => cells(r).filter(criteria(c)).length,
  AVERAGEIF: ([r, c, s]) => {
    const rr = cells(r);
    const ss = s === undefined ? rr : cells(s);
    const ok = criteria(c);
    const xs = rr.map((v, i) => (ok(v) && typeof ss[i] === 'number' ? ss[i] : null)).filter((x) => x !== null);
    if (!xs.length) throw ERR.div0;
    return xs.reduce((p, q) => p + q, 0) / xs.length;
  },
  SUMIFS: ([s, ...pairs]) => {
    const ss = cells(s);
    const conds = [];
    for (let i = 0; i < pairs.length; i += 2) conds.push([cells(pairs[i]), criteria(pairs[i + 1])]);
    return ss.reduce((p, v, i) => (conds.every(([rr, ok]) => ok(rr[i])) && typeof v === 'number' ? p + v : p), 0);
  },
  COUNTIFS: (pairs) => {
    const conds = [];
    for (let i = 0; i < pairs.length; i += 2) conds.push([cells(pairs[i]), criteria(pairs[i + 1])]);
    const n = conds[0]?.[0].length || 0;
    let c = 0;
    for (let i = 0; i < n; i += 1) if (conds.every(([rr, ok]) => ok(rr[i]))) c += 1;
    return c;
  },
  AVERAGEIFS: ([s, ...pairs]) => {
    const ss = cells(s);
    const conds = [];
    for (let i = 0; i < pairs.length; i += 2) conds.push([cells(pairs[i]), criteria(pairs[i + 1])]);
    const xs = ss.filter((v, i) => conds.every(([rr, ok]) => ok(rr[i])) && typeof v === 'number');
    if (!xs.length) throw ERR.div0;
    return xs.reduce((p, q) => p + q, 0) / xs.length;
  },
  MAXIFS: ([s, ...pairs]) => {
    const ss = cells(s);
    const conds = [];
    for (let i = 0; i < pairs.length; i += 2) conds.push([cells(pairs[i]), criteria(pairs[i + 1])]);
    const xs = ss.filter((v, i) => conds.every(([rr, ok]) => ok(rr[i])) && typeof v === 'number');
    return xs.length ? Math.max(...xs) : 0;
  },
  MINIFS: ([s, ...pairs]) => {
    const ss = cells(s);
    const conds = [];
    for (let i = 0; i < pairs.length; i += 2) conds.push([cells(pairs[i]), criteria(pairs[i + 1])]);
    const xs = ss.filter((v, i) => conds.every(([rr, ok]) => ok(rr[i])) && typeof v === 'number');
    return xs.length ? Math.min(...xs) : 0;
  },
  SUMPRODUCT: (a) => {
    const arrs = a.map(cells);
    const n = arrs[0]?.length || 0;
    let s = 0;
    for (let i = 0; i < n; i += 1) s += arrs.reduce((p, arr) => p * (typeof arr[i] === 'number' ? arr[i] : 0), 1);
    return s;
  },
  VLOOKUP: ([key, table, idx, approx]) => {
    if (!isRange(table)) throw ERR.value;
    const exact = approx === undefined ? false : !bool(approx);
    const i = lookupIndex(table.range.map((r) => r[0]), key, exact || approx === undefined ? exact : false);
    const k = num(idx);
    if (i < 0) throw ERR.na;
    if (k < 1 || k > table.range[0].length) throw ERR.ref;
    return table.range[i][k - 1] ?? null;
  },
  HLOOKUP: ([key, table, idx, approx]) => {
    if (!isRange(table)) throw ERR.value;
    const exact = approx === undefined ? false : !bool(approx);
    const i = lookupIndex(table.range[0], key, exact);
    const k = num(idx);
    if (i < 0) throw ERR.na;
    return table.range[k - 1]?.[i] ?? null;
  },
  INDEX: ([range, r, c]) => {
    if (!isRange(range)) return range;
    const ri = r === undefined || r === null ? 1 : num(r);
    const ci = c === undefined || c === null ? 1 : num(c);
    const rows = range.range;
    const one = rows.length === 1 ? rows[0] : null;
    if (one && (c === undefined || c === null)) return one[ri - 1] ?? ERR.ref;
    const v = rows[ri - 1]?.[ci - 1];
    if (v === undefined) throw ERR.ref;
    return v;
  },
  MATCH: ([key, range, type]) => {
    const list = cells(range);
    const t = type === undefined ? 1 : num(type);
    const i = t === 0 ? lookupIndex(list, key, true) : lookupIndex(list, key, false);
    if (i < 0) throw ERR.na;
    return i + 1;
  },
  XLOOKUP: ([key, look, ret, notFound]) => {
    const i = lookupIndex(cells(look), key, true);
    if (i < 0) {
      if (notFound !== undefined) return notFound;
      throw ERR.na;
    }
    return cells(ret)[i] ?? null;
  },
  CONCATENATE: (a) => flat(a).map(({ v }) => str(v)).join(''),
  CONCAT: (a) => flat(a).map(({ v }) => str(v)).join(''),
  TEXTJOIN: ([sep, ignore, ...rest]) => flat(rest).map(({ v }) => str(v)).filter((s) => !bool(ignore) || s !== '').join(str(sep)),
  LEFT: ([s, n]) => str(s).slice(0, n === undefined ? 1 : num(n)),
  RIGHT: ([s, n]) => {
    const t = str(s);
    const k = n === undefined ? 1 : num(n);
    return k ? t.slice(-k) : '';
  },
  MID: ([s, a, n]) => str(s).substr(num(a) - 1, num(n)),
  LEN: ([s]) => str(s).length,
  UPPER: ([s]) => str(s).toUpperCase(),
  LOWER: ([s]) => str(s).toLowerCase(),
  PROPER: ([s]) => str(s).toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase()),
  TRIM: ([s]) => str(s).trim().replace(/\s+/g, ' '),
  SUBSTITUTE: ([s, a, b]) => str(s).split(str(a)).join(str(b)),
  FIND: ([a, s, n]) => {
    const i = str(s).indexOf(str(a), n === undefined ? 0 : num(n) - 1);
    if (i < 0) throw ERR.value;
    return i + 1;
  },
  SEARCH: ([a, s, n]) => {
    const i = str(s).toLowerCase().indexOf(str(a).toLowerCase(), n === undefined ? 0 : num(n) - 1);
    if (i < 0) throw ERR.value;
    return i + 1;
  },
  VALUE: ([s]) => num(s),
  TODAY: () => Math.floor(Date.now() / 86400000) + 25569,
  NOW: () => Date.now() / 86400000 + 25569,
  DATE: ([y, m, d]) => dateSerial(num(y), num(m), num(d)),
  YEAR: ([v]) => fromSerial(num(v)).y,
  MONTH: ([v]) => fromSerial(num(v)).m,
  DAY: ([v]) => fromSerial(num(v)).d,
  EOMONTH: ([v, k]) => {
    const p = fromSerial(num(v));
    return dateSerial(p.y, p.m + num(k) + 1, 1) - 1;
  },
  EDATE: ([v, k]) => {
    const p = fromSerial(num(v));
    return dateSerial(p.y, p.m + num(k), p.d);
  },
  WEEKDAY: ([v, t]) => {
    const d = new Date(Math.round((num(v) - 25569) * 86400000)).getUTCDay();
    const type = t === undefined ? 1 : num(t);
    return type === 2 ? ((d + 6) % 7) + 1 : type === 3 ? (d + 6) % 7 : d + 1;
  },
};

/**
 * Вычислить формулу. ctx.cell(sheet, row, col) → значение (вычисляет зависимые формулы),
 * ctx.sheet — лист формулы, ctx.maxRow/maxCol(sheet) — для A:A и 1:1.
 */
function evaluate(formula, ctx) {
  const ast = parse(formula);
  const rangeVal = (sheet, r1, c1, r2, c2) => {
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > 2_000_000) throw new Unsupported('слишком большой диапазон');
    const rows = [];
    for (let r = r1; r <= r2; r += 1) {
      const row = [];
      for (let c = c1; c <= c2; c += 1) row.push(ctx.cell(sheet, r, c));
      rows.push(row);
    }
    return { range: rows };
  };
  const refVal = (ref) => {
    const m = /^(.*!)?(.*)$/.exec(ref);
    const sheet = sheetNameOf(m[1]) || ctx.sheet;
    if (!ctx.hasSheet(sheet)) return ERR.ref;
    const body = m[2].replace(/\$/g, '');
    let mm = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i.exec(body);
    if (mm) {
      const r1 = Number(mm[2]);
      const c1 = colToNum(mm[1]);
      if (!mm[3]) return ctx.cell(sheet, r1, c1);
      const r2 = Number(mm[4]);
      const c2 = colToNum(mm[3]);
      return rangeVal(sheet, Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2));
    }
    mm = /^([A-Z]+):([A-Z]+)$/i.exec(body);
    if (mm) return rangeVal(sheet, 1, colToNum(mm[1]), ctx.maxRow(sheet), colToNum(mm[2]));
    mm = /^(\d+):(\d+)$/.exec(body);
    if (mm) return rangeVal(sheet, Number(mm[1]), 1, Number(mm[2]), ctx.maxCol(sheet));
    return ERR.ref;
  };
  const ev = (n) => {
    switch (n.k) {
      case 'lit':
        return n.v;
      case 'ref':
        return refVal(n.v);
      case 'name': {
        const def = ctx.name?.(n.v);
        if (def == null) throw new Unsupported(`имя «${n.v}»`);
        return refVal(def);
      }
      case 'neg':
        return -num(ev(n.e));
      case 'pct':
        return num(ev(n.e)) / 100;
      case 'bin': {
        const a = ev(n.l);
        const b = ev(n.r);
        if (n.op === '&') return str(a) + str(b);
        if (['+', '-', '*', '/', '^'].includes(n.op)) {
          const x = num(a);
          const y = num(b);
          if (n.op === '+') return x + y;
          if (n.op === '-') return x - y;
          if (n.op === '*') return x * y;
          if (n.op === '/') {
            if (!y) throw ERR.div0;
            return x / y;
          }
          return x ** y;
        }
        if (isErr(a)) throw a;
        if (isErr(b)) throw b;
        const va = isRange(a) ? a.range[0][0] : a;
        const vb = isRange(b) ? b.range[0][0] : b;
        let c;
        if (typeof va === 'number' && typeof vb === 'number') c = va - vb;
        else if (typeof va === 'number' && (vb === null || vb === '')) c = va;
        else if ((va === null || va === '') && typeof vb === 'number') c = -vb;
        else {
          const x = str(va).toLowerCase();
          const y = str(vb).toLowerCase();
          c = x < y ? -1 : x > y ? 1 : 0;
          if (typeof va === 'number' && typeof vb === 'string') c = -1;
          if (typeof va === 'string' && typeof vb === 'number') c = 1;
        }
        return { '=': c === 0, '<>': c !== 0, '<': c < 0, '>': c > 0, '<=': c <= 0, '>=': c >= 0 }[n.op];
      }
      case 'fn': {
        const f = FN[n.name];
        if (!f) throw new Unsupported(`функция ${n.name}`);
        // IF/IFERROR не считают ненужную ветку
        if (n.name === 'IF') {
          const c = ev(n.args[0]);
          return bool(c) ? (n.args[1] ? ev(n.args[1]) : true) : n.args[2] ? ev(n.args[2]) : false;
        }
        if (n.name === 'IFERROR' || n.name === 'IFNA') {
          let v;
          try {
            v = ev(n.args[0]);
          } catch (e) {
            if (!(e instanceof XlError)) throw e;
            v = e;
          }
          if (isRange(v)) v = v.range[0][0];
          return f([v, null]) === null ? ev(n.args[1]) : v;
        }
        const args = n.args.map((a) => {
          try {
            return ev(a);
          } catch (e) {
            if (e instanceof XlError) return e;
            throw e;
          }
        });
        if (!['ISERROR', 'ISNA', 'IFERROR', 'IFNA', 'COUNT', 'COUNTA', 'COUNTBLANK'].includes(n.name)) {
          for (const a of args) if (isErr(a)) throw a;
        }
        const r = f(args);
        if (typeof r === 'number' && !Number.isFinite(r)) throw ERR.num;
        return r;
      }
      default:
        throw new Unsupported('узел');
    }
  };
  try {
    let v = ev(ast);
    if (isRange(v)) v = v.range.length === 1 && v.range[0].length === 1 ? v.range[0][0] : ERR.value;
    return v === undefined ? null : v;
  } catch (e) {
    if (e instanceof XlError) return e;
    throw e;
  }
}

module.exports = { translate, shiftForStructure, shiftArea, evaluate, parse, XlError, Unsupported, colToNum, numToCol, parseCellRef, mapRefs };
