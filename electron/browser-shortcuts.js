'use strict';

function keyLetter(input, letter, keyCode) {
  const key = String(input?.key || '').toLowerCase();
  const code = String(input?.code || '').toLowerCase();
  return key === letter || code === keyCode;
}

/** Chrome-style primary chord: Ctrl on Windows/Linux, Cmd on macOS. */
function hasPrimaryModifier(input, platform = process.platform) {
  if (!input || input.alt) return false;
  if (platform === 'darwin') return !!input.meta && !input.control;
  return !!input.control && !input.meta;
}

function isKeyDown(input) {
  return input?.type === 'keyDown' && !input?.isAutoRepeat;
}

function isIncognitoShortcut(input, platform = process.platform) {
  return (
    isKeyDown(input) &&
    hasPrimaryModifier(input, platform) &&
    !!input.shift &&
    keyLetter(input, 'n', 'keyn')
  );
}

function hostOfUrl(url) {
  try {
    return new URL(String(url || '')).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

function pathOfUrl(url) {
  try {
    return new URL(String(url || '')).pathname.toLowerCase();
  } catch (_) {
    return '';
  }
}

/**
 * Sites that keep the real dataset in a JS/canvas model.
 * Chromium findInPage only sees the current DOM viewport, so Ctrl+F
 * must reach the page (Sheets/Docs/Figma native find).
 */
function usesNativePageFind(url) {
  const host = hostOfUrl(url);
  const path = pathOfUrl(url);
  if (!host) return false;
  if (host === 'docs.google.com' || host.endsWith('.docs.google.com')) {
    return /\/(spreadsheets|document|presentation|forms)\b/.test(path);
  }
  if (
    host === 'sheets.google.com' ||
    host === 'slides.google.com' ||
    host === 'docs.google.com'
  ) {
    return true;
  }
  if (
    host.endsWith('.officeapps.live.com') ||
    host === 'office.live.com' ||
    host === 'excel.office.com' ||
    host.endsWith('.office.com') ||
    host.endsWith('.cloud.microsoft')
  ) {
    return /excel|word|powerpoint|onenote|spreadsheet|docview/i.test(host + path);
  }
  if (host === 'www.figma.com' || host === 'figma.com' || host.endsWith('.figma.com')) return true;
  if (host.endsWith('notion.so') || host.endsWith('notion.site')) return true;
  if (host.endsWith('airtable.com')) return true;
  if (host.endsWith('miro.com')) return true;
  if (host === 'coda.io' || host.endsWith('.coda.io')) return true;
  if (host.endsWith('smartsheet.com')) return true;
  if (host.endsWith('onlyoffice.com') || host.endsWith('onlyoffice.eu')) return true;
  if (host.endsWith('dropbox.com') && /\/paper\//.test(path)) return true;
  return false;
}

function isFindShortcut(input, platform = process.platform) {
  return (
    isKeyDown(input) &&
    hasPrimaryModifier(input, platform) &&
    !input.shift &&
    keyLetter(input, 'f', 'keyf')
  );
}

function isFindNextShortcut(input, platform = process.platform) {
  if (!isKeyDown(input) || input.alt) return false;
  const key = String(input?.key || '').toLowerCase();
  if (key === 'f3' && !input.shift) return true;
  return hasPrimaryModifier(input, platform) && !input.shift && keyLetter(input, 'g', 'keyg');
}

function isFindPrevShortcut(input, platform = process.platform) {
  if (!isKeyDown(input) || input.alt) return false;
  const key = String(input?.key || '').toLowerCase();
  if (key === 'f3' && input.shift) return true;
  return hasPrimaryModifier(input, platform) && !!input.shift && keyLetter(input, 'g', 'keyg');
}

function isNewTabShortcut(input, platform = process.platform) {
  return (
    isKeyDown(input) &&
    hasPrimaryModifier(input, platform) &&
    !input.shift &&
    keyLetter(input, 't', 'keyt')
  );
}

function isCloseTabShortcut(input, platform = process.platform) {
  return (
    isKeyDown(input) &&
    hasPrimaryModifier(input, platform) &&
    !input.shift &&
    keyLetter(input, 'w', 'keyw')
  );
}

function isReopenTabShortcut(input, platform = process.platform) {
  return (
    isKeyDown(input) &&
    hasPrimaryModifier(input, platform) &&
    !!input.shift &&
    keyLetter(input, 't', 'keyt')
  );
}

function isMessagesShortcut(input, platform = process.platform) {
  return (
    isKeyDown(input) &&
    hasPrimaryModifier(input, platform) &&
    !!input.shift &&
    keyLetter(input, 'm', 'keym')
  );
}

function isDevToolsShortcut(input, platform = process.platform) {
  if (!isKeyDown(input)) return false;
  if (platform === 'darwin' && input.meta && input.alt && !input.shift && !input.control) {
    return keyLetter(input, 'i', 'keyi');
  }
  if (input.alt) return false;
  const key = String(input?.key || '').toLowerCase();
  if (key === 'f12') return true;
  return hasPrimaryModifier(input, platform) && !!input.shift && keyLetter(input, 'i', 'keyi');
}

function isEscapeKey(input) {
  if (!isKeyDown(input) || input.alt || input.control || input.meta) return false;
  const key = String(input?.key || '').toLowerCase();
  return key === 'escape' || key === 'esc';
}

module.exports = {
  hasPrimaryModifier,
  isIncognitoShortcut,
  usesNativePageFind,
  isFindShortcut,
  isFindNextShortcut,
  isFindPrevShortcut,
  isNewTabShortcut,
  isCloseTabShortcut,
  isReopenTabShortcut,
  isMessagesShortcut,
  isDevToolsShortcut,
  isEscapeKey,
};
