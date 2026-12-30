'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomUUID, createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { StringDecoder } = require('node:string_decoder');
const { verifyOrPromptHostKey } = require('./ssh-host-keys');
const { abortError } = require('./http-fetch');
const READ_RESULT_MAX_CHARS = 60000;
const SFTP_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;
const SFTP_WRITE_CHUNK_BYTES = 128 * 1024;

function loadSsh2() {
  try {
    return require('ssh2');
  } catch (err) {
    throw new Error(
      'SSH недоступен: модуль ssh2 не установлен в этой сборке. Переустановите Schai.'
    );
  }
}

function expandKeyPath(input) {
  let p = String(input || '').trim();
  if (!p) return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

function looksLikePem(text) {
  return /BEGIN[\w\s]+PRIVATE KEY/.test(String(text || ''));
}

function looksLikeKeyPath(text) {
  const s = String(text || '').trim();
  if (!s || looksLikePem(s)) return false;
  if (s.includes('\n')) return false;
  if (s.startsWith('~')) return true;
  if (/^[A-Za-z]:[\\/]/.test(s)) return true;
  if (s.startsWith('/') || s.startsWith('\\')) return true;
  if (/\.(pem|key|ppk)$/i.test(s)) return true;
  if (s.includes('/') || s.includes('\\')) return true;
  return false;
}

function resolvePrivateKey(privateKey) {
  const raw = String(privateKey || '');
  if (!raw.trim()) return '';
  if (looksLikePem(raw)) return raw;
  if (!looksLikeKeyPath(raw)) return raw;
  const filePath = expandKeyPath(raw);
  if (!fs.existsSync(filePath)) {
    throw new Error(`SSH ключ не найден: ${filePath}`);
  }
  return fs.readFileSync(filePath, 'utf8');
}

function connect(hostConfig, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  let cancel;
  return new Promise((resolve, reject) => {
    const { Client } = loadSsh2();
    const conn = new Client();
    const cfg = {
      host: hostConfig.host,
      port: hostConfig.port || 22,
      username: hostConfig.username,
      readyTimeout: 20000,
      hostHash: 'sha256',
      hostVerifier: (hashedKey, callback) => {
        verifyOrPromptHostKey({
          userDataPath: hostConfig.userDataPath,
          host: hostConfig.host,
          port: hostConfig.port || 22,
          keyHash: hashedKey,
          win: hostConfig.win,
          noPrompt: !!hostConfig.noPrompt,
        })
          .then(ok => {
            // A background check returns false without prompting. Only a declined dialog ends the turn.
            if (!ok && !hostConfig.noPrompt) {
              reject(Object.assign(new Error('Ключ сервера отклонён.'), { sshRefusal: 'key' }));
            }
            callback(!!ok);
          })
          .catch(() => callback(false));
      },
    };
    if (hostConfig.privateKey) {
      try {
        cfg.privateKey = resolvePrivateKey(hostConfig.privateKey);
      } catch (err) {
        reject(err);
        return;
      }
      if (hostConfig.passphrase) cfg.passphrase = hostConfig.passphrase;
    } else if (hostConfig.password) {
      cfg.password = hostConfig.password;
    } else {
      reject(new Error('Для SSH нужен пароль или private key'));
      return;
    }
    cancel = () => {
      reject(abortError());
      conn.destroy();
    };
    signal?.addEventListener('abort', cancel, { once: true });
    conn
      .on('ready', () => resolve(conn))
      .on('error', reject)
      .connect(cfg);
  }).finally(() => signal?.removeEventListener('abort', cancel));
}

function getSftp(conn) {
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)));
  });
}

function captureSshOutput(stream, limit) {
  const decoder = new StringDecoder('utf8');
  let head = '';
  let tail = '';
  let length = 0;
  function append(text) {
    length += text.length;
    if (head.length < limit) head = (head + text).slice(0, limit);
    tail = (tail + text).slice(-limit / 2);
  }
  stream.on('data', chunk => append(decoder.write(chunk)));
  return () => {
    append(decoder.end());
    // Keep both tails inside the agent's JSON budget, including escaped control characters.
    const escaped = JSON.stringify(head).length + (length > limit ? JSON.stringify(tail).length : 0);
    if (length <= limit && escaped <= limit * 2) return { text: head };
    const half = escaped > limit * 2 ? Math.floor(limit / 6) : limit / 2;
    // A slice may have cut a surrogate pair. Only return complete characters.
    const start = head.slice(0, half).replace(/[\uD800-\uDBFF]$/, '');
    const end = tail.slice(-half).replace(/^[\uDC00-\uDFFF]/, '');
    return { text: start, tail: end, omitted: length - start.length - end.length };
  };
}

