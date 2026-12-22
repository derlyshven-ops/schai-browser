'use strict';

// Правка и создание Word (.docx) и Excel (.xlsx) для агента (18.10.2026). Раньше агент умел их только
// читать, а write_document писал в .docx голый текст — файл портился, модель лезла в python и упиралась
// в запрет терминала. Здесь — точечная правка XML внутри документа: оформление, картинки, стили и
// гиперссылки остаются как были. Без сторонних библиотек (ZIP — ./ooxml-zip).

const fs = require('fs');
const path = require('path');
const { readZip, writeZip } = require('./ooxml-zip');

// ── общее ────────────────────────────────────────────────────────────────────────────────────

function esc(s) {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unesc(s) {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

function attrs(tag) {
  const out = {};
  for (const m of String(tag || '').matchAll(/([\w:]+)="([^"]*)"/g)) out[m[1]] = unesc(m[2]);
  return out;
}

class Pkg {
  constructor(entries) {
    this.entries = entries;
  }
  static load(filePath) {
    return new Pkg(readZip(fs.readFileSync(filePath)));
  }
  has(name) {
    return this.entries.some((e) => e.name === name);
  }
  get(name) {
    const e = this.entries.find((x) => x.name === name);
    return e ? e.data.toString('utf8') : null;
  }
  set(name, text) {
    const data = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
    const e = this.entries.find((x) => x.name === name);
    if (e) e.data = data;
    else this.entries.push({ name, data });
  }
  remove(name) {
    this.entries = this.entries.filter((e) => e.name !== name);
  }
  toBuffer() {
    return writeZip(this.entries);
  }
}

// ── Word ─────────────────────────────────────────────────────────────────────────────────────

const P_RE = /<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;

function docxParagraphs(xml) {
  const tables = [];
  for (const m of xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)) tables.push([m.index, m.index + m[0].length]);
  const out = [];
  for (const m of xml.matchAll(P_RE)) {
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      xml: m[0],
      text: paragraphText(m[0]),
      style: (/<w:pStyle w:val="([^"]+)"/.exec(m[0]) || [])[1] || '',
      inTable: tables.some(([a, b]) => m.index > a && m.index < b),
      pageBreak: /<w:br w:type="page"\/>|<w:pageBreakBefore\/>/.test(m[0]),
      image: /<w:drawing>|<w:pict>/.test(m[0]),
    });
  }
  return out;
}

function paragraphText(pXml) {
  let t = '';
  for (const m of String(pXml).matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:t(?:\s[^>]*)?\/>|<w:tab\/>|<w:br(?:\s[^>]*)?\/>/g)) {
    if (m[0].startsWith('<w:tab')) t += '\t';
    else if (m[0].startsWith('<w:br')) t += m[0].includes('page') ? '' : '\n';
    else t += unesc(m[1] || '');
  }
  return t;
}

function stylesIn(pkg) {
  const xml = pkg.get('word/styles.xml') || '';
  return new Set([...xml.matchAll(/w:styleId="([^"]+)"/g)].map((m) => m[1]));
}

function runXml(text, fmt = {}) {
  const rPr = [
    fmt.bold ? '<w:b/><w:bCs/>' : '',
    fmt.italic ? '<w:i/><w:iCs/>' : '',
    fmt.underline ? '<w:u w:val="single"/>' : '',
    fmt.color ? `<w:color w:val="${esc(String(fmt.color).replace('#', ''))}"/>` : '',
    fmt.size ? `<w:sz w:val="${Math.round(Number(fmt.size) * 2)}"/><w:szCs w:val="${Math.round(Number(fmt.size) * 2)}"/>` : '',
  ].join('');
  const parts = String(text).split(/(\t|\n)/);
  const body = parts
    .map((p) => (p === '\t' ? '<w:tab/>' : p === '\n' ? '<w:br/>' : p ? `<w:t xml:space="preserve">${esc(p)}</w:t>` : ''))
    .join('');
  return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${body}</w:r>`;
}

/** **жирный** и *курсив* внутри строки → несколько runs. */
function inlineRuns(text, fmt) {
  const out = [];
  const re = /\*\*(.+?)\*\*|(?<!\*)\*(?!\*)([^*\n]+?)\*(?!\*)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(runXml(text.slice(last, m.index), fmt));
    if (m[1] != null) out.push(runXml(m[1], { ...fmt, bold: true }));
    else out.push(runXml(m[2], { ...fmt, italic: true }));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(runXml(text.slice(last), fmt));
  return out.join('') || runXml('', fmt);
}

function paraXml(text, { style = '', align = '', indent = 0, fmt = {}, pageBreakBefore = false, keepNext = false } = {}) {
  const pPr = [
    style ? `<w:pStyle w:val="${esc(style)}"/>` : '',
    keepNext ? '<w:keepNext/>' : '',
    pageBreakBefore ? '<w:pageBreakBefore/>' : '',
    indent ? `<w:ind w:left="${indent}"/>` : '',
    align ? `<w:jc w:val="${{ left: 'left', center: 'center', right: 'right', justify: 'both', both: 'both' }[align] || 'left'}"/>` : '',
  ].join('');
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inlineRuns(String(text), fmt)}</w:p>`;
}

function tableXml(rows) {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const width = Math.floor(9000 / cols);
  const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`)
    .join('');
  const grid = `<w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>`;
  const body = rows
    .map(
      (r, ri) =>
        `<w:tr>${Array.from({ length: cols }, (_, ci) => {
          const cell = String(r[ci] ?? '');
          return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="EDEFF3"/>' : ''}</w:tcPr>${paraXml(cell, { fmt: ri === 0 ? { bold: true } : {} })}</w:tc>`;
        }).join('')}</w:tr>`
    )
    .join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${border}</w:tblBorders><w:tblLook w:val="04A0" w:firstRow="1"/></w:tblPr>${grid}${body}</w:tbl>`;
}

/**
 * Текст в стиле Markdown → XML абзацев Word: «# », «## », «### » — заголовки; «- », «* », «• » — пункты;
 * «1. » — нумерация; строки «| a | b |» — настоящая таблица; **жирный**, *курсив*.
 * fmt/align — для всего блока (например, крупно и по центру).
 */
function markdownToDocx(text, { styles = new Set(), fmt = {}, align = '', pageBreak = false } = {}) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let firstPara = true;
  const push = (xml) => {
    if (firstPara && pageBreak && xml.startsWith('<w:p>')) {
      xml = xml.replace(/^<w:p>(<w:pPr>)?/, (m0, pp) => (pp ? '<w:p><w:pPr><w:pageBreakBefore/>' : '<w:p><w:pPr><w:pageBreakBefore/></w:pPr>'));
    } else if (firstPara && pageBreak) {
      out.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }
    firstPara = false;
    out.push(xml);
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i += 1;
      }
      i -= 1;
      if (rows.length) push(tableXml(rows));
      continue;
    }
    if (!line.trim()) {
      if (i > 0 && i < lines.length - 1 && lines[i - 1].trim()) continue; // пустая строка — просто разделитель
      continue;
    }
    const h = /^(#{1,3})\s+(.+)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const st = styles.has(`Heading${level}`) ? `Heading${level}` : '';
      const size = { 1: 18, 2: 15, 3: 13 }[level];
      push(paraXml(h[2], { style: st, align, keepNext: true, fmt: st ? fmt : { ...fmt, bold: true, size: fmt.size || size } }));
      continue;
    }
    const ul = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (ul) {
      push(paraXml(`• ${ul[1]}`, { indent: 360, align, fmt, style: styles.has('ListParagraph') ? 'ListParagraph' : '' }));
      continue;
    }
    const ol = /^\s*(\d+)[.)]\s+(.+)$/.exec(line);
    if (ol) {
      push(paraXml(`${ol[1]}. ${ol[2]}`, { indent: 360, align, fmt }));
      continue;
    }
    push(paraXml(line, { align, fmt }));
  }
  return out.join('');
}

/** Позиция вставки «в конец документа» — перед последним sectPr тела. */
function bodyEndIndex(xml) {
  const bodyEnd = xml.lastIndexOf('</w:body>');
  if (bodyEnd < 0) throw new Error('В документе нет тела (w:body)');
  const sect = xml.lastIndexOf('<w:sectPr', bodyEnd);
  const lastBlock = Math.max(xml.lastIndexOf('</w:p>', bodyEnd), xml.lastIndexOf('</w:tbl>', bodyEnd), xml.lastIndexOf('<w:body>'));
  return sect > lastBlock ? sect : bodyEnd;
}

function pickParagraph(paras, n) {
  const idx = Number(n);
  if (!Number.isInteger(idx) || idx < 1 || idx > paras.length) {
    throw new Error(`Нет абзаца №${n}: в документе ${paras.length} абзацев (смотри office_inspect)`);
  }
  return paras[idx - 1];
}

/** Заменить текст абзаца, сохранив его оформление (стиль абзаца и формат первого куска текста). */
function rewriteParagraph(pXml, newText) {
  const pPr = (/<w:pPr>[\s\S]*?<\/w:pPr>|<w:pPr\/>/.exec(pXml) || [''])[0];
  const rPr = (/<w:r(?:\s[^>]*)?>\s*(<w:rPr>[\s\S]*?<\/w:rPr>)/.exec(pXml) || [])[1] || '';
  const open = (/^<w:p(?:\s[^>]*)?>/.exec(pXml) || ['<w:p>'])[0].replace(/\/>$/, '>');
  const runs = String(newText)
    .split(/(\t|\n)/)
    .map((p) => (p === '\t' ? '<w:tab/>' : p === '\n' ? '<w:br/>' : p ? `<w:t xml:space="preserve">${esc(p)}</w:t>` : ''))
    .join('');
  return `${open}${pPr}<w:r>${rPr}${runs}</w:r></w:p>`;
}

