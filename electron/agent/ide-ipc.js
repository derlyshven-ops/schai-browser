'use strict';

const { loadConfig } = require('./config');
const ideFs = require('./ide-fs');
const composer = require('./composer');
const codeIndex = require('./code-index');
const git = require('./git-service');
const terminals = require('./terminal-sessions');
const checkpoints = require('./checkpoints');
const rulesStore = require('./rules-store');
const mcp = require('./mcp-registry');
const bgJobs = require('./bg-jobs');
const lsp = require('./lsp-host');

const CHANNELS = [
  'schai:ide-list-dir',
  'schai:ide-read-file',
  'schai:ide-write-file',
  'schai:ide-reveal-in-folder',
  'schai:ide-sftp-list',
  'schai:ide-sftp-read',
  'schai:ide-sftp-write',
  'schai:ide-composer-parse',
  'schai:ide-composer-preview',
  'schai:ide-composer-apply',
  'schai:ide-index-build',
  'schai:ide-index-search',
  'schai:ide-completions',
  'schai:ide-git-status',
  'schai:ide-git-diff',
  'schai:ide-git-commit',
  'schai:ide-git-log',
  'schai:ide-git-pr',
  'schai:client-status',
  'schai:client-install',
  'schai:ide-term-create',
  'schai:ide-term-resize',
  'schai:ide-term-write',
  'schai:ide-term-run',
  'schai:ide-term-kill',
  'schai:ide-term-list',
  'schai:ide-checkpoints',
  'schai:ide-checkpoint-restore',
  'schai:ide-rules-get',
  'schai:ide-rules-save',
  'schai:ide-mcp-list',
  'schai:ide-mcp-set',
  'schai:ide-mcp-add',
  'schai:ide-bg-list',
  'schai:ide-bg-start',
  'schai:ide-context-resolve',
  'schai:ide-inline-edit',
  'schai:ide-layout-get',
  'schai:ide-layout-save',
  'schai:ide-mcp-probe',
  'schai:ide-mcp-call',
  'schai:ide-mcp-resources',
  'schai:ide-mcp-resource-read',
  'schai:ide-mcp-prompts',
  'schai:ide-lsp-status',
  'schai:ide-lsp-open',
  'schai:ide-lsp-completion',
  'schai:ide-lsp-hover',
  'schai:ide-lsp-definition',
];

function workspaceOf(userData) {
  return loadConfig(userData()).workspace;
}

