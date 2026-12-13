'use strict';
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const run = require('node:util').promisify(require('node:child_process').execFile);
const win = process.platform === 'win32';
const join = path.join;
let pending;
function commands(dir) {
  return {
    hermes:[join(dir,win?'python/python.exe':'python/bin/python3.14'),'-I','-B','-m','hermes_cli.main'],
    dsh:[join(dir,win?'dsh/node.exe':'dsh/node'),join(dir,'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')],
  };
}
async function prepare(userData,resources) {
  const archive = join(resources,'engines.tar.gz');
  const {sha256,platform,arch} = JSON.parse(await fsp.readFile(join(resources,'engines.json'),'utf8'));
  if (platform!==process.platform || arch!==process.arch || !/^[a-f0-9]{64}$/.test(sha256))
    throw Error('Сборка не подходит для этой платформы.');
  const base = join(userData,'core');
  const dest = join(base,sha256.slice(0,16));
  const marker = join(dest,'.ready');
  if (!fs.existsSync(marker)) {
    const hash = crypto.createHash('sha256');
    for await (const data of fs.createReadStream(archive)) hash.update(data);
    if (hash.digest('hex')!==sha256) throw Error('Нарушена целостность модулей. Переустановите Schai.');
    await fsp.mkdir(base,{recursive:true,mode:0o700});
    const stage = await fsp.mkdtemp(join(base,'tmp-'));
    try {
      await run(win?join(process.env.SystemRoot,'System32/tar.exe'):'/usr/bin/tar',
        ['-xf',archive,'-C',stage],{windowsHide:true,timeout:300000});
      for (const [exe] of Object.values(commands(stage))) await fsp.access(exe,fs.constants.X_OK);
      await fsp.writeFile(join(stage,'.ready'),sha256);
      await fsp.rename(stage,dest);
    } finally { await fsp.rm(stage,{recursive:true,force:true}); }
  }
  return commands(dest);
}
function bundled(dir) {
  const resources = process.resourcesPath && require('electron').app?.isPackaged
    ? process.resourcesPath : path.resolve(__dirname,'../../build');
  if (!pending) pending=prepare(dir,resources).catch(err=>{pending=null; throw err;});
  return pending;
}
module.exports={bundled,prepare,commands};