function replaceInXml(xml, find, repl, { all = true, caseInsensitive = false } = {}) {
  let count = 0;
  let merged = 0;
  const needle = caseInsensitive ? find.toLowerCase() : find;
  const out = xml.replace(P_RE, (pXml) => {
    if (!all && count) return pXml;
    const text = paragraphText(pXml);
    const hay = caseInsensitive ? text.toLowerCase() : text;
    if (!hay.includes(needle)) return pXml;
    // 1) Внутри одного куска текста — правим на месте, оформление не трогаем.
    let local = 0;
    const inRun = pXml.replace(/(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)/g, (m, a, body, b) => {
      if (!all && (count || local)) return m;
      const t = unesc(body);
      const h = caseInsensitive ? t.toLowerCase() : t;
      if (!h.includes(needle)) return m;
      let res = '';
      let pos = 0;
      let k;
      while ((k = (caseInsensitive ? t.toLowerCase() : t).indexOf(needle, pos)) >= 0) {
        res += t.slice(pos, k) + repl;
        pos = k + find.length;
        local += 1;
        if (!all) break;
      }
      res += t.slice(pos);
      return `${a.includes('xml:space') ? a : a.replace('<w:t', '<w:t xml:space="preserve"')}${esc(res)}${b}`;
    });
    const after = paragraphText(inRun);
    const stillHas = (caseInsensitive ? after.toLowerCase() : after).includes(needle) && all;
    if (local && !stillHas) {
      count += local;
      return inRun;
    }
    // 2) Текст разбит на куски с разным форматом — переписываем абзац целиком (формат первого куска).
    let res = '';
    let pos = 0;
    let k;
    let n = 0;
    while ((k = (caseInsensitive ? text.toLowerCase() : text).indexOf(needle, pos)) >= 0) {
      res += text.slice(pos, k) + repl;
      pos = k + find.length;
      n += 1;
      if (!all) break;
    }
    res += text.slice(pos);
    count += n;
    merged += 1;
    return rewriteParagraph(pXml, res);
  });
  return { xml: out, count, merged };
}

function docxInspect(pkg, { from = 1, limit = 300 } = {}) {
  const xml = pkg.get('word/document.xml');
  if (!xml) throw new Error('Это не документ Word: нет word/document.xml');
  const paras = docxParagraphs(xml);
  const tables = (xml.match(/<w:tbl>/g) || []).length;
  const images = (xml.match(/<w:drawing>/g) || []).length;
  const pages = 1 + paras.filter((p) => p.pageBreak).length;
  const lines = [];
  const start = Math.max(1, Number(from) || 1);
  for (let i = start - 1; i < Math.min(paras.length, start - 1 + Math.min(Number(limit) || 300, 600)); i += 1) {
    const p = paras[i];
    const tags = [p.style, p.inTable ? 'таблица' : '', p.pageBreak ? 'с новой страницы' : '', p.image ? 'картинка' : ''].filter(Boolean).join(', ');
    lines.push(`¶${i + 1}${tags ? ` [${tags}]` : ''}: ${p.text.replace(/\n/g, '⏎').slice(0, 400) || '(пусто)'}`);
  }
  return {
    kind: 'docx',
    paragraphs: paras.length,
    tables,
    images,
    pagesApprox: pages,
    structure: lines.join('\n'),
    note:
      'Номера ¶ — для office_edit (insert_after, insert_before, set_paragraph, delete_paragraph). ' +
      'Страницы Word считает сам при открытии; «последняя страница» = append в конец, «новая страница» = append с pageBreak:true.',
  };
}

/** Что получилось из Markdown-блока — для понятного отчёта (иначе stop hook видел обрезанный текст и переспрашивал). */
function describeBlock(text) {
  const lines = String(text ?? '').split('\n');
  const heads = lines.filter((l) => /^#{1,3}\s/.test(l)).map((l) => `«${l.replace(/^#+\s*/, '').slice(0, 40)}»`);
  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l) => /^\s*\|[\s:|-]+\|\s*$/.test(l);
  const rows = lines.filter((l) => isRow(l) && !isSep(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const paras = lines.filter((l) => l.trim() && !isRow(l) && !/^#{1,3}\s/.test(l)).length;
  const parts = [];
  if (heads.length) parts.push(`заголовок ${heads.join(', ')}`);
  if (paras) parts.push(`абзацев: ${paras}`);
  if (rows.length) parts.push(`таблица ${rows.length}×${Math.max(...rows.map((r) => r.length))} (${rows.map((r) => r.join(' / ')).join('; ').slice(0, 300)})`);
  return parts.join(', ') || `«${String(text ?? '').slice(0, 80)}»`;
}

function docxEdit(pkg, ops) {
  let xml = pkg.get('word/document.xml');
  if (!xml) throw new Error('Это не документ Word: нет word/document.xml');
  const styles = stylesIn(pkg);
  const done = [];
  for (const op of ops) {
    const kind = String(op?.op || '').toLowerCase();
    const fmt = { bold: !!op.bold, italic: !!op.italic, underline: !!op.underline, size: Number(op.size) || 0, color: op.color || '' };
    const block = (t) => markdownToDocx(t, { styles, fmt, align: op.align || '', pageBreak: !!op.pageBreak });
    if (kind === 'append') {
      const at = bodyEndIndex(xml);
      xml = xml.slice(0, at) + block(op.text ?? '') + xml.slice(at);
      done.push(`дописано в конец${op.pageBreak ? ' с новой страницы' : ''}: ${describeBlock(op.text)}`);
    } else if (kind === 'prepend') {
      const at = xml.indexOf('<w:body>') + '<w:body>'.length;
      xml = xml.slice(0, at) + markdownToDocx(op.text ?? '', { styles, fmt, align: op.align || '' }) + xml.slice(at);
      done.push(`добавлено в начало: «${String(op.text ?? '').slice(0, 60)}»`);
    } else if (kind === 'insert_after' || kind === 'insert_before') {
      const p = pickParagraph(docxParagraphs(xml), op.paragraph);
      const at = kind === 'insert_after' ? p.end : p.start;
      xml = xml.slice(0, at) + block(op.text ?? '') + xml.slice(at);
      done.push(`вставлено ${kind === 'insert_after' ? 'после' : 'перед'} ¶${op.paragraph}`);
    } else if (kind === 'set_paragraph') {
      const p = pickParagraph(docxParagraphs(xml), op.paragraph);
      xml = xml.slice(0, p.start) + rewriteParagraph(p.xml, String(op.text ?? '')) + xml.slice(p.end);
      done.push(`¶${op.paragraph} заменён текстом «${String(op.text ?? '').slice(0, 60)}»`);
    } else if (kind === 'delete_paragraph') {
      const paras = docxParagraphs(xml);
      const a = Number(op.paragraph);
      const b = Number(op.to || op.paragraph);
      const first = pickParagraph(paras, a);
      const last = pickParagraph(paras, b);
      if (b < a) throw new Error('delete_paragraph: «to» меньше «paragraph»');
      xml = xml.slice(0, first.start) + xml.slice(last.end);
      done.push(`удалены ¶${a}${b !== a ? `–${b}` : ''}`);
    } else if (kind === 'replace') {
      const find = String(op.find ?? '');
      if (!find) throw new Error('replace: пустой find');
      let total = 0;
      let merged = 0;
      const r = replaceInXml(xml, find, String(op.replace ?? ''), { all: op.all !== false, caseInsensitive: !!op.caseInsensitive });
      xml = r.xml;
      total += r.count;
      merged += r.merged;
      // Колонтитулы тоже.
      for (const e of pkg.entries.filter((x) => /^word\/(header|footer)\d*\.xml$/.test(x.name))) {
        const h = replaceInXml(e.data.toString('utf8'), find, String(op.replace ?? ''), { all: op.all !== false, caseInsensitive: !!op.caseInsensitive });
        if (h.count) {
          pkg.set(e.name, h.xml);
          total += h.count;
        }
      }
      if (!total) throw new Error(`replace: текст «${find.slice(0, 80)}» не найден`);
      done.push(`заменено «${find.slice(0, 40)}» → «${String(op.replace ?? '').slice(0, 40)}»: ${total}${merged ? ` (в ${merged} абзацах формат выровнен по первому слову)` : ''}`);
    } else {
      throw new Error(`Неизвестная операция для Word: «${op?.op}». Есть: append, prepend, insert_after, insert_before, set_paragraph, delete_paragraph, replace`);
    }
  }
  pkg.set('word/document.xml', xml);
  return done;
}

const DOCX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style></w:styles>`;

function docxCreate(content) {
  const styles = new Set(['Heading1', 'Heading2', 'Heading3', 'ListParagraph']);
  const body = markdownToDocx(content, { styles }) || '<w:p/>';
  const pkg = new Pkg([]);
  pkg.set(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
  );
  pkg.set(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  pkg.set(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
  );
  pkg.set('word/styles.xml', DOCX_STYLES);
  pkg.set(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`
  );
  return pkg;
}

// ── Excel ────────────────────────────────────────────────────────────────────────────────────

function colToNum(col) {
  let n = 0;
  for (const ch of String(col).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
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

function splitRef(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(ref || '').trim());
  if (!m) throw new Error(`Неверный адрес ячейки «${ref}» (нужно вроде B3)`);
  return { col: m[1].toUpperCase(), row: Number(m[2]), colNum: colToNum(m[1]) };
}

function sharedStrings(pkg) {
  const xml = pkg.get('xl/sharedStrings.xml') || '';
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) =>
    [...String(m[1] || '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1])).join('')
  );
}

function workbookSheets(pkg) {
  const wb = pkg.get('xl/workbook.xml');
  if (!wb) throw new Error('Это не книга Excel: нет xl/workbook.xml');
  const rels = pkg.get('xl/_rels/workbook.xml.rels') || '';
  const relMap = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const a = attrs(m[0]);
    relMap[a.Id] = a.Target;
  }
  return [...wb.matchAll(/<sheet\b[^>]*\/>/g)].map((m) => {
    const a = attrs(m[0]);
    let target = relMap[a['r:id']] || '';
    target = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    return { name: a.name, sheetId: Number(a.sheetId), rid: a['r:id'], file: target, state: a.state || '' };
  });
}

function findSheet(pkg, name) {
  const sheets = workbookSheets(pkg);
  if (!sheets.length) throw new Error('В книге нет листов');
  if (name == null || name === '') return sheets[0];
  const s = sheets.find((x) => x.name === name) || sheets.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (!s) throw new Error(`Лист «${name}» не найден. Есть: ${sheets.map((x) => x.name).join(', ')}`);
  return s;
}

function cellValue(cXml, ss) {
  const a = attrs((/^<c\b[^>]*>/.exec(cXml) || [''])[0]);
  const f = (/<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(cXml) || [])[1];
  const v = (/<v>([\s\S]*?)<\/v>/.exec(cXml) || [])[1];
  let val;
  if (a.t === 's') val = ss[Number(v)] ?? '';
  else if (a.t === 'inlineStr') val = [...cXml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1])).join('');
  else if (a.t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
  else val = v != null ? unesc(v) : '';
  return { ref: a.r, value: val, formula: f != null ? unesc(f) : null };
}

