'use strict';

// Старые и «чужие» форматы → современные, чтобы ИИ мог с ними работать (18.10.2026):
//   .xls / .numbers / .ods → .xlsx (через Numbers на этом Mac);
//   .doc / .rtf / .odt / .html / .webarchive → .docx (textutil, встроен в macOS); .pages → .docx (Pages).
// Исходник не трогаем: для чтения — копия в кэше, для правки — новый файл рядом.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const SHEET_CONVERT = /\.(xls|numbers|ods)$/i;
const DOC_TEXTUTIL = /\.(doc|rtf|rtfd|odt|wordml|webarchive|html?)$/i;
const DOC_PAGES = /\.pages$/i;

function run(cmd, args, timeout = 90000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).replace(/^.*execution error: /s, '').trim().slice(0, 300)));
      else resolve(String(stdout || ''));
    });
  });
}

function cachePath(src, ext) {
  const st = fs.statSync(src);
  const key = crypto.createHash('sha1').update(`${src}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
  const dir = path.join(os.tmpdir(), 'schai-convert', key);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${path.basename(src).replace(/\.[^.]+$/, '')}${ext}`);
}

function freeSibling(src, ext) {
  const base = src.replace(/\.[^.]+$/, '');
  let p = `${base}${ext}`;
  for (let i = 2; fs.existsSync(p) && i < 100; i += 1) p = `${base} (${i})${ext}`;
  return p;
}

function appInstalled(name) {
  return fs.existsSync(`/Applications/${name}.app`) || fs.existsSync(`/System/Applications/${name}.app`);
}

async function viaIWork(app, exportAs, src, out) {
  if (process.platform !== 'darwin') throw new Error(`Конвертация через ${app} работает только на Mac`);
  if (!appInstalled(app)) throw new Error(`Для этого формата нужен ${app} (бесплатно в App Store) — его нет на Mac`);
  // Открываем как двойным щелчком (open -a): AppleScript-«open» песочница Numbers/Pages для новых файлов
  // не пускает — документ открывался пустым («Лист 1», 18.10.2026). Дальше ищем документ по имени.
  await run('/usr/bin/open', ['-g', '-a', app, src], 30000);
  const name = path.basename(src).replace(/\.[^.]+$/, '');
  const ready = app === 'Numbers' ? '(count of tables of sheet 1 of d) > 0' : 'true';
  const script = `on run argv
  set docName to item 1 of argv
  set dst to POSIX file (item 2 of argv)
  set fullName to item 3 of argv
  tell application "${app}"
    set d to missing value
    repeat 80 times
      repeat with x in documents
        if name of x is docName or name of x is fullName then set d to x
      end repeat
      if d is not missing value then
        try
          if ${ready} then exit repeat
        end try
      end if
      delay 0.5
    end repeat
    if d is missing value then error "${app} не открыл файл"
    ${app === 'Numbers' && exportAs === 'Microsoft Excel' ? 'export d to dst as Microsoft Excel with properties {exclude summary worksheet:true}' : `export d to dst as ${exportAs}`}
    close d saving no
  end tell
end run`;
  await run('/usr/bin/osascript', ['-e', script, name, out, path.basename(src)], 120000);
  if (!fs.existsSync(out)) throw new Error(`${app} не смог сохранить файл`);
  return out;
}

/** Таблица в .xlsx. forWrite — новый файл рядом с исходником, иначе — копия в кэше. */
async function toXlsx(src, { forWrite = false } = {}) {
  const out = forWrite ? freeSibling(src, '.xlsx') : cachePath(src, '.xlsx');
  if (!forWrite && fs.existsSync(out)) return out;
  return viaIWork('Numbers', 'Microsoft Excel', src, out);
}

/** Документ в .docx. */
async function toDocx(src, { forWrite = false } = {}) {
  const out = forWrite ? freeSibling(src, '.docx') : cachePath(src, '.docx');
  if (!forWrite && fs.existsSync(out)) return out;
  if (DOC_PAGES.test(src)) return viaIWork('Pages', 'Microsoft Word', src, out);
  if (process.platform !== 'darwin') throw new Error('Конвертация .doc/.rtf/.odt работает только на Mac');
  await run('/usr/bin/textutil', ['-convert', 'docx', '-output', out, src]);
  if (!fs.existsSync(out)) throw new Error('textutil не смог сконвертировать документ');
  return out;
}

/** .docx → PDF: Pages (вёрстка как в Word), иначе Quick Look-HTML → Chromium. */
async function docxToPdf(src, out) {
  if (process.platform === 'darwin' && appInstalled('Pages')) {
    try {
      return await viaIWork('Pages', 'PDF', src, out);
    } catch {
      /* ниже — запасной путь */
    }
  }
  const preview = require('./file-preview');
  const r = await preview.previewFile(src);
  if (r.kind !== 'html' || !r.url) throw new Error('Не удалось подготовить документ к печати в PDF');
  const html = fs.readFileSync(new URL(r.url), 'utf8');
  await require('./pdf-docs').htmlToPdfFile(html, out);
  return out;
}

module.exports = { SHEET_CONVERT, DOC_TEXTUTIL, DOC_PAGES, toXlsx, toDocx, docxToPdf, freeSibling, appInstalled };
