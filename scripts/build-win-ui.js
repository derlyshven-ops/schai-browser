'use strict';
const path = require('node:path');
const { execFileSync } = require('node:child_process');

if (process.platform !== 'win32') throw new Error('Build the Windows UI helper on Windows x64.');
const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
function compile(source, out, refs) {
  execFileSync(path.join(framework, 'csc.exe'), [
    '/nologo', '/codepage:65001', '/platform:x64', '/optimize+', '/out:' + path.resolve(out),
    ...refs.map(ref => '/reference:' + path.join(framework, ref + '.dll')), path.resolve(source),
  ], { stdio: 'inherit' });
}
if (process.argv[2] === '--fixture') {
  compile('scripts/windows-fixture.cs', 'build/SchaiFixture.exe', ['WPF/WindowsBase', 'WPF/PresentationCore', 'WPF/PresentationFramework', 'WPF/UIAutomationTypes', 'System.Xaml']);
} else {
  compile('native/windows-ui.cs', 'build/schai-windows-ui.exe', [
    'System.Web.Extensions', 'WPF/WindowsBase', 'WPF/UIAutomationTypes', 'WPF/UIAutomationClient',
  ]);
}
