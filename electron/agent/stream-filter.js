'use strict';
const {protectAnswer}=require('./answer-blocks');

/**
 * Detect model replies that are (or are becoming) internal tool calls.
 * Users must never see raw shell / pseudo-tool markup in the chat UI.
 */

const { macosSettingFromCommand } = require('./local-os');

function stripCodeFence(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function tryParseJsonTool(s) {
  try {
    const obj = JSON.parse(s);
    if (obj && typeof obj.tool === 'string') {
      return { tool: obj.tool, args: obj.args && typeof obj.args === 'object' ? obj.args : {} };
    }
    if (obj && typeof obj.name === 'string' && ('args' in obj || 'arguments' in obj)) {
      return { tool: obj.name, args: obj.arguments || obj.args || {} };
    }
  } catch {
    return null;
  }
  return null;
}

function isJunkLine(line) {
  const t = String(line || '');
  if (!t.trim()) return false;
  if (/powershell|pwsh|-NoProfile|Get-ChildItem|Test-Path|Format-Table|Select-Object/i.test(t)) {
    return true;
  }
  if (/0x[0-9a-f]{4,}/i.test(t) && /(shell|powershell|dir|cmd|bash)/i.test(t)) return true;
  if (/monadsquare|toolbox0x|shell0x|powershell0x|tbox0x/i.test(t)) return true;
  if (/(?:^|[^a-zA-Z])dir\s+"/i.test(t) && /2>\s*nul|USERPROFILE|OneDrive/i.test(t)) return true;
  if (/\$env:|\$paths\s*=|foreach\s*\(\s*\$/i.test(t)) return true;
  if (/functions\.\w+|tool_call|to=functions/i.test(t)) return true;
  // Very long single-line command dumps
  if (t.length > 180 && /(powershell|Get-ChildItem|\bdir\s+|2>\s*nul)/i.test(t)) return true;
  return false;
}

function looksLikeInternalToolJunk(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  if (/powershell|pwsh|-NoProfile|Get-ChildItem|Test-Path/i.test(t)) return true;
  if (/0x[0-9a-f]{4,}/i.test(t) && /(shell|powershell|dir|cmd)/i.test(t)) return true;
  if (/monadsquare|toolbox0x|shell0x|powershell0x|tbox0x/i.test(t)) return true;
  if (/\bdir\s+"[^"]+".*2>\s*nul/i.test(t)) return true;
  if (/toolbox|tool_call|functions\.\w+/i.test(t) && /\b(?:shell|dir|cmd|powershell)\b/i.test(t)) {
    return true;
  }
  return t.split(/\n/).some(isJunkLine);
}

/** Models sometimes dump Windows shell / pseudo-tool markup instead of JSON. */
function parsePseudoToolCall(content) {
  const text = String(content || '');
  if (!text.trim()) return null;

  const wantsProject =
    /schai-project/i.test(text) ||
    /index\.html/i.test(text) ||
    /лендинг|одностранич|landing/i.test(text);

  // PowerShell / cmd exploration dumps → list_folder
  if (/powershell|pwsh|-NoProfile|Get-ChildItem|Test-Path|\$env:/i.test(text)) {
    return { tool: 'list_folder', args: { path: wantsProject ? 'schai-project' : 'workspace' } };
  }

  if (/0x[0-9a-f]{4,}/i.test(text) && /(shell|powershell|dir)/i.test(text)) {
    return { tool: 'list_folder', args: { path: wantsProject ? 'schai-project' : 'workspace' } };
  }

  const dirQuoted = text.match(/(?:^|[^a-zA-Z])dir\s+"([^"]+)"/i);
  if (dirQuoted) {
    let p = dirQuoted[1].trim();
    if (/schai-project/i.test(p)) p = 'schai-project';
    return { tool: 'list_folder', args: { path: p } };
  }

  if (/shell|run_terminal|\bcmd\b/i.test(text) && /dir\s+"/i.test(text)) {
    return { tool: 'list_folder', args: { path: wantsProject ? 'schai-project' : 'workspace' } };
  }

  const typeCmd = text.match(
    /\b(?:type|Get-Content|cat)\s+"([^"]+\.(?:html?|css|js|json|md|txt))"/i
  );
  if (typeCmd) {
    let p = typeCmd[1].trim();
    const rel = p.match(/schai-project[\\/].+$/i);
    if (rel) p = rel[0].replace(/\\/g, '/');
    return { tool: 'read_file', args: { path: p } };
  }

  return null;
}

