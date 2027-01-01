'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createServer } = require('node:http');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const secretStore = require('../electron/secret-store');
const {
  changeExternalProvider,
  chatExternal,
  getExternalProviderSettings,
  loadExternalProvider,
  testAndSaveExternalProvider,
} = require('../electron/agent/external-provider');
const { resolveProjectSkill } = require('../electron/agent/project-skills');

async function tempDirectory(context) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'schai-harness-test-')));
  context.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('SSH keeps both ends of long output with UTF-8 boundaries and independent omission counts', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { EventEmitter } = require('node:events');
  const { sshExec } = require('../electron/agent/ssh-client');
  const { summarizeToolResult } = require('../electron/agent/tools');
  const host = { password: 'fixture' };
  let stdout = 'Ж' + 'a'.repeat(1998) + '📦' + 'b'.repeat(4000) + '📦' + 'c'.repeat(1999);
  let stderr = 'Ошибка\n' + 'z'.repeat(3000) + 'Итог\n';
  mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  mock.method(Client.prototype, 'end', () => {});
  mock.method(Client.prototype, 'exec', (command, done) => {
    const channel = new EventEmitter();
    channel.stderr = new EventEmitter();
    done(null, channel);
    for (const [stream, text] of [[channel, stdout], [channel.stderr, stderr]]) {
      const bytes = Buffer.from(text);
      stream.emit('data', bytes.subarray(0, 1));
      stream.emit('data', bytes.subarray(1));
    }
    channel.emit('close', 19);
  });

  const long = await sshExec(host, 'fixture');
  assert.equal(long.code, 19);
  for (const [key, text] of [['stdout', stdout], ['stderr', stderr]]) {
    assert.ok(text.startsWith(long[key]));
    assert.ok(text.endsWith(long[key + 'Tail']));
    assert.equal(long[key].length + long[key + 'Omitted'] + long[key + 'Tail'].length, text.length);
    assert.doesNotMatch(long[key] + long[key + 'Tail'], /[\uD800-\uDFFF\uFFFD]/);
  }
  assert.match(summarizeToolResult('ssh_exec', long), /пропущено:.*Итог/s);

  stdout = 'д'.repeat(4000);
  stderr = 'я'.repeat(2000);
  assert.deepEqual(await sshExec(host, 'fixture'), { code: 19, stdout, stderr });
  stdout = '\u0001'.repeat(4000) + 'Финал';
  stderr = '\u0000'.repeat(2000) + 'Причина';
  const escaped = await sshExec(host, 'fixture');
  assert.ok(JSON.stringify(escaped).length < 14000);
  assert.ok(escaped.stdoutTail.endsWith('Финал'));
  assert.ok(escaped.stderrTail.endsWith('Причина'));
});

test('SSH cancellation before or during connection prevents command execution', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { sshExec } = require('../electron/agent/ssh-client');
  const controller = new AbortController();
  const connect = mock.method(Client.prototype, 'connect', () => {});
  const destroy = mock.method(Client.prototype, 'destroy', () => {});
  const exec = mock.method(Client.prototype, 'exec', () => assert.fail('Command must not run'));
  const run = () => sshExec({ password: 'fixture' }, 'test', 30000, controller.signal);
  const pending = run();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(run(), { name: 'AbortError' });
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(destroy.mock.callCount(), 1);
  assert.equal(exec.mock.callCount(), 0);
});

test('Cancelling a directory read closes SFTP and ignores late callbacks', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { sftpList } = require('../electron/agent/ssh-client');
  const connect = mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  const destroy = mock.method(Client.prototype, 'destroy', () => {});
  let open;
  let finish;
  mock.method(Client.prototype, 'sftp', callback => { open = callback; });
  const readdir = mock.fn((dir, callback) => { finish = callback; });
  const controller = new AbortController();
  const list = signal => sftpList({ password: 'fixture' }, '/tmp/orders', signal);

  const opening = list(controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(opening, { name: 'AbortError' });
  open(null, { readdir });
  await assert.rejects(list(controller.signal), { name: 'AbortError' });
  assert.equal(readdir.mock.callCount(), 0);

  const second = new AbortController();
  const reading = list(second.signal);
  await new Promise(resolve => setImmediate(resolve));
  open(null, { readdir });
  await new Promise(resolve => setImmediate(resolve));
  second.abort();
  await assert.rejects(reading, { name: 'AbortError' });
  finish(null, []);
  assert.equal(connect.mock.callCount(), 2);
  assert.equal(destroy.mock.callCount(), 2);
});

test('SSH cancellation sends TERM once and a late exit code cannot turn it into success', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { EventEmitter } = require('node:events');
  const { sshExec } = require('../electron/agent/ssh-client');
  const controller = new AbortController();
  const channel = new EventEmitter();
  channel.stderr = new EventEmitter();
  channel.signal = mock.fn();
  mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  mock.method(Client.prototype, 'exec', (command, done) => {
    done(null, channel);
    controller.abort();
    channel.emit('close', 0);
  });
  const end = mock.method(Client.prototype, 'end', () => {});
  await assert.rejects(sshExec({ password: 'fixture' }, 'test', 30000, controller.signal), { name: 'AbortError' });
  assert.deepEqual(channel.signal.mock.calls.map(call => call.arguments), [['TERM']]);
  assert.equal(end.mock.callCount(), 1);
});

test('SSH cancellation waits for a pending exec channel before closing the connection', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { EventEmitter } = require('node:events');
  const { sshExec } = require('../electron/agent/ssh-client');
  const controller = new AbortController();
  const events = [];
  const channel = new EventEmitter();
  channel.stderr = new EventEmitter();
  channel.signal = signal => {
    events.push(signal);
    channel.emit('close', 0);
  };
  mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  mock.method(Client.prototype, 'exec', (command, done) => {
    events.push('exec');
    controller.abort();
    setImmediate(() => done(null, channel));
  });
  mock.method(Client.prototype, 'end', () => events.push('end'));
  await assert.rejects(sshExec({ password: 'fixture' }, 'test', 30000, controller.signal), { name: 'AbortError' });
  assert.deepEqual(events, ['exec', 'TERM', 'end']);
});

test('SFTP upload bounds local reads and preserves binary bytes including empty files', async context => {
  const { readUploadFile } = require('../electron/agent/ssh-client');
  const dir = await tempDirectory(context);
  const file = path.join(dir, 'образец.bin');
  const bytes = Buffer.from([0, 255, 10, 128, 0]);
  await fs.writeFile(file, bytes);
  assert.deepEqual(await readUploadFile(file), bytes);
  await fs.truncate(file, 0);
  assert.equal((await readUploadFile(file)).length, 0);
  await fs.truncate(file, 16 * 1024 * 1024 + 1);
  await assert.rejects(readUploadFile(file), /16 МБ/);
  await assert.rejects(readUploadFile(dir), /обычный файл|EISDIR|EPERM/);
});

test('SFTP upload rejects a file growing beyond the checked size and closes the handle', async ({ mock }) => {
  const { readUploadFile } = require('../electron/agent/ssh-client');
  const handle = {
    stat: async () => ({ isFile: () => true, size: 1 }),
    read: async (buffer, offset, length) => ({ bytesRead: length }),
    close: mock.fn(),
  };
  mock.method(fs, 'open', async () => handle);
  await assert.rejects(readUploadFile('fixture.bin'), /Размер файла изменился/);
  assert.equal(handle.close.mock.callCount(), 1);
});

test('SFTP tools upload a binary file from a Unicode workspace path and report its exact size', async context => {
  const { Client } = require('ssh2');
  const { executeTool } = require('../electron/agent/tools');
  const workspace = await tempDirectory(context);
  const localPath = path.join('Данные 7', 'отчёт №7.bin');
  const remotePath = '/tmp/отчёт №7.bin';
  const bytes = Buffer.alloc(65539, 0xff);
  bytes[0] = 0;
  await fs.mkdir(path.dirname(path.join(workspace, localPath)));
  await fs.writeFile(path.join(workspace, localPath), bytes);
  const hostId = 'fixture';
  await fs.writeFile(path.join(workspace, 'ssh-hosts.json'), JSON.stringify({
    hosts: [{ id: hostId, host: 'fixture.invalid', username: 'test', password: 'fixture' }],
  }));

  const files = new Map();
  const sftp = {
    mkdir: (file, mode, done) => done(),
    rmdir: (file, done) => done(),
    lstat: (file, done) => done(Object.assign(new Error('Missing'), { code: 2 })),
    open(file, flags, mode, done) {
      assert.equal(flags, 'wx');
      files.set(file, Buffer.alloc(0));
      done(null, file);
    },
    write(file, data, offset, length, position, done) {
      assert.equal(position, 0);
      files.set(file, Buffer.from(data.subarray(offset, offset + length)));
      done();
    },
    fstat: (file, done) => done(null, { size: files.get(file).length }),
    close: (file, done) => done(),
    rename(file, dest, done) {
      files.set(dest, files.get(file));
      files.delete(file);
      done();
    },
    readdir(dir, done) {
      done(null, [...files].map(([file, data]) => ({
        filename: path.posix.basename(file), attrs: { size: data.length, isDirectory: () => false },
      })));
    },
  };
  context.mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  context.mock.method(Client.prototype, 'sftp', done => done(null, sftp));
  context.mock.method(Client.prototype, 'end', () => {});
  const ctx = { toolProfile: 'system', workspace, userDataPath: workspace };
  const upload = await executeTool('upload_file', { hostId, localPath, remotePath }, ctx);
  const listing = await executeTool('sftp_list', { hostId, path: '/tmp' }, ctx);
  assert.equal(upload.bytes, bytes.length);
  assert.deepEqual(files.get(remotePath), bytes);
  assert.deepEqual(listing.items, [{ name: 'отчёт №7.bin', path: remotePath, type: 'file', bytes: bytes.length }]);
  if (process.env.CI) {
    const evidence = { platform: process.platform, localPath, upload, listing };
    console.log('SFTP_FIXTURE ' + Buffer.from(JSON.stringify(evidence)).toString('base64'));
  }
});

test('an interrupted SFTP write leaves the original intact and removes the partial upload', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { sftpWrite } = require('../electron/agent/ssh-client');
  const target = '/tmp/заказ.txt';
  const files = new Map([[target, 'оригинал']]);
  const sftp = {
    mkdir: (file, mode, done) => done(),
    rmdir: (file, done) => done(),
    lstat: (file, done) => done(null, { size: Buffer.byteLength(files.get(file)), isFile: () => true }),
    createReadStream: file => require('node:stream').Readable.from([Buffer.from(files.get(file))]),
    open(file, flags, ...args) {
      if (flags === 'wx') files.set(file, '');
      else assert.equal(flags, 'r+');
      args.at(-1)(null, file);
    },
    close: (handle, done) => done(),
    write(handle, bytes, offset, length, position, done) {
      files.set(handle, bytes.subarray(0, 4));
      done(new Error('Connection lost'));
    },
    unlink(file, done) {
      files.delete(file);
      done();
    },
  };
  mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  mock.method(Client.prototype, 'sftp', done => done(null, sftp));
  mock.method(Client.prototype, 'end', () => {});
  await assert.rejects(sftpWrite({ password: 'fixture' }, target, 'новый текст'), /Connection lost/);
  assert.deepEqual([...files], [[target, 'оригинал']]);
});

test('a config created by another process survives connection errors and a late existence check', async (context) => {
  const { Client } = require('ssh2');
  const { sftpWrite } = require('../electron/agent/ssh-client');
  const { writeRemoteChecked } = require('../electron/agent/config-validate');
  const file = '/tmp/other.sh';
  const original = 'created by another process';
  let stored;
  const input = {
    host: { password: 'fixture' }, remotePath: file, content: 'if then',
    sftpReadBuffer: async () => {
      stored = original;
      throw Object.assign(new Error('Missing'), { code: 2 });
    },
    sftpWrite,
    sshExec: () => { stored = null; },
  };
  let stage = 'connect';
  context.mock.method(Client.prototype, 'connect', function () {
    this.emit(stage === 'connect' ? 'error' : 'ready', new Error('Disconnected'));
  });
  context.mock.method(Client.prototype, 'end', () => {});
  context.mock.method(Client.prototype, 'sftp', done => {
    if (stage === 'sftp') return done(new Error('Disconnected'));
    done(null, {
      mkdir: (path, mode, done) => done(),
      rmdir: (path, done) => done(),
      lstat: (path, callback) => callback(null, { isFile: () => true }),
      open: () => { stored = null; throw new Error('Unexpected write'); },
    });
  });
  for (stage of ['connect', 'sftp', 'lstat']) {
    await assert.rejects(writeRemoteChecked(input), stage === 'lstat' ? /Файл появился/ : /Disconnected/);
    assert.equal(stored, original);
  }
});

