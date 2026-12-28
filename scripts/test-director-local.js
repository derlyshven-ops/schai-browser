'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { PAGE_URL, CHANNELS, LIMITS, isDirectorRoute, directorLaunchTarget,
  normalizeProject, trustedDirectorSender } = require('../electron/director/contract');
const { createDirectorService, supportedVersion, blenderCandidates, validMp4,
  childEnvironment, MAX_BYTES } = require('../electron/director/service');

const SCRIPT = '/trusted/director-scene.py';
const scene = () => ({ version: 1, duration: 2, fps: 24,
  keys: [{ time: 0, pose: Object.fromEntries(Object.keys(LIMITS).map(key => [key, 0])) }] });
const frame = () => {
  const sender = new EventEmitter();
  sender.mainFrame = { url: PAGE_URL };
  sender.getURL = () => sender.mainFrame.url;
  sender.isDestroyed = () => false;
  const event = { sender, senderFrame: sender.mainFrame };
  const tab = { id: 'one', view: { webContents: sender } };
  return { sender, event, tab };
};
function atom(type, content) {
  let data = Buffer.alloc(8 + content.length);
  data.writeUInt32BE(data.length);
  data.write(type, 4); content.copy(data, 8);
  return data;
}
const mp4 = Buffer.concat([atom('ftyp', Buffer.alloc(12)), atom('mdat', Buffer.from('data')), atom('moov', Buffer.from('meta'))]);

test('Director route and OS deep link accept only one exact trusted route', () => {
  assert.ok(isDirectorRoute(PAGE_URL));
  for (const url of [
    'https://evil.invalid/persona-gpt?studio=director', 'https://dev.schai.ru/persona-gpt?studio=director',
    'https://www.schai.ru/persona-gpt?studio=director','http://schai.ru/persona-gpt?studio=director',
    'https://schai.ru.evil.invalid/persona-gpt?studio=director','https://schai.ru:8443/persona-gpt?studio=director',
    'https://user@schai.ru/persona-gpt?studio=director','https://schai.ru/persona-gpt',
    'https://schai.ru/persona-gpt?studio=director&next=/','https://schai.ru/persona-gpt?studio=director&studio=video',
    'https://schai.ru/persona-gpt?studio=director#other','about:blank',
  ]) assert.ok(!isDirectorRoute(url), url);
  assert.equal(directorLaunchTarget('schai://director'), PAGE_URL);
  assert.equal(directorLaunchTarget('schai://director?url=x'), 'schai://director?url=x');
  assert.equal(directorLaunchTarget('schai://agent'),'schai://agent');
});
test('top-level normal owned tab required; reject iframe, shell, private/masked and absent frame', () => {
  const { sender,event,tab } = frame();
  assert.ok(trustedDirectorSender(event, tab, 'one', true));
  assert.ok(!trustedDirectorSender(event, tab, 'two', true));
  assert.ok(!trustedDirectorSender(event, null, 'one'));
  assert.ok(!trustedDirectorSender({ sender }, tab, 'one'));
  assert.ok(!trustedDirectorSender({ sender, senderFrame: { url: PAGE_URL } }, tab, 'one'));
  for (const k of ['isIncognito','isMask','isNtp','isSystemAgent']) {
    assert.ok(!trustedDirectorSender(event, { ...tab, [k]: true }, 'one'), k);
  }
  sender.mainFrame.url = 'https://schai.ru/messages';
  assert.ok(!trustedDirectorSender(event, tab, 'one'));
});
test('fixed finite schema rejects unexpected fields, paths, script and non-finite numbers', () => {
  assert.deepEqual(normalizeProject(scene()), scene());
  const invalid = [
    { ...scene(), path: '../other' },
    { ...scene(), script: 'user input' },
    { ...scene(), duration: Infinity },
    { ...scene(), duration: 11 },
    { ...scene(), fps: 24.001 },
    { ...scene(), keys: Array.from({length:61},(_,i)=>({ ...scene().keys[0], time: i/60 })) },
    { ...scene(), keys: [scene().keys[0], scene().keys[0]] },
    { ...scene(), keys: [{ ...scene().keys[0], path:'../other' }] },
    { ...scene(), keys: [{ ...scene().keys[0], pose: { ...scene().keys[0].pose, headYaw:'1' } }] },
    { ...scene(), keys: [{ ...scene().keys[0], pose: { ...scene().keys[0].pose, headYaw:66 } }] },
    { ...scene(), keys: [{ ...scene().keys[0], pose: { ...scene().keys[0].pose, blink:NaN } }] },
  ];
  invalid.forEach(x=>assert.equal(normalizeProject(x),null));
});
test('fixed platform install locations, supported versions and bounded MP4', () => {
  assert.equal(blenderCandidates('darwin')[0], '/Applications/Blender.app/Contents/MacOS/Blender');
  assert.equal(blenderCandidates('win32', { ProgramFiles:'C:\\Program Files' })[0], 'C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe');
  assert.deepEqual(blenderCandidates('linux'), []);
  ['Blender 4.3.2','Blender 4.5.17\n'].forEach(s=>assert.ok(supportedVersion(s)));
  ['Blender 4.2.0','Blender 5.2.5','Blender 4.10.1','garbage'].forEach(s=>assert.ok(!supportedVersion(s)));
  assert.ok(validMp4(mp4));
  assert.ok(!validMp4(Buffer.from('not an MP4')));
  assert.ok(!validMp4(Buffer.concat([mp4, Buffer.from([1])])));
  assert.ok(!validMp4(atom('ftyp',Buffer.alloc(30))));
  assert.ok(!validMp4(Buffer.alloc(MAX_BYTES+1)));
  const env = childEnvironment('/private-job', 'darwin');
  assert.equal(env.HOME, '/private-job');
  assert.equal(env.BLENDER_USER_CONFIG, '/private-job');
  assert.ok(!('FAL_KEY' in env)); assert.ok(!('PYTHONPATH' in env));
});

