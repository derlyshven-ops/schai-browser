'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const DOC_EXT = new Set([
  '.xlsx',
  '.xls',
  '.csv',
  '.tsv',
  '.docx',
  '.doc',
  '.pdf',
  '.json',
  '.md',
  '.txt',
  '.html',
  '.htm',
  '.xml',
  '.yaml',
  '.yml',
  // Через textutil / Quick Look macOS (17.10.2026): презентации, Pages/Keynote/Numbers, RTF, ODF, EPUB.
  '.pptx',
  '.ppt',
  '.key',
  '.pages',
  '.numbers',
  '.rtf',
  '.rtfd',
  '.odt',
  '.ods',
  '.odp',
  '.epub',
  '.xlsm',
]);

// Форматы, которые читаем не своим разбором, а инструментами macOS (файл в память не грузим).
const RICH_DOC = new Set(['.pptx', '.ppt', '.key', '.pages', '.numbers', '.rtf', '.rtfd', '.odt', '.ods', '.odp', '.epub']);
const TEXTUTIL_EXT = new Set(['.rtf', '.rtfd', '.odt', '.doc', '.docx', '.wordml', '.webarchive']);

const BINARY_DOC = new Set(['.xlsx', '.xls', '.xlsm', '.docx', '.doc', '.pdf', ...RICH_DOC]);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.heif', '.tif', '.tiff', '.avif']);
// Модели принимают только эти форматы фото — остальное конвертируем в JPEG через sips.
const VISION_NATIVE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

function isImagePath(filePath) {
  return IMAGE_EXT.has(path.extname(String(filePath || '')).toLowerCase());
}

function isDocumentPath(filePath) {
  return DOC_EXT.has(path.extname(String(filePath || '')).toLowerCase());
}

function looksBinary(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return false;
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  let nul = 0;
  for (const b of sample) if (b === 0) nul += 1;
  return nul > 0;
}

function psQuote(value) {
  return `'${String(value || '').replace(/'/g, "''")}'`;
}

