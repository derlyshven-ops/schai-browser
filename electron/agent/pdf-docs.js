'use strict';

// Правка и создание PDF для агента (18.10.2026), на встроенном в macOS PDFKit (через osascript -l JavaScript —
// ничего ставить не нужно). Новые страницы из текста: в приложении — печать HTML движком Chromium
// (как «Сохранить в PDF»), вне Electron (тестовый стенд) — вёрстка NSTextView.
// Текст внутри существующих страниц PDF не редактируется (это не текстовый формат) — можно наложить
// надпись поверх, дописать/вставить/удалить/повернуть страницы, склеить файлы.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function runJxa(script, spec, timeoutMs = 60000) {
  if (process.platform !== 'darwin') return Promise.reject(new Error('Правка PDF пока работает только на macOS'));
  const specPath = path.join(os.tmpdir(), `schai-pdf-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  fs.writeFileSync(specPath, JSON.stringify(spec));
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, specPath], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      try {
        fs.unlinkSync(specPath);
      } catch {
        /* ignore */
      }
      if (err) return reject(new Error(String(stderr || err.message).replace(/^.*execution error: /s, '').trim().slice(0, 400)));
      try {
        const out = JSON.parse(String(stdout).trim() || '{}');
        if (out.error) reject(new Error(out.error));
        else resolve(out);
      } catch {
        reject(new Error(`PDFKit ответил не JSON: ${String(stdout).slice(0, 200)}`));
      }
    });
  });
}

// Один скрипт PDFKit на все операции: читает spec.json, выполняет, пишет результат.
const JXA = String.raw`
ObjC.import('PDFKit'); ObjC.import('AppKit'); ObjC.import('Foundation');
function readJson(p) { return JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null))); }
function openDoc(p) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(p)); if (!d || d.isNil()) throw new Error('Не открыть PDF: ' + p); if (d.isLocked) throw new Error('PDF защищён паролем'); return d; }
function pageIdx(d, n) { const c = d.pageCount; if (n === 'last' || n == null) return c - 1; const i = Number(n) - 1; if (!(i >= 0 && i < c)) throw new Error('Нет страницы ' + n + ' (всего ' + c + ')'); return i; }
function color(hex) { const h = String(hex || '000000').replace('#',''); const v = parseInt(h.length === 3 ? h.split('').map(x=>x+x).join('') : h, 16) || 0; return $.NSColor.colorWithSRGBRedGreenBlueAlpha(((v>>16)&255)/255, ((v>>8)&255)/255, (v&255)/255, 1); }
function htmlToPdf(html, out) {
  // Вёрстка без Chromium: HTML → NSAttributedString → NSTextView → страницы A4 (срезами по высоте).
  const data = $.NSString.alloc.initWithUTF8String(html).dataUsingEncoding($.NSUTF8StringEncoding);
  const opts = $.NSDictionary.dictionaryWithObjectsForKeys([$.NSHTMLTextDocumentType, $.NSNumber.numberWithInt(4)], [$.NSDocumentTypeDocumentAttribute, $.NSCharacterEncodingDocumentAttribute]);
  const attr = $.NSAttributedString.alloc.initWithDataOptionsDocumentAttributesError(data, opts, null, null);
  const W = 595, H = 842, M = 56;
  const tv = $.NSTextView.alloc.initWithFrame($.NSMakeRect(0, 0, W - 2*M, 10));
  tv.textContainer.lineFragmentPadding = 0;
  tv.textStorage.setAttributedString(attr);
  tv.verticallyResizable = true; tv.horizontallyResizable = false;
  tv.layoutManager.ensureLayoutForTextContainer(tv.textContainer);
  const used = tv.layoutManager.usedRectForTextContainer(tv.textContainer);
  const total = Math.max(10, used.size.height + 4);
  tv.setFrame($.NSMakeRect(0, 0, W - 2*M, total));
  const doc = $.PDFDocument.alloc.init;
  const ph = H - 2*M;
  for (let y = 0, i = 0; y < total; y += ph, i += 1) {
    const slice = tv.dataWithPDFInsideRect($.NSMakeRect(0, y, W - 2*M, Math.min(ph, total - y)));
    const part = $.PDFDocument.alloc.initWithData(slice);
    const pg = part.pageAtIndex(0);
    // Страница A4 с полями: растягиваем медиабокс вокруг срезанного контента.
    const b = pg.boundsForBox($.kPDFDisplayBoxMediaBox);
    pg.setBoundsForBox($.NSMakeRect(b.origin.x - M, b.origin.y + b.size.height - ph - M, W, H), $.kPDFDisplayBoxMediaBox);
    doc.insertPageAtIndex(pg, doc.pageCount);
  }
  if (!doc.writeToFile(out)) throw new Error('Не записать PDF');
  return doc.pageCount;
}
function run(argv) {
  try {
    const spec = readJson(argv[0]);
    if (spec.action === 'html_to_pdf') return JSON.stringify({ pages: htmlToPdf(spec.html, spec.out) });
    const d = openDoc(spec.src);
    if (spec.action === 'inspect') {
      const pages = [];
      const c = d.pageCount;
      for (let i = 0; i < c && i < (spec.limit || 300); i += 1) {
        const p = d.pageAtIndex(i); const b = p.boundsForBox($.kPDFDisplayBoxMediaBox);
        pages.push({ n: i + 1, w: Math.round(b.size.width), h: Math.round(b.size.height), rotation: Number(p.rotation) || 0, text: ObjC.unwrap(p.string) || '' });
      }
      return JSON.stringify({ pages: c, list: pages });
    }
    const done = [];
    for (const op of spec.ops || []) {
      if (op.op === 'insert_pdf') {
        const src = openDoc(op.from);
        let at = op.after === 'end' || op.after == null ? d.pageCount : (op.after === 0 ? 0 : pageIdx(d, op.after) + 1);
        const from = op.pages && op.pages.length ? op.pages.map((n) => pageIdx(src, n)) : Array.from({ length: src.pageCount }, (_, i) => i);
        for (const i of from) { d.insertPageAtIndex(src.pageAtIndex(i).copy, at); at += 1; }
        done.push('вставлено страниц: ' + from.length);
      } else if (op.op === 'delete_pages') {
        const idx = (op.pages || []).map((n) => pageIdx(d, n)).sort((a, b) => b - a);
        if (idx.length >= d.pageCount) throw new Error('Нельзя удалить все страницы');
        for (const i of idx) d.removePageAtIndex(i);
        done.push('удалено страниц: ' + idx.length);
      } else if (op.op === 'rotate') {
        const deg = Number(op.degrees || 90);
        for (const n of op.pages || []) { const p = d.pageAtIndex(pageIdx(d, n)); p.rotation = ((Number(p.rotation) + deg) % 360 + 360) % 360; }
        done.push('повёрнуто страниц: ' + (op.pages || []).length);
      } else if (op.op === 'stamp') {
        const p = d.pageAtIndex(pageIdx(d, op.page));
        const b = p.boundsForBox($.kPDFDisplayBoxCropBox);
        const size = Number(op.size || 48);
        const font = op.bold === false ? $.NSFont.systemFontOfSize(size) : $.NSFont.boldSystemFontOfSize(size);
        const text = String(op.text || '');
        const lines = text.split('\n');
        const h = Math.ceil(size * 1.35 * lines.length) + 8;
        const w = Math.min(b.size.width - 40, Math.ceil(Math.max.apply(null, lines.map((l) => l.length)) * size * 0.66) + 24);
        const x = b.origin.x + (op.align === 'left' ? 36 : op.align === 'right' ? b.size.width - w - 36 : (b.size.width - w) / 2);
        const pos = op.position || 'center';
        const y = b.origin.y + (pos === 'top' ? b.size.height - h - 40 : pos === 'bottom' ? 40 : (b.size.height - h) / 2);
        const a = $.PDFAnnotation.alloc.initWithBoundsForTypeWithProperties($.NSMakeRect(x, y, w, h), $.PDFAnnotationSubtypeFreeText, $.NSDictionary.dictionary);
        a.contents = text; a.font = font; a.fontColor = color(op.color || 'C8102E');
        a.alignment = op.align === 'left' ? 0 : op.align === 'right' ? 2 : 1;
        a.color = $.NSColor.clearColor;
        const border = $.PDFBorder.alloc.init; border.lineWidth = 0; a.border = border;
        p.addAnnotation(a);
        done.push('надпись «' + text.slice(0, 40) + '» на стр. ' + (pageIdx(d, op.page) + 1));
      } else if (op.op === 'replace_text') {
        // «Исправь дату в PDF»: находим фразу на странице, закрываем белым и пишем новую в том же месте.
        const sels = d.findStringWithOptions(String(op.find || ''), 1);
        const n = sels.count;
        if (!n) throw new Error('Текст «' + String(op.find || '').slice(0, 60) + '» в PDF не найден (возможно, это скан без текстового слоя)');
        let done_n = 0;
        for (let i = 0; i < n; i += 1) {
          if (op.all === false && done_n) break;
          const sel = sels.objectAtIndex(i);
          const pages = sel.pages;
          for (let k = 0; k < pages.count; k += 1) {
            const pg = pages.objectAtIndex(k);
            if (op.page != null && op.page !== 'all' && d.indexForPage(pg) !== pageIdx(d, op.page)) continue;
            const r = sel.boundsForPage(pg);
            const text = String(op.replace ?? '');
            const mkFont = (sz) => (op.bold ? $.NSFont.boldSystemFontOfSize(sz) : $.NSFont.systemFontOfSize(sz));
            const measure = (sz) => $.NSString.alloc.initWithUTF8String(text).sizeWithAttributes($.NSDictionary.dictionaryWithObjectForKey(mkFont(sz), $.NSFontAttributeName)).width;
            let size = Number(op.size) || Math.max(6, Math.round(r.size.height * 0.8 * 10) / 10);
            // Длиннее старой фразы — ужимаем шрифт под её ширину (не меньше 70%), чтобы меньше налезать на соседей.
            const tw0 = measure(size);
            const PAD = 6; // внутренние поля надписи: без них текст переносится и обрезается
            const room = r.size.width + 2 - PAD;
            if (!op.size && tw0 > room) size = Math.max(size * 0.7, (size * room) / tw0);
            const tw = measure(size);
            const w = Math.max(r.size.width + 2, tw + PAD);
            const h = Math.max(r.size.height + 2, size * 1.3);
            const a = $.PDFAnnotation.alloc.initWithBoundsForTypeWithProperties($.NSMakeRect(r.origin.x - 2, r.origin.y - (h - r.size.height) / 2, w, h), $.PDFAnnotationSubtypeFreeText, $.NSDictionary.dictionary);
            a.contents = text;
            a.font = mkFont(size);
            a.fontColor = color(op.color || '111111');
            a.color = $.NSColor.whiteColor;
            a.alignment = 0;
            const border = $.PDFBorder.alloc.init; border.lineWidth = 0; a.border = border;
            pg.addAnnotation(a);
            done_n += 1;
          }
        }
        if (!done_n) throw new Error('На указанной странице фраза не найдена');
        done.push('заменено «' + String(op.find).slice(0, 40) + '» → «' + String(op.replace ?? '').slice(0, 40) + '»: ' + done_n + ' (поверх исходного текста; поиск по PDF всё ещё находит старый)');
      } else {
        throw new Error('Неизвестная операция PDF: ' + op.op);
      }
    }
    if (!d.writeToFile(spec.out)) throw new Error('Не записать PDF');
    return JSON.stringify({ pages: d.pageCount, done: done });
  } catch (e) { return JSON.stringify({ error: String(e && e.message || e) }); }
}`;

// ── Markdown → HTML для новых страниц ────────────────────────────────────────────────────────

function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inline(s) {
  return escHtml(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(?<!\*)\*(?!\*)([^*\n]+?)\*(?!\*)/g, '<i>$1</i>');
}

function markdownToHtml(text, { size = 0, align = '', bold = false, color = '' } = {}) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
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
      out.push(`<table>${rows.map((r, ri) => `<tr>${r.map((c) => (ri === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (!line.trim()) continue;
    const h = /^(#{1,3})\s+(.+)$/.exec(line);
    if (h) {
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
      continue;
    }
    const ul = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (ul) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+(.+)$/.test(lines[i])) items.push(/^\s*[-*•]\s+(.+)$/.exec(lines[i])[1]), (i += 1);
      i -= 1;
      out.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`);
      continue;
    }
    out.push(`<p>${inline(line)}</p>`);
  }
  const block = [size ? `font-size:${size}pt` : '', align ? `text-align:${align === 'justify' ? 'justify' : align}` : '', bold ? 'font-weight:700' : '', color ? `color:#${String(color).replace('#', '')}` : '']
    .filter(Boolean)
    .join(';');
  return (
    '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'body{font-family:"Helvetica Neue",Arial,sans-serif;font-size:12pt;line-height:1.45;color:#111;margin:0}' +
    'h1{font-size:22pt;margin:0 0 10pt}h2{font-size:17pt;margin:14pt 0 8pt}h3{font-size:14pt;margin:12pt 0 6pt}p{margin:0 0 8pt}' +
    'table{border-collapse:collapse;margin:8pt 0;width:100%}th,td{border:1px solid #999;padding:4pt 6pt;text-align:left;vertical-align:top}th{background:#edeff3}' +
    `</style></head><body><div style="${block}">${out.join('\n')}</div></body></html>`
  );
}

