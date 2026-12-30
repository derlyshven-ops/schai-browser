'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { extractFile } = require('@electron/asar');


// Two windows share a PID, process name and field labels. Only a fresh ref
// from the intended window may change its value.
async function testTwoWindows(run, consentCount) {
  const child = spawn(path.resolve('build/SchaiFixture.exe'), ['dual'], { stdio: 'ignore' });
  const ctx = {};
  try {
    let windows = [];
    for (let i = 0; i < 30 && windows.length < 2; i++) {
      await sleep(250);
      windows = (await run('win_apps', {}, ctx)).apps.filter(w => w.pid === child.pid);
    }
    assert.equal(windows.length, 2);
    assert.notEqual(windows[0].windowId, windows[1].windowId);
    const snapshot = async ({ windowId }) => {
      const view = await run('win_snapshot', { windowId }, ctx);
      assert.equal(view.pid, child.pid);
      assert.equal(view.windowId, windowId);
      const edit = view.nodes.find(n => n.label === 'Message' && n.actions.includes('set_text'));
      assert(edit, 'Missing editable Message field');
      return { windowId, ...edit };
    };
    const prompts = consentCount();
    const initial = [];
    for (const window of windows) initial.push(await snapshot(window));
    const target = initial.find(n => n.value === 'Заказ А-702');
    const other = initial.find(n => n.value === 'Заказ Б-401');
    assert(target && other);
    await assert.rejects(run('win_action', { ref: initial[0].ref, action: 'set_text', text: 'stale' }, ctx), /ref/);
    const fresh = await snapshot(target);
    assert.equal(fresh.value, target.value);
    const changed = await run('win_action', { ref: fresh.ref, action: 'set_text', text: 'Заказ А-702 принят' }, ctx);
    assert.equal(changed.windowId, target.windowId);
    assert.equal(changed.pid, child.pid);
    assert.equal(changed.verificationRequired, true);
    const otherView = await run('win_snapshot', { windowId: other.windowId }, ctx);
    assert.equal(otherView.textVerification, undefined);
    const verified = await run('win_snapshot', { windowId: target.windowId }, ctx);
    assert.deepEqual(verified.textVerification, { status: 'matched', label: 'Message' });
    assert.equal((await snapshot(target)).value, 'Заказ А-702 принят');
    assert.equal((await snapshot(other)).value, 'Заказ Б-401');
    assert.equal(consentCount() - prompts, 3);
    console.log('PASS two Windows with one PID: independent consent, stale ref rejected, only target changed');
  } finally {
    child.kill();
  }
}