function sheetRows(xml) {
  return [...xml.matchAll(/<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    xml: m[0],
    r: Number(attrs((/^<row\b[^>]*>/.exec(m[0]) || [''])[0]).r),
  }));
}

function xlsxInspect(pkg, { sheet, fromRow = 1, rows = 60 } = {}) {
  const ss = sharedStrings(pkg);
  const sheets = workbookSheets(pkg);
  const target = sheet ? findSheet(pkg, sheet) : sheets[0];
  const xml = pkg.get(target.file) || '';
  const all = sheetRows(xml);
  const start = Math.max(1, Number(fromRow) || 1);
  const want = Math.min(Number(rows) || 60, 400);
  const lines = [];
  let maxCol = 0;
  for (const row of all) {
    for (const c of row.xml.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const r = (/\br="([A-Z]+)\d+"/.exec(c[0]) || [])[1];
      if (r) maxCol = Math.max(maxCol, colToNum(r));
    }
    if (row.r < start || lines.length >= want) continue;
    const cells = [...row.xml.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)]
      .map((c) => cellValue(c[0], ss))
      .filter((c) => c.value !== '' || c.formula)
      .map((c) => `${c.ref}=${c.formula != null ? `=${c.formula}${c.value !== '' ? ` → ${c.value}` : ''}` : JSON.stringify(c.value).slice(0, 120)}`);
    if (cells.length) lines.push(`${row.r}: ${cells.join(' | ')}`);
  }
  const lastRow = all.length ? Math.max(...all.map((r) => r.r)) : 0;
  return {
    kind: 'xlsx',
    sheets: sheets.map((s) => s.name + (s.state ? ` (${s.state})` : '')),
    sheet: target.name,
    lastRow,
    lastColumn: maxCol ? numToCol(maxCol) : '',
    dimension: (/<dimension ref="([^"]+)"/.exec(xml) || [])[1] || '',
    shown: `строки ${start}–${start + want - 1}`,
    cells: lines.join('\n'),
    note:
      'Адреса ячеек — для office_edit (set, append_rows, add_sheet). Формулы пиши как «=SUM(B2:B10)» — Excel пересчитает при открытии. ' +
      'Смотреть дальше — fromRow.',
  };
}

function cellXml(ref, value, styleAttr = '') {
  const s = styleAttr ? ` s="${styleAttr}"` : '';
  if (value == null || value === '') return `<c r="${ref}"${s}/>`;
  if (typeof value === 'boolean') return `<c r="${ref}"${s} t="b"><v>${value ? 1 : 0}</v></c>`;
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${s}><v>${value}</v></c>`;
  const str = String(value);
  if (str.startsWith('=') && str.length > 1) return `<c r="${ref}"${s}><f>${esc(str.slice(1))}</f></c>`;
  // Число строкой («12 345,6» / «1e3» не трогаем) — сохраняем числом, чтобы работали суммы.
  if (/^-?\d+(\.\d+)?$/.test(str.trim()) && str.trim().length < 16) return `<c r="${ref}"${s}><v>${Number(str.trim())}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(str)}</t></is></c>`;
}

/** Поставить значение в ячейку прямо в XML листа (строки и ячейки — по порядку, стиль ячейки сохраняем). */
function setCell(xml, ref, value, { style = '' } = {}) {
  const { row, colNum } = splitRef(ref);
  const R = `${numToCol(colNum)}${row}`;
  if (/<sheetData\/>/.test(xml)) xml = xml.replace('<sheetData/>', '<sheetData></sheetData>');
  const rows = sheetRows(xml);
  let target = rows.find((r) => r.r === row);
  if (!target) {
    const next = rows.find((r) => r.r > row);
    const at = next ? next.start : xml.indexOf('</sheetData>');
    if (at < 0) throw new Error('Лист повреждён: нет sheetData');
    xml = `${xml.slice(0, at)}<row r="${row}"></row>${xml.slice(at)}`;
    target = sheetRows(xml).find((r) => r.r === row);
  }
  let rowXml = target.xml.replace(/^<row\b([^>]*)\/>$/, '<row$1></row>').replace(/\sspans="[^"]*"/, '');
  const cells = [...rowXml.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    xml: m[0],
    col: colToNum((/\br="([A-Z]+)\d+"/.exec(m[0]) || [])[1] || 'A'),
  }));
  const same = cells.find((c) => c.col === colNum);
  const keepStyle = style || (same ? (/\ss="(\d+)"/.exec(same.xml) || [])[1] || '' : (/\ss="(\d+)"/.exec(rowXml.slice(0, rowXml.indexOf('>'))) || [])[1] || '');
  const fresh = cellXml(R, value, keepStyle);
  if (same) rowXml = rowXml.slice(0, same.start) + fresh + rowXml.slice(same.end);
  else {
    const after = cells.find((c) => c.col > colNum);
    const at = after ? after.start : rowXml.lastIndexOf('</row>');
    rowXml = rowXml.slice(0, at) + fresh + rowXml.slice(at);
  }
  return xml.slice(0, target.start) + rowXml + xml.slice(target.end);
}

function updateDimension(xml) {
  const rows = sheetRows(xml);
  let maxRow = 0;
  let maxCol = 0;
  for (const r of rows) {
    for (const c of r.xml.matchAll(/<c\b[^>]*\br="([A-Z]+)(\d+)"/g)) {
      maxCol = Math.max(maxCol, colToNum(c[1]));
      maxRow = Math.max(maxRow, Number(c[2]));
    }
  }
  if (!maxRow) return xml;
  const ref = `A1:${numToCol(maxCol)}${maxRow}`;
  return /<dimension\b[^>]*\/>/.test(xml) ? xml.replace(/<dimension\b[^>]*\/>/, `<dimension ref="${ref}"/>`) : xml;
}

/** Формулы поменялись — Excel должен пересчитать; старая цепочка вычислений больше не верна. */
function markRecalc(pkg) {
  let wb = pkg.get('xl/workbook.xml');
  if (/<calcPr\b/.test(wb)) {
    wb = wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, a, slash) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${slash}>`);
  } else {
    const anchor = ['</definedNames>', '</externalReferences>', '</sheets>'].find((t) => wb.includes(t));
    wb = wb.replace(anchor, `${anchor}<calcPr fullCalcOnLoad="1"/>`);
  }
  pkg.set('xl/workbook.xml', wb);
  if (pkg.has('xl/calcChain.xml')) {
    pkg.remove('xl/calcChain.xml');
    pkg.set('[Content_Types].xml', pkg.get('[Content_Types].xml').replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ''));
    const rels = pkg.get('xl/_rels/workbook.xml.rels');
    if (rels) pkg.set('xl/_rels/workbook.xml.rels', rels.replace(/<Relationship[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ''));
  }
}

function sheetXmlFromRows(rows, { boldHeader = false } = {}) {
  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1"/><sheetData></sheetData></worksheet>';
  (rows || []).forEach((row, ri) => {
    (Array.isArray(row) ? row : [row]).forEach((v, ci) => {
      if (v == null || v === '') return;
      xml = setCell(xml, `${numToCol(ci + 1)}${ri + 1}`, v, { style: boldHeader && ri === 0 ? '1' : '' });
    });
  });
  return updateDimension(xml);
}

function addSheet(pkg, name, rows) {
  const sheets = workbookSheets(pkg);
  const clean = String(name || `Лист${sheets.length + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim() || `Лист${sheets.length + 1}`;
  if (sheets.some((s) => s.name.toLowerCase() === clean.toLowerCase())) throw new Error(`Лист «${clean}» уже есть`);
  let n = sheets.length + 1;
  while (pkg.has(`xl/worksheets/sheet${n}.xml`)) n += 1;
  const file = `xl/worksheets/sheet${n}.xml`;
  pkg.set(file, sheetXmlFromRows(rows));
  let rels = pkg.get('xl/_rels/workbook.xml.rels');
  let rid = 1;
  while (rels.includes(`Id="rId${rid}"`)) rid += 1;
  rels = rels.replace(
    '</Relationships>',
    `<Relationship Id="rId${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/></Relationships>`
  );
  pkg.set('xl/_rels/workbook.xml.rels', rels);
  const sheetId = Math.max(0, ...sheets.map((s) => s.sheetId || 0)) + 1;
  pkg.set('xl/workbook.xml', pkg.get('xl/workbook.xml').replace('</sheets>', `<sheet name="${esc(clean)}" sheetId="${sheetId}" r:id="rId${rid}"/></sheets>`));
  pkg.set(
    '[Content_Types].xml',
    pkg
      .get('[Content_Types].xml')
      .replace('</Types>', `<Override PartName="/${file}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`)
  );
  return clean;
}