/** HTML → PDF-файл: в приложении Chromium (printToPDF), иначе PDFKit/NSTextView. */
async function htmlToPdfFile(html, outPath) {
  let electron = null;
  try {
    electron = require('electron');
  } catch {
    electron = null;
  }
  if (electron && typeof electron.BrowserWindow === 'function') {
    const win = new electron.BrowserWindow({ show: false, width: 800, height: 1100, webPreferences: { javascript: false, offscreen: false } });
    try {
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const buf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'custom', top: 0.6, bottom: 0.6, left: 0.7, right: 0.7 } });
      fs.writeFileSync(outPath, buf);
      return;
    } finally {
      win.destroy();
    }
  }
  await runJxa(JXA, { action: 'html_to_pdf', html, out: outPath }, 90000);
}

async function pdfInspect(filePath, { limit = 300 } = {}) {
  const r = await runJxa(JXA, { action: 'inspect', src: filePath, limit });
  const lines = r.list.map((p) => `— стр. ${p.n}${p.rotation ? ` (повёрнута ${p.rotation}°)` : ''}: ${p.text.replace(/\s+/g, ' ').trim().slice(0, 700) || '(нет текста — скан или картинка)'}`);
  return {
    kind: 'pdf',
    pages: r.pages,
    structure: lines.join('\n'),
    note:
      'Номера страниц — для office_edit с PDF: append (новые страницы из текста), insert_text_after, stamp (надпись поверх страницы, page:"last"), replace_text (исправить фразу на месте: find → replace), ' +
      'insert_pdf (страницы из другого PDF), delete_pages, rotate.',
  };
}

