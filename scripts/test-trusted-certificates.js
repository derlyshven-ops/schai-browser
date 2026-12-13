'use strict';

// Also executed by the installed Electron binary against its own app.asar.
// The public leaf was served by nuc.voskhod.ru on 2026-12-13 without its issuer.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { X509Certificate } = require('node:crypto');
const api = require(process.argv[2] || '../electron/trusted-certificates');
const leaf = new X509Certificate(fs.readFileSync(path.join(__dirname, 'nightly/fixtures/nuc-voskhod-2026.cer')));
const { root, intermediates, intermediate } = api.loadRussianCaBundle();

const now = Date.now;
try {
  // Use a fixed date only in this standalone test process so renewal won't break CI.
  Date.now = () => Date.parse('2026-12-13T09:00:00Z');
  assert.equal(intermediates.length, 2);
  assert(intermediates.every(cert => cert.ca && cert.verify(root.publicKey)));
  assert(api.chainsToPinnedRoot(intermediate, [], [], root));
  assert(!api.chainsToPinnedRoot(leaf, [], intermediate, root));
  assert(api.chainsToPinnedRoot(leaf, [intermediate], intermediates, root));
  assert(!api.chainsToPinnedRoot(leaf, [], intermediates, intermediate));

  let check;
  assert(api.installRussianTrustedCa({ setCertificateVerifyProc(fn) { check = fn; } }));
  const verdict = (props = {}) => {
    const results = [];
    check({hostname:'nuc.voskhod.ru', errorCode:-202, certificate:{data:leaf.toString()}, ...props},
      result => results.push(result));
    assert.equal(results.length, 1);
    return results[0];
  };
  assert.equal(verdict(), 0);
  assert.equal(verdict({ hostname: 'example.org' }), -3);
  for (const errorCode of [0, -200, -201, -206]) assert.equal(verdict({errorCode}), -3);
  assert.equal(verdict({certificate:{data:'malformed'}}), -3);
  const damaged = Buffer.from(leaf.raw);
  damaged[damaged.length - 1] ^= 1;
  assert.equal(verdict({certificate:{raw:damaged}}), -3);
  Date.now = () => Date.parse(leaf.validTo) + 1000;
  assert.equal(verdict(), -3);
  console.log('PASS NUC 2024 missing issuer, original issuer, host, signature, expiry and Chromium fallback');
} finally {
  Date.now = now;
}
