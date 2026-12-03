const { app, BrowserWindow, ipcMain, dialog, globalShortcut, screen, shell, clipboard, net } = require('electron');
const path = require('path');
const fs = require('fs');
const dns = require('dns').promises;
const { spawn } = require('child_process');
const { Db } = require('./db');
const { Brain } = require('./brain');
const { createWorker } = require('tesseract.js');

let win;
let floatWin;
let db;
let brain;
let worker;
let cloud = { enabled: false, baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' };
let localLlm = { enabled: false, baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2:3b', apiKey: '' };
let pttDown = false;

function log(...args) {
  try {
    const line = `[${new Date().toISOString()}] ${args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')}\n`;
    fs.appendFileSync(path.join(app.getPath('userData'), 'kobita.log'), line, 'utf8');
  } catch (_) {}
}
process.on('uncaughtException', (e) => log('uncaughtException', e?.stack || e));
process.on('unhandledRejection', (e) => log('unhandledRejection', e?.stack || e));

function cloudPath() { return path.join(app.getPath('userData'), 'cloud.json'); }
function llmPath() { return path.join(app.getPath('userData'), 'local-llm.json'); }
let lastOnlineCheck = { ts: 0, online: false };
async function checkInternet() {
  const now = Date.now();
  if (now - lastOnlineCheck.ts < 15000) return lastOnlineCheck.online;
  let online = false;
  try {
    if (net && typeof net.isOnline === 'function') online = net.isOnline();
  } catch (_) {}
  if (!online) {
    try { await dns.lookup('dns.google'); online = true; } catch (_) {}
  }
  if (!online) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const r = await fetch('https://www.gstatic.com/generate_204', { method: 'GET', signal: ctrl.signal });
      clearTimeout(t);
      online = r && (r.status === 204 || r.ok);
    } catch (_) {}
  }
  lastOnlineCheck = { ts: now, online };
  return online;
}
function loadCloud() {
  try { cloud = { ...cloud, ...JSON.parse(fs.readFileSync(cloudPath(), 'utf8')) }; } catch (_) {}
  try { localLlm = { ...localLlm, ...JSON.parse(fs.readFileSync(llmPath(), 'utf8')) }; } catch (_) {}
}
function saveCloud(next) {
  cloud = { ...cloud, ...next };
  fs.writeFileSync(cloudPath(), JSON.stringify(cloud, null, 2), 'utf8');
  return cloud;
}
function saveLocalLlm(next) {
  localLlm = { ...localLlm, ...next };
  fs.writeFileSync(llmPath(), JSON.stringify(localLlm, null, 2), 'utf8');
  return localLlm;
}
async function chatCompletion(cfg, messages, timeoutMs = 45000) {
  let base = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('Missing base URL');
  const endpoint = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  const key = String(cfg.apiKey || '').trim();
  if (key) headers.Authorization = 'Bearer ' + key;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: 'POST', headers, signal: ctrl.signal,
      body: JSON.stringify({ model: String(cfg.model || '').trim() || 'gpt-4o-mini', temperature: 0.7, messages })
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch (_) { throw new Error('Invalid JSON response'); }
    if (!res.ok) throw new Error(json?.error?.message || text.slice(0, 200) || ('HTTP ' + res.status));
    const content = json?.choices?.[0]?.message?.content;
    if (!content || !String(content).trim()) throw new Error('Empty response');
    return String(content).trim();
  } finally { clearTimeout(t); }
}

function sendToWindows(channel, payload) {
  for (const w of [win, floatWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1020,
    minHeight: 680,
    backgroundColor: '#0b1220',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);

  const ses = win.webContents.session;
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media' || permission === 'microphone' || permission === 'audioCapture') return callback(true);
    callback(false);
  });
  ses.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media' || permission === 'microphone' || permission === 'audioCapture';
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