async function test() {
  const resources = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve('build');
  const binary = 'schai-windows-ui.exe';
  if (process.argv[2]) {
    assert(fs.readFileSync(path.join(resources, binary)).equals(fs.readFileSync('build/' + binary)));
    for (const file of ['agent/windows-ui.js', 'agent/tools.js', 'agent/tool-profiles.js']) {
      const relative = path.join('electron', file);
      assert(extractFile(path.join(resources, 'app.asar'), relative).equals(fs.readFileSync(relative)));
    }
  }
  // Exercise the production transport and permission boundaries with a controlled dialog response.
  process.resourcesPath = resources;
  require.cache[require.resolve('electron')] = { loaded: true, exports: { app: { isPackaged:true } } };
  let allow = false, prompts = 0;
  require.cache[require.resolve('../electron/agent/permissions')] = {
    loaded:true, exports: { askPermission: async (_, options) => {
      assert(options.dangerous && !options.remember);
      prompts++;
      return allow;
    } },
  };
  const { runWindowsUi: run } = require('../electron/agent/windows-ui');
  const { isToolAllowed } = require('../electron/agent/tool-profiles');
  for (const tool of ['win_apps', 'win_snapshot', 'win_action', 'app_control']) assert(isToolAllowed('system', tool));
  assert(!isToolAllowed('system', 'mac_action'));
  const child = spawn(path.resolve('build/SchaiFixture.exe'), [], { stdio:'ignore' });
  const ctx = {};
  try {
    let app;
    for (let i = 0; i < 20 && !app; i++) {
      await sleep(300);
      app = (await run('win_apps', {}, ctx)).apps.find(w => w.pid === child.pid);
    }
    assert(app, 'Missing fixture');
    await assert.rejects(run('app_control',{action:'force_quit',app:app.name,windowId:app.windowId},ctx),/зависание/);
    let { windowId } = app;
    const snapshot = () => run('win_snapshot', { windowId }, ctx);
    const act = (ref, action, text) => run('win_action', { ref, action, text }, ctx);
    await assert.rejects(snapshot(), /запретил/);
    await assert.rejects(snapshot(), /запрещён/);
    delete ctx.windowsUi;
    const relist = async () => {
      windowId = (await run('win_apps', {}, ctx)).apps.find(w => w.pid === child.pid).windowId;
    };
    await relist();
    allow = true;
    let view = await snapshot();
    assert.equal(prompts, 2);
    assert(!/Hidden field|DO-NOT-READ/.test(JSON.stringify(view)));
    const find = action => {
      const node = view.nodes.find(n => n.actions.includes(action) && (action !== 'press' || n.label === 'Apply'));
      assert(node, 'Missing ' + action + ' in ' + JSON.stringify(view.nodes.map(n => [n.role,n.label,n.actions])));
      return node.ref;
    };
    const stale = find('set_text');
    allow = false;
    await assert.rejects(act(stale, 'set_text', 'denied'), /запретил/);
    allow = true;
    await assert.rejects(act(stale, 'set_text', 'stale'), /запрещён/);
    delete ctx.windowsUi;
    await relist();
    await assert.rejects(act(stale, 'set_text', 'stale'), /ref/);
    view = await snapshot();
    assert(view.nodes.some(n => n.value === 'initial'));
    const edit = find('set_text');
    await act(edit, 'set_text', 'Привет 42');
    await assert.rejects(act(edit, 'set_text', 'repeat'), /ref/);
    view = await snapshot();
    assert(view.nodes.some(n => n.value === 'Привет 42'));
    await act(find('press'), 'press');
    await sleep(250);
    view = await snapshot();
    assert(view.nodes.some(n => n.label === 'Applied Привет 42'));
    await act(find('show_menu'), 'show_menu');
    await sleep(250);
    view = await snapshot();
    assert(view.nodes.some(n => n.label === 'Expanded'));
    const old = find('set_text');
    const result = await run('app_control', { action:'quit', app:app.name, windowId }, ctx);
    assert(!result.running);
    await assert.rejects(act(old, 'set_text', 'closed'), /ref/);
    await assert.rejects(snapshot(), /изменились/);
    assert.equal((await run('app_control', { app:'cmd' }, ctx)).found, false);
    const launched = await run('app_control', { action: 'start', app: 'Блокнот' }, ctx);
    assert(launched.found && launched.started);
    await sleep(600);
    const notepad = (await run('win_apps', {}, ctx)).apps.find(w => w.pid === launched.pid);
    assert(notepad, 'Missing Notepad window');
    const restarted = await run('app_control', { action:'restart', app:notepad.name, windowId:notepad.windowId }, ctx);
    assert(restarted.started && restarted.pid !== launched.pid);
    await sleep(600);
    const again = (await run('win_apps', {}, ctx)).apps.find(w => w.pid === restarted.pid);
    assert(again, 'Missing restarted Notepad');
    await run('app_control', { action:'quit', app:again.name, windowId:again.windowId }, ctx);
    const hung = spawn(path.resolve('build/SchaiFixture.exe'), ['hang'], {stdio:'ignore'});
    try {
      const stats=await require('../electron/agent/resources').monitor();
      assert(stats.rows.some(r=>r.pid===hung.pid && r.mb>0));
      let target;
      for (let i=0;i<24 && !target?.hung;i++) {
        await sleep(600);
        target = (await run('win_apps',{},ctx)).apps.find(w=>w.pid===hung.pid);
      }
      assert(target?.hung,'Missing hung fixture');
      const end=await run('app_control',{action:'force_quit',app:target.name,windowId:target.windowId},ctx);
      assert(end.exited);
      console.log('PASS process stats and confirmed termination of hung test window');
    } finally {hung.kill();}
    console.log('PASS start and restart Notepad');
    console.log('PASS Windows UI Automation: window, consent, password exclusion, Unicode, button, menu, stale refs, quit');
  } finally { child.kill(); }
  await testTwoWindows(run, () => prompts);
}
test().catch(e => { console.error(e); process.exitCode = 1; });
