'use strict';

/**
 * Chromium process / site-isolation flags. Must run before app ready.
 *
 * macOS: `--use-mock-keychain` so ad-hoc codesign does not pop
 * «Schai Safe Storage» on every launch. App secrets live in userData
 * (electron/secret-store.js), not in Keychain.
 *
 * Exception: if pre-0.45.37 Keychain blobs are still on disk, skip the mock
 * for this one launch so safeStorage can unwrap them. After rewrite, the
 * next launch mocks Keychain again.
 *
 * Chrome/Edge password import may still prompt for that browser's own
 * Safe Storage item. That is a different dialog, only on import.
 */
function browserVpnLockdownNeeded(app) {
  try {
    const userData = typeof app?.getPath === 'function' ? app.getPath('userData') : '';
    if (!userData) return false;
    const { loadConfig } = require('./agent/config');
    const vpn = loadConfig(userData).browserVpn || {};
    return !!(vpn.enabled && vpn.host && vpn.port);
  } catch {
    return false;
  }
}

function applyChromiumSecurityFlags(app) {
  try {
    if (process.platform === 'darwin') {
      let needRealKeychain = false;
      try {
        const secretStore = require('./secret-store');
        needRealKeychain = secretStore
          .userDataCandidates(app)
          .some((dir) => secretStore.hasLegacyKeychainBlobs(dir));
      } catch (_) {
        needRealKeychain = false;
      }
      if (!needRealKeychain) {
        app.commandLine.appendSwitch('use-mock-keychain');
      }
    }
    // One renderer process per site (Chrome-like Site Isolation)
    app.commandLine.appendSwitch('site-per-process');
    app.commandLine.appendSwitch(
      'enable-features',
      [
        'SitePerProcess',
        'StrictOriginIsolation',
        'IsolateOrigins',
        'WebAssemblyTrapHandler',
        'PushMessaging',
        'Notifications',
      ].join(',')
    );
    // Keep site isolation. Allow third-party cookies for OAuth / «Войти через…»
    // (Chromium 142+ otherwise phases them out and IdP return pages stay blank).
    // ExtensionsMenuAccessControl = Chrome 137+ "Site access" UI Electron never
    // shows — without this, Claude cannot read claude.ai cookies from the panel.
    // ThirdPartyStoragePartitioning = CHIPS would isolate chrome-extension://
    // fetches/iframes from the first-party claude.ai cookie jar.
    app.commandLine.appendSwitch(
      'disable-features',
      [
        'DisableSiteIsolationTrials',
        'TrackingProtection3pcd',
        'ThirdPartyCookiePhaseout',
        'ExtensionsMenuAccessControl',
        'ExtensionsMenuAccessControlWithPermittedSites',
        'ThirdPartyStoragePartitioning',
      ].join(',')
    );
    // Cloudflare Turnstile uses WebRTC STUN. `disable_non_proxied_udp` with no
    // proxy kills ICE and the widget spins forever. Lock UDP to the proxy only
    // when a browser VPN is already on; otherwise keep public ICE like Chrome.
    if (browserVpnLockdownNeeded(app)) {
      app.commandLine.appendSwitch(
        'force-webrtc-ip-handling-policy',
        'disable_non_proxied_udp'
      );
      app.commandLine.appendSwitch('enforce-webrtc-ip-permission-check');
      // QUIC/HTTP3 is UDP and bypasses the HTTP/SOCKS proxy (IP leak). Disable it ONLY
      // under VPN lockdown, so proxied traffic stays on TCP. See note below.
      app.commandLine.appendSwitch('disable-quic');
    } else {
      // Turnstile / Cloudflare managed challenge needs full ICE like stock Chrome.
      app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'default');
    }
    // Electron often sets AutomationControlled — Turnstile treats that as a bot.
    app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
    // Do NOT disable QUIC globally: Cloudflare Turnstile on claude.ai LOOPS forever without
    // HTTP/3 (verified empirically 2026-10-06 — the old "fall back to HTTP/2 helps Turnstile"
    // note was backwards). QUIC is turned off only under VPN lockdown (above) to stop UDP
    // bypassing the proxy. With QUIC on, claude.ai login passes in ~3s with the honest
    // Electron identity.
  } catch (_) {
    /* ignore */
  }
}

module.exports = { applyChromiumSecurityFlags, browserVpnLockdownNeeded };