function xlsxEdit(pkg, ops) {
  const done = [];
  let formulas = false;
  for (const op of ops) {
    const kind = String(op?.op || '').toLowerCase();
    if (kind === 'add_sheet') {
      const name = addSheet(pkg, op.name || op.sheet, op.rows || []);
      if ((op.rows || []).some((r) => (Array.isArray(r) ? r : [r]).some((v) => String(v ?? '').startsWith('=')))) formulas = true;
      done.push(`добавлен лист «${name}»${op.rows?.length ? ` (${op.rows.length} строк)` : ''}`);
      continue;
    }
    const sh = findSheet(pkg, op.sheet);
    unshareFormulas(pkg, sh);
    let xml = pkg.get(sh.file);
    if (kind === 'set') {
      const cells = op.cells && typeof op.cells === 'object' ? op.cells : { [op.cell]: op.value };
      const refs = Object.keys(cells).filter(Boolean);
      if (!refs.length) throw new Error('set: укажи cell+value или cells:{"B2": 10, "C2": "=B2*2"}');
      for (const ref of refs) {
        const v = cells[ref];
        if (String(v ?? '').startsWith('=')) formulas = true;
        xml = setCell(xml, ref, v);
      }
      done.push(`лист «${sh.name}»: ${refs.length === 1 ? `${refs[0]} = ${String(cells[refs[0]]).slice(0, 60)}` : `${refs.length} ячеек (${refs.slice(0, 6).join(', ')}${refs.length > 6 ? '…' : ''})`}`);
    } else if (kind === 'append_rows') {
      const rows = Array.isArray(op.rows) ? op.rows : [];
      if (!rows.length) throw new Error('append_rows: пустой rows');
      const last = sheetRows(xml).reduce((m, r) => Math.max(m, r.xml.includes('<c ') ? r.r : 0), 0);
      const startCol = op.startColumn ? colToNum(op.startColumn) : 1;
      rows.forEach((row, i) => {
        (Array.isArray(row) ? row : [row]).forEach((v, ci) => {
          if (v == null || v === '') return;
          if (String(v).startsWith('=')) formulas = true;
          xml = setCell(xml, `${numToCol(startCol + ci)}${last + 1 + i}`, v);
        });
      });
      done.push(`лист «${sh.name}»: добавлено ${rows.length} строк (с ${last + 1})`);
    } else if (kind === 'clear') {
      const refs = Array.isArray(op.cells) ? op.cells : [op.cell];
      for (const ref of refs.filter(Boolean)) xml = setCell(xml, ref, '');
      done.push(`лист «${sh.name}»: очищено ${refs.length} ячеек`);
    } else {
      throw new Error(`Неизвестная операция для Excel: «${op?.op}». Есть: set, append_rows, clear, add_sheet`);
    }
    pkg.set(sh.file, updateDimension(xml));
  }
  if (formulas) markRecalc(pkg);
  // Значения формул в файле — сразу актуальные (иначе до открытия в Excel итоги были старыми).
  try {
    const rc = recalc(pkg);
    if (rc.updated) done.push(`пересчитано формул: ${rc.updated}`);
    if (rc.unsupported.length) {
      markRecalc(pkg);
      done.push(`не пересчитал сам (${rc.unsupported.length}) — Excel досчитает при открытии: ${rc.unsupported.slice(0, 5).join('; ')}`);
    }
  } catch (err) {
    markRecalc(pkg);
    done.push(`пересчёт формул не удался (${err.message}) — Excel досчитает при открытии`);
  }
  return done;
}

const XLSX_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

/** sheets: [{ name, rows: [[...]] }] — первая строка каждого листа жирная (шапка). */
function xlsxCreate(sheets) {
  const list = (Array.isArray(sheets) && sheets.length ? sheets : [{ name: 'Лист1', rows: [] }]).map((s, i) => ({
    name: String(s?.name || `Лист${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Лист${i + 1}`,
    rows: Array.isArray(s?.rows) ? s.rows : [],
    header: s?.header !== false,
  }));
  const pkg = new Pkg([]);
  pkg.set(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${list
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join('')}</Types>`
  );
  pkg.set(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  );
  pkg.set(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join('')}<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  );
  pkg.set(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${list
      .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`
  );
  pkg.set('xl/styles.xml', XLSX_STYLES);
  let hasFormulas = false;
  list.forEach((s, i) => {
    const xml = sheetXmlFromRows(s.rows, { boldHeader: s.header });
    hasFormulas ||= xml.includes('<f>');
    pkg.set(`xl/worksheets/sheet${i + 1}.xml`, xml);
  });
  if (hasFormulas) {
    try {
      recalc(pkg);
    } catch {
      // The workbook already requests a full recalculation when Excel opens it.
    }
  }
  return pkg;
}

// ── чтение листа целиком (для sheet_* инструментов) ──────────────────────────────────────────

/** Индекс стиля ячейки → 'date' | 'percent' | '' — чтобы показать дату датой, а не числом 45123. */
function styleKinds(pkg) {
  const xml = pkg.get('xl/styles.xml') || '';
  const custom = {};
  for (const m of xml.matchAll(/<numFmt\b[^>]*\/>/g)) {
    const a = attrs(m[0]);
    custom[Number(a.numFmtId)] = a.formatCode || '';
  }
  const xfsXml = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml) || [])[1] || '';
  return [...xfsXml.matchAll(/<xf\b[^>]*\/?>/g)].map((m) => {
    const id = Number(attrs(m[0]).numFmtId || 0);
    const code = String(custom[id] || '');
    const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (code && /[dyг]/i.test(bare) && /[dmyhsгдм]/i.test(bare))) return 'date';
    if (id === 9 || id === 10 || code.includes('%')) return 'percent';
    return '';
  });
}

function excelDate(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n)) return String(serial);
  const ms = Math.round((n - 25569) * 86400000);
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  const date = `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
  const frac = n - Math.floor(n);
  return frac > 1e-6 ? `${date} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : date;
}

function fmtNumber(n) {
  if (!Number.isFinite(n)) return String(n);
  const r = Math.round(n * 1e6) / 1e6;
  return String(r);
}

/**
 * Лист целиком: grid[r][c] = { shown, raw, f } (с нуля), shown — как видит человек (дата датой, процент процентом).
 * maxRows — защита от гигантских листов.
 */
/**
 * Все ячейки листа с типизированными значениями и РАЗВЁРНУТЫМИ формулами: «общая» формула (Excel хранит
 * протянутую формулу один раз — в верхней ячейке, остальные ссылаются на неё через si) превращается в
 * формулу каждой ячейки. Иначе защита формул не видела 90% формул реальных отчётов (18.10.2026).
 */
function sheetCells(pkg, sh, ss) {
  const F = require('./xlsx-formula');
  const xml = pkg.get(sh.file) || '';
  const masters = {};
  const cells = new Map();
  let maxRow = 0;
  let maxCol = 0;
  for (const row of sheetRows(xml)) {
    for (const m of row.xml.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const a = attrs((/^<c\b[^>]*>/.exec(m[0]) || [''])[0]);
      const ref = /^([A-Z]+)(\d+)$/.exec(a.r || '');
      if (!ref) continue;
      const r = Number(ref[2]);
      const c = colToNum(ref[1]);
      let formula = null;
      let shared = false;
      let array = false;
      const fm = /<f\b([^>]*)\/>|<f\b([^>]*)>([\s\S]*?)<\/f>/.exec(m[0]);
      if (fm) {
        const fa = attrs(fm[1] || fm[2] || '');
        const body = unesc(fm[3] || '');
        if (fa.t === 'shared') {
          shared = true;
          if (body) {
            masters[fa.si] = { f: body, r, c };
            formula = body;
          } else if (masters[fa.si]) {
            const ms = masters[fa.si];
            formula = F.translate(ms.f, r - ms.r, c - ms.c);
          }
        } else {
          formula = body;
          array = fa.t === 'array';
        }
      }
      const v = (/<v>([\s\S]*?)<\/v>/.exec(m[0]) || [])[1];
      let value = null;
      if (a.t === 's') value = ss[Number(v)] ?? '';
      else if (a.t === 'inlineStr') value = [...m[0].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1])).join('');
      else if (a.t === 'str') value = v != null ? unesc(v) : '';
      else if (a.t === 'b') value = v === '1';
      else if (a.t === 'e') value = new F.XlError(unesc(v || '#N/A'));
      else if (v != null && v !== '') value = Number(v);
      cells.set(`${r},${c}`, { r, c, s: Number(a.s || 0), t: a.t || '', value, formula, shared, array });
      if (value !== null || formula != null) {
        maxRow = Math.max(maxRow, r);
        maxCol = Math.max(maxCol, c);
      }
    }
  }
  return { cells, maxRow, maxCol };
}

function sheetMerges(xml) {
  return [...String(xml).matchAll(/<mergeCell\b[^>]*ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)].map((m) => ({
    r1: Number(m[2]),
    c1: colToNum(m[1]),
    r2: Number(m[4]),
    c2: colToNum(m[3]),
  }));
}

function sheetHidden(xml) {
  const cols = [];
  for (const m of String(xml).matchAll(/<col\b[^>]*\/>/g)) {
    const a = attrs(m[0]);
    if (a.hidden === '1' || a.hidden === 'true') for (let c = Number(a.min); c <= Number(a.max); c += 1) cols.push(c);
  }
  const rows = [];
  for (const m of String(xml).matchAll(/<row\b[^>]*>/g)) {
    const a = attrs(m[0]);
    if (a.hidden === '1' || a.hidden === 'true') rows.push(Number(a.r));
  }
  return { cols, rows };
}

/**
 * Лист целиком: grid[r][c] = { shown, raw, f } (с нуля), shown — как видит человек (дата датой, процент процентом).
 * merges / hiddenCols / hiddenRows — с единицы, как в Excel.
 */
