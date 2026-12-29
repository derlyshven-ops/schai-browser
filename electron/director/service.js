'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { normalizeProject, INSTALL_URL } = require('./contract');

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_RENDER_MS = 10 * 60 * 1000;
const CHECK_MS = 500;
const FILENAME = 'schai-director.mp4';

function blenderCandidates(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return [
    '/Applications/Blender.app/Contents/MacOS/Blender',
    path.posix.join(os.homedir(), 'Applications', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
  ];
  if (platform !== 'win32') return [];
  const root = env.ProgramW6432 || env.ProgramFiles || 'C:\\Program Files';
  if (!path.win32.isAbsolute(root)) return [];
  return ['4.5','4.4','4.3'].map((version) =>
    path.win32.join(root, 'Blender Foundation', 'Blender ' + version, 'blender.exe'));
}

function locateBlender(platform = process.platform, resourcesPath, arch = process.arch) {
  let candidates;
  if (resourcesPath) {
    // Packaged builds use only their own runtime, never PATH or a user installation.
    let root;
    try { root = path.join(fs.realpathSync(resourcesPath), 'director'); } catch { return null; }
    if (platform === 'darwin') {
      candidates = [path.join(root, arch === 'x64' ? 'Blender-x64.app' : 'Blender.app', 'Contents', 'MacOS', 'Blender')];
    } else if (platform === 'win32') {
      candidates = [path.join(root, 'Blender', 'blender.exe')];
    } else return null;
  } else candidates = blenderCandidates(platform);
  for (const candidate of candidates) {
    try {
      if (!fs.lstatSync(candidate).isFile()) continue;
      const real = fs.realpathSync(candidate);
      // Don't follow shortcuts/symlinks into unrelated directories.
      if ((platform === 'win32' ? real.toLowerCase() : real) !==
          (platform === 'win32' ? candidate.toLowerCase() : candidate)) continue;
      fs.accessSync(candidate, platform === 'win32' ? fs.constants.R_OK : fs.constants.X_OK);
      return candidate;
    } catch (_) { /* check the next known installation */ }
  }
  return null;
}

function supportedVersion(output) {
  const match = /^Blender\s+(4)\.(\d+)(?:\.\d+)?(?:\s|$)/m.exec(output);
  return !!match && Number(match[2]) >= 3 && Number(match[2]) <= 5;
}

function childEnvironment(dir, platform = process.platform) {
  // Blender receives no account tokens, cookies, Python import paths, or app environment.
  const env = {
    HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir,
    TMPDIR: dir, TMP: dir, TEMP: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir,
    BLENDER_USER_CONFIG: dir, BLENDER_USER_SCRIPTS: dir, BLENDER_USER_DATAFILES: dir,
    BLENDER_USER_EXTENSIONS: dir, LANG: 'en_US.UTF-8',
  };
  if (platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    env.SystemRoot = root;
    env.WINDIR = root;
    env.PATH = path.win32.join(root, 'System32') + ';' + root;
  } else {
    env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  }
  return env;
}

function validMp4(bytes, maxBytes = MAX_BYTES) {
  // Bounded top-level ISO-BMFF structure check; do not parse arbitrary media files.
  if (!Buffer.isBuffer(bytes) || bytes.length < 32 || bytes.length > maxBytes) return false;
  let offset = 0;
  const seen = new Set();
  for (let n = 0; offset < bytes.length && n < 1024; n++) {
    if (offset + 8 > bytes.length) return false;
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const size = bytes.readUInt32BE(offset);
    if (size < 8 || size > bytes.length - offset || (n === 0 && (type !== 'ftyp' || size < 16))) return false;
    if ((type === 'moov' || type === 'mdat') && size <= 8) return false;
    seen.add(type);
    offset += size;
  }
  return offset === bytes.length && seen.has('moov') && seen.has('mdat');
}

function failed(code, error) { return { ok: false, code, error }; }

function createDirectorService({
  platform = process.platform, scriptPath, authorize, confirm,
  resourcesPath, findBlender = p => locateBlender(p, resourcesPath), spawnProcess = spawn, tempRoot = os.tmpdir(),
  timeoutMs = MAX_RENDER_MS, checkMs = CHECK_MS,
}) {
  let active = null;

  const capability = () => {
    const supported = platform === 'darwin' || platform === 'win32';
    const available = supported && !!findBlender(platform);
    return {
      ok: true, version: 1, available,
      ...(supported ? (available ? {} : { reason: 'blender-not-installed' }) :
        { reason: 'unsupported-platform' }), installUrl: INSTALL_URL,
    };
  };

  function stop(job, reason) {
    if (!job || job.stopped) return;
    job.stopped = reason;
    job.controller.abort();
    if (job.child && !job.child.killed) {
      try { job.child.kill('SIGKILL'); } catch (_) { /* close/error settles the job */ }
    }
  }

  async function run(job, executable, args, limit, outputPath) {
    const child = spawnProcess(executable, args, {
      cwd: job.dir, env: childEnvironment(job.dir, platform),
      shell: false, windowsHide: true, stdio: ['ignore','pipe','pipe'],
    });
    job.child = child;
    let log = '';
    const collect = (chunk) => {
      if (log.length < 65536) log += chunk.toString('utf8').slice(0, 65536 - log.length);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    return await new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => stop(job, 'timeout'), limit);
      const poll = setInterval(() => {
        if (!authorize(job.event, false)) stop(job, 'wrong-page');
        if (outputPath) {
          try { if (fs.statSync(outputPath).size > MAX_BYTES) stop(job, 'too-large'); }
          catch (_) { /* Blender has not opened the output yet */ }
        }
      }, checkMs);
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearInterval(poll);
        job.child = null;
        if (error) reject(error); else resolve(value);
      };
      child.once('error', (error) => finish(error));
      child.once('close', (code) => finish(null, { code, log }));
      if (job.stopped) {
        try { child.kill('SIGKILL'); } catch (_) { /* event completes */ }
      }
    });
  }

  async function perform(job, project) {
    try {
      const executable = findBlender(platform);
      if (!executable) return failed('blender-not-installed', resourcesPath ? 'Не найден встроенный Blender. Переустановите Schai Browser.' : 'Установите Blender 4.3–4.5 с официального сайта.');
      const accepted = await confirm(project.duration, job.controller.signal);
      if (job.stopped) return failed(job.stopped, 'Рендер отменён.');
      if (!accepted) return failed('cancelled', 'Рендер отменён.');
      if (!authorize(job.event, true)) return failed('wrong-page', 'Откройте вкладку «Blender» в Schai GPT и оставьте её активной.');
      job.dir = await fsp.mkdtemp(path.join(tempRoot, 'schai-director-'));
      // mkdtemp is owner-private on POSIX. Only these fixed filenames are used.
      await fsp.chmod(job.dir, 0o700);
      const inputPath = path.join(job.dir, 'scene.json');
      const outputPath = path.join(job.dir, 'preview.mp4');
      await fsp.writeFile(inputPath, JSON.stringify(project), { mode: 0o600, flag: 'wx' });
      if (job.stopped) return failed(job.stopped, 'Рендер отменён.');
      // First launch may include OS verification of the full bundled program.
      const version = await run(job, executable, ['--version'], resourcesPath ? 90000 : 15000);
      if (job.stopped) return failed(job.stopped, 'Рендер отменён или превышено время ожидания.');
      if (version.code !== 0 || !supportedVersion(version.log)) {
        return failed('incompatible-blender', resourcesPath ? 'Ошибка запуска встроенного Blender. Переустановите Schai Browser.' : 'Нужен Blender 4.3–4.5.');
      }
      const result = await run(job, executable, [
        '--background', '--factory-startup', '--disable-autoexec', '--threads', '2',
        '--python-exit-code', '1', '--python', scriptPath, '--', inputPath, outputPath,
      ], timeoutMs, outputPath);
      if (job.stopped) return failed(job.stopped,
        job.stopped === 'timeout' ? 'Превышено время локального рендера.' :
          job.stopped === 'too-large' ? 'Видео превышает допустимые 20 МБ.' : 'Рендер отменён.');
      if (result.code !== 0 || !authorize(job.event, false)) return failed('render-failed', 'Blender не завершил рендер.');
      const stat = await fsp.lstat(outputPath);
      if (!stat.isFile() || stat.size < 32 || stat.size > MAX_BYTES) return failed('bad-output', 'Blender вернул некорректное видео.');
      const video = await fsp.readFile(outputPath);
      if (video.length !== stat.size || !validMp4(video)) {
        return failed('bad-output', 'Blender не вернул MP4.');
      }
      // Send only this generated video, not a filesystem path.
      if (!authorize(job.event, false) || job.stopped) return failed('wrong-page', 'Студия закрыта.');
      return { ok: true, video: new Uint8Array(video), mime: 'video/mp4', filename: FILENAME, byteLength: video.length };
    } catch (_) {
      return failed(job.stopped || 'render-failed', job.stopped ? 'Рендер отменён.' : 'Не удалось завершить локальный рендер Blender.');
    } finally {
      if (job.dir) {
        try { await fsp.rm(job.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
        catch (_) { /* best effort on OS-locked files, no caller paths */ }
      }
    }
  }

  function render(event, raw) {
    if (!authorize(event, true)) return Promise.resolve(failed('wrong-page', 'Откройте вкладку «Blender» в Schai GPT и оставьте её активной.'));
    if (active) return Promise.resolve(failed('busy', 'Дождитесь завершения или отмените предыдущий рендер.'));
    const project = normalizeProject(raw);
    if (!project) return Promise.resolve(failed('invalid-project', 'Некорректная сцена Blender.'));
    if (platform !== 'darwin' && platform !== 'win32') return Promise.resolve(failed('unsupported-platform', 'Локальный рендер доступен на Mac и Windows.'));
    const job = { event, sender: event.sender, frame: event.senderFrame, dir: null, child: null, stopped: null, controller: new AbortController() };
    // Reserve the slot before awaiting the confirmation dialog.
    active = job;
    const onClose = () => stop(job, 'cancelled');
    const onNavigation = () => { if (!authorize(event, false)) stop(job, 'wrong-page'); };
    job.sender.on('destroyed', onClose);
    job.sender.on('did-navigate', onNavigation);
    job.sender.on('did-navigate-in-page', onNavigation);
    job.done = perform(job, project).finally(() => {
      job.sender.removeListener('destroyed', onClose);
      job.sender.removeListener('did-navigate', onNavigation);
      job.sender.removeListener('did-navigate-in-page', onNavigation);
      if (active === job) active = null;
    });
    return job.done;
  }

  function cancel(event) {
    if (!authorize(event, false) || !active || active.sender !== event.sender ||
        active.frame !== event.senderFrame) return failed('no-job', 'Нет активного рендера в этой вкладке.');
    stop(active, 'cancelled');
    return { ok: true };
  }

  async function shutdown() {
    const job = active;
    if (!job) return;
    stop(job, 'cancelled');
    await job.done;
  }
  return { capability, render, cancel, shutdown, hasActive: () => !!active };
}

module.exports = { blenderCandidates, locateBlender, supportedVersion, childEnvironment, createDirectorService, validMp4, MAX_BYTES };
