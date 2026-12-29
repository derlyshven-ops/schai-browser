'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { childEnvironment, validMp4 } = require('./service');

const FPS = 24;
const MAX_JPEG = 1024 * 1024;
const MAX_SECONDS = 120;
const MIB = 1024 * 1024;
const MAX_VIDEO_BYTES = 128 * MIB;
const SPACE_ERROR = 'Недостаточно свободного места для экспорта.';
const WRITE_OPTIONS = { mode: 0o600, flag: 'wx' };

class ExportError extends Error {}

async function checkDiskSpace(dir, bytes) {
  const { bavail, bsize } = await fs.statfs(dir);
  // Leave room for filesystem overhead, Blender preferences and caches.
  if (bavail * bsize < bytes + 64 * MIB) {
    throw Object.assign(new Error(SPACE_ERROR), { code: 'ENOSPC' });
  }
}

function pcmWav(wav, duration) {
  const size = duration * 24000 * 2;
  if (!(wav instanceof Uint8Array) || wav.byteLength !== size + 44) return null;
  const data = Buffer.from(wav);
  // The renderer writes a canonical PCM header without metadata or other chunks.
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.readUInt32LE(4) !== size + 36 ||
      data.toString('latin1', 8, 16) !== 'WAVEfmt ' || data.readUInt32LE(16) !== 16 ||
      data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 1 ||
      data.readUInt32LE(24) !== 24000 || data.readUInt32LE(28) !== 48000 ||
      data.readUInt16LE(32) !== 2 || data.readUInt16LE(34) !== 16 ||
      data.toString('latin1', 36, 40) !== 'data' || data.readUInt32LE(40) !== size) return null;
  return data;
}

function canvasJpeg(jpeg) {
  if (!(jpeg instanceof Uint8Array) || jpeg.byteLength < 64 || jpeg.byteLength > MAX_JPEG) return null;
  const data = Buffer.from(jpeg);
  if (data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) return null;
  // Allow a single 8-bit, three-component baseline scan from canvas.toBlob.
  let frame = false, quantization = false, huffman = false;
  for (let pos = 2; pos + 4 <= data.length - 2;) {
    if (data[pos] !== 0xff) return null;
    const marker = data[pos + 1];
    const length = data.readUInt16BE(pos + 2);
    const next = pos + 2 + length;
    if (length < 2 || next > data.length - 2) return null;
    if (marker === 0xc0) {
      if (frame || length !== 17 || data[pos + 4] !== 8 ||
          data.readUInt16BE(pos + 5) !== 640 || data.readUInt16BE(pos + 7) !== 640 ||
          data[pos + 9] !== 3) return null;
      frame = true;
    } else if (marker === 0xdb) quantization = true;
    else if (marker === 0xc4) huffman = true;
    else if (marker === 0xda) {
      if (!frame || !quantization || !huffman || length !== 12 || data[pos + 4] !== 3 ||
          next >= data.length - 2) return null;
      // No second image or additional frame headers after the scan.
      for (let i = next; i < data.length - 2; i++) {
        if (data[i] === 0xff && data[++i] !== 0) return null;
      }
      return data;
    } else if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) return null;
    pos = next;
  }
  return null;
}

