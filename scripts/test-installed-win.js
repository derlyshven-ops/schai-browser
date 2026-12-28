'use strict';

// Exercise a clean installation in an isolated Windows CI profile.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createServer } = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { extractFile } = require('@electron/asar');
const { version } = require('../package.json');

async function test() {
  const exe = path.resolve(process.argv[2]);
  const resources = path.join(path.dirname(exe), 'resources');
  const archive = path.join(resources, 'app.asar');
  assert.equal(JSON.parse(extractFile(archive, 'package.json')).version, version);
  assert(fs.readFileSync(path.join(resources, 'update-public-key.pem')).equals(fs.readFileSync('build/update-public-key.pem')));
  for (const name of ['main.js', 'agent/cloud-chats.js', 'browser/agent-tabs.js', 'agent/external-provider.js']) {
    assert(extractFile(archive, path.join('electron', name)).length > 0);
  }
  require('node:child_process').execFileSync(exe, [
    path.resolve('scripts/test-trusted-certificates.js'),
    path.join(archive, 'electron', 'trusted-certificates.js'),
  ], {env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit',timeout:30000});
  const pdf = path.resolve('scripts/nightly/fixtures/cyrillic.pdf');
  const pdfProbe = [
    "const reader=require(process.argv[1]);",
    "reader.readDocumentFile(process.argv[2]).then(r=>{",
    "if (r.pdfjsError || !/Ромашка/.test(r.text) || !/Казань/.test(r.text)) throw Error(r.pdfjsError || 'PDF text mismatch');",
    "console.log('PASS packaged Cyrillic PDF');process.exit(0);",
    "}).catch(e=>{console.error(e);process.exit(1)})"
  ].join(' ');
  require('node:child_process').execFileSync(exe, ['-e',pdfProbe,path.join(archive,'electron','agent','document-reader.js'),pdf],
    {env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit',timeout:30000});
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Schai-Windows-test-'));
  fs.writeFileSync(path.join(root, 'schai-config.json'), JSON.stringify({
    workspace:root, autoUpdate: false, importOnboardingSeen: true, bundledClaudeSeeded: true, bundledVpnSeeded: true, osNotifyPrimed: true,
  }));
  // A loopback test model drives the real installed agent, including the fresh-ref round trips.
  let fixture, windowId, failure, completed = false, step = 0;
  const sequence = [
    () => ['win_apps'],
    r => {
      windowId = r.apps.find(w => w.pid === fixture.pid).windowId;
      return ['win_snapshot', { windowId }];
    },
    r => {
      assert(!JSON.stringify(r).includes('DO-NOT-READ'));
      return ['win_action', { action: 'set_text', text: 'Schai 321', ref: r.nodes.find(n => n.actions.includes('set_text')).ref }];
    },
    () => ['win_snapshot', { windowId }],
    r => {
      assert(r.nodes.some(n => n.value === 'Schai 321'));
      return ['win_action', { action: 'press', ref: r.nodes.find(n => n.label === 'Apply').ref }];
    },
    () => ['win_snapshot', { windowId }],
    r => {
      assert(r.nodes.some(n => n.label === 'Applied Schai 321'));
      completed = true;
    },
  ];
  const action=require('./page-actions-fixture').createScenario();
  let testingActions=false;
  const server = createServer(async (req, res) => {
    if(req.url==='/form')return res.end(action.html);
    if(req.url==='/popup')return res.end(action.popup);
    if (req.url === '/console') return res.end(require('./browser-flow-fixture').html);
    if (req.method === 'GET') return res.end('<title>Schai local test</title><h1>Device 42</h1>');
    try {
      assert.equal(req.headers.authorization, 'Bearer test-local-only');
      let body = '';
      for await (const data of req) body += data;
      const { tools, messages, model } = JSON.parse(body);
      if (model==='page-test') {
        const content=testingActions?action.reply(messages):require('./browser-flow-fixture').respond(messages);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}));
      }
      const last = messages.at(-1);
      const names = tools.map(t => t.function.name);
      const check = names.includes('connection_check');
      if (!check) {
        assert(names.includes('win_action') && names.includes('app_control') && !names.includes('mac_action'));
      }
      const call = check ? (last.role === 'tool' ? null : ['connection_check'])
        : sequence[step++]?.(last.role === 'tool' ? JSON.parse(last.content) : null);
      const message = { role: 'assistant', content: call ? null : 'OK' };
      if (call) message.tool_calls = [{ id: 'test' + step, type: 'function', function: {
        name: call[0], arguments: JSON.stringify(call[1] || {}),
      } }];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message, finish_reason: call ? 'tool_calls' : 'stop' }] }));
    } catch (error) {
      failure = error;
      res.writeHead(400).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = 'http://127.0.0.1:' + server.address().port + '/fixture';
  const portProbe = require('node:net').createServer();
  await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const child = spawn(exe, ['--user-data-dir=' + root, '--remote-debugging-port=' + port, '--disable-gpu'], {
    env: { ...process.env, SCHAI_E2E: '1', SCHAI_AUTO_ALLOW: '1' }, stdio: 'inherit',
  });
  const sockets = [];
  async function page(suffix) {
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw Error('Early browser exit ' + child.exitCode);
      await sleep(400);
      const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json()).catch(() => []);
      const target = pages.find(p => p.url.endsWith(suffix));
      if (!target) continue;
      const ws = new WebSocket(target.webSocketDebuggerUrl);
      sockets.push(ws);
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      let id = 0;
      return expression => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Timeout ' + suffix)), 65000);
        ws.onmessage = e => {
          const reply = JSON.parse(e.data);
          if (reply.id !== id) return;
          clearTimeout(timer);
          if (reply.error || reply.result?.exceptionDetails) reject(Error('Page test failed ' + JSON.stringify(reply.error || reply.result.exceptionDetails)));
          else resolve(reply.result.result.value);
        };
        ws.send(JSON.stringify({ id: ++id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });
    }
    throw Error('Page failed to open ' + suffix);
  }
  try {
    const shell = await page('/renderer/index.html');
    console.log('Windows browser shell loaded');
    await shell('window.schai.createTab(' + JSON.stringify(address) + ')');
    const tab = await page('/fixture');
    const fixtureHeading = 'document.querySelector("h1")?.textContent ?? ""';
    for (let i = 0; i < 80 && !(await tab(fixtureHeading)); i++) await sleep(100);
    assert.equal(await tab(fixtureHeading), 'Device 42', 'The fixture document finished rendering');
    await shell('window.schai.bookmarksAdd(' + JSON.stringify({ title: 'Windows bookmark fixture', url: address }) + ')');
    const bookmarkButtonReady = 'document.getElementById("bookmarksSearchBtn")?.disabled === false';
    for (let i = 0; i < 80 && !(await shell(bookmarkButtonReady)); i++) await sleep(100);
    assert(await shell(bookmarkButtonReady), 'Bookmark controls are initialized');
    const openBookmarks = `(() => {
      document.getElementById('bookmarksSearchBtn').click();
      return !document.getElementById('bookmarksModal').classList.contains('hidden');
    })()`;
    const closeBookmarks = 'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))';
    assert(await shell(openBookmarks), 'Bookmark search dialog opens before loading the list');
    await shell(closeBookmarks);
    assert(await shell('document.getElementById("bookmarksModal").classList.contains("hidden")'));
    assert(await shell(openBookmarks), 'Bookmark search opens again after dismissal');
    assert.equal(await shell('document.getElementById("firstVisit").open'),false,'Existing profiles skip first visit');
    const bookmarksReady = 'document.activeElement?.id === "bookmarksModalSearch" && Boolean(document.querySelector(".bm-modal-main"))';
    for (let i = 0; i < 80 && !(await shell(bookmarksReady)); i++) await sleep(100);
    assert(await shell(bookmarksReady), 'Bookmark list loaded and the search field received focus');
    for (const query of ['bookmark fixture', '/fixture']) {
      const results = await shell(`(() => {
        const input = document.getElementById('bookmarksModalSearch');
        input.value = ${JSON.stringify(query)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return [...document.querySelectorAll('.bm-modal-main strong')].map(item => item.textContent);
      })()`);
      assert.deepEqual(results, ['Windows bookmark fixture']);
    }
    await shell('document.getElementById("bookmarksModalSearch").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    assert.equal(await shell('document.activeElement?.id'), 'bookmarksSearchBtn');
    console.log('PASS bookmark search by title and URL and keyboard focus');
    await shell('window.schai.openSystemAgent()');
    const agent = await page('/renderer/system-agent.html');
    console.log('Local agent opened');
    await sleep(1500);
    await agent('agentReady.then(()=>true)');
    assert(await agent(`typeof window.schaiSystem.openDirector === 'function' &&
      document.querySelectorAll('[data-director-open]').length === 1 &&
      document.querySelector('.director-entry').getBoundingClientRect().height > 0 &&
      !document.querySelector('#agentTargetTab, .rail #clientsOpen, .rail #automationOpen, [data-open-setup]')`),
      'Director controls and preload');
    assert(await agent("typeof window.SchaiModelSources?.sync==='function' && document.querySelector('#sourceButton').dataset.source==='schai'"),'Model sources initialized before local agent');
    assert.equal(await agent('window.schaiSystem.platform'), 'win32');
    assert(await agent('window.schaiSystem.listTabs().then(rows=>rows.some(row=>row.title==="Schai local test"))'));
    assert(await agent('document.querySelector("#providerPreset").options.length >= 11'));
    assert(await agent('Array.from(document.querySelector("#providerPreset").options).some(o=>o.value==="https://foundation-models.api.cloud.ru/v1")'));
    assert(await agent('!!document.getElementById("termTarget") && !!document.getElementById("termConnect")'));
    assert(await agent('!!document.getElementById("cloudChats")'));
    assert(await agent('!!document.querySelector("#setupModelSelect option[value=gpt-astra]")'));
    assert(await shell("!document.querySelector('#agentPageTarget, #openLocalAgent')"));
    await agent("document.querySelector('#topSettingsBtn').click()");
    assert(await agent("!document.querySelector('#setupDrawer').hidden && !!document.querySelector('#setupDrawer #clientsOpen')"));
    await agent("document.querySelector('#automationOpen').click()");
    assert(await agent("document.querySelector('#automation').open && document.querySelector('#setupDrawer').hidden"));
    await agent("document.querySelector('#autoClose').click(); document.querySelector('#topSettingsBtn').click()");
    await agent('document.getElementById("setupBots").click()');
    for(let i=0;i<40 && !(await agent('document.querySelectorAll("#autoContent article").length===2'));i++) await sleep(100);
    assert(await agent('document.querySelector("#automation").open && document.getElementById("autoContent").textContent.includes("Получить код") && document.getElementById("autoContent").textContent.includes("Подключить MAX")'));
    await agent('document.getElementById("autoClose").click()');
    console.log('PASS updated Schai models and Telegram/MAX settings');
    for (const [theme, expected] of [['dark','rgb(34, 38, 46)'], ['light','rgb(246, 247, 251)']]) {
      const color = await agent("applyTheme('" + theme + "'); getComputedStyle(document.querySelector('.rail')).backgroundColor");
      assert.equal(color, expected, theme + ' chat history');
    }
    console.log('PASS chat history panel in dark and light themes');
    assert(await agent('document.getElementById("desktopExample").dataset.query.includes("win_apps")'));
    assert(await agent("!!document.getElementById('automationOpen')"));
    assert(await agent('!!window.Terminal && !!window.FitAddon'));
    await agent("window.schaiSystem.onTermEvent(e=>{window.termLog=(window.termLog||'')+(e.text||'')});true");
    const term=await agent("window.schaiSystem.termCreate({}).then(s=>s.id)");
    await agent("window.schaiSystem.termRun("+JSON.stringify(term)+", 'Write-Output (1234*321)')");
    for(let i=0;i<80 && !(await agent("String(window.termLog).includes('396114')"));i++) await sleep(200);
    assert(await agent("String(window.termLog).includes('396114')"),'PowerShell PTY');
    await agent("window.schaiSystem.termKill("+JSON.stringify(term)+")");
    await require('./rich-chat-fixture')({agent,sleep});
    await require('./mcp-fixture')({agent,sleep});
    await require('./subscription-fixture')({agent,sleep,install:true});
    fixture = spawn(path.resolve('build/SchaiFixture.exe'), [], { stdio: 'ignore' });
    const provider = { id: 'new', name: 'CI', url: new URL(address).origin + '/v1',
      model: 'fixture', toolProtocol: 'native', apiKey: 'test-local-only' };
    await require('./model-sources-fixture')({agent,sleep,provider});
    await sleep(1200);
    await agent('window.schaiSystem.newConversation().then(()=>true)');
    await agent('window.schaiSystem.ask({text:"Введи Schai 321 в SchaiFixture и нажми Apply, проверь результат."})');
    if (failure) throw failure;
    assert(completed, 'Installed agent stopped at step ' + step + ' ' + await agent('document.getElementById("transcript").innerText.slice(-300)'));
    console.log('PASS installed agent controlled Windows fixture with native tool calls');
    await require('./browser-flow-fixture').exercise({agent,shell,page,address,sleep});
    testingActions=true;
    await action.exercise({agent,shell,page,address,sleep});
    if(failure) throw failure;
    console.log('PASS installed Schai', version, 'Windows x64, browser page, tab selection, agent, cloud and providers');
  } finally {
    sockets.forEach(ws => ws.close());
    server.close();
    fixture?.kill();
    child.kill();
    await sleep(1200);
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
}

test().catch(e => { console.error(e); process.exitCode = 1; });