function xlsxGrid(pkg, sheet, { maxRows = 50000 } = {}) {
  const ss = sharedStrings(pkg);
  const sh = findSheet(pkg, sheet);
  const xml = pkg.get(sh.file) || '';
  const kinds = styleKinds(pkg);
  const { cells } = sheetCells(pkg, sh, ss);
  const grid = [];
  let truncated = false;
  for (const cell of cells.values()) {
    if (cell.r > maxRows) {
      truncated = true;
      continue;
    }
    let raw = cell.value;
    let shown;
    if (raw === null) shown = '';
    else if (typeof raw === 'number') {
      const kind = kinds[cell.s] || '';
      shown = kind === 'date' ? excelDate(raw) : kind === 'percent' ? `${fmtNumber(raw * 100)}%` : fmtNumber(raw);
    } else if (typeof raw === 'boolean') shown = raw ? 'TRUE' : 'FALSE';
    else if (raw && raw.code) {
      shown = raw.code;
      raw = raw.code;
    } else shown = String(raw);
    if (shown === '' && cell.formula == null) continue;
    while (grid.length < cell.r) grid.push([]);
    grid[cell.r - 1][cell.c - 1] = { shown: String(shown), raw: raw ?? '', f: cell.formula != null ? `=${cell.formula}` : '' };
  }
  const hidden = sheetHidden(xml);
  return {
    name: sh.name,
    sheets: workbookSheets(pkg).map((s) => s.name),
    grid,
    truncated,
    merges: sheetMerges(xml),
    hiddenCols: hidden.cols,
    hiddenRows: hidden.rows,
  };
}

/** Перед правкой листа: «общие» формулы → обычные в каждой ячейке (иначе запись в верхнюю ломала все нижние). */
function unshareFormulas(pkg, sh) {
  const xml = pkg.get(sh.file) || '';
  if (!/<f\b[^>]*t="shared"/.test(xml)) return 0;
  const { cells } = sheetCells(pkg, sh, sharedStrings(pkg));
  let n = 0;
  const out = xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cx) => {
    if (!/<f\b[^>]*t="shared"/.test(cx)) return cx;
    const ref = /\br="([A-Z]+)(\d+)"/.exec(cx);
    const cell = ref && cells.get(`${Number(ref[2])},${colToNum(ref[1])}`);
    if (!cell || cell.formula == null) return cx;
    n += 1;
    return cx.replace(/<f\b[^>]*\/>|<f\b[^>]*>[\s\S]*?<\/f>/, `<f>${esc(cell.formula)}</f>`);
  });
  pkg.set(sh.file, out);
  return n;
}

/**
 * Пересчитать все формулы книги и записать значения в файл (чтобы sheet_query и любой просмотр видели
 * актуальные итоги сразу, а не после открытия в Excel). Неизвестные функции не трогаем — их ячейки
 * в списке unsupported; Excel всё равно пересчитает при открытии (fullCalcOnLoad).
 */
function recalc(pkg) {
  const F = require('./xlsx-formula');
  const ss = sharedStrings(pkg);
  const sheets = workbookSheets(pkg);
  const models = new Map(sheets.map((sh) => [sh.name, { sh, ...sheetCells(pkg, sh, ss) }]));
  const names = {};
  for (const m of (pkg.get('xl/workbook.xml') || '').matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)) {
    const a = attrs(`<x ${m[1]}>`);
    if (a.localSheetId == null) names[String(a.name).toLowerCase()] = unesc(m[2]);
  }
  const memo = new Map();
  const visiting = new Set();
  const unsupported = [];
  const results = new Map(); // sheet → Map(ref → value)
  const evalCell = (sheet, r, c) => {
    const model = models.get(sheet);
    if (!model) return new F.XlError('#REF!');
    const cell = model.cells.get(`${r},${c}`);
    if (!cell) return null;
    if (cell.formula == null || cell.array) return cell.value;
    const key = `${sheet}!${r},${c}`;
    if (memo.has(key)) return memo.get(key);
    if (visiting.has(key)) return cell.value; // цикл — берём прежнее значение
    visiting.add(key);
    let v;
    try {
      v = F.evaluate(cell.formula, {
        sheet,
        hasSheet: (n) => models.has(n),
        cell: evalCell,
        maxRow: (n) => models.get(n)?.maxRow || 1,
        maxCol: (n) => models.get(n)?.maxCol || 1,
        name: (n) => names[String(n).toLowerCase()] ?? null,
      });
    } catch (err) {
      if (!(err instanceof F.Unsupported)) throw err;
      unsupported.push(`«${sheet}»!${numToCol(c)}${r}: ${err.message}`);
      v = cell.value;
      memo.set(key, v);
      visiting.delete(key);
      return v;
    }
    visiting.delete(key);
    memo.set(key, v);
    if (!results.has(sheet)) results.set(sheet, new Map());
    results.get(sheet).set(`${numToCol(c)}${r}`, v);
    return v;
  };
  for (const [name, model] of models) for (const cell of model.cells.values()) if (cell.formula != null && !cell.array) evalCell(name, cell.r, cell.c);
  let updated = 0;
  for (const [name, vals] of results) {
    const { sh } = models.get(name);
    const xml = pkg.get(sh.file);
    const out = xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cx) => {
      const ref = (/\br="([A-Z]+\d+)"/.exec(cx) || [])[1];
      if (!ref || !vals.has(ref) || !/<f\b/.test(cx)) return cx;
      const v = vals.get(ref);
      let t = '';
      let body = '';
      if (v === null || v === undefined) body = '';
      else if (typeof v === 'number') body = String(Math.round(v * 1e12) / 1e12);
      else if (typeof v === 'boolean') {
        t = 'b';
        body = v ? '1' : '0';
      } else if (v instanceof F.XlError) {
        t = 'e';
        body = esc(v.code);
      } else {
        t = 'str';
        body = esc(String(v));
      }
      const open = (/^<c\b[^>]*?(?=\/?>)/.exec(cx) || ['<c'])[0].replace(/\st="[^"]*"/, '') + (t ? ` t="${t}"` : '');
      const f = (/<f\b[^>]*\/>|<f\b[^>]*>[\s\S]*?<\/f>/.exec(cx) || [''])[0];
      updated += 1;
      return `${open}>${f}${body !== '' ? `<v>${body}</v>` : ''}</c>`;
    });
    pkg.set(sh.file, out);
  }
  return { updated, unsupported };
}

