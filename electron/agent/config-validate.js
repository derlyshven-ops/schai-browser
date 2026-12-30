'use strict';

/**
 * Проверка конфигов штатными средствами самих программ (16.10.2026, владелец: «агент нигде не должен
 * выдумывать настройки»). Для произвольного конфига нет общего списка допустимых ключей, но почти у каждой
 * программы есть свой проверщик: ssh -G, nginx -t, sshd -t, systemd-analyze verify, docker compose config,
 * plutil -lint, bash -n … Неизвестный ключ или опечатку он отвергает — тогда правку не записываем
 * (на Mac) или откатываем (на сервере), а агент получает ответ проверщика.
 *
 * Ключи настроек Cursor / VS Code дополнительно сверяются со списком из расширений (settings-guard.js).
 */
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function run(cmd, args, timeout = 10000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout || ''}${stderr || ''}`.trim() });
    });
  });
}

function stripJsonc(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += n || '';
        i += 1;
      } else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/** Какой проверщик подходит файлу на этом Mac. null — штатной проверки нет. */
function localKind(filePath) {
  const p = String(filePath || '');
  const base = path.basename(p).toLowerCase();
  if ((/[\\/]\.ssh[\\/]/.test(p) && base === 'config') || base === 'ssh_config') return 'ssh';
  if (base.endsWith('.json') || base.endsWith('.jsonc') || base === '.eslintrc' || base === '.babelrc') return 'json';
  if (base.endsWith('.plist')) return 'plist';
  if (base.endsWith('.sh') || ['.bashrc', '.bash_profile', '.profile', '.bash_login'].includes(base)) return 'bash';
  if (['.zshrc', '.zprofile', '.zshenv', '.zlogin'].includes(base) || base.endsWith('.zsh')) return 'zsh';
  if (base.endsWith('.yml') || base.endsWith('.yaml')) return 'yaml';
  return null;
}

/**
 * Проверить новое содержимое файла на Mac ДО записи. Возвращает { ok, tool, output } или null.
 */
async function validateLocalConfig(filePath, content) {
  const kind = localKind(filePath);
  if (!kind) return null;
  const text = String(content ?? '');
  if (kind === 'json') {
    try {
      JSON.parse(text);
      return { ok: true, tool: 'JSON' };
    } catch (e) {
      try {
        JSON.parse(stripJsonc(text)); // JSON с комментариями (настройки редакторов, tsconfig) — допустим
        return { ok: true, tool: 'JSONC' };
      } catch (e2) {
        return { ok: false, tool: 'JSON', output: e2.message };
      }
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schai-cfg-'));
  const tmp = path.join(dir, path.basename(filePath) || 'config');
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    if (kind === 'ssh') {
      // Проверяем разбор всего файла: неизвестный параметр ssh отвергает при чтении конфига.
      const r = await run('ssh', ['-G', '-F', tmp, 'schai-config-check.invalid']);
      const bad = /Bad configuration option|Unsupported option|missing argument|extra arguments|terminating, \d+ bad configuration/i.test(r.out);
      return { ok: r.code === 0 && !bad, tool: 'ssh -G', output: bad || r.code ? r.out.split('\n').slice(0, 6).join('\n') : '' };
    }
    if (kind === 'plist') {
      const r = await run('plutil', ['-lint', tmp]);
      return { ok: r.code === 0, tool: 'plutil -lint', output: r.code ? r.out : '' };
    }
    if (kind === 'bash' || kind === 'zsh') {
      const r = await run(kind === 'bash' ? '/bin/bash' : '/bin/zsh', ['-n', tmp]);
      return { ok: r.code === 0, tool: `${kind} -n`, output: r.code ? r.out : '' };
    }
    if (kind === 'yaml') {
      const r = await run('/usr/bin/ruby', ['-ryaml', '-e', 'YAML.load_stream(File.read(ARGV[0]))', tmp]);
      if (r.code !== 0 && /cannot load such file/i.test(r.out)) return null; // нет проверщика — не мешаем
      return { ok: r.code === 0, tool: 'YAML', output: r.code ? r.out.split('\n').slice(0, 4).join('\n') : '' };
    }
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Штатная проверка на сервере для пути. Команда печатает ответ проверщика; код ≠ 0 — конфиг не принят. */
function remoteCheckCommand(remotePath, target = remotePath) {
  const p = String(remotePath || '');
  const q = `'${String(target).replace(/'/g, "'\\''")}'`;
  const base = path.posix.basename(p).toLowerCase();
  if (/^\/etc\/nginx\//.test(p) || /nginx/.test(p) && base.endsWith('.conf')) return { tool: 'nginx -t', cmd: 'command -v nginx >/dev/null && nginx -t 2>&1', global: true };
  if (base === 'sshd_config' || /\/etc\/ssh\/sshd_config\.d\//.test(p)) return { tool: 'sshd -t', cmd: 'sshd -t 2>&1', global: true };
  if (/\/etc\/ssh\/ssh_config|\/\.ssh\/config$/.test(p)) return { tool: 'ssh -G', cmd: `ssh -G -F ${q} schai-config-check.invalid >/dev/null 2>/tmp/.schai-sshcheck; s=$?; cat /tmp/.schai-sshcheck; ! grep -qiE 'Bad configuration option|Unsupported option|bad configuration' /tmp/.schai-sshcheck && [ $s -eq 0 ]` };
  // Неизвестный ключ systemd лишь предупреждает («Unknown key name … ignoring») — для нас это ошибка.
  if (/\.(service|timer|socket|path|mount)$/.test(base)) return { tool: 'systemd-analyze verify', cmd: `out=$(systemd-analyze verify ${q} 2>&1); s=$?; echo "$out" | grep -iE 'Unknown|Failed to parse|Invalid|Missing' ; ! echo "$out" | grep -qiE 'Unknown (key|section|lvalue)|Failed to parse|Invalid section'` };
  if (/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(base)) return { tool: 'docker compose config', cmd: `docker compose -f ${q} config -q 2>&1` };
  if (base.endsWith('.json')) return { tool: 'JSON', cmd: `python3 -m json.tool ${q} >/dev/null 2>/tmp/.schai-jsoncheck; s=$?; cat /tmp/.schai-jsoncheck; exit $s` };
  if (base.endsWith('.yml') || base.endsWith('.yaml')) return { tool: 'YAML', cmd: `python3 -c 'import sys,yaml; list(yaml.safe_load_all(open(sys.argv[1])))' ${q} 2>&1 || { python3 -c 'import yaml' 2>/dev/null || exit 0; exit 1; }` };
  if (base.endsWith('.sh') || ['.bashrc', '.profile', '.bash_profile'].includes(base)) return { tool: 'bash -n', cmd: `bash -n ${q} 2>&1` };
  return null;
}

/**
 * Записать файл на сервер с проверкой: если проверщик программы не принял — вернуть прежнее содержимое
 * Новые файлы проверяются до публикации, если проверщик принимает временный путь.
 */
/** Безопасно в одинарные кавычки для удалённой оболочки (иначе $(…) и $? раскрывались раньше времени). */
function shq(text) {
  return `'${String(text).replace(/'/g, "'\\''")}'`;
}

async function writeRemoteChecked({ host, remotePath, content, sshExec, sftpReadBuffer, sftpWrite, sftpUpload, signal }) {
  const check = remoteCheckCommand(remotePath);
  if (!check) return sftpWrite(host, remotePath, content, { signal });
  let prev = null;
  try {
    prev = (await sftpReadBuffer(host, remotePath, { maxBytes: 4 * 1024 * 1024, signal })).buffer;
  } catch (error) {
    if (error.sshRefusal || signal?.aborted) throw error;
    // SFTP status 2 means the file does not exist. Other read errors leave its state unknown.
    if (error.code !== 2 && error.code !== 'ENOENT') {
      throw new Error(`Файл ${remotePath} не изменён: не удалось сохранить резервную копию. ${error.message}`);
    }
  }
  // Проверщики «всей конфигурации» (nginx, sshd): если конфиг был сломан ещё до правки — не блокируем.
  let baselineFailed = false;
  if (check.global) {
    const base = await sshExec(host, `bash -lc ${shq(check.cmd)}`, undefined, signal).catch(error => {
      if (error.sshRefusal || signal?.aborted) throw error;
      return null;
    });
    baselineFailed = Number.isInteger(base?.code) && base.code !== 0;
  }
  const options = { expectedExisting: prev !== null, expectedContent: prev, signal };
  // A new file has no backup. Validate its private staging path instead of deleting
  // a public path that a different process could replace between a check and unlink.
  if (!prev && !check.global && check.tool !== 'systemd-analyze verify') {
    options.validateStage = async staged => {
      const validation = remoteCheckCommand(remotePath, staged);
      const result = await sshExec(host, 'bash -c ' + shq(validation.cmd), undefined, signal);
      if (result.code !== 0) {
        throw new Error(check.tool + ' не принял новый файл. ' + (result.stderr || result.stdout || ''));
      }
    };
    return { ...await sftpWrite(host, remotePath, content, options), checked: check.tool };
  }
  const res = await sftpWrite(host, remotePath, content, options);
  let failure;
  try {
    const result = await sshExec(host, `bash -c ${shq(check.cmd)}`);
    if (result.code === 0) return { ...res, checked: check.tool };
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim().split('\n').slice(0, 8).join('\n');
    if (baselineFailed && Number.isInteger(result.code)) {
      return { ...res, validationWarning: `${check.tool}: проверка завершилась ошибкой и до записи, и после неё.${output ? `\n${output}` : ''}` };
    }
    failure = `${check.tool} не принял файл ${remotePath} (код ${result.code ?? 'не получен'}).${output ? `\n${output}` : ''}`;
  } catch (error) {
    if (error.sshRefusal) {
      error.sftpOutcome = 'Файл записан, проверка остановлена. Состояние файла требует проверки.';
      throw error;
    }
    failure = `Запись или проверка файла ${remotePath} прервалась: ${error.message}`;
  }

  if (!prev) {
    const error = new Error(failure + ' Новый файл сохранён. Проверьте его перед ручным откатом.');
    error.sftpOutcome = error.message;
    throw error;
  }
  try {
    const expectedContent = Buffer.from(String(content ?? ''), 'utf8');
    await sftpUpload(host, remotePath, prev, { expectedExisting: true, expectedContent });
  } catch (error) {
    if (error.sshRefusal) {
      error.sftpOutcome = 'Файл записан. Откат не подтверждён.';
      throw error;
    }
    const rollback = new Error('Не удалось подтвердить откат файла ' + remotePath + ': ' + error.message + '\n' + failure);
    rollback.sftpOutcome = rollback.message;
    throw rollback;
  }
  const rollback = new Error('Правка отменена: ' + failure + '\nПрежнее содержимое возвращено.');
  rollback.sftpOutcome = rollback.message;
  throw rollback;
}

module.exports = { validateLocalConfig, writeRemoteChecked, remoteCheckCommand, localKind };