test('SFTP protects concurrent edits and never removes a newly published configuration', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { Readable } = require('node:stream');
  const { sftpWrite, sftpUpload, sftpReadBuffer } = require('../electron/agent/ssh-client');
  const { writeRemoteChecked } = require('../electron/agent/config-validate');
  const remotePath = '/tmp/test.sh';
  const host = { password: 'fixture' };
  const files = new Map();
  const other = Buffer.from('other');
  let locked = false;
  let changeDuringWrite = true;
  const sftp = {
    mkdir(file, mode, done) {
      assert.equal(locked, false);
      locked = true;
      done();
    },
    rmdir(file, done) {
      locked = false;
      done();
    },
    lstat(file, done) {
      if (!files.has(file)) return done(Object.assign(new Error('Missing'), { code: 2 }));
      done(null, { isFile: () => true, size: files.get(file).length, mode: 0o644, mtime: 1 });
    },
    createReadStream(file) {
      if (files.has(file)) return Readable.from([files.get(file)]);
      return Readable.from((async function* () { throw Object.assign(new Error('Missing'), { code: 2 }); })());
    },
    open: (file, flags, ...args) => args.at(-1)(null, file),
    close: (file, done) => done(),
    fstat: (file, done) => done(null, { size: files.get(file).length }),
    fchmod: (file, mode, done) => done(),
    write(file, data, offset, length, position, done) {
      files.set(file, data);
      if (changeDuringWrite) files.set(remotePath, other);
      done();
    },
    rename(file, dest, done) {
      files.set(dest, files.get(file));
      files.delete(file);
      done();
    },
    unlink(file, done) {
      files.delete(file);
      done();
    },
  };
  sftp.ext_openssh_rename = sftp.rename;
  mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  mock.method(Client.prototype, 'sftp', done => done(null, sftp));
  mock.method(Client.prototype, 'end', () => {});
  files.set(remotePath, Buffer.from('first'));
  await assert.rejects(sftpWrite(host, remotePath, 'write'), /изменён другим процессом/);
  assert.deepEqual([...files], [[remotePath, other]]);
  assert.equal(locked, false);

  changeDuringWrite = false;
  for (const exists of [false, true]) {
    files.clear();
    if (exists) files.set(remotePath, Buffer.from('first'));
    await assert.rejects(writeRemoteChecked({
      host, remotePath: exists ? remotePath : '/tmp/nginx-test.conf', content: 'write', sftpWrite, sftpUpload, sftpReadBuffer,
      sshExec: async (host, command) => {
        if (command.startsWith('bash -lc')) return { code: 0 };
        files.set(exists ? remotePath : '/tmp/nginx-test.conf', other);
        throw new Error('Connection lost');
      },
    }), exists ? /Не удалось подтвердить откат.*изменён другим процессом/s : /Новый файл сохранён/);
    assert.deepEqual([...files], [[exists ? remotePath : '/tmp/nginx-test.conf', other]]);
    assert.equal(locked, false);
  }
});

