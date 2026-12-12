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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Schai-Windows-test-'));
  fs.writeFileSync(path.join(root, 'schai-config.json'), JSON.stringify({
    autoUpdate: false, importOnboardingSeen: true, bundledClaudeSeeded: true, bundledVpnSeeded: true, osNotifyPrimed: true,
  }));
  const server = createServer((_req, res) => res.end('<title>Schai local test</title><h1>Device 42</h1>'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = 'http://127.0.0.1:' + server.address().port + '/fixture';
  const portProbe = require('node:net').createServer();
  await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const child = spawn(exe, ['--user-data-dir=' + root, '--remote-debugging-port=' + port, '--disable-gpu'], {
    env: { ...process.env, SCHAI_E2E: '1' }, stdio: 'inherit',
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
        const timer = setTimeout(() => reject(Error('Timeout ' + suffix)), 20000);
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
    assert.equal(await tab('document.querySelector("h1").textContent'), 'Device 42');
    await shell('window.schai.openSystemAgent()');
    const agent = await page('/renderer/system-agent.html');
    console.log('Local agent opened');
    await sleep(1500);
    assert.equal(await agent('window.schaiSystem.platform'), 'win32');
    assert(await agent('window.schaiSystem.listTabs().then(rows=>rows.some(row=>row.title==="Schai local test"))'));
    assert(await agent('document.querySelector("#providerPreset").options.length >= 10'));
    assert(await agent('!!document.getElementById("cloudChats")'));
    console.log('PASS installed Schai', version, 'Windows x64, browser page, tab selection, agent, cloud and providers');
  } finally {
    sockets.forEach(ws => ws.close());
    server.close();
    child.kill();
    await sleep(1200);
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
}

test().catch(e => { console.error(e); process.exitCode = 1; });
