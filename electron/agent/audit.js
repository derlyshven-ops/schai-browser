'use strict';

const fs = require('fs');
const path = require('path');

function auditPath(userDataPath) {
  return path.join(userDataPath, 'agent-audit.log');
}

function redactArgs(tool, args) {
  if (!args || typeof args !== 'object') return args;
  const out = { ...args };
  if (tool === 'browser_type') {
    if (out.allowPassword || /pass|pwd|secret/i.test(String(out.ref || ''))) {
      out.text = `[redacted length=${String(args.text || '').length}]`;
    } else if (String(out.text || '').length > 120) {
      out.text = String(out.text).slice(0, 120) + '…';
    }
  }
  if (tool === 'ssh_exec' || tool === 'run_terminal') {
    const cmd = String(out.command || '');
    out.command =
      cmd.length > 160 ? `${cmd.slice(0, 160)}…` : cmd;
    if (Array.isArray(out.args) && out.args.length > 8) {
      out.args = out.args.slice(0, 8).concat(['…']);
    }
  }
  if (tool === 'sftp_write' && out.content != null) {
    out.content = `[redacted length=${String(args.content || '').length}]`;
  }
  if (tool === 'write_file' && out.content != null) {
    const c = String(args.content || '');
    out.content = c.length > 200 ? `${c.slice(0, 200)}…` : c;
  }
  if (out.password) out.password = '[redacted]';
  if (out.apiKey) out.apiKey = '[redacted]';
  if (out.privateKey) out.privateKey = '[redacted]';
  if (out.passphrase) out.passphrase = '[redacted]';
  return out;
}

function appendAudit(userDataPath, entry) {
  const safe = { ...entry };
  if (safe.args) safe.args = redactArgs(safe.tool, safe.args);
  if (safe.reason && String(safe.reason).length > 300) {
    safe.reason = String(safe.reason).slice(0, 300) + '…';
  }
  // Never persist tool stdout/stderr bodies in the audit log.
  delete safe.result;
  delete safe.stdout;
  delete safe.stderr;
  delete safe.summary;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    ...safe,
  });
  try {
    fs.appendFileSync(auditPath(userDataPath), line + '\n', 'utf8');
  } catch (_) {
    /* ignore disk errors */
  }
}

function readAuditTail(userDataPath, limit = 100) {
  try {
    const raw = fs.readFileSync(auditPath(userDataPath), 'utf8');
    return raw
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return { raw: l };
        }
      });
  } catch {
    return [];
  }
}

module.exports = { appendAudit, readAuditTail, auditPath };
