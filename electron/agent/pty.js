'use strict';

const path = require('node:path');
const win = process.platform === 'win32';
const powershell = win ? path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe') : '';
const utf8 = '$OutputEncoding = [Console]::OutputEncoding = [Console]::InputEncoding = [Text.UTF8Encoding]::new($false); ';
function shell(command) {
  return win ? { file:powershell, args:['-NoLogo','-NoProfile','-Command',utf8 + command] }
    : { file:'/bin/sh', args:['-c',command] };
}
function interactive(cwd, command, client) {
  const spec = client || (command ? shell(command) : win
    ? { file:powershell, args:['-NoLogo','-NoProfile','-NoExit','-Command',utf8] }
    : { file:'/bin/zsh', args:['-l'] });
  const pty = require('node-pty');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !/^SCHAI_.*(?:TOKEN|KEY|PASSWORD|SECRET|AUTO_ALLOW|E2E)|^ELECTRON_RUN_AS_NODE$/i.test(key)));
  const term = pty.spawn(spec.file, spec.args, {
    cwd, cols:100, rows:26, name:'xterm-256color', env:{...env, TERM:'xterm-256color'},
  });
  return term;
}
function sessionChild(cwd, command) {
  const term = interactive(cwd,command);
  const {EventEmitter} = require('node:events');
  const child = Object.assign(new EventEmitter(), {
    pid:term.pid, stdin:new EventEmitter(), stdout:new EventEmitter(), stderr:new EventEmitter(),
    kill:()=>term.kill(),
  });
  child.stdin.write = data => term.write(String(data).replace(/\r?\n/g,'\r'));
  child.stdin.end = () => term.write('\x1a\r');
  term.onData(data => child.stdout.emit('data',data));
  term.onExit(({exitCode})=>child.emit('close',exitCode,null));
  return child;
}
module.exports = { shell, interactive, sessionChild };