test('SFTP honours cancellation during staging and distinguishes a refused SSH key after the write', async ({ mock }) => {
  const { Client } = require('ssh2');
  const { sftpWrite, sftpUpload, sftpReadBuffer } = require('../electron/agent/ssh-client');
  const { writeRemoteChecked } = require('../electron/agent/config-validate');
  const controller = new AbortController();
  const host = { password: 'fixture' };
  const files = new Map();
  let bytesSent = 0;
  let active = controller;
  const sftp = {
    mkdir: (path, attrs, done) => done(),
    rmdir: (path, done) => done(),
    lstat: (file, done) => done(Object.assign(new Error('Missing'), { code: 2 })),
    open: (file, flags, mode, done) => done(null, file),
    write(file, data, offset, length, position, done) {
      bytesSent += length;
      files.set(file, data.subarray(offset, offset + length));
      active?.abort();
      done();
    },
    close: (file, done) => done(),
    fstat: (file, done) => done(null, { size: files.get(file).length }),
    rename(file, dest, done) {
      if (active) assert.fail('A cancelled write must not be published');
      files.set(dest, files.get(file));
      files.delete(file);
      done();
    },
    unlink(file, done) {
      files.delete(file);
      done();
    },
  };
  mock.method(Client.prototype, 'connect', function () { this.emit('ready'); });
  mock.method(Client.prototype, 'sftp', done => done(null, sftp));
  mock.method(Client.prototype, 'end', () => {});
  await assert.rejects(sftpWrite(host, '/tmp/order.txt', 'data', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(files.size, 0);

  active = new AbortController();
  bytesSent = 0;
  await assert.rejects(sftpUpload(host, '/tmp/large.bin', Buffer.alloc(512 * 1024), {
    signal: active.signal,
  }), { name: 'AbortError' });
  assert.equal(bytesSent, 128 * 1024);
  assert.equal(files.size, 0);
  active = null;
  await sftpWrite(host, '/tmp/order.txt', 'retry', { signal: new AbortController().signal });
  assert.equal(files.get('/tmp/order.txt').toString(), 'retry');

  const reader = new AbortController();
  const stream = new (require('node:stream').PassThrough)();
  sftp.createReadStream = () => {
    setImmediate(() => reader.abort());
    return stream;
  };
  await assert.rejects(sftpReadBuffer(host, '/tmp/order.txt', { signal: reader.signal }), { name: 'AbortError' });
  assert.equal(stream.destroyed, true);

  let writes = 0;
  for (const before of [true, false]) {
    await assert.rejects(writeRemoteChecked({
      host, remotePath: '/tmp/nginx.conf', content: 'data',
      sftpReadBuffer: async () => ({ buffer: Buffer.from('previous') }),
      sftpWrite: async () => { writes++; return { ok: true }; },
      sshExec: async (host, command) => {
        if (!before && command.startsWith('bash -lc')) return { code: 0 };
        throw Object.assign(new Error('Key declined'), { sshRefusal: 'key' });
      },
    }), error => error.sshRefusal === 'key' && Boolean(error.sftpOutcome) === !before);
    assert.equal(writes, before ? 0 : 1);
  }
});

test('remote config write stops when the existing file cannot be backed up', async () => {
  const { writeRemoteChecked } = require('../electron/agent/config-validate');
  const never = () => assert.fail('The remote file must be left alone');
  for (const error of [new Error('file exceeds backup limit'), Object.assign(new Error('Permission denied'), { code: 3 })]) {
    await assert.rejects(writeRemoteChecked({
      host: {}, remotePath: '/tmp/test.sh', content: 'if then\n',
      sftpReadBuffer: async () => { throw error; },
      sftpWrite: never, sftpUpload: never, sshExec: never,
    }), /не изменён: не удалось сохранить резервную копию/);
  }
});

test('remote config rollback preserves the original bytes and reports failed cleanup', async () => {
  const { writeRemoteChecked } = require('../electron/agent/config-validate');
  const original = Buffer.from([0x23, 0x20, 0xff, 0x0a]);
  const host = { id: 'fixture' };
  const remotePath = '/tmp/test.sh';
  const content = 'if then\n';
  let stored = original;
  const invalid = { code: 2, stderr: 'syntax error' };
  const input = {
    host, remotePath, content,
    sftpReadBuffer: async () => ({ buffer: original }),
    sftpWrite: async () => { stored = Buffer.from(content); return { ok: true }; },
    sftpUpload: async (_host, _file, bytes) => { stored = bytes; },
    sshExec: async (_host, command) => { assert.match(command, /^bash -c/); return invalid; },
  };
  await assert.rejects(writeRemoteChecked(input), /Правка отменена: bash -n.*Прежнее содержимое возвращено/s);
  assert.deepEqual(stored, original);

  await assert.rejects(writeRemoteChecked({
    ...input,
    sshExec: async () => { throw new Error('Connection lost'); },
  }), /Connection lost.*Прежнее содержимое возвращено/s);
  assert.deepEqual(stored, original);

  await assert.rejects(writeRemoteChecked({
    ...input,
    sftpReadBuffer: async () => { throw Object.assign(new Error('No such file'), { code: 2 }); },
    sftpUpload: () => assert.fail('There was no previous file'),
    sftpWrite: async (host, file, content, options) => {
      await options.validateStage('/tmp/.fixture.tmp');
      assert.fail('Invalid new file must not be published');
    },
  }), /bash -n не принял новый файл/);
});

test('remote config reports a pre-existing validation failure without marking the edit checked', async () => {
  const { writeRemoteChecked } = require('../electron/agent/config-validate');
  const input = {
    host: {}, remotePath: '/tmp/nginx-fixture.conf', content: '# fixture',
    sftpReadBuffer: async () => ({ buffer: Buffer.from('# previous fixture') }),
    sftpWrite: async () => ({ ok: true }),
    sftpUpload: () => assert.fail('An already invalid global config should not trigger rollback'),
    sshExec: async () => ({ code: 1, stderr: 'unrelated invalid config' }),
  };
  const result = await writeRemoteChecked(input);
  assert.equal(result.ok, true);
  assert.equal(result.checked, undefined);
  assert.match(result.validationWarning, /до записи, и после неё.*unrelated invalid config/s);

  let restored = false;
  await assert.rejects(writeRemoteChecked({
    ...input,
    sftpUpload: async () => { restored = true; },
    sshExec: async (_host, command) => {
      if (command.startsWith('bash -lc')) throw new Error('SSH timeout');
      return { code: 1, stderr: 'invalid config after the edit' };
    },
  }), /Правка отменена: nginx -t/);
  assert(restored);
});

test('clipboard file requests retain the whole unquoted folder and never copy the instruction', async context => {
  const { localPlan } = require('../electron/agent/orchestrator');
  const { runAgentLoop } = require('../electron/agent/agent-loop');
  const { executeTool, toolDefs } = require('../electron/agent/tools');
  const workspace = await tempDirectory(context);
  const folder = 'мой первый файл 2026';
  const file = folder + '/config.txt';
  const text = 'Скопируй содержимое файла config.txt в буфер обмена из папки с пробелом ' + folder + '.';
  const [plan] = localPlan(text);
  assert.equal(plan.tool, 'read_file');
  assert.equal(plan.args.path, file);
  assert.equal(plan.copyToClipboard, true);
  assert.equal(localPlan(text.replace(folder, '«' + folder + '»'))[0].args.path, file);
  for (const name of ['notes.txt', '«notes.txt»', '"notes.txt"']) {
    assert.deepEqual(localPlan('Скопируй содержимое файла ' + name + ' в буфер обмена'), [
      { tool: 'read_file', args: { path: 'notes.txt' }, copyToClipboard: true },
    ]);
  }
  assert.deepEqual(localPlan('Скопируй в буфер обмена содержимое файла AGENTS.md'), [
    { tool: 'read_file', args: { path: 'AGENTS.md' }, copyToClipboard: true },
  ]);
  assert.equal(localPlan('Скопируй в буфер обмена содержимое файла ../AGENTS.md'), null);
  assert.equal(localPlan('Скопируй текст файла ../notes.txt в буфер обмена'), null);
  assert.equal(localPlan('Скопируй текст файла один или другой в буфер обмена'), null);
  assert.equal(localPlan('Скопируй «Привет» в буфер обмена')[0].args.text, 'Привет');
  for (const literal of ['текст файла config', 'содержимое файла config']) {
    assert.equal(localPlan('Скопируй «' + literal + '» в буфер обмена')[0].args.text, literal);
  }
  assert.equal(localPlan(text.replace(folder, '../другая')), null);
  await fs.mkdir(path.join(workspace, folder));
  await fs.mkdir(path.join(workspace, 'мой'));
  await fs.writeFile(path.join(workspace, 'мой', 'config.txt'), 'Неверный файл');
  const content = 'Код 71\r\nСумма 12845 ₽\n';
  await fs.writeFile(path.join(workspace, file), content);
  const ctx = { text, workspace, toolProfile: 'system', onEvent() {} };
  async function copy(request, denied = false) {
    const writes = [];
    await runAgentLoop(ctx, { modelInfo: { id: 'test' }, config: { stream: false }, systemPrompt: 'sys' }, {
      copyFile: file,
      toolDefs,
      askModel: async () => ({ content: '<tool_call>' + JSON.stringify({ name: 'read_file', arguments: { path: request } }) + '</tool_call>' }),
      runToolStep: async ({ step }) => {
        if (step.tool === 'clipboard_write') {
          writes.push(step.args.text);
          return { result: { written: true } };
        }
        if (denied) return { error: 'denied' };
        return { result: await executeTool(step.tool, step.args, { ...ctx, clipboardSource: step.copyToClipboard }) };
      },
    });
    return writes;
  }
  assert.deepEqual(await copy(file), [content]);
  assert.deepEqual(await copy('мой/config.txt'), []);
  assert.deepEqual(await copy(file, true), []);
});

test('video polls require an explicit final result and retain reported billing', async context => {
  const { siteGenerateVideo } = require('../electron/agent/site-capabilities');
  const url = 'https://media.example.test/clip.mp4';
  const replies = [
    {ok:true, taskId:'clip', status:'completed', charged_pt:55, duration:4},
    {ok:true, url:'https://media.example.test/preview.mp4'},
    {ok:true, status:'completed', url, duration:8},
  ];
  context.mock.method(globalThis, 'fetch', async()=>Response.json(replies.shift()));
  context.mock.method(globalThis, 'setTimeout', callback=>queueMicrotask(callback));
  const result = await siteGenerateVideo({prompt:'Белая лодка', accessToken:'test'});
  assert.equal(result.url, url);
  assert.equal(result.duration, 8);
  assert.equal(result.charged_pt, 55);
  assert.equal(replies.length, 0);
  for (const charge of [20, 0]) {
    replies.push(
      {ok:true, taskId:'clip', status:'pending'},
      {ok:true, status:'processing', charged_pt:charge, duration:6},
      {ok:true, status:'done', url},
    );
    const final = await siteGenerateVideo({prompt:'Белая лодка', accessToken:'test'});
    assert.equal(final.duration, 6);
    assert.equal(final.charged_pt, charge);
    assert.equal(replies.length, 0);
  }
});

test('source indexing and cache reuse exclude private folders and linked files', async context => {
  const workspace = await tempDirectory(context);
  const indexPath = require.resolve('../electron/agent/code-index');
  const saved = require.cache[indexPath];
  const embeddings = require('../electron/agent/embeddings-engine');
  context.mock.method(embeddings, 'embedText', async () => new Float32Array(384));
  delete require.cache[indexPath];
  context.after(() => { require.cache[indexPath] = saved; });
  const { buildIndex, getIndex } = require(indexPath);
  const privateDir = path.join(workspace, 'secrets');
  const linked = path.join(workspace, 'linked');
  await fs.mkdir(privateDir);
  await fs.writeFile(path.join(privateDir, 'hidden.js'), 'function hiddenOnly() {}');
  await fs.writeFile(path.join(workspace, 'public.js'), 'function publicOnly() {}');
  await fs.symlink(privateDir, linked, 'junction');
  if (process.platform !== 'win32') {
    await fs.symlink(path.join(privateDir, 'hidden.js'), path.join(workspace, 'alias.js'));
  }
  await buildIndex(workspace);
  assert.deepEqual(getIndex(workspace).docs.map(doc => doc.relative), ['public.js']);
  delete require.cache[indexPath];
  const restored = await require(indexPath).ensureIndex(workspace);
  assert.deepEqual(restored.docs.map(doc => doc.relative), ['public.js']);
});

test('a workbook alias cannot expose protected cells in the automatic viewer context', async context => {
  const { openFileContext } = require('../electron/agent/orchestrator');
  const { xlsxCreate } = require('../electron/agent/office-docs');
  const workspace = await tempDirectory(context);
  const folder = path.join(workspace, 'secrets');
  await fs.mkdir(folder);
  const file = path.join(folder, 'private.xlsx');
  const alias = path.join(workspace, 'report.xlsx');
  const marker = 'SYNTHETIC_CELL_759';
  const book = xlsxCreate([{ name: 'Data', rows: [['Label'], [marker]] }]).toBuffer();
  await fs.writeFile(file, book);
  await fs.symlink(folder, path.join(workspace, 'linked'), 'junction');
  const viewer = { path: path.join(workspace, 'linked', 'private.xlsx') };
  const ctx = { workspace, userDataPath: workspace, ideContext: { viewer }, onEvent() {} };
  const protectedContext = await openFileContext(ctx);
  assert.ok(protectedContext.includes(JSON.stringify(viewer.path)));
  assert.ok(!protectedContext.includes(marker));
  const remote = { path: alias, remotePath: '/reports/annual.xlsx', hostId: 'qa-host' };
  const remoteContext = await openFileContext({ ...ctx, ideContext: { viewer: remote } });
  assert.ok(remoteContext.includes(JSON.stringify({ hostId: remote.hostId, path: remote.remotePath })));
  assert.ok(!remoteContext.includes(alias));
  await fs.writeFile(alias, book);
  viewer.path = alias;
  assert.ok((await openFileContext(ctx)).includes(marker));
});

test('listing spreadsheet tabs is read-only and does not produce an edited file', async context => {
  const { executeTool, isReadOnlyToolCall } = require('../electron/agent/tools');
  const { xlsxCreate } = require('../electron/agent/office-docs');
  const workspace = await tempDirectory(context);
  const file = 'Отчёт.xlsx';
  const original = xlsxCreate([{ name: 'Архив' }, { name: 'Декабрь' }]).toBuffer();
  await fs.writeFile(path.join(workspace, file), original);
  const args = { action: 'list', file };
  assert.equal(isReadOnlyToolCall('sheet_tabs', args), true);
  const { isSecretRead } = require('../electron/agent/permissions');
  assert.equal(isSecretRead('sheet_tabs', args), false);
  for (const name of ['~/.ssh/report.xlsx', '~/secrets/report.xlsx', 'C:\\test\\secrets\\report.xlsx']) {
    assert.equal(isSecretRead('sheet_tabs', { action: 'list', file: name }), true);
  }
  const result = await executeTool('sheet_tabs', args, { toolProfile: 'system', workspace, userDataPath: workspace });
  assert.match(result.text, /1. «Архив», 2. «Декабрь»/);
  assert.equal(result.changed, undefined);
  assert.equal(result.path, undefined);
  assert.deepEqual(await fs.readFile(path.join(workspace, file)), original);
  for (const action of ['add', 'rename', 'delete', undefined]) {
    assert.equal(isReadOnlyToolCall('sheet_tabs', { action }), false);
  }
});

test('read_file honors explicit line ranges in text and Markdown documents', async (context) => {
  const dir = await tempDirectory(context);
  const { executeTool } = require('../electron/agent/tools');
  const modelContext = { toolProfile: 'system', workspace: dir };
  const text = 'Первая строка\r\nВторая строка\r\nТретья строка';
  for (const extension of ['txt', 'md']) {
    const name = 'notes.' + extension;
    await fs.writeFile(path.join(dir, name), text);
    const preview = await executeTool('read_file', { path: name }, modelContext);
    assert.equal(preview.kind, extension);
    assert.equal(preview.content, text);

    const page = await executeTool('read_file', { path: name, offset: 2, limit: 1 }, modelContext);
    assert.equal(page.content, 'Вторая строка');
    assert.equal(page.offset, 2);
    assert.equal(page.returnedLines, 1);
    assert.equal(page.totalLines, 3);
    assert.equal(page.truncated, true);
  }

  await fs.writeFile(path.join(dir, 'large.txt'), 'short line\n'.repeat(64_000) + 'last line');
  const last = await executeTool('read_file', { path: 'large.txt', offset: 64_001, limit: 1 }, modelContext);
  assert.equal(last.content, 'last line');
  assert.equal(last.truncated, false);
});

test('Word tools preserve table values and formatting around empty XML elements', async (context) => {
  const workspace = await tempDirectory(context);
  const { executeTool, toolDefs } = require('../electron/agent/tools');
  const { docxCreate, Pkg } = require('../electron/agent/office-docs');
  const modelContext = { toolProfile: 'system', workspace, userDataPath: workspace };
  const file = 'offer.docx';
  const filepath = path.join(workspace, file);
  const pkg = docxCreate('# Прайс\n\n| Пакет | Цена |\n| --- | --- |\n| Парус | **2520 ₽** |');
  let xml = pkg.get('word/document.xml');
  xml = xml.replace('<w:t xml:space="preserve">2520 ₽</w:t>', '<w:t xml:space="preserve"/><w:t xml:space="preserve">2520 ₽</w:t>');
  xml = xml.replace('<w:r><w:t xml:space="preserve">Парус', '<w:r/><w:r><w:t xml:space="preserve">Парус');
  pkg.set('word/document.xml', xml);
  const original = pkg.toBuffer();
  await fs.writeFile(filepath, original);

  const found = await executeTool('doc_find', { file, text: '2520 ₽' }, modelContext);
  assert.match(found.text, /\(T1 R2 C2\): \[\[2520 ₽\]\]/);
  const table = await executeTool('doc_read', { file, table: 'T1' }, modelContext);
  assert.match(table.text, /R2: C1=Парус \| C2=2520 ₽/);
  const paragraphs = await executeTool('doc_read', { file, from: 4, to: 5 }, modelContext);
  assert.match(paragraphs.text, /¶4 \[T1 R2 C1\]: Парус\n¶5 \[T1 R2 C2\]: \*\*2520 ₽\*\*/);

  const operation = toolDefs().find(({ name }) => name === 'doc_edit').parameters.properties.ops.items;
  assert.deepEqual(operation.required, ['op']);
  assert.equal(operation.properties.table.type, 'integer');
  await assert.rejects(executeTool('doc_edit', { file, ops: [{ replace: { find: '2520 ₽', replace: '2810 ₽' } }] }, modelContext), /ops\[0\]\.op/);
  assert.ok((await fs.readFile(filepath)).equals(original));
  await executeTool('doc_edit', { file, ops: [{ op: 'replace', find: '2520 ₽', replace: '2810 ₽' }] }, modelContext);
  const written = Pkg.load(filepath).get('word/document.xml');
  assert.match(written, /<w:b\/><w:bCs\/>.*<w:t xml:space="preserve"\/><w:t xml:space="preserve">2810 ₽<\/w:t>/);
  const changed = await executeTool('doc_read', { file, table: 1 }, modelContext);
  assert.match(changed.text, /C2=2810 ₽/);
  await executeTool('doc_undo', { file }, modelContext);
  assert.ok((await fs.readFile(filepath)).equals(original));

  await assert.rejects(executeTool('doc_read', { file, table: 'Tbogus' }, modelContext), /Номер таблицы/);
  await assert.rejects(executeTool('doc_read', { file, table: 7 }, modelContext), /Таблицы T7 нет/);
  await assert.rejects(executeTool('doc_read', { file, from: 1.5 }, modelContext), /диапазон целых номеров/);
  await assert.rejects(executeTool('doc_read', { file, from: 5, to: 2 }, modelContext), /диапазон целых номеров/);
});

test('CSV tools agree on columns with decimal commas and quoted comments', async (context) => {
  const workspace = await tempDirectory(context);
  const { executeTool } = require('../electron/agent/tools');
  const modelContext = { toolProfile: 'system', workspace };
  const file = 'report.csv';
  const note = '"Пакет, тариф, план, факт, оплата, сверка, учёт"';
  const csv = [
    '\uFEFFКанал;Статус;Выручка;Клики;Показы;Комментарий',
    'Север;Оплачен;1200,50;15;300;"Пакет, тариф, ""сверка""\r\nучёт"',
    `Север;Оплачен;300,00;10;200;${note}`,
    `Юг;Оплачен;950,25;2;100;${note}`,
    `Запад;Оплачен;0,00;0;0;${note}`,
    `Юг;Отменён;5000,00;100;100;${note}`,
    `Итого;Оплачен;99999,00;999;999;${note}`,
  ].join('\r\n');
  await fs.writeFile(path.join(workspace, file), csv);

  const doc = await executeTool('read_document', { path: file }, modelContext);
  assert.deepEqual(doc.rows[1], ['Север', 'Оплачен', '1200,50', '15', '300', 'Пакет, тариф, "сверка"\r\nучёт']);
  const overview = await executeTool('sheet_overview', { file }, modelContext);
  assert.match(overview.text, /строк данных 5, шапка в строке 1/);
  assert.match(overview.text, /C: «Выручка»/);
  const read = await executeTool('sheet_read', { file, range: 'C2:E2' }, modelContext);
  assert.match(read.text, /C2=1200,50 \| D2=15 \| E2=300/);
  const query = await executeTool('sheet_query', { file, query: {
    filters: [{ column: 'Статус', op: '=', value: 'Оплачен' }],
    group_by: ['Канал'],
    aggregates: [
      { fn: 'sum', column: 'Выручка', as: 'Выручка' },
      { fn: 'ratio', column: 'Клики', of: 'Показы', as: 'CTR' },
    ],
  } }, modelContext);
  assert.match(query.text, /\| Север \| 2 \| 1\s500,5 \| 0,05 \(=5%\) \|/);
  assert.match(query.text, /\| Юг \| 1 \| 950,25 \| 0,02 \(=2%\) \|/);
  assert.match(query.text, /\| Запад \| 1 \| 0 \| — \|/);
  assert.match(query.text, /ИТОГО по подошедшим строкам: Выручка = 2\s450,75/);
  assert.match(query.text, /строки «Итого» \(7\) не учитывал/);

  await fs.writeFile(path.join(workspace, 'standard.csv'), 'Name,Note\nA,"two; semicolons; here"\nB,"another; comment; here"\n');
  const standard = await executeTool('read_document', { path: 'standard.csv' }, modelContext);
  assert.deepEqual(standard.rows[1], ['A', 'two; semicolons; here']);
  await fs.writeFile(path.join(workspace, 'sample.tsv'), 'Name\tNote\nA\t"two, commas, here"\n');
  const tsv = await executeTool('read_document', { path: 'sample.tsv' }, modelContext);
  assert.deepEqual(tsv.rows[1], ['A', 'two, commas, here']);
});

test('Excel rollback restores the correct workbook after same-second writes to identically named files', async (context) => {
  const workspace = await tempDirectory(context);
  const { executeTool } = require('../electron/agent/tools');
  const { xlsxCreate } = require('../electron/agent/office-docs');
  const modelContext = { toolProfile: 'system', workspace, userDataPath: workspace };
  const north = path.join('north', 'report.xlsx');
  const south = path.join('south', 'report.xlsx');
  const original = new Map();
  for (const [file, region, actual] of [[north, 'Север', 900], [south, 'Юг', 750]]) {
    const contents = xlsxCreate([{ name: 'Отчёт', rows: [['Регион', 'План', 'Факт', 'Отклонение'], [region, 1000, actual, '=C2-B2']] }]).toBuffer();
    await fs.mkdir(path.dirname(path.join(workspace, file)));
    await fs.writeFile(path.join(workspace, file), contents);
    original.set(file, contents);
    const initial = await executeTool('sheet_read', { file, range: 'C2:D2' }, modelContext);
    assert.match(initial.text, new RegExp(`C2=${actual} \\| D2=${actual - 1000} ƒ`));
  }
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T00:45:00Z') });

  await assert.rejects(executeTool('sheet_write', { file: north, start_cell: 'D2', values: [[120]] }, modelContext), /формулы/);
  assert.deepEqual(await fs.readFile(path.join(workspace, north)), original.get(north));

  for (const [file, actual] of [[north, 1120], [south, 1260]]) {
    const written = await executeTool('sheet_write', { file, start_cell: 'C2', values: [[actual]] }, modelContext);
    assert.match(written.text, /^✅/u);
    const checked = await executeTool('sheet_read', { file, range: 'C2:D2' }, modelContext);
    assert.match(checked.text, new RegExp(`C2=${actual} \\| D2=${actual - 1000}`));
    const formula = await executeTool('sheet_read', { file, range: 'D2', formulas: true }, modelContext);
    assert.match(formula.text, /D2==C2-B2/);
  }
  await executeTool('sheet_undo', { file: north }, modelContext);
  assert.ok((await fs.readFile(path.join(workspace, north))).equals(original.get(north)), 'Undo restored the north workbook byte for byte');
  const restored = await executeTool('sheet_read', { file: north, range: 'C2:D2' }, modelContext);
  assert.match(restored.text, /C2=900 \| D2=-100 ƒ/);
  const southBeforeUndo = await executeTool('sheet_read', { file: south, range: 'C2' }, modelContext);
  assert.match(southBeforeUndo.text, /C2=1260/);
  await executeTool('sheet_undo', { file: south }, modelContext);
  assert.ok((await fs.readFile(path.join(workspace, south))).equals(original.get(south)), 'Undo restored the south workbook byte for byte');
  await assert.rejects(executeTool('sheet_undo', { file: south }, modelContext), /Отменять нечего/);
});

test('table write status reflects readback for XLSX and CSV', async (context) => {
  const workspace = await tempDirectory(context);
  const { executeTool } = require('../electron/agent/tools');
  const { xlsxCreate } = require('../electron/agent/office-docs');
  const { resultIssue } = require('../electron/agent/command-outcome');
  const modelContext = { toolProfile: 'system', workspace, userDataPath: workspace };
  const book = xlsxCreate([{ name: 'Отчёт', rows: [['Статус'], ['Оплачен']] }]).toBuffer();
  await fs.writeFile(path.join(workspace, 'report.xlsx'), book);
  await fs.writeFile(path.join(workspace, 'report.csv'), 'Статус,Факт\nОплачен,900\n');

  const mismatch = await executeTool('sheet_write', { file: 'report.xlsx', start_cell: 'A2', values: [['Оплачен\u0001']] }, modelContext);
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.text, /Не совпало после перечитывания/);
  assert.ok(resultIssue('sheet_write', mismatch));
  await executeTool('sheet_undo', { file: 'report.xlsx' }, modelContext);
  assert.ok((await fs.readFile(path.join(workspace, 'report.xlsx'))).equals(book));

  const literal = await executeTool('sheet_write', { file: 'report.csv', start_cell: 'A2', values: [['=Оплачен']] }, modelContext);
  assert.equal(literal.ok, true);
  assert.equal(resultIssue('sheet_write', literal), '');
  assert.match(await fs.readFile(path.join(workspace, 'report.csv'), 'utf8'), /^=Оплачен,900$/m);
});

test('a denied or cancelled table confirmation leaves the file unchanged and does not authorize a retry', async (context) => {
  const workspace = await tempDirectory(context);
  const source = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const workspace = process.argv[1];
    const file = require('node:path').join(workspace, 'data.csv');
    const original = 'Статус,Факт\\nОплачен,900\\n';
    fs.writeFileSync(file, original);
    delete process.env.SCHAI_E2E;
    delete process.env.SCHAI_AUTO_ALLOW;
    let respond, prompts = 0;
    require.cache[require.resolve('electron')] = { exports: {
      BrowserWindow: { getFocusedWindow: () => null },
      dialog: { showMessageBox: async (_window, options) => {
        prompts += 1;
        assert.match(options.detail, /B2/);
        return { response: respond() };
      } },
    } };
    const {runToolStep} = require('./electron/agent/orchestrator');
    const step = {tool:'sheet_write', args:{file, start_cell:'B2', values:[[1120]]}};
    const run = (signal) => runToolStep({
      step, ctx:{toolProfile:'system', workspace, userDataPath:workspace, signal}, onEvent() {},
    });
    (async () => {
      respond = () => 1;
      assert.equal((await run(new AbortController().signal)).error, 'denied');
      assert.equal(fs.readFileSync(file, 'utf8'), original);
      const controller = new AbortController();
      respond = () => { controller.abort(); return 0; };
      await assert.rejects(run(controller.signal), /aborted/i);
      assert.equal(fs.readFileSync(file, 'utf8'), original);
      respond = () => 0;
      assert.equal((await run(new AbortController().signal)).result.changed, true);
      assert.equal(prompts, 3);
      assert.equal(fs.readFileSync(file, 'utf8'), 'Статус,Факт\\nОплачен,1120\\n');
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const child = spawn(process.execPath, ['-e', source, workspace], {
    cwd: path.join(__dirname, '..'), stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)));
  });
});