function registerIdeIpc({ userData, mainWindow, runBackgroundAgent, syncSiteSession }) {
  const { ipcMain } = require('electron');
  ipcMain.handle('schai:ide-list-dir', async (_e, dirPath) =>
    ideFs.listDir(dirPath, workspaceOf(userData))
  );
  ipcMain.handle('schai:ide-read-file', async (_e, filePath) =>
    ideFs.readFile(filePath, workspaceOf(userData))
  );
  ipcMain.handle('schai:ide-write-file', async (_e, payload) =>
    ideFs.writeFile(payload?.path, payload?.content, workspaceOf(userData))
  );
  ipcMain.handle('schai:ide-reveal-in-folder', async (_e, filePath) => {
    const { shell } = require('electron');
    const fs = require('fs');
    const path = require('path');
    const target = path.resolve(String(filePath || ''));
    if (!target || !fs.existsSync(target)) {
      throw new Error(`Файл не найден: ${target || '(пусто)'}`);
    }
    shell.showItemInFolder(target);
    return { ok: true, path: target };
  });
  ipcMain.handle('schai:ide-sftp-list', async (_e, payload) =>
    ideFs.sftpListDir(userData(), payload?.hostId, payload?.path, { win: mainWindow() })
  );
  ipcMain.handle('schai:ide-sftp-read', async (_e, payload) =>
    ideFs.sftpReadFile(userData(), payload?.hostId, payload?.path, { win: mainWindow() })
  );
  ipcMain.handle('schai:ide-sftp-write', async (_e, payload) =>
    ideFs.sftpWriteFile(userData(), payload?.hostId, payload?.path, payload?.content, {
      win: mainWindow(),
    })
  );

  ipcMain.handle('schai:ide-composer-parse', async (_e, text) => composer.parseComposerPlan(text));
  ipcMain.handle('schai:ide-composer-preview', async (_e, payload) => {
    const edits = payload?.files || composer.parseComposerPlan(payload?.text || '').files;
    return composer.buildApplyPreview(edits, workspaceOf(userData));
  });
  ipcMain.handle('schai:ide-composer-apply', async (_e, payload) => {
    const edits = payload?.files || [];
    const result = await composer.applyEdits(userData(), edits, workspaceOf(userData), {
      checkpointLabel: payload?.label || 'composer',
    });
    await rulesStore.runHooks(workspaceOf(userData), 'afterApply', {
      checkpointId: result.checkpointId,
    });
    return result;
  });

  ipcMain.handle('schai:ide-index-build', async () => {
    const ws = workspaceOf(userData);
    if (!ws) return { ok: false, error: 'no-workspace' };
    return codeIndex.buildIndex(ws, { force: true });
  });
  ipcMain.handle('schai:ide-index-search', async (_e, query) => {
    await codeIndex.ensureIndex(workspaceOf(userData));
    return codeIndex.searchIndex(workspaceOf(userData), query);
  });
  ipcMain.handle('schai:ide-completions', async (_e, prefix) => {
    await codeIndex.ensureIndex(workspaceOf(userData));
    return codeIndex.suggestCompletions(workspaceOf(userData), prefix);
  });

  ipcMain.handle('schai:ide-lsp-status', async () => lsp.lspStatus(workspaceOf(userData)));
  ipcMain.handle('schai:ide-lsp-open', async (_e, payload) =>
    lsp.lspDidOpen(workspaceOf(userData), payload?.path, payload?.text || '')
  );
  ipcMain.handle('schai:ide-lsp-completion', async (_e, payload) =>
    lsp.lspCompletion(
      workspaceOf(userData),
      payload?.path,
      payload?.text || '',
      payload?.position || { line: 0, character: 0 }
    )
  );
  ipcMain.handle('schai:ide-lsp-hover', async (_e, payload) =>
    lsp.lspHover(
      workspaceOf(userData),
      payload?.path,
      payload?.text || '',
      payload?.position || { line: 0, character: 0 }
    )
  );
  ipcMain.handle('schai:ide-lsp-definition', async (_e, payload) =>
    lsp.lspDefinition(
      workspaceOf(userData),
      payload?.path,
      payload?.text || '',
      payload?.position || { line: 0, character: 0 }
    )
  );

  ipcMain.handle('schai:ide-git-status', async () => git.status(workspaceOf(userData)));
  ipcMain.handle('schai:ide-git-diff', async (_e, payload) =>
    git.diff(workspaceOf(userData), payload || {})
  );
  ipcMain.handle('schai:ide-git-commit', async (_e, message) => {
    await rulesStore.runHooks(workspaceOf(userData), 'beforeCommit', { message });
    return git.commit(workspaceOf(userData), message);
  });
  ipcMain.handle('schai:ide-git-log', async (_e, limit) => git.log(workspaceOf(userData), limit));
  ipcMain.handle('schai:ide-git-pr', async (_e, payload) =>
    git.createPr(workspaceOf(userData), payload || {})
  );

  const clients = require('./subscription-cli');
  ipcMain.handle('schai:client-status',(_,accounts)=>accounts===true ? require('./subscription-model').accounts(userData()) : clients.status(userData()));
  ipcMain.handle('schai:client-install',(e,id)=>clients.install(userData(),id,progress=>{
    if (!e.sender.isDestroyed()) e.sender.send('schai:client-progress',progress);
  }));
  ipcMain.handle('schai:ide-term-create', async (_e, payload) => {
    if (payload?.client != null && (payload.hostId != null || payload.cwd != null))
      throw Error('Клиент использует локальный проект');
    const session = payload?.client != null
      ? clients.start(userData(),payload.client,payload.mode)
      : payload?.hostId != null
      ? await terminals.createSshSession({ userDataPath: userData(), hostId: payload.hostId, win: mainWindow() })
      : terminals.createSession({ cwd: payload?.cwd || workspaceOf(userData) });
    if (_e.sender.isDestroyed() || _e.senderFrame !== _e.sender.mainFrame) {
      terminals.killSession(session.id);
      throw Error('Вкладка закрыта');
    }
    const s = terminals.getSession(session.id);
    if (s) {
      s.owner = _e.sender;
      const send = data => {
        if (!s.owner.isDestroyed()) s.owner.send('schai:ide-term-event',{ ...data, id:session.id });
      };
      const close = () => terminals.killSession(session.id);
      s.owner.once('destroyed', close);
      s.bus.on('data', text => send({type:'data',text}));
      s.bus.on('exit', code => {
        s.owner.removeListener('destroyed', close);
        send({type:'exit',code});
      });
    }
    if (!s) throw Error('Соединение закрыто');
    return { ...session, initialOutput: s.buffer };
  });
  const owned = (e,id) => {
    if (terminals.getSession(id)?.owner !== e.sender) throw Error('Терминал недоступен');
    return id;
  };
  ipcMain.handle('schai:ide-term-resize',(e,p)=>terminals.resize(owned(e,p.id),p.cols,p.rows));
  ipcMain.handle('schai:ide-term-write',(e,p)=>terminals.writeSession(owned(e,p.id),p.data));
  ipcMain.handle('schai:ide-term-run',(e,p)=>terminals.runCommand(owned(e,p.id),p.command));
  ipcMain.handle('schai:ide-term-kill',(e,id)=>terminals.killSession(owned(e,id)));
  ipcMain.handle('schai:ide-term-list', e=>terminals.listSessions().filter(s=>terminals.getSession(s.id)?.owner===e.sender));

  ipcMain.handle('schai:ide-checkpoints', async () => checkpoints.listCheckpoints(userData()));
  ipcMain.handle('schai:ide-checkpoint-restore', async (_e, id) =>
    checkpoints.restoreCheckpoint(userData(), id)
  );

  ipcMain.handle('schai:ide-rules-get', async () => rulesStore.load(workspaceOf(userData)));
  ipcMain.handle('schai:ide-rules-save', async (_e, patch) =>
    rulesStore.save(workspaceOf(userData), patch || {})
  );

  ipcMain.handle('schai:ide-mcp-list', async (_e,sync) => {
    if (sync===true) await syncSiteSession?.();
    return mcp.listMarketplace(userData());
  });
  ipcMain.handle('schai:ide-mcp-set', async (_e, payload) =>
    mcp.setEnabled(userData(), payload?.id, !!payload?.enabled)
  );
  ipcMain.handle('schai:ide-mcp-add', async (_e, server) => mcp.addServer(userData(), server || {}));
  ipcMain.handle('schai:ide-mcp-probe', async (_e, serverId) =>
    mcp.probeServer(userData(), serverId)
  );
  ipcMain.handle('schai:ide-mcp-call', async (_e, payload) =>
    mcp.callServerTool(userData(), payload?.serverId, payload?.tool, payload?.args || {})
  );
  ipcMain.handle('schai:ide-mcp-resources', async (_e, serverId) =>
    mcp.listServerResources(userData(), serverId)
  );
  ipcMain.handle('schai:ide-mcp-resource-read', async (_e, payload) =>
    mcp.readServerResource(userData(), payload?.serverId, payload?.uri)
  );
  ipcMain.handle('schai:ide-mcp-prompts', async (_e, serverId) =>
    mcp.listServerPrompts(userData(), serverId)
  );
  ipcMain.handle('schai:ide-layout-get', async () => {
    const cfg = loadConfig(userData());
    return cfg.ideLayout || {};
  });
  ipcMain.handle('schai:ide-layout-save', async (_e, layout) => {
    const { saveConfig } = require('./config');
    return saveConfig(userData(), { ideLayout: layout || {} }).ideLayout;
  });

  ipcMain.handle('schai:ide-bg-list', async () => bgJobs.listJobs());
  ipcMain.handle('schai:ide-bg-start', async (_e, payload) => {
    const job = bgJobs.createJob({
      title: payload?.title || 'Background agent',
      prompt: payload?.prompt || '',
    });
    bgJobs.updateJob(job.id, { status: 'running', logLine: 'Старт…' });
    if (typeof runBackgroundAgent === 'function') {
      setImmediate(async () => {
        try {
          const result = await runBackgroundAgent(job.prompt, {
            onLog: (line) => bgJobs.updateJob(job.id, { logLine: line }),
          });
          bgJobs.updateJob(job.id, {
            status: 'done',
            resultPreview: String(result?.summary || result || '').slice(0, 2000),
            logLine: 'Готово',
          });
        } catch (err) {
          bgJobs.updateJob(job.id, {
            status: 'error',
            resultPreview: String(err.message || err),
            logLine: 'Ошибка',
          });
        }
      });
    }
    return job;
  });

  ipcMain.handle('schai:ide-context-resolve', async (_e, mentions) => {
    const ws = workspaceOf(userData);
    const out = [];
    for (const m of mentions || []) {
      const type = m.type || 'file';
      if (type === 'file' || type === 'folder') {
        try {
          if (type === 'folder') out.push(await ideFs.listDir(m.path, ws));
          else out.push(await ideFs.readFile(m.path, ws));
        } catch (err) {
          out.push({ error: err.message, path: m.path, type });
        }
      } else if (type === 'git') {
        out.push(await git.status(ws));
      } else if (type === 'web') {
        out.push({ type: 'web', url: m.path || m.url, note: 'Откройте URL во вкладке для browser tools' });
      } else if (type === 'symbol' || type === 'search') {
        await codeIndex.ensureIndex(ws);
        out.push(await codeIndex.searchIndex(ws, m.query || m.path || ''));
      }
    }
    return out;
  });

  ipcMain.handle('schai:ide-inline-edit', async (_e, payload) => {
    // Returns a structured request for the renderer to send to the agent;
    // actual model call goes through normal ask() with a crafted prompt.
    const selection = String(payload?.selection || '');
    const instruction = String(payload?.instruction || '');
    const filePath = payload?.path || '';
    return {
      prompt:
        `Inline edit для файла ${filePath || '(буфер)'}.\n` +
        `Инструкция: ${instruction}\n\n` +
        `Фрагмент:\n\`\`\`\n${selection}\n\`\`\`\n\n` +
        `Верни ТОЛЬКО замену фрагмента в fenced block с path=${filePath || 'snippet'}.`,
      path: filePath,
      selection,
      instruction,
    };
  });

  return CHANNELS;
}

module.exports = { registerIdeIpc, CHANNELS };
