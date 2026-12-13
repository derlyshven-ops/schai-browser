'use strict';

// Build-time only. Download pinned upstream sources outside the installed application.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const run = promisify(execFile);
const win = process.platform === 'win32';
const node = 'v24.24.0';
const hermes = '0d1146454c1f98757ec420f14ab480c29dc8367e';
const versions = { hermes: '1.0.3', dsh: '0.2.2-rc.5' };
const jobs = new Map();
const nodeFolder = 'node-' + node + (win ? '-win-x64' : '-darwin-arm64');
const binary = win ? 'node.exe' : 'bin/node';
const uvName = win ? 'uv-x86_64-pc-windows-msvc.zip' : 'uv-aarch64-apple-darwin.tar.gz';
const nodeName = nodeFolder + (win ? '.zip' : '.tar.gz');
const archives = {
  node: ['https://nodejs.org/dist/' + node + '/' + nodeName, win ?
    '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' :
    'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14'],
  uv: ['https://github.com/astral-sh/uv/releases/download/0.11.7/' + uvName, win ?
    'fe0c7815acf4fc45f8a5eff58ed3cf7ae2e15c3cf1dceadbd10c816ec1690cc1' :
    '66e37d91f839e12481d7b932a1eccbfe732560f42c1cfb89faddfa2454534ba8'],
  hermes: ['https://codeload.github.com/NousResearch/hermes-agent/tar.gz/' + hermes,
    'af15062fb9c3293e88c627da76b5e621ded98c222b14d462450c0246f9f1eb13'],
};
function root(dir, id) {
  if (!Object.hasOwn(versions, id)) throw Error('Неизвестный движок');
  return path.join(dir, 'runtimes', id + '-' + versions[id]);
}
function binaries(folder, id) {
  return id === 'dsh' ? [path.join(folder, nodeFolder, binary), path.join(folder, 'node_modules/@deepseek-ai/dsh/lib/bin.js')]
    : [path.join(folder, 'hermes-agent-' + hermes, '.venv', win ? 'Scripts/hermes.exe' : 'bin/hermes')];
}
function installed(dir, id) {
  const folder = root(dir, id);
  const files = binaries(folder, id);
  return fs.existsSync(path.join(folder, '.complete')) && files.every(f => fs.existsSync(f)) ? files : null;
}
function status(dir, id) {
  return { version: versions[id], installed: !!installed(dir, id), progress: jobs.get(root(dir, id)) || '' };
}
async function unpack(folder, type, options) {
  const [url, expected] = archives[type];
  const file = path.join(folder, type + (url.endsWith('.zip') ? '.zip' : '.tgz'));
  const response = await fetch(url, {signal: options.signal});
  if (!response.ok || !response.url.startsWith('https:')) throw Error('Загрузка ' + type + ' недоступна');
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(response.body, async function* (source) {
    for await (const chunk of source) {
      if ((size += chunk.length) > 260 * 1024 ** 2) throw Error('Слишком большой архив');
      hash.update(chunk);
      yield chunk;
    }
  }, fs.createWriteStream(file, { flags: 'wx' }));
  if (hash.digest('hex') !== expected) throw Error('Контрольная сумма ' + type + ' не совпала. Установка остановлена.');
  await run(win ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar',
    ['-xf', file], options);
  await fsp.unlink(file);
}
async function install(dir, id, signal = AbortSignal.timeout(1200000)) {
  const folder = root(dir, id);
  if (installed(dir, id) || jobs.has(folder)) return;
  if ((win && process.arch !== 'x64') || (!win && (process.platform !== 'darwin' || process.arch !== 'arm64')))
    throw Error('Поддерживаются Windows x64 и Mac с Apple Silicon.');
  const progress = s => { console.log(id,s); jobs.set(folder, s); };
  progress('Подготовка папки');
  try {
    await fsp.mkdir(path.dirname(folder), {recursive:true, mode:0o700});
    // Keep a partial installation for diagnostics. Never remove the user's own profile.
    if (fs.existsSync(folder)) await fsp.rename(folder, folder + '.incomplete-' + Date.now());
    await fsp.mkdir(folder, {mode:0o700});
    const env = { ...process.env, UV_NO_PROGRESS:'1', NO_COLOR:'1', UV_PYTHON_INSTALL_DIR:path.join(folder, 'python'),
      UV_CACHE_DIR:path.join(folder,'cache'), npm_config_cache:path.join(folder,'cache') };
    const options = { cwd:folder, windowsHide:true, signal, env, maxBuffer: 8*1024*1024 };
    if (id === 'dsh') {
      progress('Загрузка Node.js');
      await unpack(folder, 'node', options);
      if (win && process.env.SCHAI_WIN_GRAPH==='1') {
        progress('Extracting Windows npm dependencies');
        await run(path.join(process.env.SystemRoot,'System32/tar.exe'),['-xf',path.resolve('build/dsh-win.tar.gz')],options);
      } else {
      const lock = require('./dsh-dependencies.json');
      await fsp.writeFile(path.join(folder,'package.json'), JSON.stringify({...lock.packages[''], private:true}));
      await fsp.writeFile(path.join(folder,'package-lock.json'), JSON.stringify(lock));
      const [nodeExe] = binaries(folder,id);
      const npm = path.join(folder,nodeFolder,win ? 'node_modules' : 'lib/node_modules','npm/bin/npm-cli.js');
      progress('Установка DeepSeek Harness');
      await run(nodeExe,[npm,'ci','--ignore-scripts','--no-audit','--no-fund'],options);
      }
    } else {
      progress('Загрузка uv');
      await unpack(folder,'uv',options);
      progress('Загрузка Hermes Agent');
      await unpack(folder,'hermes',options);
      const uv = path.join(folder,win ? 'uv.exe' : 'uv-aarch64-apple-darwin/uv');
      progress('Установка Python и Hermes Agent');
      await run(uv,['sync','--frozen','--managed-python','--python','3.14.4','--no-dev'],{...options,cwd:path.join(folder,'hermes-agent-'+hermes)});
    }
    if (id === 'hermes') {
      await fsp.writeFile(path.join(folder,'hermes-agent-'+hermes,'install-stamp.json'), JSON.stringify({
        commit:hermes, baseVersion:versions.hermes, displayVersion:versions.hermes,
        source:'build', distribution:'desktop-app', updateMechanism:'external',
      }));
    }
    progress('Проверка установки');
    const [exe,...args] = binaries(folder,id);
    const result = await run(exe,[...args,'--version'],{...options,env:{...env,HERMES_HOME:path.join(folder,'test-home')}});
    if (!result.stdout.includes(versions[id])) throw Error('Получена другая версия движка');
    await fsp.writeFile(path.join(folder,'.complete'),versions[id]);
    await fsp.rm(path.join(folder,'cache'),{recursive:true,force:true}).catch(()=>{});
  } catch (e) {
    console.error(e.message.slice(-1600)); throw Error((jobs.get(folder) || 'Установка') + ' — ' + (signal.aborted ? 'остановлено' :
      e.message?.includes('Контрольная сумма') ? 'контрольная сумма не совпала' : 'не удалось завершить. Проверьте соединение и свободное место.'));
  } finally { jobs.delete(folder); }
}
module.exports = { install, installed, status, versions, root, hermes, nodeFolder };