function reEsc(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Ссылка на лист в формуле: 'Имя листа'!A1 или Имя!A1. Перед именем без кавычек — начало или не-буква:
 * \b в JS не работает с кириллицей («Продажи!C9» не находилась, 18.10.2026). Группа 1 — символ перед именем.
 */
function sheetRefRe(name, flags = '') {
  const quoted = reEsc(String(name).replace(/'/g, "''"));
  return new RegExp(`'${quoted}'!|(^|[^\\p{L}\\p{N}_.'])${reEsc(name)}!`, `${flags}u`);
}

/** Переименовать лист и поправить ссылки на него в формулах всех листов. */
function renameSheet(pkg, from, to) {
  const sh = findSheet(pkg, from);
  const clean = String(to || '').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim();
  if (!clean) throw new Error('Нужно новое название листа');
  if (workbookSheets(pkg).some((s) => s.name.toLowerCase() === clean.toLowerCase() && s.name !== sh.name)) throw new Error(`Лист «${clean}» уже есть`);
  // Кавычки — только когда нужны (пробел, знаки, цифра в начале), как пишет сам Excel: Numbers не считает
  // ссылки вида 'Кириллица'!A1 в кавычках (проверено 18.10.2026).
  const needsQuote = /[^\p{L}\p{N}_.]/u.test(clean) || /^\d/.test(clean) || /^[A-Za-z]{1,3}\d+$/.test(clean);
  const newRef = needsQuote ? `'${clean.replace(/'/g, "''")}'!` : `${clean}!`;
  const swap = (str, count) =>
    str.replace(sheetRefRe(sh.name, 'g'), (m, pre) => {
      if (count) changed += 1;
      return `${pre || ''}${newRef}`;
    });
  let changed = 0;
  let wb = pkg.get('xl/workbook.xml').replace(new RegExp(`(<sheet\\b[^>]*\\bname=")${reEsc(esc(sh.name))}(")`), `$1${esc(clean)}$2`);
  // Именованные диапазоны (definedNames) тоже ссылаются на лист.
  wb = wb.replace(/(<definedName\b[^>]*>)([\s\S]*?)(<\/definedName>)/g, (m, a, body, b) => `${a}${esc(swap(unesc(body), false))}${b}`);
  pkg.set('xl/workbook.xml', wb);
  for (const s of workbookSheets(pkg)) {
    const x = pkg.get(s.file);
    if (!x) continue;
    const y = x.replace(/<f(\s[^>]*)?>([\s\S]*?)<\/f>/g, (m, at, body) => `<f${at || ''}>${esc(swap(unesc(body), true))}</f>`);
    if (y !== x) pkg.set(s.file, y);
  }
  if (changed) markRecalc(pkg);
  return { from: sh.name, to: clean, formulasUpdated: changed };
}

/** Удалить лист (только если на него не ссылаются формулы других листов). */
function deleteSheet(pkg, name) {
  const sheets = workbookSheets(pkg);
  const sh = findSheet(pkg, name);
  if (sheets.length <= 1) throw new Error('Это единственный лист книги — его нельзя удалить');
  const needle = sheetRefRe(sh.name);
  const refs = [];
  for (const s of sheets) {
    if (s.name === sh.name) continue;
    // (?:(?!<\/c>)…) — формула ищется только внутри своей ячейки, иначе адрес приписывался соседней.
    for (const m of (pkg.get(s.file) || '').matchAll(/<c\b[^>]*\br="([A-Z]+\d+)"[^>]*>(?:(?!<\/c>)[\s\S])*?<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/g)) {
      if (needle.test(unesc(m[2]))) refs.push(`«${s.name}»!${m[1]}`);
      if (refs.length >= 10) break;
    }
  }
  if (refs.length) throw new Error(`На лист «${sh.name}» ссылаются формулы (${refs.join(', ')}) — удаление их сломает. Ничего не удалено.`);
  pkg.set('xl/workbook.xml', pkg.get('xl/workbook.xml').replace(new RegExp(`<sheet\\b[^>]*r:id="${sh.rid}"[^>]*\/>`), ''));
  pkg.set('xl/_rels/workbook.xml.rels', pkg.get('xl/_rels/workbook.xml.rels').replace(new RegExp(`<Relationship\\b[^>]*Id="${sh.rid}"[^>]*\/>`), ''));
  pkg.set('[Content_Types].xml', pkg.get('[Content_Types].xml').replace(new RegExp(`<Override[^>]*PartName="/${sh.file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*\/>`), ''));
  pkg.remove(sh.file);
  pkg.remove(sh.file.replace(/worksheets\/(sheet\d+\.xml)$/, 'worksheets/_rels/$1.rels'));
  return sh.name;
}

/**
 * Оформление диапазона: жирный/курсив/цвет текста/заливка/формат чисел. Для каждой ячейки берём её стиль
 * и делаем производный (шрифт и заливка копируются), чтобы не задеть остальное оформление книги.
 */
function formatRange(pkg, sheet, range, opts = {}) {
  const sh = findSheet(pkg, sheet);
  let styles = pkg.get('xl/styles.xml');
  if (!styles) throw new Error('В книге нет styles.xml — оформление не поддерживается');
  const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i.exec(String(range || '').replace(/\$/g, '').trim());
  if (!m) throw new Error(`Непонятный диапазон «${range}» — нужен вид A1:H1`);
  const c1 = colToNum(m[1]);
  const r1 = Number(m[2]);
  const c2 = m[3] ? colToNum(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  if ((c2 - c1 + 1) * (r2 - r1 + 1) > 20000) throw new Error('Слишком большой диапазон для оформления (больше 20 000 ячеек)');
  const section = (tag) => new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`);
  const items = (tag, inner) => [...String(inner || '').matchAll(new RegExp(`<${inner === undefined ? tag : tag}\\b[^>]*\\/>|<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'g'))].map((x) => x[0]);
  const fonts = items('font', (section('fonts').exec(styles) || [])[1]);
  const fills = items('fill', (section('fills').exec(styles) || [])[1]);
  const xfs = items('xf', (section('cellXfs').exec(styles) || [])[1]);
  const numFmts = items('numFmt', (section('numFmts').exec(styles) || [])[1] || '');
  const cache = new Map();
  const argb = (hex) => `FF${String(hex).replace('#', '').toUpperCase()}`;
  const NUM = { percent: 10, integer: 3, decimal: 4, date: 14, text: 49 };
  let numFmtId = null;
  if (opts.numberFormat) {
    // «#,##0 ₽» → «#,##0 "₽"»: буквы и знаки валют в формате Excel должны быть в кавычках.
    if (!String(opts.numberFormat).includes('"')) opts = { ...opts, numberFormat: String(opts.numberFormat).replace(/[^\x00-\x7F]+/g, (m) => `"${m}"`) };
    const key = String(opts.numberFormat).toLowerCase();
    if (NUM[key] != null) numFmtId = NUM[key];
    else {
      const existing = numFmts.find((x) => attrs(x).formatCode === opts.numberFormat);
      if (existing) numFmtId = Number(attrs(existing).numFmtId);
      else {
        numFmtId = Math.max(163, ...numFmts.map((x) => Number(attrs(x).numFmtId) || 0)) + 1;
        numFmts.push(`<numFmt numFmtId="${numFmtId}" formatCode="${esc(opts.numberFormat)}"/>`);
      }
    }
  }
  const derive = (s) => {
    if (cache.has(s)) return cache.get(s);
    const base = xfs[s] || xfs[0] || '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>';
    let xf = base;
    const a = attrs(base);
    if (opts.bold != null || opts.italic != null || opts.textColor) {
      let font = fonts[Number(a.fontId || 0)] || '<font><sz val="11"/><name val="Calibri"/></font>';
      font = font.replace(/<font\s*\/>/, '<font></font>');
      if (opts.bold != null) font = font.replace(/<b\s*\/>|<b\b[^>]*\/>/g, '').replace('<font>', opts.bold ? '<font><b/>' : '<font>');
      if (opts.italic != null) font = font.replace(/<i\s*\/>|<i\b[^>]*\/>/g, '').replace(/<font>/, opts.italic ? '<font><i/>' : '<font>');
      if (opts.textColor) font = font.replace(/<color\b[^>]*\/>/g, '').replace('</font>', `<color rgb="${argb(opts.textColor)}"/></font>`);
      fonts.push(font);
      xf = xf.replace(/\sfontId="\d+"/, '').replace(/^<xf\b/, `<xf fontId="${fonts.length - 1}" applyFont="1"`);
    }
    if (opts.background) {
      fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${argb(opts.background)}"/><bgColor indexed="64"/></patternFill></fill>`);
      xf = xf.replace(/\sfillId="\d+"/, '').replace(/^<xf\b/, `<xf fillId="${fills.length - 1}" applyFill="1"`);
    }
    if (numFmtId != null) xf = xf.replace(/\snumFmtId="\d+"/, '').replace(/^<xf\b/, `<xf numFmtId="${numFmtId}" applyNumberFormat="1"`);
    xfs.push(xf);
    cache.set(s, xfs.length - 1);
    return xfs.length - 1;
  };
  let xml = pkg.get(sh.file);
  let touched = 0;
  for (let r = r1; r <= r2; r += 1) {
    for (let c = c1; c <= c2; c += 1) {
      const ref = `${numToCol(c)}${r}`;
      const rows = sheetRows(xml);
      const row = rows.find((x) => x.r === r);
      const cellM = row ? new RegExp(`<c\\b[^>]*\\br="${ref}"[^>]*?(?:\\/>|>[\\s\\S]*?<\\/c>)`).exec(row.xml) : null;
      const s = cellM ? Number((/\ss="(\d+)"/.exec(cellM[0]) || [])[1] || 0) : 0;
      const ns = derive(s);
      if (cellM) {
        const fixed = cellM[0].replace(/\ss="\d+"/, '').replace(/^<c\b/, `<c s="${ns}"`);
        const rowXml = row.xml.slice(0, cellM.index) + fixed + row.xml.slice(cellM.index + cellM[0].length);
        xml = xml.slice(0, row.start) + rowXml + xml.slice(row.end);
      } else {
        xml = setCell(xml, ref, '', { style: String(ns) });
      }
      touched += 1;
    }
  }
  const put = (tag, list) => {
    const block = `<${tag} count="${list.length}">${list.join('')}</${tag}>`;
    if (section(tag).test(styles)) styles = styles.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`), block);
    else if (tag === 'numFmts' && list.length) styles = styles.replace(/(<styleSheet\b[^>]*>)/, `$1${block}`);
  };
  put('numFmts', numFmts);
  put('fonts', fonts);
  put('fills', fills);
  put('cellXfs', xfs);
  pkg.set('xl/styles.xml', styles);
  pkg.set(sh.file, xml);
  return { sheet: sh.name, cells: touched };
}

// ── сохранение ───────────────────────────────────────────────────────────────────────────────

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function freeName(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const ext = path.extname(filePath);
  const base = filePath.slice(0, -ext.length);
  for (let i = 2; i < 100; i += 1) {
    const c = `${base} (${i})${ext}`;
    if (!fs.existsSync(c)) return c;
  }
  return `${base} (${stamp()})${ext}`;
}

/** Проверка, что получился настоящий документ: ZIP читается и главный XML на месте. */
function verify(buf, kind) {
  const entries = readZip(buf);
  const main = kind === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
  const xml = entries.find((e) => e.name === main)?.data.toString('utf8') || '';
  if (!xml || !/<\/(w:document|workbook)>\s*$/.test(xml)) throw new Error('Проверка не прошла: документ получился повреждённым — не сохраняю');
}

/**
 * Записать документ. Перезапись — с резервной копией; если файл занят/только для чтения —
 * сохраняем рядом «<имя> (Schai).docx», а если и папка закрыта — в «Загрузки».
 */
function saveDoc(pkg, kind, { target, original, backupDir, overwrite = true }) {
  const buf = pkg.toBuffer();
  verify(buf, kind);
  return writeWithBackup(buf, { target, original, backupDir, overwrite });
}

/** Готовый файл (например, PDF из PDFKit во временной папке) → на место, с той же копией и запасным путём. */
function saveFile(tmpPath, { target, original, backupDir, overwrite = true }) {
  const buf = fs.readFileSync(tmpPath);
  if (path.extname(target).toLowerCase() === '.pdf' && buf.slice(0, 5).toString() !== '%PDF-') throw new Error('Проверка не прошла: получился не PDF — не сохраняю');
  try {
    return writeWithBackup(buf, { target, original, backupDir, overwrite });
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
  }
}

function writeWithBackup(buf, { target, original, backupDir, overwrite = true }) {
  let dest = target;
  let backup = '';
  if (!overwrite) dest = freeName(target);
  if (original && fs.existsSync(original) && path.resolve(dest) === path.resolve(original) && backupDir) {
    fs.mkdirSync(backupDir, { recursive: true });
    const versionDir = fs.mkdtempSync(path.join(backupDir, `${stamp()}-`));
    backup = path.join(versionDir, path.basename(original));
    fs.copyFileSync(original, backup);
  }
  const tryWrite = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = path.join(path.dirname(file), `.~schai-${process.pid}-${Date.now()}${path.extname(file)}`);
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  };
  try {
    tryWrite(dest);
    return { path: dest, backup, fallback: '' };
  } catch (err) {
    if (!/EACCES|EPERM|EBUSY|EROFS|ETXTBSY/.test(String(err?.code || err?.message))) throw err;
    const ext = path.extname(dest);
    let alt = freeName(`${dest.slice(0, -ext.length)} (Schai)${ext}`);
    try {
      tryWrite(alt);
    } catch {
      alt = freeName(path.join(require('os').homedir(), 'Downloads', `${path.basename(dest, ext)} (Schai)${ext}`));
      tryWrite(alt);
    }
    return { path: alt, backup, fallback: `исходный файл не записать (${err.code || 'занят'}) — сохранено как новый файл` };
  }
}

function kindOf(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.docx' || ext === '.docm') return 'docx';
  if (ext === '.xlsx' || ext === '.xlsm') return 'xlsx';
  return '';
}

module.exports = {
  Pkg,
  kindOf,
  docxInspect,
  docxEdit,
  docxCreate,
  xlsxInspect,
  xlsxEdit,
  xlsxCreate,
  saveDoc,
  saveFile,
  markdownToDocx,
  colToNum,
  numToCol,
  xlsxGrid,
  sheetCells,
  unshareFormulas,
  recalc,
  workbookSheets,
  findSheet,
  renameSheet,
  deleteSheet,
  formatRange,
  excelDate,
};

// ── структура листа: строки/столбцы, сортировка, объединения, ширина, закрепление, фильтр, «умные таблицы» ──

const F_SHEET_ORDER_AFTER_DATA = ['sheetCalcPr', 'sheetProtection', 'protectedRanges', 'scenarios', 'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];

/** Вставить элемент листа на место по схеме OOXML (иначе Excel «восстанавливает» файл). */
function insertSheetElement(xml, tag, elementXml) {
  const idx = F_SHEET_ORDER_AFTER_DATA.indexOf(tag);
  for (const later of F_SHEET_ORDER_AFTER_DATA.slice(idx + 1)) {
    const m = new RegExp(`<${later}\\b`).exec(xml);
    if (m) return xml.slice(0, m.index) + elementXml + xml.slice(m.index);
  }
  return xml.replace('</worksheet>', `${elementXml}</worksheet>`);
}

function sheetTables(pkg, sh) {
  const relsPath = sh.file.replace(/worksheets\/(sheet\d+\.xml)$/, 'worksheets/_rels/$1.rels');
  const rels = pkg.get(relsPath) || '';
  const out = [];
  for (const m of (pkg.get(sh.file) || '').matchAll(/<tablePart\b[^>]*r:id="([^"]+)"/g)) {
    const rel = new RegExp(`<Relationship\\b[^>]*Id="${m[1]}"[^>]*>`).exec(rels);
    if (!rel) continue;
    const target = attrs(rel[0]).Target || '';
    const file = target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join('xl/worksheets', target));
    if (pkg.has(file)) out.push(file);
  }
  return out;
}

/** «Умная таблица» Excel прямо над добавленными строками — растягиваем её до lastRow. */
function extendTables(pkg, sheetName, fromRow, lastRow) {
  const sh = findSheet(pkg, sheetName);
  const done = [];
  for (const file of sheetTables(pkg, sh)) {
    const xml = pkg.get(file);
    const ref = (/<table\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/.exec(xml) || []).slice(1);
    if (!ref.length) continue;
    if (Number(ref[3]) !== fromRow - 1) continue;
    const nref = `${ref[0]}${ref[1]}:${ref[2]}${lastRow}`;
    pkg.set(file, xml.replace(/(<table\b[^>]*\bref=")[^"]+"/, `$1${nref}"`).replace(/(<autoFilter\b[^>]*\bref=")[^"]+"/, `$1${nref}"`));
    done.push(`«умная таблица» ${(attrs((/<table\b[^>]*>/.exec(xml) || [''])[0]).displayName) || ''} растянута до ${nref}`);
  }
  return done;
}

