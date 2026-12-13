'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createCloudChats, makeRow } = require('../electron/agent/cloud-chats');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schai-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { owner: 'alice', writes: [], messages: [], offline: false };
  const options = {
    dir, currentOwner: () => state.owner,
    freshSession: async () => ({ userId: state.owner, accessToken: 'test' }),
    request: async (url, opts) => {
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.credentials, 'omit');
      assert.equal(opts.headers.Authorization, 'Bearer test');
      if (url.endsWith('/chats')) return Response.json({ ok: true, chats: [{ chatId: 'main', title: 'Test' }] });
      if (opts.method === 'GET') {
        assert(url.endsWith('/history?chatId=main'));
        return Response.json({ ok: true, messages: state.messages });
      }
      assert.equal(url, 'https://schai.ru/api/gpt/history');
      const body = JSON.parse(opts.body);
      assert.equal(body.ownerUserId, state.owner);
      state.writes.push(body);
      for (const m of body.messages) {
        if (!state.messages.some(o => o.seq === m.seq)) state.messages.push(m);
      }
      if (state.offline) throw Error('lost response');
      return Response.json({ ok: true, saved: body.messages.length });
    },
  };
  return { state, options, api: createCloudChats(options) };
}

test('web history round trip preserves repeated messages and only sends new text', async t => {
  const { api, state } = fixture(t);
  const { tag } = await api.list();
  const first = makeRow([], 'user', 'да');
  state.messages.push(first, first, { role: 'system', content: 'secret', seq: 1 });
  const chat = await api.open({ tag, id: 'main' });
  assert.equal(chat.messages.length, 1);
  api.append(chat, 'user', 'да');
  api.append(chat, 'assistant', 'Принято');
  await Promise.all([api.flush(tag), api.flush(tag)]);
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].messages.length, 2);
  assert.notEqual(first.seq, state.writes[0].messages[0].seq);
  assert.deepEqual(Object.keys(state.writes[0].messages[0]).sort(), ['content', 'role', 'seq']);
  assert.equal((await api.open(chat)).messages.length, 3);
  assert.throws(() => api.append(chat, 'tool_start', 'do not sync'));
  await assert.rejects(api.open({ tag, id: '../bad' }));
});

test('outbox survives restart and retries an acknowledged write without duplicates', async t => {
  const { api, options, state } = fixture(t);
  const { tag } = await api.list();
  const chat = await api.open({ tag, id: 'main' });
  api.append(chat, 'user', 'Private test data');
  state.offline = true;
  await assert.rejects(api.flush(tag));
  const file = fs.readdirSync(options.dir).find(f => f.endsWith('.bin'));
  assert(!fs.readFileSync(path.join(options.dir, file)).includes('Private test data'));
  state.offline = false;
  await createCloudChats(options).list();
  assert.equal(state.messages.length, 1);
  assert.equal(state.writes[0].messages[0].seq, state.writes[1].messages[0].seq);
  assert(!fs.existsSync(path.join(options.dir, file)));
});

test('changing accounts never drains the previous account queue or reveals its chats', async t => {
  const { api, options, state } = fixture(t);
  const { tag } = await api.list();
  const chat = api.create(tag);
  api.append(chat, 'user', 'pending');
  state.owner = 'bob';
  assert.notEqual((await api.list()).tag, tag);
  await assert.rejects(api.open(chat));
  await assert.rejects(api.flush(tag));
  assert.throws(() => api.append(chat, 'assistant', 'private'));
  assert.equal(state.writes.length, 0);
  state.owner = 'alice';
  const race = createCloudChats({ ...options, freshSession: async () => {
    state.owner = 'bob';
    return { userId: 'alice', accessToken: 'test' };
  } });
  await assert.rejects(race.flush(tag));
  assert.equal(state.writes.length, 0);
  state.owner = 'alice';
  await api.flush(tag);
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].ownerUserId, 'alice');
});

test('explicit copy skips paths, attachments and tool events and can be retried', async t => {
  const { options, state } = fixture(t);
  const api = createCloudChats({ ...options, request: (url, opts) =>
    options.request(url.replace(/chatId=copy_[0-9a-f]+/, 'chatId=main'), opts) });
  const { tag } = await api.list();
  const local = { id: 'chat_0123456789abcdef', messages: [
    { type: 'user', role: 'user', content: 'да', attachments: [{path: 'secret'}] },
    { type: 'tool_result', role: 'assistant', content: 'secret' },
    { type: 'file', role: 'assistant', path: 'secret', content: 'secret' },
    { type: 'assistant', role: 'assistant', content: 'ok' },
  ] };
  const first = await api.copy(tag, local);
  assert.equal(state.messages[0].seq, 207293267118145);
  assert.equal(state.messages.length, 2);
  assert(!JSON.stringify(state.writes).includes('secret'));
  assert.deepEqual(await api.copy(tag, local), first);
  assert.equal(state.writes.length, 1);
});

test('Synced web plans become inert steps, private tool rows stay out of the UI',()=>{
  const {cloudHistory,displayChat}=require('../electron/agent/cloud-format');
  const encode=(kind,data)=>'__SCHAI_'+kind+'__:'+Buffer.from(JSON.stringify(data)).toString('base64');
  const tool=encode('TOOLRESULT',{summary:'Данные шага',ok:true});
  const plan=encode('PLAN',{title:'Проверка',finished:true,steps:[{label:'Прочитать страницу',status:'done'}]});
  const raw=[tool,plan,'**Ответ**','__SCHAI_PLAN__:broken'].map((content,seq)=>({role:'assistant',content,seq}));
  const {messages}=displayChat({messages:raw});
  assert.equal(messages[0].parts.length,0);
  assert.equal(messages[1].parts[0].steps[0].label,'Прочитать страницу');
  assert.equal(messages[2].parts[0].text,'**Ответ**');
  assert.equal(messages[3].parts[0].type,'card');
  assert(!JSON.stringify(messages).includes('__SCHAI_'));
  assert(!JSON.stringify(messages).includes('Данные шага'));
  assert.equal(cloudHistory(raw)[0].content,'Данные шага');
  assert.equal(raw[0].content,tool);
  assert.equal(displayChat({messages:[{role:'user',content:tool}]}).messages[0].parts[0].text,tool);
});
