'use strict';

/**
 * Allowlisted local macOS actions for the desktop Agent.
 * No arbitrary shell — only named settings, executed via execFile (no /bin/sh).
 */

const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const DEFAULTS_BIN = '/usr/bin/defaults';
const KILLALL_BIN = '/usr/bin/killall';

function normalizeAsk(text) {
  return String(text || '')
    .replace(/[)）\]!.…]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** «сделай сам / верни сам / выполни» — пользователь хочет, чтобы агент сделал, а не подсказал. */
function looksLikeDoItYourself(text) {
  const t = normalizeAsk(text);
  return /(?:а\s+)?може(?:шь|те)\s+сам|сделай(?:те)?\s+(?:это\s+)?сам|просто\s+сделай|выполни(?:те)?(?:\s+(?:сам|это|команду))?|запусти(?:те)?\s+(?:сам|команду)|примени(?:те)?(?:\s+сам)?|верни(?:те)?\s+сам|сам\s+(?:верни|сделай|выполни|нажми)/i.test(
    t
  );
}

/** Dock / menu-bar / «меню» in a hide/show conversation. */
function mentionsDockAutohide(text) {
  const t = normalizeAsk(text);
  if (/defaults\s+write\s+com\.apple\.dock\s+autohide/i.test(t)) return true;
  if (
    /(?:автоскрыт|autohide|автоматически\s+скрывать).{0,48}(?:dock|док|меню)|(?:dock|док|меню).{0,48}(?:автоскрыт|autohide|скрывать|спрятать)/i.test(
      t
    )
  ) {
    return true;
  }
  if (/(?:меню|док|dock|menu\s*bar|строк[аи]\s+меню|панель\s+задач)/i.test(t)) {
    // The noun alone is not enough — «меню» must carry a real show/hide intent.
    // Listing «док|меню» here again made this test satisfy itself, so any chat
    // containing the word «меню» looked like a Dock request.
    return /(?:верни|вернуть|верните|покажи|покажите|достан|скры|спряч|убер|сними|автоскрыт|autohide|на место|обратно|назад)/i.test(
      t
    );
  }
  return false;
}

/** «верни меню / верни сам мое меню / покажи док» — always show Dock (autohide off). */
function looksLikeRestoreMenu(text) {
  const t = normalizeAsk(text).toLowerCase();
  if (!t) return false;
  if (
    /верни(?:те)?\s+(?:сам\s+)?(?:мне\s+)?(?:мое\s+|моё\s+|мою\s+)?(?:меню|док|dock|панель)/i.test(t)
  ) {
    return true;
  }
  if (/(?:верни|вернуть|верните|покажи|покажите|достань).{0,28}(?:меню|док|dock|панель)/i.test(t)) {
    return true;
  }
  if (/(?:меню|док|dock).{0,16}(?:назад|обратно|на место|на экран)/i.test(t)) return true;
  return false;
}

function parseBoolFlag(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (['true', 'yes', '1', 'on', 'вкл', 'включи'].includes(s)) return true;
  if (['false', 'no', '0', 'off', 'выкл', 'выключи'].includes(s)) return false;
  return null;
}

function parseDockAutohideEnabled(text) {
  const t = String(text || '');
  const cmd = t.match(
    /defaults\s+write\s+com\.apple\.dock\s+autohide\s+-bool\s+(true|false|yes|no|1|0)/i
  );
  if (cmd) return /true|yes|1/i.test(cmd[1]);
  if (looksLikeRestoreMenu(t)) return false;
  const lower = t.toLowerCase();
  if (
    /(?:выключ|отключ|убер|сними|покажи\s+(?:док|dock|меню)|закреп|не скрыв|always show)/i.test(
      lower
    )
  ) {
    return false;
  }
  if (
    /(?:включ|спряч|скрывай|спрятать\s+(?:док|dock|меню))/i.test(lower) &&
    /автоскрыт|autohide|скрывать|док|dock|меню/.test(lower)
  ) {
    return true;
  }
  return null;
}

function historyBlob(history, limit = 12) {
  return (history || [])
    .slice(-limit)
    .map((m) => String(m?.content || ''))
    .join('\n');
}

