'use strict';

/**
 * Kept for lastUserText helpers used by tests. The agent panel must NOT
 * run this in the page world (executeJavaScript is a landmine).
 * Main taps persona-gpt POSTs via session webRequest instead.
 */

const pageDrive = require('./browser/page-drive');

function pageDriveHookSource() {
  return '';
}

module.exports = {
  pageDriveHookSource,
  lastUserTextFromBody: pageDrive.lastUserTextFromBody,
  extractChatUserText: pageDrive.extractChatUserText,
};
