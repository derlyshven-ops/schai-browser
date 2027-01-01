'use strict';

// Word для ИИ во вкладке Schai (18.10.2026) — тот же подход, что у таблиц: обзор → поиск/чтение → правка с
// проверкой → экспорт → откат. Правим XML внутри .docx точечно: стили, нумерация, картинки, колонтитулы и
// всё, чего мы не касаемся, остаются как были. Старые форматы (.doc/.rtf/.odt/.pages) — через новый .docx рядом.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const office = require('./office-docs');

const { esc, unesc, attrs } = office;
const DOCX_EXT = /\.(docx|docm)$/i;
const ANY_DOC = /\.(docx|docm|doc|rtf|rtfd|odt|wordml|pages)$/i;
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const current = new Map(); // userDataPath → путь текущего документа
const lastWrite = new Map(); // путь → резервная копия до последней правки
const converted = new Map(); // старый формат → новый .docx рядом

// ── разбор структуры ─────────────────────────────────────────────────────────────────────────

/** Сбалансированные элементы <tag>…</tag> верхнего уровня внутри xml (вложенные таблицы не путают). */
function balanced(xml, tag, from = 0, to = xml.length) {
  const out = [];
  const open = new RegExp(`<${tag}(?:\\s[^>]*)?>|</${tag}>`, 'g');
  open.lastIndex = from;
  let depth = 0;
  let start = -1;
  let m;
  while ((m = open.exec(xml)) && m.index < to) {
    if (m[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        out.push({ start, end: m.index + m[0].length, xml: xml.slice(start, m.index + m[0].length) });
        start = -1;
      }
    } else if (!m[0].endsWith('/>')) {
      if (depth === 0) start = m.index;
      depth += 1;
    }
  }
  return out;
}

function tablesOf(xml) {
  const body = /<w:body>/.exec(xml);
  return balanced(xml, 'w:tbl', body ? body.index : 0).map((t, i) => {
    const rows = balanced(xml, 'w:tr', t.start + 7, t.end).map((r) => ({ ...r, cells: balanced(xml, 'w:tc', r.start + 5, r.end) }));
    return { ...t, n: i + 1, rows };
  });
}

function cellText(cellXml) {
  return office.docxParagraphs(cellXml).map((p) => p.text).join('\n');
}

function styleMap(pkg) {
  const xml = pkg.get('word/styles.xml') || '';
  const map = {};
  for (const m of xml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const a = attrs(`<x ${m[1]}>`);
    const name = (/<w:name w:val="([^"]+)"/.exec(m[2]) || [])[1] || a['w:styleId'];
    const lvl = (/<w:outlineLvl w:val="(\d)"/.exec(m[2]) || [])[1];
    map[a['w:styleId']] = { id: a['w:styleId'], name, type: a['w:type'], level: lvl != null ? Number(lvl) + 1 : null };
  }
  return map;
}

function headingLevel(p, styles) {
  const lvl = (/<w:outlineLvl w:val="(\d)"/.exec(p.xml) || [])[1];
  if (lvl != null) return Number(lvl) + 1;
  const st = styles[p.style];
  if (st?.level) return st.level;
  const m = /^(?:heading|заголовок)\s*(\d)$/i.exec(String(st?.name || p.style || ''));
  return m ? Number(m[1]) : null;
}

/** Где лежит абзац: в таблице T#, строке R#, ячейке C# — для адресов в поиске и чтении. */
function locator(xml) {
  const tabs = tablesOf(xml);
  return (pos) => {
    for (const t of tabs) {
      if (pos < t.start || pos > t.end) continue;
      for (let r = 0; r < t.rows.length; r += 1) {
        const row = t.rows[r];
        if (pos < row.start || pos > row.end) continue;
        for (let c = 0; c < row.cells.length; c += 1) if (pos >= row.cells[c].start && pos <= row.cells[c].end) return `T${t.n} R${r + 1} C${c + 1}`;
      }
    }
    return '';
  };
}

