'use strict';

// Просмотр любого файла в окне агента (17.10.2026). Раньше клик по фото, PDF или Word
// в «Проводнике» открывал файл в редакторе кода — как поток байтов. Теперь:
//   фото, PDF, видео, аудио — как в браузере (file:// + встроенный просмотрщик Chromium);
//   HEIC/TIFF/RAW/PSD — конвертируем в JPEG через sips;
//   Word, Excel, PowerPoint, Pages, Keynote, Numbers, RTF, ODT и прочее — Quick Look macOS
//   (тот же просмотр, что по пробелу в Finder), иначе миниатюра Quick Look + текст файла.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const NATIVE_IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.avif', '.apng', '.jfif']);
const CONVERT_IMAGE = new Set(['.heic', '.heif', '.tif', '.tiff', '.psd', '.jp2', '.dng', '.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2', '.icns', '.tga', '.exr', '.pict', '.hdr']);
const VIDEO = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mkv', '.3gp']);
const ARCHIVE = new Set(['.zip', '.tar', '.tgz', '.gz', '.bz2', '.tbz', '.xz', '.txz', '.7z', '.rar', '.jar', '.apk', '.ipa', '.xip', '.cpio']);
const AUDIO = new Set(['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.oga', '.opus', '.flac', '.aif', '.aiff', '.caf']);

const ATTACH_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.css': 'text/css', '.js': 'text/javascript',
};

const CACHE_ROOT = path.join(os.tmpdir(), 'schai-preview');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function run(cmd, args, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message || err).trim().slice(0, 300)));
      else resolve(String(stdout || ''));
    });
  });
}

function fileUrl(p) {
  return pathToFileURL(p).href;
}