function createFloatWindow() {
  if (floatWin && !floatWin.isDestroyed()) return floatWin;
  const pos = getFloatPos();
  floatWin = new BrowserWindow({
    width: 180, height: 220, x: pos.x, y: pos.y,
    frame: false, transparent: true, alwaysOnTop: true, resizable: false, skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  floatWin.setAlwaysOnTop(true, 'screen-saver');
  floatWin.loadFile(path.join(__dirname, 'float.html'));
  floatWin.on('moved', () => {
    if (!floatWin || floatWin.isDestroyed()) return;
    const b = floatWin.getBounds();
    db?.setSetting('floatX', String(b.x)); db?.setSetting('floatY', String(b.y));
  });
  floatWin.on('closed', () => { floatWin = null; });
  return floatWin;
}

function getFloatPos() {
  const d = screen.getPrimaryDisplay().workAreaSize;
  const x = Number(db?.getSetting('floatX', String(d.width - 220)) || d.width - 220);
  const y = Number(db?.getSetting('floatY', String(d.height - 280)) || d.height - 280);
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

function registerPtt() {
  globalShortcut.unregisterAll();
  const accel = db?.getSetting('pttShortcut', 'CommandOrControl+Space') || 'CommandOrControl+Space';
  const enabled = db?.getSetting('pttEnabled', 'true') !== 'false';
  if (!enabled) return;
  try {
    globalShortcut.register(accel, () => {
      if (pttDown) return;
      pttDown = true;
      sendToWindows('kobita:ptt', { down: true });
      setTimeout(() => { pttDown = false; }, 400); // debounce key repeat
    });
  } catch (_) {}
}

const ALLOWED_APPS = new Map([
  ['notepad', 'notepad.exe'],
  ['notepad.exe', 'notepad.exe'],
  ['calculator', 'calc.exe'],
  ['calc', 'calc.exe'],
  ['calc.exe', 'calc.exe'],
  ['explorer', 'explorer.exe'],
  ['explorer.exe', 'explorer.exe'],
  ['cmd', 'cmd.exe'],
  ['powershell', 'powershell.exe'],
  ['chrome', 'chrome.exe'],
  ['msedge', 'msedge.exe'],
  ['edge', 'msedge.exe'],
]);

function isSafeHttpUrl(value) {
  try { const u = new URL(String(value)); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
}
function permittedRoots() {
  return [app.getPath('documents'), app.getPath('desktop'), app.getPath('downloads'), app.getPath('userData')].map(p => path.resolve(p).toLowerCase());
}
function isPermittedPath(target) {
  const resolved = path.resolve(String(target || ''));
  const low = resolved.toLowerCase();
  return permittedRoots().some(r => low === r || low.startsWith(r + path.sep));
}

async function runAgentAction(payload = {}) {
  const action = String(payload?.action || '');
  const arg = String(payload?.arg || '').trim();
  const dangerous = ['delete', 'format', 'shutdown', 'rm ', 'rmdir', 'del ', 'remove-item', 'format-volume'];
  const lowerArg = arg.toLowerCase();
  if (dangerous.some(d => action.toLowerCase().includes(d) || lowerArg.includes(d))) {
    return { ok:false, message:'Blocked: potentially dangerous action. Please perform it manually.' };
  }
  try {
    if (action === 'openApp') {
      if (!arg) return { ok:false, message:'No app specified' };
      const key = arg.toLowerCase();
      if (key === 'chrome' || key === 'browser' || key === 'default browser') {
        await shell.openExternal('https://www.google.com');
        return { ok:true, message:'Opened browser' };
      }
      const exe = ALLOWED_APPS.get(key);
      if (!exe) return { ok:false, message:'App not in allowed list. Allowed: notepad, calculator, explorer, chrome/browser, edge, powershell, cmd.' };
      const p = spawn(exe, [], { detached:true, stdio:'ignore', shell:false });
      p.on('error', () => {});
      p.unref();
      return { ok:true, message:`Opened ${exe}` };
    }
    if (action === 'openFolder') {
      if (!arg) return { ok:false, message:'No folder specified' };
      let target = arg;
      const alias = arg.toLowerCase();
      if (alias === 'documents') target = app.getPath('documents');
      if (alias === 'desktop') target = app.getPath('desktop');
      if (alias === 'downloads') target = app.getPath('downloads');
      if (!isPermittedPath(target)) return { ok:false, message:'Folder outside permitted directories.' };
      const err = await shell.openPath(target);
      if (err) return { ok:false, message: String(err) };
      return { ok:true, message:`Opened folder ${target}` };
    }
    if (action === 'openUrl') {
      if (!arg) return { ok:false, message:'No URL specified' };
      if (!isSafeHttpUrl(arg)) return { ok:false, message:'Only http/https URLs are allowed.' };
      await shell.openExternal(arg);
      return { ok:true, message:`Opened ${arg}` };
    }
    if (action === 'createTextFile') {
      const target = arg || path.join(app.getPath('documents'), 'kobita-note.txt');
      if (!isPermittedPath(target)) return { ok:false, message:'File path outside permitted directories.' };
      if (fs.existsSync(target) && !payload?.overwrite) return { ok:false, message:'File already exists. Choose a new file name/path.' };
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(payload?.content || ''), 'utf8');
      return { ok:true, message:`Created ${target}` };
    }
    if (action === 'readFile') {
      if (!arg) return { ok:false, message:'No file specified' };
      if (!isPermittedPath(arg)) return { ok:false, message:'File outside permitted directories.' };
      const text = fs.readFileSync(arg, 'utf8');
      return { ok:true, message:text.slice(0, 4000) };
    }
    if (action === 'listFiles') {
      const base = arg || app.getPath('documents');
      if (!isPermittedPath(base)) return { ok:false, message:'Folder outside permitted directories.' };
      const items = fs.readdirSync(base, { withFileTypes: true }).slice(0, 100).map(d => (d.isDirectory() ? '[D] ' : '[F] ') + d.name);
      return { ok:true, message: items.join('\n') || '(empty)' };
    }
    return { ok:false, message:'Unsupported action' };
  } catch (e) {
    return { ok:false, message: e.message || String(e) };
  }
}

function getTessdataPath() {
  const dev = path.join(__dirname, 'tessdata');
  const prod = path.join(process.resourcesPath, 'tessdata');
  return fs.existsSync(prod) ? prod : dev;
}

async function ensureWorker() {
  if (worker) return worker;
  const langPath = getTessdataPath();
  worker = await createWorker(['ben', 'eng'], 1, {
    langPath,
    gzip: false,
    cachePath: langPath,
    logger: () => {},
  });
  return worker;
}

app.whenReady().then(() => {
  const dbPath = path.join(app.getPath('userData'), 'kobita.db');
  db = new Db(dbPath);
  brain = new Brain(db);
  loadCloud();

  function buildSystemPrompt() {
    const persona = db.getSetting('persona', 'Personal Assistant');
    const aiName = db.getSetting('aiName', 'Kobita');
    const userName = db.getSetting('userName', '');
    const style = db.getSetting('style', 'friendly');
    const mem = db.listMemories('', 8).map(m => `- [${m.kind}] ${m.content}`).join('\n');
    return `You are ${aiName}, a ${persona}. Style: ${style}. User name: ${userName || 'unknown'}.
Reply in the same language as the user when possible (Bangla or English). Keep answers clear and concise.
Be honest when you do not know. You are a desktop assistant; prefer safe, confirmed actions.
Relevant memories:\n${mem || '- none'}`;
  }

  async function localLlmReply(prompt) {
    const recent = db.getMessages(db.ensureConversation('New Chat'), 12)
      .filter(m => m && m.content)
      .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 1200) }));
    const messages = [{ role: 'system', content: buildSystemPrompt() }, ...recent.slice(-10), { role: 'user', content: prompt }];
    return chatCompletion(localLlm, messages, 60000);
  }

  async function cloudReply(prompt) {
    const messages = [{ role: 'system', content: buildSystemPrompt() }, { role: 'user', content: prompt }];
    return chatCompletion(cloud, messages, 45000);
  }

  ipcMain.handle('kobita:reply', async (_e, text) => {
    const prompt = String(text || '').trim();
    const convId = db.ensureConversation('New Chat');
    if (prompt) db.addMessage(convId, 'user', prompt);

    const memEnabled = db.getSetting('memoryEnabled', 'true') !== 'false';
    if (memEnabled) {
      const m1 = prompt.match(/(?:my name is|\u0986\u09AE\u09BE\u09B0 \u09A8\u09BE\u09AE)\s+(.+)/i);
      if (m1) db.addMemory('profile', `User name: ${m1[1].trim()}`, 'name');
    }

    let reply;
    const local = brain.reply(prompt);
    const cloudReady = cloud.enabled && String(cloud.apiKey || '').trim();
    const localLlmReady = localLlm.enabled && String(localLlm.baseUrl || '').trim();
    const online = cloudReady ? await checkInternet() : false;
    try {
      if (cloudReady && online) {
        reply = await cloudReply(prompt);
        db.addHistory('user_cloud', prompt); db.addHistory('bot_cloud', reply);
      } else if (localLlmReady) {
        reply = await localLlmReply(prompt);
        db.addHistory('user_llm', prompt); db.addHistory('bot_llm', reply);
      } else if (cloudReady && !online) {
        reply = `[Offline: internet unavailable, cloud skipped]\n\n${local}`;
      } else {
        reply = local;
      }
    } catch (e) {
      log('reply-fallback', e);
      if (cloudReady && online && localLlmReady) {
        try {
          reply = await localLlmReply(prompt);
          db.addHistory('user_llm_fallback', prompt); db.addHistory('bot_llm_fallback', reply);
        } catch (e2) {
          log('local-llm-fallback', e2);
          reply = `[Cloud error: ${e.message || e}]\n[Local LLM error: ${e2.message || e2}]\n\n${local}`;
        }
      } else {
        const label = cloudReady && online ? 'Cloud' : 'Local LLM';
        reply = `[${label} error: ${e.message || e}]\n\n${local}`;
      }
    }
    if (reply) db.addMessage(convId, 'assistant', reply);
    return reply;
  });
  ipcMain.handle('kobita:stats', () => ({ learned: db.vocabSize(), pages: db.pageCount() }));
  ipcMain.handle('kobita:lastBook', () => db.lastBook() || '');
  ipcMain.handle('kobita:getCloud', () => ({ ...cloud, apiKey: cloud.apiKey ? '***saved***' : '', hasApiKey: !!String(cloud.apiKey || '').trim() }));
  ipcMain.handle('kobita:setCloud', (_e, next) => {
    const prev = { ...cloud };
    const incoming = next && typeof next === 'object' ? next : {};
    const key = incoming.apiKey === '***saved***' ? prev.apiKey : String(incoming.apiKey || '').trim();
    return saveCloud({
      enabled: !!incoming.enabled,
      baseUrl: String(incoming.baseUrl || prev.baseUrl || 'https://api.openai.com/v1').trim() || 'https://api.openai.com/v1',
      apiKey: key,
      model: String(incoming.model || prev.model || 'gpt-4o-mini').trim() || 'gpt-4o-mini',
    });
  });
  ipcMain.handle('kobita:pickImages', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Select book page images',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'] }],
    });
    if (res.canceled) return [];
    return res.filePaths;
  });

  ipcMain.handle('kobita:getState', () => {
    const s = db.getSettings();
    const convId = db.ensureConversation('New Chat');
    return {
      settings: s,
      cloud: { ...cloud, apiKey: cloud.apiKey ? '***saved***' : '', hasApiKey: !!String(cloud.apiKey || '').trim() },
      localLlm: { ...localLlm, apiKey: localLlm.apiKey ? '***saved***' : '', hasApiKey: !!String(localLlm.apiKey || '').trim() },
      stats: { learned: db.vocabSize(), pages: db.pageCount() },
      conversations: db.listConversations(100),
      currentConversationId: convId,
      messages: db.getMessages(convId, 300),
      memories: db.listMemories('', 200),
    };
  });
  ipcMain.handle('kobita:getConnectivity', async () => ({ online: await checkInternet() }));
  ipcMain.handle('kobita:setSetting', (_e, { key, value }) => { db.setSetting(String(key), String(value ?? '')); if (key==='pttShortcut'||key==='pttEnabled') registerPtt(); return true; });
  ipcMain.handle('kobita:newConversation', () => { const id=db.newConversation('New Chat'); return { id, messages: [] }; });
  ipcMain.handle('kobita:openConversation', (_e, id) => { db.setSetting('currentConversationId', String(id)); return db.getMessages(Number(id), 300); });
  ipcMain.handle('kobita:listMemories', (_e, q='') => db.listMemories(q, 300));
  ipcMain.handle('kobita:addMemory', (_e, m) => { db.addMemory(m?.kind||'note', m?.content||'', m?.tags||''); return db.listMemories('',300); });
  ipcMain.handle('kobita:updateMemory', (_e, {id, content}) => { db.updateMemory(Number(id), content); return db.listMemories('',300); });
  ipcMain.handle('kobita:deleteMemory', (_e, id) => { db.deleteMemory(Number(id)); return db.listMemories('',300); });
  ipcMain.handle('kobita:exportMemories', async () => {
    const res = await dialog.showSaveDialog(win, { title:'Export memories', defaultPath:'kobita-memories.json', filters:[{name:'JSON', extensions:['json']}] });
    if (res.canceled || !res.filePath) return { ok:false };
    fs.writeFileSync(res.filePath, JSON.stringify(db.exportMemories(), null, 2), 'utf8');
    return { ok:true, filePath: res.filePath };
  });
  ipcMain.handle('kobita:importMemories', async () => {
    const res = await dialog.showOpenDialog(win, { title:'Import memories', properties:['openFile'], filters:[{name:'JSON', extensions:['json']}] });
    if (res.canceled || !res.filePaths[0]) return { ok:false };
    const items = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'));
    db.importMemories(items); return { ok:true, memories: db.listMemories('',300) };
  });
  ipcMain.handle('kobita:showMain', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
  ipcMain.handle('kobita:toggleFloat', (_e, show) => { if (show) createFloatWindow().show(); else if (floatWin && !floatWin.isDestroyed()) floatWin.hide(); db.setSetting('floatEnabled', show ? 'true':'false'); return true; });
  ipcMain.handle('kobita:agentAction', async (_e, payload) => { try { return await runAgentAction(payload); } catch(e){ log('agentAction',e); return { ok:false, message: e.message || String(e) }; } });
  ipcMain.handle('kobita:setFloatIgnoreMouse', (_e, ignore) => { if (floatWin && !floatWin.isDestroyed()) floatWin.setIgnoreMouseEvents(!!ignore, { forward: true }); });
  ipcMain.handle('kobita:systemInfo', async () => {
    const os = require('os');
    let disk = { free: null, total: null };
    try {
      if (process.platform === 'win32') {
        const { execFileSync } = require('child_process');
        const out = execFileSync('powershell.exe', ['-NoProfile','-Command','Get-PSDrive -Name C | Select-Object Used,Free | ConvertTo-Json -Compress'], { encoding:'utf8', timeout:5000 });
        const j = JSON.parse(out); disk = { free: j.Free, total: (j.Used||0)+(j.Free||0) };
      }
    } catch (_) {}
    let battery = { available:false };
    try {
      if (process.platform === 'win32') {
        const { execFileSync } = require('child_process');
        const out = execFileSync('powershell.exe', ['-NoProfile','-Command','Get-CimInstance Win32_Battery | Select-Object EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress'], { encoding:'utf8', timeout:5000 });
        if (out && out.trim()) { const j=JSON.parse(out); const b=Array.isArray(j)?j[0]:j; battery={available:true, percent:b.EstimatedChargeRemaining, status:b.BatteryStatus}; }
      }
    } catch (_) {}
    return {
      platform: process.platform, release: os.release(), arch: os.arch(), hostname: os.hostname(),
      cpus: os.cpus()?.length || 0, cpuModel: os.cpus()?.[0]?.model || '',
      totalMem: os.totalmem(), freeMem: os.freemem(),
      uptime: os.uptime(), disk, battery, appVersion: app.getVersion(),
    };
  });
  function pluginsDir() { const d = path.join(app.getPath('userData'), 'plugins'); fs.mkdirSync(d, { recursive: true }); return d; }
  function scanPlugins() {
    const dir = pluginsDir();
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!name.isDirectory()) continue;
      const pdir = path.join(dir, name.name);
      const manifestPath = path.join(pdir, 'plugin.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        db.upsertPluginByPath(String(m.name||name.name), String(m.version||'0.0.0'), String(m.description||''), pdir);
      } catch (e) { log('plugin-scan', pdir, e); }
    }
  }
  async function runPlugin(id, payload={}) {
    const p = db.getPlugin(id);
    if (!p) return { ok:false, message:'Plugin not found' };
    if (!p.enabled) return { ok:false, message:'Plugin disabled' };
    const manifestPath = path.join(p.path, 'plugin.json');
    if (!fs.existsSync(manifestPath)) return { ok:false, message:'plugin.json missing' };
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const entry = String(manifest.main || 'index.js');
    const entryPath = path.resolve(p.path, entry);
    if (!entryPath.startsWith(path.resolve(p.path))) return { ok:false, message:'Invalid plugin entry path' };
    if (!fs.existsSync(entryPath)) return { ok:false, message:'Plugin entry not found: '+entry };
    // Simple, local plugin contract: module.exports.run = async ({input, settings, app}) => ({ok,message})
    const mod = require(entryPath);
    const fn = typeof mod?.run === 'function' ? mod.run : (typeof mod === 'function' ? mod : null);
    if (!fn) return { ok:false, message:'Plugin must export run(payload) or function' };
    const ctx = {
      input: String(payload?.input||''),
      settings: db.getSettings(),
      app: { version: app.getVersion(), platform: process.platform },
    };
    const result = await Promise.race([
      Promise.resolve(fn(ctx)),
      new Promise((_,rej)=>setTimeout(()=>rej(new Error('Plugin timeout')), 15000))
    ]);
    if (typeof result === 'string') return { ok:true, message: result };
    if (result && typeof result === 'object') return { ok: result.ok!==false, message: String(result.message ?? result.output ?? 'Plugin executed') };
    return { ok:true, message:'Plugin executed' };
  }

  ipcMain.handle('kobita:plugins:list', () => { try{ scanPlugins(); }catch(e){log(e);} return db.listPlugins(); });
  ipcMain.handle('kobita:plugins:setEnabled', (_e, {id, enabled}) => { db.setPluginEnabled(Number(id), !!enabled); return db.listPlugins(); });
  ipcMain.handle('kobita:plugins:remove', (_e, id) => { db.removePlugin(Number(id)); return db.listPlugins(); });
  ipcMain.handle('kobita:plugins:install', async () => {
    const res = await dialog.showOpenDialog(win, { title:'Select plugin folder', properties:['openDirectory'] });
    if (res.canceled || !res.filePaths[0]) return { ok:false };
    const src = res.filePaths[0];
    const manifestPath = path.join(src, 'plugin.json');
    if (!fs.existsSync(manifestPath)) return { ok:false, message:'plugin.json not found in selected folder' };
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const name = String(manifest.name || path.basename(src)).replace(/[<>:"/\\|?*]+/g,'_').slice(0,60) || 'plugin';
    const dest = path.join(pluginsDir(), name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // copy directory
    const copyDir = (from,to) => { fs.mkdirSync(to,{recursive:true}); for(const e of fs.readdirSync(from,{withFileTypes:true})){ const s=path.join(from,e.name); const d=path.join(to,e.name); if(e.isDirectory()) copyDir(s,d); else if(e.isFile()) fs.copyFileSync(s,d); } };
    copyDir(src, dest);
    scanPlugins();
    return { ok:true, plugins: db.listPlugins() };
  });
  ipcMain.handle('kobita:plugins:run', async (_e, {id, payload}) => { try { return await runPlugin(Number(id), payload||{}); } catch(e){ log('plugin-run',e); return { ok:false, message: e.message || String(e) }; } });
  ipcMain.handle('kobita:getLlm', () => ({ ...localLlm, apiKey: localLlm.apiKey ? '***saved***' : '', hasApiKey: !!String(localLlm.apiKey||'').trim() }));
  ipcMain.handle('kobita:setLlm', (_e, next) => {
    const prev = { ...localLlm };
    const incoming = next && typeof next === 'object' ? next : {};
    const key = incoming.apiKey === '***saved***' ? prev.apiKey : String(incoming.apiKey || '').trim();
    return saveLocalLlm({
      enabled: !!incoming.enabled,
      baseUrl: String(incoming.baseUrl || prev.baseUrl || 'http://127.0.0.1:11434/v1').trim() || 'http://127.0.0.1:11434/v1',
      model: String(incoming.model || prev.model || 'llama3.2:3b').trim() || 'llama3.2:3b',
      apiKey: key,
    });
  });
  ipcMain.handle('kobita:readPages', async (_e, { book, files }) => {
    const safeBook = String(book || 'book').trim() || 'book';
    const paths = Array.isArray(files) ? files : [];
    let ok = 0;
    let skipped = 0;
    const w = await ensureWorker();
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      win.webContents.send('kobita:ocrProgress', { current: i + 1, total: paths.length });
      try {
        const { data } = await w.recognize(p);
        const text = String(data && data.text ? data.text : '').trim();
        if (!text) { skipped++; continue; }
        db.addPage(safeBook, db.nextPage(safeBook), text);
        ok++;
      } catch (_err) {
        skipped++;
      }
    }
    return { ok, skipped, book: safeBook };
  });

  try { scanPlugins(); } catch (e) { log('scanPlugins', e); }
  createWindow();
  registerPtt();
  if (db.getSetting('floatEnabled','false') === 'true') createFloatWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); });
app.on('window-all-closed', async () => {
  try { if (worker) await worker.terminate(); } catch (_e) {}
  worker = null;
  if (process.platform !== 'darwin') app.quit();
});