async function sshExec(hostConfig, command, timeoutMs = 30000, signal) {
  const conn = await connect(hostConfig, signal);
  let cancel;
  let timer;
  try {
    if (signal?.aborted) throw abortError();
    return await new Promise((resolve, reject) => {
      let stream;
      let stopped;
      const stop = error => {
        if (stopped) return;
        stopped = error;
        clearTimeout(timer);
        // An exec request may already be running before its channel reaches the callback.
        // Allow a bounded interval for the channel to arrive and deliver TERM.
        timer = setTimeout(() => reject(error), 750);
        stream?.signal('TERM');
      };
      cancel = () => stop(abortError('Команда SSH отменена.'));
      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => stop(new Error('SSH timeout')), timeoutMs);
      conn.exec(command, (err, channel) => {
        if (err) return reject(stopped || err);
        stream = channel;
        const readStdout = captureSshOutput(stream, 4000);
        const readStderr = captureSshOutput(stream.stderr, 2000);
        stream.on('error', error => reject(stopped || error));
        stream.on('close', code => {
          if (stopped) return reject(stopped);
          const stdout = readStdout();
          const stderr = readStderr();
          resolve({
            code, stdout: stdout.text, stderr: stderr.text,
            ...(stdout.omitted ? { stdoutOmitted: stdout.omitted, stdoutTail: stdout.tail } : {}),
            ...(stderr.omitted ? { stderrOmitted: stderr.omitted, stderrTail: stderr.tail } : {}),
          });
        });
        if (stopped) stream.signal('TERM');
      });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    conn.end();
  }
}

async function sftpList(hostConfig, remotePath, signal) {
  const conn = await connect(hostConfig, signal);
  let cancel;
  try {
    const target = String(remotePath || '.').trim() || '.';
    const list = await new Promise((resolve, reject) => {
      cancel = () => reject(abortError());
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      getSftp(conn).then(sftp => {
        if (signal?.aborted) return;
        sftp.readdir(target, (err, entries) => (err ? reject(err) : resolve(entries || [])));
      }).catch(reject);
    });
    if (signal?.aborted) throw abortError();
    const items = list
      .map((entry) => {
        const attrs = entry.attrs || {};
        const isDir = typeof attrs.isDirectory === 'function'
          ? attrs.isDirectory()
          : !!(attrs.mode & 0o040000) || String(entry.longname || '').startsWith('d');
        const name = entry.filename;
        const joined =
          target === '.'
            ? name
            : `${String(target).replace(/\/+$/, '')}/${name}`.replace(/\/+/g, '/');
        return {
          name,
          type: isDir ? 'folder' : 'file',
          ...(!isDir && Number.isSafeInteger(attrs.size) ? { bytes: attrs.size } : {}),
          path: joined,
        };
      })
      .filter((item) => item.name !== '.' && item.name !== '..')
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
        return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
      });
    return { path: target, root: 'ssh', hostId: hostConfig.id || null, items };
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (signal?.aborted) conn.destroy();
    else conn.end();
  }
}