/** Вставка/удаление строк или столбцов со сдвигом всего, что на них ссылается. */
function shiftStructure(pkg, sheetName, axis, at, count) {
  const F = require('./xlsx-formula');
  const target = findSheet(pkg, sheetName);
  const sheets = workbookSheets(pkg);
  for (const s of sheets) unshareFormulas(pkg, s);
  const n = Math.abs(count);
  const del = count < 0;
  const end = at + n - 1;
  const opts = { targetSheet: target.name, axis, at, count };
  const moveIdx = (v) => (del ? (v > end ? v - n : v >= at ? null : v) : v >= at ? v + n : v);
  // 1. Ячейки и строки целевого листа.
  let xml = pkg.get(target.file);
  if (axis === 'row') {
    xml = xml.replace(/<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g, (rx) => {
      const r = Number(attrs((/^<row\b[^>]*>/.exec(rx) || [''])[0]).r);
      const nr = moveIdx(r);
      if (nr === null) return '';
      if (nr === r) return rx;
      return rx.replace(/^(<row\b[^>]*\br=")\d+"/, `$1${nr}"`).replace(/(<c\b[^>]*\br="[A-Z]+)\d+"/g, `$1${nr}"`);
    });
  } else {
    xml = xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cx) => {
      const m = /\br="([A-Z]+)(\d+)"/.exec(cx);
      if (!m) return cx;
      const nc = moveIdx(colToNum(m[1]));
      if (nc === null) return '';
      return nc === colToNum(m[1]) ? cx : cx.replace(/\br="[A-Z]+(\d+)"/, `r="${numToCol(nc)}$1"`);
    });
    xml = xml.replace(/\sspans="[^"]*"/g, '');
    // Ширины/скрытие столбцов (<col min max>) сдвигаем вместе со столбцами.
    xml = xml.replace(/<col\b[^>]*\/>/g, (cx) => {
      const a = attrs(cx);
      let mn = Number(a.min);
      let mx = Number(a.max);
      if (del) {
        if (mn >= at && mx <= end) return '';
        mn = mn > end ? mn - n : mn >= at ? at : mn;
        mx = mx > end ? mx - n : mx >= at ? at - 1 : mx;
        if (mx < mn) return '';
      } else {
        if (mn >= at) mn += n;
        if (mx >= at) mx += n;
      }
      return cx.replace(/\bmin="\d+"/, `min="${mn}"`).replace(/\bmax="\d+"/, `max="${mx}"`);
    });
  }
  // 2. Области на листе: объединения, условное форматирование, проверка данных, ссылки, фильтр.
  xml = xml
    .replace(/(<mergeCell\b[^>]*\bref=")([^"]+)"\s*\/>/g, (m, a, ref) => {
      const r = F.shiftArea(ref, opts);
      return r ? `${a}${r}"/>` : '';
    })
    .replace(/(<(?:conditionalFormatting|dataValidation)\b[^>]*\bsqref=")([^"]+)"/g, (m, a, ref) => `${a}${F.shiftArea(ref, opts) || 'A1'}"`)
    .replace(/(<hyperlink\b[^>]*\bref=")([^"]+)"/g, (m, a, ref) => `${a}${F.shiftArea(ref, opts) || 'A1'}"`)
    .replace(/(<autoFilter\b[^>]*\bref=")([^"]+)"/g, (m, a, ref) => `${a}${F.shiftArea(ref, opts) || 'A1'}"`);
  xml = xml.replace(/<mergeCells\b[^>]*>\s*<\/mergeCells>/, '').replace(/<mergeCells count="\d+">/, () => `<mergeCells count="${(xml.match(/<mergeCell\b/g) || []).length}">`);
  pkg.set(target.file, xml);
  // 3. Формулы всех листов.
  for (const s of sheets) {
    const sx = pkg.get(s.file);
    pkg.set(
      s.file,
      sx.replace(/<f\b([^>]*)>([\s\S]*?)<\/f>/g, (m, at2, body) => `<f${at2}>${esc(F.shiftForStructure(unesc(body), { ...opts, thisSheet: s.name }))}</f>`)
    );
  }
  // 4. «Умные таблицы» листа и именованные диапазоны книги.
  for (const file of sheetTables(pkg, target)) {
    const tx = pkg.get(file);
    pkg.set(file, tx.replace(/(\bref=")([^"]+)"/g, (m, a, ref) => `${a}${F.shiftArea(ref, opts) || ref}"`));
  }
  const wb = pkg.get('xl/workbook.xml');
  pkg.set('xl/workbook.xml', wb.replace(/(<definedName\b[^>]*>)([\s\S]*?)(<\/definedName>)/g, (m, a, body, b) => `${a}${esc(F.shiftForStructure(unesc(body), { ...opts, thisSheet: null }))}${b}`));
  pkg.set(target.file, updateDimension(pkg.get(target.file)));
  markRecalc(pkg);
}

/** Переставить строки диапазона по столбцу (формулы в строках сдвигаются вместе со строкой). */
function sortRange(pkg, sheetName, range, { by, dir = 'asc', header = false } = {}) {
  const F = require('./xlsx-formula');
  const sh = findSheet(pkg, sheetName);
  unshareFormulas(pkg, sh);
  const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i.exec(String(range || '').replace(/\$/g, ''));
  if (!m) throw new Error('sort: диапазон вида A2:F100');
  const c1 = colToNum(m[1]);
  const c2 = colToNum(m[3]);
  const r1 = Number(m[2]) + (header ? 1 : 0);
  const r2 = Number(m[4]);
  const keyCol = /^[A-Z]{1,3}$/i.test(String(by)) ? colToNum(by) : null;
  if (!keyCol || keyCol < c1 || keyCol > c2) throw new Error('sort: by — буква столбца внутри диапазона');
  const { cells } = sheetCells(pkg, sh, sharedStrings(pkg));
  let xml = pkg.get(sh.file);
  // Сырые XML ячеек диапазона по строкам.
  const rawByRow = new Map();
  xml = xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cx) => {
    const rm = /\br="([A-Z]+)(\d+)"/.exec(cx);
    if (!rm) return cx;
    const r = Number(rm[2]);
    const c = colToNum(rm[1]);
    if (r < r1 || r > r2 || c < c1 || c > c2) return cx;
    if (!rawByRow.has(r)) rawByRow.set(r, []);
    rawByRow.get(r).push({ c, xml: cx });
    return '';
  });
  const rows = [];
  for (let r = r1; r <= r2; r += 1) {
    const v = cells.get(`${r},${keyCol}`)?.value;
    rows.push({ r, key: v === null || v === undefined || v === '' ? null : v });
  }
  const sign = String(dir).toLowerCase() === 'desc' ? -1 : 1;
  rows.sort((a, b) => {
    if (a.key === null) return b.key === null ? a.r - b.r : 1;
    if (b.key === null) return -1;
    if (typeof a.key === 'number' && typeof b.key === 'number') return (a.key - b.key) * sign || a.r - b.r;
    return String(a.key).localeCompare(String(b.key), 'ru') * sign || a.r - b.r;
  });
  rows.forEach((row, i) => {
    const nr = r1 + i;
    for (const cell of rawByRow.get(row.r) || []) {
      let cx = cell.xml.replace(/\br="([A-Z]+)\d+"/, `r="$1${nr}"`);
      cx = cx.replace(/<f\b([^>]*)>([\s\S]*?)<\/f>/, (mm, a, body) => `<f${a}>${esc(F.translate(unesc(body), nr - row.r, 0))}</f>`);
      xml = insertRawCell(xml, nr, cell.c, cx);
    }
  });
  pkg.set(sh.file, xml);
  markRecalc(pkg);
  return rows.length;
}