async function fixture(t, opts={}) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(),'director-test-'));
  t.after(()=>fsp.rm(tmp,{recursive:true,force:true}));
  const identity = frame();
  const calls = [];
  let renderStartedResolve;
  const renderStarted = new Promise(r=>{renderStartedResolve=r;});
  const spawnProcess = (exe, args, settings) => {
    calls.push({exe,args,settings});
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { child.killed = true; setImmediate(()=>child.emit('close',null,'SIGKILL')); return true; };
    if (args[0] === '--version') {
      setImmediate(()=>{child.stdout.write(opts.version || 'Blender 4.5.17\n'); child.emit('close',0);});
    } else {
      renderStartedResolve();
      if (opts.waitForever) return child;
      setImmediate(()=>{ fs.writeFileSync(args.at(-1), opts.invalidOutput ? Buffer.from('not mp4') : mp4); child.emit('close',0);});
    }
    return child;
  };
  const service=createDirectorService({
    platform: opts.platform || 'darwin', scriptPath:SCRIPT, tempRoot:tmp,
    findBlender:()=>opts.missing ? null : '/fixed/blender',
    authorize:(event,active)=>trustedDirectorSender(event, identity.tab, 'one', active),
    confirm:opts.confirm || (async()=>true), spawnProcess, timeoutMs:opts.timeout || 200,
    checkMs:5,
  });
  return { tmp, calls, service, identity, renderStarted };
}
test('native run uses fixed executable and argv, own paths, cleanup and output bytes', async t=>{
  const {tmp,calls,service,identity}=await fixture(t);
  const reply = await service.render(identity.event, scene());
  assert.equal(reply.ok,true);
  assert.equal(reply.mime,'video/mp4');
  assert.equal(reply.filename,'schai-director.mp4');
  assert.deepEqual(Buffer.from(reply.video),mp4);
  assert.equal(reply.byteLength,mp4.length);
  assert.equal(calls.length,2);
  const run=calls[1];
  assert.equal(run.exe,'/fixed/blender'); assert.equal(run.settings.shell,false);
  assert.deepEqual(run.args.slice(0,11), ['--background','--factory-startup','--disable-autoexec','--threads','2','--python-exit-code','1','--python',SCRIPT,'--',path.join(run.settings.cwd,'scene.json')]);
  assert.equal(run.args.at(-1),path.join(run.settings.cwd,'preview.mp4'));
  assert.deepEqual(await fsp.readdir(tmp),[]);
  assert.ok(!service.hasActive());
});
test('unavailable/unsupported or native cancellation never spawns', async t=>{
  const a=await fixture(t,{missing:true});
  assert.equal(a.service.capability().available,false);
  assert.equal((await a.service.render(a.identity.event,scene())).code,'blender-not-installed');
  assert.equal(a.calls.length,0);
  const b=await fixture(t,{platform:'linux'});
  assert.equal(b.service.capability().reason,'unsupported-platform');
  assert.equal((await b.service.render(b.identity.event,scene())).code,'unsupported-platform');
  const c=await fixture(t,{confirm:async()=>false});
  assert.equal((await c.service.render(c.identity.event,scene())).code,'cancelled');
  assert.equal(c.calls.length,0);
});
test('incompatible Blender or invalid output fail and clean up', async t=>{
  const a=await fixture(t,{version:'Blender 5.2.0'});
  assert.equal((await a.service.render(a.identity.event,scene())).code,'incompatible-blender');
  assert.equal(a.calls.length,1);
  assert.deepEqual(await fsp.readdir(a.tmp),[]);
  const b=await fixture(t,{invalidOutput:true});
  assert.equal((await b.service.render(b.identity.event,scene())).code,'bad-output');
  assert.deepEqual(await fsp.readdir(b.tmp),[]);
});
test('one job, only owning frame can cancel; hung render terminates and clears directory',async t=>{
  const a=await fixture(t,{waitForever:true});
  const wait=a.service.render(a.identity.event,scene());
  await a.renderStarted;
  assert.equal((await a.service.render(a.identity.event,scene())).code,'busy');
  assert.equal(a.service.cancel(frame().event).ok,false);
  assert.equal(a.service.cancel(a.identity.event).ok,true);
  assert.equal((await wait).code,'cancelled');
  assert.deepEqual(await fsp.readdir(a.tmp),[]);
  const b=await fixture(t,{waitForever:true,timeout:30});
  assert.equal((await b.service.render(b.identity.event,scene())).code,'timeout');
  assert.deepEqual(await fsp.readdir(b.tmp),[]);
});
test('navigation cancels local render and blocks results from stale route', async t=>{
  const a=await fixture(t,{waitForever:true});
  const wait=a.service.render(a.identity.event,scene());
  await a.renderStarted;
  a.identity.sender.mainFrame.url='https://schai.ru/messages';
  a.identity.sender.emit('did-navigate-in-page');
  assert.equal((await wait).code,'wrong-page');
  assert.deepEqual(await fsp.readdir(a.tmp),[]);
});
test('closing browser aborts pending confirmation, no process or temp data', async t=>{
  const a=await fixture(t,{confirm:(_,signal)=>new Promise(r=>signal.addEventListener('abort',()=>r(false),{once:true}))});
  const wait=a.service.render(a.identity.event,scene());
  await a.service.shutdown();
  assert.equal((await wait).code,'cancelled');
  assert.equal(a.calls.length,0);
  assert.deepEqual(await fsp.readdir(a.tmp),[]);
});