async function sftpRead(hostConfig, remotePath, opts = {}) {
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : 512 * 1024;
  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 20000;
  const offset = opts.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('offset должен быть целым числом от 0.');
  if (opts.tail !== undefined && typeof opts.tail !== 'boolean') throw Error('tail должен быть true или false.');
  if (opts.tail && offset) throw Error('Укажите либо offset, либо tail.');
  const { buffer, ...file } = await sftpReadBuffer(hostConfig, remotePath, { maxBytes, signal: opts.signal });
  // Code points keep UTF-8 boundaries intact between successive reads.
  const text = buffer.toString('utf8');
  const chars = Array.from(text);
  const totalChars = chars.length;
  let start = opts.tail ? Math.max(0, totalChars - maxChars) : offset;
  if (start > totalChars || (start !== 0 && start === totalChars)) throw Error('Смещение вне файла. Всего символов: ' + totalChars);
  let end = Math.min(start + maxChars, totalChars);
  if (opts.maxChars === undefined) {
    // Fit the actual JSON sent to the agent. Escaped characters can take six units each.
    const overhead = JSON.stringify({
      ...file, totalChars, offset: totalChars, truncated: false, nextOffset: totalChars, content: '',
    }).length;
    let budget = READ_RESULT_MAX_CHARS - overhead;
    if (budget < 6) throw Error('Слишком длинный путь для передачи результата.');
    const first = opts.tail ? end - 1 : start;
    const direction = opts.tail ? -1 : 1;
    for (let i = first; i >= start && i < end; i += direction) {
      budget -= JSON.stringify(chars[i]).length - 2;
      if (budget < 0) {
        if (opts.tail) start = i + 1;
        else end = i;
        break;
      }
    }
  }
  return {
    ...file, totalChars, offset: start, truncated: start > 0 || end < totalChars,
    nextOffset: end < totalChars ? end : null, content: chars.slice(start, end).join(''),
  };
}

async function remoteVersion(sftp, remotePath, attrs) {
  if (!attrs.isFile()) throw new Error('Для записи нужен обычный файл, без символических ссылок.');
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of sftp.createReadStream(remotePath)) {
    size += chunk.length;
    if (size > attrs.size) throw new Error('Файл изменился во время чтения.');
    hash.update(chunk);
  }
  if (size !== attrs.size) throw new Error('Файл изменился во время чтения.');
  return hash.digest('hex');
}

async function writeRemoteBuffer(hostConfig, remotePath, buf, { expectedExisting, expectedContent, signal, validateStage } = {}) {
  const key = createHash('sha256').update(path.posix.basename(remotePath)).digest('hex');
  const lockPath = path.posix.join(path.posix.dirname(remotePath), '.schai-' + key + '.lock');
  const tempPath = path.posix.join(path.posix.dirname(remotePath), '.schai-' + randomUUID() + '.tmp');
  let conn;
  let call;
  let locked = false;
  let created = false;
  let publishing = false;
  try {
    conn = await connect(hostConfig, signal);
    const sftp = await getSftp(conn);
    call = (method, ...args) => promisify(sftp[method]).call(sftp, ...args);
    // Serialize cooperating Schai writers and recheck the bytes for other editors.
    await call('mkdir', lockPath, { mode: 0o700 });
    locked = true;
    let previous;
    try {
      previous = await call('lstat', remotePath);
    } catch (error) {
      if (error.code !== 2 && error.code !== 'ENOENT') throw error;
    }
    if (expectedExisting !== undefined && Boolean(previous) !== expectedExisting) {
      throw new Error('Файл появился или исчез после проверки. Перечитайте его перед повтором.');
    }
    let version;
    if (previous) {
      version = await remoteVersion(sftp, remotePath, previous);
      if (expectedContent != null && version !== createHash('sha256').update(expectedContent).digest('hex')) {
        throw new Error('Файл изменён другим процессом. Перечитайте его перед повтором.');
      }
      // A rename checks directory permissions. Also check write access to the file itself.
      const original = await call('open', remotePath, 'r+');
      await call('close', original);
    }

    const handle = await call('open', tempPath, 'wx', 0o600);
    created = true;
    try {
      for (let offset = 0; offset < buf.length; offset += SFTP_WRITE_CHUNK_BYTES) {
        if (signal?.aborted) throw abortError();
        const length = Math.min(SFTP_WRITE_CHUNK_BYTES, buf.length - offset);
        await call('write', handle, buf, offset, length, offset);
      }
      const staged = await call('fstat', handle);
      if (staged.size !== buf.length) throw new Error('Размер записанного файла не совпадает с ожидаемым.');
      if (previous) {
        if (previous.uid !== staged.uid || previous.gid !== staged.gid) {
          await call('fchown', handle, previous.uid, previous.gid);
        }
        await call('fchmod', handle, previous.mode & 0o777);
      }
    } finally {
      await call('close', handle);
    }
    if (signal?.aborted) throw abortError();
    if (validateStage) await validateStage(tempPath);
    if (previous) {
      const current = await call('lstat', remotePath);
      if (['size', 'mtime', 'mode', 'uid', 'gid'].some(key => previous[key] !== current[key]) ||
          version !== await remoteVersion(sftp, remotePath, current)) {
        throw new Error('Файл изменён другим процессом. Перечитайте его перед повтором.');
      }
    }
    // Cancellation wins until the rename request is issued. After that we need its real outcome.
    if (signal?.aborted) throw abortError();
    publishing = true;
    // Standard SFTP rename refuses an existing destination. OpenSSH replaces it atomically.
    await call(previous ? 'ext_openssh_rename' : 'rename', tempPath, remotePath);
    return { path: remotePath, root: 'ssh', hostId: hostConfig.id || null, ok: true };
  } catch (error) {
    const cleanup = created ? await call('unlink', tempPath).catch(err => err) : null;
    const reason = publishing
      ? 'Замена не подтверждена. Прочитайте файл перед повтором.'
      : 'Исходный файл не изменён.';
    const warning = cleanup && cleanup.code !== 2 ? ' Проверьте временный файл ' + tempPath + '.' : '';
    const failure = new Error(reason + ' ' + error.message + warning, { cause: error });
    failure.replacementUnconfirmed = true;
    if (error.name === 'AbortError') failure.name = 'AbortError';
    if (publishing) failure.sftpOutcome = reason;
    if (error.sshRefusal) failure.sshRefusal = error.sshRefusal;
    throw failure;
  } finally {
    if (locked) {
      await call('rmdir', lockPath).catch(error => {
        console.warn('Не удалось снять блокировку SFTP ' + lockPath + ': ' + error.message);
      });
    }
    conn?.end();
  }
}

