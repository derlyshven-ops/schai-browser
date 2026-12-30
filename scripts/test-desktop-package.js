'use strict';
// Validate the installed resources, including unpacked files from an earlier version.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const resources = path.resolve(process.argv[2]);
const archive = path.join(resources, 'app.asar');
const files = asar.listPackage(archive).map(name => name.replaceAll('\\','/'));
const retired = /(?:^|\/)(?:director|portrait|portrait-voice|blender(?:\.app|\.exe)?)(?:\/|$)/i;
for (const name of [...files,...fs.readdirSync(resources,{recursive:true}).map(p=>p.replaceAll('\\','/'))]) {
  assert(!retired.test(name), 'Retired editor shipped in '+name);
}
for (const file of ['electron/main.js','electron/web-preload.js','electron/system-agent-preload.js',
  'renderer/system-agent.html','renderer/system-agent.js','renderer/system-agent.css']) {
  const code = asar.extractFile(archive,file).toString();
  assert(code.length>100);
  assert(!/openDirector\b|data-director-open|schai:director-|schai:portrait|studio=director|blender/i.test(code), 'Retired editor reference in '+file);
}
for(const file of ['engines.tar.gz','engines.json','update-public-key.pem']) {
  assert(fs.statSync(path.join(resources,file)).size>0);
}
console.log('PASS desktop package without retired editor');