test('Director launcher reuses only a live ordinary editor at the exact URL', () => {
  const {findDirectorTab} = require('../electron/director/contract');
  const tab = (url, state = {}) => ({id: 'director', view:{webContents:{
    getURL:()=>url, isDestroyed:()=>false, isCrashed:()=>false, ...state,
  }}});
  const editor=tab(PAGE_URL);
  editor.directorDocumentId=editor.view.webContents.id=1;
  const ignored=[null,{},tab(PAGE_URL+'&extra=1'),tab(PAGE_URL+'#panel'),tab('https://schai.ru/persona-gpt'),
    tab('https://example.com/persona-gpt?studio=director'),tab(PAGE_URL,{isCrashed:()=>true}),
    tab(PAGE_URL,{isDestroyed:()=>true}),
    ...['isMask','isIncognito','isSystemAgent','isMessages','isNtp'].map(key=>({...editor,[key]:true}))];
  assert.equal(findDirectorTab(ignored.values()),null);
  assert.equal(findDirectorTab([...ignored,editor].values()),editor);
});

test('packaged Director resolves only a fixed runtime for each target without external fallback', async t => {
  const { locateBlender } = require('../electron/director/service');
  const root = fs.realpathSync(await fsp.mkdtemp(path.join(os.tmpdir(), 'schai-runtime-')));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  for (const [platform, arch, exe] of [
    ['darwin', 'arm64', 'Blender.app/Contents/MacOS/Blender'],
    ['darwin', 'x64', 'Blender-x64.app/Contents/MacOS/Blender'],
    ['win32', 'x64', 'Blender/blender.exe'],
  ]) {
    assert.equal(locateBlender(platform, root, arch), null);
    const file = path.join(root, 'director', exe);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, 'fixture', { mode: 0o755 });
    assert.equal(locateBlender(platform, root, arch), file);
    if (process.platform !== 'win32') {
      await fsp.rename(file, file + '.old');
      await fsp.symlink(file + '.old', file);
      assert.equal(locateBlender(platform, root, arch), null);
    }
  }
  assert.equal(locateBlender('linux', root), null);
});