async function sftpWrite(hostConfig, remotePath, content, options) {
  return writeRemoteBuffer(hostConfig, remotePath, Buffer.from(String(content ?? ''), 'utf8'), options);
}

async function readUploadFile(localPath, signal) {
  if (signal?.aborted) throw abortError();
  const handle = await fs.promises.open(localPath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Для загрузки нужен обычный файл.');
    if (stat.size > SFTP_UPLOAD_MAX_BYTES) throw new Error('Файл > 16 МБ. Загрузка не начата.');
    // Bound the read even if the file grows after stat. The last byte detects growth.
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      if (signal?.aborted) throw abortError();
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== stat.size) throw new Error('Размер файла изменился во время чтения. Повторите загрузку.');
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

async function sftpUpload(hostConfig, remotePath, localBuffer, opts = {}) {
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : SFTP_UPLOAD_MAX_BYTES;
  const buf = Buffer.isBuffer(localBuffer) ? localBuffer : Buffer.from(localBuffer || []);
  if (buf.length > maxBytes) {
    throw new Error(`Файл > ${Math.round(maxBytes / 1024 / 1024)} МБ`);
  }
  const result = await writeRemoteBuffer(hostConfig, remotePath, buf, opts);
  return { ...result, bytes: buf.length };
}

async function sftpReadBuffer(hostConfig, remotePath, opts = {}) {
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : 8 * 1024 * 1024;
  const conn = await connect(hostConfig, opts.signal);
  let cancel;
  try {
    const sftp = await getSftp(conn);
    const buf = await new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      const stream = sftp.createReadStream(remotePath);
      cancel = () => {
        reject(abortError());
        stream.destroy();
      };
      opts.signal?.addEventListener('abort', cancel, { once: true });
      stream.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) {
          stream.destroy();
          const size = maxBytes < 1024 * 1024 ? Math.round(maxBytes / 1024) + ' КБ' : Math.round(maxBytes / 1024 / 1024) + ' МБ';
          reject(new Error('Удалённый файл > ' + size));
          return;
        }
        chunks.push(c);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      if (opts.signal?.aborted) cancel();
    });
    return {
      path: remotePath,
      root: 'ssh',
      hostId: hostConfig.id || null,
      buffer: buf,
      size: buf.length,
    };
  } finally {
    opts.signal?.removeEventListener('abort', cancel);
    conn.end();
  }
}

module.exports = {
  READ_RESULT_MAX_CHARS,
  connect,
  sshExec,
  sftpList,
  sftpRead,
  sftpWrite,
  sftpUpload,
  readUploadFile,
  sftpReadBuffer,
  resolvePrivateKey,
  looksLikeKeyPath,
};
