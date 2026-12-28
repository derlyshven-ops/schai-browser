'use strict';
// Smoke test for installed resources. No external Blender, network or user project.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { extractFile } = require('@electron/asar');
const { LIMITS } = require('../electron/director/contract');
const { createDirectorService, validMp4 } = require('../electron/director/service');

async function run() {
  const resourcesPath = path.resolve(process.argv[2]);
  const scriptPath = path.join(resourcesPath, 'director', 'director-scene.py');
  for (const file of ['director/service.js', 'director/contract.js', 'main.js', 'system-agent-preload.js']) {
    const source = path.join('electron', file);
    assert.deepEqual(extractFile(path.join(resourcesPath, 'app.asar'), source), fs.readFileSync(source), source);
  }
  for (const file of ['director-scene.py', 'GPL-3.0.txt', 'BLENDER-NOTICE.txt']) {
    assert.deepEqual(fs.readFileSync(path.join(resourcesPath, 'director', file)),
      fs.readFileSync(path.join('electron', 'director', file)));
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'schai-bundle-test-'));
  let confirmations = 0;
  const event = { sender: new EventEmitter(), senderFrame: {} };
  const scene = { version: 1, duration: 2, fps: 24,
    keys: [{ time: 0, pose: Object.fromEntries(Object.keys(LIMITS).map(key => [key, 0])) }] };
  // Keep diagnostics in the synthetic package test, never in the user's render response.
  const service = createDirectorService({ resourcesPath, scriptPath, tempRoot,
    spawnProcess(file, args, options) {
      const child = require('node:child_process').spawn(file, args, options);
      let tail = '';
      const collect = chunk => { tail = (tail + chunk.toString()).slice(-2400); };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      child.on('close', code => {
        if (code !== 0) console.error('Bundled Blender failed', code, tail);
      });
      return child;
    },
    authorize: e => e === event, confirm: async () => ++confirmations === 2 });
  try {
    assert.equal(service.capability().available, true);
    assert.equal((await service.render(event, scene)).code, 'cancelled');
    assert.deepEqual(fs.readdirSync(tempRoot), []);
    const result = await service.render(event, scene);
    assert.equal(result.ok, true, result.error);
    assert.equal(confirmations, 2);
    assert.equal(result.mime, 'video/mp4');
    assert(validMp4(Buffer.from(result.video)));
    assert.deepEqual(fs.readdirSync(tempRoot), []);
    console.log('PASS bundled Blender, reject/accept test callbacks, 2s MP4', result.byteLength, 'bytes');
  } finally {
    await service.shutdown();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