test('one Director entry stays in the rail, handles double clicks and recovers after errors', async () => {
  const renderer = path.resolve(__dirname, '../renderer');
  const html = fs.readFileSync(path.join(renderer, 'system-agent.html'), 'utf8');
  assert.equal((html.match(/<button[^>]*data-director-open/g) || []).length, 1);
  assert(html.indexOf('director-entry') < html.indexOf('id="clientsOpen"'));
  const buttons = Array.from({ length: 1 }, () => ({
    addEventListener(name, fn) { assert.equal(name, 'click'); this.click = fn; }
  }));
  const js = fs.readFileSync(path.join(renderer, 'system-agent.js'), 'utf8');
  let calls = 0;
  let reject;
  const messages = [];
  require('node:vm').runInNewContext(js.slice(js.indexOf('const directorButton ='),
    js.indexOf("document.getElementById('openWebGptBtn').addEventListener")), {
    document: { querySelector: selector => selector === '[data-director-open]' ? buttons[0] : null },
    window: { schaiSystem: { openDirector: () => ++calls === 1 ?
      new Promise((resolve, fail) => { reject = fail; }) : Promise.resolve({ ok: true }) } },
    appendStatus: message => messages.push(message),
  });
  const first = buttons[0].click();
  assert(buttons.every(button => button.disabled));
  await buttons[0].click();
  assert.equal(calls, 1);
  reject(Error('fixture'));
  await first;
  assert.match(messages[0], /fixture/);
  assert(buttons.every(button => !button.disabled));
  await buttons[0].click();
  assert.equal(calls, 2);
  assert(buttons.every(button => !button.disabled));
});

