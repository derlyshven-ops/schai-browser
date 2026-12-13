'use strict';
// Resolve exactly the Windows graph on a Linux worker, then test it with the real Windows binaries.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const lock=require('./dsh-dependencies.json');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'deps-'));
fs.writeFileSync(path.join(cwd,'package.json'),JSON.stringify({...lock.packages[''],private:true}));
fs.writeFileSync(path.join(cwd,'package-lock.json'),JSON.stringify(lock));
execFileSync('npm',['ci','--os=win32','--cpu=x64','--ignore-scripts','--no-bin-links','--no-audit','--no-fund'],{cwd,stdio:'inherit'});
fs.accessSync(path.join(cwd,'node_modules/@deepseek-ai/dsh/lib/bin.js'));
execFileSync('tar',['-czf',path.resolve('build/dsh-win.tar.gz'),'--exclude=*.js.map','--exclude=*.pdb',
  '-C',cwd,'node_modules'],{stdio:'inherit'});
fs.rmSync(cwd,{recursive:true,force:true});
