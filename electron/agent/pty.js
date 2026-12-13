'use strict';

const path = require('node:path');
const win = process.platform === 'win32';
const powershell = win ? path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe') : '';
const utf8 = '$OutputEncoding = [Console]::OutputEncoding = [Console]::InputEncoding = [Text.UTF8Encoding]::new($false); ';
function shell(command) {
  return win ? { file:powershell, args:['-NoLogo','-NoProfile','-Command',utf8 + command] }
    : { file:'/bin/sh', args:['-c',command] };
}
function interactive(cwd, command) {
  const spec = command ? shell(command) : win
    ? { file:powershell, args:['-NoLogo','-NoProfile','-NoExit','-Command',utf8] }
    : { file:'/bin/zsh', args:['-l'] };
  const pty = require('node-pty');
  const term = pty.spawn(spec.file, spec.args, {
    cwd, cols:100, rows:26, name:'xterm-256color', env:{...process.env, TERM:'xterm-256color'},
  });
  return term;
}
module.exports = { shell, interactive };
