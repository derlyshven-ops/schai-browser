'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { root, install, installed, versions, hermes, nodeFolder } = require('./engine-sources');
const win = process.platform === 'win32';
const join = path.join;
const dir = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(join(os.tmpdir(),'se-'));
const stage = join(dir, 'payload');
const archive = path.resolve('build/engines.tar.gz');
const opts = { recursive:true, verbatimSymlinks:true, filter: p =>
  !/^(?:__pycache__|__editable__.*|_virtualenv.*|direct_url\.json|\.venv|\.git|\.DS_Store|.*\.pyc|.*\.js\.map|.*\.pdb)$/.test(path.basename(p)) };
async function build() {
  for (const name of Object.keys(versions)) {
    console.log('Preparing',name,versions[name]);
    await install(dir,name);
  }
  fs.rmSync(stage,{recursive:true,force:true});
  fs.mkdirSync(stage);
  const h = root(dir,'hermes'), d = root(dir,'dsh');
  const src = join(h,'hermes-agent-'+hermes);
  const python = fs.readdirSync(join(h,'python')).find(x => x.startsWith('cpython-3.14.4-'));
  if (!python) throw Error('Missing managed CPython');
  const site = win ? 'Lib/site-packages' : 'lib/python3.14/site-packages';
  const dest = join(stage,'python',site);
  fs.cpSync(join(h,'python',python),join(stage,'python'),opts);
  fs.cpSync(join(src,'.venv',site),dest,opts);
  fs.cpSync(src,join(stage,'hermes'),{...opts,filter:p=>opts.filter(p) &&
    !(path.dirname(p)===src && ['apps','tests','contributors','website','.github','benchmarks'].includes(path.basename(p)))});
  fs.writeFileSync(join(dest,'schai-hermes.pth'),path.relative(dest,join(stage,'hermes'))+'\n');
  const nodeBinary=installed(dir,'dsh')[0];
  if (win && !process.argv[2]) {
    fs.mkdirSync(join(stage,'dsh'));
    fs.renameSync(join(d,'node_modules'),join(stage,'dsh/node_modules'));
  } else fs.cpSync(join(d,'node_modules'),join(stage,'dsh/node_modules'),opts);
  fs.copyFileSync(nodeBinary,join(stage,win?'dsh/node.exe':'dsh/node'));
  fs.copyFileSync(join(d,nodeFolder,'LICENSE'),join(stage,'dsh/LICENSE.node'));
  const env = {...process.env,HERMES_HOME:join(dir,'test-profile'),DSH_HOME:join(dir,'dsh-profile'),PYTHONUTF8:'1'};
  for (const [id,bin,...args] of [
    ['hermes',win?'python/python.exe':'python/bin/python3.14','-I','-B','-m','hermes_cli.main'],
    ['dsh',win?'dsh/node.exe':'dsh/node',join(stage,'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')]
  ]) {
    const out = execFileSync(join(stage,bin),[...args,'--version'],{cwd:stage,env,encoding:'utf8',timeout:60000});
    if (!out.includes(versions[id])) throw Error(id+' version check failed '+out.slice(-200));
    console.log('Verified portable',id,versions[id]);
  }
  execFileSync(win?'tar.exe':'/usr/bin/tar',['-czf',archive,'-C',stage,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'}});
  const hash = createHash('sha256');
  for await (const part of fs.createReadStream(archive)) hash.update(part);
  fs.writeFileSync(path.resolve('build/engines.json'),JSON.stringify({sha256:hash.digest('hex'),versions,arch:process.arch,platform:process.platform}));
  console.log('Engine bundle bytes',fs.statSync(archive).size);
  if (!process.argv[2]) fs.rmSync(dir,{recursive:true,force:true});
}
build().catch(e=>{ console.error(e); process.exitCode=1; });
