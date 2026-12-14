'use strict';

// Use the vendor's interactive client, including its own auth and permissions.
// No tokens, prompts, model settings or history are imported into Schai.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const platform = process.platform + '-' + process.arch;
const pins = require('./client-packages.json')[platform];
const windows = process.platform === 'win32';
const pending = new Map();
const ids = ['codex','claude'];

function validate(id) {
  if (!ids.includes(id) || !pins) throw Error('Клиент недоступен на этой платформе');
}
function location(root,id) {
  validate(id);
  const triple = windows ? 'x86_64-pc-windows-msvc' : (process.arch === 'arm64' ? 'aarch64' : 'x86_64')+'-apple-darwin';
  const binary = id + (windows ? '.exe' : '');
  const relative = id === 'codex' ? path.join('vendor',triple,'bin',binary) : binary;
  const version = path.basename(pins[id].tarball,'.tgz');
  const folder = path.join(root,'clients',version);
  return { binary, relative, folder, managed:path.join(folder,relative) };
}
function executable(file) {
  try {
    fs.accessSync(file,fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}
function resolve(root,id) {
  const {managed,binary,relative} = location(root,id);
  const home = os.homedir();
  const candidates = [managed,path.join(home,'.local','bin',binary)];
  // Do not search the project, a shell, or a project-supplied PATH.
  if (windows) {
    const modules = path.join(home,'AppData','Roaming','npm','node_modules');
    if (id === 'claude') candidates.push(path.join(modules,'@anthropic-ai','claude-code','bin',binary));
    else {
      const base = path.join(modules,'@openai','codex');
      candidates.push(...[modules,path.join(base,'node_modules')].map(d=>path.join(d,'@openai','codex-'+platform,relative)));
    }
  } else {
    for (const dir of ['/opt/homebrew/bin','/usr/local/bin']) candidates.push(path.join(dir,binary));
    if (id === 'codex') candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
    const nvm = path.join(home,'.nvm','versions','node');
    try {
      for (const ver of fs.readdirSync(nvm).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))) {
        candidates.push(path.join(nvm,ver,'bin',binary));
      }
    } catch { /* No nvm installation. */ }
  }
  return candidates.find(executable);
}

async function download(root,id,progress) {
  const {folder,relative,managed} = location(root,id);
  if (executable(managed)) return;
  const {tarball,integrity} = pins[id];
  const parent = path.dirname(folder);
  await fs.promises.mkdir(parent,{recursive:true,mode:0o700});
  const temp = await fs.promises.mkdtemp(path.join(parent,'.install-'));
  try {
    const archive = path.join(temp,'client.tgz');
    const response = await new Promise((resolve,reject)=>{
      require('node:https').get(tarball,{signal:AbortSignal.timeout(600000)},resolve).on('error',reject);
    });
    if (response.statusCode!==200) {
      response.destroy();
      throw Error('Реестр npm недоступен ('+response.statusCode+')');
    }
    const hash = crypto.createHash('sha512');
    let bytes=0, last=0;
    const check = new (require('node:stream').Transform)({
      transform(chunk,encoding,done) {
        bytes+=chunk.length;
        if (bytes>350*1024*1024) return done(Error('Слишком большой архив'));
        hash.update(chunk);
        if (bytes-last>=1048576) {
          last=bytes;
          progress?.({id,bytes,total:Number(response.headers['content-length'])||0});
        }
        done(null,chunk);
      }
    });
    await pipeline(response,check,fs.createWriteStream(archive,{flags:'wx'}));
    if ('sha512-'+hash.digest('base64') !== integrity) throw Error('Контрольная сумма клиента не совпала');
    const tar = windows ? path.join(process.env.SystemRoot,'System32','tar.exe') : '/usr/bin/tar';
    await execFile(tar,['-xf',archive,'-C',temp],{windowsHide:true,timeout:120000});
    const unpacked = path.join(temp,'package');
    const file = path.join(unpacked,relative);
    if (!windows) await fs.promises.chmod(file,0o755);
    if (!executable(file)) throw Error('В пакете отсутствует клиент');
    await fs.promises.rename(unpacked,folder);
  } finally {
    await fs.promises.rm(temp,{force:true,recursive:true,maxRetries:3});
  }
}
function install(root,id,progress) {
  validate(id);
  const key=location(root,id).folder;
  if (!pending.has(key)) pending.set(key,download(root,id,progress).finally(()=>pending.delete(key)));
  return pending.get(key);
}
function status(root) {
  return Object.fromEntries(ids.map(id=>[id,Boolean(pins && resolve(root,id))]));
}
function start(root,id,mode,project) {
  validate(id);
  if (!['start','resume'].includes(mode)) throw Error('Недопустимый режим клиента');
  if (project?.type !== 'local' || !path.isAbsolute(project.path) || !fs.statSync(project.path,{throwIfNoEntry:false})?.isDirectory())
    throw Error('Выберите локальную папку проекта на компьютере');
  const file=resolve(root,id);
  if (!file) throw Error('Сначала установите клиент');
  const args = mode==='resume' ? [id==='codex'?'resume':'--resume'] : [];
  const child=require('./pty').interactive(project.path,null,{file,args});
  return require('./terminal-sessions').registerSession(project.path,child,null,true);
}
module.exports={status,install,start};