/**
 * ops: append {text, size, align, bold} — новые страницы из текста в конце; insert_text_after {page, text} — после страницы;
 * stamp {page|'last', text, size, color, position, align}; insert_pdf {from, after, pages}; delete_pages {pages}; rotate {pages, degrees}.
 */
async function pdfEdit(src, out, ops) {
  const tmpFiles = [];
  const jxOps = [];
  try {
    for (const op of ops) {
      const kind = String(op?.op || '').toLowerCase();
      if (kind === 'append' || kind === 'insert_text_after' || kind === 'prepend') {
        const tmp = path.join(os.tmpdir(), `schai-pdfpage-${Date.now()}-${tmpFiles.length}.pdf`);
        await htmlToPdfFile(markdownToHtml(op.text, { size: op.size, align: op.align, bold: op.bold, color: op.color }), tmp);
        tmpFiles.push(tmp);
        jxOps.push({ op: 'insert_pdf', from: tmp, after: kind === 'append' ? 'end' : kind === 'prepend' ? 0 : op.page });
      } else if (kind === 'insert_pdf') {
        if (!op.from || !fs.existsSync(op.from)) throw new Error(`insert_pdf: нет файла ${op.from}`);
        jxOps.push({ op: 'insert_pdf', from: op.from, after: op.after ?? 'end', pages: op.pages });
      } else if (['stamp', 'delete_pages', 'rotate', 'replace_text'].includes(kind)) {
        jxOps.push({ ...op, op: kind });
      } else {
        throw new Error(`Неизвестная операция для PDF: «${op?.op}». Есть: append, prepend, insert_text_after, stamp, replace_text, insert_pdf, delete_pages, rotate`);
      }
    }
    const r = await runJxa(JXA, { action: 'edit', src, out, ops: jxOps }, 120000);
    return { pages: r.pages, done: r.done };
  } finally {
    for (const f of tmpFiles) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* ignore */
      }
    }
  }
}

async function pdfCreate(text, out, opts = {}) {
  await htmlToPdfFile(markdownToHtml(text, opts), out);
  const r = await runJxa(JXA, { action: 'inspect', src: out, limit: 1 });
  return { pages: r.pages };
}

module.exports = { pdfInspect, pdfEdit, pdfCreate, markdownToHtml, htmlToPdfFile };
