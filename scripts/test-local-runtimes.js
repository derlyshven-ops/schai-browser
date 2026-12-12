'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { runtimeCommand, parseCommand } = require('../electron/agent/local-runtimes');
const chats = require('../electron/agent/conversations');
const { resolveProjectSkill } = require('../electron/agent/project-skills');

const local = { toolProfile:'system', conversationId:'local', project:{path:os.tmpdir()}, onEvent() {} };
const locate = async () => [process.execPath];

for (const name of ['dsh', 'hermes']) {
  test(name + ' only accepts explicit local commands and passes tasks on stdin', async () => {
    const text = '/' + name + ' resume test-123 --flag ; $(example)';
    assert.equal(parseCommand('message ' + text), null);
    assert(parseCommand('/' + name + ' resume --flag secret').help);
    assert(parseCommand('/' + name + ' plugin install x').help);
    const ctx = { ...local, text };
    for (const restriction of [{ conversationId:'cloud:123' }, { project:{type:'ssh'} }, { attachments:[{}] }, { toolProfile:'web' }]) {
      await assert.rejects(runtimeCommand({ ...ctx, ...restriction }, assert.fail, assert.fail), /локальный/);
    }
    assert.equal(await runtimeCommand(ctx, async () => false, locate, assert.fail), 'Запуск отменён.');
    assert.equal(await runtimeCommand(ctx, async (_, opt) => opt.dangerous && !opt.remember, locate, (_, c) => {
      assert.equal(c.query, '--flag ; $(example)');
      assert(c.args.includes('test-123'));
      assert(!c.args.includes(c.query));
      return 'done';
    }), 'done');
  });

  test(name + ' parses only successful terminal events, excludes raw tool data', async () => {
    const ctx = { ...local, text:'/' + name + ' run Привет' };
    const execute = event => runtimeCommand(ctx, async () => true, async () => [process.execPath, '-e',
      'process.stdin.on("data", buf => { console.log("private event"); console.log(JSON.stringify({...'+JSON.stringify(event)+', text:buf.toString()})) })', '--']);
    const result = await execute(name === 'hermes' ? {type:'result',exit_code:0,session_id:'a1'} :
      {type:'final',reason:{kind:'completed'},sessionId:'a1'});
    assert.match(result, /^Привет/);
    assert(result.endsWith('a1') && !result.includes('private'));
    await assert.rejects(execute({type:'final',reason:{kind:'error'}}), /итогового/);
    await assert.rejects(execute({type:'result',exit_code:1}), /итогового/);
  });
}

test('local search is scoped to the project and excludes current thread and tool output', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'schai-history-'));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  for (const [title, projectId, type] of [['other','b','assistant'], ['tool','a','tool_result'], ['match','a','user'], ['current','a','user']]) {
    const chat = chats.createConversation(root, title, {projectId});
    chats.appendMessage(root, chat.id, { role:type === 'user' ? type : 'assistant', type, content:'Релиз Браузера' });
    if (title === 'current') assert.deepEqual(chats.searchConversations(root, 'браузер', 'a', chat.id).map(c => c.title), ['match']);
  }
  const dir = path.join(root, '.hermes', 'skills', 'tools');
  await fs.mkdir(dir, { recursive:true });
  await fs.writeFile(path.join(dir,'SKILL.md'), '---\nname: tools\n---\nproject instructions');
  const skill = await resolveProjectSkill({ ...local, text:'/skill tools test', workspace:root });
  assert.equal(skill.body, 'project instructions');
});