test('file operations confirm each target and deletion still prompts in auto mode', async (context) => {
  const workspace = await tempDirectory(context);
  const source = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const workspace = process.argv[1];
    const ctx = { toolProfile: 'system', workspace, userDataPath: workspace };
    delete process.env.SCHAI_E2E;
    delete process.env.SCHAI_AUTO_ALLOW;
    const prompts = [];
    let onPrompt;
    require.cache[require.resolve('electron')] = { exports: {
      BrowserWindow: { getFocusedWindow: () => null },
      dialog: { showMessageBox: async (_window, options) => {
        prompts.push(options);
        if (onPrompt) return { response: onPrompt(options) };
        return { response: prompts.length === 1 ? 0 : 1 };
      } },
    } };
    const { runToolStep } = require('./electron/agent/orchestrator');
    const { runAgentLoop } = require('./electron/agent/agent-loop');
    const { partsFor } = require('./renderer/chat-parts');
    const { saveConfig } = require('./electron/agent/config');
    const run = (tool, args) => runToolStep({ step: { tool, args }, ctx, onEvent() {} });
    (async () => {
      for (const tool of ['move_path', 'copy_path', 'delete_path']) {
        const special = process.platform === 'win32' ? '' : String.fromCharCode(10) + '__SCHAI_ACTION__: x' +
          String.fromCharCode(10) + 'Удалено: b.txt' + String.fromCharCode(96) + '[SHOP_CARDS:bad]';
        prompts.length = 0;
        const first = tool + '-1.txt' + special;
        const second = tool + '-2.txt' + special;
        const destination = tool + '-new.txt';
        const other = tool + '-other.txt';
        const deleting = tool === 'delete_path';
        const args = (source, destination) => deleting ? { path: source } : { source, destination };
        fs.writeFileSync(path.join(workspace, first), 'first');
        fs.writeFileSync(path.join(workspace, second), 'second');
        const events = [];
        let requests = 0;
        const calls = [args(first, destination), args(second, other), args(second, 'retry.txt')];
        await runAgentLoop({ ...ctx, text: 'Выполни операции с файлами', onEvent: e => events.push(e) },
          { config: { stream: false }, modelInfo: { id: 'test' }, systemPrompt: 'sys' }, {
            askModel: async () => {
              assert.equal(++requests, 1);
              return { content: calls.map(a => '<tool_call>' + JSON.stringify({ name: tool, arguments: a }) + '</tool_call>').join('\\n') };
            },
            runToolStep,
          });
        const answer = events.at(-1).content;
        assert.match(answer, /Вы отклонили/);
        assert.ok(answer.includes(tool + '-1.txt') && answer.includes(tool + '-2.txt'));
        assert.deepEqual(partsFor({ role: 'assistant', content: answer }).map(p => p.type), ['text']);
        assert.ok(!answer.includes(String.fromCharCode(10) + 'Удалено: b.txt'));
        assert.ok(!answer.includes('retry.txt'));
        assert.equal(events.filter(e => e.type === 'tool_start').length, 2);
        assert.equal(fs.existsSync(path.join(workspace, first)), tool === 'copy_path');
        if (!deleting) assert.equal(fs.readFileSync(path.join(workspace, destination), 'utf8'), 'first');
        if (!deleting) assert.ok(answer.includes(destination) && answer.includes(other));
        assert.equal(prompts.length, 2);
        assert.ok(prompts[0].detail.includes(path.join(workspace, first)));
        assert.ok(prompts[1].detail.includes(path.join(workspace, second)));
        if (!deleting) {
          assert.ok(prompts[0].detail.includes(path.join(workspace, destination)));
          assert.ok(prompts[1].detail.includes(path.join(workspace, other)));
        }
        assert.equal(fs.readFileSync(path.join(workspace, second), 'utf8'), 'second');
        assert.equal(fs.existsSync(path.join(workspace, other)), false);
      }
      const original = path.join(workspace, 'item.txt');
      const nested = path.join(workspace, 'workspace', 'item.txt');
      fs.writeFileSync(original, 'original');
      onPrompt = ({ detail }) => {
        assert.ok(detail.includes(original));
        fs.mkdirSync(path.dirname(nested));
        fs.writeFileSync(nested, 'later');
        return 0;
      };
      assert.ok((await run('delete_path', { path: 'workspace/item.txt' })).result.deleted);
      assert.equal(fs.existsSync(original), false);
      assert.equal(fs.readFileSync(nested, 'utf8'), 'later');
      onPrompt = () => 1;
      prompts.length = 0;
      saveConfig(workspace, { agentApproval: 'auto' });
      const folder = path.join(workspace, 'folder');
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'item.txt'), 'keep');
      assert.equal((await run('delete_path', { path: 'folder', recursive: true })).error, 'denied');
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0].defaultId, 1);
      assert.ok(prompts[0].detail.includes(folder));
      assert.match(prompts[0].detail, /содержимое/);
      assert.equal(fs.readFileSync(path.join(folder, 'item.txt'), 'utf8'), 'keep');
      const { isDangerousStep } = require('./electron/agent/permissions');
      assert.ok(isDangerousStep('move_path', { source: 'C:\\\\test\\\\.ssh\\\\item.txt' }));
      const sensitive = path.join(workspace, '.ssh');
      fs.mkdirSync(sensitive);
      fs.writeFileSync(path.join(sensitive, 'item.txt'), 'keep');
      ctx.workspace = sensitive;
      assert.equal((await run('copy_path', { source: 'item.txt', destination: 'copy.txt' })).error, 'denied');
      assert.equal(prompts.length, 2);
      assert.equal(fs.existsSync(path.join(sensitive, 'copy.txt')), false);
      if (process.platform !== 'win32') {
        ctx.workspace = workspace;
        const target = path.join(sensitive, 'private.xlsx');
        const { xlsxCreate } = require('./electron/agent/office-docs');
        fs.writeFileSync(target, xlsxCreate([{name:'Private'}]).toBuffer());
        fs.symlinkSync(target, path.join(workspace, 'link.xlsx'));
        for (const agentApproval of ['manual', 'auto']) {
          saveConfig(workspace, { agentApproval });
          for (const tool of ['sheet_tabs', 'sheet_overview', 'sheet_read', 'sheet_find', 'sheet_query']) {
            const before = prompts.length;
            const result = await run(tool, { action:'list', file:'link.xlsx' });
            assert.equal(result.error, 'denied');
            assert.equal(prompts.length, before + 1);
            assert.ok(prompts.at(-1).detail.includes(target));
          }
          ctx.ideContext = {viewer:{path:path.join(workspace, 'link.xlsx')}};
          assert.equal((await run('sheet_overview', {})).error, 'denied');
          ctx.ideContext = undefined;
        }
        const { docxCreate } = require('./electron/agent/office-docs');
        const doc = path.join(sensitive, 'private.docx');
        const alias = path.join(workspace, 'report.docx');
        const content = docxCreate('# Private').toBuffer();
        fs.writeFileSync(doc, content);
        fs.symlinkSync(doc, alias);
        const publicBook = path.join(workspace, 'public.xlsx');
        fs.copyFileSync(target, publicBook);
        const protectedAlias = path.join(sensitive, 'public.xlsx');
        fs.symlinkSync(publicBook, protectedAlias);
        for (const agentApproval of ['manual', 'auto']) {
          saveConfig(workspace, { agentApproval });
          for (const tool of ['doc_export', 'doc_edit', 'doc_undo']) {
            const before = prompts.length;
            const result = await run(tool, { file: alias, format: 'md', ops: [{ op: 'append', text: 'Test' }] });
            assert.equal(result.error, 'denied');
            assert.equal(prompts.length, before + 1);
            assert.ok(prompts.at(-1).detail.includes(doc));
            assert.deepEqual(fs.readFileSync(doc), content);
          }
          assert.equal(fs.existsSync(path.join(sensitive, 'private.md')), false);
          const before = prompts.length;
          assert.equal((await run('sheet_tabs', { file: protectedAlias, action: 'list' })).error, 'denied');
          assert.equal(prompts.length, before + 1);
        }
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  await promisify(execFile)(process.execPath, ['-e', source, workspace], { cwd: path.join(__dirname, '..') });
});