/**
 * «сам сделай» about something else entirely — never hijack it into a Dock toggle.
 * Anything with its own concrete subject must go to the normal agent path.
 */
function mentionsOtherTopic(text) {
  return /(?:трафик|прокси|proxy|vpn|впн|интернет|сет[ьи]|dns|шлюз|маршрут|порт|ip[- ]?адрес|wi-?fi|роутер|туннел|nat|пинг|ping|файл|папк|git|коммит|проект|терминал|команд|лог|скрипт|сайт|браузер|вкладк|почт|таблиц|документ)/i.test(
    String(text || '')
  );
}

/** Map a Terminal/snippet command onto an allowlisted setting, or null. */
function macosSettingFromCommand(cmd) {
  const enabled = parseDockAutohideEnabled(cmd);
  if (enabled == null && !/defaults\s+write\s+com\.apple\.dock\s+autohide/i.test(String(cmd || ''))) {
    return null;
  }
  if (!/defaults\s+write\s+com\.apple\.dock\s+autohide/i.test(String(cmd || ''))) return null;
  return {
    action: 'dock_autohide',
    enabled: enabled == null ? false : enabled,
  };
}

/**
 * User asked to change an allowlisted Mac setting (this turn or «сделай сам» after one).
 * @returns {{ action: string, enabled: boolean } | null}
 */
function resolveLocalOsAction(text, history) {
  const current = normalizeAsk(text);

  if (looksLikeRestoreMenu(current)) {
    return { action: 'dock_autohide', enabled: false };
  }

  const explicit = mentionsDockAutohide(current);
  // A follow-up like «сам сделай» refers to the turn right before it, not to anything
  // said 12 messages ago — otherwise one old Dock exchange hijacks every later task.
  const recent = historyBlob(history, 2);
  const followUp =
    !mentionsOtherTopic(current) &&
    (looksLikeDoItYourself(current) || /^(?:меню|док|dock|верни(?:те)?(?:\s+сам)?)$/i.test(current)) &&
    mentionsDockAutohide(recent);
  if (!explicit && !followUp) return null;
  let enabled = parseDockAutohideEnabled(current);
  if (enabled == null) enabled = parseDockAutohideEnabled(`${recent}\n${current}`);
  if (enabled == null) enabled = false;
  return { action: 'dock_autohide', enabled };
}

async function readDockAutohide() {
  const { stdout } = await execFileAsync(DEFAULTS_BIN, ['read', 'com.apple.dock', 'autohide'], {
    timeout: 8000,
    windowsHide: true,
  });
  return /1|true/i.test(String(stdout || '').trim());
}

async function executeMacosSetting(args = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('Эта настройка доступна только на macOS');
  }
  const action = String(args.action || '').trim();
  if (action !== 'dock_autohide') {
    throw new Error(`Неизвестная настройка: ${action || '(пусто)'}`);
  }
  const enabled =
    typeof args.enabled === 'boolean'
      ? args.enabled
      : typeof args.value === 'boolean'
        ? args.value
        : parseBoolFlag(args.enabled ?? args.value);
  if (enabled == null) {
    throw new Error('Нужно указать enabled: true или false');
  }

  await execFileAsync(
    DEFAULTS_BIN,
    ['write', 'com.apple.dock', 'autohide', '-bool', enabled ? 'true' : 'false'],
    { timeout: 15000, windowsHide: true }
  );
  try {
    await execFileAsync(KILLALL_BIN, ['Dock'], { timeout: 10000, windowsHide: true });
  } catch {
    /* Dock respawn is best-effort */
  }

  let current = enabled;
  try {
    current = await readDockAutohide();
  } catch {
    current = enabled;
  }

  return {
    action: 'dock_autohide',
    enabled: current,
    message: current
      ? 'Автоскрытие Dock включено — панель прячется.'
      : 'Автоскрытие Dock выключено — панель снова на месте.',
  };
}

module.exports = {
  looksLikeDoItYourself,
  looksLikeRestoreMenu,
  mentionsDockAutohide,
  resolveLocalOsAction,
  macosSettingFromCommand,
  executeMacosSetting,
  readDockAutohide,
};