function runsMarkdown(pXml) {
  let out = '';
  for (const m of pXml.matchAll(/<w:r(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:r>/g)) {
    const rPr = (/<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(m[1]) || [])[1] || '';
    const bold = /<w:b(?:\s+w:val="(?:1|true|on)")?\s*\/>/.test(rPr);
    const italic = /<w:i(?:\s+w:val="(?:1|true|on)")?\s*\/>/.test(rPr);
    let t = office.paragraphText(`<w:p>${m[1]}</w:p>`);
    if (/<w:drawing>|<w:pict>/.test(m[1])) t += '[картинка]';
    if (!t) continue;
    if (bold && t.trim()) t = `**${t}**`;
    if (italic && t.trim()) t = `*${t}*`;
    out += t;
  }
  return out.replace(/\*\*\*\*/g, '');
}

// ── загрузка, сохранение, старые форматы ─────────────────────────────────────────────────────

function resolveDocPath(ud, file, expand, hints = {}) {
  let raw = String(file || '').trim();
  if (!raw) {
    const v = hints.viewer && ANY_DOC.test(hints.viewer) ? hints.viewer : '';
    raw = v || current.get(ud || '') || '';
    if (!raw) throw new Error('Не указан документ: путь к .docx (или .doc/.rtf/.odt/.pages)');
  }
  let p = expand ? expand(raw) : path.resolve(raw);
  if (!fs.existsSync(p) && !path.isAbsolute(raw) && !raw.startsWith('~')) {
    const home = os.homedir();
    const hit = [hints.viewer, ...[hints.workspace, path.join(home, 'Desktop'), path.join(home, 'Downloads'), path.join(home, 'Documents')].filter(Boolean).map((d) => path.join(d, raw))].find(
      (c) => c && fs.existsSync(c) && path.basename(c).toLowerCase() === path.basename(raw).toLowerCase()
    );
    if (hit) p = expand ? expand(hit) : hit;
  }
  if (!fs.existsSync(p)) throw new Error(`Документ не найден: ${p}`);
  if (!ANY_DOC.test(p)) throw new Error('Поддерживаются .docx, а также .doc, .rtf, .odt, .pages (через конвертацию в .docx)');
  return p;
}

async function resolveDoc(ud, file, expand, hints = {}, forWrite = false) {
  let p = resolveDocPath(ud, file, expand, hints);
  let note = '';
  if (!DOCX_EXT.test(p)) {
    const conv = require('./office-convert');
    const prev = converted.get(p);
    const out = forWrite && prev && fs.existsSync(prev) ? prev : await conv.toDocx(p, { forWrite });
    if (forWrite) {
      converted.set(p, out);
      note = `Исходный «${path.basename(p)}» — другой формат, его не перезаписывал: правки в новом файле ${out}. Дальше работай с ним.\n`;
    } else note = `«${path.basename(p)}» открыт через конвертацию в .docx (исходник не тронут).\n`;
    p = out;
  }
  current.set(ud || '', p);
  return { file: p, name: path.basename(p), note };
}

function backupDirFor(ud) {
  return ud ? path.join(ud, 'doc-backups') : path.join(os.tmpdir(), 'schai-doc-backups');
}

/** Каждая изменённая XML-часть должна быть корректной — иначе Word скажет «файл повреждён»; такой не сохраняем. */
function assertWellFormed(pkg, names) {
  if (!fs.existsSync('/usr/bin/xmllint')) return;
  for (const n of names) {
    const x = pkg.get(n);
    if (x == null) continue;
    try {
      execFileSync('/usr/bin/xmllint', ['--noout', '-'], { input: x, stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (err) {
      throw new Error(`Правка дала некорректный XML в ${n} — документ не сохранён (${String(err.stderr || err.message).split('\n')[0].slice(0, 160)})`);
    }
  }
}

// ── обзор, поиск, чтение ─────────────────────────────────────────────────────────────────────

function overview(pkg, ref) {
  const xml = pkg.get('word/document.xml');
  if (!xml) throw new Error('Это не документ Word');
  const styles = styleMap(pkg);
  const paras = office.docxParagraphs(xml);
  const tabs = tablesOf(xml);
  const text = paras.map((p) => p.text).join(' ');
  const words = (text.match(/[\p{L}\p{N}]+/gu) || []).length;
  const images = (xml.match(/<w:drawing>|<w:pict>/g) || []).length;
  const comments = ((pkg.get('word/comments.xml') || '').match(/<w:comment\b/g) || []).length;
  const changes = (xml.match(/<w:ins\b|<w:del\b/g) || []).length;
  const sect = (/<w:sectPr\b[\s\S]*?<\/w:sectPr>\s*<\/w:body>/.exec(xml) || [''])[0];
  const pg = attrs((/<w:pgSz\b[^>]*\/>/.exec(sect) || [''])[0]);
  const mar = attrs((/<w:pgMar\b[^>]*\/>/.exec(sect) || [''])[0]);
  const cm = (tw) => (tw ? `${(Number(tw) / 567).toFixed(1).replace('.0', '')}` : '?');
  const w = Number(pg['w:w'] || 0);
  const h = Number(pg['w:h'] || 0);
  const size = Math.abs(Math.min(w, h) - 11906) < 60 ? 'A4' : Math.abs(Math.min(w, h) - 12240) < 60 ? 'Letter' : `${cm(w)}×${cm(h)} см`;
  const hf = pkg.entries
    .filter((e) => /^word\/(header|footer)\d*\.xml$/.test(e.name))
    .map((e) => {
      const t = office.paragraphText(e.data.toString('utf8')).trim();
      const pageNo = /PAGE/.test(e.data.toString('utf8'));
      return `${e.name.includes('header') ? 'верхний' : 'нижний'}: ${t ? `«${t.slice(0, 60)}»` : '(пусто)'}${pageNo ? ' + номер страницы' : ''}`;
    });
  const loc = locator(xml);
  const outline = [];
  paras.forEach((p, i) => {
    const lvl = headingLevel(p, styles);
    if (lvl && p.text.trim() && !loc(p.start)) outline.push(`${'  '.repeat(Math.max(0, lvl - 1))}¶${i + 1} [H${lvl}] ${p.text.trim().slice(0, 100)}`);
  });
  const paraIndexAt = (pos) => {
    let idx = 0;
    for (let i = 0; i < paras.length; i += 1) if (paras[i].start < pos) idx = i + 1;
    return idx;
  };
  const tableLines = tabs.map((t) => {
    const head = (t.rows[0]?.cells || []).map((c) => cellText(c.xml).trim().slice(0, 25)).join(' | ');
    return `T${t.n} (после ¶${paraIndexAt(t.start)}): ${t.rows.length}×${Math.max(0, ...t.rows.map((r) => r.cells.length))}, первая строка: ${head || '(пусто)'}`;
  });
  const used = {};
  for (const p of paras) if (p.text.trim()) used[styles[p.style]?.name || p.style || 'Normal'] = (used[styles[p.style]?.name || p.style || 'Normal'] || 0) + 1;
  const lists = (xml.match(/<w:numPr>/g) || []).length;
  return [
    `Документ «${ref.name}» (${ref.file}): абзацев ${paras.length}, слов ~${words}, таблиц ${tabs.length}, картинок ${images}, пунктов списков ${lists}, комментариев ${comments}, исправлений в режиме рецензирования ${changes}.`,
    `Страница: ${size}, ${w > h ? 'альбомная' : 'книжная'}, поля (см) верх ${cm(mar['w:top'])} / право ${cm(mar['w:right'])} / низ ${cm(mar['w:bottom'])} / лево ${cm(mar['w:left'])}.`,
    `Колонтитулы: ${hf.length ? hf.join('; ') : 'нет'}.`,
    outline.length ? `Структура (заголовки):\n${outline.slice(0, 120).join('\n')}` : 'Заголовков (стилей Heading) нет.',
    tableLines.length ? `Таблицы:\n${tableLines.join('\n')}` : '',
    `Стили абзацев: ${Object.entries(used).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} ×${v}`).join(', ')}.`,
    'Номера ¶ и адреса T#/R#/C# — для doc_edit. Текст по номерам — doc_read, поиск — doc_find.',
  ]
    .filter(Boolean)
    .join('\n');
}

function find(pkg, { text: needle, regex, caseSensitive, limit }) {
  const xml = pkg.get('word/document.xml');
  const q = String(needle || '');
  if (!q) throw new Error('doc_find: что искать (text)');
  let re;
  try {
    re = regex ? new RegExp(q, caseSensitive ? 'gu' : 'giu') : new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? 'gu' : 'giu');
  } catch (err) {
    throw new Error(`doc_find: неверное регулярное выражение (${err.message})`);
  }
  const paras = office.docxParagraphs(xml);
  const loc = locator(xml);
  const max = Math.min(Number(limit) || 50, 300);
  const hits = [];
  paras.forEach((p, i) => {
    if (hits.length >= max) return;
    for (const m of p.text.matchAll(re)) {
      if (hits.length >= max) break;
      const a = Math.max(0, m.index - 60);
      const ctx = `${a ? '…' : ''}${p.text.slice(a, m.index)}[[${m[0]}]]${p.text.slice(m.index + m[0].length, m.index + m[0].length + 60)}${m.index + m[0].length + 60 < p.text.length ? '…' : ''}`;
      const where = loc(p.start);
      hits.push(`¶${i + 1}${where ? ` (${where})` : ''}${p.style ? ` [${p.style}]` : ''}: ${ctx.replace(/\n/g, '⏎')}`);
    }
  });
  for (const e of pkg.entries.filter((x) => /^word\/(header|footer)\d*\.xml$/.test(x.name))) {
    const t = office.paragraphText(e.data.toString('utf8'));
    if (re.test(t)) hits.push(`${e.name.includes('header') ? 'верхний' : 'нижний'} колонтитул: ${t.slice(0, 120)}`);
    re.lastIndex = 0;
  }
  return hits.length ? `Найдено «${q}»: ${hits.length}${hits.length >= max ? '+' : ''}\n${hits.join('\n')}` : `«${q}» в документе не найдено.`;
}

function read(pkg, { from, to, table }) {
  const xml = pkg.get('word/document.xml');
  if (table !== undefined) {
    if (!Number.isInteger(table) || table < 1) throw new Error('Номер таблицы должен быть целым и положительным, например T1.');
    const tables = tablesOf(xml);
    const t = tables[table - 1];
    if (!t) throw new Error(`Таблицы T${table} нет (всего ${tables.length})`);
    const lines = t.rows.map((r, ri) => `R${ri + 1}: ${r.cells.map((c, ci) => `C${ci + 1}=${cellText(c.xml).replace(/\n/g, '⏎').slice(0, 150)}`).join(' | ')}`);
    return `Таблица T${t.n}: ${t.rows.length} строк\n${lines.join('\n')}`;
  }
  const paras = office.docxParagraphs(xml);
  const loc = locator(xml);
  const a = Number(from ?? 1);
  const last = Number(to ?? a + 79);
  if (!Number.isInteger(a) || !Number.isInteger(last) || a < 1 || last < a) {
    throw new Error('Укажите диапазон целых номеров абзацев, например from: 2, to: 5.');
  }
  if (!paras.length && from == null && to == null) return 'В документе нет абзацев.';
  office.pickParagraph(paras, a);
  const b = Math.min(paras.length, last);
  const lines = [];
  for (let i = a; i <= b; i += 1) {
    const p = paras[i - 1];
    const where = loc(p.start);
    const list = /<w:numPr>/.test(p.xml) ? 'список, ' : '';
    const tags = [p.style, where, list ? 'список' : '', p.pageBreak ? 'с новой страницы' : ''].filter(Boolean).join(', ');
    lines.push(`¶${i}${tags ? ` [${tags}]` : ''}: ${runsMarkdown(p.xml).replace(/\n/g, '⏎') || '(пусто)'}`);
  }
  let out = lines.join('\n');
  if (out.length > 30000) out = `${out.slice(0, 30000)}\n… (обрезано — читай меньше абзацев)`;
  return `¶${a}–${b} из ${paras.length} (**жирный**, *курсив* — как в документе):\n${out}`;
}

// ── правка: свойства абзаца и текста ──────────────────────────────────────────────────────────

const RPR_ORDER = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];
const PPR_ORDER = ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'];

function childMap(inner) {
  const map = new Map();
  for (const m of String(inner || '').matchAll(/<w:(\w+)\b[^>]*\/>|<w:(\w+)\b[^>]*>[\s\S]*?<\/w:\2>/g)) map.set(m[1] || m[2], m[0]);
  return map;
}

function buildProps(tag, map, order) {
  const items = [...map.entries()].sort((a, b) => {
    const ia = order.indexOf(a[0]);
    const ib = order.indexOf(b[0]);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  });
  return items.length ? `<w:${tag}>${items.map((x) => x[1]).join('')}</w:${tag}>` : '';
}

const HL = { yellow: 'yellow', green: 'green', cyan: 'cyan', magenta: 'magenta', blue: 'blue', red: 'red', gray: 'lightGray', grey: 'lightGray', желтый: 'yellow', жёлтый: 'yellow', зеленый: 'green', зелёный: 'green', голубой: 'cyan', розовый: 'magenta', синий: 'blue', красный: 'red', серый: 'lightGray' };

function runFormat(rXml, f) {
  const has = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(rXml);
  const map = childMap(has ? has[1] : '');
  const flag = (k, v) => {
    if (v === undefined) return;
    if (v) map.set(k, `<w:${k}/>`);
    else map.delete(k);
  };
  flag('b', f.bold);
  flag('bCs', f.bold);
  flag('i', f.italic);
  flag('iCs', f.italic);
  flag('strike', f.strike);
  if (f.underline !== undefined) {
    if (f.underline) map.set('u', '<w:u w:val="single"/>');
    else map.delete('u');
  }
  if (f.color) map.set('color', `<w:color w:val="${esc(String(f.color).replace('#', '').toUpperCase())}"/>`);
  if (f.highlight !== undefined) {
    const v = HL[String(f.highlight).toLowerCase()] || (f.highlight ? 'yellow' : '');
    if (v) map.set('highlight', `<w:highlight w:val="${v}"/>`);
    else map.delete('highlight');
  }
  if (f.size) {
    const half = Math.round(Number(f.size) * 2);
    map.set('sz', `<w:sz w:val="${half}"/>`);
    map.set('szCs', `<w:szCs w:val="${half}"/>`);
  }
  if (f.font) map.set('rFonts', `<w:rFonts w:ascii="${esc(f.font)}" w:hAnsi="${esc(f.font)}" w:cs="${esc(f.font)}" w:eastAsia="${esc(f.font)}"/>`);
  const rPr = buildProps('rPr', map, RPR_ORDER);
  if (has) return rXml.replace(has[0], rPr);
  return rXml.replace(/^(<w:r\b[^>]*>)/, `$1${rPr}`);
}

function paraProps(pXml, f) {
  const open = (/^<w:p\b[^>]*?(?=\/?>)/.exec(pXml) || ['<w:p'])[0];
  let body = pXml.endsWith('/>') && !/<\/w:p>$/.test(pXml) ? '' : pXml.slice(pXml.indexOf('>') + 1, pXml.lastIndexOf('</w:p>'));
  const has = /^\s*<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(body);
  const map = childMap(has ? has[1] : '');
  if (f.styleId !== undefined) {
    if (f.styleId) map.set('pStyle', `<w:pStyle w:val="${esc(f.styleId)}"/>`);
    else map.delete('pStyle');
  }
  if (f.align) map.set('jc', `<w:jc w:val="${{ left: 'left', center: 'center', right: 'right', justify: 'both', both: 'both' }[f.align] || 'left'}"/>`);
  if (f.numPr !== undefined) {
    if (f.numPr) map.set('numPr', f.numPr);
    else map.delete('numPr');
  }
  if (f.pageBreakBefore !== undefined) {
    if (f.pageBreakBefore) map.set('pageBreakBefore', '<w:pageBreakBefore/>');
    else map.delete('pageBreakBefore');
  }
  if (f.spacingAfter != null || f.spacingBefore != null || f.lineSpacing != null) {
    const sp = attrs(map.get('spacing') || '');
    if (f.spacingBefore != null) sp['w:before'] = String(Math.round(Number(f.spacingBefore) * 20));
    if (f.spacingAfter != null) sp['w:after'] = String(Math.round(Number(f.spacingAfter) * 20));
    if (f.lineSpacing != null) {
      sp['w:line'] = String(Math.round(Number(f.lineSpacing) * 240));
      sp['w:lineRule'] = 'auto';
    }
    map.set('spacing', `<w:spacing ${Object.entries(sp).map(([k, v]) => `${k}="${esc(v)}"`).join(' ')}/>`);
  }
  if (f.indentCm != null) map.set('ind', `<w:ind w:left="${Math.round(Number(f.indentCm) * 567)}"/>`);
  const pPr = buildProps('pPr', map, PPR_ORDER);
  body = has ? body.replace(has[0], pPr) : pPr + body;
  return `${open}>${body}</w:p>`;
}

/** Найти фразу внутри одного куска текста и выделить её в отдельный кусок (чтобы оформить только её). */
function isolatePhrase(pXml, phrase, caseSensitive) {
  const needle = caseSensitive ? phrase : phrase.toLowerCase();
  let done = false;
  const out = pXml.replace(/<w:r\b([^>]*)>([\s\S]*?)<\/w:r>/g, (m, ra, inner) => {
    if (done || /schaiDone="1"/.test(ra)) return m;
    const t = /^(\s*(?:<w:rPr>[\s\S]*?<\/w:rPr>)?\s*)<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>\s*$/.exec(inner);
    if (!t) return m;
    const text = unesc(t[2]);
    const i = (caseSensitive ? text : text.toLowerCase()).indexOf(needle);
    if (i < 0) return m;
    done = true;
    const rPr = t[1];
    const piece = (s, mark) => (s ? `<w:r${ra}${mark ? ' data-schai="1"' : ''}>${rPr}<w:t xml:space="preserve">${esc(s)}</w:t></w:r>` : '');
    return piece(text.slice(0, i)) + piece(text.slice(i, i + phrase.length), true) + piece(text.slice(i + phrase.length));
  });
  return done ? out : null;
}

// ── нумерация (настоящие списки Word) ─────────────────────────────────────────────────────────

function ensureNumbering(pkg, kind) {
  let xml = pkg.get('word/numbering.xml');
  if (!xml) {
    xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W_NS}"></w:numbering>`;
    addRel(pkg, `${REL}/numbering`, 'numbering.xml');
    addOverride(pkg, '/word/numbering.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml');
  }
  const absIds = [...xml.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"/g)].map((m) => Number(m[1]));
  const numIds = [...xml.matchAll(/<w:num\b[^>]*w:numId="(\d+)"/g)].map((m) => Number(m[1]));
  const absId = Math.max(-1, ...absIds) + 1;
  const numId = Math.max(0, ...numIds) + 1;
  const lvls = Array.from({ length: 3 }, (_, l) => {
    const ind = 720 + l * 360;
    const fmt = kind === 'numbered' ? ['decimal', 'lowerLetter', 'lowerRoman'][l] : 'bullet';
    const txt = kind === 'numbered' ? `%${l + 1}.` : ['•', '◦', '▪'][l];
    return `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${txt}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${ind}" w:hanging="360"/></w:pPr></w:lvl>`;
  }).join('');
  const abs = `<w:abstractNum w:abstractNumId="${absId}"><w:multiLevelType w:val="hybridMultilevel"/>${lvls}</w:abstractNum>`;
  const lastAbs = xml.lastIndexOf('</w:abstractNum>');
  if (lastAbs >= 0) xml = xml.slice(0, lastAbs + 16) + abs + xml.slice(lastAbs + 16);
  else xml = xml.replace(/(<w:numbering\b[^>]*>)/, `$1${abs}`);
  xml = xml.replace('</w:numbering>', `<w:num w:numId="${numId}"><w:abstractNumId w:val="${absId}"/></w:num></w:numbering>`);
  pkg.set('word/numbering.xml', xml);
  return numId;
}

// ── связи, типы, части ───────────────────────────────────────────────────────────────────────

function addRel(pkg, type, target, extra = '') {
  const relsName = 'word/_rels/document.xml.rels';
  let rels = pkg.get(relsName) || `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  const existing = new RegExp(`<Relationship\\b[^>]*Type="${type.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"[^>]*Target="${target.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"[^>]*/>`).exec(rels);
  if (existing) return attrs(existing[0]).Id;
  let n = 1;
  while (rels.includes(`Id="rId${n}"`)) n += 1;
  rels = rels.replace('</Relationships>', `<Relationship Id="rId${n}" Type="${type}" Target="${target}"${extra}/></Relationships>`);
  pkg.set(relsName, rels);
  return `rId${n}`;
}

function addOverride(pkg, part, type) {
  const ct = pkg.get('[Content_Types].xml');
  if (ct.includes(`PartName="${part}"`)) return;
  pkg.set('[Content_Types].xml', ct.replace('</Types>', `<Override PartName="${part}" ContentType="${type}"/></Types>`));
}

function addDefault(pkg, ext, type) {
  const ct = pkg.get('[Content_Types].xml');
  if (new RegExp(`<Default\\b[^>]*Extension="${ext}"`, 'i').test(ct)) return;
  pkg.set('[Content_Types].xml', ct.replace(/(<Types\b[^>]*>)/, `$1<Default Extension="${ext}" ContentType="${type}"/>`));
}

function ensureRootNs(xml, prefix, uri) {
  if (new RegExp(`xmlns:${prefix}=`).test(xml.slice(0, xml.indexOf('>', xml.indexOf('<w:document')) + 1))) return xml;
  return xml.replace(/<w:document\b/, `<w:document xmlns:${prefix}="${uri}"`);
}

function fieldRuns(instr, placeholder, rPr = '') {
  return `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>${esc(placeholder)}</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`;
}

function setHeaderFooter(pkg, kind, text, align) {
  const tag = kind === 'header' ? 'hdr' : 'ftr';
  let n = 1;
  while (pkg.has(`word/${kind}${n}.xml`)) n += 1;
  const name = `${kind}${n}.xml`;
  // «{PAGE}» и «{PAGES}» в тексте — поля Word (номер страницы и всего страниц).
  const parts = String(text || '').split(/(\{PAGE\}|\{PAGES\})/);
  const runs = parts
    .map((p) => (p === '{PAGE}' ? fieldRuns('PAGE', '1') : p === '{PAGES}' ? fieldRuns('NUMPAGES', '1') : p ? `<w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r>` : ''))
    .join('');
  const jc = `<w:jc w:val="${{ left: 'left', center: 'center', right: 'right' }[align] || (kind === 'footer' ? 'center' : 'right')}"/>`;
  pkg.set(`word/${name}`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${tag} xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:p><w:pPr>${jc}</w:pPr>${runs}</w:p></w:${tag}>`);
  addOverride(pkg, `/word/${name}`, `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`);
  const rid = addRel(pkg, `${REL}/${kind}`, name);
  let xml = pkg.get('word/document.xml');
  const refTag = kind === 'header' ? 'headerReference' : 'footerReference';
  xml = xml.replace(/<w:sectPr\b([^>]*)>([\s\S]*?)<\/w:sectPr>/g, (m, a, inner) => {
    const cleaned = inner.replace(new RegExp(`<w:${refTag}\\b[^>]*w:type="default"[^>]*/>`, 'g'), '');
    const refXml = `<w:${refTag} w:type="default" r:id="${rid}"/>`;
    // Ссылки на колонтитулы — первыми в sectPr: сначала все header, потом footer.
    const firstFooter = cleaned.indexOf('<w:footerReference');
    const firstNonRef = cleaned.search(/<w:(?!headerReference|footerReference)\w/);
    let pos;
    if (kind === 'header') pos = firstFooter >= 0 ? firstFooter : firstNonRef >= 0 ? firstNonRef : cleaned.length;
    else pos = firstNonRef >= 0 ? firstNonRef : cleaned.length;
    return `<w:sectPr${a}>${cleaned.slice(0, pos)}${refXml}${cleaned.slice(pos)}</w:sectPr>`;
  });
  if (!/r:id=/.test((/<w:document\b[^>]*>/.exec(xml) || [''])[0]) && !/xmlns:r=/.test((/<w:document\b[^>]*>/.exec(xml) || [''])[0])) xml = ensureRootNs(xml, 'r', R_NS);
  pkg.set('word/document.xml', xml);
  return name;
}

function pageSetup(pkg, { orientation, size, margins_cm: margins }) {
  let xml = pkg.get('word/document.xml');
  const SIZES = { a4: [11906, 16838], letter: [12240, 15840], a5: [8391, 11906], a3: [16838, 23811] };
  xml = xml.replace(/<w:sectPr\b([^>]*)>([\s\S]*?)<\/w:sectPr>/g, (m, a, inner) => {
    let pg = attrs((/<w:pgSz\b[^>]*\/>/.exec(inner) || ['<w:pgSz w:w="11906" w:h="16838"/>'])[0]);
    let w = Number(pg['w:w'] || 11906);
    let h = Number(pg['w:h'] || 16838);
    if (size && SIZES[String(size).toLowerCase()]) [w, h] = SIZES[String(size).toLowerCase()];
    const land = orientation ? String(orientation).toLowerCase().startsWith('land') || String(orientation).startsWith('альб') : w > h;
    if (land !== w > h) [w, h] = [h, w];
    const pgSz = `<w:pgSz w:w="${w}" w:h="${h}"${land ? ' w:orient="landscape"' : ''}/>`;
    let out = /<w:pgSz\b[^>]*\/>/.test(inner) ? inner.replace(/<w:pgSz\b[^>]*\/>/, pgSz) : inner.replace(/(<w:pgMar\b|<w:cols\b|$)/, `${pgSz}$1`);
    if (margins != null) {
      const mm = typeof margins === 'object' ? margins : { top: margins, right: margins, bottom: margins, left: margins };
      const old = attrs((/<w:pgMar\b[^>]*\/>/.exec(out) || ['<w:pgMar w:header="708" w:footer="708" w:gutter="0"/>'])[0]);
      for (const k of ['top', 'right', 'bottom', 'left']) if (mm[k] != null) old[`w:${k}`] = String(Math.round(Number(mm[k]) * 567));
      const pgMar = `<w:pgMar ${Object.entries(old).map(([k, v]) => `${k}="${esc(v)}"`).join(' ')}/>`;
      out = /<w:pgMar\b[^>]*\/>/.test(out) ? out.replace(/<w:pgMar\b[^>]*\/>/, pgMar) : out.replace(pgSz, `${pgSz}${pgMar}`);
    }
    return `<w:sectPr${a}>${out}</w:sectPr>`;
  });
  pkg.set('word/document.xml', xml);
}

function addComment(pkg, paraIdx, phraseText, text, author = 'Schai') {
  let cx = pkg.get('word/comments.xml');
  if (!cx) {
    cx = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${W_NS}"></w:comments>`;
    addRel(pkg, `${REL}/comments`, 'comments.xml');
    addOverride(pkg, '/word/comments.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml');
  }
  const doc = pkg.get('word/document.xml');
  const ids = [...`${cx}${doc}`.matchAll(/w:id="(\d+)"/g)].map((m) => Number(m[1]));
  const id = Math.max(0, ...ids) + 1;
  const initials = String(author).split(/\s+/).map((s) => s[0] || '').join('').slice(0, 3);
  cx = cx.replace('</w:comments>', `<w:comment w:id="${id}" w:author="${esc(author)}" w:date="${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}" w:initials="${esc(initials)}"><w:p><w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p></w:comment></w:comments>`);
  pkg.set('word/comments.xml', cx);
  const paras = office.docxParagraphs(doc);
  const p = office.pickParagraph(paras, paraIdx);
  let px = p.xml;
  if (px.endsWith('/>')) px = px.replace(/\/>$/, '></w:p>');
  const start = `<w:commentRangeStart w:id="${id}"/>`;
  const end = `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
  if (phraseText) {
    const iso = isolatePhrase(px, phraseText, false);
    if (iso) {
      px = iso.replace(/<w:r\b([^>]*) data-schai="1">/, (m, a) => `${start}<w:r${a}>`).replace(/(<w:commentRangeStart w:id="\d+"\/><w:r\b[^>]*>[\s\S]*?<\/w:r>)/, `$1${end}`);
      pkg.set('word/document.xml', doc.slice(0, p.start) + px + doc.slice(p.end));
      return id;
    }
  }
  const afterPPr = /^<w:p\b[^>]*>\s*(?:<w:pPr>[\s\S]*?<\/w:pPr>)?/.exec(px)[0];
  px = afterPPr + start + px.slice(afterPPr.length, px.lastIndexOf('</w:p>')) + end + '</w:p>';
  pkg.set('word/document.xml', doc.slice(0, p.start) + px + doc.slice(p.end));
  return id;
}

/** Принять/отклонить исправления режима рецензирования. */
function trackChanges(xml, accept) {
  let x = xml;
  if (accept) {
    x = x.replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/g, '').replace(/<w:moveFrom\b[^>]*>[\s\S]*?<\/w:moveFrom>/g, '');
    x = x.replace(/<w:ins\b[^>]*>([\s\S]*?)<\/w:ins>/g, '$1').replace(/<w:moveTo\b[^>]*>([\s\S]*?)<\/w:moveTo>/g, '$1');
  } else {
    x = x.replace(/<w:ins\b[^>]*>[\s\S]*?<\/w:ins>/g, '').replace(/<w:moveTo\b[^>]*>[\s\S]*?<\/w:moveTo>/g, '');
    x = x.replace(/<w:del\b[^>]*>([\s\S]*?)<\/w:del>/g, (m, inner) => inner.replace(/<w:delText\b([^>]*)>/g, '<w:t$1>').replace(/<\/w:delText>/g, '</w:t>'));
    x = x.replace(/<w:moveFrom\b[^>]*>([\s\S]*?)<\/w:moveFrom>/g, (m, inner) => inner.replace(/<w:delText\b([^>]*)>/g, '<w:t$1>').replace(/<\/w:delText>/g, '</w:t>'));
  }
  return x
    .replace(/<w:(?:rPrChange|pPrChange|sectPrChange|tblPrChange|trPrChange|tcPrChange)\b[^>]*>[\s\S]*?<\/w:(?:rPrChange|pPrChange|sectPrChange|tblPrChange|trPrChange|tcPrChange)>/g, '')
    .replace(/<w:(?:moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd)\b[^>]*\/>/g, '');
}

function imageXml(rid, id, cx, cy, name) {
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${id}" name="${esc(name)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${esc(name)}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  );
}

function insertAt(pkg, opAfter, blockXml) {
  const xml = pkg.get('word/document.xml');
  let at;
  if (opAfter === 'start' || opAfter === 0) at = xml.indexOf('<w:body>') + 8;
  else if (opAfter == null || opAfter === 'end') at = office.bodyEndIndex(xml);
  else {
    at = office.pickParagraph(office.docxParagraphs(xml), curIndex(xml, opAfter)).end;
    // Абзац внутри таблицы — вставляем после всей таблицы, а не в ячейку.
    const t = tablesOf(xml).find((tb) => at > tb.start && at <= tb.end);
    if (t) at = t.end;
  }
  pkg.set('word/document.xml', xml.slice(0, at) + blockXml + xml.slice(at));
}

// Номера ¶ в одном списке операций — всегда по ИСХОДНОМУ документу: каждая вставка сдвигала нумерацию,
// и картинка «после ¶7» попадала в только что вставленную таблицу (тест 18.10.2026). Временные метки
// schaiP="N" на абзацах снимаются перед сохранением.
function markParagraphs(xml) {
  let n = 0;
  return xml.replace(/<w:p(?=[\s>/])/g, () => `<w:p schaiP="${++n}"`);
}
function unmarkParagraphs(xml) {
  return xml.replace(/ schaiP="\d+"/g, '');
}
/** Текущий 1-based индекс абзаца, который в исходном документе был ¶n. */
function curIndex(xml, n) {
  const want = Number(n);
  const paras = office.docxParagraphs(xml);
  const i = paras.findIndex((p) => new RegExp(`^<w:p\\b[^>]*\\bschaiP="${want}"`).test(p.xml));
  if (i < 0) {
    if (!/schaiP="/.test(xml)) return want;
    throw new Error(`Абзаца ¶${n} нет (удалён раньше в этом же списке или номер вне документа — смотри doc_overview)`);
  }
  return i + 1;
}

// ── правка: одна операция ─────────────────────────────────────────────────────────────────────

function targetParagraphs(xml, op) {
  const paras = office.docxParagraphs(xml);
  if (op.find) {
    const low = String(op.find).toLowerCase();
    const list = paras.map((p, i) => (p.text.toLowerCase().includes(low) ? i : -1)).filter((i) => i >= 0);
    if (!list.length) throw new Error(`«${String(op.find).slice(0, 60)}» в документе не найдено`);
    return op.all === false ? list.slice(0, 1) : list;
  }
  const a = curIndex(xml, op.paragraph || op.from);
  const b = curIndex(xml, op.to || op.paragraph || op.from);
  office.pickParagraph(paras, a);
  office.pickParagraph(paras, b);
  if (b < a) throw new Error('to меньше from');
  return Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k);
}

function resolveStyle(pkg, wanted) {
  if (!wanted) return { id: null };
  const styles = styleMap(pkg);
  const w = String(wanted).trim();
  const hm = /^(?:h|heading|заголовок)\s*(\d)$/i.exec(w);
  const byId = styles[w] || Object.values(styles).find((s) => s.name.toLowerCase() === w.toLowerCase());
  if (byId) return { id: byId.id };
  if (hm) {
    const lvl = Number(hm[1]);
    const s = Object.values(styles).find((x) => x.type === 'paragraph' && x.level === lvl) || Object.values(styles).find((x) => /^(heading|заголовок)\s*\d$/i.test(x.name) && Number(x.name.slice(-1)) === lvl);
    if (s) return { id: s.id };
    // В документе нет стиля заголовка — делаем жирным и крупнее (структура для оглавления — через outline).
    return { id: null, emulate: { bold: true, size: { 1: 18, 2: 15, 3: 13 }[lvl] || 12 }, outline: lvl };
  }
  if (/^(normal|обычный|текст)$/i.test(w)) return { id: Object.values(styles).find((s) => s.type === 'paragraph' && /^(normal|обычный)$/i.test(s.name))?.id || 'Normal' };
  throw new Error(`Стиля «${w}» нет. Стили документа: ${Object.values(styles).filter((s) => s.type === 'paragraph').map((s) => s.name).slice(0, 20).join(', ')}`);
}

function applyOp(pkg, op, ctx) {
  const kind = String(op?.op || '').toLowerCase();
  // Простые текстовые операции — общий движок office_edit.
  // «replace ClickHouse → **ClickHouse**» — это просьба выделить, а не вставить звёздочки (тест на Composer 18.10.2026).
  if (kind === 'replace') {
    const fnd = String(op.find || '');
    const m = /^(\*\*|\*|__|_)(.+)\1$/.exec(String(op.replace ?? '').trim());
    if (m && m[2].toLowerCase() === fnd.toLowerCase()) return applyOp(pkg, { op: 'format', find: fnd, ...(m[1].length === 2 ? { bold: true } : { italic: true }), all: op.all }, ctx);
  }
  if (['append', 'prepend', 'insert_after', 'insert_before', 'set_paragraph', 'delete_paragraph', 'replace'].includes(kind)) {
    const x0 = pkg.get('word/document.xml');
    const fixed = { ...op };
    if (op.paragraph != null) fixed.paragraph = curIndex(x0, op.paragraph);
    if (op.to != null) fixed.to = curIndex(x0, op.to);
    return office.docxEdit(pkg, [fixed]).join('; ').replace(/¶\d+/g, () => `¶${op.paragraph}`);
  }
  let xml = pkg.get('word/document.xml');
  if (kind === 'format') {
    const idxs = targetParagraphs(xml, op);
    const st = op.style ? resolveStyle(pkg, op.style) : null;
    const runF = { bold: op.bold, italic: op.italic, underline: op.underline, strike: op.strike, color: op.color, highlight: op.highlight, size: op.size, font: op.font, ...(st?.emulate || {}) };
    const hasRun = Object.values(runF).some((v) => v !== undefined && v !== null && v !== '');
    const paras = office.docxParagraphs(xml);
    let isolated = 0;
    for (const i of [...idxs].sort((x, y) => y - x)) {
      const p = paras[i];
      let px = p.xml;
      if (op.style || op.align || op.spacing_after != null || op.spacing_before != null || op.line_spacing != null || op.indent_cm != null || st?.outline) {
        px = paraProps(px, { styleId: op.style ? st.id || undefined : undefined, align: op.align, spacingAfter: op.spacing_after, spacingBefore: op.spacing_before, lineSpacing: op.line_spacing, indentCm: op.indent_cm });
        if (st?.outline) px = px.replace(/<w:pPr>/, `<w:pPr><w:outlineLvl w:val="${st.outline - 1}"/>`).replace(/(<w:pPr>)(<w:outlineLvl[^>]*\/>)([\s\S]*?)(<\/w:pPr>)/, (m, a, o, rest, b) => `${a}${rest}${o}${b}`);
      }
      if (hasRun) {
        // «выдели жирным слово X» — только эту фразу; иначе — весь абзац.
        let iso = op.find && op.whole_paragraph !== true ? isolatePhrase(px, String(op.find), false) : null;
        if (iso) {
          // Все вхождения фразы в абзаце (каждое — своим куском), уже оформленные помечаем, чтобы не зациклиться.
          for (let guard = 0; iso && guard < 100; guard += 1) {
            isolated += 1;
            px = iso.replace(/<w:r\b([^>]*) data-schai="1">([\s\S]*?)<\/w:r>/, (m, a, inner) => runFormat(`<w:r${a} schaiDone="1">${inner}</w:r>`, runF));
            iso = isolatePhrase(px, String(op.find), false);
          }
          px = px.replace(/ schaiDone="1"/g, '');
        } else px = px.replace(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g, (r) => (/<w:t\b/.test(r) ? runFormat(r, runF) : r));
      }
      xml = xml.slice(0, p.start) + px + xml.slice(p.end);
    }
    pkg.set('word/document.xml', xml);
    return `оформлено абзацев: ${idxs.length}${op.find ? ` (с «${String(op.find).slice(0, 30)}»${isolated ? `, только сама фраза: ${isolated} раз` : ''})` : ''}`;
  }
  if (kind === 'list') {
    const idxs = targetParagraphs(xml, op);
    const type = String(op.type || 'bullet').toLowerCase();
    const numId = type === 'none' ? null : ensureNumbering(pkg, type.startsWith('num') ? 'numbered' : 'bullet');
    xml = pkg.get('word/document.xml');
    const paras = office.docxParagraphs(xml);
    for (const i of [...idxs].sort((x, y) => y - x)) {
      const p = paras[i];
      let px = paraProps(p.xml, { numPr: numId ? `<w:numPr><w:ilvl w:val="${Math.max(0, Math.min(2, Number(op.level || 1) - 1))}"/><w:numId w:val="${numId}"/></w:numPr>` : null });
      if (numId) px = px.replace(/(<w:t(?:\s[^>]*)?>)\s*(?:[•◦▪\-*]|\d+[.)])\s+/, '$1');
      xml = xml.slice(0, p.start) + px + xml.slice(p.end);
    }
    pkg.set('word/document.xml', xml);
    return type === 'none' ? `убрана нумерация у ${idxs.length} абзацев` : `${type.startsWith('num') ? 'нумерованный' : 'маркированный'} список: ${idxs.length} пунктов`;
  }
  if (kind.startsWith('table_')) {
    const tabs = tablesOf(xml);
    if (kind === 'table_insert') {
      const rows = Array.isArray(op.rows) ? op.rows : String(op.text || '').split('\n').filter((l) => l.includes('|')).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())).filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
      if (!rows.length) throw new Error('table_insert: rows [[...]] или text в виде Markdown-таблицы');
      insertAt(pkg, op.after, office.tableXml(rows.map((r) => r.map((c) => String(c ?? '')))) + '<w:p/>');
      return `вставлена таблица ${rows.length}×${Math.max(...rows.map((r) => r.length))}`;
    }
    const t = tabs[Number(op.table) - 1];
    if (!t) throw new Error(`Таблицы T${op.table} нет (всего ${tabs.length}) — смотри doc_overview`);
    const setCell = (cellXml, value) => {
      const ps = balanced(cellXml, 'w:p').length ? [...cellXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>|<w:p(?:\s[^>]*)?\/>/g)] : [];
      const tcPr = (/<w:tcPr>[\s\S]*?<\/w:tcPr>/.exec(cellXml) || [''])[0];
      const first = ps[0] ? ps[0][0] : '<w:p/>';
      const lines = String(value ?? '').split('\n');
      const newPs = lines.map((l) => office.rewriteParagraph(first, l)).join('');
      return `<w:tc>${tcPr}${newPs}</w:tc>`;
    };
    if (kind === 'table_set') {
      const row = t.rows[Number(op.row) - 1];
      const cell = row?.cells[Number(op.col) - 1];
      if (!cell) throw new Error(`Нет ячейки T${op.table} R${op.row} C${op.col} (строк ${t.rows.length})`);
      pkg.set('word/document.xml', xml.slice(0, cell.start) + setCell(cell.xml, op.text) + xml.slice(cell.end));
      return `T${op.table} R${op.row} C${op.col} = «${String(op.text ?? '').slice(0, 40)}»`;
    }
    if (kind === 'table_add_row') {
      const afterIdx = op.after == null || op.after === 'end' ? t.rows.length : Number(op.after);
      const tpl = t.rows[Math.min(t.rows.length - 1, Math.max(1, afterIdx) - 1 + (afterIdx === 0 ? 1 : 0))] || t.rows[t.rows.length - 1];
      const values = Array.isArray(op.cells) ? op.cells : [];
      let i = 0;
      const newRow = tpl.xml.replace(/<w:tc>[\s\S]*?<\/w:tc>|<w:tc\b[^>]*>[\s\S]*?<\/w:tc>/g, (c) => setCell(c, values[i++] ?? ''));
      const at = afterIdx <= 0 ? t.rows[0].start : t.rows[Math.min(afterIdx, t.rows.length) - 1].end;
      pkg.set('word/document.xml', xml.slice(0, at) + newRow + xml.slice(at));
      return `T${op.table}: добавлена строка ${afterIdx >= t.rows.length ? 'в конец' : `после R${afterIdx}`}`;
    }
    if (kind === 'table_delete_row') {
      const row = t.rows[Number(op.row) - 1];
      if (!row) throw new Error(`Нет строки R${op.row} в T${op.table}`);
      if (t.rows.length === 1) throw new Error('Это единственная строка таблицы — удали таблицу целиком (table_delete)');
      pkg.set('word/document.xml', xml.slice(0, row.start) + xml.slice(row.end));
      return `T${op.table}: удалена строка R${op.row}`;
    }
    if (kind === 'table_add_col') {
      const afterC = op.after == null || op.after === 'end' ? Infinity : Number(op.after);
      const values = Array.isArray(op.cells) ? op.cells : [];
      let out = xml.slice(0, t.start);
      let tx = t.xml;
      const rows = balanced(tx, 'w:tr');
      for (let r = rows.length - 1; r >= 0; r -= 1) {
        const cells = balanced(tx, 'w:tc', rows[r].start, rows[r].end);
        if (!cells.length) continue;
        const ci = Math.min(cells.length, afterC === Infinity ? cells.length : afterC) - 1;
        const tpl = cells[Math.max(0, ci)];
        const nc = setCell(tpl.xml, r === 0 && op.header != null ? op.header : values[r - (op.header != null ? 1 : 0)] ?? '');
        tx = tx.slice(0, tpl.end) + nc + tx.slice(tpl.end);
      }
      tx = tx.replace(/<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/, (m, inner) => `<w:tblGrid>${inner}<w:gridCol w:w="${(/<w:gridCol w:w="(\d+)"/.exec(inner) || [0, 1500])[1]}"/></w:tblGrid>`);
      out += tx + xml.slice(t.end);
      pkg.set('word/document.xml', out);
      return `T${op.table}: добавлен столбец`;
    }
    if (kind === 'table_delete') {
      pkg.set('word/document.xml', xml.slice(0, t.start) + xml.slice(t.end));
      return `удалена таблица T${op.table}`;
    }
    throw new Error('table_*: table_insert | table_set | table_add_row | table_delete_row | table_add_col | table_delete');
  }
  if (kind === 'image') {
    const src = ctx.expand ? ctx.expand(String(op.path || '')) : path.resolve(String(op.path || ''));
    if (!fs.existsSync(src)) throw new Error(`image: нет файла ${src}`);
    let ext = path.extname(src).toLowerCase().replace('.', '');
    let file = src;
    if (!['png', 'jpg', 'jpeg', 'gif'].includes(ext)) {
      // HEIC/TIFF/WebP → PNG (Word их не везде показывает).
      file = path.join(os.tmpdir(), `schai-img-${Date.now()}.png`);
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', src, '--out', file], { stdio: 'ignore' });
      ext = 'png';
    }
    let wpx = 800;
    let hpx = 600;
    try {
      const info = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]).toString();
      wpx = Number((/pixelWidth: (\d+)/.exec(info) || [])[1]) || wpx;
      hpx = Number((/pixelHeight: (\d+)/.exec(info) || [])[1]) || hpx;
    } catch {
      /* размер по умолчанию */
    }
    let n = 1;
    while (pkg.has(`word/media/schai${n}.${ext}`)) n += 1;
    const media = `media/schai${n}.${ext}`;
    pkg.set(`word/${media}`, fs.readFileSync(file));
    addDefault(pkg, ext, ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/jpeg');
    const rid = addRel(pkg, `${REL}/image`, media);
    xml = pkg.get('word/document.xml');
    xml = ensureRootNs(ensureRootNs(xml, 'wp', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'), 'r', R_NS);
    pkg.set('word/document.xml', xml);
    const widthCm = Math.min(Number(op.width_cm) || Math.min(16, (wpx / 96) * 2.54), 25);
    const cx = Math.round(widthCm * 360000);
    const cy = Math.round((cx * hpx) / wpx);
    const id = Math.max(0, ...[...xml.matchAll(/<wp:docPr\b[^>]*\bid="(\d+)"/g)].map((m) => Number(m[1]))) + 1;
    const pic = `<w:p><w:pPr><w:jc w:val="${op.align || 'center'}"/></w:pPr>${imageXml(rid, id, cx, cy, path.basename(src))}</w:p>`;
    const caption = op.caption ? office.paraXml(String(op.caption), { align: op.align || 'center', fmt: { italic: true, size: 10 } }) : '';
    insertAt(pkg, op.after, pic + caption);
    return `вставлена картинка «${path.basename(src)}» шириной ${widthCm.toFixed(1)} см${op.caption ? ' с подписью' : ''}`;
  }
  if (kind === 'page_break') {
    insertAt(pkg, op.after, '<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    return `разрыв страницы ${op.after == null || op.after === 'end' ? 'в конце' : `после ¶${op.after}`}`;
  }
  if (kind === 'header' || kind === 'footer') {
    const text = op.page_numbers && !String(op.text || '').includes('{PAGE}') ? `${op.text ? `${op.text}   ` : ''}Стр. {PAGE} из {PAGES}` : String(op.text || '');
    setHeaderFooter(pkg, kind, text, op.align);
    return `${kind === 'header' ? 'верхний' : 'нижний'} колонтитул: «${text.slice(0, 60)}»`;
  }
  if (kind === 'page_setup') {
    pageSetup(pkg, op);
    return `страница: ${[op.size, op.orientation, op.margins_cm != null ? `поля ${typeof op.margins_cm === 'object' ? JSON.stringify(op.margins_cm) : op.margins_cm} см` : ''].filter(Boolean).join(', ')}`;
  }
  if (kind === 'comment') {
    const idx = op.paragraph ? curIndex(xml, op.paragraph) : targetParagraphs(xml, { find: op.find, all: false })[0] + 1;
    addComment(pkg, idx, op.find || '', String(op.text || ''), op.author || 'Schai');
    return `комментарий к ¶${idx}${op.find ? ` («${String(op.find).slice(0, 30)}»)` : ''}: «${String(op.text || '').slice(0, 50)}»`;
  }
  if (kind === 'remove_comments') {
    for (const e of pkg.entries.filter((x) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(x.name))) {
      pkg.set(e.name, e.data.toString('utf8').replace(/<w:commentRange(?:Start|End)\b[^>]*\/>/g, '').replace(/<w:r\b[^>]*>\s*(?:<w:rPr>[\s\S]*?<\/w:rPr>)?\s*<w:commentReference\b[^>]*\/>\s*<\/w:r>/g, ''));
    }
    if (pkg.has('word/comments.xml')) pkg.set('word/comments.xml', pkg.get('word/comments.xml').replace(/<w:comment\b[\s\S]*?<\/w:comment>/g, ''));
    return 'комментарии удалены';
  }
  if (kind === 'accept_changes' || kind === 'reject_changes') {
    let n = 0;
    for (const e of pkg.entries.filter((x) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(x.name))) {
      const before = e.data.toString('utf8');
      n += (before.match(/<w:ins\b|<w:del\b|<w:moveFrom\b|<w:moveTo\b/g) || []).length;
      pkg.set(e.name, trackChanges(before, kind === 'accept_changes'));
    }
    return `${kind === 'accept_changes' ? 'приняты' : 'отклонены'} исправления: ${n}${kind === 'reject_changes' ? ' (изменения оформления оставлены как есть)' : ''}`;
  }
  if (kind === 'toc') {
    const block = `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${office.runXml(op.title || 'Содержание', { bold: true, size: 14 })}</w:p><w:p>${fieldRuns('TOC \\o "1-3" \\h \\z \\u', 'Оглавление обновится при открытии в Word')}</w:p>`;
    insertAt(pkg, op.after ?? 'start', block);
    if (pkg.has('word/settings.xml')) {
      const s = pkg.get('word/settings.xml');
      if (!/<w:updateFields\b/.test(s)) pkg.set('word/settings.xml', s.replace(/(<w:settings\b[^>]*>)/, '$1<w:updateFields w:val="true"/>'));
    }
    return 'вставлено оглавление (Word заполнит его при открытии)';
  }
  throw new Error(
    `Неизвестная операция «${op?.op}». Текст: append, prepend, insert_after, insert_before, set_paragraph, delete_paragraph, replace; ` +
      'оформление: format, list; таблицы: table_insert, table_set, table_add_row, table_delete_row, table_add_col, table_delete; ' +
      'прочее: image, page_break, header, footer, page_setup, comment, remove_comments, accept_changes, reject_changes, toc'
  );
}

// ── экспорт ──────────────────────────────────────────────────────────────────────────────────

function toMarkdown(pkg) {
  const xml = pkg.get('word/document.xml');
  const styles = styleMap(pkg);
  const tabs = tablesOf(xml);
  const out = [];
  let pos = xml.indexOf('<w:body>');
  const paras = office.docxParagraphs(xml);
  let pi = 0;
  const emitParasUntil = (limit) => {
    while (pi < paras.length && paras[pi].start < limit) {
      const p = paras[pi++];
      if (p.start < pos) continue;
      const lvl = headingLevel(p, styles);
      const t = runsMarkdown(p.xml).trim();
      if (!t) {
        out.push('');
        continue;
      }
      if (lvl) out.push(`${'#'.repeat(Math.min(6, lvl))} ${t.replace(/\*\*/g, '')}`);
      else if (/<w:numPr>/.test(p.xml)) out.push(`- ${t}`);
      else out.push(t);
    }
  };
  for (const t of tabs) {
    emitParasUntil(t.start);
    const rows = t.rows.map((r) => r.cells.map((c) => cellText(c.xml).replace(/\n/g, '<br>').replace(/\|/g, '\\|')));
    if (rows.length) {
      out.push('', `| ${rows[0].join(' | ')} |`, `|${rows[0].map(() => '---').join('|')}|`, ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`), '');
    }
    while (pi < paras.length && paras[pi].start < t.end) pi += 1;
    pos = t.end;
  }
  emitParasUntil(Infinity);
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