/**
 * Models invent Cursor/OpenAI names (shell, bash, ls…). Map them onto Schai tools
 * so the system agent never dies with «запрещён веб-инструмент: shell».
 */
/**
 * Split a command line into command + argv when no shell is needed.
 * Returns null for pipelines, redirects and substitutions — those need a real shell.
 */
function splitSimpleCommand(line) {
  const cmd = String(line || '').trim();
  if (!cmd || /[;&|`$<>\n]/.test(cmd)) return null;
  const parts = cmd.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  if (!parts.length) return null;
  const unquote = (s) => s.replace(/^["']|["']$/g, '');
  return { command: unquote(parts[0]), args: parts.slice(1).map(unquote) };
}

function normalizeAgentToolCall(call, userText = '') {
  if (!call || !call.tool) return null;
  const rawName = String(call.tool || '').trim();
  const tool = rawName.toLowerCase();
  const args =
    call.args && typeof call.args === 'object' && !Array.isArray(call.args)
      ? { ...call.args }
      : {};
  const blob = `${userText}\n${JSON.stringify(args)}\n${args.command || args.cmd || args.code || ''}`;
  const cmdBlob = [args.command, args.cmd, args.code, args.script, ...(Array.isArray(args.args) ? args.args : [])]
    .filter(Boolean)
    .join(' ');
  const osFromCmd = macosSettingFromCommand(cmdBlob) || macosSettingFromCommand(blob);
  if (osFromCmd) {
    return { tool: 'macos_setting', args: osFromCmd };
  }
  // Legacy builds defaulted every unknown path to «schai-project»; that silently
  // pointed tools at a folder that usually does not exist. Default to workspace.
  const projectHint = /schai-project/i.test(blob) ? 'schai-project' : null;

  const simple = {
    ls: 'list_folder',
    dir: 'list_folder',
    list: 'list_folder',
    list_dir: 'list_folder',
    listdir: 'list_folder',
    list_directory: 'list_folder',
    cat: 'read_file',
    read: 'read_file',
    open_file: 'read_file',
    write: 'write_file',
    create_file: 'write_file',
    edit: 'edit_file',
    str_replace: 'edit_file',
    str_replace_editor: 'edit_file',
    replace_in_file: 'edit_file',
    applypatch: 'apply_patch',
    stdin: 'write_stdin',
    send_input: 'write_stdin',
    'apply-patch': 'apply_patch',
    patch: 'apply_patch',
    search: 'search_files',
    grep: 'grep_files',
    rg: 'grep_files',
    ripgrep: 'grep_files',
    glob: 'glob_files',
    find: 'glob_files',
    websearch: 'web_search',
    search_web: 'web_search',
    webfetch: 'web_fetch',
    fetch: 'web_fetch',
    fetch_url: 'web_fetch',
    todowrite: 'todo_write',
    todo: 'todo_write',
    askuserquestion: 'ask_user',
    ask_user_question: 'ask_user',
    ask: 'ask_user',
    bash: 'run_terminal',
    browser_open: 'browser_navigate',
    open_browser: 'browser_navigate',
    browser_goto: 'browser_navigate',
    browser_go_to: 'browser_navigate',
    browser_visit: 'browser_navigate',
    navigate: 'browser_navigate',
    goto: 'browser_navigate',
    visit: 'browser_navigate',
    open_page: 'browser_navigate',
    open_tab: 'browser_navigate',
    new_tab: 'browser_navigate',
    browser_read: 'browser_page_text',
    browser_get_text: 'browser_page_text',
    read_page: 'browser_page_text',
    get_page_text: 'browser_page_text',
    page_text: 'browser_page_text',
    browser_get_page: 'browser_page_text',
    browser_extract: 'browser_page_text',
    screenshot: 'browser_screenshot',
    browser_capture: 'browser_screenshot',
    click: 'browser_click',
    browser_press: 'browser_click',
    type: 'browser_type',
    type_text: 'browser_type',
    browser_input: 'browser_type',
    fill: 'browser_fill',
    fill_form: 'browser_fill',
    browser_fill_form: 'browser_fill',
    browser_select: 'browser_fill',
    select_option: 'browser_fill',
    browser_check: 'browser_fill',
    browser_set_checkbox: 'browser_fill',
    browser_choose: 'browser_fill',
    set_value: 'browser_fill',
    wait: 'browser_wait',
    browser_sleep: 'browser_wait',
    snapshot: 'browser_snapshot',
    browser_dom: 'browser_snapshot',
    browser_elements: 'browser_snapshot',
    accessibility_snapshot: 'browser_snapshot',
    tabs: 'browser_tabs',
    list_tabs: 'browser_tabs',
    ssh: 'ssh_exec',
    ssh_run: 'ssh_exec',
    ssh_command: 'ssh_exec',
    metrika: 'metrika_query',
    yandex_metrika: 'metrika_query',
    metrika_report: 'metrika_query',
    google_sheets_create: 'google_sheets',
    create_google_sheet: 'google_sheets',
    create_spreadsheet: 'google_sheets',
    sheets: 'google_sheets',
    spreadsheet: 'google_sheets',
    update_google_sheet: 'google_sheets',
    // sheet_write с 18.10.2026 — настоящий инструмент (sheet-tools.js), не псевдоним google_sheets.
    google_drive: 'google_docs',
    create_todo: 'todo_write',
    update_todo: 'todo_write',
    plan: 'todo_write',
    open: 'open_path',
    serve: 'serve_folder',
    http_server: 'serve_folder',
    static_server: 'serve_folder',
    run_terminal: 'run_terminal',
    terminal: 'run_terminal',
    macos_setting: 'macos_setting',
    local_os_action: 'macos_setting',
    macos_action: 'macos_setting',
  };

  if (
    [
      'open_app',
      'app_open',
      'app_focus',
      'focus_app',
      'launch_app',
      'close_app',
      'quit_app',
      'app_quit',
      'restart_app',
      'app_restart',
    ].includes(tool)
  ) {
    const app = String(args.app || args.name || args.application || args.path || '').trim();
    if (!app) return null;
    const action = /(?:close|quit)/.test(tool)
      ? 'quit'
      : /restart/.test(tool)
        ? 'restart'
        : /focus/.test(tool)
          ? 'focus'
          : 'start';
    return {
      tool: 'app_control',
      args: { app, action },
    };
  }
  if (['move_file', 'rename_file', 'move_folder', 'rename_path'].includes(tool)) {
    const source = String(args.source || args.path || args.from || '').trim();
    const destination = String(
      args.destination || args.newPath || args.new_path || args.to || args.name || ''
    ).trim();
    if (!source || !destination) return null;
    return { tool: 'move_path', args: { source, destination } };
  }
  if (['copy_file', 'copy_folder', 'copy'].includes(tool)) {
    const source = String(args.source || args.path || args.from || '').trim();
    const destination = String(args.destination || args.to || args.target || '').trim();
    if (!source || !destination) return null;
    return { tool: 'copy_path', args: { source, destination } };
  }
  if (['delete_file', 'remove_file', 'delete_folder', 'remove_path'].includes(tool)) {
    const target = String(args.path || args.target || args.file || '').trim();
    if (!target) return null;
    return {
      tool: 'delete_path',
      args: { path: target, recursive: /folder|path/.test(tool) || Boolean(args.recursive) },
    };
  }

  if (
    [
      'shell',
      'bash',
      'sh',
      'zsh',
      'cmd',
      'powershell',
      'pwsh',
      'run',
      'run_command',
      'run_shell',
      'run_shell_command',
      'execute',
      'execute_command',
      'exec',
      'shell_exec',
      'command',
      'terminal_command',
    ].includes(tool)
  ) {
    const cmd = String(args.command || args.cmd || args.code || args.script || args.shell || '').trim();
    // Only a real static-file server maps to serve_folder — «node app/server.js» is a command.
    const serveMatch = cmd.match(
      /^(?:npx\s+(?:-y\s+)?)?(?:serve|http-server|live-server)\b(.*)$|^python3?\s+-m\s+http\.server\b(.*)$/i
    );
    if (serveMatch) {
      const rest = String(serveMatch[1] || serveMatch[2] || '').trim();
      const dir = rest.split(/\s+/).find((tok) => tok && !tok.startsWith('-') && !/^\d+$/.test(tok));
      const portTok = rest.match(/(?:-p|--port|-l)\s*=?\s*(\d{2,5})|\b(\d{4,5})\b/);
      return {
        tool: 'serve_folder',
        args: {
          path: dir || args.path || args.cwd || 'workspace',
          port: Number(portTok?.[1] || portTok?.[2]) || 5173,
          open: true,
        },
      };
    }
    if (/\b(type|Get-Content|cat)\b/i.test(cmd) && /\.html?/i.test(cmd)) {
      const m = cmd.match(/["']([^"']+\.html?)["']/i) || cmd.match(/([\w./\\-]+\.html?)/i);
      let p = m ? m[1] : 'schai-project/index.html';
      if (/schai-project/i.test(p)) {
        const rel = p.replace(/\\/g, '/').match(/schai-project\/.+$/i);
        if (rel) p = rel[0];
      }
      return { tool: 'read_file', args: { path: p } };
    }
    // Anything else really is a command to run. Mapping it to list_folder silently
    // turned «посмотри лог приложения» into «покажи рабочий стол».
    if (cmd) {
      const simpleCall = splitSimpleCommand(cmd);
      return simpleCall
        ? { tool: 'run_terminal', args: simpleCall }
        : { tool: 'run_terminal', args: { shell: cmd } };
    }
    return {
      tool: 'list_folder',
      args: { path: args.path || args.cwd || args.directory || projectHint || 'workspace' },
    };
  }

  const mapped = simple[tool] || rawName;
  // Модели путают имена полей (command/inputs, input/text) — приводим к схеме exec_command / write_stdin.
  if (mapped === 'exec_command') {
    if (!args.cmd) {
      const base = args.command ?? args.shell ?? args.script ?? '';
      args.cmd = [base, ...(Array.isArray(args.args) ? args.args : [])].filter(Boolean).join(' ');
    }
    if (!args.workdir && args.cwd) args.workdir = args.cwd;
    if (args.sandbox === 'false') args.sandbox = false;
    if (args.tty === 'false') args.tty = false;
  }
  if (mapped === 'write_stdin') {
    if (args.chars == null) {
      const v = args.input ?? args.text ?? args.data ?? args.keys ?? args.value;
      // input/text — «строка ответа»: без Enter программа ждала бы дальше («shop» + «shop\n» = «shopshop»).
      if (v != null) args.chars = Array.isArray(v) ? v.map((x) => `${x}\n`).join('') : /[\n\u0003\u0004]$/.test(String(v)) || String(v) === '' ? String(v) : `${v}\n`;
    }
    if (args.session_id == null) args.session_id = args.sessionId ?? args.session ?? args.id;
  }
  if (mapped === 'run_terminal') {
    if (args.sandbox === 'false') args.sandbox = false;
    // cwd, background, timeout_ms, sandbox, reason — сохраняем при разборе command.
    const { command: _c, args: _a, ...rest } = args;
    const command = String(args.command || '').trim();
    if (command && (!Array.isArray(args.args) || args.args.length === 0) && /\s/.test(command)) {
      const parsed = splitSimpleCommand(command);
      if (parsed) {
        // System binaries may be written with their absolute path. run_terminal
        // accepts their bare name and must not mistake them for workspace files.
        if (/^\/(?:usr\/)?(?:s?bin)\//.test(parsed.command)) {
          parsed.command = parsed.command.split('/').pop();
        }
        return { tool: 'run_terminal', args: { ...rest, ...parsed } };
      }
      return { tool: 'run_terminal', args: { ...rest, shell: command } };
    }
  }
  if (mapped === 'google_sheets') {
    if (!args.action) args.action = args.rows || args.values ? (args.spreadsheetId || args.url ? 'append' : 'create') : 'read';
    if (!args.rows && args.values) args.rows = args.values;
    if (!args.rows && Array.isArray(args.data)) args.rows = args.data;
  }
  if (mapped === 'browser_navigate' && !args.url) {
    args.url = args.href || args.link || args.address || args.target || args.page || '';
  }
  if (mapped === 'browser_fill' && !Array.isArray(args.fields)) {
    if (args.ref && (args.value !== undefined || args.text !== undefined || args.checked !== undefined || args.option !== undefined)) {
      args.fields = [{ ref: args.ref, value: args.value ?? args.text ?? args.option ?? args.checked }];
    } else if (args.fields && typeof args.fields === 'object') {
      args.fields = Object.entries(args.fields).map(([ref, value]) => ({ ref, value }));
    }
  }
  if (mapped === 'browser_fill' && Array.isArray(args.fields)) {
    // Cursor models may use text/checked/option even for a batch. Never turn a
    // missing value into an implicit request to clear an input.
    args.fields = args.fields.map(f => ({
      ref: f?.ref,
      value: f?.value ?? f?.text ?? f?.option ?? f?.checked ?? f?.checkbox,
    }));
  }
  if (mapped === 'browser_type' && !args.text && (args.value != null || args.content != null)) {
    args.text = String(args.value ?? args.content);
  }
  if (mapped === 'list_folder' && !args.path) {
    args.path = args.directory || args.dir || args.folder || projectHint || 'workspace';
  }
  if (mapped === 'read_file' && !args.path) {
    args.path = args.file || args.filename || args.target || args.file_path || '';
  }
  if (mapped === 'serve_folder') {
    if (!args.path) args.path = args.dir || args.folder || projectHint || 'workspace';
    if (args.open == null) args.open = true;
  }
  if ((mapped === 'write_file' || mapped === 'edit_file') && !args.path) {
    args.path = args.file || args.filename || args.file_path || args.target;
  }
  if (mapped === 'write_file' && !args.path) {
    args.path = args.file || args.filename;
  }
  return { tool: mapped, args };
}

function parseToolCall(content, userText = '') {
  const raw = stripCodeFence(content);
  if (!raw) return null;
  let hit = tryParseJsonTool(raw);
  if (hit) return normalizeAgentToolCall(hit, userText) || hit;
  const brace = raw.match(/\{[\s\S]*"(?:tool|name)"\s*:\s*"[^"]+"[\s\S]*\}/);
  if (brace) {
    hit = tryParseJsonTool(brace[0]);
    if (hit) return normalizeAgentToolCall(hit, userText) || hit;
  }
  const pseudo = parsePseudoToolCall(raw);
  return pseudo ? normalizeAgentToolCall(pseudo, userText) || pseudo : null;
}

function looksLikeToolStream(full) {
  const t = protectAnswer(String(full || '')).masked.trim();
  if (!t) return false;
  if (looksLikeInternalToolJunk(t)) return true;
  if (parseToolCall(t)) return true;
  const body = stripCodeFence(t);
  if (!body.startsWith('{')) return false;
  if (/"tool"\s*:/.test(body) || /"name"\s*:/.test(body)) return true;
  if (/^\{\s*"/.test(body) && body.length < 120 && !/[.!?]\s|[а-яА-Я]{6,}/.test(body)) {
    return true;
  }
  return false;
}

function looksLikeCodeDump(text) {
  const t = String(text || '');
  if (!t) return false;
  // Escaped HTML/CSS fragments that models dump into chat after a bad salvage.
  // Covers both literal "\n</style>" and real newlines before tags.
  if (/\\n\s*<\\?\/?(?:style|head|body|html|header|section|div|main|nav|a)\b/i.test(t)) {
    return true;
  }
  if (/(?:\\n|\n)\s*<\\?\/?(?:style|head|body|html|header|section|div|main)\b/i.test(t)) {
    return true;
  }
  if (/\\n/.test(t) && /<\/?(?:style|head|body|header|section|div|main|nav)\b/i.test(t)) {
    return true;
  }
  if (/class=\\?"(?:nav|hero|container|btn)/i.test(t) && /<\/?[a-z]/i.test(t)) return true;
  if (/^\s*<(!DOCTYPE|html|style|header|section|div|main)\b/i.test(t)) return true;
  if (/^\s*<\\?\/?(?:style|head|body|header|section|div|main)\b/i.test(t)) return true;
  if ((t.match(/<\/?[a-z][\w-]*/gi) || []).length >= 6 && t.length > 280) return true;
  if (/\{[\s\S]*--[a-z-]+:/i.test(t) && /font-family|background|border-radius/i.test(t)) {
    return true;
  }
  return false;
}

/** Clean prose for the user — Cursor-like short status, never shell dumps. */
function publicAssistantText(content) {
  let text = String(content || '').trim();
  if (!text) return '';
  const {masked,restore}=protectAnswer(text);
  text=masked;
  if (looksLikeCodeDump(text)) return '';

  // Cut everything from the first junk marker onward (often glued to a Russian sentence).
  text = text.replace(
    /\s*(?:monadsquare|tbox0x|shell0x|powershell0x|0x[0-9a-f]{4,}|powershell|\bpwsh\b|-NoProfile|Get-ChildItem|\$env:|\$paths\s*=).*$/is,
    ''
  );

  text = text
    .replace(/^(?:\.(?:runner|tool|assistant|analysis)\??|<\|[^>]+\|>)\s*/i, '')
    .replace(/```(?:json)?\s*\{[\s\S]*?"(?:tool|name)"\s*:\s*"[\s\S]*?```/gi, '')
    .replace(/\{\s*"(?:tool|name)"\s*:\s*"[^"]+"\s*,\s*"args"\s*:\s*\{[\s\S]*?\}\s*\}/g, '')
    .split('\n')
    .filter((line) => !isJunkLine(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // If only junk remained / empty after strip
  if (!text || looksLikeInternalToolJunk(text) || looksLikeCodeDump(text)) return '';

  // Pure tool JSON → hide
  if (parseToolCall(text) && !/[.!?…]\s|[а-яА-Я]{8,}/.test(text.slice(0, 160))) return '';

  return restore(text);
}

/** Short Cursor-style status from mixed model output. */
function cursorStatusFromText(content, fallback = 'Делаю шаг…') {
  const clean = publicAssistantText(content);
  if (clean) {
    const first = clean.split(/\n/).map((s) => s.trim()).find(Boolean);
    if (first) return first.length > 120 ? `${first.slice(0, 117)}…` : first;
  }
  if (/schai-project|лендинг|одностранич|index\.html/i.test(String(content || ''))) {
    return 'Смотрю папку проекта…';
  }
  return fallback;
}

module.exports = {
  parseToolCall,
  parsePseudoToolCall,
  normalizeAgentToolCall,
  looksLikeToolStream,
  looksLikeInternalToolJunk,
  looksLikeCodeDump,
  publicAssistantText,
  cursorStatusFromText,
  isJunkLine,
};
