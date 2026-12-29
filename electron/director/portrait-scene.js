'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { childEnvironment, MAX_BYTES } = require('./service');
const { canvasJpeg, pcmWav } = require('./portrait-export');

const MAX_JOB_MS = 3 * 60 * 1000;
const WRITE_OPTIONS = { mode: 0o600, flag: 'wx' };

class SceneError extends Error {}

function check(valid) {
  if (!valid) throw new SceneError('Неверные данные анимации лица.');
}

// Fixed layout keeps even a 10 s animation under 5 MiB. Only numeric data
// crosses the process boundary. Never serialize renderer-supplied objects.
function geometry(uv, triangles, frames, duration) {
  check(Array.isArray(uv) && uv.length >= 3 && uv.length <= 1500);
  check(Array.isArray(triangles) && triangles.length > 0 && triangles.length <= 4000);
  check(Array.isArray(frames) && frames.length === duration * 24);
  const data = Buffer.alloc(6 + 8 * uv.length + 6 * triangles.length + frames.length * uv.length * 12);
  let offset = 0;
  for (const count of [uv.length, triangles.length, frames.length]) {
    offset = data.writeUInt16LE(count, offset);
  }
  function coordinates(points, width) {
    check(Array.isArray(points) && points.length === uv.length);
    for (const point of points) {
      check(Array.isArray(point) && point.length === width);
      for (const value of point) {
        check(Number.isFinite(value) && Math.abs(value) <= 2048);
        offset = data.writeFloatLE(value, offset);
      }
    }
  }
  coordinates(uv, 2);
  const seen = new Set();
  for (const triangle of triangles) {
    check(Array.isArray(triangle) && triangle.length === 3);
    for (const index of triangle) {
      check(Number.isInteger(index) && index >= 0 && index < uv.length);
      offset = data.writeUInt16LE(index, offset);
    }
    const key = [...triangle].sort((a, b) => a - b).join(',');
    check(new Set(triangle).size === 3 && !seen.has(key));
    seen.add(key);
  }
  for (const points of frames) coordinates(points, 3);
  return data;
}

async function createPortraitScene({ blenderPath, scriptPath, signal }, payload) {
  if (!blenderPath || !scriptPath || !path.isAbsolute(blenderPath) || !path.isAbsolute(scriptPath)) {
    throw new SceneError('Не найден встроенный Blender.');
  }
  function checkCancelled() {
    if (signal?.aborted) throw new SceneError('Создание сцены отменено.');
  }
  checkCancelled();
  const { duration, uv, triangles, frames, jpeg, wav } = payload || {};
  check(Number.isInteger(duration) && duration >= 2 && duration <= 10);
  const image = canvasJpeg(jpeg);
  const audio = wav == null ? null : pcmWav(wav, duration);
  check(image && (wav == null || audio));
  const mesh = geometry(uv, triangles, frames, duration);
  let dir;
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'schai-scene-'));
    checkCancelled();
    await fs.writeFile(path.join(dir, 'portrait.jpg'), image, WRITE_OPTIONS);
    if (audio) await fs.writeFile(path.join(dir, 'audio.wav'), audio, WRITE_OPTIONS);
    await fs.writeFile(path.join(dir, 'geometry.bin'), mesh, WRITE_OPTIONS);
    checkCancelled();
    const code = await new Promise((resolve, reject) => {
      const child = spawn(blenderPath, [
        '--background', '--factory-startup', '--disable-autoexec', '--offline-mode', '--threads', '2',
        '--python-exit-code', '1', '--python', scriptPath,
      ], { cwd: dir, env: childEnvironment(dir), shell: false, windowsHide: true, stdio: 'ignore' });
      const stop = () => child.kill('SIGKILL');
      signal?.addEventListener('abort', stop, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; stop(); }, MAX_JOB_MS);
      // 'close' follows a spawn error too. Wait for it before deleting files.
      let failed = false;
      child.once('error', () => { failed = true; });
      child.once('close', status => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        if (timedOut) reject(new SceneError('Превышено время создания сцены.'));
        else resolve(failed ? null : status);
      });
    });
    checkCancelled();
    if (code !== 0) throw new SceneError('Blender не создал сцену.');
    const output = path.join(dir, 'portrait.blend');
    const stat = await fs.lstat(output);
    if (!stat.isFile() || stat.size < 36 || stat.size > MAX_BYTES) throw new SceneError('Неверный размер сцены.');
    const blend = await fs.readFile(output);
    checkCancelled();
    if (blend.length !== stat.size || blend.toString('latin1', 0, 12) !== 'BLENDER-v405' ||
        blend.toString('latin1', blend.length - 24, blend.length - 20) !== 'ENDB') {
      throw new SceneError('Blender вернул некорректный файл.');
    }
    return new Uint8Array(blend);
  } catch (error) {
    if (error instanceof SceneError) throw error;
    throw new SceneError('Не удалось создать локальную сцену Blender.');
  } finally {
    if (dir) {
      try { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
      catch { throw new SceneError('Не удалось удалить временные файлы сцены.'); }
    }
  }
}

module.exports = { createPortraitScene };