async function exportDoc(ref, format, saveAs) {
  const fmt = String(format || 'pdf').toLowerCase().replace(/^\./, '');
  const base = ref.file.replace(/\.[^.]+$/, '');
  const conv = require('./office-convert');
  const out = saveAs || conv.freeSibling(ref.file, `.${fmt === 'markdown' ? 'md' : fmt}`);
  if (fmt === 'pdf') await conv.docxToPdf(ref.file, out);
  else if (fmt === 'txt' || fmt === 'html' || fmt === 'rtf' || fmt === 'odt') execFileSync('/usr/bin/textutil', ['-convert', fmt, '-output', out, ref.file], { stdio: 'ignore', timeout: 60000 });
  else if (fmt === 'md' || fmt === 'markdown') fs.writeFileSync(out, toMarkdown(office.Pkg.load(ref.file)));
  else throw new Error('format: pdf | txt | md | html | rtf | odt');
  if (!fs.existsSync(out)) throw new Error('Экспорт не удался');
  void base;
  return out;
}

// ── вход для tools.js ────────────────────────────────────────────────────────────────────────

const WRITE_TOOLS = new Set(['doc_edit', 'doc_undo']);

async function run(name, args = {}, ctx = {}, { expand } = {}) {
  const ud = ctx.userDataPath || '';
  const hints = { viewer: ctx.ideContext?.viewer?.path || '', workspace: ctx.workspace || '' };
  const ref = await resolveDoc(ud, args.file || args.path, expand, hints, WRITE_TOOLS.has(name) && name !== 'doc_undo');
  if (name === 'doc_overview') return { text: ref.note + overview(office.Pkg.load(ref.file), ref) };
  if (name === 'doc_find') return { text: ref.note + find(office.Pkg.load(ref.file), { ...args, text: args.text ?? args.query ?? args.find }) };
  if (name === 'doc_read') {
    const table = args.table != null ? Number(String(args.table).replace(/^T/i, '')) : undefined;
    return { text: ref.note + read(office.Pkg.load(ref.file), { ...args, table }) };
  }
  if (name === 'doc_export') {
    const saveAs = args.saveAs ? (expand ? expand(args.saveAs) : path.resolve(args.saveAs)) : '';
    const out = await exportDoc(ref, args.format, saveAs);
    return { text: `${ref.note}✅ Сохранено: ${out}`, path: out, changed: true };
  }
  if (name === 'doc_undo') {
    const backup = lastWrite.get(ref.file);
    if (!backup || !fs.existsSync(backup)) throw new Error('Отменять нечего: в этом сеансе документ не меняли');
    fs.copyFileSync(backup, ref.file);
    lastWrite.delete(ref.file);
    return { text: `↩︎ Последняя правка «${ref.name}» отменена.`, path: ref.file, changed: true };
  }
  if (name === 'doc_edit') {
    const ops = Array.isArray(args.ops) ? args.ops : typeof args.ops === 'string' ? JSON.parse(args.ops) : [];
    if (!ops.length) throw new Error('doc_edit: нужны ops (смотри doc_overview / doc_read)');
    const invalid = ops.findIndex((op) => typeof op?.op !== 'string' || !op.op.trim());
    if (invalid !== -1) throw new Error(`doc_edit: укажите имя операции в поле ops[${invalid}].op, например {"op":"table_set","table":1,"row":2,"col":3,"text":"Цена"}.`);
    const pkg = office.Pkg.load(ref.file);
    const before = new Map(pkg.entries.map((e) => [e.name, e.data]));
    pkg.set('word/document.xml', markParagraphs(pkg.get('word/document.xml')));
    const done = [];
    try {
      for (const op of ops) done.push(applyOp(pkg, op, { expand }));
    } finally {
      pkg.set('word/document.xml', unmarkParagraphs(pkg.get('word/document.xml')));
    }
    const changedParts = pkg.entries.filter((e) => /\.(xml|rels)$/.test(e.name) && (!before.has(e.name) || !before.get(e.name).equals(e.data))).map((e) => e.name);
    assertWellFormed(pkg, changedParts);
    const target = args.saveAs ? (expand ? expand(args.saveAs) : path.resolve(args.saveAs)) : ref.file;
    const saved = office.saveDoc(pkg, 'docx', { target, original: ref.file, backupDir: backupDirFor(ud) });
    if (saved.backup) lastWrite.set(saved.path, saved.backup);
    current.set(ud, saved.path);
    return {
      text: `${ref.note}✅ ${done.join('\n✅ ')}\nФайл: ${saved.path}${saved.fallback ? `\n${saved.fallback}` : ''}${saved.backup ? '\nПрежняя версия сохранена — откат: doc_undo.' : ''}\nПроверка: все изменённые части документа корректны.`,
      path: saved.path,
      changed: true,
    };
  }
  throw new Error(`Неизвестный инструмент ${name}`);
}

module.exports = { run, resolveDocPath, WRITE_TOOLS, overview, toMarkdown, tablesOf };
