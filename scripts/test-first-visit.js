'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
function startup({ config = false, tokens = null, incognito = false } = {}) {
  let claim;
  const sender = { mainFrame: {} };
  const event = { sender, senderFrame: sender.mainFrame };
  const bootstrap = main.match(/welcomePending = !fs\.existsSync\([^;]+;/)[0];
  const handler = main.slice(main.indexOf("ipcMain.handle('schai:claim-welcome'"),
    main.indexOf("ipcMain.handle('schai:get-state'"));
  vm.runInNewContext('let welcomePending; ' + bootstrap + handler, {
    ipcMain: { handle: (_, fn) => { claim = fn; } },
    userData: () => 'test-profile',
    fs: { existsSync: file => {
      assert.equal(file, path.join('test-profile','schai-config.json'));
      return config;
    } },
    path, loadTokens: () => tokens, activeTab: () => ({ isIncognito: incognito }),
    mainWindow: { webContents: sender },
  });
  return { claim, event };
}
test('only the main frame in a new anonymous profile gets the tour, once', () => {
  for (const tokens of [null, {api_key:'fixture'}]) {
    const {claim, event} = startup({tokens});
    assert.equal(claim({...event, senderFrame:{}}),false);
    assert.equal(claim({...event, sender:{}}),false);
    assert.equal(claim(event),true);
    assert.equal(claim(event),false);
  }
});
test('signed-in, upgraded, returning and private profiles skip onboarding', () => {
  for (const config of [{tokens:{access_token:'fixture'}},{config:true},{config:true,tokens:{access_token:'fixture'}},{incognito:true}]) {
    const {claim, event} = startup(config);
    assert.equal(claim(event),false);
  }
});
