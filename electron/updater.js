'use strict';

/**
 * Centralized updates from https://browser.schai.ru/desktop/
 *
 * Flow:
 * 1) Auto-check once per 24 hours across launches discovers a newer version
 * 2) UI shows a banner — user clicks «Обновить»
 * 3) Download → verify → quit → install helper → relaunch
 *
 * Channels:
 *  A) NSIS Setup silent (`/S --updated --force-run`) for Programs\Schai installs
 *  B) signed latest.json + zip swap for portable (app\ + parent launcher)
 *  C) electron-updater (latest.yml) fallback if latest.json fails
 *
 * Critical Windows note: Electron/Chromium Job Object kills plain child processes
 * on app.exit(). Helpers MUST be launched via WScript/start breakaway.
 */

const { app, BrowserWindow, Notification, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const { loadConfig, saveConfig } = require('./agent/config');
const { schaiFetch } = require('./agent/http-fetch');

let autoUpdater = null;
let stagedMacUpdate = null;
let checking = false;
let applying = false;
let updateReady = false;
let pendingZipMeta = null;
let lastStatus = { state: 'idle', message: 'Обновления ещё не проверялись' };
let notify = () => {};
let intervalId = null;
let userDataPathRef = '';
let scheduled = false;
let lastOfferedVersion = '';

const DEFAULT_FEED = 'https://browser.schai.ru/desktop/';
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

const UPDATES_SUPPORTED = process.platform === 'win32' || process.platform === 'darwin';
const UNSUPPORTED_MSG =
  'Автообновление для этой платформы недоступно. Скачайте сборку с browser.schai.ru.';

function normalizeNotes(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 12);
  }
  const text = String(raw || '').trim();
  if (!text) return [];
  return text
    .split(/\r?\n|•|·|;/)
    .map((x) => x.replace(/^[-–—*]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 12);
}

function setStatus(state, message, extra = {}) {
  lastStatus = { state, message, at: new Date().toISOString(), ...extra };
  notify({ type: 'update', ...lastStatus });
  return lastStatus;
}

function defaultUserDataDir() {
  if (process.platform === 'darwin') {
    return path.join(
      process.env.HOME || '',
      'Library',
      'Application Support',
      'Schai'
    );
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || '', 'Schai');
  }
  return path.join(process.env.HOME || '', '.config', 'Schai');
}

function updateLogPath() {
  try {
    return path.join(userDataPathRef || app.getPath('userData'), 'update.log');
  } catch (_) {
    return path.join(defaultUserDataDir(), 'update.log');
  }
}

function updateResultPath() {
  try {
    return path.join(userDataPathRef || app.getPath('userData'), 'update-result.json');
  } catch (_) {
    return path.join(defaultUserDataDir(), 'update-result.json');
  }
}

function updatePendingPath() {
  try {
    return path.join(userDataPathRef || app.getPath('userData'), 'update-pending.json');
  } catch (_) {
    return path.join(defaultUserDataDir(), 'update-pending.json');
  }
}

function manualInstallHint() {
  if (process.platform === 'darwin') {
    return 'Установите DMG с https://browser.schai.ru/ один раз.';
  }
  return 'Установите Setup с https://browser.schai.ru/';
}

function logUpdate(line) {
  try {
    const file = updateLogPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch (_) {
    /* ignore */
  }
}

function lastCheckAtMs(cfg) {
  const t = Date.parse(cfg && cfg.lastUpdateCheckAt);
  return Number.isFinite(t) ? t : 0;
}

function markUpdateChecked(userDataPath,version) {
  try {
    const dir=userDataPath || userDataPathRef;
    const patch={lastUpdateCheckAt:new Date().toISOString()};
    if (version!==undefined) patch.updateAvailableVersion=version;
    saveConfig(dir,patch);
    scheduleCheck(dir,CHECK_EVERY_MS);
  } catch (err) {
    scheduleCheck(userDataPath || userDataPathRef,CHECK_EVERY_MS);
    logUpdate('markUpdateChecked failed: ' + (err.message || err));
  }
}

function remainingTime(cfg, now=Date.now()) {
  const last=lastCheckAtMs(cfg);
  // Clock changes must not lock a user out of updates.
  return !last || last>now ? 0 : Math.max(0,CHECK_EVERY_MS-(now-last));
}

function scheduleCheck(dir,delay) {
  if (!scheduled) return;
  clearTimeout(intervalId);
  intervalId=setTimeout(()=>checkIfDue(dir),Math.max(400,delay));
  intervalId.unref?.();
}

function snoozeUpdate(userDataPath, version, hours = 24) {
  const remote = String(version || lastStatus.version || '');
  try {
    saveConfig(userDataPath || userDataPathRef, {
      updateSnoozeUntil: new Date(Date.now() + hours * 60 * 60 * 1000).toISOString(),
      updateSnoozedVersion: remote,
    });
    if (lastStatus.version===remote) lastStatus={...lastStatus,showDialog:false,snoozed:true};
    lastOfferedVersion='';
    scheduleReminder(userDataPath || userDataPathRef);
    logUpdate(`snooze ${remote} for ${hours}h`);
  } catch (err) {
    logUpdate('snooze failed: ' + (err.message || err));
  }
  return lastStatus;
}

let reminder;
function scheduleReminder(dir) {
  clearTimeout(reminder);
  const cfg=loadConfig(dir);
  const delay=Date.parse(cfg.updateSnoozeUntil)-Date.now();
  if (!(delay>0 && delay<=CHECK_EVERY_MS)) return;
  reminder=setTimeout(()=>{
    const now=loadConfig(dir);
    const version=now.updateAvailableVersion;
    if (now.autoUpdate===false || !version || version!==now.updateSnoozedVersion ||
        compareSemver(version,app.getVersion())<=0 || !shouldShowUpdatePrompt(now,version) ||
        checking || applying) return;
    const ready=stagedMacUpdate?.meta.version===version || updateReady;
    const message=ready ? 'Schai '+version+' готова к установке.' : 'Доступна новая версия Schai '+version+'.';
    offerUpdateToast(version,message);
    setStatus(ready?'ready':'available',message,{version,canInstall:true,showDialog:true,reminder:true});
  },delay);
  reminder.unref?.();
}

function shouldShowUpdatePrompt(cfg, version) {
  const remote = String(version || '');
  if (!remote) return true;
  const snoozed = String(cfg.updateSnoozedVersion || '');
  if (snoozed && snoozed !== remote) return true;
  const until = Date.parse(cfg.updateSnoozeUntil);
  if (Number.isFinite(until) && Date.now() < until && snoozed === remote) return false;
  return true;
}

function offerUpdateToast(version, message) {
  if (lastOfferedVersion === String(version || '')) return;
  lastOfferedVersion = String(version || '');
  try {
    if (Notification.isSupported()) {
      const n = new Notification({
        title: version ? `Доступна Schai ${version}` : 'Доступно обновление Schai',
        body: String(message || 'Нажмите «Обновить», чтобы установить.'),
      });
      n.on('click', () => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
        }
      });
      n.show();
    }
  } catch (_) {
    /* ignore */
  }
}

function checkIfDue(userDataPath) {
  const dir=userDataPath || userDataPathRef;
  const cfg=loadConfig(dir);
  const left=remainingTime(cfg);
  if (left || cfg.autoUpdate===false || stagedMacUpdate) {
    scheduleCheck(dir,left || CHECK_EVERY_MS);
    return lastStatus;
  }
  if (checking || applying) {
    scheduleCheck(dir,60000);
    return lastStatus;
  }
  // Reserve the slot before I/O so concurrent focus, resume and timer
  // events (or an offline restart) do not initiate duplicate requests.
  markUpdateChecked(dir);
  return checkForUpdates(dir);
}

