'use strict';

const versions = { mac: null, win: null };
async function updateDownload(platform, feed, extension, field) {
  const response = await fetch('/desktop/' + feed, { cache: 'no-cache' });
  if (!response.ok) return;
  const release = await response.json();
  if (!/^\d+\.\d+\.\d+$/.test(release.version)) return;
  const expected = '/desktop/Schai-' + release.version + extension;
  if (release[field] !== location.origin + expected) return;
  document.querySelectorAll('[data-download="' + platform + '"]').forEach(a => { a.href = expected; });
  versions[platform] = release.version;
  const label = document.getElementById('release-version');
  if (!versions.mac || !versions.win) label.textContent = (versions.mac ? 'Mac' : 'Windows') + ' · ' + release.version;
  else label.textContent = versions.mac === versions.win ? 'Версия ' + versions.mac
    : 'Mac · ' + versions.mac + '  /  Windows · ' + versions.win;
}

void updateDownload('mac', 'latest-mac.json', '-mac-arm64.dmg', 'dmg').catch(() => {});
void updateDownload('win', 'latest.json', '-win-x64-Setup.exe', 'installer').catch(() => {});