function insertRawCell(xml, row, col, cellXml) {
  if (/<sheetData\/>/.test(xml)) xml = xml.replace('<sheetData/>', '<sheetData></sheetData>');
  const rows = sheetRows(xml);
  let target = rows.find((r) => r.r === row);
  if (!target) {
    const next = rows.find((r) => r.r > row);
    const at = next ? next.start : xml.indexOf('</sheetData>');
    xml = `${xml.slice(0, at)}<row r="${row}"></row>${xml.slice(at)}`;
    target = sheetRows(xml).find((r) => r.r === row);
  }
  let rowXml = target.xml.replace(/^<row\b([^>]*)\/>$/, '<row$1></row>').replace(/\sspans="[^"]*"/, '');
  const after = [...rowXml.matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"/g)].find((mm) => colToNum(mm[1]) > col);
  const at = after ? after.index : rowXml.lastIndexOf('</row>');
  rowXml = rowXml.slice(0, at) + cellXml + rowXml.slice(at);
  return xml.slice(0, target.start) + rowXml + xml.slice(target.end);
}

function setMerge(pkg, sheetName, range, merge) {
  const sh = findSheet(pkg, sheetName);
  const ref = String(range || '').replace(/\$/g, '').toUpperCase();
  if (!/^[A-Z]+\d+:[A-Z]+\d+$/.test(ref)) throw new Error('merge: диапазон вида A1:D1');
  let xml = pkg.get(sh.file);
  xml = xml.replace(new RegExp(`<mergeCell\\b[^>]*ref="${ref}"[^>]*\\/>`), '');
  if (merge) {
    if (/<mergeCells\b/.test(xml)) xml = xml.replace(/<\/mergeCells>/, `<mergeCell ref="${ref}"/></mergeCells>`);
    else xml = insertSheetElement(xml, 'mergeCells', `<mergeCells count="1"><mergeCell ref="${ref}"/></mergeCells>`);
  }
  const cnt = (xml.match(/<mergeCell\b/g) || []).length;
  xml = cnt ? xml.replace(/<mergeCells count="\d+"/, `<mergeCells count="${cnt}"`) : xml.replace(/<mergeCells\b[^>]*>\s*<\/mergeCells>/, '');
  pkg.set(sh.file, xml);
}

function setColWidth(pkg, sheetName, colsSpec, width) {
  const sh = findSheet(pkg, sheetName);
  const m = /^([A-Z]+)(?::([A-Z]+))?$/i.exec(String(colsSpec || '').trim());
  if (!m) throw new Error('col_width: cols вида B или A:D');
  const mn = colToNum(m[1]);
  const mx = m[2] ? colToNum(m[2]) : mn;
  const w = Math.max(1, Math.min(255, Number(width) || 15));
  let xml = pkg.get(sh.file);
  const colXml = `<col min="${mn}" max="${mx}" width="${w}" customWidth="1"/>`;
  if (/<cols>/.test(xml)) {
    xml = xml.replace(/<cols>([\s\S]*?)<\/cols>/, (all, inner) => {
      const kept = [...inner.matchAll(/<col\b[^>]*\/>/g)].map((x) => x[0]).filter((c) => {
        const a = attrs(c);
        return Number(a.max) < mn || Number(a.min) > mx;
      });
      return `<cols>${[...kept, colXml].sort((a, b) => Number(attrs(a).min) - Number(attrs(b).min)).join('')}</cols>`;
    });
  } else xml = xml.replace(/<sheetData\b/, `<cols>${colXml}</cols><sheetData`);
  pkg.set(sh.file, xml);
}

function setFreeze(pkg, sheetName, cell) {
  const sh = findSheet(pkg, sheetName);
  let xml = pkg.get(sh.file);
  xml = xml.replace(/<pane\b[^>]*\/>/g, '');
  if (cell) {
    const m = /^([A-Z]+)(\d+)$/i.exec(String(cell).trim());
    if (!m) throw new Error('freeze: ячейка вида B2 (закрепить строки выше и столбцы левее)');
    const xs = colToNum(m[1]) - 1;
    const ys = Number(m[2]) - 1;
    const pane = `<pane${xs ? ` xSplit="${xs}"` : ''}${ys ? ` ySplit="${ys}"` : ''} topLeftCell="${m[1].toUpperCase()}${m[2]}" activePane="${xs && ys ? 'bottomRight' : ys ? 'bottomLeft' : 'topRight'}" state="frozen"/>`;
    if (/<sheetView\b[^>]*\/>/.test(xml)) xml = xml.replace(/<sheetView\b([^>]*)\/>/, `<sheetView$1>${pane}</sheetView>`);
    else if (/<sheetView\b[^>]*>/.test(xml)) xml = xml.replace(/(<sheetView\b[^>]*>)/, `$1${pane}`);
    else {
      const views = `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`;
      xml = /<dimension\b[^>]*\/>/.test(xml) ? xml.replace(/(<dimension\b[^>]*\/>)/, `$1${views}`) : xml.replace(/(<sheetFormatPr|<cols>|<sheetData)/, `${views}$1`);
    }
  }
  pkg.set(sh.file, xml);
}

function setAutoFilter(pkg, sheetName, range) {
  const sh = findSheet(pkg, sheetName);
  let xml = pkg.get(sh.file).replace(/<autoFilter\b[^>]*\/>|<autoFilter\b[^>]*>[\s\S]*?<\/autoFilter>/, '');
  if (range) {
    const ref = String(range).replace(/\$/g, '').toUpperCase();
    if (!/^[A-Z]+\d+:[A-Z]+\d+$/.test(ref)) throw new Error('filter: диапазон вида A1:F100 (шапка — первая строка)');
    xml = insertSheetElement(xml, 'autoFilter', `<autoFilter ref="${ref}"/>`);
  }
  pkg.set(sh.file, xml);
}

/** Одна операция структуры листа. op: insert_rows|delete_rows|insert_cols|delete_cols|sort|merge|unmerge|col_width|freeze|unfreeze|filter|unfilter. */
function structureEdit(pkg, sheetName, op = {}) {
  const sh = findSheet(pkg, sheetName);
  const kind = String(op.action || op.op || '').toLowerCase();
  const cnt = Math.max(1, Math.min(10000, Number(op.count) || 1));
  let msg;
  if (kind === 'insert_rows' || kind === 'delete_rows') {
    const at = Number(op.at || op.row);
    if (!(at >= 1)) throw new Error(`${kind}: at — номер строки`);
    shiftStructure(pkg, sh.name, 'row', at, kind === 'insert_rows' ? cnt : -cnt);
    msg = kind === 'insert_rows' ? `вставлено строк: ${cnt} перед строкой ${at}` : `удалены строки ${at}–${at + cnt - 1}`;
  } else if (kind === 'insert_cols' || kind === 'delete_cols') {
    const at = /^[A-Z]{1,3}$/i.test(String(op.at || op.col)) ? colToNum(op.at || op.col) : Number(op.at);
    if (!(at >= 1)) throw new Error(`${kind}: at — буква столбца`);
    shiftStructure(pkg, sh.name, 'col', at, kind === 'insert_cols' ? cnt : -cnt);
    msg = kind === 'insert_cols' ? `вставлено столбцов: ${cnt} перед ${numToCol(at)}` : `удалены столбцы ${numToCol(at)}–${numToCol(at + cnt - 1)}`;
  } else if (kind === 'sort') {
    const n = sortRange(pkg, sh.name, op.range, { by: op.by, dir: op.dir, header: !!op.header });
    msg = `отсортировано строк: ${n} по столбцу ${String(op.by).toUpperCase()} (${String(op.dir || 'asc').toLowerCase() === 'desc' ? 'по убыванию' : 'по возрастанию'})`;
  } else if (kind === 'merge' || kind === 'unmerge') {
    setMerge(pkg, sh.name, op.range, kind === 'merge');
    msg = `${kind === 'merge' ? 'объединены' : 'разъединены'} ячейки ${op.range}`;
  } else if (kind === 'col_width') {
    setColWidth(pkg, sh.name, op.cols || op.range, op.width);
    msg = `ширина столбцов ${op.cols || op.range} = ${op.width}`;
  } else if (kind === 'freeze' || kind === 'unfreeze') {
    setFreeze(pkg, sh.name, kind === 'freeze' ? op.cell || 'A2' : null);
    msg = kind === 'freeze' ? `закреплено выше/левее ${op.cell || 'A2'}` : 'закрепление снято';
  } else if (kind === 'filter' || kind === 'unfilter') {
    setAutoFilter(pkg, sh.name, kind === 'filter' ? op.range : null);
    msg = kind === 'filter' ? `автофильтр на ${op.range}` : 'автофильтр снят';
  } else {
    throw new Error('action: insert_rows | delete_rows | insert_cols | delete_cols | sort | merge | unmerge | col_width | freeze | unfreeze | filter | unfilter');
  }
  const rc = recalc(pkg);
  return `«${sh.name}»: ${msg}${rc.updated ? `; пересчитано формул: ${rc.updated}` : ''}${rc.unsupported.length ? `; не пересчитал сам: ${rc.unsupported.length}` : ''}`;
}

module.exports.structureEdit = structureEdit;
module.exports.extendTables = extendTables;
module.exports.sheetTables = sheetTables;
Object.assign(module.exports, { esc, unesc, attrs, docxParagraphs, paragraphText, stylesIn, runXml, inlineRuns, paraXml, tableXml, bodyEndIndex, pickParagraph, rewriteParagraph, replaceInXml });