function writePending(meta) {
  try {
    fs.mkdirSync(path.dirname(updatePendingPath()), { recursive: true });
    fs.writeFileSync(
      updatePendingPath(),
      JSON.stringify(
        {
          expected: String(meta.version || ''),
          channel: meta.channel || '',
          at: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
  } catch (err) {
    logUpdate('writePending failed: ' + (err.message || err));
  }
}

function consumeUpdateResult() {
  const resultFile = updateResultPath();
  const pendingFile = updatePendingPath();
  let result = null;
  let pending = null;
  try {
    if (fs.existsSync(resultFile)) {
      result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      fs.unlinkSync(resultFile);
    }
  } catch (_) {
    /* ignore */
  }
  try {
    if (fs.existsSync(pendingFile)) {
      pending = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
      fs.unlinkSync(pendingFile);
    }
  } catch (_) {
    /* ignore */
  }
  return { result, pending };
}

function reportPostUpdateStatus() {
  const { result, pending } = consumeUpdateResult();
  const local = app.getVersion();
  const logHint = updateLogPath();

  if (result) {
    const expected = String(result.expected || pending?.expected || '');
    if (result.ok && (!expected || compareSemver(local, expected) >= 0)) {
      logUpdate(`post-update OK local=${local} expected=${expected}`);
      setStatus('uptodate', `Schai успешно обновлён до ${local}.`, {
        version: local,
        justUpdated: true,
        showDialog: true,
        canInstall: false,
      });
      return true;
    }
    if (expected && compareSemver(local, expected) >= 0) {
      logUpdate(
        `post-update recovered local=${local} expected=${expected} msg=${result.message || ''}`
      );
      setStatus('uptodate', `Schai ${local} уже установлен.`, {
        version: local,
        justUpdated: true,
        showDialog: false,
        canInstall: false,
      });
      return true;
    }
    logUpdate(
      `post-update FAIL local=${local} expected=${expected} got=${result.got || ''} msg=${result.message || ''}`
    );
    setStatus(
      'error',
      `Автоустановка не удалась (${result.message || 'см. лог'}). Лог: ${logHint}. ${manualInstallHint()}`,
      {
        version: expected || local,
        showDialog: true,
        canInstall: false,
        justUpdated: false,
      }
    );
    return true;
  }

  if (pending?.expected) {
    const expected = String(pending.expected);
    if (compareSemver(local, expected) >= 0) {
      logUpdate(`post-update OK (pending) local=${local}`);
      setStatus('uptodate', `Schai успешно обновлён до ${local}.`, {
        version: local,
        justUpdated: true,
        showDialog: true,
        canInstall: false,
      });
      return true;
    }
    logUpdate(`post-update mismatch local=${local} expected=${expected}`);
    setStatus(
      'error',
      `Обновление до ${expected} не применилось (сейчас ${local}). Лог: ${logHint}. ${manualInstallHint()}`,
      {
        version: expected,
        showDialog: true,
        canInstall: false,
      }
    );
    return true;
  }
  return false;
}

function getFeedUrl(userDataPath) {
  const cfg = loadConfig(userDataPath || userDataPathRef);
  const configured = app.isPackaged
    ? DEFAULT_FEED
    : process.env.SCHAI_UPDATE_URL || cfg.updateFeedUrl || DEFAULT_FEED;
  return requireHttpsUrl(configured, 'Update feed').href.replace(/\/?$/, '/');
}

function requireHttpsUrl(value, label) {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:') throw new Error(`${label}: разрешён только HTTPS`);
  return url;
}

function updatePublicKey() {
  const candidates = [
    process.env.SCHAI_UPDATE_PUBLIC_KEY_FILE,
    path.join(process.resourcesPath || '', 'update-public-key.pem'),
    path.join(__dirname, '../build/update-public-key.pem'),
    path.join(__dirname, 'update-public-key.pem'),
    path.join(__dirname, '../../build/update-public-key.pem'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    } catch (_) {
      /* next */
    }
  }
  throw new Error('Нет закреплённого публичного ключа обновлений; unsigned update запрещён');
}

function signedMetadataPayload(meta) {
  return `${String(meta.version || '')}\n${String(meta.zip || meta.url || '')}\n${String(meta.sha512 || '').toLowerCase()}`;
}

function verifyMetadataSignature(meta) {
  if (meta.signatureAlgorithm !== 'ed25519' || !meta.signature) {
    throw new Error('latest.json не подписан Ed25519');
  }
  const ok = crypto.verify(
    null,
    Buffer.from(signedMetadataPayload(meta), 'utf8'),
    updatePublicKey(),
    Buffer.from(String(meta.signature), 'base64')
  );
  if (!ok) throw new Error('Неверная подпись latest.json');
}

function verifyFileSha512(file, expected) {
  const want = String(expected || '').trim().toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(want)) throw new Error('Некорректный SHA-512 обновления');
  const got = crypto.createHash('sha512').update(fs.readFileSync(file)).digest('hex');
  const ok = crypto.timingSafeEqual(Buffer.from(got, 'hex'), Buffer.from(want, 'hex'));
  if (!ok) throw new Error('SHA-512 обновления не совпадает');
}

function isMacUpdateMeta(meta) {
  if (!meta || typeof meta !== 'object') return false;
  const zip = String(meta.zip || meta.url || '');
  const dmg = String(meta.dmg || meta.installer || '');
  const combined = `${zip} ${dmg}`.toLowerCase();
  if (!combined.trim()) return false;
  if (/\.exe(\?|$)|win-unpacked|windows|\.msi(\?|$)/i.test(combined)) return false;
  return /mac|darwin|\.dmg(\?|$)|-mac-/.test(combined);
}

function initUpdater({ userDataPath, onEvent }) {
  userDataPathRef = userDataPath;
  notify = onEvent || notify;

  try {
    logUpdate(
      `init platform=${process.platform} packaged=${!!app.isPackaged} version=${app.getVersion()} autoUpdate=${loadConfig(userDataPath).autoUpdate !== false} log=${updateLogPath()}`
    );
  } catch (_) {
    /* ignore */
  }

  if (!UPDATES_SUPPORTED) {
    setStatus('disabled', UNSUPPORTED_MSG, { canInstall: false, showDialog: false });
    return;
  }

  const cfg = loadConfig(userDataPath);
  if (cfg.autoUpdate === false) {
    setStatus('disabled', 'Автопроверка обновлений выключена в настройках.');
    // Still surface a failed/successful apply from a previous session.
    reportPostUpdateStatus();
    return;
  }

  if (!app.isPackaged) {
    setStatus(
      'dev',
      'Dev-режим: проверка latest.json доступна, установка — в Schai.exe.'
    );
  }

  // Optional electron-updater channel (only if feed has latest.yml).
  try {
    ({ autoUpdater } = require('electron-updater'));
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;
    const feed = getFeedUrl(userDataPath);
    try {
      autoUpdater.setFeedURL({ provider: 'generic', url: feed });
    } catch (err) {
      logUpdate('setFeedURL: ' + err.message);
    }

    autoUpdater.on('update-available', (info) => {
      markUpdateChecked(userDataPath,info.version);
      const showDialog=shouldShowUpdatePrompt(loadConfig(userDataPath),info.version);
      if (showDialog) offerUpdateToast(info.version,'Нажмите «Обновить» для установки.');
      checking = false;
      updateReady = false;
      setStatus(
        'available',
        `Доступна версия ${info.version}. Нажмите «Обновить», чтобы скачать и установить.`,
        { version: info.version, canInstall: true, channel: 'nsis', showDialog, snoozed:!showDialog }
      );
    });
    autoUpdater.on('update-downloaded', (info) => {
      checking = false;
      applying = false;
      updateReady = true;
      setStatus(
        'ready',
        `Версия ${info.version} скачана. Нажмите «Обновить», чтобы перезапустить.`,
        { version: info.version, canInstall: true, channel: 'nsis', showDialog:shouldShowUpdatePrompt(loadConfig(userDataPath),info.version) }
      );
    });
    autoUpdater.on('download-progress', (p) => {
      setStatus('downloading', `Скачиваю обновление… ${Math.round(p.percent || 0)}%`, {
        percent: p.percent,
        canInstall: false,
      });
    });
    autoUpdater.on('error', (err) => {
      logUpdate('electron-updater error: ' + (err?.message || err));
    });
  } catch (err) {
    logUpdate('electron-updater unavailable: ' + err.message);
  }

  // Show success/error from previous install attempt before the next probe.
  reportPostUpdateStatus();

  scheduled=true;
  scheduleReminder(userDataPath);
  const left=remainingTime(cfg);
  const version=String(cfg.updateAvailableVersion || '');
  if (left && !lastStatus.justUpdated && lastStatus.state !== 'error') {
    // Only restore a banner. Installation still requires fresh signed metadata.
    if (/^\d+\.\d+\.\d+$/.test(version) && compareSemver(version,app.getVersion())>0) {
      if (shouldShowUpdatePrompt(cfg,version)) {
        setStatus('available','Доступна Schai '+version+'. Нажмите «Обновить» для проверки и установки.',{
          version,canInstall:true,showDialog:false
        });
      }
    } else if (lastStatus.state==='idle') {
      setStatus('idle','Следующая проверка обновлений — '+new Date(Date.now()+left).toLocaleString('ru-RU')+'.',{showDialog:false});
    }
  }
  logUpdate('next daily check in '+left+'ms');
  scheduleCheck(userDataPath,left);
  try {
    powerMonitor.on('resume', () => checkIfDue(userDataPath));
  } catch (_) {
    /* ignore */
  }
}

function compareSemver(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

async function fetchJson(url) {
  requireHttpsUrl(url, 'URL метаданных');
  const res = await schaiFetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

async function downloadFile(url, dest, onProgress) {
  requireHttpsUrl(url, 'URL обновления');
  const res = await schaiFetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  if (!res.body || !total || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(dest, buf);
    if (onProgress) onProgress(100);
    return dest;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    received += value.byteLength;
    if (onProgress && total) onProgress(Math.min(99, Math.round((received / total) * 100)));
  }
  fs.writeFileSync(dest, Buffer.concat(chunks));
  if (onProgress) onProgress(100);
  return dest;
}

/** Resolve which on-disk install the running process belongs to. */
function resolveInstallLayout() {
  const execPath = process.execPath;
  const appDir = app.isPackaged ? path.dirname(execPath) : path.join(__dirname, '..');
  const parentDir = path.dirname(appDir);
  const parentLauncher = path.join(parentDir, 'Schai.exe');
  let portableLauncher = '';
  try {
    if (
      app.isPackaged &&
      path.basename(appDir).toLowerCase() === 'app' &&
      fs.existsSync(parentLauncher)
    ) {
      const sz = fs.statSync(parentLauncher).size;
      // Real Electron build is >50MB; C# SchaiLauncher is ~300–500KB.
      if (sz > 0 && sz < 5_000_000) portableLauncher = parentLauncher;
    }
  } catch (_) {
    /* ignore */
  }

  const isNsis =
    fs.existsSync(path.join(appDir, 'Uninstall Schai.exe')) ||
    /[\\/]Programs[\\/]Schai[\\/]?$/i.test(appDir);

  const relaunchExe = portableLauncher || path.join(appDir, 'Schai.exe');

  return {
    appDir,
    execPath,
    relaunchExe,
    portableLauncher,
    isNsis,
    isPortable: !!portableLauncher,
  };
}

/**
 * Write a hidden helper that:
 *  - waits for this PID to exit
 *  - renames locked Schai.exe / app.asar out of the way
 *  - robocopies staged files into the running install dir
 *  - verifies ProductVersion before relaunch
 *  - relaunches ONLY on success
 */
function writeSwapScript({
  currentAppDir,
  nextAppDir,
  relaunchExe,
  waitPid,
  logFile,
  resultFile,
  expectedVersion,
}) {
  const script = path.join(app.getPath('temp'), `schai-apply-update-${Date.now()}.cmd`);
  const expected = String(expectedVersion || '').replace(/"/g, '');
  const content = [
    '@echo off',
    'setlocal EnableExtensions EnableDelayedExpansion',
    `set "LOG=${logFile.replace(/"/g, '')}"`,
    `set "RESULT=${resultFile.replace(/"/g, '')}"`,
    `set "EXPECTED=${expected}"`,
    'if not exist "%APPDATA%\\Schai" mkdir "%APPDATA%\\Schai" >nul 2>&1',
    'echo [%date% %time%] swap start pid=' + String(waitPid || '') + ' >> "%LOG%"',
    `echo [%date% %time%] dest=${currentAppDir.replace(/"/g, '')} >> "%LOG%"`,
    `echo [%date% %time%] src=${nextAppDir.replace(/"/g, '')} >> "%LOG%"`,
    `echo [%date% %time%] expected=%EXPECTED% >> "%LOG%"`,
    '',
    `set "WAITPID=${waitPid || 0}"`,
    'set /a WAITED=0',
    'if not "%WAITPID%"=="0" goto wait_pid',
    'goto settle',
    '',
    ':wait_pid',
    'tasklist /FI "PID eq %WAITPID%" 2>NUL | findstr /I /C:"%WAITPID%" >NUL',
    'if errorlevel 1 (',
    '  echo [%date% %time%] PID exited after !WAITED! ticks >> "%LOG%"',
    '  goto settle',
    ')',
    'ping 127.0.0.1 -n 2 >NUL',
    'set /a WAITED+=1',
    'if !WAITED! LSS 120 goto wait_pid',
    'echo [%date% %time%] ERROR: PID still alive after wait — abort swap >> "%LOG%"',
    'echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"app did not exit","at":"%DATE% %TIME%"} > "%RESULT%"',
    'goto end_no_relaunch',
    '',
    ':settle',
    'REM Settle file handles (AV / Explorer)',
    'ping 127.0.0.1 -n 3 >NUL',
    '',
    `set "DEST=${currentAppDir.replace(/"/g, '')}"`,
    `set "SRC=${nextAppDir.replace(/"/g, '')}"`,
    `set "RELAUNCH=${relaunchExe.replace(/"/g, '')}"`,
    '',
    'if not exist "%SRC%\\Schai.exe" (',
    '  echo [%date% %time%] ERROR: staged Schai.exe missing >> "%LOG%"',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"staged Schai.exe missing","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    'if not exist "%DEST%" mkdir "%DEST%" >nul 2>&1',
    '',
    'REM Rename locked binaries so replacements can be written (classic Windows update trick)',
    'if exist "%DEST%\\Schai.exe" (',
    '  del /F /Q "%DEST%\\Schai.exe.schaiold" >nul 2>&1',
    '  move /Y "%DEST%\\Schai.exe" "%DEST%\\Schai.exe.schaiold" >> "%LOG%" 2>&1',
    '  if exist "%DEST%\\Schai.exe" (',
    '    echo [%date% %time%] ERROR: cannot rename locked Schai.exe >> "%LOG%"',
    '    echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"Schai.exe locked","at":"%DATE% %TIME%"} > "%RESULT%"',
    '    goto end_no_relaunch',
    '  )',
    ')',
    'if exist "%DEST%\\resources\\app.asar" (',
    '  del /F /Q "%DEST%\\resources\\app.asar.schaiold" >nul 2>&1',
    '  move /Y "%DEST%\\resources\\app.asar" "%DEST%\\resources\\app.asar.schaiold" >> "%LOG%" 2>&1',
    '  if exist "%DEST%\\resources\\app.asar" (',
    '    echo [%date% %time%] ERROR: cannot rename locked app.asar >> "%LOG%"',
    '    call :rollback_swap',
    '    echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"app.asar locked","at":"%DATE% %TIME%"} > "%RESULT%"',
    '    goto end_no_relaunch',
    '  )',
    ')',
    'if exist "%DEST%\\resources\\app.asar.unpacked" (',
    '  if exist "%DEST%\\resources\\app.asar.unpacked.schaiold" rmdir /S /Q "%DEST%\\resources\\app.asar.unpacked.schaiold" >nul 2>&1',
    '  move /Y "%DEST%\\resources\\app.asar.unpacked" "%DEST%\\resources\\app.asar.unpacked.schaiold" >> "%LOG%" 2>&1',
    ')',
    '',
    'robocopy "%SRC%" "%DEST%" /E /IS /IT /R:8 /W:2 /NFL /NDL /NJH /NJS /NC /NS /NP',
    'set "RC=!ERRORLEVEL!"',
    'if "!RC!"=="" set "RC=-1"',
    'echo [%date% %time%] robocopy exit=!RC! >> "%LOG%"',
    'REM Robocopy success is ONLY 0-7. Crashes yield huge/negative codes that skip "GEQ 8".',
    'set "RCOK=0"',
    'if !RC! GEQ 0 if !RC! LEQ 7 set "RCOK=1"',
    'if "!RCOK!"=="0" (',
    '  echo [%date% %time%] ERROR: robocopy failed >> "%LOG%"',
    '  call :rollback_swap',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"robocopy failed","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    '',
    'if not exist "%DEST%\\Schai.exe" (',
    '  echo [%date% %time%] ERROR: dest Schai.exe missing after copy >> "%LOG%"',
    '  call :rollback_swap',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"dest Schai.exe missing","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    'if not exist "%DEST%\\resources\\app.asar" (',
    '  echo [%date% %time%] ERROR: dest app.asar missing after copy >> "%LOG%"',
    '  call :rollback_swap',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"dest app.asar missing","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    '',
    'REM Verify ProductVersion before relaunch — never start the old binary',
    'set "GOT="',
    'for /f "usebackq delims=" %%V in (`powershell.exe -NoProfile -WindowStyle Hidden -Command "(Get-Item -LiteralPath \'%DEST%\\Schai.exe\').VersionInfo.ProductVersion"`) do set "GOT=%%V"',
    'echo [%date% %time%] ProductVersion got=!GOT! expected=%EXPECTED% >> "%LOG%"',
    'if /I not "!GOT!"=="%EXPECTED%" (',
    '  echo [%date% %time%] ERROR: version mismatch after swap >> "%LOG%"',
    '  call :rollback_swap',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"!GOT!","message":"version mismatch after swap","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    '',
    'if not exist "%DEST%\\resources\\app.asar" (',
    '  echo [%date% %time%] ERROR: app.asar missing before relaunch >> "%LOG%"',
    '  call :rollback_swap',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"!GOT!","message":"app.asar missing before relaunch","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    'rmdir /S /Q "%SRC%" >nul 2>&1',
    'echo {"ok":true,"expected":"%EXPECTED%","got":"!GOT!","message":"swap ok","at":"%DATE% %TIME%"} > "%RESULT%"',
    'echo [%date% %time%] swap OK - relaunch "%RELAUNCH%" >> "%LOG%"',
    '',
    'if exist "%DEST%\\resources\\app.asar" if exist "%RELAUNCH%" (',
    '  start "" "%RELAUNCH%"',
    ') else if exist "%DEST%\\resources\\app.asar" if exist "%DEST%\\Schai.exe" (',
    '  start "" "%DEST%\\Schai.exe"',
    ') else (',
    '  echo [%date% %time%] ERROR: nothing to relaunch or app.asar missing >> "%LOG%"',
    '  call :rollback_swap',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"!GOT!","message":"asar missing, skip relaunch","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    'del /F /Q "%DEST%\\Schai.exe.schaiold" >nul 2>&1',
    'del /F /Q "%DEST%\\resources\\app.asar.schaiold" >nul 2>&1',
    'if exist "%DEST%\\resources\\app.asar.unpacked.schaiold" rmdir /S /Q "%DEST%\\resources\\app.asar.unpacked.schaiold" >nul 2>&1',
    'goto end',
    '',
    ':rollback_swap',
    'echo [%date% %time%] rollback from *.schaiold >> "%LOG%"',
    'if exist "%DEST%\\Schai.exe.schaiold" (',
    '  del /F /Q "%DEST%\\Schai.exe" >nul 2>&1',
    '  move /Y "%DEST%\\Schai.exe.schaiold" "%DEST%\\Schai.exe" >nul 2>&1',
    '  if not exist "%DEST%\\Schai.exe" copy /Y "%DEST%\\Schai.exe.schaiold" "%DEST%\\Schai.exe" >nul 2>&1',
    ')',
    'if exist "%DEST%\\resources\\app.asar.schaiold" (',
    '  del /F /Q "%DEST%\\resources\\app.asar" >nul 2>&1',
    '  move /Y "%DEST%\\resources\\app.asar.schaiold" "%DEST%\\resources\\app.asar" >nul 2>&1',
    '  if not exist "%DEST%\\resources\\app.asar" copy /Y "%DEST%\\resources\\app.asar.schaiold" "%DEST%\\resources\\app.asar" >nul 2>&1',
    ')',
    'if exist "%DEST%\\resources\\app.asar.unpacked.schaiold" (',
    '  if exist "%DEST%\\resources\\app.asar.unpacked" rmdir /S /Q "%DEST%\\resources\\app.asar.unpacked" >nul 2>&1',
    '  move /Y "%DEST%\\resources\\app.asar.unpacked.schaiold" "%DEST%\\resources\\app.asar.unpacked" >nul 2>&1',
    ')',
    'if exist "%DEST%\\resources\\app.asar" (',
    '  echo [%date% %time%] rollback restored app.asar >> "%LOG%"',
    ') else (',
    '  echo [%date% %time%] ERROR: dest still has no app.asar after rollback >> "%LOG%"',
    ')',
    'exit /b 0',
    '',
    ':end_no_relaunch',
    'echo [%date% %time%] abort without relaunch — see update-result.json >> "%LOG%"',
    '',
    ':end',
    'ping 127.0.0.1 -n 2 >NUL',
    'del "%~f0" >nul 2>&1',
    'endlocal',
  ].join('\r\n');
  fs.writeFileSync(script, content, 'utf8');
  return script;
}

function writeNsisSilentScript({
  installerPath,
  waitPid,
  logFile,
  resultFile,
  expectedVersion,
  installDir,
  relaunchExe,
}) {
  const script = path.join(app.getPath('temp'), `schai-nsis-update-${Date.now()}.cmd`);
  const expected = String(expectedVersion || '').replace(/"/g, '');
  const dest = String(installDir || '').replace(/"/g, '');
  const relaunch = String(relaunchExe || path.join(dest, 'Schai.exe')).replace(/"/g, '');
  // /D= must be last and unquoted (NSIS quirk).
  const setupArgs = `/S --updated --force-run /D=${dest}`;
  const content = [
    '@echo off',
    'setlocal EnableExtensions EnableDelayedExpansion',
    `set "LOG=${logFile.replace(/"/g, '')}"`,
    `set "RESULT=${resultFile.replace(/"/g, '')}"`,
    `set "EXPECTED=${expected}"`,
    `set "SETUP=${installerPath.replace(/"/g, '')}"`,
    `set "DEST=${dest}"`,
    `set "RELAUNCH=${relaunch}"`,
    'if not exist "%APPDATA%\\Schai" mkdir "%APPDATA%\\Schai" >nul 2>&1',
    'echo [%date% %time%] nsis silent start >> "%LOG%"',
    'echo [%date% %time%] setup=%SETUP% >> "%LOG%"',
    'echo [%date% %time%] dest=%DEST% expected=%EXPECTED% >> "%LOG%"',
    `set "WAITPID=${waitPid || 0}"`,
    'set /a WAITED=0',
    'if "%WAITPID%"=="0" goto run_setup',
    ':wait_pid',
    'tasklist /FI "PID eq %WAITPID%" 2>NUL | findstr /I /C:"%WAITPID%" >NUL',
    'if errorlevel 1 (',
    '  echo [%date% %time%] PID exited after !WAITED! ticks >> "%LOG%"',
    '  goto run_setup',
    ')',
    'ping 127.0.0.1 -n 2 >NUL',
    'set /a WAITED+=1',
    'if !WAITED! LSS 120 goto wait_pid',
    'echo [%date% %time%] WARN: PID still alive — trying setup anyway >> "%LOG%"',
    ':run_setup',
    'ping 127.0.0.1 -n 2 >NUL',
    'if not exist "%SETUP%" (',
    '  echo [%date% %time%] ERROR: setup missing >> "%LOG%"',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"setup missing","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    `start /wait "" "%SETUP%" ${setupArgs}`,
    'set "RC=!ERRORLEVEL!"',
    'echo [%date% %time%] nsis exit=!RC! >> "%LOG%"',
    'if not exist "%DEST%\\Schai.exe" (',
    '  echo [%date% %time%] ERROR: Schai.exe missing after nsis >> "%LOG%"',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"","message":"nsis did not install Schai.exe","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    'set "GOT="',
    'for /f "usebackq delims=" %%V in (`powershell.exe -NoProfile -WindowStyle Hidden -Command "(Get-Item -LiteralPath \'%DEST%\\Schai.exe\').VersionInfo.ProductVersion"`) do set "GOT=%%V"',
    'echo [%date% %time%] ProductVersion got=!GOT! expected=%EXPECTED% >> "%LOG%"',
    'if /I not "!GOT!"=="%EXPECTED%" (',
    '  echo [%date% %time%] ERROR: version mismatch after nsis >> "%LOG%"',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"!GOT!","message":"version mismatch after nsis","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    'if not exist "%DEST%\\resources\\app.asar" (',
    '  echo [%date% %time%] ERROR: app.asar missing after nsis — skip relaunch >> "%LOG%"',
    '  echo {"ok":false,"expected":"%EXPECTED%","got":"!GOT!","message":"nsis dest app.asar missing","at":"%DATE% %TIME%"} > "%RESULT%"',
    '  goto end_no_relaunch',
    ')',
    'echo {"ok":true,"expected":"%EXPECTED%","got":"!GOT!","message":"nsis ok","at":"%DATE% %TIME%"} > "%RESULT%"',
    'echo [%date% %time%] nsis OK - relaunch "%RELAUNCH%" >> "%LOG%"',
    'if exist "%DEST%\\resources\\app.asar" if exist "%RELAUNCH%" (',
    '  start "" "%RELAUNCH%"',
    ') else if exist "%DEST%\\resources\\app.asar" if exist "%DEST%\\Schai.exe" (',
    '  start "" "%DEST%\\Schai.exe"',
    ') else (',
    '  echo [%date% %time%] ERROR: nsis nothing to relaunch or asar missing >> "%LOG%"',
    ')',
    'goto end',
    ':end_no_relaunch',
    'echo [%date% %time%] nsis abort without relaunch >> "%LOG%"',
    ':end',
    'del "%~f0" >nul 2>&1',
    'endlocal',
  ].join('\r\n');
  fs.writeFileSync(script, content, 'utf8');
  return script;
}

function extractZip(zipPath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  if (process.platform === 'darwin') {
    const ditto = spawnSync('ditto', ['-x', '-k', zipPath, extractDir], { encoding: 'utf8' });
    if (ditto.status === 0) return;
    const unzip = spawnSync('unzip', ['-o', zipPath, '-d', extractDir], { encoding: 'utf8' });
    if (unzip.status !== 0) {
      throw new Error('unzip failed: ' + String(ditto.stderr || unzip.stderr || unzip.error || ''));
    }
    return;
  }
  // tar.exe ships with Windows 10+ and extracts zip without a PowerShell window.
  const tar = spawnSync(
    'tar.exe',
    ['-xf', zipPath, '-C', extractDir],
    { windowsHide: true, encoding: 'utf8' }
  );
  if (tar.status === 0) return;

  const ps = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-WindowStyle',
      'Hidden',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
    ],
    { windowsHide: true, encoding: 'utf8' }
  );
  if (ps.status !== 0) {
    throw new Error(
      'unzip failed: ' + String(tar.stderr || ps.stderr || tar.error || ps.error || '')
    );
  }
}

function isMacAppBundle(dir) {
  return (
    String(dir || '').endsWith('.app') &&
    fs.existsSync(path.join(dir, 'Contents', 'MacOS'))
  );
}

function findPayload(dir, depth = 0) {
  if (depth > 4) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return null;
  }
  const schaiApp = path.join(dir, 'Schai.app');
  if (entries.includes('Schai.app') && isMacAppBundle(schaiApp)) {
    return schaiApp;
  }
  const anyApp = entries.find((e) => isMacAppBundle(path.join(dir, e)));
  if (anyApp) return path.join(dir, anyApp);
  if (isMacAppBundle(dir)) return dir;
  if (
    entries.some((e) => /^schai.*\.exe$/i.test(e) || e === 'Schai.exe') &&
    fs.existsSync(path.join(dir, 'resources'))
  ) {
    return dir;
  }
  for (const e of entries) {
    const full = path.join(dir, e);
    try {
      if (fs.statSync(full).isDirectory()) {
        const found = findPayload(full, depth + 1);
        if (found) return found;
      }
    } catch (_) {
      /* next */
    }
  }
  return null;
}

/**
 * Launch helper OUTSIDE Electron's Job Object so it survives app.exit().
 * Plain spawn({detached:true}) is NOT enough on Chromium/Electron Windows.
 */
function macAppBundlePath() {
  let exe = process.execPath || '';
  try {
    exe = fs.realpathSync(exe);
  } catch (_) {
    exe = path.resolve(exe);
  }
  let cur = exe;
  for (let i = 0; i < 8; i += 1) {
    if (isMacAppBundle(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(exe, '..', '..', '..');
}

function macSwapTargets(runningApp) {
  const targets = [];
  const add = (p) => {
    if (!p) return;
    const resolved = path.resolve(String(p));
    if (!targets.includes(resolved)) targets.push(resolved);
  };
  add(runningApp);
  add('/Applications/Schai.app');
  return targets;
}

function readMacBundleVersion(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plist)) return '';
  try {
    const out = spawnSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleShortVersionString', plist],
      { encoding: 'utf8' }
    );
    if (out.status === 0) return String(out.stdout || '').trim();
  } catch (_) {
    /* ignore */
  }
  return '';
}

function isRunningFromDmg(appPath) {
  return /^\/Volumes\//i.test(String(appPath || ''));
}

function shQuote(value) {
  return `'${String(value || '').replace(/'/g, `'\\''`)}'`;
}

function writeMacSwapScript({
  destApp,
  extraApps,
  srcApp,
  waitPid,
  logFile,
  resultFile,
  expectedVersion,
  relaunch = true,
}) {
  const script = path.join(app.getPath('temp'), `schai-apply-update-${process.pid}-${Date.now()}.sh`);
  const extras = (extraApps || [])
    .map((p) => path.resolve(String(p || '')))
    .filter((p) => p && p !== path.resolve(destApp));
  const content = [
    '#!/bin/bash',
    'set -u',
    'cd / || cd "$TMPDIR" || cd /tmp || true',
    `LOG=${shQuote(logFile)}`,
    `RESULT=${shQuote(resultFile)}`,
    `DEST=${shQuote(destApp)}`,
    `SRC=${shQuote(srcApp)}`,
    `EXPECTED=${shQuote(expectedVersion)}`,
    `RELAUNCH=${relaunch ? 1 : 0}`,
    `WAITPID=${Number(waitPid) || 0}`,
    `EXTRA=${shQuote(extras.join('\n'))}`,
    'mkdir -p "$HOME/Library/Application Support/Schai"',
    'echo "$(date) mac swap start pid=$WAITPID dest=$DEST src=$SRC expected=$EXPECTED" >> "$LOG"',
    '',
    'write_result() {',
    '  local ok="$1" msg="$2" got="${3:-}"',
    '  mkdir -p "$(dirname "$RESULT")"',
    '  printf \'{"ok":%s,"expected":"%s","got":"%s","message":"%s","at":"%s"}\\n\' \\',
    '    "$ok" "$EXPECTED" "$got" "$msg" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$RESULT"',
    '}',
    '',
    'fail() {',
    '  echo "$(date) FAIL: $1 got=${2:-}" >> "$LOG"',
    '  write_result false "$1" "${2:-}"',
    '  exit 1',
    '}',
    '',
    'read_plist_version() {',
    '  local app="$1"',
    '  local plist="$app/Contents/Info.plist"',
    '  [ -f "$plist" ] || return 0',
    '  /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$plist" 2>/dev/null | tr -d "[:space:]"',
    '}',
    '',
    "version_ok() {",
    "  [ \"$(read_plist_version \"$1\")\" = \"$EXPECTED\" ] &&",
    "    [ -s \"$1/Contents/Resources/app.asar\" ] && [ -x \"$1/Contents/MacOS/Schai\" ]",
    "}",
    "",
    "# A quick reopen and quit can launch two helpers for the same installation.",
    "# Never let one remove files being copied by the other.",
    "LOCK=\"$DEST.schai-update.lock\"",
    "if ! mkdir \"$LOCK\" 2>/dev/null; then",
    "  echo \"$(date) another installer holds $LOCK or destination is read-only\" >> \"$LOG\"",
    "  exit 1",
    "fi",
    "echo \"$$\" > \"$LOCK/pid\"",
    "release_lock() {",
    "  rm -f \"$LOCK/pid\"",
    "  rmdir \"$LOCK\" 2>/dev/null || true",
    "}",
    "trap release_lock EXIT",
    'file_busy() {',
    '  local file="$1"',
    '  [ -e "$file" ] || return 1',
    '  local pids',
    '  pids=$(/usr/sbin/lsof -t -- "$file" 2>/dev/null || true)',
    '  [ -n "$pids" ]',
    '}',
    '',
    'wait_unlocked() {',
    '  local dest="$1"',
    '  local asar="$dest/Contents/Resources/app.asar"',
    '  local bin="$dest/Contents/MacOS/Schai"',
    '  local i busy',
    '  for i in $(seq 1 120); do',
    '    busy=0',
    '    if file_busy "$asar" || file_busy "$bin"; then busy=1; fi',
    '    if [ "$busy" -eq 0 ]; then',
    '      echo "$(date) locks dropped on $dest after $i ticks" >> "$LOG"',
    '      return 0',
    '    fi',
    '    sleep 0.5',
    '  done',
    '  echo "$(date) WARN: still locked $dest — update deferred" >> "$LOG"',
    '  return 1',
    '}',
    '',
    'swap_one() {',
    '  local dest="$1"',
    "  local temp next backup",
    "  mkdir -p \"$(dirname \"$dest\")\" || return 1",
    "  temp=$(mktemp -d \"$(dirname \"$dest\")/.schai-install.XXXXXXXX\") || return 1",
    "  next=\"$temp/Schai.app\"",
    "  backup=\"$temp/previous.app\"",
    "  # Never expose an incomplete installation. Verify the copy on the same volume.",
    "  if ! ditto \"$SRC\" \"$next\" >>\"$LOG\" 2>&1 || ! version_ok \"$next\" ||",
    "     ! codesign --verify --deep --strict \"$next\" >>\"$LOG\" 2>&1; then",
    "    echo \"$(date) staged copy failed verification for $dest\" >> \"$LOG\"",
    "    rm -rf \"$temp\"",
    "    return 1",
    "  fi",
    "  if [ -e \"$dest\" ]; then",
    "    if ! wait_unlocked \"$dest\" || ! mv \"$dest\" \"$backup\"; then",
    "      rm -rf \"$temp\"",
    "      return 1",
    "    fi",
    "  fi",
    "  if ! mv \"$next\" \"$dest\"; then",
    "    if [ -d \"$backup\" ] && [ ! -e \"$dest\" ]; then mv \"$backup\" \"$dest\" || true; fi",
    "    echo \"$(date) rename failed, retained $temp\" >> \"$LOG\"",
    "    return 1",
    "  fi",
    "  rm -rf \"$temp\"",
    "  echo \"$(date) swap_one OK $dest\" >> \"$LOG\"",
    "  return 0",
    "}",
    'if [ "$WAITPID" -gt 0 ]; then',
    '  for i in $(seq 1 40); do',
    '    if ! kill -0 "$WAITPID" 2>/dev/null; then',
    '      echo "$(date) PID $WAITPID exited after $i ticks" >> "$LOG"',
    '      break',
    '    fi',
    '    sleep 0.5',
    '  done',
    '  if kill -0 "$WAITPID" 2>/dev/null; then',
    '    fail "Schai is still running"',
    '  fi',
    'fi',
    '',
    'if [ ! -d "$SRC/Contents/MacOS" ] || [ ! -f "$SRC/Contents/Resources/app.asar" ]; then',
    '  fail "no src app"',
    'fi',
    'if ! version_ok "$SRC"; then',
    '  fail "staged version mismatch" "$(read_plist_version "$SRC")"',
    'fi',
    '',
    'LAST_GOT=""',
    'if ! swap_one "$DEST"; then',
    '  fail "swap failed" "${LAST_GOT:-}"',
    'fi',
    '',
    'if [ -n "$EXTRA" ]; then',
    '  printf "%s\\n" "$EXTRA" | while IFS= read -r extra; do',
    '    [ -n "${extra:-}" ] || continue',
    '    [ "$extra" = "$DEST" ] && continue',
    '    if ! swap_one "$extra"; then',
    '      echo "$(date) WARN: extra dest failed: $extra (primary dest is updated)" >> "$LOG"',
    '    fi',
    '  done',
    'fi',
    '',
    'GOT=$(read_plist_version "$DEST")',
    'if ! version_ok "$DEST"; then',
    '  fail "version mismatch after swap" "$GOT"',
    'fi',
    '',
    'LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"',
    'if [ -x "$LSREGISTER" ]; then',
    '  "$LSREGISTER" -f "$DEST" >>"$LOG" 2>&1 || true',
    'fi',
    '',
    'write_result true "swap ok" "$GOT"',
    'echo "$(date) swap OK got=$GOT dest=$DEST" >> "$LOG"',
    '',
    'if [ "$RELAUNCH" -eq 0 ]; then',
    '  rm -f -- "$0"',
    '  exit 0',
    'fi',
    'BIN="$DEST/Contents/MacOS/Schai"',
    'if [ -x "$BIN" ]; then',
    '  echo "$(date) exec $BIN" >> "$LOG"',
    '  "$BIN" >/dev/null 2>&1 &',
    '  disown || true',
    'else',
    '  echo "$(date) fallback open -n -a $DEST" >> "$LOG"',
    '  /usr/bin/open -n -a "$DEST" >>"$LOG" 2>&1 || fail "relaunch failed" "$GOT"',
    'fi',
    'rm -f -- "$0" >/dev/null 2>&1 || true',
  ].join('\n');
  fs.writeFileSync(script, content, { encoding: 'utf8', mode: 0o755 });
  return script;
}

async function applyMacZipUpdate(meta, srcApp, { relaunch = true } = {}) {
  const remote = String(meta.version || '');
  const runningApp = macAppBundlePath();
  const applicationsApp = '/Applications/Schai.app';
  const destApp = !relaunch ? runningApp : (fs.existsSync(applicationsApp) ? applicationsApp : runningApp);
  if (!destApp.endsWith('.app')) {
    throw new Error('Не удалось определить Schai.app для замены');
  }
  if (isRunningFromDmg(destApp)) {
    throw new Error(
      'Schai запущен с DMG. Перетащите в «Программы», откройте оттуда и нажмите «Обновить».'
    );
  }
  const stagedVer = readMacBundleVersion(srcApp);
  if (stagedVer && stagedVer !== remote) {
    throw new Error(`В архиве версия ${stagedVer}, ожидалась ${remote}`);
  }
  if (!fs.existsSync(path.join(srcApp, 'Contents', 'Resources', 'app.asar'))) {
    throw new Error('В архиве нет Contents/Resources/app.asar');
  }
  const extraApps = relaunch ? macSwapTargets(runningApp).filter((p) => p !== path.resolve(destApp)) : [];
  writePending({ version: remote, channel: 'mac-zip' });
  const script = writeMacSwapScript({
    destApp,
    extraApps,
    srcApp,
    waitPid: process.pid,
    logFile: updateLogPath(),
    resultFile: updateResultPath(),
    expectedVersion: remote,
    relaunch,
  });
  logUpdate(
    `mac zip staged → ${srcApp} ver=${stagedVer || '?'}; replace ${destApp}` +
      (extraApps.length ? ` + ${extraApps.join(' ')}` : '') +
      `; script ${script}`
  );
  updateReady = true;
  if (relaunch) {
    setStatus('restarting', `Устанавливаю Schai ${remote} и перезапускаюсь…`, {
      version: remote,
      canInstall: false,
    });
  }
  spawn('bash', [script], {
    detached: true,
    stdio: 'ignore',
    cwd: process.env.TMPDIR || '/tmp',
  }).unref();
  if (!relaunch) return lastStatus;
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        win.destroy();
      } catch (_) {
        /* ignore */
      }
    }
  } catch (_) {
    /* ignore */
  }
  setTimeout(() => app.exit(0), 400);
  return lastStatus;
}

function spawnHiddenDetached(scriptPath) {
  const safeScript = String(scriptPath).replace(/"/g, '');
  if (!safeScript || !fs.existsSync(safeScript)) {
    throw new Error('update helper script missing: ' + scriptPath);
  }

  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const wscript = path.join(sysRoot, 'System32', 'wscript.exe');
  const vbsPath = path.join(
    app.getPath('temp'),
    `schai-breakaway-${Date.now()}-${process.pid}.vbs`
  );

  // WScript.Shell.Run starts a process that is not killed with the Electron job.
  const vbs = [
    'On Error Resume Next',
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run "cmd.exe /d /c ""${safeScript}""", 0, False`,
    'If Err.Number <> 0 Then WScript.Quit 1',
    'WScript.Quit 0',
  ].join('\r\n');
  fs.writeFileSync(vbsPath, vbs, 'utf8');

  const launched = spawnSync(wscript, ['//B', '//Nologo', vbsPath], {
    windowsHide: true,
    timeout: 20_000,
    encoding: 'utf8',
  });

  try {
    fs.unlinkSync(vbsPath);
  } catch (_) {
    /* ignore */
  }

  if (launched.status === 0) {
    logUpdate('breakaway helper launched via wscript');
    return true;
  }

  logUpdate(
    'wscript breakaway failed status=' +
      launched.status +
      ' err=' +
      String(launched.error || launched.stderr || '') +
      ' — trying start /b'
  );

  // Fallback: `start` creates an independent process tree.
  const start = spawnSync(
    process.env.ComSpec || 'cmd.exe',
    ['/d', '/c', 'start', '""', '/b', safeScript],
    { windowsHide: true, timeout: 20_000, encoding: 'utf8' }
  );
  if (start.status !== 0 && start.error) {
    throw new Error('Не удалось запустить update helper: ' + (start.error.message || start.error));
  }
  logUpdate('breakaway helper launched via start /b');
  return true;
}

async function fetchSignedUpdateMeta(feed) {
  if (process.platform !== 'darwin') {
    const meta = await fetchJson(feed + 'latest.json');
    verifyMetadataSignature(meta);
    return { meta, source: 'latest.json' };
  }
  try {
    const meta = await fetchJson(feed + 'latest-mac.json');
    verifyMetadataSignature(meta);
    return { meta, source: 'latest-mac.json' };
  } catch (err) {
    logUpdate('latest-mac.json failed: ' + (err.message || err));
    const fallback = await fetchJson(feed + 'latest.json');
    verifyMetadataSignature(fallback);
    if (!isMacUpdateMeta(fallback)) {
      throw new Error(
        (err.message || 'latest-mac.json недоступен') +
          ' — latest.json без macOS zip/dmg, Windows-канал не скачиваю'
      );
    }
    logUpdate('using latest.json fallback (mac artifact present)');
    return { meta: fallback, source: 'latest.json' };
  }
}

/** Probe latest.json — do not download until user confirms. */
async function checkZipUpdate(userDataPath, { probeOnly = true } = {}) {
  const feed = getFeedUrl(userDataPath);
  setStatus('checking', 'Проверяю обновления…');
  logUpdate(
    `check feed=${feed} local=${app.getVersion()} packaged=${!!app.isPackaged} platform=${process.platform}`
  );

  const { meta, source } = await fetchSignedUpdateMeta(feed);
  logUpdate(`meta ${source} remote=${meta.version || ''} zip=${meta.zip || meta.url || ''}`);

  const remote = String(meta.version || '');
  const local = app.getVersion();
  const notes = normalizeNotes(meta.notes || meta.changelog || meta.releaseNotes);
  if (!remote || compareSemver(remote, local) <= 0) {
    markUpdateChecked(userDataPath,'');
    pendingZipMeta = null;
    setStatus('uptodate', `Актуальная версия Schai ${local}.`, {
      version: local,
      remoteVersion: remote || local,
      notes,
      canInstall: false,
      showDialog: false,
    });
    return lastStatus;
  }

  const zipUrl = meta.zip || meta.url;
  if (!zipUrl) throw new Error('В latest.json нет поля zip/url');
  if (process.platform === 'darwin' && !isMacUpdateMeta(meta)) {
    throw new Error('Канал обновлений не содержит macOS zip/dmg — Windows-сборку не скачиваю');
  }
  if (process.platform === 'darwin') {
    const artifactArch = new URL(zipUrl).pathname.match(/-mac-(arm64|x64|universal)\.zip$/i)?.[1];
    if (artifactArch && artifactArch !== 'universal' && artifactArch !== process.arch) {
      pendingZipMeta = null;
      markUpdateChecked(userDataPath,'');
      return setStatus('uptodate', 'Обновление для этой архитектуры Mac пока недоступно.', {
        version: local, canInstall: false, showDialog: false,
      });
    }
  }
  const feedOrigin = requireHttpsUrl(feed, 'Update feed').origin;
  const zipOrigin = requireHttpsUrl(zipUrl, 'ZIP update').origin;
  if (feedOrigin !== zipOrigin) {
    throw new Error('ZIP обновления должен находиться на том же origin, что и feed');
  }
  if (meta.installer) {
    const installerOrigin = requireHttpsUrl(meta.installer, 'Installer').origin;
    if (installerOrigin !== feedOrigin) {
      throw new Error('Installer должен находиться на том же origin, что и feed');
    }
  }

  markUpdateChecked(userDataPath,remote);
  pendingZipMeta = { ...meta, zip: zipUrl, version: remote, notes };
  updateReady = false;
  const layout = resolveInstallLayout();
  const channel = layout.isNsis && meta.installer ? 'nsis-setup' : 'zip';
  logUpdate(
    `available ${remote} (local ${local}) install=${layout.appDir} nsis=${layout.isNsis} portable=${layout.isPortable} channel=${channel} dest=${process.platform === 'darwin' ? macAppBundlePath() : layout.appDir} log=${updateLogPath()}`
  );
  const notesHint = notes.length ? ` Что нового: ${notes[0]}` : '';
  const cfgNow = loadConfig(userDataPath);
  const showDialog = shouldShowUpdatePrompt(cfgNow, remote);
  if (showDialog) offerUpdateToast(remote, `Доступна версия ${remote}.${notesHint}`);
  setStatus(
    'available',
    `Доступна версия ${remote}.${notesHint} Нажмите «Обновить», чтобы скачать и установить.`,
    {
      version: remote,
      localVersion: local,
      notes,
      canInstall: true,
      channel,
      showDialog, snoozed:!showDialog,
    }
  );
  if (!probeOnly) return applyZipUpdate(pendingZipMeta);
  return lastStatus;
}

async function applyNsisSilent(meta) {
  const remote = String(meta.version || '');
  const installerUrl = meta.installer;
  if (!installerUrl || installerUrl !== (meta.zip || meta.url)) {
    throw new Error('Установщик не совпадает с подписанным адресом обновления.');
  }
  const layout = resolveInstallLayout();

  setStatus('downloading', `Скачиваю установщик Schai ${remote}…`, {
    version: remote,
    canInstall: false,
  });
  const tempRoot = path.join(app.getPath('temp'), `schai-nsis-${remote}`);
  fs.mkdirSync(tempRoot, { recursive: true });
  const setupPath = path.join(tempRoot, `Schai-Setup-${remote}.exe`);
  await downloadFile(installerUrl, setupPath, (percent) => {
    setStatus('downloading', `Скачиваю установщик Schai ${remote}… ${percent}%`, {
      version: remote,
      percent,
      canInstall: false,
    });
  });

  verifyFileSha512(setupPath, meta.sha512);
  writePending({ version: remote, channel: 'nsis-setup' });
  const script = writeNsisSilentScript({
    installerPath: setupPath,
    waitPid: process.pid,
    logFile: updateLogPath(),
    resultFile: updateResultPath(),
    expectedVersion: remote,
    installDir: layout.appDir,
    relaunchExe: layout.relaunchExe,
  });
  logUpdate(`nsis silent staged → ${setupPath}; script ${script}`);
  setStatus('restarting', `Устанавливаю Schai ${remote}…`, {
    version: remote,
    canInstall: false,
  });
  spawnHiddenDetached(script);
  setTimeout(() => app.exit(0), 800);
  return lastStatus;
}

async function applyZipUpdate(meta, { stageOnly = false } = {}) {
  const remote = String(meta.version || '');
  const zipUrl = meta.zip || meta.url;
  const layout = resolveInstallLayout();

  // NSIS installs: prefer silent Setup (reliable). Zip robocopy only for portable
  // or when SCHAI_UPDATE_USE_ZIP=1 / no installer URL.
  if (process.platform === 'win32' && meta.installer && meta.installer === (meta.zip || meta.url)) {
    return applyNsisSilent(meta);
  }
  const preferNsis =
    process.env.SCHAI_UPDATE_USE_ZIP !== '1' && layout.isNsis && !!meta.installer;
  if (preferNsis) {
    try {
      return await applyNsisSilent(meta);
    } catch (err) {
      logUpdate('nsis failed, fallback to zip: ' + (err.message || err));
    }
  }

  setStatus('downloading', `Скачиваю Schai ${remote}…`, { version: remote, canInstall: false });

  const tempRoot = path.join(app.getPath('temp'), `schai-upd-${remote}`);
  const zipPath = path.join(tempRoot, 'update.zip');
  const extractDir = path.join(tempRoot, 'extract');
  if (fs.existsSync(tempRoot)) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch (_) {
      /* continue */
    }
  }
  fs.mkdirSync(extractDir, { recursive: true });

  await downloadFile(zipUrl, zipPath, (percent) => {
    setStatus('downloading', `Скачиваю Schai ${remote}… ${percent}%`, {
      version: remote,
      percent,
      canInstall: false,
    });
  });
  verifyFileSha512(zipPath, meta.sha512);
  setStatus('downloading', 'Распаковываю обновление…', { version: remote, canInstall: false });

  extractZip(zipPath, extractDir);

  const payload = findPayload(extractDir);
  if (!payload) {
    throw new Error(
      process.platform === 'darwin'
        ? 'В архиве нет Schai.app'
        : 'В архиве нет сборки Schai (ожидался Schai.exe + resources/)'
    );
  }
  if (process.platform === 'darwin') {
    if (stageOnly) {
      if (readMacBundleVersion(payload) !== remote ||
          !fs.existsSync(path.join(payload, 'Contents', 'Resources', 'app.asar'))) {
        throw new Error('Версия или структура пакета Schai.app не совпадает с манифестом');
      }
      stagedMacUpdate = { meta, payload };
      return setStatus('ready', `Schai ${remote} скачан. Установка при выходе из браузера.`, {
        version: remote, notes: meta.notes, canInstall: true, showDialog: false,
        snoozed:!shouldShowUpdatePrompt(loadConfig(userDataPathRef),remote),
      });
    }
    return applyMacZipUpdate(meta, payload);
  }

  const currentAppDir = layout.appDir;
  const nextAppDir = path.join(app.getPath('temp'), `schai-app-next-${remote}-${process.pid}`);
  if (fs.existsSync(nextAppDir)) fs.rmSync(nextAppDir, { recursive: true, force: true });
  fs.cpSync(payload, nextAppDir, { recursive: true });

  if (!fs.existsSync(path.join(nextAppDir, 'Schai.exe'))) {
    throw new Error('В staged-сборке нет Schai.exe');
  }

  // Refuse to overwrite a source tree that is not a packaged app layout.
  if (!app.isPackaged) {
    throw new Error('Установка zip-обновления только из упакованного Schai.exe');
  }

  writePending({ version: remote, channel: 'zip' });
  const script = writeSwapScript({
    currentAppDir,
    nextAppDir,
    relaunchExe: layout.relaunchExe,
    waitPid: process.pid,
    logFile: updateLogPath(),
    resultFile: updateResultPath(),
    expectedVersion: remote,
  });

  logUpdate(
    `zip staged ok → swap into ${currentAppDir}; relaunch ${layout.relaunchExe}; script ${script}`
  );

  updateReady = true;
  setStatus('restarting', `Устанавливаю Schai ${remote} и перезапускаюсь…`, {
    version: remote,
    canInstall: false,
  });

  spawnHiddenDetached(script);
  // Hard-exit so file locks on Schai.exe / app.asar drop promptly for the helper.
  setTimeout(() => app.exit(0), 800);
  return lastStatus;
}

async function checkForUpdates(userDataPath, opts = {}) {
  userDataPathRef = userDataPath || userDataPathRef;

  if (!UPDATES_SUPPORTED) {
    setStatus('disabled', UNSUPPORTED_MSG, { canInstall: false, showDialog: false });
    return lastStatus;
  }
  const force = !!opts.force;
  const cfg = loadConfig(userDataPathRef);
  if (cfg.autoUpdate === false && !force) {
    setStatus('disabled', 'Автопроверка обновлений выключена. Нажмите «Проверить обновление».', {
      canInstall: false,
      showDialog: false,
    });
    return lastStatus;
  }

  if (!app.isPackaged) {
    try {
      return await checkZipUpdate(userDataPathRef, { probeOnly: true });
    } catch (err) {
      setStatus(
        'dev',
        'Dev-режим: сервер обновлений пока не ответил (' + (err.message || err) + ')',
        { showDialog: force, canInstall: false }
      );
      return lastStatus;
    }
  }

  if (checking || applying || (stagedMacUpdate && !force)) return lastStatus;
  checking = true;
  try {
    // Primary channel: signed latest.json (+ NSIS Setup or zip depending on install layout).
    const status = await checkZipUpdate(userDataPathRef, { probeOnly: true });
    if (process.platform === 'darwin' && cfg.autoUpdate !== false && status.state === 'available' &&
        pendingZipMeta && !isRunningFromDmg(macAppBundlePath())) {
      if (stagedMacUpdate?.meta.version === pendingZipMeta.version) {
        return setStatus('ready', `Schai ${pendingZipMeta.version} скачан. Установка при выходе из браузера.`, {
          version: pendingZipMeta.version, canInstall: true, showDialog: false,
        });
      }
      applying = true;
      try {
        return await applyZipUpdate(pendingZipMeta, { stageOnly: true });
      } catch (err) {
        logUpdate('background update failed: ' + (err.message || err));
        return setStatus('available', 'Не удалось скачать обновление в фоне. Можно повторить вручную.', {
          version: pendingZipMeta.version, canInstall: true, showDialog: false,
        });
      } finally {
        applying = false;
      }
    }
    if (stagedMacUpdate && stagedMacUpdate.meta.version !== pendingZipMeta?.version) stagedMacUpdate = null;
    return status;
  } catch (err) {
    logUpdate('checkZipUpdate failed: ' + (err.message || err));
    // Secondary: electron-updater if feed has latest.yml (chicken-egg / older clients)
    if (autoUpdater) {
      try {
        const feed = getFeedUrl(userDataPathRef);
        autoUpdater.setFeedURL({ provider: 'generic', url: feed });
        await autoUpdater.checkForUpdates();
        return lastStatus;
      } catch (err2) {
        setStatus(
          'error',
          'Не удалось проверить обновление: ' + (err2.message || err.message || ''),
          { showDialog: force, canInstall: false }
        );
        return lastStatus;
      }
    }
    setStatus(
      'error',
      'Не удалось проверить обновление: ' + (err.message || err),
      { showDialog: force, canInstall: false }
    );
    return lastStatus;
  } finally {
    checking = false;
  }
}

/** User clicked «Обновить» in the banner / settings. */
async function downloadAndInstall() {
  if (!UPDATES_SUPPORTED) {
    setStatus('disabled', UNSUPPORTED_MSG, { canInstall: false, showDialog: false });
    return lastStatus;
  }
  if (applying) return lastStatus;
  applying = true;
  try {
    if (updateReady && autoUpdater && lastStatus.channel === 'nsis') {
      writePending({ version: lastStatus.version, channel: 'electron-updater' });
      setStatus('restarting', 'Перезапускаю для установки обновления…', { canInstall: false });
      quitAndInstall();
      return lastStatus;
    }

    if (stagedMacUpdate && stagedMacUpdate.meta.version === pendingZipMeta?.version) {
      return await applyMacZipUpdate(stagedMacUpdate.meta, stagedMacUpdate.payload);
    }
    if (pendingZipMeta) {
      return await applyZipUpdate(pendingZipMeta);
    }

    if (autoUpdater && lastStatus.state === 'available' && lastStatus.channel === 'nsis') {
      setStatus('downloading', 'Скачиваю обновление…', { canInstall: false });
      await autoUpdater.downloadUpdate();
      return lastStatus;
    }

    await checkZipUpdate(userDataPathRef, { probeOnly: true });
    if (pendingZipMeta) return await applyZipUpdate(pendingZipMeta);

    setStatus(lastStatus.state || 'uptodate', lastStatus.message || 'Нет доступного обновления.');
    return lastStatus;
  } catch (err) {
    applying = false;
    logUpdate('downloadAndInstall error: ' + (err.message || err));
    // If zip path failed for an NSIS install, offer silent Setup once.
    if (pendingZipMeta?.installer && resolveInstallLayout().isNsis) {
      try {
        logUpdate('retry via NSIS silent');
        return await applyNsisSilent(pendingZipMeta);
      } catch (err2) {
        logUpdate('nsis retry failed: ' + (err2.message || err2));
      }
    }
    setStatus(
      'error',
      'Не удалось обновить: ' +
        (err.message || err) +
        `. Лог: ${updateLogPath()}. ${manualInstallHint()}`,
      { showDialog: true, canInstall: false }
    );
    return lastStatus;
  } finally {
    if (lastStatus.state !== 'restarting') applying = false;
  }
}

function quitAndInstall() {
  if (autoUpdater && updateReady) {
    try {
      autoUpdater.quitAndInstall(false, true);
      return true;
    } catch (_) {
      /* fallthrough */
    }
  }
  app.exit(0);
  return true;
}

async function installStagedOnQuit() {
  if (!stagedMacUpdate || applying || loadConfig(userDataPathRef).autoUpdate === false) return;
  const { meta, payload } = stagedMacUpdate;
  stagedMacUpdate = null;
  try {
    await applyMacZipUpdate(meta, payload, { relaunch: false });
  } catch (err) {
    logUpdate('cannot install staged update: ' + (err.message || err));
  }
}

function getUpdateStatus() {
  const layout = (() => {
    try {
      return resolveInstallLayout();
    } catch (_) {
      return null;
    }
  })();
  return {
    ...lastStatus,
    updateReady,
    packaged: app.isPackaged,
    installDir: layout?.appDir,
    installKind: layout?.isNsis ? 'nsis' : layout?.isPortable ? 'portable' : 'dir',
    canInstall: !!(
      lastStatus.canInstall ||
      updateReady ||
      pendingZipMeta ||
      lastStatus.state === 'available' ||
      lastStatus.state === 'ready'
    ),
  };
}

function setUpdateFeed(userDataPath, url) {
  if (app.isPackaged) {
    throw new Error('Изменение update feed запрещено в production');
  }
  const feed = String(url || '').trim() || DEFAULT_FEED;
  requireHttpsUrl(feed, 'Update feed');
  saveConfig(userDataPath, { updateFeedUrl: feed.replace(/\/?$/, '/') });
  if (autoUpdater) {
    try {
      autoUpdater.setFeedURL({
        provider: 'generic',
        url: feed.replace(/\/?$/, '/'),
      });
    } catch (_) {
      /* ignore */
    }
  }
  return getFeedUrl(userDataPath);
}

module.exports = {
  initUpdater,
  checkForUpdates,
  installStagedOnQuit,
  checkIfDue,
  snoozeUpdate,
  downloadAndInstall,
  quitAndInstall,
  getUpdateStatus,
  setUpdateFeed,
  DEFAULT_FEED,
};