let lastSweep = 0;
function sweepCache() {
  const now = Date.now();
  if (now - lastSweep < 60 * 60 * 1000) return;
  lastSweep = now;
  try {
    for (const name of fs.readdirSync(CACHE_ROOT)) {
      const dir = path.join(CACHE_ROOT, name);
      try {
        if (now - fs.statSync(dir).mtimeMs > CACHE_TTL_MS) fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* no cache yet */
  }
}

/** Папка кэша под конкретную версию файла (путь + размер + время правки). */
function cacheDirFor(target, stat) {
  const key = crypto.createHash('sha1').update(`${target}|${stat.size}|${stat.mtimeMs}`).digest('hex').slice(0, 16);
  const dir = path.join(CACHE_ROOT, key);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function convertImage(target, dir) {
  const out = path.join(dir, 'image.jpg');
  if (!fs.existsSync(out)) await run('/usr/bin/sips', ['-s', 'format', 'jpeg', target, '--out', out]);
  if (!fs.existsSync(out)) throw new Error('sips не смог конвертировать');
  return out;
}

/** Quick Look: -p пишет полноценный предпросмотр (обычно Preview.html с картинками). */
async function quickLookPreview(target, dir) {
  const outDir = path.join(dir, 'ql');
  const bundle = path.join(outDir, `${path.basename(target)}.qlpreview`);
  if (!fs.existsSync(bundle)) {
    fs.mkdirSync(outDir, { recursive: true });
    await run('/usr/bin/qlmanage', ['-p', '-o', outDir, target]);
  }
  if (!fs.existsSync(bundle)) return null;
  const files = fs.readdirSync(bundle);
  const main = files.find((f) => /^Preview\./i.test(f));
  if (!main) return null;
  const mainPath = path.join(bundle, main);
  const ext = path.extname(main).toLowerCase();
  if (ext === '.html' || ext === '.htm') {
    // Картинки документа Quick Look кладёт рядом (Attachment1.png или cid:<имя>), а изолированный
    // iframe файлы с диска не грузит — встраиваем их в HTML как data:.
    let html = fs.readFileSync(mainPath, 'utf8');
    html = html.replace(/(src\s*=\s*["'])(?:cid:)?([^"']+)(["'])/gi, (m, pre, ref, post) => {
      if (/^(data|https?|file):/i.test(ref)) return m;
      let clean = ref;
      try {
        clean = decodeURIComponent(ref);
      } catch {
        /* as is */
      }
      const file = path.join(bundle, clean);
      if (!file.startsWith(bundle + path.sep) || !fs.existsSync(file)) return m;
      const mime = ATTACH_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      return `${pre}data:${mime};base64,${fs.readFileSync(file).toString('base64')}${post}`;
    });
    // Страница Word шире панели — уменьшаем под ширину окна, чтобы текст не обрезался справа.
    const fit = '<script>(function(){function f(){var b=document.body;if(!b)return;b.style.zoom=1;var w=Math.max(b.scrollWidth,document.documentElement.scrollWidth);var z=Math.max(0.55,Math.min(1,(innerWidth-6)/w));b.style.zoom=z;}addEventListener("load",f);addEventListener("resize",f);})();</script>';
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${fit}</body>`) : html + fit;
    const fixed = path.join(bundle, 'Preview.view.html');
    fs.writeFileSync(fixed, html);
    return { kind: 'html', url: fileUrl(fixed) };
  }
  if (ext === '.pdf') return { kind: 'pdf', url: fileUrl(mainPath) };
  if (NATIVE_IMAGE.has(ext) || ext === '.tiff' || ext === '.tif') {
    if (ext === '.tiff' || ext === '.tif') return { kind: 'image', url: fileUrl(await convertImage(mainPath, bundle)) };
    return { kind: 'image', url: fileUrl(mainPath) };
  }
  if (ext === '.txt' || ext === '.rtf') {
    const text = ext === '.rtf' ? await run('/usr/bin/textutil', ['-convert', 'txt', '-stdout', mainPath]) : fs.readFileSync(mainPath, 'utf8');
    return { kind: 'text', text: text.slice(0, 400000) };
  }
  return null;
}

async function quickLookThumbnail(target, dir) {
  const outDir = path.join(dir, 'thumb');
  const png = path.join(outDir, `${path.basename(target)}.png`);
  if (!fs.existsSync(png)) {
    fs.mkdirSync(outDir, { recursive: true });
    await run('/usr/bin/qlmanage', ['-t', '-s', '1400', '-o', outDir, target]);
  }
  return fs.existsSync(png) ? fileUrl(png) : '';
}

async function extractText(target) {
  try {
    const docReader = require('./document-reader');
    if (docReader.isDocumentPath(target)) {
      const doc = await docReader.readDocumentFile(target, { maxRows: 400 });
      return String(doc.text || doc.preview || '');
    }
  } catch {
    /* ignore */
  }
  return '';
}

/** Текст любого файла через Quick Look (для помощника: Keynote, Pages, Numbers, PPTX…). */
async function quickLookText(filePath) {
  const target = path.resolve(String(filePath || ''));
  const stat = fs.statSync(target);
  sweepCache();
  const dir = cacheDirFor(target, stat);
  const outDir = path.join(dir, 'ql');
  const bundle = path.join(outDir, `${path.basename(target)}.qlpreview`);
  if (!fs.existsSync(bundle)) {
    fs.mkdirSync(outDir, { recursive: true });
    await run('/usr/bin/qlmanage', ['-p', '-o', outDir, target]);
  }
  if (!fs.existsSync(bundle)) return '';
  const main = fs.readdirSync(bundle).find((f) => /^Preview\.(html?|txt|rtf|pdf)$/i.test(f));
  if (!main) return '';
  const mainPath = path.join(bundle, main);
  const ext = path.extname(main).toLowerCase();
  const docReader = require('./document-reader');
  if (ext === '.txt') return fs.readFileSync(mainPath, 'utf8');
  if (ext === '.rtf') return run('/usr/bin/textutil', ['-convert', 'txt', '-stdout', mainPath]);
  if (ext === '.pdf') {
    const doc = await docReader.readDocumentFile(mainPath);
    return String(doc.text || '');
  }
  return docReader.htmlToText(fs.readFileSync(mainPath, 'utf8'));
}

/**
 * Что показать для файла. Возвращает { kind, name, path, url?, text?, rows?, note? }.
 * kind: image | pdf | video | audio | html | table | text | thumb | none.
 */
async function previewFile(filePath) {
  const target = path.resolve(String(filePath || ''));
  if (!target || !fs.existsSync(target)) throw new Error('Файл не найден');
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error('Это не файл');
  const name = path.basename(target);
  const ext = path.extname(target).toLowerCase();
  const base = { name, path: target, size: stat.size, ext: ext.replace('.', '') };

  if (NATIVE_IMAGE.has(ext)) return { ...base, kind: 'image', url: fileUrl(target) };
  if (ext === '.pdf') return { ...base, kind: 'pdf', url: fileUrl(target) };
  if (VIDEO.has(ext)) return { ...base, kind: 'video', url: fileUrl(target) };
  if (AUDIO.has(ext)) return { ...base, kind: 'audio', url: fileUrl(target) };

  if (process.platform !== 'darwin') {
    const text = await extractText(target);
    return text ? { ...base, kind: 'text', text } : { ...base, kind: 'none' };
  }

  sweepCache();
  const dir = cacheDirFor(target, stat);
  if (CONVERT_IMAGE.has(ext)) {
    try {
      return { ...base, kind: 'image', url: fileUrl(await convertImage(target, dir)) };
    } catch {
      /* попробуем Quick Look */
    }
  }
  if (ARCHIVE.has(ext)) {
    try {
      const list = await run('/usr/bin/tar', ['-tf', target]);
      const lines = list.split('\n').filter(Boolean);
      const head = `Архив: ${lines.length} ${lines.length === 1 ? 'файл' : 'файлов и папок'}\n\n`;
      return { ...base, kind: 'text', text: head + lines.slice(0, 5000).join('\n') };
    } catch {
      /* не архив tar/zip — дальше Quick Look */
    }
  }
  // RTF/ODT/DOC: textutil даёт HTML с форматированием (Quick Look для них отдаёт голый RTF).
  if (['.rtf', '.rtfd', '.odt', '.doc', '.wordml'].includes(ext)) {
    try {
      const out = path.join(dir, 'textutil.html');
      if (!fs.existsSync(out)) await run('/usr/bin/textutil', ['-convert', 'html', '-output', out, target]);
      if (fs.existsSync(out)) return { ...base, kind: 'html', url: fileUrl(out) };
    } catch {
      /* дальше Quick Look */
    }
  }
  let ql = null;
  let qlError = '';
  try {
    ql = await quickLookPreview(target, dir);
  } catch (err) {
    qlError = String(err?.message || err);
  }
  if (ql) return { ...base, ...ql };

  // Quick Look не дал полного просмотра — таблица/текст своими силами + миниатюра.
  try {
    const docReader = require('./document-reader');
    if (docReader.isDocumentPath(target)) {
      const doc = await docReader.readDocumentFile(target, { maxRows: 400 });
      if (Array.isArray(doc.rows) && doc.rows.length) {
        return { ...base, kind: 'table', rows: doc.rows.slice(0, 400), sheets: doc.sheets || [], sheet: doc.sheet || '' };
      }
      const text = String(doc.text || doc.preview || '');
      if (text.trim()) return { ...base, kind: 'text', text: text.slice(0, 400000) };
    }
  } catch {
    /* ignore */
  }
  let thumb = '';
  try {
    thumb = await quickLookThumbnail(target, dir);
  } catch {
    /* ignore */
  }
  const text = await extractText(target);
  if (thumb || text) return { ...base, kind: 'thumb', url: thumb, text: text.slice(0, 200000) };
  let what = '';
  try {
    what = (await run('/usr/bin/file', ['-b', target], 5000)).trim();
  } catch {
    /* ignore */
  }
  return { ...base, kind: 'none', note: what || qlError };
}

/** Файл с SSH-сервера: скачиваем во временную папку и показываем как локальный. */
async function previewRemoteBuffer(remotePath, buffer) {
  sweepCache();
  const key = crypto.createHash('sha1').update(`${remotePath}|${buffer.length}|${Date.now()}`).digest('hex').slice(0, 16);
  const dir = path.join(CACHE_ROOT, `ssh-${key}`);
  fs.mkdirSync(dir, { recursive: true });
  const local = path.join(dir, path.posix.basename(String(remotePath || 'file')) || 'file');
  fs.writeFileSync(local, buffer);
  const result = await previewFile(local);
  return { ...result, remotePath };
}

module.exports = { previewFile, previewRemoteBuffer, quickLookText, NATIVE_IMAGE, CONVERT_IMAGE, VIDEO, AUDIO, ARCHIVE };
