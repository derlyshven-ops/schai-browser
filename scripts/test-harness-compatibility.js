'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createServer } = require('node:http');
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