function unzipEntry(filePath, entry) {
  if (process.platform === 'win32') {
    const out = path.join(os.tmpdir(), `schai-zip-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const script = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `$z = [System.IO.Compression.ZipFile]::OpenRead(${psQuote(filePath)})`,
      'try {',
      `  $e = $z.GetEntry(${psQuote(entry)})`,
      '  if ($null -eq $e) { exit 2 }',
      `  $fs = [System.IO.File]::Create(${psQuote(out)})`,
      '  $s = $e.Open()',
      '  $s.CopyTo($fs)',
      '  $s.Dispose(); $fs.Dispose()',
      '} finally { $z.Dispose() }',
    ].join('\n');
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
        stdio: 'ignore',
        windowsHide: true,
      });
      const buf = fs.readFileSync(out);
      return buf.length ? buf : null;
    } catch {
      return null;
    } finally {
      try {
        fs.unlinkSync(out);
      } catch {
        /* ignore */
      }
    }
  }
  try {
    return execFileSync('unzip', ['-p', filePath, entry], {
      maxBuffer: 12 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function pdfUnescape(value) {
  return String(value || '')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\(.)/g, '$1');
}

function textFromPdfContent(text) {
  const parts = [];
  const tj = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  let match;
  while ((match = tj.exec(text))) parts.push(pdfUnescape(match[1]));
  const arrays = /\[([\s\S]*?)\]\s*TJ/g;
  while ((match = arrays.exec(text))) {
    const strings = match[1].match(/\((?:\\.|[^\\)])*\)/g) || [];
    const line = strings.map((item) => pdfUnescape(item.slice(1, -1))).join('');
    if (line.trim()) parts.push(line);
  }
  return parts.join(' ').replace(/[ \t]{2,}/g, ' ').trim();
}

let lastPdfjsError = '';

/** Путь к pdfjs: внутри app.asar ESM не импортируется, берём распакованную копию. */
function pdfjsEntry() {
  const pkg = require.resolve('pdfjs-dist/package.json');
  const base = path.dirname(pkg).replace(/app\.asar([\/\\])/, 'app.asar.unpacked$1');
  return path.join(base, 'legacy', 'build', 'pdf.mjs');
}

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    const { pathToFileURL } = require('url');
    pdfjsPromise = import(pathToFileURL(pdfjsEntry()).href);
  }
  return pdfjsPromise;
}

/** Текст PDF через pdfjs (до 60 страниц / 60 000 символов), с переносами строк по строкам документа. */
async function extractPdfTextPdfjs(buf, { maxPages = 60, maxChars = 60000 } = {}) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), disableWorker: true, isEvalSupported: false, useSystemFonts: true }).promise;
  const pages = [];
  try {
    const n = Math.min(doc.numPages, maxPages);
    for (let i = 1; i <= n; i += 1) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      let line = '';
      const lines = [];
      for (const it of tc.items) {
        const str = typeof it.str === 'string' ? it.str : '';
        if (str) line += (line && !line.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
        if (it.hasEOL) {
          lines.push(line);
          line = '';
        }
      }
      if (line) lines.push(line);
      const text = lines.map((l) => l.replace(/[ \t]{2,}/g, ' ').trim()).filter(Boolean).join('\n');
      if (text) pages.push(text);
      if (pages.join('\n').length > maxChars) break;
    }
  } finally {
    try {
      await doc.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  return pages.join('\n\n').slice(0, maxChars);
}

function extractPdfText(buf) {
  const latin = buf.toString('latin1');
  const out = [];
  const re = /stream\r?\n/g;
  let match;
  let guard = 0;
  while ((match = re.exec(latin)) && guard < 400) {
    guard += 1;
    const start = match.index + match[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    let data = Buffer.from(latin.slice(start, end).replace(/\r?\n$/, ''), 'latin1');
    const header = latin.slice(Math.max(0, match.index - 300), match.index);
    if (/FlateDecode/.test(header)) {
      try {
        data = zlib.inflateSync(data);
      } catch {
        try {
          data = zlib.unzipSync(data);
        } catch {
          continue;
        }
      }
    }
    const piece = textFromPdfContent(data.toString('latin1'));
    if (piece) out.push(piece);
    if (out.join('\n').length > 20000) break;
  }
  return out.join('\n').slice(0, 20000);
}

function xmlText(xml) {
  return String(xml || '')
    .replace(/<w:tab[^/]*\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseSharedStrings(xml) {
  const out = [];
  const parts = String(xml || '').split(/<\/si>/);
  for (const part of parts) {
    const texts = [...part.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) =>
      m[1]
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
    );
    if (texts.length) out.push(texts.join(''));
  }
  return out;
}

function readXlsxFromZip(filePath, opts = {}) {
  const maxRows = Number(opts.maxRows) > 0 ? Number(opts.maxRows) : 200;
  const sharedXml = unzipEntry(filePath, 'xl/sharedStrings.xml');
  const strings = sharedXml ? parseSharedStrings(sharedXml.toString('utf8')) : [];
  let sheetXml =
    unzipEntry(filePath, 'xl/worksheets/sheet1.xml') ||
    unzipEntry(filePath, 'xl/worksheets/sheet.xml');
  if (!sheetXml) throw new Error('Не удалось прочитать лист Excel');
  const xml = sheetXml.toString('utf8');
  const rows = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(xml)) && rows.length < maxRows) {
    const rowCells = [];
    const cellRe = /<c[^>]* r="([A-Z]+)(\d+)"[^>]*(?: t="s")?[^>]*>([\s\S]*?)<\/c>/g;
    let cellMatch;
    const byCol = {};
    while ((cellMatch = cellRe.exec(rowMatch[1]))) {
      const col = cellMatch[1];
      const inner = cellMatch[3];
      const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
      let val = vMatch ? vMatch[1] : xmlText(inner);
      if (cellMatch[0].includes(' t="s"') && /^\d+$/.test(val)) {
        val = strings[Number(val)] || val;
      }
      byCol[col] = val;
    }
    const cols = Object.keys(byCol).sort(
      (a, b) => a.length - b.length || a.localeCompare(b)
    );
    for (const c of cols) rowCells.push(byCol[c]);
    if (rowCells.length) rows.push(rowCells);
  }
  return {
    kind: 'xlsx',
    sheet: opts.sheet || 'sheet1',
    rows,
    preview: rows.map((r) => r.join('\t')).join('\n').slice(0, 20000),
    rowCount: rows.length,
  };
}

function readXlsxBuffer(buf, opts = {}, fileHint = 'file.xlsx') {
  const maxRows = Number(opts.maxRows) > 0 ? Number(opts.maxRows) : 200;
  let XLSX;
  try {
    XLSX = require('xlsx');
  } catch {
    XLSX = null;
  }
  if (XLSX) {
    const wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
    const sheetName = opts.sheet || wb.SheetNames[0];
    const sheet = wb.Sheets[sheetName];
    if (!sheet) throw new Error(`Лист не найден: ${sheetName}`);
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }).slice(0, maxRows);
    return {
      kind: 'xlsx',
      sheet: sheetName,
      sheets: wb.SheetNames,
      rows,
      preview: rows.map((r) => r.join('\t')).join('\n').slice(0, 20000),
      rowCount: rows.length,
    };
  }
  const tmp = path.join(require('os').tmpdir(), `schai-xlsx-${Date.now()}${path.extname(fileHint) || '.xlsx'}`);
  fs.writeFileSync(tmp, buf);
  try {
    return readXlsxFromZip(tmp, opts);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

function readDocxBuffer(buf) {
  const tmp = path.join(require('os').tmpdir(), `schai-docx-${Date.now()}.docx`);
  fs.writeFileSync(tmp, buf);
  try {
    const xml = unzipEntry(tmp, 'word/document.xml');
    if (!xml) throw new Error('Не удалось прочитать DOCX');
    return { kind: 'docx', text: xmlText(xml.toString('utf8')).slice(0, 20000) };
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

function parseDelimited(text, sep) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.length);
  const rows = lines.slice(0, 200).map((line) => line.split(sep));
  return {
    kind: sep === '\t' ? 'tsv' : 'csv',
    rows,
    preview: rows.map((r) => r.join('\t')).join('\n').slice(0, 20000),
    rowCount: rows.length,
  };
}

function readDocumentFromBuffer(buf, filePath, opts = {}) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.xlsx' || ext === '.xls') return readXlsxBuffer(buf, opts, filePath);
  if (ext === '.docx' || ext === '.doc') return readDocxBuffer(buf);
  if (ext === '.pdf') {
    // Синхронный путь — старый разбор потоков; readDocumentFile читает PDF через pdfjs.
    const text = extractPdfText(buf);
    return { kind: 'pdf', text, preview: text };
  }
  if (ext === '.csv') return parseDelimited(buf.toString('utf8'), ',');
  if (ext === '.tsv') return parseDelimited(buf.toString('utf8'), '\t');
  if (ext === '.json') {
    const raw = buf.toString('utf8');
    try {
      const parsed = JSON.parse(raw);
      const preview = JSON.stringify(parsed, null, 2).slice(0, 20000);
      return { kind: 'json', preview, parsed: typeof parsed };
    } catch (_) {
      // JSON с комментариями и висячими запятыми (настройки Cursor/VS Code) — отдаём как есть,
      // иначе агент не мог прочитать settings.json Cursor (15.10.2026).
      return { kind: 'json', preview: raw.slice(0, 20000), text: raw.slice(0, 20000), jsonc: true };
    }
  }
  const text = buf.toString('utf8').slice(0, 20000);
  return { kind: ext.slice(1) || 'text', preview: text, text };
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|title)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|section|table)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Текст слайдов PPTX своим разбором (работает и без macOS). */
function readPptxText(filePath) {
  let list = '';
  try {
    list = execFileSync('unzip', ['-Z1', filePath], { maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
  } catch {
    return '';
  }
  const slides = list
    .split(/\r?\n/)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  const out = [];
  slides.forEach((entry, i) => {
    const xml = unzipEntry(filePath, entry);
    if (!xml) return;
    const text = String(xml.toString('utf8'))
      .replace(/<\/a:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/\n{2,}/g, '\n')
      .trim();
    out.push(`--- Слайд ${i + 1} ---\n${text}`);
  });
  return out.join('\n\n');
}

/**
 * Любой «богатый» или незнакомый формат: textutil (RTF/ODT/DOC), разбор PPTX, иначе Quick Look macOS
 * (тот же просмотр, что по пробелу в Finder) → текст. Пустая строка — прочитать не удалось.
 */
async function readRichText(resolved) {
  const ext = path.extname(resolved).toLowerCase();
  if (process.platform === 'darwin' && TEXTUTIL_EXT.has(ext)) {
    try {
      const text = execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', resolved], {
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 20000,
      }).toString('utf8');
      if (text.trim()) return text;
    } catch {
      /* дальше Quick Look */
    }
  }
  if (ext === '.pptx') {
    const text = readPptxText(resolved);
    if (text.trim()) return text;
  }
  if (process.platform === 'darwin') {
    try {
      const ql = await require('./file-preview').quickLookText(resolved);
      if (ql.trim()) return ql;
    } catch {
      /* ignore */
    }
  }
  return '';
}

async function readDocumentFile(filePath, opts = {}) {
  const resolved = path.resolve(String(filePath || ''));
  const stat = await fs.promises.stat(resolved);
  const extLower = path.extname(resolved).toLowerCase();
  if (RICH_DOC.has(extLower) || extLower === '.doc') {
    if (stat.size > 200 * 1024 * 1024) throw new Error('Файл > 200 МБ');
    const text = (await readRichText(resolved)).slice(0, 200000);
    if (!text.trim()) throw new Error('Не удалось извлечь текст из файла этого формата.');
    return { path: resolved, kind: extLower.slice(1), text, preview: text.slice(0, 60000), size: stat.size };
  }
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : 8 * 1024 * 1024;
  if (stat.size > maxBytes) throw new Error(`Файл > ${Math.round(maxBytes / 1024 / 1024)} МБ`);
  const buf = await fs.promises.readFile(resolved);
  if (!BINARY_DOC.has(path.extname(resolved).toLowerCase()) && !looksBinary(buf)) {
    const text = buf.toString('utf8').slice(0, 20000);
    return { path: resolved, ...readDocumentFromBuffer(buf, resolved, opts), size: stat.size };
  }
  if (path.extname(resolved).toLowerCase() === '.pdf') {
    // pdfjs читает кириллицу и встроенные шрифты; старый разбор потоков — запасной.
    let text = '';
    try {
      text = await extractPdfTextPdfjs(buf);
    } catch (err) {
      lastPdfjsError = String(err?.message || err);
      text = '';
    }
    if (!text.trim()) text = extractPdfText(buf);
    return { path: resolved, kind: 'pdf', text, preview: text, size: stat.size, pdfjsError: text ? undefined : lastPdfjsError };
  }
  const doc = readDocumentFromBuffer(buf, resolved, opts);
  return { path: resolved, ...doc, size: stat.size };
}

const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

async function readImageBase64(filePath, maxBytes = 4 * 1024 * 1024) {
  const resolved = path.resolve(String(filePath || ''));
  const stat = await fs.promises.stat(resolved);
  const ext = path.extname(resolved).toLowerCase();
  // HEIC/TIFF/BMP или слишком большое фото — на macOS ужимаем в JPEG (длинная сторона 2560),
  // вместо ошибки «Фото больше 4 МБ».
  // Больше 1,5 МБ тоже ужимаем: модели хватает 2560 px, а сырой скриншот на 3–4 МБ — дольше и дороже
  // (и не пролезал в лимит тестового dev.schai.ru, 17.10.2026).
  if ((stat.size > Math.min(maxBytes, 1.5 * 1024 * 1024) || !VISION_NATIVE.has(ext)) && process.platform === 'darwin') {
    const out = path.join(os.tmpdir(), `schai-img-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.jpg`);
    try {
      execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', '2560', resolved, '--out', out], {
        stdio: 'ignore',
        timeout: 30000,
      });
      const buf = await fs.promises.readFile(out);
      if (buf.length && buf.length <= Math.max(maxBytes, 8 * 1024 * 1024)) {
        return { base64: buf.toString('base64'), size: stat.size, mime: 'image/jpeg', converted: true };
      }
    } catch {
      /* ниже — обычная ошибка */
    } finally {
      try {
        fs.unlinkSync(out);
      } catch {
        /* ignore */
      }
    }
  }
  if (stat.size > maxBytes) {
    return { error: `Фото больше ${Math.round(maxBytes / 1024 / 1024)} МБ`, size: stat.size };
  }
  const buf = await fs.promises.readFile(resolved);
  return { base64: buf.toString('base64'), size: stat.size, mime: IMAGE_MIME[ext] || 'image/png' };
}

module.exports = {
  DOC_EXT,
  BINARY_DOC,
  IMAGE_EXT,
  isDocumentPath,
  isImagePath,
  looksBinary,
  readDocumentFile,
  readDocumentFromBuffer,
  readImageBase64,
  readRichText,
  htmlToText,
  RICH_DOC,
  extractPdfTextPdfjs,
};