test('Director IPC coalesces launches, asks before leaving Auto-Mask and reuses a loading tab', async () => {
  const main = fs.readFileSync(path.resolve(__dirname, '../electron/main.js'), 'utf8');
  const tabs = new Map();
  let handler, switched, consent = 0, prompts = 0, created = 0, mask = true;
  const context = {
    DIRECTOR_PAGE: PAGE_URL, findDirectorTab: require('../electron/director/contract').findDirectorTab,
    ipcMain: { handle: (_channel, fn) => { handler = fn; } }, tabs, mainWindow: {},
    dialog: { showMessageBox: async (_win, options) => {
      assert.equal(options.defaultId, 0); prompts++; return { response: consent };
    } },
    userData: () => 'fixture', loadConfig: () => ({ mask }), urlNeedsAutoMask: (_, m) => m,
    switchTab: id => { switched = id; },
    createTab: async (url, opts) => {
      assert.equal(url, PAGE_URL);
      assert.equal(opts.skipAutoMask, true);
      assert.equal(opts.activate, true);
      const id = 'editor-' + ++created;
      tabs.set(id, { id, url, directorStarting: true, view: { webContents: {
        getURL: () => '', isDestroyed: () => false, isCrashed: () => false,
      } } });
      return id;
    },
  };
  require('node:vm').runInNewContext(main.slice(main.indexOf('let directorOpening ='),
    main.indexOf('function queueOrOpenTargets(')) +
    main.slice(main.indexOf("ipcMain.handle('schai:system-open-browser'"),
      main.indexOf("ipcMain.handle('schai:system-conversations'")), context);
  const open = () => handler({}, { url: PAGE_URL });
  assert.equal((await open()).ok, false);
  assert.equal(created, 0);
  consent = 1;
  const [first, second] = await Promise.all([open(), open()]);
  assert.equal(first.tabId, second.tabId);
  assert.equal(created, 1);
  assert.equal(prompts, 2);
  assert.equal((await open()).tabId, first.tabId);
  assert.equal(switched, first.tabId);
  mask = false;
  tabs.get(first.tabId).directorFailed = true;
  const next = await open();
  assert.equal(created, 2);
  tabs.get(next.tabId).pendingUrl = 'https://other.invalid';
  const afterNavigation = await open();
  assert.equal(created, 3);
  tabs.delete(afterNavigation.tabId);
  await open();
  assert.equal(created, 4);
  assert.equal(prompts, 2);
});

test('restored Director reuses the same tab before guard, during load and after commit', async () => {
  const main = fs.readFileSync(path.resolve(__dirname, '../electron/main.js'), 'utf8');
  const slice = (from, to) => main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));
  const source = slice('let directorOpening =', 'function queueOrOpenTargets(') +
    slice('async function createTab(', 'async function refreshMaskTabs(') +
    slice('function ensureTabView(', 'function closeTab(');
  for (const scenario of ['success', 'denied', 'failed']) {
    const tabs = new Map();
    const noop = () => {};
    let releaseGuard, commit, url = '', loads = 0;
    const wc = { id: 9, isCrashed: () => false, isDestroyed: () => false, getURL: () => url,
      loadURL: async dest => {
        loads++;
        await new Promise(resolve => { commit = resolve; });
        if (scenario === 'failed') throw Error('fixture');
        url = dest;
        tabs.get(id).directorDocumentId = wc.id;
      } };
    const ctx = {
      DIRECTOR_PAGE: PAGE_URL, findDirectorTab: require('../electron/director/contract').findDirectorTab,
      tabSeq: 1, tabs, activeTabId: null, devtoolsOpen: false, htmlFullscreenTabId: null,
      userData: noop, loadConfig: () => ({}), urlNeedsAutoMask: () => false,
      isYandexAccountSyncUrl: noop, isSilentOAuthUrl: noop, isAuthMaskExemptUrl: noop,
      extensionHostAccess: { isClaudeOAuthUrl: noop }, tabIsCollapsed: noop, setTimeout: noop,
      mainWindow: { isDestroyed: () => false, contentView: { addChildView: noop } },
      layout: noop, emitState: noop, persistOpenTabs: noop, attachTabEvents: noop,
      rememberAgentPageTab: noop, makeTabView: () => ({ webContents: wc }),
      liveWebContents: tab => tab.view.webContents,
      guardNavigation: () => new Promise(resolve => { releaseGuard = resolve; }),
    };
    require('node:vm').runInNewContext(source, ctx);
    const id = await ctx.createTab(PAGE_URL, { deferLoad: true, activate: false });
    assert.equal(await ctx.openDirectorTab(), id);
    assert.equal(ctx.activeTabId, id);
    assert.equal(await ctx.openDirectorTab(), id);
    releaseGuard({ ok: scenario !== 'denied' });
    await new Promise(resolve => setImmediate(resolve));
    if (scenario !== 'denied') {
      assert.equal(await ctx.openDirectorTab(), id);
      commit();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(loads, scenario === 'denied' ? 0 : 1);
    assert.equal(tabs.size, 1);
    assert.equal(tabs.get(id).directorStarting, false);
    if (scenario === 'success') assert.equal(await ctx.openDirectorTab(), id);
    else assert.equal(ctx.findDirectorTab(tabs.values()), null);
  }
});

