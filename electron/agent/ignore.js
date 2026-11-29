'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_IGNORE = [
  'node_modules',
  '.git',
  'dist',
  'build',
  '.cache',
  '*.exe',
  '*.dll',
  '*.bin',
  '.env',
  '.env.*',
];

function loadIgnoreRules(workspace) {
  const rules = [...DEFAULT_IGNORE];
  try {
    const p = path.join(workspace, '.schaiignore');
    if (fs.existsSync(p)) {
      for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (t && !t.startsWith('#')) rules.push(t);
      }
    }
  } catch (_) {
    /* defaults */
  }
  return rules;
}

function matchRule(relPath, rule) {
  const normalized = relPath.replace(/\\/g, '/');
  if (rule.startsWith('*.')) {
    return normalized.toLowerCase().endsWith(rule.slice(1).toLowerCase());
  }
  if (rule.includes('*')) {
    const re = new RegExp(
      '^' +
        rule
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*') +
        '$',
      'i'
    );
    return re.test(normalized) || re.test(path.basename(normalized));
  }
  return (
    normalized === rule ||
    normalized.startsWith(rule + '/') ||
    normalized.split('/').includes(rule)
  );
}

function isIgnored(workspace, absPath, rules = loadIgnoreRules(workspace)) {
  const rel = path.relative(workspace, absPath).replace(/\\/g, '/');
  if (rel.startsWith('..')) return true;
  return rules.some((r) => matchRule(rel, r) || matchRule(path.basename(absPath), r));
}

module.exports = { loadIgnoreRules, isIgnored, DEFAULT_IGNORE };