test('external profiles migrate legacy storage and keep keys independent', async (context) => {
  const dir = await tempDirectory(context);
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model } = JSON.parse(Buffer.concat(chunks));
    requests.push({ endpoint: req.url, model, auth: req.headers.authorization });
    const expected = model === 'model-a' ? 'credential-a' : 'credential-b';
    if (req.headers.authorization !== 'Bearer ' + expected) {
      res.writeHead(401).end('Invalid credential');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
  });
  context.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
  const blob = secretStore.encryptString(dir, JSON.stringify({ url: endpoint, model: 'model-a', apiKey: 'credential-a' }));
  await fs.writeFile(path.join(dir, 'external-provider.bin'), blob);

  assert.equal(getExternalProviderSettings(dir).active.id, 'legacy');
  const second = await testAndSaveExternalProvider(dir, {
    id: 'new', name: 'Second connection', url: endpoint, model: 'model-b', apiKey: 'credential-b',
  });
  assert.equal(second.apiKey, undefined);
  assert.equal(getExternalProviderSettings(dir).providers.length, 2);

  changeExternalProvider(dir, { id: 'legacy', action: 'select' });
  const messages = [{ role: 'user', content: 'Test' }];
  assert.equal((await chatExternal(loadExternalProvider(dir), { messages })).content, 'OK');
  changeExternalProvider(dir, { id: second.id, action: 'select' });
  await chatExternal(loadExternalProvider(dir), { messages });
  await assert.rejects(testAndSaveExternalProvider(dir, {
    id: second.id, url: endpoint, model: 'model-b', apiKey: 'bad-credential',
  }), /HTTP 401/);
  assert.equal(loadExternalProvider(dir).apiKey, 'credential-b');
  assert.deepEqual(requests.map((request) => request.auth), [
    'Bearer credential-b', 'Bearer credential-a', 'Bearer credential-b', 'Bearer bad-credential',
  ]);
  assert.ok(requests.every((request) => request.endpoint === '/v1/chat/completions'));
  assert.equal((await fs.readFile(path.join(dir, 'external-provider.bin'))).includes('credential-b'), false);
  changeExternalProvider(dir, { id: second.id, action: 'remove' });
  assert.equal(loadExternalProvider(dir).id, 'legacy');
});

test('explicit skills resolve project precedence and skip blocked or linked files', async (context) => {
  const root = await tempDirectory(context);
  const workspace = path.join(root, 'workspace');
  for (const folder of ['.dsh/skills/review', '.agents/skills']) {
    await fs.mkdir(path.join(workspace, folder), { recursive: true });
  }
  const content = (name, body, metadata = '') => `---\r\nname: ${name}\r\ndescription: >-\r\n  Review a patch\r\n${metadata}---\r\n${body}\r\n`;
  await fs.writeFile(path.join(workspace, '.dsh/skills/review/SKILL.md'), content('review', 'First'));
  await fs.writeFile(path.join(workspace, '.agents/skills/review.md'), content('review', 'Second'));
  await fs.writeFile(path.join(workspace, '.agents/skills/hidden.md'), content('hidden', 'Hidden', 'user-invocable: false\r\n'));
  await fs.writeFile(path.join(root, 'outside.md'), content('linked', 'External'));
  await fs.symlink(path.join(root, 'outside.md'), path.join(workspace, '.agents/skills/linked.md'));

  const ctx = { toolProfile: 'system', workspace };
  assert.equal(await resolveProjectSkill({ ...ctx, text: 'Explain /skills' }), null);
  const { response } = await resolveProjectSkill({ ...ctx, text: '/skills' });
  assert.match(response, /review — Review a patch/);
  assert.doesNotMatch(response, /hidden|linked/);
  assert.deepEqual(await resolveProjectSkill({ ...ctx, text: '/skill review Parse the diff' }), {
    name: 'review', task: 'Parse the diff', body: 'First',
  });
  for (const text of ['/skill linked Read', '/skill hidden Show', '/skill ../outside Read']) {
    await assert.rejects(resolveProjectSkill({ ...ctx, text }));
  }
  await assert.rejects(resolveProjectSkill({ ...ctx, project: { type: 'ssh' }, text: '/skills' }), /локальной папкой/);
});

test('tool API round-trip replays reasoning and defers actions until observations return', async (context) => {
  const dir = await tempDirectory(context);
  const workspace = path.join(dir, 'project');
  await fs.mkdir(workspace);
  const target = path.join(workspace, 'calc.js');
  await fs.writeFile(target, 'module.exports = 1;\n');

  const requests = [];
  const patch = '*** Begin Patch\n*** Update File: calc.js\n@@\n-module.exports = 1;\n+module.exports = 2;\n*** End Patch\n';
  const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const read = call('read-1', 'read_file', { path: 'calc.js' });
  const edit = call('edit-1', 'apply_patch', { patch });
  const invalid = { ...call('invalid-1', 'read_file', {}), function: { name: 'read_file', arguments: '[' } };
  const mockResponses = [
    { tool_calls: [call('connect-1', 'connection_check', {})], reasoning_content: 'probe' },
    { content: 'OK' },
    { tool_calls: [read, edit], reasoning_content: 'step reasoning' },
    { tool_calls: [call('edit-2', 'apply_patch', { patch })], reasoning_content: 'second reasoning' },
    { content: 'Изменено.' },
    { tool_calls: [invalid, edit], reasoning_content: 'plan-only reasoning' },
    { content: 'План проверки.' },
  ];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const delta = mockResponses[requests.length];
    requests.push(body);
    assert.ok(delta, 'unexpected request');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (part, finish_reason) => 'data: ' + JSON.stringify({ choices: [{ delta: part, finish_reason }] }) + '\n\n';
    if (delta.tool_calls) {
      const pieces = delta.tool_calls.map((tool, index) => ({
        ...tool, index, function: { ...tool.function, arguments: tool.function.arguments.slice(0, 6) },
      }));
      res.write(event({ reasoning_content: delta.reasoning_content, tool_calls: pieces }));
      res.write(event({ tool_calls: delta.tool_calls.map((tool, index) => ({
        index, function: { arguments: tool.function.arguments.slice(6) },
      })) }));
    } else {
      res.write(event(delta));
    }
    res.end(event({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]');
  });
  context.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await testAndSaveExternalProvider(dir, {
    id: 'new', model: 'deepseek-compatible-mock', toolProtocol: 'native',
    url: `http://127.0.0.1:${server.address().port}/v1`,
  });
  assert.equal(requests[1].messages.find((m) => m.role === 'assistant').reasoning_content, 'probe');
  assert.equal(requests[1].messages.at(-1).tool_call_id, 'connect-1');
  await fs.writeFile(path.join(dir, 'schai-config.json'), JSON.stringify({
    model: 'external-api', workspace, agentApproval: 'auto',
  }));
  const { handleUserMessage } = require('../electron/agent/orchestrator');
  const events = [];
  const ask = (text) => handleUserMessage({
    text, workspace, userDataPath: dir, toolProfile: 'system', onEvent: (event) => events.push(event),
    history: [{ role: 'assistant', content: 'Previous answer' }],
    signal: AbortSignal.timeout(10_000),
  });
  await ask('Измени calc.js, чтобы он экспортировал число 2.');
  assert.match(await fs.readFile(target, 'utf8'), /exports = 2/);
  const reply = requests[3].messages.find((m) => m.role === 'assistant' && m.tool_calls);
  assert.equal(reply.reasoning_content, 'step reasoning');
  assert.deepEqual(reply.tool_calls, [read, edit]);
  const toolResults = requests[3].messages.filter((m) => m.role === 'tool');
  assert.deepEqual(toolResults.map((m) => m.tool_call_id), ['read-1', 'edit-1']);
  assert.match(toolResults[1].content, /отложен/);
  assert.equal(events.filter((e) => e.type === 'tool_start' && e.tool === 'apply_patch').length, 1);
  assert.equal(events.some((e) => JSON.stringify(e).includes('step reasoning')), false);
  assert.equal(requests[2].messages.some((m) => m.role === 'assistant'), false);

  await ask('/plan Опиши план для проверки calc.js');
  assert.ok(!requests[5].tools.some((tool) => ['apply_patch', 'run_terminal'].includes(tool.function.name)));
  const refused = requests[6].messages.filter((m) => m.role === 'tool');
  assert.match(refused[0].content, /JSON-объект/);
  assert.match(refused[1].content, /Недоступный/);
  assert.equal(events.filter((e) => e.type === 'tool_start' && e.tool === 'apply_patch').length, 1);
  assert.equal(requests.length, 7);
});