test('last active live Director takes priority over earlier restored and loading editors', () => {
  const { findDirectorTab } = require('../electron/director/contract');
  const editor = (id, lastActivation, url = PAGE_URL) => ({ id, lastActivation, url: PAGE_URL,
    view: { webContents: { isDestroyed: () => false, isCrashed: () => false, getURL: () => url } } });
  const cold = { id: 'one', url: PAGE_URL, deferredUrl: PAGE_URL, lastActivation: 10 };
  const loading = { ...editor('two', 20, ''), directorStarting: true };
  const a = editor('three', 5);
  const b = editor('four', 6);
  a.directorDocumentId = a.view.webContents.id = 3;
  b.directorDocumentId = b.view.webContents.id = 4;
  const sameDocument = editor('spa', 50);
  assert.equal(findDirectorTab([sameDocument]), null);
  assert.equal(findDirectorTab([sameDocument, b]), b);
  sameDocument.view.webContents.id = 5;
  sameDocument.directorDocumentId = a.view.webContents.id;
  assert.equal(findDirectorTab([sameDocument]), null);
  assert.equal(findDirectorTab([cold, loading, a, b]), b);
  a.lastActivation = 7;
  assert.equal(findDirectorTab([cold, loading, a, b]), a);
  assert.equal(findDirectorTab([cold, loading]), loading);
  assert.equal(findDirectorTab([{ ...cold, isMask: true }, { ...b, _closing: true }]), null);
});

test('a failed HTTP document is skipped on retry and cold deep links wait for the restored scene', async () => {
  const main = fs.readFileSync(path.resolve(__dirname, '../electron/main.js'), 'utf8');
  const vm = require('node:vm');
  const slice = (a, b) => main.slice(main.indexOf(a), main.indexOf(b, main.indexOf(a)));
  let activated;
  const tabs = new Map();
  const ctx = {
    tabs, pendingOpenTargets: [], sessionTabsReady: false, DIRECTOR_PAGE: PAGE_URL, directorLaunchTarget,
    findDirectorTab: require('../electron/director/contract').findDirectorTab,
    mainWindow: { isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {} },
    switchTab: id => { activated = id; },
    loadConfig: () => ({}), userData() {}, urlNeedsAutoMask: () => false,
    createTab: async () => 'retry',
  };
  const queue = slice('function queueOrOpenTargets(targets)', '\n}') + '\n}';
  const flush = slice('function flushPendingOpenTargets()', '\n}') + '\n}';
  vm.runInNewContext(slice('let directorOpening =', 'function queueOrOpenTargets(') + queue + flush, ctx);
  ctx.queueOrOpenTargets(['schai://director', PAGE_URL]);
  assert.equal(ctx.pendingOpenTargets.length, 1);
  const wc = { id: 42, isDestroyed: () => false, isCrashed: () => false, getURL: () => PAGE_URL };
  const tab = { id: 'scene', url: PAGE_URL, view: { webContents: wc } };
  tabs.set(tab.id, tab);
  const navigate = vm.runInNewContext('(event, url, status) => {' +
    slice('// Only a successful full document load', '    try {') + '}', { wc, tab, isDirectorRoute });
  navigate({}, PAGE_URL, 200);
  vm.runInNewContext(slice('sessionTabsReady = true;', '    persistOpenTabs();'), ctx);
  assert.equal(activated, tab.id);
  assert.equal(ctx.pendingOpenTargets.length, 0);
  await new Promise(resolve => setImmediate(resolve));
  navigate({}, PAGE_URL, 503);
  assert.equal(await ctx.openDirectorTab(), 'retry');
  navigate({ url: PAGE_URL, httpResponseCode: 200 });
  assert.equal(await ctx.openDirectorTab(), tab.id);
});
