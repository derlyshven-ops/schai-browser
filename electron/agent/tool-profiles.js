'use strict';

/** Page interaction — specialty of the sidebar agent, also available to system agent. */
const BROWSER_TOOLS = new Set([
  'browser_info',
  'browser_tabs',
  'browser_switch',
  'browser_navigate',
  'browser_snapshot',
  'browser_page_text',
  'browser_screenshot',
  'browser_click',
  'browser_type',
  'browser_fill',
  'browser_wait',
  'browser_control',
]);

const PAGE_ACTION_TOOLS = new Set(['browser_navigate', 'browser_click', 'browser_type', 'browser_fill', 'browser_control']);

function isSidebarToolAllowed(tool, controlEnabled) {
  return BROWSER_TOOLS.has(tool) && (controlEnabled || !PAGE_ACTION_TOOLS.has(tool));
}

/** Files, IDE, integrations (Metrika / Google / RSYa), SSH, MCP, memory. */
const CORE_TOOLS = new Set([
  'list_folder',
  'read_file',
  'read_document',
  'write_document',
  'office_inspect',
  'office_edit',
  'sheet_overview',
  'sheet_find',
  'sheet_read',
  'sheet_query',
  'sheet_write',
  'sheet_tabs',
  'sheet_format',
  'sheet_undo',
  'sheet_structure',
  'doc_overview',
  'doc_find',
  'doc_read',
  'doc_edit',
  'doc_export',
  'doc_undo',
  'upload_file',
  'write_file',
  'move_path',
  'copy_path',
  'delete_path',
  'search_files',
  'codebase_search',
  'apply_composer',
  'git_status',
  'git_diff',
  'git_commit',
  'git_pr',
  'checkpoint_restore',
  'rules_read',
  'mcp_list_tools',
  'mcp_call',
  'development_guide',
  'deep_analysis',
  'schedule_task',
  'team_review',
  'mcp_find_tools',
  'mcp_use_tool',
  'run_terminal',
  'exec_command',
  'write_stdin',
  'network_diagnostics',
  'system_diagnostics',
  'clipboard_read',
  'clipboard_write',
  'desktop_screenshot',
  'open_system_settings',
  'app_diagnostics',
  'process_diagnostics',
  'app_control',
  'mac_apps',
  'mac_snapshot',
  'mac_action',
  'serve_folder',
  'open_path',
  'open_url',
  'system_info',
  'macos_setting',
  'ssh_list',
  'ssh_exec',
  'sftp_list',
  'sftp_read',
  'sftp_write',
  'metrika_status',
  'metrika_query',
  'metrika_manage',
  'google_status',
  'google_docs',
  'google_sheets',
  'rsya_query',
  'assistant_briefing',
  'corp_ask',
  'generate_image',
  'generate_video',
  'memory_read',
  'memory_write',
  'edit_file',
  'apply_patch',
  'glob_files',
  'grep_files',
  'web_search',
  'web_fetch',
  'todo_write',
  'ask_user',
  'delegate_review',
]);

/** Both agents share the full toolbox — sidebar additionally specializes in the open page. */
const ALL_TOOLS = new Set([...CORE_TOOLS, ...BROWSER_TOOLS]);

if (process.platform === 'win32') {
  for (const name of ['mac_apps', 'mac_snapshot', 'mac_action', 'macos_setting', 'open_system_settings',
    'desktop_screenshot']) ALL_TOOLS.delete(name);
  for (const name of ['win_apps', 'win_snapshot', 'win_action']) ALL_TOOLS.add(name);
}

const WEB_TOOLS = ALL_TOOLS;
const SYSTEM_TOOLS = ALL_TOOLS;

function normalizeToolProfile(profile) {
  return profile === 'web' ? 'web' : 'system';
}

function toolsForProfile(_profile) {
  return ALL_TOOLS;
}

function isToolAllowed(profile, toolName) {
  if (profile !== 'web' && profile !== 'system') return false;
  return ALL_TOOLS.has(String(toolName || ''));
}

function assertToolAllowed(profile, toolName) {
  if (profile !== 'web' && profile !== 'system') {
    throw new Error('Профиль инструментов агента не задан');
  }
  if (!isToolAllowed(profile, toolName)) {
    const name = String(toolName || '');
    throw new Error(
      `Неизвестный инструмент «${name}». Используй list_folder / read_file / write_file / browser_snapshot / browser_click / metrika_query / google_docs / run_terminal.`
    );
  }
}

module.exports = {
  BROWSER_TOOLS,
  PAGE_ACTION_TOOLS,
  isSidebarToolAllowed,
  CORE_TOOLS,
  ALL_TOOLS,
  WEB_TOOLS,
  SYSTEM_TOOLS,
  normalizeToolProfile,
  toolsForProfile,
  isToolAllowed,
  assertToolAllowed,
};