test('native transport rejects truncated calls rather than acting on partial arguments', async () => {
  const { streamChatCompletion } = require('../electron/agent/streaming');
  const delta = { tool_calls: [{ index: 0, id: 'partial', type: 'function', function: { name: 'read_file', arguments: '{}' } }] };
  await assert.rejects(streamChatCompletion({
    endpoint: 'http://127.0.0.1',
    headers: {},
    body: { messages: [] },
    request: async () => new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    }),
  }), /до подтверждения/);
});

test('planning prevents writes and follows only paths within the actual project', async (context) => {
  const { scopePlanningCall } = require('../electron/agent/plan-mode');
  const dir = await tempDirectory(context);
  const workspace = path.join(dir, 'workspace');
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(dir, 'outside.js'), 'example');
  await fs.symlink(path.join(dir, 'outside.js'), path.join(workspace, 'linked.js'));
  await fs.writeFile(path.join(workspace, 'inside.js'), 'example');
  assert.equal((await scopePlanningCall({ tool: 'read_file', args: { path: 'inside.js' } }, workspace)).args.path, path.join(workspace, 'inside.js'));
  await assert.rejects(scopePlanningCall({ tool: 'read_file', args: { path: 'linked.js' } }, workspace), /только файлы проекта/);
  await assert.rejects(scopePlanningCall({ tool: 'write_file', args: { path: 'inside.js' } }, workspace), /только чтение/);
});

test('Git worktree starts at the selected commit and preserves the dirty original', async (context) => {
  const { runGit } = require('../electron/agent/git-service');
  const { createProjectWorktree } = require('../electron/agent/git-worktree');
  const dir = await tempDirectory(context);
  const sourcePath = path.join(dir, 'source');
  const userDataPath = path.join(dir, 'profile');
  await fs.mkdir(sourcePath);
  await fs.mkdir(userDataPath);
  assert.equal((await runGit(sourcePath, ['init'])).ok, true);
  await fs.writeFile(path.join(sourcePath, 'sample.txt'), 'committed');
  assert.equal((await runGit(sourcePath, ['add', 'sample.txt'])).ok, true);
  assert.equal((await runGit(sourcePath, ['-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgsign=false','commit','-m','Fixture'])).ok, true);
  await fs.writeFile(path.join(sourcePath, 'sample.txt'), 'uncommitted');
  const copy = await createProjectWorktree({ sourcePath, userDataPath, name: 'test-copy' });
  assert.match(copy.branch, /^schai\/test-copy-/);
  assert.equal(await fs.readFile(path.join(copy.path,'sample.txt'), 'utf8'), 'committed');
  assert.equal(await fs.readFile(path.join(sourcePath,'sample.txt'), 'utf8'), 'uncommitted');
  await assert.rejects(createProjectWorktree({ sourcePath, userDataPath, name: '../invalid' }));
});

function mockFunction(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

for (const apiFormat of ['responses', 'anthropic-messages']) {
  test(`${apiFormat} profile preserves tool IDs and provider-native turns`, async (context) => {
    const dir = await tempDirectory(context);
    const anthropic = apiFormat === 'anthropic-messages';
    const seen = [];
    const marker = 'opaque-test-value';
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      seen.push({ path: req.url, headers: req.headers, body });
      const probeTools = body.tools;
      let response;
      if (anthropic) {
        const content = seen.length === 1 ? [
          { type: 'thinking', thinking: 'internal test', signature: marker },
          { type: 'tool_use', id: 'probe-call', name: probeTools[0].name, input: {} },
        ] : [{ type: 'text', text: 'OK' }];
        response = { content, stop_reason: seen.length === 1 ? 'tool_use' : 'end_turn' };
      } else {
        const output = seen.length === 1 ? [
          { type: 'reasoning', id: 'rs_test', encrypted_content: marker, summary: [] },
          { type: 'function_call', id: 'fc_test', call_id: 'probe-call', name: probeTools[0].name, arguments: '{}' },
        ] : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }];
        response = { status: 'completed', output };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    });
    context.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const provider = await testAndSaveExternalProvider(dir, {
      id: 'new', url: `http://127.0.0.1:${server.address().port}/v1`,
      apiKey: 'test-credential', model: 'model-1', toolProtocol: 'native', apiFormat,
    });
    assert.equal(provider.apiFormat, apiFormat);
    assert.equal(provider.apiKey, undefined);
    assert.equal(seen.length, 2);
    assert.equal(seen[0].path, anthropic ? '/v1/messages' : '/v1/responses');
    if (anthropic) {
      assert.equal(seen[0].headers['x-api-key'], 'test-credential');
      assert.equal(seen[0].headers['anthropic-version'], '2023-06-01');
      assert.ok(!seen[0].headers.authorization);
      const prior = seen[1].body.messages[1];
      assert.equal(prior.content[0].signature, marker);
      assert.equal(seen[1].body.messages[2].content[0].tool_use_id, 'probe-call');
    } else {
      assert.equal(seen[0].headers.authorization, 'Bearer test-credential');
      assert.equal(seen[0].body.store, false);
      const prior = seen[1].body.input.find((part) => part.type === 'reasoning');
      assert.equal(prior.encrypted_content, marker);
      assert.equal(seen[1].body.input.at(-1).call_id, 'probe-call');
      assert.equal(seen[1].body.input.at(-1).type, 'function_call_output');
    }
  });
}

test('delegated reviewer uses a separate context and returns evidence to the parent chat', async (context) => {
  const root = await tempDirectory(context);
  const workspace = path.join(root, 'src');
  await fs.mkdir(workspace);
  const target = path.join(workspace, 'example.js');
  await fs.writeFile(target, 'const revision = 3;\n');
  const responses = [
    { tool_calls: [mockFunction('probe', 'connection_check', {})] },
    { content: 'OK' },
    { tool_calls: [mockFunction('parent-review', 'delegate_review', { description: 'Проверить код', prompt: 'Прочитай example.js и проверь номер ревизии.' })] },
    { tool_calls: [
      mockFunction('child-write', 'write_file', { path: 'example.js', content: 'should not write' }),
      mockFunction('child-nested', 'delegate_review', { description: 'Рекурсия', prompt: 'Повторить проверку' }),
      mockFunction('child-read', 'read_file', { path: 'example.js' }),
    ] },
    { content: 'В example.js указана ревизия 3.' },
    { content: 'Независимая проверка подтвердила ревизию 3.' },
  ];
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const reply = responses[requests.length];
    assert.ok(reply, 'unexpected reviewer request');
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...reply }, finish_reason: reply.tool_calls ? 'tool_calls' : 'stop' }] }));
  });
  context.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await testAndSaveExternalProvider(root, {
    id: 'new', model: 'mock', url: `http://127.0.0.1:${server.address().port}/v1`, toolProtocol: 'native',
  });
  await fs.writeFile(path.join(root, 'schai-config.json'), JSON.stringify({
    model: 'external-api', workspace, agentApproval: 'auto',
  }));
  const { handleUserMessage } = require('../electron/agent/orchestrator');
  const events = [];
  await handleUserMessage({
    text: 'Попроси независимо проверить номер ревизии.', history: [{ role: 'user', content: 'parent private context marker' }],
    toolProfile: 'system', workspace, userDataPath: root,
    onEvent: (event) => events.push(event), signal: AbortSignal.timeout(8000),
  });
  assert.equal(requests.length, 6);
  assert.ok(requests[2].tools.some((tool) => tool.function.name === 'delegate_review'));
  const names = requests[3].tools.map((tool) => tool.function.name);
  assert.ok(names.includes('read_file'));
  assert.ok(!names.some((name) => ['delegate_review', 'write_file', 'run_terminal'].includes(name)));
  assert.doesNotMatch(JSON.stringify(requests[3].messages), /parent private context marker/);
  const childResults = requests[4].messages.filter((message) => message.role === 'tool');
  assert.match(childResults[0].content, /Недоступный/);
  assert.match(childResults[1].content, /Недоступный/);
  assert.match(childResults[2].content, /revision = 3/);
  assert.match(requests[5].messages.find((message) => message.tool_call_id === 'parent-review').content, /ревизия 3/);
  assert.equal(await fs.readFile(target, 'utf8'), 'const revision = 3;\n');
  assert.ok(events.some((event) => event.type === 'tool_start' && event.tool === 'delegate_review'));
  assert.ok(events.some((event) => event.type === 'assistant' && /подтвердила/.test(event.content)));
});

test('team graph validates tasks and status omits private prompts and findings', async (context) => {
  const { normalizeTasks, runTeamReview, readTeamBoard } = require('../electron/agent/team-review');
  const userDataPath = await tempDirectory(context);
  const task = (id, dependsOn) => ({ id, title: id, prompt: 'private prompt ' + id, dependsOn });
  assert.throws(() => normalizeTasks([task('a', ['b']), task('b', ['a'])]), /циклическая/);
  assert.throws(() => normalizeTasks([task('a', ['b', 'b']), task('b')]), /разных зависимостей/);
  assert.throws(() => normalizeTasks([task('a', ['c']), task('b')]), /отсутствующую/);
  const tasks = normalizeTasks([task('b', ['a']), task('a'), task('c'), task('d', ['c'])]);
  let running = 0;
  let maxRunning = 0;
  const conversationId = '../conversation-a';
  const result = await runTeamReview({
    userDataPath, conversationId, workspace: userDataPath, engineId: 'fixture',
    async runReview({ description, prompt }) {
      maxRunning = Math.max(maxRunning, ++running);
      try {
        await new Promise((resolve) => setTimeout(resolve, 12));
        if (description === 'c') throw new Error('fixture reviewer failed');
        if (description === 'b') assert.match(prompt, /finding a/);
        return { findings: 'finding ' + description };
      } finally {
        running -= 1;
      }
    },
  }, tasks);
  assert.equal(maxRunning, 2);
  assert.deepEqual(result.tasks.map((item) => item.state), ['completed', 'completed', 'failed', 'blocked']);
  const persisted = await readTeamBoard({ userDataPath, conversationId });
  assert.deepEqual(persisted.tasks.map((item) => item.state), result.tasks.map((item) => item.state));
  assert.doesNotMatch(JSON.stringify(persisted), /private prompt|finding a/);
  assert.equal(await readTeamBoard({ userDataPath, conversationId: 'conversation-b' }), null);
});

test('team cancellation leaves completed branches intact and cancels pending work', async (context) => {
  const { normalizeTasks, runTeamReview, readTeamBoard } = require('../electron/agent/team-review');
  const userDataPath = await tempDirectory(context);
  const ac = new AbortController();
  const conversationId = 'cancelled';
  const tasks = normalizeTasks([
    { id: 'a', title: 'Done', prompt: 'Read a' },
    { id: 'b', title: 'Running', prompt: 'Read b' },
    { id: 'c', title: 'Pending', prompt: 'Read c', dependsOn: ['b'] },
  ]);
  const result = await runTeamReview({
    userDataPath, conversationId, workspace: userDataPath, engineId: 'fixture', signal: ac.signal,
    onProgress(progress) {
      if (progress === 'Done — готово') ac.abort();
    },
    async runReview({ description }) {
      if (description === 'Done') return { findings: 'done' };
      if (description === 'Running') {
        await new Promise((resolve) => ac.signal.addEventListener('abort', resolve, { once: true }));
        ac.signal.throwIfAborted();
      }
      throw new Error('Unexpected pending task');
    },
  }, tasks);
  assert.deepEqual(result.tasks.map((item) => item.state), ['completed', 'cancelled', 'cancelled']);
  assert.equal((await readTeamBoard({ userDataPath, conversationId })).tasks[1].state, 'cancelled');
});

test('Cordis scope only advertises enabled tools and unregisters them on disposal', async () => {
  const { openAgentPlugins } = require('../electron/agent/agent-plugins');
  const ctx = { conversationId: 'chat', planOnly: false };
  const dependencies = { runReview() {}, confirmMcp() {} };
  const settings = { agentPlugins: { 'mcp-discovery': true } };
  const first = await openAgentPlugins(ctx, settings, dependencies);
  const second = await openAgentPlugins({ ...ctx, planOnly: true }, settings, dependencies);
  assert.deepEqual([...first.tools.keys()], ['team_review', 'mcp_find_tools', 'mcp_use_tool']);
  assert.deepEqual([...second.tools.keys()], ['team_review']);
  await first.close();
  assert.equal(first.tools.size, 0);
  assert.equal(second.tools.size, 1);
  await second.close();
  const defaults = await openAgentPlugins(ctx, {}, dependencies);
  assert.deepEqual([...defaults.tools.keys()], ['team_review']);
  await defaults.close();
});

