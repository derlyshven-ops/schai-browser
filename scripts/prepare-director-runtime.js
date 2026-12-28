'use strict';
// Build time only. Schai never downloads executables when opening the editor.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const version = '4.5.17';
const hashes = {
  'macos-arm64.dmg': '42e93c32d8c7a2eff057139de332fbab029ba21d08163b14269e7c342163e406',
  'macos-x64.dmg': '52aacbe2adcde47d49634e48ae8097eab740a5522fb2c5ab76721753cb92cbba',
  'windows-x64.zip': '282b9bfc14065d6341c0d70d83992f80bde09d99e0099bff260c94bbec93803d',
};
const run = (binary, args) => execFileSync(binary, args, { stdio: 'inherit' });

async function prepare(resources, arch) {
  const mac = process.platform === 'darwin';
  if (!mac && process.platform !== 'win32') throw Error('Unsupported host');
  const suffix = mac ? 'macos-' + arch + '.dmg' : 'windows-' + arch + '.zip';
  if (!hashes[suffix]) throw Error('Missing Blender manifest for ' + suffix);
  const name = 'blender-' + version + '-' + suffix;
  const dir = path.join(resources, 'director');
  fs.mkdirSync(dir, { recursive: true });
  const temp = fs.mkdtempSync(path.join(dir, '.stage-'));
  try {
    const archive = path.join(temp, name);
    if (process.env.SCHAI_BLENDER_ARCHIVE) {
      fs.copyFileSync(process.env.SCHAI_BLENDER_ARCHIVE, archive);
    } else {
      run(mac ? '/usr/bin/curl' : 'curl.exe', ['--proto', '=https', '--proto-redir', '=https',
        '-fsSL', '--retry', '3', '--max-time', '900', '-o', archive,
        'https://download.blender.org/release/Blender4.5/' + name]);
    }
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
    if (hash.digest('hex') !== hashes[suffix]) throw Error('Blender SHA-256 mismatch: ' + name);
    if (mac) {
      const mount = path.join(temp, 'volume');
      const output = path.join(dir, arch === 'x64' ? 'Blender-x64.app' : 'Blender.app');
      run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, archive]);
      try {
        run('/usr/bin/ditto', [path.join(mount, 'Blender.app'), output]);
      } finally {
        run('/usr/bin/hdiutil', ['detach', mount]);
      }
      run('/usr/bin/codesign', ['--verify', '--deep', '--strict', output]);
      fs.accessSync(path.join(output, 'Contents', 'MacOS', 'Blender'), fs.constants.X_OK);
    } else {
      run('tar.exe', ['-xf', archive, '-C', temp]);
      const extracted = path.join(temp, name.slice(0, -4));
      fs.accessSync(path.join(extracted, 'blender.exe'));
      fs.renameSync(extracted, path.join(dir, 'Blender'));
    }
    for (const file of ['GPL-3.0.txt', 'BLENDER-NOTICE.txt']) {
      fs.copyFileSync(path.join(__dirname, '../electron/director', file), path.join(dir, file));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
module.exports = async function afterPack(context) {
  await prepare(path.join(context.appOutDir, 'resources'), 'x64');
};
if (require.main === module) {
  const [, , resources, arch] = process.argv;
  (async () => {
    for (const target of arch === 'universal' ? ['arm64', 'x64'] : [arch]) await prepare(resources, target);
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
