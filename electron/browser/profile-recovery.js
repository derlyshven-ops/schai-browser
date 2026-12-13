'use strict';

// Schai's web shell redirects to rescue.html after repeated chunk failures.
// Only retry the canonical account page, never a form, OAuth link or arbitrary URL.
function watchProfile(wc, schedule = setTimeout) {
  let target = '', deadline = 0, attempted = false, generation = 0;
  wc.on('did-start-navigation', (_e, _url, _same, main) => {
    if (main) generation++;
  });
  wc.on('did-navigate', (_event, raw, status) => {
    const url = URL.parse(raw);
    const path = url?.origin === 'https://schai.ru' ? url.pathname : '';
    if (path === '/profile' || path === '/login') {
      if (!target) {
        target = url.origin + path;
        deadline = Date.now() + 30000;
      }
      if (![502, 503, 504].includes(status)) return;
    } else if (path !== '/rescue.html') {
      target = '';
      attempted = false;
      return;
    }
    if (!target || attempted || Date.now() > deadline) return;
    attempted = true;
    const epoch = generation;
    schedule(() => {
      if (wc.isDestroyed() || epoch !== generation || wc.getURL() !== raw || wc.isLoadingMainFrame()) return;
      void wc.loadURL(target, { extraHeaders: 'Cache-Control: no-cache\r\n' }).catch(() => {});
    }, 2500);
  });
}

module.exports = { watchProfile };