test('MCP discovery only reaches configured enabled servers and asks again before each call', async () => {
  const { createMcpDiscovery } = require('../electron/agent/mcp-discovery');
  const server = { id: 'allowed', name: 'Allowed', url: 'https://example.invalid/mcp', enabled: true };
  const disabled = { id: 'disabled', enabled: false };
  const requests = [];
  let allow = false;
  let config = [server, disabled];
  const plugin = createMcpDiscovery({}, async ({ title, detail }) => {
    requests.push({ title, detail });
    return allow;
  }, {
    loadEnabled: () => ({ servers: config }),
    list: async (s) => {
      assert.equal(s, server);
      requests.push('list');
      return [{ name: 'project_status', description: 'Check the project', inputSchema: { type: 'object' } }];
    },
    call: async (s, name, args) => {
      assert.equal(s, server);
      requests.push({ name, args });
      return { content: [{ type: 'text', text: 'status result' }] };
    },
  });
  const [search, invoke] = plugin.tools.map((item) => item.execute);
  await assert.rejects(search({ query: 'status' }), /отклонил/);
  assert.equal(requests.includes('list'), false);
  allow = true;
  const found = await search({ query: 'status' });
  const offer = found.result.tools[0];
  assert.equal(offer.name, 'project_status');
  assert.equal(offer.inputSchema.type, 'object');
  await assert.rejects(invoke({ key: 'invented', arguments: {} }), /Сначала найдите/);
  allow = false;
  const call = { key: offer.key, arguments: { project: 'A' } };
  await assert.rejects(invoke(call), /отклонил/);
  allow = true;
  assert.match(JSON.stringify(await invoke(call)), /status result/);
  assert.match(requests.at(-2).detail, /"project": "A"/);
  config = [{ ...server, url: 'https://changed.invalid/mcp' }];
  await assert.rejects(invoke(call), /изменился/);
  plugin.close();
  await assert.rejects(invoke(call), /Сначала найдите/);
});

test('team resumes from durable results after the process is killed mid-task', { timeout: 8000 }, async (context) => {
  const { deleteTeamBoard, readTeamBoard, runTeamReview } = require('../electron/agent/team-review');
  const userDataPath = await tempDirectory(context);
  const workspace = path.join(userDataPath, 'workspace');
  await fs.mkdir(workspace);
  const options = { userDataPath, workspace, conversationId: 'restart-fixture', engineId: 'original-profile' };
  const entry = require.resolve('../electron/agent/team-review');
  const source = `
    const { runTeamReview, normalizeTasks } = require(process.argv[1]);
    const options = JSON.parse(process.argv[2]);
    const timer = setInterval(() => {}, 250);
    runTeamReview({
      ...options,
      runReview({ description }) {
        if (description === 'First') return Promise.resolve({ findings: 'SAVED_FINDING' });
        process.stdout.write('committed\\n');
        return new Promise(() => {});
      },
    }, normalizeTasks([
      { id: 'a', title: 'First', prompt: 'PRIVATE_TASK' },
      { id: 'b', title: 'Second', prompt: 'Second task', dependsOn: ['a'] },
    ])).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearInterval(timer));
  `;
  const child = spawn(process.execPath, ['-e', source, entry, JSON.stringify(options)], { stdio: ['ignore', 'pipe', 'pipe'] });
  context.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('committed')) child.kill('SIGKILL');
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (_code, signal) => signal === 'SIGKILL' ? resolve() : reject(new Error(stderr)));
  });
  const dir = path.join(userDataPath, 'agent-team');
  const [filename] = (await fs.readdir(dir)).filter((name) => name.endsWith('.bin'));
  const encrypted = await fs.readFile(path.join(dir, filename));
  assert.doesNotMatch(encrypted.toString(), /PRIVATE_TASK|SAVED_FINDING/);
  const status = await readTeamBoard(options);
  assert.equal(status.resumable, true);
  assert.deepEqual(status.tasks.map((task) => task.state), ['completed', 'interrupted']);
  assert.doesNotMatch(JSON.stringify(status), /SAVED_FINDING/);
  await assert.rejects(runTeamReview({ ...options, workspace: userDataPath }), /исходную рабочую папку/);
  await assert.rejects(runTeamReview({ ...options, engineId: 'other-api' }), /выберите модель и профиль API/);
  assert.equal(await readTeamBoard({ ...options, conversationId: 'other-chat' }), null);
  const calls = [];
  const report = await runTeamReview({
    ...options,
    async runReview({ description, prompt }) {
      calls.push(description);
      assert.match(prompt, /SAVED_FINDING/);
      return { findings: 'RESUMED_FINDING' };
    },
  });
  assert.deepEqual(calls, ['Second']);
  assert.equal(report.resumable, false);
  assert.deepEqual(report.tasks.map((task) => task.findings), ['SAVED_FINDING', 'RESUMED_FINDING']);
  await deleteTeamBoard(options);
  assert.equal(await readTeamBoard(options), null);
});

test('sidebar recovery respects page control and advertises only browser tools', async () => {
  const { isSidebarToolAllowed } = require('../electron/agent/tool-profiles');
  assert.equal(isSidebarToolAllowed('browser_snapshot', false), true);
  assert.equal(isSidebarToolAllowed('browser_click', false), false);
  assert.equal(isSidebarToolAllowed('browser_click', true), true);
  assert.equal(isSidebarToolAllowed('exec_command', true), false);

  const { runToolStep } = require('../electron/agent/orchestrator');
  for (const [tool, enabled] of [['browser_click', false], ['exec_command', true]]) {
    const blocked = await runToolStep({
      step: { tool },
      ctx: { toolProfile: 'web', sidebarFallback: true, canControlPage: () => enabled },
      onEvent() {},
    });
    assert.match(blocked.error, /Недоступный/);
  }
});

test('sidebar recognizes questions about the selected term and the current page', () => {
  const { questionUsesPage, wantsExternalSearch, formatPageContextBlock } = require('../electron/browser/page-read-intent');
  assert.equal(questionUsesPage('Что такое Usage Tiers?', 'Usage Tiers'), true);
  assert.equal(questionUsesPage('Что это?', 'Usage Tiers'), true);
  assert.equal(questionUsesPage('Объясни раздел на открытой вкладке', ''), true);
  assert.equal(questionUsesPage('Напиши письмо клиенту', 'Usage Tiers'), false);
  assert.equal(wantsExternalSearch('Проверь данные в интернете'), true);
  assert.match(formatPageContextBlock({ selection: 'Usage Tiers', textPreview: 'Build $5' }), /Usage Tiers.*Build \$5/);
});

test('sidebar grounds a short follow-up in the visible heading without requiring word for word selection', () => {
  const { matchingPageHeading } = require('../electron/browser/page-read-intent');
  const headings = ['Что именно изменилось 1 декабря', 'Какие телефоны подходят'];
  assert.equal(matchingPageHeading('Что изменилось 1 декабря?', headings), headings[0]);
  assert.equal(matchingPageHeading('Что изменилось 2 декабря?', headings), '');
  assert.equal(matchingPageHeading('Почему так?', headings), '');
  assert.equal(matchingPageHeading('Напиши письмо клиенту', headings), '');
});

test('normal references to an open article, document, or text request desktop page context', () => {
  const { questionUsesPage } = require('../electron/browser/page-read-intent');
  const phrases = [
    'В открытой статье найди код канала и температуру в примере.',
    'По этой статье перечисли, какие телефоны поддерживаются.',
    'Какой итог в текущем документе?',
    'Что советуют на этом сайте?',
    'Найди температуру в тексте.',
    'Проверь по тексту, какие есть ограничения.',
    'Возьми из открытой публикации два примера.',
    'Find the code in the article I have open.',
    'What examples are in this document?',
    'У меня открыт сайт.. посмотри услуги на нем, какие мне выбрать для качественного сео продвижения?',
    'У меня открыта вкладка, какие услуги там доступны?',
    'Страница сейчас открыта, какой у неё адрес?',
  ];
  for (const phrase of phrases) assert.equal(questionUsesPage(phrase, ''), true, phrase);

  const unrelated = [
    'Найди в интернете свежую статью про Android.',
    'Напиши статью о том, как открыть сайт.',
    'Что означает статья 159 УК РФ?',
    'Проверь правописание этого слова.',
    'У меня открыт счёт в банке. Объясни, как настроить уведомления.',
    'Find a new article about Android.',
  ];
  for (const phrase of unrelated) assert.equal(questionUsesPage(phrase, ''), false, phrase);
});

test('sidebar attaches current page context once per send for URL and Request inputs', async () => {
  const { runInNewContext } = require('node:vm');
  const { installPanelChatContext } = require('../electron/browser/panel-chat-context');
  const { questionUsesPage, formatPageContextBlock, suppressWebSearch } = require('../electron/browser/page-read-intent');
  const sent = [];
  const question = 'У меня открыт сайт. Посмотри услуги на нём.';
  const location = new URL('https://schai.ru/persona-gpt');
  let tab = 'first';
  let reads = 0;
  const window = {
    fetch: async (input, init) => sent.push(JSON.parse(init?.body || await input.text())),
    addEventListener(type, handler) { this[type] = handler; },
    schaiBrowser: {
      questionUsesPage,
      suppressWebSearch,
      contextForQuestion(text) {
        reads += 1;
        if (!questionUsesPage(text, '')) return null;
        return { block: formatPageContextBlock({ url: `https://example.org/${tab}`, textPreview: tab }) };
      },
    },
  };
  runInNewContext(`(${installPanelChatContext.toString()})()`, {
    window, location, URL, Request, setTimeout, clearTimeout,
    document: { addEventListener() {} },
  });

  const path = '/api/persona-gpt/chat-stream';
  const init = { method: 'POST', body: JSON.stringify({ text: question, webSearch: true }) };
  // The active tab can change between composing the question and sending it.
  window['schai:desktop-ask']?.({ detail: { text: question } });
  assert.equal(reads, 0);
  tab = 'at-send';
  await window.fetch(path, init);
  assert.equal(reads, 1);
  assert.match(sent[0].text, /example\.org\/at-send/);
  assert.doesNotMatch(sent[0].text, /example\.org\/first/);
  assert.equal(sent[0].webSearch, false);

  tab = 'second';
  await window.fetch(new Request(new URL(path, location), init));
  assert.equal(reads, 2);
  assert.match(sent[1].text, /example\.org\/second/);
  assert.doesNotMatch(sent[1].text, /example\.org\/first/);

  const unrelated = 'Напиши письмо клиенту';
  await window.fetch(path, { method: 'POST', body: JSON.stringify({ text: unrelated, webSearch: true }) });
  assert.deepEqual(sent[2], { text: unrelated, webSearch: true });

  const request = { messages: [{ role: 'user', content: [
    { type: 'text', text: question },
    { type: 'text', text: 'Не ищи в интернете.' },
  ] }], webSearch: true };
  await window.fetch(path, { method: 'POST', body: JSON.stringify(request) });
  assert.equal(sent[3].webSearch, false);
  assert.equal(sent[3].messages[0].content.length, 2);
  assert.match(sent[3].messages[0].content[1].text, /example\.org\/second/);
  window.schaiBrowser.contextForQuestion = () => null;
  await window.fetch(path, init);
  assert.equal(sent[4].webSearch, false);
  assert.match(sent[4].text, /недоступен/);
  assert.doesNotMatch(sent[4].text, /example\.org/);
});

test('Yandex AI Studio sends the selected project and binds credentials to it', async (context) => {
  const dir = await tempDirectory(context);
  const sent = [];
  context.mock.method(globalThis, 'fetch', async (url, opts) => {
    sent.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  });
  const form = { url: 'https://ai.api.cloud.yandex.net/v1', apiKey: 'test-secret', model: 'yandexgpt/latest' };
  await assert.rejects(testAndSaveExternalProvider(dir, form), /ID каталога/);
  const saved = await testAndSaveExternalProvider(dir, { ...form, folderId: 'demo123' });
  assert.equal(saved.folderId, 'demo123');
  assert.equal(saved.apiKey, undefined);
  assert.equal(sent[0].url, form.url + '/chat/completions');
  assert.equal(sent[0].headers['OpenAI-Project'], 'demo123');
  assert.equal(sent[0].headers.Authorization, 'Api-Key test-secret');
  assert.equal(sent[0].body.model, 'gpt://demo123/yandexgpt/latest');
  await assert.rejects(testAndSaveExternalProvider(dir, { ...saved, url: 'https://example.org/v1' }), /API-ключ/);
  assert.equal(sent.length, 1);
});

