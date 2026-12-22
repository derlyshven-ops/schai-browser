'use strict';

const assert = require('node:assert/strict');
const { executeTool } = require('../electron/agent/tools');
const { sshExec } = require('../electron/agent/ssh-client');
const { getHost } = require('../electron/agent/ssh-store');

async function main() {
  const userDataPath = process.env.SCHAI_SSH_TEST_USER_DATA;
  const hostName = process.env.SCHAI_SSH_TEST_HOST;
  assert(userDataPath && hostName, 'Set SCHAI_SSH_TEST_USER_DATA and SCHAI_SSH_TEST_HOST for the connected SSH test.');

  const context = { toolProfile: 'system', userDataPath };
  const { hosts } = await executeTool('ssh_list', {}, context);
  const target = hosts.find((host) => host.name === hostName);
  assert(target, 'The test host was not found in the saved Schai SSH connections.');

  const run = (command) => executeTool('ssh_exec', { hostId: target.id, command }, context);
  const healthy = await run("printf 'probe=ok\\n'");
  assert.equal(healthy.code, 0);
  assert.equal(healthy.stdout.trim(), 'probe=ok');
  assert.equal(healthy.stderr, '');

  const failed = await run("printf 'extract-read=ok\\n'; printf 'validation=failed\\n' >&2; exit 19");
  assert.equal(failed.code, 19);
  assert.equal(failed.stdout.trim(), 'extract-read=ok');
  assert.equal(failed.stderr.trim(), 'validation=failed');

  const host = getHost(userDataPath, target.id);
  await assert.rejects(sshExec({ ...host, userDataPath, noPrompt: true }, 'sleep 2', 500), /SSH timeout/);

  const retry = await run("printf 'reconnect=ok\\n'");
  assert.equal(retry.code, 0);
  assert.equal(retry.stdout.trim(), 'reconnect=ok');
  console.log('PASS saved Schai SSH connection, separate output and error streams, exit code, timeout and reconnect.');

  const created = await run('mktemp -d /tmp/schai-ssh-regression.XXXXXXXX');
  assert.equal(created.code, 0);
  const remoteDir = created.stdout.trim();
  assert.match(remoteDir, /^\/tmp\/schai-ssh-regression\.[a-zA-Z0-9]{8}$/);
  const remoteFile = `${remoteDir}/probe.sh`;
  const oversizedFile = `${remoteDir}/large.sh`;
  const valid = "printf '%s\\n' 'Schai probe'\n";
  const sftp = (tool, path, extra = {}) => executeTool(tool, { hostId: target.id, path, ...extra }, context);
  try {
    const written = await sftp('sftp_write', remoteFile, { content: valid });
    assert.equal(written.checked, 'bash -n');
    const listing = await sftp('sftp_list', remoteDir);
    assert.deepEqual(listing.items, [{ name: 'probe.sh', type: 'file', path: remoteFile }]);
    assert.equal((await sftp('sftp_read', remoteFile)).content, valid);

    await assert.rejects(sftp('sftp_write', remoteFile, { content: 'if then\n' }), /Правка отменена: bash -n/);
    assert.equal((await sftp('sftp_read', remoteFile)).content, valid);

    const generated = await run(`head -c 4194305 /dev/zero > ${oversizedFile}`);
    assert.equal(generated.code, 0);
    await assert.rejects(sftp('sftp_write', oversizedFile, { content: 'if then\n' }), /не изменён: не удалось сохранить резервную копию/);
    const saved = await run(`wc -c < ${oversizedFile}`);
    assert.equal(saved.code, 0);
    assert.equal(saved.stdout.trim(), '4194305');
  } finally {
    const cleaned = await run(`rm -f -- ${remoteFile} ${oversizedFile} && rmdir -- ${remoteDir}`);
    assert.equal(cleaned.code, 0, 'Temporary SFTP directory should be removed.');
  }
  console.log('PASS SFTP list, read, write, rollback after an invalid edit, and protection when a backup cannot be made.');
}

main().catch((error) => {
  console.error('Schai SSH check failed:', error.message);
  process.exitCode = 1;
});