function createPortraitExporter({ blenderPath, scriptPath }) {
  let active = null;

  function dispose(job) {
    if (!job.cleanup) {
      clearTimeout(job.timer);
      job.cleanup = (async () => {
        try {
          if (job.dir) await fs.rm(job.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch {
          throw new ExportError('Не удалось удалить временные файлы экспорта.');
        } finally {
          if (active === job) active = null;
        }
      })();
    }
    return job.cleanup;
  }

  async function stop(job, reason) {
    if (!job) return true;
    if (!job.stopped) {
      job.stopped = reason;
      job.child?.kill('SIGKILL');
    }
    // Wait for in-flight writes and for Blender to release its files on Windows.
    await job.pending?.catch(() => {});
    await dispose(job);
    return true;
  }

  async function step(job, task, last = false) {
    if (!job || job.stopped || job.cleanup) throw new ExportError('Экспорт не запущен.');
    if (job.pending) throw new ExportError('Дождитесь завершения предыдущей операции.');
    try {
      job.pending = task();
      const result = await job.pending;
      if (last) await dispose(job);
      if (job.stopped) throw new ExportError(job.stopped);
      return result;
    } catch (error) {
      await dispose(job);
      if (job.stopped) throw new ExportError(job.stopped);
      if (error instanceof ExportError) throw error;
      if (error.code === 'ENOSPC') throw new ExportError(SPACE_ERROR);
      throw new ExportError('Не удалось выполнить локальный экспорт видео.');
    } finally {
      job.pending = null;
    }
  }

  async function start(input) {
    if (active) throw new ExportError('Экспорт уже запущен.');
    if (!blenderPath || !scriptPath || !path.isAbsolute(blenderPath) || !path.isAbsolute(scriptPath)) {
      throw new ExportError('Не найден встроенный Blender.');
    }
    const { duration, wav } = input || {};
    if (!Number.isInteger(duration) || duration < 2 || duration > MAX_SECONDS) throw new ExportError('Неверная длительность.');
    const audio = wav == null ? null : pcmWav(wav, duration);
    if (wav != null && !audio) throw new ExportError('Неверный формат WAV.');
    const job = active = { duration, audio: !!audio, index: 0, frameBytes: 0 };
    job.timer = setTimeout(() => {
      stop(job, 'Превышено время экспорта.').catch(() => {});
    }, Math.max(10 * 60, duration * 20) * 1000);
    job.timer.unref();
    return step(job, async () => {
      job.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'schai-portrait-'));
      // Estimate 128 KiB per 640 px JPEG. Check again as actual frames arrive.
      await checkDiskSpace(job.dir, duration * FPS * 128 * 1024 + (audio?.length || 0) + MAX_VIDEO_BYTES);
      if (audio) await fs.writeFile(path.join(job.dir, 'audio.wav'), audio, WRITE_OPTIONS);
      return true;
    });
  }

  function frame(input) {
    const job = active;
    return step(job, async () => {
      if (input?.index !== job.index || job.index >= job.duration * FPS) {
        throw new ExportError('Нарушен порядок кадров.');
      }
      const data = canvasJpeg(input.jpeg);
      if (!data) throw new ExportError('Неверный кадр JPEG.');
      job.frameBytes += data.length;
      if (job.index % FPS === 0) {
        const remaining = job.duration * FPS - job.index;
        const average = job.frameBytes / (job.index + 1);
        await checkDiskSpace(job.dir, Math.max(average * remaining, MAX_JPEG * FPS) + MAX_VIDEO_BYTES);
      }
      await fs.writeFile(path.join(job.dir, job.index + '.jpg'), data, WRITE_OPTIONS);
      job.index++;
      return true;
    });
  }

  function finish() {
    const job = active;
    return step(job, async () => {
      if (job.index !== job.duration * FPS) throw new ExportError('Получены не все кадры.');
      await checkDiskSpace(job.dir, MAX_VIDEO_BYTES);
      if (job.stopped) throw new ExportError(job.stopped);
      const code = await new Promise(resolve => {
        const child = job.child = spawn(blenderPath, [
          '--background', '--factory-startup', '--disable-autoexec', '--offline-mode', '--threads', '2',
          '--python-exit-code', '1', '--python', scriptPath, '--', String(job.duration), job.audio ? '1' : '0',
        ], { cwd: job.dir, env: childEnvironment(job.dir), shell: false, windowsHide: true, stdio: 'ignore' });
        let failed = false;
        child.once('error', () => { failed = true; });
        child.once('close', status => resolve(failed ? null : status));
      });
      job.child = null;
      if (code !== 0 || job.stopped) throw new ExportError('Blender не завершил экспорт.');
      const output = path.join(job.dir, 'portrait.mp4');
      const stat = await fs.lstat(output);
      if (!stat.isFile() || stat.size < 32 || stat.size > MAX_VIDEO_BYTES) throw new ExportError('Недопустимый размер видео.');
      const data = await fs.readFile(output);
      if (data.length !== stat.size || !validMp4(data, MAX_VIDEO_BYTES)) throw new ExportError('Blender не вернул MP4.');
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }, true);
  }

  return { start, frame, finish, cancel: () => stop(active, 'Экспорт отменён.') };
}

module.exports = { createPortraitExporter, pcmWav, canvasJpeg, FPS, MAX_SECONDS, checkDiskSpace, SPACE_ERROR };