test('GigaChat keeps OAuth credentials separate, caches only a valid token and handles seconds or ms', async (context) => {
  const dir = await tempDirectory(context);
  const giga = require('../electron/agent/gigachat');
  const requests = [];
  let rejected = false;
  context.mock.method(giga, 'request', async (url, opts) => {
    requests.push({ url, ...opts });
    if (url === giga.CHAT) return rejected ? new Response('', { status: 401 }) :
      Response.json({ choices: [{ message: { content: 'OK' } }] });
    return Response.json({ access_token: 'temporary', expires_at: (Date.now() + 1800000) / (requests.length === 1 ? 1000 : 1) });
  });
  const form = { url: 'https://api.giga.chat/v1', scope: 'GIGACHAT_API_B2B', model: 'GigaChat-2', apiKey: 'Basic test-secret' };
  await assert.rejects(testAndSaveExternalProvider(dir, { ...form, scope: 'wrong' }), /тип доступа/);
  const saved = await testAndSaveExternalProvider(dir, form);
  assert.equal(saved.scope, form.scope);
  assert.equal(saved.apiKey, undefined);
  assert.equal(requests[0].url, 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth');
  assert.equal(requests[0].headers.Authorization, 'Basic test-secret');
  assert.match(requests[0].headers.RqUID, /^[a-f0-9-]{36}$/);
  assert.equal(requests[0].body, 'scope=' + form.scope);
  assert.equal(requests[1].url, giga.CHAT);
  assert.equal(requests[1].headers.Authorization, 'Bearer temporary');
  const profile = loadExternalProvider(dir);
  const chat = () => chatExternal(profile, { messages: [{ role: 'user', content: 'test' }] });
  await chat();
  await chat();
  assert.equal(requests.length, 5);
  rejected = true;
  await assert.rejects(chat(), /401/);
  rejected = false;
  await chat();
  assert.equal(requests.length, 8);
  assert.equal(requests[6].url, requests[0].url);
  assert.notEqual(requests[6].headers.RqUID, requests[0].headers.RqUID);
  assert(!JSON.stringify(profile).includes('temporary'));
});

test('OpenRouter native tool followup preserves signed reasoning blocks', async context => {
  const dir = await tempDirectory(context);
  const sent = [];
  const details = [{ type: 'reasoning.encrypted', data: 'test-only' }];
  context.mock.method(globalThis, 'fetch', async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    const message = sent.length === 1 ? {
      reasoning_details: details,
      tool_calls: [{ type: 'function', id: 'probe', function: { name: 'connection_check', arguments: '{}' } }],
    } : { content: 'OK' };
    return Response.json({ choices: [{ message }] });
  });
  await testAndSaveExternalProvider(dir, { url: 'https://openrouter.ai/api/v1', model: 'openrouter/auto', apiKey: 'test-secret', toolProtocol: 'native' });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].stream, false);
  assert.deepEqual(sent[1].messages[1].reasoning_details, details);
});

test('agent pins a task tab, skips private pages and never falls back after closure', async () => {
  const { createAgentTabs } = require('../electron/browser/agent-tabs');
  const pages = ['a', 'b', 'private', 'mask', 'blocked'].map(id => ({
    id, isMask: id === 'mask', isIncognito: id === 'private', getURL: () => 'https://example.org/' + id,
  }));
  const tabs = createAgentTabs({
    initial: pages[0], list: () => pages, find: id => pages.find(p => p.id === id),
    webContents: p => p, denyReason: url => url.endsWith('blocked'), ready: async () => {},
  });
  pages[0].view = {getVisible: () => true};
  pages[1].view = {getVisible: () => false};
  assert.equal(tabs.isTargetHidden(), false);
  assert.deepEqual(tabs.listTabs().map(t => t.id), ['a', 'b']);
  for (const id of ['private', 'mask', 'blocked']) await assert.rejects(tabs.switchTab(id));
  await tabs.switchTab('b');
  assert.equal(tabs.getActiveWebContents(), pages[1]);
  assert.equal(tabs.isTargetHidden(), true);
  pages.splice(1, 1);
  assert.throws(() => tabs.getActiveWebContents(), /закрыта/);
  assert.equal(tabs.getActiveTab(), null);
});

test('browser continues after a progress-only reply and verification cannot submit a second time', async () => {
  const { runAgentLoop } = require('../electron/agent/agent-loop');
  const events = [];
  const executed = [];
  const call = (name, args = {}) => '<tool_call>' + JSON.stringify({ name, arguments: args }) + '</tool_call>';
  const script = [
    call('browser_switch', { tabId: 'form' }), 'Сделаю снимок формы.',
    call('browser_snapshot'), 'Заполню форму.',
    call('browser_fill', { fields: [{ ref: 'i', value: '9876' }] }),
    call('browser_click', { ref: 'submit' }), 'Форма отправлена.',
    call('browser_page_text'), 'Готово.',
  ];
  let reviews = 0;
  await runAgentLoop({
    text: 'Заполни форму и нажми Confirm', history: [], toolProfile: 'system', onEvent: e => events.push(e),
  }, { config: { stream: false }, modelInfo: { id: 'test' }, systemPrompt: 'sys', history: [] }, {
    askModel: async () => ({ content: script.shift() || 'Конец' }),
    runToolStep: async ({ step }) => { executed.push(step.tool); return { result: { ok: true }, tool: step.tool }; },
    reviewCompletion: async () => ++reviews === 1 ? {
      complete: false, nextCalls: [{ name: 'browser_click', args: { ref: 'another-submit' } }],
    } : { complete: true },
    toolDefs: () => [],
  });
  assert.deepEqual(executed, ['browser_switch', 'browser_snapshot', 'browser_fill', 'browser_click', 'browser_page_text']);
  assert.equal(events.at(-1).content, 'Готово.');
});

test('Cloud.ru uses a public chat catalogue and only sends the user key to chat completions', async context => {
  const dir = await tempDirectory(context);
  const { cloudRuModels } = require('../electron/agent/external-provider');
  const url = 'https://foundation-models.api.cloud.ru/v1';
  const chat = { id: 'vendor/model', metadata: { endpoints: [{path:'/v1/chat/completions'}], output_modalities:['text'] } };
  const requests = [];
  context.mock.method(globalThis, 'fetch', async (endpoint, opts) => {
    requests.push({ endpoint, opts });
    if (endpoint === url + '/models') return Response.json({data:[
      chat, chat, { ...chat, id: 'bad\nmodel' }, {id:'embedding'}, {id:'vision',metadata:{output_modalities:['image']}},
    ]});
    return Response.json({ choices:[{message:{content:'OK'}}] });
  });
  assert.deepEqual(await cloudRuModels(), [chat.id]);
  assert.equal(requests[0].opts.headers, undefined);
  assert.equal(requests[0].opts.redirect, 'error');
  const saved = await testAndSaveExternalProvider(dir, { url, model: chat.id, apiKey:'Bearer demo-key', toolProtocol:'text' });
  assert.equal(saved.apiKey, undefined);
  assert.equal(requests[1].endpoint, url + '/chat/completions');
  assert.equal(requests[1].opts.headers.Authorization, 'Bearer demo-key');
  assert.equal(JSON.parse(requests[1].opts.body).model, chat.id);
  await assert.rejects(testAndSaveExternalProvider(dir, { ...saved, url:'https://example.org/v1' }), /API-ключ/);
  assert.equal(requests.length,2);
});

test('SSH terminal validates the selected host and keeps remote input separate', async context => {
  const dir = await tempDirectory(context);
  const {EventEmitter} = require('node:events');
  const secrets = require('../electron/secret-store');
  // Node CI has no Electron keychain. This test covers routing, not encryption.
  if (!secrets.isEncryptionAvailable()) {
    context.mock.method(secrets,'isEncryptionAvailable',()=>true);
    context.mock.method(secrets,'encryptString',(_,s)=>Buffer.from(s));
    context.mock.method(secrets,'decryptString',(_,b)=>b.toString());
  }
  const store = require('../electron/agent/ssh-store');
  const client = require('../electron/agent/ssh-client');
  const sessions = require('../electron/agent/terminal-sessions');
  const projects = require('../electron/agent/projects');
  const remote = {name:'Demo',host:'ssh user@example.org -p 2222',privateKey:'demo',passphrase:'hidden'};
  const saved = store.upsertHost(dir,remote);
  assert.equal(saved.port,2222);
  assert.equal(saved.username,'user');
  assert.equal(saved.passphrase,undefined);
  assert.equal(saved.privateKey,undefined);
  assert.throws(()=>store.upsertHost(dir,{...remote,host:'user@example.org:65536'}),/порт/i);
  projects.addSshProject(dir,{hostId:saved.id,remotePath:"/srv/test's files"});
  const writes=[], sizes=[], close=[];
  const channel = Object.assign(new EventEmitter(), {
    stderr:new (require('node:stream').PassThrough)(),
    write:s=>writes.push(s), setWindow:(...args)=>sizes.push(args),
    close:()=>channel.emit('close',0),
  });
  const conn = Object.assign(new EventEmitter(), {
    shell:(opts,cb)=>cb(null,channel), end:()=>close.push('closed'),
  });
  const connect = context.mock.method(client,'connect',async ()=>conn);
  const start = hostId=>sessions.createSshSession({userDataPath:dir,hostId});
  await assert.rejects(start('missing'),/SSH/);
  await assert.rejects(start('Demo'),/SSH/);
  assert.equal(connect.mock.callCount(),0);
  const {id}=await start(saved.id);
  context.after(()=>sessions.killSession(id));
  const utf8 = Buffer.from('Привет');
  channel.emit('data',utf8.subarray(0,1));
  channel.emit('data',utf8.subarray(1));
  assert.equal(sessions.getSession(id).buffer,'Привет');
  sessions.runCommand(id,'pwd');
  assert.deepEqual(writes,["cd '/srv/test'\\''s files' || exit\r",'pwd\r']);
  sessions.resize(id,100,20);
  assert.deepEqual(sizes,[[20,100,0,0]]);
  conn.emit('close');
  assert.deepEqual(close,['closed']);
  assert.throws(()=>sessions.runCommand(id,'pwd'),/закрыт/);
});

test('subscription clients accept only a fixed login command', async context=>{
  const clients=require('../electron/agent/subscription-cli');
  const dir=await tempDirectory(context);
  const local={type:'local',path:dir};
  for (const id of ['sh','../claude','constructor','codex --help',null]) {
    assert.throws(()=>clients.start(dir,id,'start',local),/недоступен/);
    assert.throws(()=>clients.install(dir,id),/недоступен/);
  }
  if (!require('../electron/agent/client-packages.json')[process.platform+'-'+process.arch]) return;
  for (const id of ['codex','claude']) {
    assert.throws(()=>clients.start(dir,id,'exec',local),/режим/);
    assert.throws(()=>clients.start(dir,id,'start',local),/режим/);
  }
  const {Readable}=require('node:stream');
  const get=context.mock.method(require('node:https'),'get',(_,options,reply)=>{
    const bad=Object.assign(Readable.from(['corrupt']),{statusCode:200,headers:{}});
    reply(bad);
    return bad;
  });
  const promise=clients.install(dir,'codex');
  assert.equal(clients.install(dir,'codex'),promise);
  await assert.rejects(promise,/сумма/);
  assert.equal(get.mock.callCount(),1);
  assert.deepEqual(await fs.readdir(path.join(dir,'clients')),[]);
});

test('private interactive sessions have no transcript buffer or public terminal entry',()=>{
  const sessions=require('../electron/agent/terminal-sessions');
  let data,exit;
  const child={onData:f=>data=f,onExit:f=>exit=f,kill:()=>exit({exitCode:0})};
  const {id}=sessions.registerSession('local',child,null,true);
  data('test output');
  assert.equal(sessions.getSession(id).buffer,'');
  assert(!sessions.listSessions().some(s=>s.id===id));
  sessions.killSession(id);
  assert.equal(sessions.getSession(id),null);
});
