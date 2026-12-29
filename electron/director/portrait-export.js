'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { childEnvironment, validMp4, MAX_BYTES } = require('./service');

const FPS = 24;
const MAX_JPEG = 1024 * 1024;
const MAX_JOB_MS = 10 * 60 * 1000;
const WRITE_OPTIONS = { mode: 0o600, flag: 'wx' };

class ExportError extends Error {}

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
    if (!Number.isInteger(duration) || duration < 2 || duration > 10) throw new ExportError('Неверная длительность.');
    const audio = wav == null ? null : pcmWav(wav, duration);
    if (wav != null && !audio) throw new ExportError('Неверный формат WAV.');
    const job = active = { duration, audio: !!audio, index: 0 };
    job.timer = setTimeout(() => {
      stop(job, 'Превышено время экспорта.').catch(() => {});
    }, MAX_JOB_MS);
    job.timer.unref();
    return step(job, async () => {
      job.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'schai-portrait-'));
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
      await fs.writeFile(path.join(job.dir, job.index + '.jpg'), data, WRITE_OPTIONS);
      job.index++;
      return true;
    });
  }

  function finish() {
    const job = active;
    return step(job, async () => {
      if (job.index !== job.duration * FPS) throw new ExportError('Получены не все кадры.');
      const code = await new Promise((resolve, reject) => {
        const child = job.child = spawn(blenderPath, [
          '--background', '--factory-startup', '--disable-autoexec', '--offline-mode', '--threads', '2',
          '--python-exit-code', '1', '--python', scriptPath, '--', String(job.duration), job.audio ? '1' : '0',
        ], { cwd: job.dir, env: childEnvironment(job.dir), shell: false, windowsHide: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('close', resolve);
      });
      job.child = null;
      if (code !== 0 || job.stopped) throw new ExportError('Blender не завершил экспорт.');
      const output = path.join(job.dir, 'portrait.mp4');
      const stat = await fs.lstat(output);
      if (!stat.isFile() || stat.size < 32 || stat.size > MAX_BYTES) throw new ExportError('Недопустимый размер видео.');
      const data = await fs.readFile(output);
      if (data.length !== stat.size || !validMp4(data)) throw new ExportError('Blender не вернул MP4.');
      return new Uint8Array(data);
    }, true);
  }

  return { start, frame, finish, cancel: () => stop(active, 'Экспорт отменён.') };
}

module.exports = { createPortraitExporter, pcmWav, canvasJpeg };
