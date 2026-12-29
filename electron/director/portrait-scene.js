'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { childEnvironment } = require('./service');
const { canvasJpeg, pcmWav, FPS, MAX_SECONDS, checkDiskSpace, SPACE_ERROR } = require('./portrait-export');

const MAX_SCENE_BYTES = 128 * 1024 * 1024;
const WRITE_OPTIONS = { mode: 0o600, flag: 'wx' };

class SceneError extends Error {}

function check(valid) {
  if (!valid) throw new SceneError('Неверные данные анимации лица.');
}

// Only bounded numeric arrays cross the Blender process boundary. A zero
// palette length selects the original portrait with a background plane.
async function geometry({ uv, triangles, frames, duration, palette, materialIndices }, checkCancelled) {
  const head = palette !== undefined || materialIndices !== undefined;
  check(Array.isArray(uv) && uv.length >= 3 && uv.length <= 2400);
  check(Array.isArray(triangles) && triangles.length > 0 && triangles.length <= 5000);
  check(Array.isArray(frames) && frames.length === duration * FPS);
  if (head) {
    check(Array.isArray(palette) && palette.length > 0 && palette.length <= 16);
    check(Array.isArray(materialIndices) && materialIndices.length === triangles.length);
  }
  const colors = head ? palette.length : 0;
  const data = Buffer.alloc(7 + 8 * uv.length + 6 * triangles.length + 3 * colors +
    (head ? triangles.length : 0) + frames.length * uv.length * 12);
  let offset = 0;
  for (const count of [uv.length, triangles.length, frames.length]) {
    offset = data.writeUInt16LE(count, offset);
  }
  offset = data.writeUInt8(colors, offset);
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
  if (head) {
    for (const rgb of palette) {
      check(Array.isArray(rgb) && rgb.length === 3);
      for (const value of rgb) {
        check(Number.isInteger(value) && value >= 0 && value <= 255);
        offset = data.writeUInt8(value, offset);
      }
    }
    for (const index of materialIndices) {
      check(Number.isInteger(index) && index >= 0 && index < colors);
      offset = data.writeUInt8(index, offset);
    }
  }
  for (let i = 0; i < frames.length; i++) {
    // Yield during long clips so cancellation can interrupt serialization.
    if (i && i % 96 === 0) {
      await new Promise(resolve => setImmediate(resolve));
      checkCancelled();
    }
    const points = frames[i];
    if (points instanceof Float32Array) {
      check(points.length === 3 * uv.length);
      for (let j = 0; j < points.length; j++) {
        const value = points[j];
        check(Number.isFinite(value) && Math.abs(value) <= 2048);
        offset = data.writeFloatLE(value, offset);
      }
    } else {
      coordinates(points, 3);
    }
  }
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
  const { duration, jpeg, wav } = payload || {};
  check(Number.isInteger(duration) && duration >= 2 && duration <= MAX_SECONDS);
  const image = canvasJpeg(jpeg);
  const audio = wav == null ? null : pcmWav(wav, duration);
  check(image && (wav == null || audio));
  const mesh = await geometry(payload, checkCancelled);
  let dir;
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'schai-scene-'));
    await checkDiskSpace(dir, mesh.length + image.length + (audio?.length || 0) + MAX_SCENE_BYTES);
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
      const timer = setTimeout(() => { timedOut = true; stop(); }, Math.max(3 * 60, duration * 5) * 1000);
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
    if (!stat.isFile() || stat.size < 36 || stat.size > MAX_SCENE_BYTES) throw new SceneError('Неверный размер сцены.');
    const blend = await fs.readFile(output);
    checkCancelled();
    if (blend.length !== stat.size || blend.toString('latin1', 0, 12) !== 'BLENDER-v405' ||
        blend.toString('latin1', blend.length - 24, blend.length - 20) !== 'ENDB') {
      throw new SceneError('Blender вернул некорректный файл.');
    }
    return new Uint8Array(blend.buffer, blend.byteOffset, blend.byteLength);
  } catch (error) {
    if (error instanceof SceneError) throw error;
    if (error.code === 'ENOSPC') throw new SceneError(SPACE_ERROR);
    throw new SceneError('Не удалось создать локальную сцену Blender.');
  } finally {
    if (dir) {
      try { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
      catch { throw new SceneError('Не удалось удалить временные файлы сцены.'); }
    }
  }
}

module.exports = { createPortraitScene };
